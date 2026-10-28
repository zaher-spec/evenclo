// scripts/test-subject-test.mjs — subject-line tests on scheduled emails and
// Mandrill's open webhook (subject-test.js, mandrill-webhook.js, migration 112).
//
//   node scripts/test-subject-test.mjs      (DATABASE_URL, else /tmp:5433)
//
// Mandrill's send API is stubbed (globalThis.fetch), so the real
// processScheduledEmails runs both passes against the database.
import crypto from 'node:crypto';
import pg from 'pg';
import { assignTest, pickWinner, MIN_OPENS } from '../subject-test.js';
import { mandrillSignature, verifyMandrill, recordMandrillEvents } from '../mandrill-webhook.js';

let ok = 0, fail = 0;
const t = (n, c, extra = '') => { if (c) { console.log('  ok   ' + n); ok++; } else { console.log('  FAIL ' + n + ' ' + extra); fail++; } };

console.log('\nwho gets which subject');
const ids = [...Array(100)].map(() => crypto.randomUUID());
const a = assignTest(ids, 'job-1', 2, 20);
t('20% are in the test', a.size === 20);
t('split evenly between the subjects', [...a.values()].filter(v => v === 0).length === 10);
t('the same people on a retry', JSON.stringify([...assignTest(ids, 'job-1', 2, 20)]) === JSON.stringify([...a]));
t('a different email picks different people', JSON.stringify([...assignTest(ids, 'job-2', 2, 20).keys()]) !== JSON.stringify([...a.keys()]));
t('a tiny audience still tries every subject once', assignTest(ids.slice(0, 3), 'j', 3, 20).size === 3);

console.log('\nthe winner');
t(`fewer than ${MIN_OPENS} opens: no winner, the original goes`, JSON.stringify(pickWinner([{ sent: 10, opened: 4 }, { sent: 10, opened: 5 }])) === JSON.stringify({ variant: 0, decided: false }));
t('the better open rate wins', pickWinner([{ sent: 50, opened: 10 }, { sent: 50, opened: 20 }]).variant === 1);
t('a tie keeps the original', pickWinner([{ sent: 50, opened: 10 }, { sent: 50, opened: 10 }]).variant === 0);

console.log('\nthe webhook signature');
const params = { mandrill_events: '[]' };
const sig = mandrillSignature('k', 'https://x/internal/webhooks/mandrill', params);
t('a correct signature verifies', verifyMandrill('k', 'https://x/internal/webhooks/mandrill', params, sig));
t('a wrong key does not', !verifyMandrill('other', 'https://x/internal/webhooks/mandrill', params, sig));
t('a changed body does not', !verifyMandrill('k', 'https://x/internal/webhooks/mandrill', { mandrill_events: '[{}]' }, sig));
t('no key configured: nothing verifies', !verifyMandrill('', 'https://x', params, sig));

// ── both passes, for real ──
const pool = process.env.DATABASE_URL
  ? new pg.Pool({ connectionString: process.env.DATABASE_URL })
  : new pg.Pool({ host: '/tmp', port: 5433, user: 'postgres', database: 'evenclo' });
process.env.MANDRILL_API_KEY = 'test';
const realFetch = globalThis.fetch;
const sends = [];
globalThis.fetch = async (url, opts) => {
  if (!String(url).includes('mandrillapp.com')) return realFetch(url, opts);
  const m = JSON.parse(opts.body).message;
  const id = 'm-' + sends.length;
  sends.push({ to: m.to[0].email, subject: m.subject, id });
  return { json: async () => [{ status: 'sent', _id: id }] };
};
const { processScheduledEmails } = await import('../email-templates.js');

const tag = 'subj-' + crypto.randomBytes(3).toString('hex');
const { rows: [tenant] } = await pool.query(`SELECT tenant_id AS id FROM events WHERE slug = 'payment-test'`);
const { rows: [ev] } = await pool.query(`INSERT INTO events (tenant_id, title, slug) VALUES ($1,$2,$2) RETURNING id`, [tenant.id, tag]);
const { rows: [tpl] } = await pool.query(
  `INSERT INTO email_templates (event_id, name, subject, body_html) VALUES ($1,'Reminder','See you Tuesday','<p>Hi</p>') RETURNING id`, [ev.id]);
