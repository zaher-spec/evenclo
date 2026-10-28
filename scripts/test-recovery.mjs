// scripts/test-recovery.mjs — abandoned-registration recovery (recovery.js, 111).
//
//   node scripts/test-recovery.mjs      (DATABASE_URL, else /tmp:5433)
//
// The guardrails: no draft without the opt-in; two reminders at most (an hour,
// then a day), never a third; nothing sent once the organizer turns it off or
// the address registers; drafts gone after 14 days; the link brings back what
// was typed; the email carries no discount and no countdown.
import crypto from 'node:crypto';
import express from 'express';
import cookieParser from 'cookie-parser';
import pg from 'pg';
import { reminderDue, cleanDraftValues, runRecovery, completeDraft } from '../recovery.js';
import { renderFormHtml } from '../form-renderer.js';

let ok = 0, fail = 0;
const t = (n, c, extra = '') => { if (c) { console.log('  ok   ' + n); ok++; } else { console.log('  FAIL ' + n + ' ' + extra); fail++; } };
const ago = (min) => new Date(Date.now() - min * 60000);

console.log('\nwhen a reminder is due');
t('nothing in the first hour', reminderDue({ reminders_sent: 0, last_saved_at: ago(59) }) === 0);
t('the first after an hour', reminderDue({ reminders_sent: 0, last_saved_at: ago(61) }) === 1);
t('the second a day after the save', reminderDue({ reminders_sent: 1, last_saved_at: ago(24 * 60), last_reminded_at: ago(23 * 60 + 1) }) === 2);
t('not the second an hour after the first', reminderDue({ reminders_sent: 1, last_saved_at: ago(120), last_reminded_at: ago(60) }) === 0);
t('never a third', reminderDue({ reminders_sent: 2, last_saved_at: ago(100000), last_reminded_at: ago(100000) }) === 0);
const id = crypto.randomUUID();
t('a draft keeps short answers by field id only', JSON.stringify(cleanDraftValues({ [id]: 'Cairo', x: 'y', [crypto.randomUUID()]: 'a'.repeat(600) })) === JSON.stringify({ [id]: 'Cairo' }));

process.env.ALLOW_EVENT_ID_HEADER = '1';
process.env.JWT_SECRET = 'test-secret';
const { personalizePublicRoutes } = await import('../routes/personalize.js');
const { default: publicRoutes } = await import('../routes/public.js');
const { resolveEvent } = await import('../auth.js');
const pool = process.env.DATABASE_URL
  ? new pg.Pool({ connectionString: process.env.DATABASE_URL })
  : new pg.Pool({ host: '/tmp', port: 5433, user: 'postgres', database: 'evenclo' });
const tag = 'recover-' + crypto.randomBytes(3).toString('hex');
const { rows: [tenant] } = await pool.query(`SELECT tenant_id AS id FROM events WHERE slug = 'payment-test'`);
const { rows: [ev] } = await pool.query(
  `INSERT INTO events (tenant_id, title, slug, personalization) VALUES ($1,$2,$2,$3) RETURNING *`,
  [tenant.id, tag, { enabled: true, recovery: true }]);
const { rows: [field] } = await pool.query(
  `INSERT INTO event_registration_fields (event_id, label, field_type, sort_order) VALUES ($1,'City','text',5) RETURNING *`, [ev.id]);

const app = express(); app.set('trust proxy', true); app.use(express.json()); app.use(cookieParser());
app.use(resolveEvent(pool)); app.use((q, _r, n) => { q.lang = 'en'; n(); });
app.use('/api', publicRoutes(pool)); app.use('/api', personalizePublicRoutes(pool));
const srv = app.listen(0); const port = srv.address().port;
const post = (path, body) => fetch(`http://127.0.0.1:${port}/api${path}`, { method: 'POST',
  headers: { 'Content-Type': 'application/json', 'X-Event-ID': ev.id, 'X-Forwarded-For': '10.80.1.1' }, body: JSON.stringify(body) });
const sentTo = [];
const send = async (m) => { sentTo.push(m); return { ok: true }; };
const mail = `${tag}@x.test`;
const backdate = (min, col = 'last_saved_at') => pool.query(`UPDATE registration_drafts SET ${col} = now() - make_interval(mins => $2) WHERE event_id = $1`, [ev.id, min]);

