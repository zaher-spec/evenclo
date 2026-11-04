// Campaigns: template choice + audience builder + schedule + reporting.
// The through-line of every test is the same promise the confirmation path
// makes — a campaign never messages someone who hasn't consented, and never
// messages anyone twice.
import assert from 'assert';
import express from 'express'; import cookieParser from 'cookie-parser';
import pg from 'pg'; import jwt from 'jsonwebtoken';
import campaignRoutes from '../routes/whatsapp-campaigns.js';
import { dispatchDueCampaigns, campaignReport } from '../whatsapp.js';

process.env.JWT_SECRET = 'test-secret';
delete process.env.WHATSAPP_TOKEN; delete process.env.WHATSAPP_PHONE_NUMBER_ID;
// Sending resolves per tenant (lib/whatsapp/credentials.js), which needs the
// credential key even when the tenant only uses the shared number.
process.env.PAYMENT_ENC_KEY = process.env.PAYMENT_ENC_KEY || (await import('crypto')).randomBytes(32).toString('hex');
const pool = new pg.Pool({ host: '/tmp', port: 5433, user: 'postgres', database: 'evenclo' });

// A fake Meta sender: records calls, returns a fresh message id, and can be told
// to fail specific numbers. No network, no live number.
function fakeSender({ failFor = [] } = {}) {
  const calls = [];
  const fn = async (args) => {
    calls.push(args);
    if (failFor.includes(args.to)) return { ok: false, error: 'Meta rejected (test)' };
    return { ok: true, meta_message_id: 'mid_' + calls.length + '_' + Math.random().toString(36).slice(2, 7) };
  };
  return { fn, calls };
}

// Count-only: we assert the route *kicks* the dispatcher, but drive the actual
// dispatch explicitly in the send tests so we control the fake sender.
const dispatchSpy = () => { let n = 0; const fn = async () => { n++; }; return { fn, get calls() { return n; } }; };
const spy = dispatchSpy();

const app = express(); app.use(express.json()); app.use(cookieParser());
app.use('/dashboard/api', campaignRoutes(pool, { dispatch: spy.fn }));
const srv = app.listen(4771);

const { rows: [ev] } = await pool.query(`SELECT id, tenant_id, slug FROM events WHERE slug='payment-test'`);
const { rows: [u] } = await pool.query(`SELECT id, tenant_id FROM users WHERE tenant_id=$1 AND role IN ('owner','admin') LIMIT 1`, [ev.tenant_id]);
const tok = jwt.sign({ id: u.id, tenant_id: u.tenant_id, type: 'tenant_user' }, 'test-secret');
const RUN = Date.now().toString(36).slice(-5);
const VIP = '44444444-4444-4444-4444-444444444444';
const GEN = '55555555-5555-5555-5555-555555555555';
// The two audiences, created if this database has never had them.
for (const [id, name] of [[VIP, 'VIP'], [GEN, 'General']]) {
  await pool.query(
    `INSERT INTO event_attendee_types (id, event_id, name) VALUES ($1, $2, $3) ON CONFLICT (id) DO NOTHING`,
    [id, ev.id, name]);
}