for (let i = 0; i < 50; i++) await pool.query(
  `INSERT INTO registrants (event_id, email, full_name, status, qr_code) VALUES ($1,$2,$3,'confirmed',$4)`,
  [ev.id, `${tag}-${i}@x.test`, 'Person ' + i, crypto.randomUUID()]);
const { rows: [job] } = await pool.query(
  `INSERT INTO scheduled_emails (event_id, template_id, trigger_type, send_at, subject_variants, test_hours, test_pct)
   VALUES ($1,$2,'custom', now() - interval '1 minute', $3, 3, 40) RETURNING id`, [ev.id, tpl.id, ['Your badge is ready']]);
const mine = () => sends.filter(s => s.to.startsWith(tag));

try {
  console.log('\nthe test pass');
  await processScheduledEmails(pool, { maxJobs: 20 });
  let { rows: [j] } = await pool.query(`SELECT * FROM scheduled_emails WHERE id = $1`, [job.id]);
  t('40% get it now, the job waits for the rest', mine().length === 20 && j.status === 'testing' && j.winner_at > new Date(), `${mine().length} ${j.status}`);
  t('both subjects went out, ten each', mine().filter(s => s.subject === 'See you Tuesday').length === 10);
  await processScheduledEmails(pool, { maxJobs: 20 });
  t('nothing more before winner_at', mine().length === 20);

  console.log('\nopens arrive');
  const second = mine().filter(s => s.subject === 'Your badge is ready');
  const n = await recordMandrillEvents(pool, [
    ...second.slice(0, 8).map(s => ({ event: 'open', ts: Math.floor(Date.now() / 1000), msg: { _id: s.id } })),
    ...mine().filter(s => s.subject === 'See you Tuesday').slice(0, 3).map(s => ({ event: 'open', msg: { _id: s.id } })),
    { event: 'open', msg: { _id: second[0].id } },                    // a second open of the same message
    { event: 'bounce', msg: { _id: second[1].id } },                  // not ours to keep
  ]);
  t('each first open lands on its send row', n === 12, String(n));
  const { rows: [o] } = await pool.query(`SELECT count(opened_at)::int n FROM communications_log WHERE scheduled_email_id = $1`, [job.id]);
  t('a repeat open counts once', o.n === 11, String(o.n));

  console.log('\nthe rest');
  await pool.query(`UPDATE scheduled_emails SET winner_at = now() - interval '1 minute' WHERE id = $1`, [job.id]);
  await processScheduledEmails(pool, { maxJobs: 20 });
  ({ rows: [j] } = await pool.query(`SELECT * FROM scheduled_emails WHERE id = $1`, [job.id]));
  const rest = mine().slice(20);
  t('the other 30 get it', rest.length === 30 && j.status === 'sent' && j.sent_count === 50, `${rest.length} ${j.status} ${j.sent_count}`);
  t('all with the subject that opened best', rest.every(s => s.subject === 'Your badge is ready') && j.winner_variant === 1 && j.winner_decided);
  t('nobody got it twice', new Set(mine().map(s => s.to)).size === 50);
} finally {
  globalThis.fetch = realFetch;
  await pool.query(`DELETE FROM communications_log WHERE event_id = $1`, [ev.id]);
  await pool.query(`DELETE FROM scheduled_emails WHERE event_id = $1`, [ev.id]);
  await pool.query(`DELETE FROM email_templates WHERE event_id = $1`, [ev.id]);
  await pool.query(`DELETE FROM registrants WHERE event_id = $1`, [ev.id]);
  await pool.query(`DELETE FROM events WHERE id = $1`, [ev.id]);
  await pool.end();
}
console.log(`\n${ok} passed${fail ? `, ${fail} failed` : ''}`);
if (fail) process.exitCode = 1;