try {
  await pool.query(`DELETE FROM rate_limit_counters WHERE bucket LIKE '%10.80.1.1%'`);
  console.log('\nthe draft');
  t('saved when the box is ticked', (await post('/registration/draft', { email: mail, values: { [field.id]: 'Giza' } })).status === 200);
  const { rows: [d] } = await pool.query(`SELECT * FROM registration_drafts WHERE event_id = $1`, [ev.id]);
  t('holds what was typed and a link token', d && d.data.values[field.id] === 'Giza' && d.token.length >= 32);
  await post('/registration/draft', { email: mail, remind: false });
  t('unticking deletes it', !(await pool.query(`SELECT 1 FROM registration_drafts WHERE event_id = $1`, [ev.id])).rows.length);
  await post('/registration/draft', { email: mail, values: { [field.id]: 'Giza' } });
  t('a bad address is answered like any other', (await post('/registration/draft', { email: 'nope' })).status === 200);

  console.log('\nthe reminders');
  await runRecovery(pool, { send });
  t('none in the first hour', sentTo.length === 0);
  await backdate(61);
  await runRecovery(pool, { send });
  t('the first after an hour', sentTo.length === 1 && sentTo[0].toEmail === mail);
  const link = (sentTo[0].html.match(/href="([^"]+resume=[^"]+)"/) || [])[1] || '';
  t('it links back to the form with the draft', /\/register\?resume=/.test(link), link);
  t('no discount, no countdown, no scarcity', !/%|discount|off|hurry|left|only \d|expires? in/i.test(sentTo[0].html.replace(/style="[^"]*"/g, '')));
  await runRecovery(pool, { send });
  t('not again on the next sweep', sentTo.length === 1);
  await backdate(23 * 60 + 1, 'last_reminded_at');
  await runRecovery(pool, { send });
  t('the second a day later, saying it is the last', sentTo.length === 2 && /last reminder/.test(sentTo[1].html));
  await backdate(10 * 24 * 60, 'last_reminded_at');
  await runRecovery(pool, { send });
  t('never a third', sentTo.length === 2);
  const parallel = await Promise.all([1, 2, 3].map(() => runRecovery(pool, { send })));
  t('overlapping sweeps send nothing twice', sentTo.length === 2 && parallel.every(p => p.sent === 0));

  console.log('\nthe way back');
  const { rows: [d2] } = await pool.query(`SELECT * FROM registration_drafts WHERE event_id = $1`, [ev.id]);
  const html = renderFormHtml({ event: ev, types: [], steps: [], fields: [field, { id: crypto.randomUUID(), field_key: 'email', label: 'Email', field_type: 'email' }],
    resume: { email: d2.email, ...d2.data } });
  t('the form comes back filled in', html.includes('value="Giza"') && html.includes(`value="${mail}"`));
  const reg = await post('/registrants', { full_name: 'Came Back', email: mail.toUpperCase() });
  t('registering deletes the draft', reg.status < 300 && !(await pool.query(`SELECT 1 FROM registration_drafts WHERE event_id = $1`, [ev.id])).rows.length, String(reg.status));
  const { rows: [rec] } = await pool.query(`SELECT * FROM registration_recoveries WHERE event_id = $1`, [ev.id]);
  t('and counts a recovery after two reminders, without the address', rec && rec.reminders === 2 && !('email' in rec));
  await post('/registration/draft', { email: mail, values: {} });
  t('a registered address gets no new draft', !(await pool.query(`SELECT 1 FROM registration_drafts WHERE event_id = $1`, [ev.id])).rows.length);

  console.log('\nswitches and time');
  await post('/registration/draft', { email: 'second-' + mail, values: {} });
  await backdate(61);
  await pool.query(`UPDATE events SET personalization = $2 WHERE id = $1`, [ev.id, { enabled: true, recovery: false }]);
  await runRecovery(pool, { send });
  t('turned off: nothing is sent', sentTo.length === 2);
  t('turned off: the form no longer offers the box', !renderFormHtml({ event: { ...ev, personalization: { recovery: false } }, types: [], steps: [], fields: [] }).includes('Email me a link'));
  t('turned off: no new drafts', (await post('/registration/draft', { email: 'third-' + mail })).status === 404);
  await backdate(15 * 24 * 60);
  await runRecovery(pool, { send });
  t('a draft is gone after 14 days', !(await pool.query(`SELECT 1 FROM registration_drafts WHERE event_id = $1`, [ev.id])).rows.length);
  await completeDraft(pool, ev.id, 'nobody@x.test');
  t('finishing with no draft records nothing', (await pool.query(`SELECT count(*)::int n FROM registration_recoveries WHERE event_id = $1`, [ev.id])).rows[0].n === 1);
} finally {
  srv.close();
  await pool.query(`DELETE FROM registration_drafts WHERE event_id = $1`, [ev.id]);
  await pool.query(`DELETE FROM registration_responses WHERE registrant_id IN (SELECT id FROM registrants WHERE event_id = $1)`, [ev.id]).catch(() => {});
  await pool.query(`DELETE FROM registrants WHERE event_id = $1`, [ev.id]);
  await pool.query(`DELETE FROM event_registration_fields WHERE event_id = $1`, [ev.id]);
  await pool.query(`DELETE FROM events WHERE id = $1`, [ev.id]);
  await pool.end();
}
console.log(`\n${ok} passed${fail ? `, ${fail} failed` : ''}`);
if (fail) process.exitCode = 1;
