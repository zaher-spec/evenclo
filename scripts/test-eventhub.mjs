// scripts/test-eventhub.mjs — EventHub (routes/eventhub.js, routes/hub-admin.js)
// against the local Postgres: sign-up and sign-in by code, the agency domain
// rule, profiles, the licence fence in search, review decisions, shortlists,
// requests answered by link, the client waitlist and the sweep. Mail is caught
// at the Mandrill fetch. Files are not uploaded (no bucket here); the media rows
// a real upload would write are inserted directly.
//   node --import file:///D:/PostgreSQL/evenclo-test/pg-local.mjs scripts/test-eventhub.mjs
import express from 'express'; import pg from 'pg'; import jwt from 'jsonwebtoken'; import cookieParser from 'cookie-parser';
process.env.JWT_SECRET = 'test-secret';
process.env.EVENTHUB_HOST = 'localhost';
process.env.MANDRILL_API_KEY = 'test-key';
const { eventhubRoutes } = await import('../routes/eventhub.js');
const { hubAdminRoutes, runHubSweep } = await import('../routes/hub-admin.js');

const sent = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opts) => {
  if (!String(url).includes('mandrillapp.com')) return realFetch(url, opts);
  sent.push(JSON.parse(opts.body).message);
  return { ok: true, status: 200, json: async () => [{ status: 'sent', _id: 'test' }], text: async () => '' };
};

const pool = new pg.Pool({ host: '/tmp', port: 5433, user: 'postgres', database: 'evenclo' });
const D = 'hubtest-nova.test', D2 = 'hubtest-other.test';
const cleanup = async () => {
  await pool.query(`DELETE FROM hub_providers WHERE domain IN ($1,$2) OR id IN (SELECT provider_id FROM hub_people WHERE email LIKE '%@hubtest-%' OR email LIKE 'hubtest-%')`, [D, D2]);
  await pool.query(`DELETE FROM hub_codes WHERE email LIKE '%hubtest%'`);
  await pool.query(`DELETE FROM hub_client_waitlist WHERE email LIKE '%hubtest%'`);
  await pool.query(`DELETE FROM hub_requests WHERE title LIKE 'HUBTEST%'`);
  await pool.query(`DELETE FROM hub_shortlists WHERE name LIKE 'HUBTEST%'`);
  await pool.query(`DELETE FROM rate_limit_counters WHERE bucket LIKE 'hub-%'`);
  await pool.query(`DELETE FROM employees WHERE email = 'hubtest-emp@test.local'`);
};
await cleanup();

const app = express(); app.use(express.json()); app.use(cookieParser());
app.use(eventhubRoutes(pool));
app.use('/admin/api', hubAdminRoutes(pool));
app.use((err, req, res, next) => { console.error(err); res.status(500).json({ error: err.message }); });
const srv = app.listen(4851);
const BASE = 'http://localhost:4851';
const ADMIN = 'http://127.0.0.1:4851'; // the dashboard host in production; the hub host 404s /admin
let ok = 0;
const t = (n, c, extra) => { if (c) { console.log('  ok  ' + n); ok++; } else { console.log('  FAIL ' + n, extra ?? ''); process.exitCode = 1; } };

const hub = async (who, m, p, b, headers = {}) => {
  const h = { 'Content-Type': 'application/json', ...headers };
  if (who?.cookie) h.Cookie = who.cookie;
  const r = await fetch(BASE + '/hub/api' + p, { method: m, headers: h, body: b ? JSON.stringify(b) : undefined });
  const set = r.headers.get('set-cookie');
  if (set && who && /evenclo_hub=[^;]+/.test(set)) who.cookie = set.match(/evenclo_hub=[^;]+/)[0];
  return { status: r.status, body: await r.json().catch(() => ({})) };
};
const codeFor = (email) => { const m = [...sent].reverse().find((x) => x.to[0].email === email && /\d{6}$/.test(x.subject)); return m?.subject.slice(-6); };
async function signUp(email, kind, extra = {}) {
  const who = {};
  const s = await hub(who, 'POST', '/auth/start', { email, kind });
  if (s.status !== 200) return { who, start: s };
  const v = await hub(who, 'POST', '/auth/verify', { email, kind, code: codeFor(email), consent: true, name: extra.name || 'Test' });
  return { who, start: s, verify: v };
}

