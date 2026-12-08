// scripts/test-outreach-flow.mjs — the outreach cron end to end, on real Postgres,
// with Gmail and Claude faked at fetch. Guards: enrolment by the 6-16 week window,
// one send per run and the To/threading headers, a Claude first line held 24h,
// any reply (even "unsubscribe") only stopping the sequence, a bounce, the staging redirect, and the opt-out link's token.
//   DATABASE_URL=postgres://postgres@localhost:5433/evenclo node scripts/test-outreach-flow.mjs
import assert from 'node:assert/strict';
import pg from 'pg';

process.env.JWT_SECRET ||= 'test-secret';
Object.assign(process.env, {
  OUTREACH_GMAIL_CLIENT_ID: 'id', OUTREACH_GMAIL_CLIENT_SECRET: 'secret', OUTREACH_GMAIL_REFRESH_TOKEN: 'rt',
  OUTREACH_FROM_EMAIL: 'zeyad@try.example', OUTREACH_FROM_NAME: 'Zeyad', OUTREACH_SEND_LIVE: '1',
  ANTHROPIC_API_KEY: 'test-key',
});

// ── fake Gmail + Claude ──
const sent = []; const replies = new Map(); let bounced = [];
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  if (u.startsWith('https://oauth2.googleapis.com/token')) return json({ access_token: 'at', expires_in: 3600 });
  if (u.includes('api.anthropic.com')) {
    return json({ id: 'msg', type: 'message', role: 'assistant', model: 'x', stop_reason: 'end_turn', stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: 'text', text: '"Your Lift Expo moved to the larger hall this year."' }] });
  }
  const g = u.replace('https://gmail.googleapis.com/gmail/v1/users/me', '');
  if (g === '/messages/send') {
    const body = JSON.parse(opts.body);
    const raw = Buffer.from(body.raw.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
    const id = `m${sent.length + 1}`;
    const threadId = body.threadId || `t${sent.length + 1}`;
    sent.push({ id, threadId, raw });
    return json({ id, threadId });
  }
  let m;
  if ((m = /^\/messages\/(m\d+)\?format=metadata&metadataHeaders=Message-ID/.exec(g))) {
    return json({ payload: { headers: [{ name: 'Message-ID', value: `<${m[1]}@mail.gmail.com>` }] } });
  }
  if ((m = /^\/threads\/([^?]+)/.exec(g))) {
    return json({ messages: [{ payload: { headers: [{ name: 'From', value: 'Zeyad <zeyad@try.example>' }] }, snippet: 'ours' },
      ...(replies.get(m[1]) || []).map(text => ({ payload: { headers: [{ name: 'From', value: 'Them <them@org.test>' }] }, snippet: text }))] });
  }
  if (g.startsWith('/messages?q=')) return json({ messages: bounced.map((a, i) => ({ id: `b${i}` })) });
  if ((m = /^\/messages\/b(\d+)\?/.exec(g))) return json({ payload: { headers: [{ name: 'X-Failed-Recipients', value: bounced[Number(m[1])] }] } });
  throw new Error(`unexpected fetch ${u}`);
};

const { runOutreach, verifyUnsub, unsubToken } = await import('../outreach.js');
const { cairoDay } = await import('../outreach-rules.js');

const pool = new pg.Pool(process.env.DATABASE_URL
  ? { connectionString: process.env.DATABASE_URL }
  : { host: '/tmp', port: 5433, user: 'postgres', database: 'evenclo' });

const clean = async () => {
  await pool.query(`DELETE FROM outreach_suppressions WHERE email LIKE '%@zz-test.example'`);
  await pool.query(`DELETE FROM outreach_leads WHERE organizer LIKE 'zz-test %'`);
  await pool.query(`DELETE FROM outreach_campaigns WHERE name LIKE 'zz-test%'`);
};
const addDays = d => { const x = new Date(Date.now() + d * 86400000); return cairoDay(x); };
const lead = async (name, extra) => (await pool.query(
  `INSERT INTO outreach_leads (organizer, score, contact_name, email, next_event_name, next_event_date, campaign_id, hook)
   VALUES ($1, 4.5, 'Dr. Mona Said', $2, 'Lift Expo', $3, $4, $5) RETURNING id`,
  [name, extra.email, extra.date, extra.campaign, extra.hook || null])).rows[0].id;