const api = async (m, p, b) => {
  const r = await fetch('http://localhost:4771/dashboard/api' + p, { method: m,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` }, body: b ? JSON.stringify(b) : undefined });
  return { status: r.status, data: await r.json().catch(() => ({})) };
};

// ── clean slate for this run ──
async function cleanup() {
  await pool.query(`DELETE FROM whatsapp_messages WHERE campaign_id IN (SELECT id FROM whatsapp_campaigns WHERE name LIKE $1)`, [`t-${RUN}%`]);
  await pool.query(`DELETE FROM whatsapp_campaigns WHERE name LIKE $1`, [`t-${RUN}%`]);
  await pool.query(`DELETE FROM registrants WHERE email LIKE $1`, [`%-${RUN}@t.local`]);
  await pool.query(`DELETE FROM whatsapp_templates WHERE meta_template_name = $1`, [`camp_${RUN}`]);
}
await cleanup();

// An approved template to send.
const { rows: [tpl] } = await pool.query(
  `INSERT INTO whatsapp_templates (event_id, key, name, meta_template_name, language_code, category, header_type, body_text, variable_map, status)
   VALUES ($1, NULL, 'Reminder', $2, 'en', 'UTILITY', 'none', 'Hi {{1}}, see you at {{2}}.',
           $3, 'approved') RETURNING id`,
  [ev.id, `camp_${RUN}`, JSON.stringify([{ pos: 1, tag: 'first_name' }, { pos: 2, tag: 'event_title' }])]);

// A draft template (must NOT be sendable).
const { rows: [draftTpl] } = await pool.query(
  `INSERT INTO whatsapp_templates (event_id, name, meta_template_name, body_text, variable_map, status)
   VALUES ($1, 'Draft', $2, 'Hi {{1}}, hello.', $3, 'draft') RETURNING id`,
  [ev.id, `draft_${RUN}`, JSON.stringify([{ pos: 1, tag: 'first_name' }])]);

// Audience: 2 eligible VIPs (opted-in + phone), 1 eligible General,
// 1 opted-in-no-phone, 1 phone-no-consent, 1 cancelled (opted-in+phone).
async function reg(name, { type, phone, opt, status = 'confirmed' }) {
  const { rows: [r] } = await pool.query(
    `INSERT INTO registrants (event_id, attendee_type_id, full_name, email, phone, whatsapp_opt_in, status)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
    [ev.id, type, name, `${name.replace(/\s+/g, '').toLowerCase()}-${RUN}@t.local`, phone, opt, status]);
  return r.id;
}
// Whoever other suites left on this event, counted before ours exist: the
// assertions below are exact differences from it.
const base = (await api('POST', `/events/${ev.id}/whatsapp/campaigns/preview`, { audience: {} })).data;
const vip1 =await reg('VIP One', { type: VIP, phone: '01001110001', opt: true });
const vip2 = await reg('VIP Two', { type: VIP, phone: '01001110002', opt: true });
const gen1 = await reg('Gen One', { type: GEN, phone: '01001110003', opt: true });
await reg('No Phone', { type: GEN, phone: null, opt: true });
await reg('No Consent', { type: GEN, phone: '01001110005', opt: false });
await reg('Cancelled', { type: VIP, phone: '01001110006', opt: true, status: 'cancelled' });

let pass = 0;
const t = async (n, f) => { try { await f(); console.log('  ok  ' + n); pass++; } catch (e) { console.error('  FAIL ' + n + '\n       ' + (e.stack || e.message)); process.exitCode = 1; } };
const eq = (a, b, m) => { if (a !== b) throw new Error(`${m || ''} expected ${JSON.stringify(b)} got ${JSON.stringify(a)}`); };

console.log('\naudience builder');
await t('preview counts the eligible set and explains the shortfall', async () => {
  const r = await api('POST', `/events/${ev.id}/whatsapp/campaigns/preview`, { audience: {} });
  eq(r.status, 200);
  // eligible = opted-in AND phone AND not cancelled: vip1, vip2, gen1 = 3
  eq(r.data.eligible - base.eligible, 3, 'eligible');
  eq(r.data.no_phone - base.no_phone, 1, 'the opted-in-no-phone attendee');
  eq(r.data.no_consent - base.no_consent, 1, 'the has-phone-no-consent attendee');
});
await t('attendee-type filter narrows the audience', async () => {
  const r = await api('POST', `/events/${ev.id}/whatsapp/campaigns/preview`, { audience: { attendee_type_ids: [VIP] } });
  eq(r.data.eligible, 2, 'only the two eligible VIPs');
});

console.log('\ncreate & edit');
let campId;
await t('a campaign needs a name', async () => {
  const r = await api('POST', `/events/${ev.id}/whatsapp/campaigns`, { name: '  ' });
  eq(r.status, 400);
});
await t('create returns a draft with an empty report', async () => {
  const r = await api('POST', `/events/${ev.id}/whatsapp/campaigns`,
    { name: `t-${RUN} launch`, template_id: tpl.id, audience: { attendee_type_ids: [VIP] } });
  eq(r.status, 201); eq(r.data.status, 'draft'); eq(r.data.report.attempted, 0);
  campId = r.data.id;
});
await t('a draft can be edited', async () => {
  const r = await api('PATCH', `/whatsapp/campaigns/${campId}`, { name: `t-${RUN} renamed` });
  eq(r.status, 200); eq(r.data.name, `t-${RUN} renamed`);
});

console.log('\nscheduling refuses what cannot send');
await t('refused while the server has no Meta number', async () => {
  const r = await api('POST', `/whatsapp/campaigns/${campId}/schedule`, {});
  eq(r.status, 400);
  assert.ok(r.data.blockers.some(b => /connected on this server/.test(b)), r.data.error);
});
// From here the server is "configured" and the event switched on.
// The tenant has no number of its own, so it needs the shared-number grant.
process.env.WHATSAPP_TOKEN = 'test'; process.env.WHATSAPP_PHONE_NUMBER_ID = '123';
await pool.query(`UPDATE events SET whatsapp_enabled=true WHERE id=$1`, [ev.id]);
const { rows: [{ whatsapp_shared_number_allowed: sharedBefore }] } = await pool.query(
  `SELECT whatsapp_shared_number_allowed FROM tenants WHERE id=$1`, [ev.tenant_id]);
await pool.query(`UPDATE tenants SET whatsapp_shared_number_allowed=true WHERE id=$1`, [ev.tenant_id]);

await t('refused when the chosen template is only a draft', async () => {
  const { rows: [c] } = await pool.query(
    `INSERT INTO whatsapp_campaigns (event_id, template_id, template_name, name, audience, status)
     VALUES ($1,$2,'x',$3,'{}','draft') RETURNING id`, [ev.id, draftTpl.id, `t-${RUN} draftpl`]);
  const r = await api('POST', `/whatsapp/campaigns/${c.id}/schedule`, {});
  eq(r.status, 400);
  assert.ok(r.data.blockers.some(b => /approved/.test(b)), r.data.error);
});
await t('refused when no template is chosen at all', async () => {
  const { rows: [c] } = await pool.query(
    `INSERT INTO whatsapp_campaigns (event_id, name, audience, status) VALUES ($1,$2,'{}','draft') RETURNING id`,
    [ev.id, `t-${RUN} notpl`]);
  const r = await api('POST', `/whatsapp/campaigns/${c.id}/schedule`, {});
  eq(r.status, 400);
  assert.match(r.data.error, /template/i);
});
await t('refused when the audience is empty', async () => {
  const { rows: [c] } = await pool.query(
    `INSERT INTO whatsapp_campaigns (event_id, template_id, template_name, name, audience, status)
     VALUES ($1,$2,'x',$3,$4,'draft') RETURNING id`,
    [ev.id, tpl.id, `t-${RUN} empty`, JSON.stringify({ statuses: ['rejected'] })]); // nobody rejected
  const r = await api('POST', `/whatsapp/campaigns/${c.id}/schedule`, {});
  eq(r.status, 400);
  assert.ok(r.data.blockers.some(b => /No opted-in/.test(b)), r.data.error);
});

console.log('\ndispatch sends exactly the eligible set');
await t('send-now messages the eligible VIPs, skips the rest, marks sent', async () => {
  // schedule now via the route (kicks the injected dispatch spy)
  const before = spy.calls;
  const r = await api('POST', `/whatsapp/campaigns/${campId}/schedule`, {});
  eq(r.status, 200); eq(r.data.status, 'scheduled');
  assert.ok(spy.calls > before, 'send-now should have kicked the dispatcher');

  // The spy uses the REAL sender by default; run a controlled dispatch with a
  // fake sender so we can assert exactly who was messaged.
  const s = fakeSender();
  const out = await dispatchDueCampaigns(pool, { send: s.fn });
  const mine = out.find(o => o.id === campId);
  eq(mine.sent, 2, 'exactly the two eligible VIPs'); eq(mine.failed, 0);
  const toed = s.calls.map(c => c.to).sort();
  assert.deepEqual(toed, ['+201001110001', '+201001110002'], 'normalized VIP numbers only');
  const { rows: [c2] } = await pool.query(`SELECT status FROM whatsapp_campaigns WHERE id=$1`, [campId]);
  eq(c2.status, 'sent');
});
await t('a message row is written per recipient, tagged with the campaign', async () => {
  const { rows } = await pool.query(`SELECT registrant_id, status FROM whatsapp_messages WHERE campaign_id=$1`, [campId]);
  eq(rows.length, 2);
  assert.ok(rows.every(r => r.status === 'sent'));
});
await t('running dispatch again messages nobody (idempotent)', async () => {
  await pool.query(`UPDATE whatsapp_campaigns SET status='scheduled', scheduled_at=now() WHERE id=$1`, [campId]);
  const s = fakeSender();
  await dispatchDueCampaigns(pool, { send: s.fn });
  eq(s.calls.length, 0, 'nobody should be messaged twice');
});

console.log('\nreporting reflects webhook receipts');
await t('delivered/read receipts roll up into the campaign report', async () => {
  const { rows } = await pool.query(`SELECT meta_message_id FROM whatsapp_messages WHERE campaign_id=$1 ORDER BY id`, [campId]);
  // Simulate what the webhook does: advance one to delivered, one to read.
  await pool.query(`UPDATE whatsapp_messages SET status='delivered' WHERE meta_message_id=$1`, [rows[0].meta_message_id]);
  await pool.query(`UPDATE whatsapp_messages SET status='read' WHERE meta_message_id=$1`, [rows[1].meta_message_id]);
  const rep = await campaignReport(pool, campId);
  eq(rep.attempted, 2);
  eq(rep.delivered, 2, 'read implies delivered');
  eq(rep.read, 1);
  eq(rep.sent, 2, 'both left the server');
  eq(rep.failed, 0);
});

console.log('\nfailures and resuming');
await t('a failed send is counted, and the campaign still completes', async () => {
  const { rows: [c] } = await pool.query(
    `INSERT INTO whatsapp_campaigns (event_id, template_id, template_name, name, audience, status, scheduled_at)
     VALUES ($1,$2,$3,$4,$5,'scheduled',now() - interval '1 second') RETURNING id`,
    [ev.id, tpl.id, `camp_${RUN}`, `t-${RUN} withfail`, JSON.stringify({ attendee_type_ids: [VIP] })]);
  const s = fakeSender({ failFor: ['+201001110002'] });
  const out = await dispatchDueCampaigns(pool, { send: s.fn });
  const mine = out.find(o => o.id === c.id);
  eq(mine.sent, 1); eq(mine.failed, 1);
  const rep = await campaignReport(pool, c.id);
  eq(rep.failed, 1); eq(rep.sent, 1);
  const { rows: [row] } = await pool.query(`SELECT status FROM whatsapp_campaigns WHERE id=$1`, [c.id]);
  eq(row.status, 'sent', 'a partial failure still finishes the run');
});
await t('the per-tick cap sends a slice and resumes on the next tick', async () => {
  const { rows: [c] } = await pool.query(
    `INSERT INTO whatsapp_campaigns (event_id, template_id, template_name, name, audience, status, scheduled_at)
     VALUES ($1,$2,$3,$4,$5,'scheduled',now() - interval '1 second') RETURNING id`,
    [ev.id, tpl.id, `camp_${RUN}`, `t-${RUN} paced`, JSON.stringify({ attendee_type_ids: [VIP] })]);
  const s = fakeSender();
  const o1 = await dispatchDueCampaigns(pool, { send: s.fn, perTick: 1 });
  eq(o1.find(x => x.id === c.id).processed, 1, 'first tick sends one');
  let { rows: [r1] } = await pool.query(`SELECT status FROM whatsapp_campaigns WHERE id=$1`, [c.id]);
  eq(r1.status, 'sending', 'still sending between ticks');
  const o2 = await dispatchDueCampaigns(pool, { send: s.fn, perTick: 1 });
  eq(o2.find(x => x.id === c.id).processed, 1, 'second tick sends the other');
  let { rows: [r2] } = await pool.query(`SELECT status FROM whatsapp_campaigns WHERE id=$1`, [c.id]);
  eq(r2.status, 'sent');
  eq(s.calls.length, 2, 'two messages total, no duplication across ticks');
});

console.log('\npause / cancel');
await t('a cancelled campaign sends nothing', async () => {
  const { rows: [c] } = await pool.query(
    `INSERT INTO whatsapp_campaigns (event_id, template_id, template_name, name, audience, status, scheduled_at)
     VALUES ($1,$2,$3,$4,$5,'scheduled',now() - interval '1 second') RETURNING id`,
    [ev.id, tpl.id, `camp_${RUN}`, `t-${RUN} cancel`, JSON.stringify({ attendee_type_ids: [VIP] })]);
  const cr = await api('POST', `/whatsapp/campaigns/${c.id}/cancel`, {});
  eq(cr.status, 200); eq(cr.data.status, 'cancelled');
  const s = fakeSender();
  await dispatchDueCampaigns(pool, { send: s.fn });
  eq(s.calls.length, 0, 'a cancelled campaign is not claimable');
});
await t('pause then resume goes back to scheduled', async () => {
  const { rows: [c] } = await pool.query(
    `INSERT INTO whatsapp_campaigns (event_id, template_id, template_name, name, audience, status, scheduled_at)
     VALUES ($1,$2,$3,$4,$5,'scheduled',now()+interval '1 hour') RETURNING id`,
    [ev.id, tpl.id, `camp_${RUN}`, `t-${RUN} pause`, JSON.stringify({ attendee_type_ids: [VIP] })]);
  const p = await api('POST', `/whatsapp/campaigns/${c.id}/pause`, {});
  eq(p.data.status, 'paused');
  const rs = await api('POST', `/whatsapp/campaigns/${c.id}/resume`, {});
  eq(rs.data.status, 'scheduled');
});

console.log('\nownership');
await t('another tenant cannot see or schedule my campaign', async () => {
  const { rows: [o] } = await pool.query(`SELECT id, tenant_id FROM users WHERE tenant_id <> $1 LIMIT 1`, [ev.tenant_id]);
  const otok = jwt.sign({ id: o.id, tenant_id: o.tenant_id, type: 'tenant_user' }, 'test-secret');
  const r = await fetch(`http://localhost:4771/dashboard/api/whatsapp/campaigns/${campId}`,
    { headers: { Authorization: `Bearer ${otok}` } });
  eq(r.status, 404);
});
await t('delete is refused for a sent campaign, allowed for a draft', async () => {
  const del = await api('DELETE', `/whatsapp/campaigns/${campId}`);   // campId is 'sent'
  eq(del.status, 409);
  const { rows: [d] } = await pool.query(
    `INSERT INTO whatsapp_campaigns (event_id, name, status) VALUES ($1,$2,'draft') RETURNING id`, [ev.id, `t-${RUN} tmp`]);
  const del2 = await api('DELETE', `/whatsapp/campaigns/${d.id}`);
  eq(del2.status, 200);
});

await cleanup();
await pool.query(`UPDATE events SET whatsapp_enabled=false WHERE id=$1`, [ev.id]);
await pool.query(`UPDATE tenants SET whatsapp_shared_number_allowed=$2 WHERE id=$1`, [ev.tenant_id, sharedBefore]);
delete process.env.WHATSAPP_TOKEN; delete process.env.WHATSAPP_PHONE_NUMBER_ID;
console.log(`\n${pass} passed\n`);
srv.close(); await pool.end();
