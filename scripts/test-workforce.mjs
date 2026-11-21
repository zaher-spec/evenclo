// scripts/test-workforce.mjs — routes/workforce.js against the local Postgres.
// Two fresh tenants, so isolation is checked against a real neighbour.
import express from 'express'; import pg from 'pg'; import jwt from 'jsonwebtoken';
import { hashPassword } from '../auth.js';
import { workforceRoutes, runWorkforceRetention } from '../routes/workforce.js';
import { workforcePublicRoutes } from '../routes/workforce-public.js';
import { workforceOpsRoutes } from '../routes/workforce-ops.js';
process.env.JWT_SECRET = 'test-secret';
process.env.PAYMENT_ENC_KEY ||= 'a'.repeat(64);
process.env.ALLOW_EVENT_ID_HEADER = '1'; // the public router finds its event by header here

const pool = new pg.Pool({ host: '/tmp', port: 5433, user: 'postgres', database: 'evenclo' });
await pool.query(`DELETE FROM tenants WHERE slug IN ('wf-test-a', 'wf-test-b')`);
// The application form is rate-limited per IP; earlier runs from this machine count.
await pool.query(`DELETE FROM rate_limit_counters WHERE bucket LIKE 'staff-apply:%'`);
const app = express(); app.use(express.json({ limit: '2mb' }));
app.use('/dashboard/api', workforceRoutes(pool));
app.use('/dashboard/api', workforceOpsRoutes(pool));
app.use('/api', workforcePublicRoutes(pool));
app.use((err, req, res, next) => { console.error(err); res.status(500).json({ error: err.message }); });
const srv = app.listen(4836);
let ok = 0, fail = 0;
const t = (n, c) => { if (c) { console.log('  ok  ' + n); ok++; } else { console.log('  FAIL ' + n); fail++; process.exitCode = 1; } };