try {
  // ── host gate and pages
  let r = await fetch(BASE + '/'); const home = await r.text();
  t('the home page answers on the hub host, with the client waitlist', r.status === 200 && home.includes('id="wl"'));
  r = await fetch('http://127.0.0.1:4851/');
  t('another host falls through the router', r.status === 404 && !(await r.text()).includes('EventHub'));
  r = await fetch(BASE + '/server.js');
  t('anything else on the hub host is a 404 page, never a repo file', r.status === 404 && (await r.text()).includes('<!DOCTYPE html>'));
  r = await fetch(BASE + '/hub/api/taxonomy');
  t('the taxonomy is public', r.status === 200 && (await r.json()).SERVICES.some((s) => s.key === 'ushers'));

  // ── agency sign-up
  r = await hub({}, 'POST', '/auth/start', { email: 'hubtest@gmail.com', kind: 'agency' });
  t('an agency cannot sign up with a gmail address', r.status === 400 && /company email/.test(r.body.error));
  const ownerEmail = `mona@${D}`;
  const owner = {};
  await hub(owner, 'POST', '/auth/start', { email: ownerEmail, kind: 'agency' });
  const code1 = codeFor(ownerEmail);
  t('a code is emailed', /^\d{6}$/.test(code1 || ''));
  r = await hub(owner, 'POST', '/auth/verify', { email: ownerEmail, kind: 'agency', code: code1 });
  t('sign-up without consent is refused before the code is spent', r.status === 400 && /agree/.test(r.body.error));
  r = await hub(owner, 'POST', '/auth/verify', { email: ownerEmail, kind: 'agency', code: code1, consent: true, name: 'Mona' });
  t('with consent the agency is created and signed in', r.status === 200 && !!owner.cookie);
  r = await hub(owner, 'GET', '/me');
  t('the agency is a draft on its email domain, owner approved', r.body.provider?.kind === 'agency' && r.body.provider.domain === D && r.body.provider.status === 'draft' && r.body.person.role === 'owner');
  r = await hub({ cookie: owner.cookie }, 'POST', '/auth/verify', { email: ownerEmail, code: code1 });
  t('a code works once', r.status === 401);

  // ── second person from the same domain joins and waits
  const mailsBefore = sent.length;
  const mem = await signUp(`karim@${D}`, 'agency', { name: 'Karim' });
  t('a colleague from the same domain joins the agency', mem.verify.status === 200 && mem.verify.body.joined != null);
  t('the owner is emailed about it', sent.slice(mailsBefore).some((m) => m.to[0].email === ownerEmail && /join/.test(m.subject)));
  r = await hub(mem.who, 'GET', '/me');
  t('until approved the member sees only a waiting note', r.status === 200 && r.body.person.approved === false && !r.body.provider);
  r = await hub(mem.who, 'PUT', '/me/profile', { name: 'Hijack' });
  t('and cannot edit', r.status === 403);
  const team = (await hub(owner, 'GET', '/me')).body.team;
  const memId = team.find((x) => x.email === `karim@${D}`).id;
  r = await hub(mem.who, 'POST', `/me/team/${memId}/approve`, {});
  t('a member cannot approve themself', r.status === 403);
  r = await hub(owner, 'POST', `/me/team/${memId}/approve`, {});
  t('the owner approves them', r.status === 200 && (await hub(mem.who, 'GET', '/me')).body.person.approved === true);

  // ── sign-in with an unknown address
  const before = sent.length;
  r = await hub({}, 'POST', '/auth/start', { email: 'hubtest-nobody@x.test' });
  const nobody = sent.slice(before)[0];
  t('signing in with an unknown address answers 200 and mails a pointer, not a code', r.status === 200 && nobody && !/\d{6}$/.test(nobody.subject)
    && !(await pool.query(`SELECT 1 FROM hub_codes WHERE email = 'hubtest-nobody@x.test'`)).rows.length);

  // ── five wrong guesses kill a code
  await hub({}, 'POST', '/auth/start', { email: ownerEmail });
  const good = codeFor(ownerEmail);
  for (let i = 0; i < 5; i++) await hub({}, 'POST', '/auth/verify', { email: ownerEmail, code: good === '000000' ? '111111' : '000000' });
  r = await hub({}, 'POST', '/auth/verify', { email: ownerEmail, code: good });
  t('after five wrong guesses the right code no longer works', r.status === 401);

  // ── agency profile
  r = await hub(owner, 'PUT', '/me/profile', { name: 'Nova Stage', website: `https://www.${D}`, city: 'Cairo', cities: ['Cairo', 'Riyadh'], team_size: '25-49', founded_year: 2016, languages: ['ar', 'en'] });
  const ag = (await hub(owner, 'GET', '/me')).body;
  t('the website on the email domain earns the badge', r.status === 200 && ag.provider.domain_verified === true);
  r = await hub(owner, 'PUT', '/me/services', { services: [{ service_key: 'hosts', unit: 'person_day', price_from: 520, currency: 'SAR', headcount: 40 }, { service_key: 'av', unit: 'event', price_from: 85000 }] });
  t('agency services save with a headcount for people roles', r.status === 200);
  await pool.query(`INSERT INTO hub_media (provider_id, kind, url) VALUES ($1,'link','https://a.test/1'), ($1,'portfolio','https://a.test/2.jpg')`, [ag.provider.id]);
  r = await hub(owner, 'POST', '/me/submit', {});
  t('a complete agency is sent for review', r.status === 200, r.body);
  r = await hub(owner, 'POST', '/me/submit', {});
  t('it cannot be sent twice', r.status === 409);

  // ── cross-site requests
  r = await hub(owner, 'PUT', '/me/profile', { name: 'Evil' }, { Origin: 'https://some-event.evenclo.com' });
  t('a write from another origin is refused even with the cookie', r.status === 403);
  r = await hub(owner, 'GET', '/me', null, { Origin: 'https://some-event.evenclo.com' });
  t('and so is reading the profile', r.status === 403);

  // ── freelancers: a host who also does security
  const free = await signUp('hubtest-layla@hubtest-mail.test', 'freelancer', { name: 'Layla' });
  t('a freelancer signs up with any address', free.verify.status === 200);
  const fr = free.who;
  await hub(fr, 'PUT', '/me/services', { services: [{ service_key: 'hosts', unit: 'day', price_from: 650, currency: 'SAR' }, { service_key: 'event_security', unit: 'shift', price_from: 400, currency: 'SAR' }] });
  r = await hub(fr, 'PUT', '/me/profile', { name: 'Layla A', headline: 'Registration host', phone: '+966 50 000 0000', city: 'Riyadh', country: 'SA', cities: ['Riyadh'], languages: ['ar', 'en'], years_experience: 5,
    details: { gender: 'female', height_cm: 168, past_events: ['Expo A', 'Summit B'], work_status: 'resident', security_years: 3, rigging_cert: true } });
  let me = (await hub(fr, 'GET', '/me')).body;
  t('role fields are kept only for her roles and the Gulf', me.provider.details.gender === 'female' && me.provider.details.work_status === 'resident'
    && me.provider.details.security_years === 3 && me.provider.details.rigging_cert === undefined);
  const fid = me.provider.id;
  await pool.query(`INSERT INTO hub_media (provider_id, kind, url) VALUES ($1,'photo','https://a.test/p.jpg')`, [fid]);
  r = await hub(fr, 'POST', '/me/submit', {});
  t('without a security licence she cannot be sent for review', r.status === 400 && r.body.missing?.includes('licence:event_security'));
  const { rows: [lic] } = await pool.query(`INSERT INTO hub_media (provider_id, kind, file_object, service_key, licence_no, expires_on) VALUES ($1,'licence','hub/x/y.pdf','event_security','L-1', current_date + 200) RETURNING id`, [fid]);
  r = await hub(fr, 'POST', '/me/submit', {});
  t('with one she can', r.status === 200, r.body);
  await hub(fr, 'PUT', '/me/availability', { availability: 'available' });
  const { body: bl } = await hub(fr, 'POST', '/me/blocked', { from_date: '2027-03-12', to_date: '2027-03-14', note: 'booked' });
  r = await hub(owner, 'DELETE', `/me/blocked/${bl.id}`);
  t("one provider cannot delete another's booked dates", (await pool.query(`SELECT 1 FROM hub_blocked_dates WHERE id = $1`, [bl.id])).rows.length === 1);
  r = await hub(owner, 'GET', `/me/media/${lic.id}/file`);
  t("one provider cannot read another's private file", r.status === 404);

  // ── staff
  const { rows: [emp] } = await pool.query(`INSERT INTO employees (email, password_hash, first_name, last_name, is_active) VALUES ('hubtest-emp@test.local','x','T','E',true) RETURNING id`);
  const tok = jwt.sign({ type: 'employee', id: emp.id }, 'test-secret');
  const adm = async (m, p, b) => {
    const r2 = await fetch(ADMIN + '/admin/api/hub' + p, { method: m, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` }, body: b ? JSON.stringify(b) : undefined });
    const ct = r2.headers.get('content-type') || '';
    // Read CSV as bytes: Response.text() strips the BOM this checks for.
    return { status: r2.status, body: ct.includes('json') ? await r2.json() : Buffer.from(await r2.arrayBuffer()).toString('utf8') };
  };
  r = await fetch(ADMIN + '/admin/api/hub/providers');
  t('staff routes need an employee', r.status === 401);
  r = await adm('GET', '/providers?status=pending');
  t('both wait in the review queue', [ag.provider.id, fid].every((id) => r.body.some((x) => x.id === id)));
  r = await adm('POST', `/providers/${fid}/decision`, { decision: 'changes' });
  t('asking for changes needs a note', r.status === 400);
  const mb = sent.length;
  r = await adm('POST', `/providers/${fid}/decision`, { decision: 'approve' });
  await adm('POST', `/providers/${ag.provider.id}/decision`, { decision: 'approve' });
  t('approving emails the provider', r.status === 200 && sent.slice(mb).some((m) => m.to[0].email === 'hubtest-layla@hubtest-mail.test' && /approved/.test(m.subject)));

  r = await adm('GET', '/search?service=event_security&city=riyadh');
  t('an unchecked licence keeps her out of a security search', r.status === 200 && !r.body.some((x) => x.id === fid));
  r = await adm('GET', '/search?service=hosts&city=Riyadh&gender=female');
  const hit = r.body.find((x) => x.id === fid);
  t('she is found as a host, without the unlicensed service listed', !!hit && hit.services.every((s) => s.service_key !== 'event_security'));
  await adm('POST', `/media/${lic.id}/check`, { checked: true });
  r = await adm('GET', '/search?service=event_security&city=riyadh');
  t('once staff check the licence she is found for security', r.body.some((x) => x.id === fid));
  await pool.query(`UPDATE hub_media SET expires_on = current_date - 1 WHERE id = $1`, [lic.id]);
  r = await adm('GET', '/search?service=event_security');
  t('an expired licence drops her out again', !r.body.some((x) => x.id === fid));
  r = await adm('GET', '/search?service=hosts&free_from=2027-03-13&free_to=2027-03-20');
  t('booked dates keep her out of a search for those dates', !r.body.some((x) => x.id === fid));
  r = await adm('GET', '/search?service=hosts&free_from=2027-04-01');
  t('and in for other dates', r.body.some((x) => x.id === fid));
  r = await adm('GET', '/search?group=staff&kind=agency&currency=SAR&max_price=600');
  t('agencies are found by group, price and currency', r.body.some((x) => x.id === ag.provider.id));
  r = await adm('GET', '/search?group=staff&currency=SAR&max_price=500');
  t('and not above the price', !r.body.some((x) => x.id === ag.provider.id));
  r = await adm('GET', '/search.csv?service=hosts');
  t('the CSV export has a BOM for Excel and the phone as text', r.status === 200 && r.body.charCodeAt(0) === 0xFEFF && r.body.includes("'+966"));
  r = await adm('GET', `/media/${lic.id}/file`);
  const audit = (await pool.query(`SELECT 1 FROM audit_log WHERE action = 'hub.file_view' AND target_id = $1`, [lic.id])).rows.length;
  t('a staff file view is audited even when the file is missing', audit === 1);

  // ── an approved agency that renames goes back to review
  await hub(owner, 'PUT', '/me/profile', { name: 'Nova Stage Events', website: `https://www.${D}`, city: 'Cairo', cities: ['Cairo'], team_size: '25-49', founded_year: 2016 });
  t('renaming an approved agency sends it back to review', (await pool.query(`SELECT status FROM hub_providers WHERE id = $1`, [ag.provider.id])).rows[0].status === 'pending');
  await adm('POST', `/providers/${ag.provider.id}/decision`, { decision: 'approve' });

  // ── shortlists and requests
  const { body: sl } = await adm('POST', '/shortlists', { name: 'HUBTEST Riyadh hosts' });
  const draftFree = await signUp('hubtest-draft@hubtest-mail.test', 'freelancer');
  const draftId = (await hub(draftFree.who, 'GET', '/me')).body.provider.id;
  await adm('POST', `/shortlists/${sl.id}/items`, { provider_ids: [fid, ag.provider.id, draftId] });
  const rb = sent.length;
  r = await adm('POST', '/requests', { title: 'HUBTEST Registration hosts', body: '08:00–18:00', city: 'Riyadh', starts_on: '2027-03-12', ends_on: '2027-03-14', shortlist_id: sl.id, target_count: 10 });
  t('a request goes to approved providers only', r.status === 200 && r.body.recipients === 2, r.body);
  const reqId = r.body.id;
  const mail = sent.slice(rb).find((m) => m.to[0].email === 'hubtest-layla@hubtest-mail.test');
  const token = mail?.html.match(/\/r\/([A-Za-z0-9_-]+)/)?.[1];
  t('each email carries an answer link', !!token);
  r = await hub({}, 'GET', `/r/${token}`);
  t('the link shows the request', r.status === 200 && r.body.title === 'HUBTEST Registration hosts');
  r = await hub({}, 'POST', `/r/${token}`, { answer: 'yes', note: 'Can do all three days' });
  t('and answers it without signing in', r.status === 200);
  r = await hub({}, 'GET', `/r/not-a-real-token-but-long-enough`);
  t('a made-up token finds nothing', r.status === 404);
  r = await hub(owner, 'POST', `/me/requests/${reqId}/answer`, { answer: 'no' });
  t('a signed-in provider answers from the page', r.status === 200);
  r = await hub(draftFree.who, 'POST', `/me/requests/${reqId}/answer`, { answer: 'yes' });
  t('a provider it was not sent to cannot answer it', r.status === 404);
  r = await adm('GET', '/requests');
  const row = r.body.find((x) => x.id === reqId);
  t('staff see the count of yes and no', row.yes === 1 && row.no === 1 && row.sent === 2);
  await adm('POST', `/requests/${reqId}/close`);
  r = await hub({}, 'POST', `/r/${token}`, { answer: 'no' });
  t('a closed request takes no more answers', r.status === 404);

  // ── the client waitlist
  r = await hub({}, 'POST', '/waitlist', { name: 'Omar', email: 'hubtest-omar@client.test', company: '=cmd()', services: ['staff', 'security'], form_elapsed_ms: 5000 });
  const wb = sent.length;
  t('a client joins the waitlist', r.status === 200 && (await pool.query(`SELECT 1 FROM hub_client_waitlist WHERE email = 'hubtest-omar@client.test'`)).rows.length === 1);
  r = await hub({}, 'POST', '/waitlist', { name: 'Omar H', email: 'HUBTEST-omar@client.test', job_title: 'Ops lead', form_elapsed_ms: 5000 });
  const w = (await pool.query(`SELECT name, company, job_title FROM hub_client_waitlist WHERE lower(email) = 'hubtest-omar@client.test'`)).rows;
  t('joining twice updates the one row and sends no second email', r.status === 200 && w.length === 1 && w[0].name === 'Omar H' && w[0].company === '=cmd()' && w[0].job_title === 'Ops lead' && sent.length === wb);
  r = await hub({}, 'POST', '/waitlist', { name: 'Bot', email: 'hubtest-bot@client.test', form_elapsed_ms: 200 });
  t('an instant submit is dropped quietly', r.status === 200 && !(await pool.query(`SELECT 1 FROM hub_client_waitlist WHERE email = 'hubtest-bot@client.test'`)).rows.length);
  r = await hub({}, 'POST', '/waitlist', { name: 'X', email: 'nope' });
  t('a bad email is refused', r.status === 400);
  r = await adm('GET', '/waitlist');
  const wl = r.body.find((x) => x.email === 'hubtest-omar@client.test');
  t('staff see the waitlist', !!wl);
  r = await adm('GET', '/waitlist.csv');
  t('the waitlist CSV keeps a typed formula as text', r.body.includes("'=cmd()"));
  await adm('POST', `/waitlist/${wl.id}/contacted`, {});
  t('marking contacted is saved', !!(await pool.query(`SELECT contacted_at FROM hub_client_waitlist WHERE id = $1`, [wl.id])).rows[0].contacted_at);
  await adm('DELETE', `/waitlist/${wl.id}`);
  t('and a row can be erased', !(await pool.query(`SELECT 1 FROM hub_client_waitlist WHERE id = $1`, [wl.id])).rows.length);

  // ── the sweep
  await pool.query(`UPDATE hub_providers SET availability_confirmed_at = now() - interval '40 days', availability_reminded_at = NULL WHERE id = $1`, [fid]);
  await pool.query(`UPDATE hub_providers SET updated_at = now() - interval '200 days' WHERE id = $1`, [draftId]);
  const sb = sent.length;
  const s1 = await runHubSweep(pool);
  const s2 = await runHubSweep(pool);
  t('the sweep reminds a stale provider once', sent.slice(sb).filter((m) => m.to[0].email === 'hubtest-layla@hubtest-mail.test').length === 1 && s1.reminded >= 1);
  t('and deletes a draft untouched for 180 days', s1.drafts_deleted >= 1 && !(await pool.query(`SELECT 1 FROM hub_providers WHERE id = $1`, [draftId])).rows.length && s2.drafts_deleted === 0);

  // ── leaving
  r = await hub(mem.who, 'DELETE', '/me');
  t('a member leaving keeps the agency', r.status === 200 && (await pool.query(`SELECT 1 FROM hub_providers WHERE id = $1`, [ag.provider.id])).rows.length === 1);
  r = await hub(fr, 'DELETE', '/me');
  t('a freelancer deleting takes the whole profile with them', r.status === 200 && !(await pool.query(`SELECT 1 FROM hub_providers WHERE id = $1`, [fid])).rows.length);
  r = await hub(fr, 'GET', '/me');
  t('and the session is gone', r.status === 401);
} finally {
  await cleanup();
  srv.close(); await pool.end();
  console.log(`\n${ok} passed`);
}