const status = async id => (await pool.query(`SELECT status FROM outreach_leads WHERE id = $1`, [id])).rows[0].status;
const steps = async id => (await pool.query(`SELECT step, status, first_line, due_at FROM outreach_steps WHERE lead_id = $1 ORDER BY step`, [id])).rows;
// A Sunday 10:30 Cairo, for the send window. Enrolment reads the DB clock for dates, so leads are dated from today.
const SUNDAY = new Date('2026-12-06T08:30:00Z');
const later = mins => new Date(SUNDAY.getTime() + mins * 60000);
// Every run is in the send window; clear the gap and cap between runs by backdating what was sent.
const backdate = () => pool.query(`UPDATE outreach_steps SET sent_at = sent_at - interval '1 day' WHERE status = 'sent'`);

let paused = [];
try {
  await clean();
  // Other rows in a shared test DB must not be sent to: pause them for this run.
  paused = (await pool.query(
    `UPDATE outreach_campaigns SET active = false WHERE active AND name NOT LIKE 'zz-test%' RETURNING id`)).rows.map(r => r.id);

  const { rows: [tpl] } = await pool.query(
    `INSERT INTO outreach_campaigns (name, lang, first_line_mode, subject, body1, body2, body3, active)
     VALUES ('zz-test template', 'en', 'template', '{{event}}, {{event_date}}', 'Hi {{first_name}},\n{{first_line}}\nAbout {{event}}.\n{{sender_name}}',
             'Following up, {{first_name}}.', 'Closing the loop on {{event}}.', true) RETURNING id`);
  const { rows: [cl] } = await pool.query(
    `INSERT INTO outreach_campaigns (name, lang, first_line_mode, subject, body1, body2, body3, active)
     VALUES ('zz-test claude', 'en', 'claude_hold', '{{event}}', 'Hi {{first_name}},\n{{first_line}}\n{{sender_name}}', 'Again.', 'Last.', true) RETURNING id`);

  const inWindow = await lead('zz-test in window', { email: 'a@zz-test.example', date: addDays(60), campaign: tpl.id });
  const tooSoon = await lead('zz-test too soon', { email: 'b@zz-test.example', date: addDays(20), campaign: tpl.id });
  const optOut = await lead('zz-test says stop', { email: 'c@zz-test.example', date: addDays(70), campaign: tpl.id });
  const claude = await lead('zz-test claude', { email: 'd@zz-test.example', date: addDays(80), campaign: cl.id, hook: 'Moved to the larger hall.' });
  const noHook = await lead('zz-test no hook', { email: 'e@zz-test.example', date: addDays(80), campaign: cl.id });

  // Run 1: enrol, draft, send exactly one.
  let r = await runOutreach(pool, SUNDAY);
  assert.equal(r.enrolled, 3);
  assert.equal(r.drafted, 1);
  assert.equal(r.sent, 1);
  assert.equal(await status(tooSoon), 'new');
  assert.equal((await pool.query(`SELECT blocked_reason FROM outreach_leads WHERE id = $1`, [tooSoon])).rows[0].blocked_reason, 'event too close');
  assert.equal((await pool.query(`SELECT blocked_reason FROM outreach_leads WHERE id = $1`, [noHook])).rows[0].blocked_reason, 'needs a hook for Claude');

  // The Claude line is drafted, quotes stripped, and held 24h.
  const cs = await steps(claude);
  assert.equal(cs[0].first_line, 'Your Lift Expo moved to the larger hall this year.');
  assert.ok(new Date(cs[0].due_at) - Date.now() > 23 * 3600 * 1000);

  const first = sent[0];
  assert.match(first.raw, /^To: <(a|c)@zz-test\.example>$/m);
  assert.match(first.raw, /^List-Unsubscribe: <https:\/\/dashboard\..+\/outreach\/unsubscribe\?t=\d+\.[\w-]{22}>$/m);
  const body = Buffer.from(first.raw.split('\r\n\r\n')[1].replace(/\r\n/g, ''), 'base64').toString('utf8');
  assert.match(body, /^Hi Mona,\nAbout Lift Expo\.\nZeyad\n\n--\nUnsubscribe: https:\/\/dashboard\./);

  // The gap: a second run straight away sends nothing.
  r = await runOutreach(pool, later(1));
  assert.equal(r.sent, 0);

  // Run 3: the other template lead goes.
  await backdate();
  r = await runOutreach(pool, later(2));
  assert.equal(r.sent, 1);
  assert.equal(sent.length, 2);

  // Step 2 of the first lead threads on step 1.
  const aId = /a@zz-test/.test(sent[0].raw) ? inWindow : optOut;
  await pool.query(`UPDATE outreach_steps SET due_at = now() - interval '1 minute' WHERE lead_id = $1 AND step = 2`, [aId]);
  await backdate();
  r = await runOutreach(pool, later(3));
  assert.equal(r.sent, 1);
  assert.match(sent[2].raw, /^In-Reply-To: <m1@mail\.gmail\.com>$/m);
  assert.match(sent[2].raw, /^Subject: Re: Lift Expo, /m);
  assert.equal(sent[2].threadId, sent[0].threadId);

  // Replies: one says yes, one says unsubscribe (a reply, so no opt-out); a bounce.
  const thread = async id => (await pool.query(`SELECT gmail_thread_id FROM outreach_leads WHERE id = $1`, [id])).rows[0].gmail_thread_id;
  replies.set(await thread(inWindow), ['Sure, Tuesday works']);
  replies.set(await thread(optOut), ['Please unsubscribe me']);
  bounced = ['d@zz-test.example'];
  await pool.query(`UPDATE outreach_leads SET status = 'active' WHERE id = $1`, [claude]); // already is; bounces read active leads
  r = await runOutreach(pool, later(40));
  assert.equal(r.replies, 2);
  assert.equal(await status(inWindow), 'replied');
  assert.equal(await status(optOut), 'replied');
  assert.equal(await status(claude), 'bounced');
  assert.ok((await steps(inWindow)).every(s => s.status !== 'queued'));
  const sup = (await pool.query(`SELECT email, reason FROM outreach_suppressions WHERE email LIKE '%@zz-test.example' ORDER BY email`)).rows;
  assert.deepEqual(sup, [{ email: 'd@zz-test.example', reason: 'bounce' }]);

  // A suppressed address is never enrolled again, whatever its status says.
  await pool.query(`UPDATE outreach_leads SET status = 'new' WHERE id = $1`, [claude]);
  r = await runOutreach(pool, later(41));
  assert.equal((await pool.query(`SELECT blocked_reason FROM outreach_leads WHERE id = $1`, [claude])).rows[0].blocked_reason, 'suppressed');

  // Off production, every email goes to the test inbox.
  process.env.OUTREACH_SEND_LIVE = '';
  process.env.OUTREACH_TEST_TO = 'me@zz-test.example';
  await pool.query(`UPDATE outreach_steps SET due_at = now() - interval '1 minute' WHERE lead_id = $1 AND step = 3 AND status = 'queued'`, [inWindow]);
  await pool.query(`UPDATE outreach_leads SET status = 'active' WHERE id = $1`, [inWindow]);
  await pool.query(`UPDATE outreach_steps SET status = 'queued' WHERE lead_id = $1 AND step = 3`, [inWindow]);
  await pool.query(`UPDATE outreach_steps SET due_at = now() - interval '1 minute' WHERE lead_id = $1 AND step = 3`, [inWindow]);
  await backdate();
  r = await runOutreach(pool, later(42));
  assert.equal(r.sent, 1);
  assert.match(sent.at(-1).raw, /^To: <me@zz-test\.example>$/m);
  assert.match(sent.at(-1).raw, /^Subject: \[test to a@zz-test\.example\]/m);
  assert.equal(await status(inWindow), 'done');

  // The opt-out token.
  assert.equal(verifyUnsub(unsubToken(42)), 42);
  assert.equal(verifyUnsub(unsubToken(42).replace(/^42/, '43')), null);
  assert.equal(verifyUnsub('42.short'), null);

  console.log('test-outreach-flow: all assertions passed');
} finally {
  await pool.query(`UPDATE outreach_campaigns SET active = true WHERE id = ANY($1::int[])`, [paused]).catch(() => {});
  await clean();
  await pool.end();
}