async function tenant(slug, on) {
  const { rows: [tn] } = await pool.query(`INSERT INTO tenants (name, slug, country, workforce_enabled) VALUES ($1,$1,'SA',$2) RETURNING id`, [slug, on]);
  const { rows: [ev] } = await pool.query(
    `INSERT INTO events (tenant_id, title, slug, timezone, starts_at, ends_at) VALUES ($1,$2,$2,'Asia/Riyadh','2026-12-01T06:00Z','2026-12-03T18:00Z') RETURNING id`, [tn.id, slug + '-ev']);
  const user = async (role) => {
    const { rows: [u] } = await pool.query(
      `INSERT INTO users (tenant_id,email,first_name,last_name,role,password_hash,is_active) VALUES ($1,$2,'T','U',$3,$4,true) RETURNING id`,
      [tn.id, `${role}@${slug}.test`, role, await hashPassword('x')]);
    return jwt.sign({ id: u.id, tenant_id: tn.id, type: 'tenant_user' }, 'test-secret');
  };
  return { tid: tn.id, ev: ev.id, user };
}
const call = async (tok, m, p, b) => {
  const r = await fetch('http://localhost:4836/dashboard/api' + p, { method: m,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` }, body: b ? JSON.stringify(b) : undefined });
  return { status: r.status, body: r.status === 204 ? {} : await r.json().catch(() => ({})) };
};
// The staff-facing router, as the event's subdomain would reach it.
const pub = async (ev, m, p, b) => {
  const r = await fetch('http://localhost:4836/api' + p, { method: m,
    headers: { 'Content-Type': 'application/json', 'X-Event-ID': ev }, body: b ? JSON.stringify(b) : undefined });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};

try {
  const A = await tenant('wf-test-a', true), B = await tenant('wf-test-b', false);
  const mgr = await A.user('staff_manager'), sup = await A.user('supervisor'), fin = await A.user('finance');
  const bOwner = await B.user('owner');

  console.log('\ngates');
  t('a tenant without the module is refused', (await call(bOwner, 'GET', '/workforce/members')).status === 403);
  // From here B has the module too, so a refusal below is isolation, not the switch.
  await pool.query(`UPDATE tenants SET workforce_enabled = true WHERE id = $1`, [B.tid]);
  t('B sees an empty pool, not A\'s', (await call(bOwner, 'GET', '/workforce/members')).body.members.length === 0);
  t('finance cannot open it', (await call(fin, 'GET', '/workforce/members')).status === 403);
  t('supervisor reads', (await call(sup, 'GET', `/events/${A.ev}/workforce`)).status === 200);
  t('supervisor cannot write', (await call(sup, 'POST', `/events/${A.ev}/workforce/roles`, { name: 'X' })).status === 403);

  console.log('\npool');
  const sara = await call(mgr, 'POST', '/workforce/members', { full_name: 'Sara Ali', phone: '+966 50 111 2222', gender: 'female',
    id_type: 'iqama', id_number: '2123456789', skills: 'Arabic', consent: true });
  t('member created', sara.status === 201 && sara.body.id_last4 === '6789' && sara.body.consent_at);
  t('no encrypted ID in the response', !('id_number_enc' in sara.body) && !('id_number_hash' in sara.body));
  const stored = (await pool.query(`SELECT id_number_enc FROM staff_members WHERE id=$1`, [sara.body.id])).rows[0];
  t('ID stored encrypted', stored.id_number_enc && !stored.id_number_enc.includes('2123456789'));
  t('same phone is a 409', (await call(mgr, 'POST', '/workforce/members', { full_name: 'Sara again', phone: '00966501112222' })).status === 409);
  t('supervisor cannot see an ID', (await call(sup, 'GET', `/workforce/members/${sara.body.id}/id-number`)).status === 403);
  const idv = await call(mgr, 'GET', `/workforce/members/${sara.body.id}/id-number`);
  t('manager sees the ID', idv.body.id_number === '2123456789');
  const audit = (await pool.query(`SELECT count(*)::int n FROM audit_log WHERE action='workforce.id_view' AND target_id=$1`, [sara.body.id])).rows[0].n;
  t('ID view audited', audit === 1);
  t('other tenant cannot reach the member', (await call(bOwner, 'PATCH', `/workforce/members/${sara.body.id}`, { notes: 'x' })).status === 404);
  t('…nor its ID', (await call(bOwner, 'GET', `/workforce/members/${sara.body.id}/id-number`)).status === 404);
  t('…nor put it on their event', (await call(bOwner, 'POST', `/events/${B.ev}/workforce/staff`, { member_ids: [sara.body.id] })).body.added === 0);

  console.log('\nCSV import');
  const csv = 'full_name,phone,gender,skills,id_type,id_number\n'
    + 'Sara A,+966501112222,female,First aid,,\n'
    + 'Omar Hassan,+966502223333,male,Arabic;English,national_id,1012345678\n'
    + 'Omar H,+966 50 222 3333,,Radio,,\n';
  const imp = await call(mgr, 'POST', '/workforce/members/import', { csv, event_id: A.ev, consent: true });
  t('one new, two merged', imp.body.created === 1 && imp.body.merged === 2 && imp.body.added_to_event === 2);
  const s2 = (await pool.query(`SELECT full_name, skills FROM staff_members WHERE id=$1`, [sara.body.id])).rows[0];
  t('merge kept the name and added the skill', s2.full_name === 'Sara Ali' && s2.skills.join() === 'Arabic,First aid');
  const omar = (await pool.query(`SELECT skills FROM staff_members WHERE tenant_id=$1 AND phone='+966502223333'`, [A.tid])).rows[0];
  t('a person twice in one file is one person', omar.skills.join() === 'Arabic,English,Radio');
  const badCsv = await call(mgr, 'POST', '/workforce/members/import', { csv: 'full_name,gender\nX,robot\nY,male\n' });
  t('a bad row stops the whole file', badCsv.status === 400 && badCsv.body.errors[0].line === 2);
  t('…and nothing was written', !(await pool.query(`SELECT 1 FROM staff_members WHERE tenant_id=$1 AND full_name='Y'`, [A.tid])).rows.length);
  t('import onto another tenant\'s event is refused', (await call(mgr, 'POST', '/workforce/members/import', { csv, event_id: B.ev })).status === 404);

  console.log('\nshifts and assignments');
  const role = (await call(mgr, 'POST', `/events/${A.ev}/workforce/roles`, { name: 'Usher', gender_rule: 'female', required_skills: 'Arabic' })).body;
  const zone = (await call(mgr, 'POST', `/events/${A.ev}/workforce/zones`, { name: 'Gate A' })).body;
  const shift = await call(mgr, 'POST', `/events/${A.ev}/workforce/shifts`, { role_id: role.id, zone_id: zone.id,
    starts_at_local: '2026-12-01T09:00', ends_at_local: '2026-12-01T17:00', headcount: 1 });
  t('shift stored on the venue clock', shift.status === 201 && new Date(shift.body.starts_at).toISOString() === '2026-12-01T06:00:00.000Z');
  t('a zone from another event is refused', (await call(mgr, 'POST', `/events/${A.ev}/workforce/shifts`, { role_id: role.id, zone_id: '00000000-0000-0000-0000-000000000000',
    starts_at_local: '2026-12-01T09:00', ends_at_local: '2026-12-01T10:00' })).status === 400);
  const staff = (await call(mgr, 'GET', `/events/${A.ev}/workforce`)).body.staff;
  const esSara = staff.find((s) => s.full_name === 'Sara Ali').event_staff_id, esOmar = staff.find((s) => s.full_name === 'Omar Hassan').event_staff_id;
  const g = await call(mgr, 'POST', `/events/${A.ev}/workforce/assignments`, { shift_id: shift.body.id, event_staff_id: esOmar });
  t('gender rule blocks', g.status === 409 && g.body.blocks[0].code === 'gender');
  const a1 = await call(mgr, 'POST', `/events/${A.ev}/workforce/assignments`, { shift_id: shift.body.id, event_staff_id: esSara });
  t('eligible person assigned', a1.status === 201 && a1.body.breaks === 1);
  const late = await call(mgr, 'POST', `/events/${A.ev}/workforce/shifts`, { role_id: role.id, zone_id: zone.id,
    starts_at_local: '2026-12-01T17:30', ends_at_local: '2026-12-01T20:30', headcount: 1 });
  const w = await call(mgr, 'POST', `/events/${A.ev}/workforce/assignments`, { shift_id: late.body.id, event_staff_id: esSara });
  t('over the daily cap asks for a note', w.status === 409 && w.body.needs_override && w.body.warnings[0].code === 'daily');
  const o = await call(mgr, 'POST', `/events/${A.ev}/workforce/assignments`, { shift_id: late.body.id, event_staff_id: esSara, override_note: 'Gala night' });
  t('override with a note goes through', o.status === 201 && o.body.assignment.override_note === 'Gala night');
  t('override audited', (await pool.query(`SELECT 1 FROM audit_log WHERE action='workforce.rule_override' AND target_id=$1`, [o.body.assignment.id])).rows.length === 1);
  t('full shift blocks', (await call(mgr, 'POST', `/events/${A.ev}/workforce/assignments`, { shift_id: shift.body.id, event_staff_id: esOmar })).body.blocks?.some((b) => b.code === 'full'));
  t('other tenant cannot read the event', (await call(bOwner, 'GET', `/events/${A.ev}/workforce`)).status === 404);
  t('…nor move its shift', (await call(bOwner, 'PATCH', `/events/${B.ev}/workforce/shifts/${shift.body.id}`, { headcount: 5 })).status === 404);

  console.log('\napplications');
  t('closed by default', (await pub(A.ev, 'POST', '/staff-apply', { full_name: 'X', phone: '+966500000001', consent: true })).status === 403);
  t('supervisor cannot open them', (await call(sup, 'PATCH', `/events/${A.ev}/workforce/settings`, { apply_open: true })).status === 403);
  t('manager opens them', (await call(mgr, 'PATCH', `/events/${A.ev}/workforce/settings`, { apply_open: true })).body.apply_open === true);
  const q = (await call(mgr, 'POST', `/events/${A.ev}/staff-form-fields`, { label: 'Shirt colour', kind: 'select', options: ['Red', 'Blue'], required: true })).body;
  t('the form lists its question', (await pub(A.ev, 'GET', '/staff-apply/form')).body.fields.some((f) => f.id === q.id));
  t('…which other tenants cannot edit', (await call(bOwner, 'PATCH', `/staff-form-fields/${q.id}`, { label: 'x' })).status === 404);
  const applicant = { full_name: 'Huda Saleh', phone: '+966503334444', gender: 'female', consent: true };
  t('a required answer is required', (await pub(A.ev, 'POST', '/staff-apply', applicant)).status === 400);
  t('no consent, no application', (await pub(A.ev, 'POST', '/staff-apply', { ...applicant, consent: false, form_response: { [q.id]: 'Red' } })).status === 400);
  t('an application goes through', (await pub(A.ev, 'POST', '/staff-apply', { ...applicant, form_response: { [q.id]: 'Red' } })).status === 201);
  const huda = (await pool.query(`SELECT m.consent_source, es.stage, es.form_response FROM staff_members m JOIN event_staff es ON es.member_id = m.id
                                   WHERE m.tenant_id = $1 AND m.phone = '+966503334444'`, [A.tid])).rows[0];
  t('…into the pool and onto the event as applied', huda?.consent_source === 'application' && huda.stage === 'applied' && huda.form_response.answers[q.id] === 'Red');
  const hijack = await pub(A.ev, 'POST', '/staff-apply', { full_name: 'Not Sara', phone: '+966501112222', email: 'stranger@example.test', consent: true, form_response: { [q.id]: 'Blue' } });
  const saraNow = (await pool.query(`SELECT full_name, email FROM staff_members WHERE id = $1`, [sara.body.id])).rows[0];
  t('applying with a known phone answers the same', hijack.status === 201);
  t('…and never writes to that person\'s record', saraNow.full_name === 'Sara Ali' && saraNow.email === null);
  t('B\'s closed form refuses', (await pub(B.ev, 'POST', '/staff-apply', applicant)).status === 403);
  const hudaEs = (await call(mgr, 'GET', `/events/${A.ev}/workforce`)).body.staff.find((s) => s.full_name === 'Huda Saleh').event_staff_id;
  const roleOpen = (await call(mgr, 'POST', `/events/${A.ev}/workforce/roles`, { name: 'Runner' })).body;
  const runShift = (await call(mgr, 'POST', `/events/${A.ev}/workforce/shifts`, { role_id: roleOpen.id, zone_id: zone.id,
    starts_at_local: '2026-12-02T09:00', ends_at_local: '2026-12-02T12:00', headcount: 3 })).body;
  const st = await call(mgr, 'POST', `/events/${A.ev}/workforce/assignments`, { shift_id: runShift.id, event_staff_id: hudaEs });
  t('an applicant cannot go on a shift', st.status === 409 && st.body.blocks.some((b) => b.code === 'stage'));

  console.log('\nchecklist');
  let ck;
  for (const k of ['briefing', 'training', 'uniform', 'badge']) ck = await call(mgr, 'PATCH', `/events/${A.ev}/workforce/staff/${esOmar}`, { checklist: { [k]: true } });
  t('four ticks make them onboarded', ck.body.stage === 'onboarded' && Object.keys(ck.body.checklist).length === 4);
  ck = await call(mgr, 'PATCH', `/events/${A.ev}/workforce/staff/${esOmar}`, { checklist: { uniform: false } });
  t('clearing one puts them back to approved', ck.body.stage === 'approved');

  console.log('\nbroadcasts and the inbox');
  await call(mgr, 'PATCH', `/events/${A.ev}/workforce/settings`, { briefing: '## Gate duty\n<script>alert(1)</script>' });
  const bc = await call(mgr, 'POST', `/events/${A.ev}/workforce/broadcasts`, { target_kind: 'all', channels: [], subject: 'Doors at 9', body: 'Be there at 8:30.', require_ack: true });
  t('a broadcast reaches the approved, not applicants', bc.status === 201 && bc.body.recipients === 2);
  t('to a role reaches its shifts', (await call(mgr, 'POST', `/events/${A.ev}/workforce/broadcasts`, { target_kind: 'role', target_id: role.id, channels: [], subject: 'Ushers', body: 'x' })).body.recipients === 1);
  t('a role from another event is refused', (await call(bOwner, 'POST', `/events/${B.ev}/workforce/broadcasts`, { target_kind: 'role', target_id: role.id, channels: [], subject: 's', body: 'b' })).status === 404);
  const tok = (await pool.query(`SELECT link_token FROM event_staff WHERE id = $1`, [esSara])).rows[0].link_token;
  const inbox = await pub(A.ev, 'GET', `/staff/inbox?t=${tok}`);
  t('the inbox shows their messages and shifts', inbox.status === 200 && inbox.body.messages.length === 2 && inbox.body.shifts.length === 2);
  t('…and the briefing, escaped', inbox.body.briefings[0].html.includes('Gate duty') && !inbox.body.briefings[0].html.includes('<script>'));
  t('a wrong token is refused', (await pub(A.ev, 'GET', `/staff/inbox?t=${'0'.repeat(64)}`)).status === 404);
  t('…and so is the right token on another event', (await pub(B.ev, 'GET', `/staff/inbox?t=${tok}`)).status === 404);
  const ack = await pub(A.ev, 'POST', '/staff/inbox/ack', { t: tok, broadcast_id: bc.body.broadcast.id });
  t('acknowledge', ack.status === 200 && ack.body.acked_at);
  const det = (await call(mgr, 'GET', `/events/${A.ev}/workforce/broadcasts/${bc.body.broadcast.id}`)).body.receipts.find((r) => r.event_staff_id === esSara);
  t('the organiser sees it read and acknowledged', det.read_at && det.acked_at);
  t('another tenant cannot read the receipts', (await call(bOwner, 'GET', `/events/${B.ev}/workforce/broadcasts/${bc.body.broadcast.id}`)).status === 404);
  const sent = await call(mgr, 'POST', `/events/${A.ev}/workforce/broadcasts`, { target_kind: 'shift', target_id: shift.body.id, channels: ['email', 'whatsapp'], subject: 'Channels', body: 'x' });
  let res = null;
  for (let i = 0; i < 20 && !res?.whatsapp; i++) {
    await new Promise((r) => setTimeout(r, 100));
    res = (await pool.query(`SELECT channel_results FROM broadcast_receipts WHERE broadcast_id = $1`, [sent.body.broadcast.id])).rows[0].channel_results;
  }
  t('each channel\'s outcome is written on the receipt', /^(skipped|failed|sent)/.test(res.email) && /^skipped/.test(res.whatsapp));
  await pub(A.ev, 'POST', '/staff/inbox/briefing', { t: tok });
  t('reading the briefing ticks the checklist', !!(await pool.query(`SELECT checklist FROM event_staff WHERE id = $1`, [esSara])).rows[0].checklist.briefing);

  console.log('\nbadges');
  const tpl = (await pool.query(`INSERT INTO badge_templates (event_id, name) VALUES ($1, 'Staff') RETURNING id`, [A.ev])).rows[0];
  await call(mgr, 'PATCH', `/events/${A.ev}/workforce/roles/${role.id}`, { badge_template_id: tpl.id });
  const badge = await fetch(`http://localhost:4836/dashboard/api/events/${A.ev}/workforce/badges.html?ids=${esSara}`, { headers: { Authorization: `Bearer ${mgr}` } });
  const html = await badge.text();
  t('a staff badge prints from the role\'s template', badge.status === 200 && html.includes('badge-page'));
  t('no template for their role is a clear error', (await call(mgr, 'GET', `/events/${A.ev}/workforce/badges.html?ids=${esOmar}`)).status === 404);

  // ── Phase 3: the day ──
  const mins = (m) => new Date(Date.now() + m * 60000).toISOString();
  const mkShift = async (roleId, zoneId, from, to, head = 2) => (await pool.query(
    `INSERT INTO staff_shifts (event_id, role_id, zone_id, starts_at, ends_at, headcount) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
    [A.ev, roleId, zoneId, mins(from), mins(to), head])).rows[0];
  const tokOf = async (es) => (await pool.query(`SELECT link_token FROM event_staff WHERE id = $1`, [es])).rows[0].link_token;
  const hall = (await call(mgr, 'POST', `/events/${A.ev}/workforce/zones`, { name: 'Hall 2' })).body;
  const nowShift = await mkShift(roleOpen.id, zone.id, -5, 180);
  t('Omar goes on the shift running now', (await call(mgr, 'POST', `/events/${A.ev}/workforce/assignments`, { shift_id: nowShift.id, event_staff_id: esOmar })).status === 201);
  const omarTok = await tokOf(esOmar);

  console.log('\nclock-in');
  t('viewer-level roles cannot see a zone code', (await call(fin, 'GET', `/events/${A.ev}/workforce/live/zones/${zone.id}/code`)).status === 403);
  const zc = await call(sup, 'GET', `/events/${A.ev}/workforce/live/zones/${zone.id}/code`);
  t('a supervisor gets the zone code, never its secret', zc.status === 200 && /^[A-Z2-9]{6}$/.test(zc.body.code) && zc.body.qr.startsWith('data:image/png') && !JSON.stringify(zc.body).includes('secret'));
  t('workforce data never carries zone secrets', !JSON.stringify((await call(mgr, 'GET', `/events/${A.ev}/workforce`)).body.zones).includes('qr_secret'));
  t('a wrong code is refused', (await pub(A.ev, 'POST', '/staff/clock', { t: omarTok, kind: 'in', z: zone.id, c: 'AAAAAA', device_id: 'phone-1' })).status === 403);
  const cin = await pub(A.ev, 'POST', '/staff/clock', { t: omarTok, kind: 'in', z: zone.id, c: zc.body.code, device_id: 'phone-1' });
  t('the zone code clocks them in', cin.status === 201 && cin.body.zone === 'Gate A');
  t('clocking in twice is refused', (await pub(A.ev, 'POST', '/staff/clock', { t: omarTok, kind: 'in', z: zone.id, c: zc.body.code, device_id: 'phone-1' })).status === 409);
  t('another phone is refused', (await pub(A.ev, 'POST', '/staff/clock', { t: omarTok, kind: 'break_start', device_id: 'phone-2' })).status === 403);
  t('break', (await pub(A.ev, 'POST', '/staff/clock', { t: omarTok, kind: 'break_start', device_id: 'phone-1' })).status === 201);
  t('back from break', (await pub(A.ev, 'POST', '/staff/clock', { t: omarTok, kind: 'break_end', device_id: 'phone-1' })).status === 201);
  t('a time in the future is refused', (await pub(A.ev, 'POST', '/staff/clock', { t: omarTok, kind: 'out', at: mins(30), device_id: 'phone-1' })).status === 400);
  let board = (await call(sup, 'GET', `/events/${A.ev}/workforce/live`)).body;
  t('the live board shows them on shift', board.people.find((p) => p.event_staff_id === esOmar)?.state === 'on_shift');

  console.log('\noffline, late, no-show, standby');
  // Sara: a shift that began 8 minutes ago; her phone scanned the code then, offline.
  const saraShift = await mkShift(roleOpen.id, hall.id, -8, 120);
  await pool.query(`UPDATE event_staff SET stage = 'approved' WHERE id = $1`, [esSara]);
  t('Sara goes on a shift that started 8 minutes ago', (await call(mgr, 'POST', `/events/${A.ev}/workforce/assignments`, { shift_id: saraShift.id, event_staff_id: esSara })).status === 201);
  const { zoneCode } = await import('../workforce-live.js');
  const hallSecret = (await pool.query(`SELECT qr_secret FROM staff_zones WHERE id = $1`, [hall.id])).rows[0].qr_secret;
  const then = Date.now() - 6 * 60000, oldCode = zoneCode(hallSecret, Math.floor(then / 60000));
  t('a code that has since changed is refused for now', (await pub(A.ev, 'POST', '/staff/clock', { t: await tokOf(esSara), kind: 'in', z: hall.id, c: oldCode, device_id: 'sara' })).status === 403);
  const off = await pub(A.ev, 'POST', '/staff/clock', { t: await tokOf(esSara), kind: 'in', z: hall.id, c: oldCode, at: new Date(then).toISOString(), offline: true, device_id: 'sara' });
  t('…but accepted at the time it was scanned offline', off.status === 201);
  t('…and marked as captured offline', (await pool.query(`SELECT captured_offline FROM time_entries WHERE event_staff_id = $1`, [esSara])).rows[0].captured_offline === true);
  // Layla on standby, Faisal never turns up.
  const mkPerson = async (full_name, phone, extra = {}) => {
    const m = (await call(mgr, 'POST', '/workforce/members', { full_name, phone, consent: true, ...extra })).body;
    await call(mgr, 'POST', `/events/${A.ev}/workforce/staff`, { member_ids: [m.id], source: extra.source || 'direct' });
    return (await call(mgr, 'GET', `/events/${A.ev}/workforce`)).body.staff.find((s) => s.full_name === full_name).event_staff_id;
  };
  const esFaisal = await mkPerson('Faisal Harbi', '+966504440001'), esLayla = await mkPerson('Layla Mansour', '+966504440002');
  const lateShift = await mkShift(roleOpen.id, zone.id, -40, 200, 1);
  await call(mgr, 'POST', `/events/${A.ev}/workforce/assignments`, { shift_id: lateShift.id, event_staff_id: esFaisal });
  t('standby added', (await call(sup, 'POST', `/events/${A.ev}/workforce/live/standby`, { event_staff_id: esLayla, window_start: mins(-60), window_end: mins(300) })).status === 201);
  const lateLone = await mkShift(roleOpen.id, hall.id, -15, 200, 1);
  await call(mgr, 'POST', `/events/${A.ev}/workforce/assignments`, { shift_id: lateLone.id, event_staff_id: esLayla });
  const { runWorkforceAlerts } = await import('../workforce-live.js');
  const sweep = await runWorkforceAlerts(pool);
  const fa = (await pool.query(`SELECT * FROM shift_assignments WHERE shift_id = $1 AND event_staff_id = $2`, [lateShift.id, esFaisal])).rows[0];
  const la = (await pool.query(`SELECT late_alerted_at FROM shift_assignments WHERE shift_id = $1`, [lateLone.id])).rows[0];
  t('15 minutes late: told, once', sweep.late >= 1 && la.late_alerted_at);
  t('40 minutes: a no-show', fa.status === 'no_show');
  const offer = (await pool.query(`SELECT * FROM shift_offers WHERE replaces_assignment_id = $1`, [fa.id])).rows;
  // Layla is on another shift that overlaps, so the rules keep her out of the offer.
  t('an offer never breaks a rule (the standby person is busy)', offer.length === 0);
  await pool.query(`DELETE FROM shift_assignments WHERE shift_id = $1`, [lateLone.id]);
  const again = await call(sup, 'POST', `/events/${A.ev}/workforce/live/no-show`, { assignment_id: fa.id });
  t('a no-show cannot be marked twice', again.status === 404);
  const { offerStandby } = await import('../workforce-live.js');
  const offeredNow = await offerStandby(pool, (await pool.query(`SELECT * FROM events WHERE id = $1`, [A.ev])).rows[0], fa);
  const laylaOffer = (await pool.query(`SELECT id FROM shift_offers WHERE replaces_assignment_id = $1 AND event_staff_id = $2`, [fa.id, esLayla])).rows[0];
  t('once free, standby gets the offer', offeredNow.length === 1 && laylaOffer);
  const laylaApp = (await pub(A.ev, 'GET', `/staff/inbox?t=${await tokOf(esLayla)}`)).body;
  t('…in their app, with a message', laylaApp.offers.length === 1 && laylaApp.messages.some((m) => /needs you/.test(m.subject)));
  t('accepting takes the slot', (await pub(A.ev, 'POST', `/staff/offers/${laylaOffer.id}/accept`, { t: await tokOf(esLayla) })).status === 200);
  const taken = (await pool.query(`SELECT status, replaced_from_id FROM shift_assignments WHERE shift_id = $1 AND event_staff_id = $2`, [lateShift.id, esLayla])).rows[0];
  t('…replacing the no-show', taken.status === 'confirmed' && taken.replaced_from_id === fa.id
    && (await pool.query(`SELECT status FROM shift_assignments WHERE id = $1`, [fa.id])).rows[0].status === 'replaced');
  t('the no-show arriving late cannot take it back', (await call(sup, 'POST', `/events/${A.ev}/workforce/live/clock`, { event_staff_id: esFaisal, kind: 'in' })).status === 409);

  console.log('\nrelease, emergency, auto-fill');
  const later = await mkShift(roleOpen.id, zone.id, 600, 720);
  await call(mgr, 'POST', `/events/${A.ev}/workforce/assignments`, { shift_id: later.id, event_staff_id: esFaisal });
  const fl = (await pool.query(`SELECT id FROM shift_assignments WHERE shift_id = $1 AND event_staff_id = $2`, [later.id, esFaisal])).rows[0];
  t('staff confirm a shift', (await pub(A.ev, 'POST', '/staff/shifts/confirm', { t: await tokOf(esFaisal), assignment_id: fl.id })).status === 200);
  t('…or ask to be released', (await pub(A.ev, 'POST', '/staff/shifts/release', { t: await tokOf(esFaisal), assignment_id: fl.id, note: 'Exam' })).status === 200);
  t('a supervisor approves the release', (await call(sup, 'POST', `/events/${A.ev}/workforce/live/release`, { assignment_id: fl.id, approve: true })).body.released === true);
  t('a viewer-level role cannot send an emergency', (await call(fin, 'POST', `/events/${A.ev}/workforce/live/emergency`, { subject: 'x', body: 'y' })).status === 403);
  const em = await call(sup, 'POST', `/events/${A.ev}/workforce/live/emergency`, { subject: 'Evacuate Hall 2', body: 'Use the east exits.' });
  t('a supervisor sends an emergency alert', em.status === 201 && em.body.recipients >= 3);
  t('…pinned in the app until acknowledged', (await pub(A.ev, 'GET', `/staff/inbox?t=${omarTok}`)).body.messages.some((m) => m.emergency && m.require_ack && !m.acked_at));
  const fillShift = await mkShift(roleOpen.id, hall.id, 1440, 1560, 2);
  const fill = await call(mgr, 'POST', `/events/${A.ev}/workforce/shifts/${fillShift.id}/auto-fill`);
  t('auto-fill puts people on, within every rule', fill.status === 200 && fill.body.added === 2);
  t('supervisors cannot auto-fill', (await call(sup, 'POST', `/events/${A.ev}/workforce/shifts/${fillShift.id}/auto-fill`)).status === 403);

  // ── Phase 4 ──
  console.log('\ntasks, incidents, equipment, meals, gates, ratings');
  const task = (await call(sup, 'POST', `/events/${A.ev}/workforce/live/tasks`, { title: 'Restock lanyards', assignee_id: esOmar, zone_id: zone.id })).body;
  t('a task reaches their app', (await pub(A.ev, 'GET', `/staff/inbox?t=${omarTok}`)).body.tasks.some((x) => x.id === task.id));
  t('…and they mark it done', (await pub(A.ev, 'POST', `/staff/tasks/${task.id}/done`, { t: omarTok })).status === 200);
  t('nobody else can', (await pub(A.ev, 'POST', `/staff/tasks/${task.id}/done`, { t: await tokOf(esSara) })).status === 404);
  const inc = await pub(A.ev, 'POST', '/staff/incidents', { t: omarTok, category: 'Medical', severity: 'high', zone_id: zone.id, note: 'Visitor fainted' });
  t('a high incident from the app is escalated', inc.status === 201 && inc.body.escalated === true);
  board = (await call(sup, 'GET', `/events/${A.ev}/workforce/live`)).body;
  t('…and tops the board', board.counts.escalated === 1 && board.incidents[0].category === 'Medical');
  const radio = (await call(sup, 'POST', `/events/${A.ev}/workforce/live/equipment`, { type: 'Radio', label: 'R-12' })).body;
  const omarBadge = (await pool.query(`SELECT badge_ref FROM event_staff WHERE id = $1`, [esOmar])).rows[0].badge_ref;
  t('a radio goes out by badge', (await call(sup, 'POST', `/events/${A.ev}/workforce/live/equipment/${radio.id}/out`, { badge_ref: omarBadge })).status === 201);
  t('…and cannot go out twice', (await call(sup, 'POST', `/events/${A.ev}/workforce/live/equipment/${radio.id}/out`, { event_staff_id: esSara })).status === 409);
  t('…and comes back', (await call(sup, 'POST', `/events/${A.ev}/workforce/live/equipment/${radio.id}/in`, { condition: 'Good' })).status === 200);
  await call(mgr, 'POST', `/events/${A.ev}/workforce/meals`, { role_id: roleOpen.id, meal: 'Lunch', per_shift_count: 1 });
  t('a meal scan by badge', (await call(sup, 'POST', `/events/${A.ev}/workforce/live/meal`, { badge_ref: omarBadge.toLowerCase(), meal: 'lunch' })).status === 201);
  t('…once per shift', (await call(sup, 'POST', `/events/${A.ev}/workforce/live/meal`, { badge_ref: omarBadge, meal: 'Lunch' })).status === 409);
  t('…and none without the entitlement', (await call(sup, 'POST', `/events/${A.ev}/workforce/live/meal`, { badge_ref: omarBadge, meal: 'Dinner' })).status === 409);
  t('the gate lets them into their zone', (await call(sup, 'POST', `/events/${A.ev}/workforce/live/gate`, { badge_ref: omarBadge, zone_id: zone.id })).body.ok === true);
  t('…and not into another', (await call(sup, 'POST', `/events/${A.ev}/workforce/live/gate`, { badge_ref: omarBadge, zone_id: hall.id })).body.ok === false);
  await call(mgr, 'PATCH', `/events/${A.ev}/workforce/roles/${roleOpen.id}`, { zone_access: [hall.id] });
  t('…unless their role grants it', (await call(sup, 'POST', `/events/${A.ev}/workforce/live/gate`, { badge_ref: omarBadge, zone_id: hall.id })).body.ok === true);
  t('another tenant\'s badge code is unknown here', (await call(bOwner, 'POST', `/events/${B.ev}/workforce/live/gate`, { badge_ref: omarBadge, zone_id: zone.id })).status === 404);

  console.log('\npayroll');
  await call(mgr, 'PATCH', `/events/${A.ev}/workforce/roles/${roleOpen.id}`, { rate_hourly: 40, allowance_per_shift: 25 });
  // Omar's shift: in 5 minutes ago (scan), make it a full day: move his in back 9 h and clock out now.
  await pool.query(`UPDATE time_entries SET at = at - interval '9 hours' WHERE event_staff_id = $1 AND kind = 'in'`, [esOmar]);
  await pool.query(`UPDATE time_entries SET at = at - interval '5 hours' WHERE event_staff_id = $1 AND kind LIKE 'break%'`, [esOmar]);
  await pool.query(`UPDATE time_entries SET at = at + interval '30 minutes' WHERE event_staff_id = $1 AND kind = 'break_end'`, [esOmar]);
  t('clock out', (await pub(A.ev, 'POST', '/staff/clock', { t: omarTok, kind: 'out', device_id: 'phone-1' })).status === 201);
  const omarA = (await pool.query(`SELECT id FROM shift_assignments WHERE shift_id = $1 AND event_staff_id = $2`, [nowShift.id, esOmar])).rows[0].id;
  t('a supervisor rates the shift; the pool keeps the average', (await call(sup, 'POST', `/events/${A.ev}/workforce/live/ratings`, { assignment_id: omarA, score: 4 })).body.rating_avg == 4);
  t('another tenant cannot rate it', (await call(bOwner, 'POST', `/events/${B.ev}/workforce/live/ratings`, { assignment_id: omarA, score: 1 })).status === 404);
  const run = await call(mgr, 'POST', `/events/${A.ev}/workforce/payroll/runs`);
  const pay = (await call(mgr, 'GET', `/events/${A.ev}/workforce/payroll`)).body;
  const omarLine = pay.lines.find((l) => l.full_name === 'Omar Hassan');
  t('the run has their hours, with overtime past 8', run.status === 201 && omarLine && omarLine.regular_minutes === 480 && omarLine.overtime_minutes >= 29 && omarLine.overtime_minutes <= 31);
  t('…priced: basic, overtime at 1.5, the allowance', Number(omarLine.base_amount) === 320 && Number(omarLine.allowances) === 25 && Math.abs(Number(omarLine.overtime_amount) - 30) < 1);
  t('a correction needs a reason', (await call(mgr, 'PATCH', `/events/${A.ev}/workforce/payroll/lines/${omarLine.id}`, { deductions: 10 })).status === 400);
  const corr = await call(mgr, 'PATCH', `/events/${A.ev}/workforce/payroll/lines/${omarLine.id}`, { deductions: 10, adjust_note: 'Lost lanyard' });
  t('…and the total follows it', Math.abs(Number(corr.body.total) - (Number(omarLine.total) - 10)) < 0.01);
  t('no export before sign-off', (await call(mgr, 'GET', `/events/${A.ev}/workforce/payroll/runs/${run.body.run.id}/export.csv`)).status === 404);
  t('sign off', (await call(mgr, 'POST', `/events/${A.ev}/workforce/payroll/runs/${run.body.run.id}/sign-off`)).body.status === 'signed_off');
  t('a signed-off line cannot change', (await call(mgr, 'PATCH', `/events/${A.ev}/workforce/payroll/lines/${omarLine.id}`, { deductions: 0, adjust_note: 'x' })).status === 404);
  t('a supervisor cannot export payroll', (await call(sup, 'GET', `/events/${A.ev}/workforce/payroll/runs/${run.body.run.id}/export.csv`)).status === 403);
  const csvRes = await fetch(`http://localhost:4836/dashboard/api/events/${A.ev}/workforce/payroll/runs/${run.body.run.id}/export.csv`, { headers: { Authorization: `Bearer ${mgr}` } });
  const csvText = await csvRes.text();
  t('the export carries the ID number and the net pay', csvRes.status === 200 && csvText.includes('1012345678') && csvText.includes('Omar Hassan'));
  t('…and is logged', (await pool.query(`SELECT 1 FROM audit_log WHERE action = 'workforce.payroll_export' AND target_id = $1`, [run.body.run.id])).rows.length === 1);

  console.log('\nagencies and reports');
  const ag = (await call(mgr, 'POST', '/workforce/agencies', { name: 'Gulf Staffing' })).body;
  await call(mgr, 'PUT', `/events/${A.ev}/workforce/agencies/${ag.id}/quota`, { quota: 1 });
  const agUrl = (await call(mgr, 'GET', `/events/${A.ev}/workforce/agencies/${ag.id}/link`)).body.url;
  const agTok = new URL(agUrl).searchParams.get('t');
  t('a supervisor cannot see the agency link', (await call(sup, 'GET', `/events/${A.ev}/workforce/agencies/${ag.id}/link`)).status === 403);
  t('the agency portal opens with its link', (await pub(A.ev, 'GET', `/agency/portal?t=${agTok}`)).body.quota.quota === 1);
  t('…not on another tenant\'s event', (await pub(B.ev, 'GET', `/agency/portal?t=${agTok}`)).status === 404);
  const two = 'full_name,phone,nationality\nAli Noor,+966505550001,EG\nSami Noor,+966505550002,EG\n';
  t('over quota is refused, nothing written', (await pub(A.ev, 'POST', '/agency/staff', { t: agTok, csv: two })).status === 409
    && !(await pool.query(`SELECT 1 FROM staff_members WHERE phone = '+966505550001'`)).rows.length);
  t('within quota goes in as applied', (await pub(A.ev, 'POST', '/agency/staff', { t: agTok, csv: 'full_name,phone,nationality\nAli Noor,+966505550001,EG\n' })).body.added === 1);
  const esAli = (await pool.query(`SELECT es.id, es.stage, es.source FROM event_staff es JOIN staff_members m ON m.id = es.member_id WHERE m.phone = '+966505550001'`)).rows[0];
  t('…as an agency hire', esAli.stage === 'applied' && esAli.source === 'agency');
  await call(mgr, 'PATCH', `/events/${A.ev}/workforce/staff/${esAli.id}`, { stage: 'approved' });
  const ajeerShift = await mkShift(roleOpen.id, zone.id, 2000, 2100, 3);
  const aj = await call(mgr, 'POST', `/events/${A.ev}/workforce/assignments`, { shift_id: ajeerShift.id, event_staff_id: esAli.id });
  t('a non-Saudi agency hire needs an Ajeer permit', aj.status === 409 && aj.body.blocks.some((b) => b.code === 'ajeer'));
  await call(mgr, 'PATCH', `/events/${A.ev}/workforce/staff/${esAli.id}`, { ajeer_permit_no: 'AJ-1', ajeer_expires_at: mins(60 * 24 * 30).slice(0, 10) });
  t('…and goes on with one', (await call(mgr, 'POST', `/events/${A.ev}/workforce/assignments`, { shift_id: ajeerShift.id, event_staff_id: esAli.id })).status === 201);
  const rep = (await call(mgr, 'GET', `/events/${A.ev}/workforce/reports`)).body;
  t('Saudization report counts by nationality and agency', rep.saudization.event && rep.saudization.by_agency['Gulf Staffing']?.non_saudi === 1);

  // ── Phase 5 ──
  console.log('\ntraining, contract, documents');
  const mod = (await call(mgr, 'POST', `/events/${A.ev}/workforce/training`, { title: 'Gate safety', role_id: roleOpen.id, pass_mark: 100,
    quiz: [{ q: 'Who opens Gate B?', options: ['Anyone', 'Security'], answer: 1 }] })).body;
  t('a bad quiz is refused', (await call(mgr, 'POST', `/events/${A.ev}/workforce/training`, { title: 'X', quiz: [{ q: 'Q', options: ['a'], answer: 0 }] })).status === 400);
  const trShift = await mkShift(roleOpen.id, zone.id, 3000, 3100, 3);
  const tb = await call(mgr, 'POST', `/events/${A.ev}/workforce/assignments`, { shift_id: trShift.id, event_staff_id: esSara });
  t('training gates the role', tb.status === 409 && tb.body.blocks.some((b) => b.code === 'training'));
  const app = (await pub(A.ev, 'GET', `/staff/inbox?t=${await tokOf(esSara)}`)).body;
  t('the app shows the quiz, never the answer', app.training.length === 1 && !JSON.stringify(app.training).includes('"answer"'));
  t('a wrong answer fails', (await pub(A.ev, 'POST', `/staff/training/${mod.id}`, { t: await tokOf(esSara), answers: [0] })).body.passed === false);
  t('the right one passes', (await pub(A.ev, 'POST', `/staff/training/${mod.id}`, { t: await tokOf(esSara), answers: [1] })).body.passed === true);
  t('…and the shift is open to them', (await call(mgr, 'POST', `/events/${A.ev}/workforce/assignments`, { shift_id: trShift.id, event_staff_id: esSara })).status === 201);
  t('…and Training is ticked', !!(await pool.query(`SELECT checklist FROM event_staff WHERE id = $1`, [esSara])).rows[0].checklist.training);
  await call(mgr, 'PATCH', `/events/${A.ev}/workforce/settings`, { contract: 'You agree to wear the uniform.' });
  t('no signature without a name and consent', (await pub(A.ev, 'POST', '/staff/contract', { t: omarTok, name: 'Om' })).status === 400);
  t('they sign the contract', (await pub(A.ev, 'POST', '/staff/contract', { t: omarTok, name: 'Omar Hassan', agree: true })).status === 200);
  await call(mgr, 'PATCH', `/events/${A.ev}/workforce/settings`, { contract: 'You agree to wear the uniform and the badge.' });
  t('a changed contract asks them to sign again', (await pub(A.ev, 'GET', `/staff/inbox?t=${omarTok}`)).body.contract.changed === true);
  const doc = await call(mgr, 'POST', `/workforce/members/${sara.body.id}/documents`, { type: 'Health certificate', expires_at: mins(60 * 24 * 10).slice(0, 10) });
  t('a document with an expiry', doc.status === 201);
  t('…shows as expiring', (await call(mgr, 'GET', '/workforce/documents/expiring')).body.documents.some((d) => d.id === doc.body.id));
  t('another tenant cannot see it', (await call(bOwner, 'GET', `/workforce/members/${sara.body.id}/documents`)).status === 404
    && !(await call(bOwner, 'GET', '/workforce/documents/expiring')).body.documents.length);
  const { runWorkforceDocAlerts } = await import('../routes/workforce-ops.js');
  const mails = [];
  await runWorkforceDocAlerts(pool, async (m) => { mails.push(m); return { ok: true }; });
  t('expiring documents are emailed to managers, once', mails.length >= 1 && mails.some((m) => /expiring/.test(m.subject))
    && (await runWorkforceDocAlerts(pool, async () => ({ ok: true }))).alerted === 0);

  console.log('\nretention');
  await pool.query(`UPDATE staff_members SET created_at = now() - interval '400 days' WHERE tenant_id=$1`, [A.tid]);
  await pool.query(`UPDATE events SET starts_at = now() - interval '401 days', ends_at = now() - interval '400 days' WHERE id=$1`, [A.ev]);
  const kept = await call(mgr, 'POST', '/workforce/members', { full_name: 'New Hire' });
  await runWorkforceRetention(pool);
  const left = (await pool.query(`SELECT full_name FROM staff_members WHERE tenant_id=$1`, [A.tid])).rows.map((r) => r.full_name);
  t('stale members purged, a new one kept', left.length === 1 && left[0] === 'New Hire' && kept.status === 201);
} finally {
  await pool.query(`DELETE FROM tenants WHERE slug IN ('wf-test-a', 'wf-test-b')`).catch(() => {});
  srv.close(); await pool.end();
  console.log(`\n${ok} passed${fail ? `, ${fail} failed` : ''}`);
}
