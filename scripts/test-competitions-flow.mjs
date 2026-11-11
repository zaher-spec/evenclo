// test-competitions-flow.mjs — the whole competition flow against real Postgres.
//   DATABASE_URL=postgres://postgres@localhost:5433/evenclo node scripts/test-competitions-flow.mjs
//   (or with the /tmp socket default, like the other DB tests)
//
// Organizer: create, enter people and a team (one typed in, so registered on
// the spot), judges, a scored round and a head-to-head final, go live, open,
// close, publish, override after publishing, replace, finish. Judges: score,
// replay, vote; a non-judge is refused. Attendees: line-ups only, never a
// score, qualifiers only once published. Another tenant's admin: 404.
process.env.JWT_SECRET = process.env.JWT_SECRET || 'competitions-flow-test';
process.env.ALLOW_EVENT_ID_HEADER = '1';   // drive the public router over localhost
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import express from 'express';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import pg from 'pg';
import competitionRoutes, { competitionsAdminRoutes } from '../routes/competitions.js';

const pool = process.env.DATABASE_URL
  ? new pg.Pool({ connectionString: process.env.DATABASE_URL })
  : new pg.Pool({ host: '/tmp', port: 5433, user: 'postgres', database: 'evenclo' });
const one = async (sql, p) => (await pool.query(sql, p)).rows[0];

const ev = await one(`SELECT * FROM events WHERE slug = 'payment-test'`);
assert.ok(ev, 'seeded event payment-test');
const owner = await one(`SELECT * FROM users WHERE tenant_id = $1 AND role IN ('owner','admin') AND is_active LIMIT 1`, [ev.tenant_id]);
const stranger = await one(`SELECT * FROM users WHERE tenant_id <> $1 AND role IN ('owner','admin') AND is_active LIMIT 1`, [ev.tenant_id]);
assert.ok(owner && stranger, 'an owner here and an admin of another tenant');

const tag = crypto.randomBytes(3).toString('hex');
const reg = async (name) => one(
  `INSERT INTO registrants (event_id, email, full_name, status, qr_code) VALUES ($1,$2,$3,'confirmed',$4) RETURNING *`,
  [ev.id, `${name.toLowerCase().replace(/\W/g, '')}-${tag}@test.local`, name, crypto.randomUUID()]);
const [salma, karim, omar, judgeA, judgeB, viewer] = await Promise.all(
  ['Salma Hegazy', 'Karim Saad', 'Omar Fathy', 'Mona Adel', 'Hany Lotfy', 'Rana Samir'].map(reg));

const tenantTok = u => jwt.sign({ type: 'tenant_user', id: u.id, tenant_id: u.tenant_id, role: u.role }, process.env.JWT_SECRET);
const appTok = r => jwt.sign({ sub: r.id, event_id: ev.id, type: 'attendee' }, process.env.JWT_SECRET, { audience: 'attendee' });

const app = express();
app.use(express.json()); app.use(cookieParser());
app.use('/dashboard/api', competitionsAdminRoutes(pool));
app.use('/api', competitionRoutes(pool));
app.use((err, req, res, next) => { console.error(err); res.status(500).json({ error: err.message }); });
const srv = app.listen(0);
await new Promise(r => srv.once('listening', r));
const base = `http://127.0.0.1:${srv.address().port}`;

async function call(who, method, path, body) {
  const headers = { 'Content-Type': 'application/json', 'X-Event-ID': ev.id };
  headers.Authorization = 'Bearer ' + (who.tenant_id && who.role ? tenantTok(who) : appTok(who));
  const res = await fetch(base + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
const admin = (m, p, b) => call(owner, m, '/dashboard/api' + p, b);
const ok = async (p, code = 200) => { const r = await p; assert.equal(r.status, code, JSON.stringify(r.body)); return r.body; };

let compId;
try {
  const comp = await ok(admin('POST', `/events/${ev.id}/competitions`, { name: 'Pitch battle ' + tag }), 201);
  compId = comp.id;

  // ── participants ──
  const eSalma = await ok(admin('POST', `/competitions/${compId}/entries`, { members: [{ registrant_id: salma.id }] }), 201);
  const eKarim = await ok(admin('POST', `/competitions/${compId}/entries`, { members: [{ registrant_id: karim.id }] }), 201);
  const newEmail = `nour-${tag}@test.local`;
  const eTeam = await ok(admin('POST', `/competitions/${compId}/entries`, {
    team_name: 'Team Delta', members: [{ registrant_id: omar.id }, { full_name: 'Nour Adel', email: newEmail }] }), 201);
  const nour = await one(`SELECT * FROM registrants WHERE event_id = $1 AND email = $2`, [ev.id, newEmail]);
  assert.ok(nour, 'a typed-in member is registered for the event');
  const eLate = await ok(admin('POST', `/competitions/${compId}/entries`, { members: [{ full_name: 'Late Comer', email: `late-${tag}@test.local` }] }), 201);

  assert.equal((await admin('POST', `/competitions/${compId}/entries`, { members: [{ registrant_id: salma.id }] })).status, 409, 'one entry per person');
  assert.equal((await admin('POST', `/competitions/${compId}/entries`, { members: [{ registrant_id: judgeA.id }, { registrant_id: judgeB.id }] })).status, 400, 'a team needs a name');

  // ── judges ──
  await ok(admin('POST', `/competitions/${compId}/judges`, { registrant_id: judgeA.id }), 201);
  await ok(admin('POST', `/competitions/${compId}/judges`, { registrant_id: judgeB.id }), 201);
  assert.equal((await admin('POST', `/competitions/${compId}/judges`, { registrant_id: salma.id })).status, 409, 'a participant cannot judge');

  // ── rounds ──
  assert.equal((await admin('PATCH', `/competitions/${compId}`, { status: 'live' })).status, 400, 'no rounds, not live');
  const r1 = await ok(admin('POST', `/competitions/${compId}/rounds`, {
    type: 'score', name: 'Heats', criteria: [{ label: 'Idea' }, { label: 'Pitch' }], scale_max: 10, advance_count: 2, location: 'Main stage' }), 201);
  const r2 = await ok(admin('POST', `/competitions/${compId}/rounds`, { type: 'h2h', name: 'Final' }), 201);
  const [cA, cB] = r1.criteria.map(c => c.id);

  // A draft is invisible in the app.
  assert.equal((await call(viewer, 'GET', `/api/competitions/${compId}`)).status, 404);

  await ok(admin('PATCH', `/competitions/${compId}`, { status: 'live' }));
  let d = await ok(admin('GET', `/competitions/${compId}`));
  assert.equal(d.lineup.filter(l => l.round_id === r1.id).length, 4, 'round 1 is everyone');

  // Withdraw the late one; their round-1 place goes with them.
  await ok(admin('PATCH', `/competition-entries/${eLate.id}`, { status: 'withdrawn' }));
  d = await ok(admin('GET', `/competitions/${compId}`));
  assert.equal(d.lineup.filter(l => l.round_id === r1.id).length, 3);

  // ── the attendee view before anything is decided ──
  let v = await ok(call(viewer, 'GET', `/api/competitions/${compId}`));
  assert.equal(v.judging, null, 'a spectator is not a judge');
  assert.equal(v.competition.rounds[0].lineup.length, 3);
  assert.equal(v.competition.rounds[1].lineup, null);

  // ── judging round 1 ──
  const score = (j, e, a, b) => call(j, 'POST', `/api/competitions/${compId}/score`, { round_id: r1.id, entry_id: e, scores: { [cA]: a, [cB]: b } });
  assert.equal((await score(judgeA, eSalma.id, 5, 5)).status, 409, 'not open yet');
  await ok(admin('POST', `/competition-rounds/${r1.id}/open`));
  assert.equal((await score(viewer, eSalma.id, 5, 5)).status, 403, 'not a judge');
  assert.equal((await score(judgeA, eLate.id, 5, 5)).status, 404, 'not in this round');
  assert.equal((await score(judgeA, eSalma.id, 11, 5)).status, 400, 'over the scale');
  await ok(score(judgeA, eSalma.id, 9, 9));
  await ok(score(judgeA, eSalma.id, 9, 8));   // a replay off bad wifi: an update
  await ok(score(judgeA, eKarim.id, 6, 6));
  await ok(score(judgeA, eTeam.id, 7, 7));
  await ok(score(judgeB, eSalma.id, 8, 8));
  await ok(score(judgeB, eKarim.id, 4, 4));
  await ok(score(judgeB, eTeam.id, 7, 8));
  const n = await one(`SELECT COUNT(*)::int AS n FROM competition_scores WHERE round_id = $1 AND judge_id = $2 AND entry_id = $3`, [r1.id, judgeA.id, eSalma.id]);
  assert.equal(n.n, 1, 'one score per judge per entry');

  const jv = await ok(call(judgeA, 'GET', `/api/competitions/${compId}`));
  assert.equal(jv.judging.length, 1);
  assert.deepEqual(jv.judging[0].entries.find(e => e.id === eSalma.id).my_scores, { [cA]: 9, [cB]: 8 }, 'their own marks');
  assert.ok(!JSON.stringify(jv).includes('"total"'), 'no totals for a judge either');

  // ── close: drafted, still hidden; publish: shown ──
  await ok(admin('POST', `/competition-rounds/${r1.id}/close`));
  d = await ok(admin('GET', `/competitions/${compId}`));
  const q = Object.fromEntries(d.lineup.filter(l => l.round_id === r1.id).map(l => [l.entry_id, l.qualified]));
  assert.deepEqual(q, { [eSalma.id]: true, [eTeam.id]: true, [eKarim.id]: false });
  assert.equal(Number(d.lineup.find(l => l.entry_id === eSalma.id).total), 16.5, 'mean of 17 and 16');
  v = await ok(call(viewer, 'GET', `/api/competitions/${compId}`));
  assert.equal(v.competition.rounds[0].qualified, null, 'closed is not published');
  assert.ok(!/"total"|"scores"|"qualified":\[/.test(JSON.stringify(v)), 'nothing drafted leaks');

  await ok(admin('POST', `/competition-rounds/${r1.id}/publish`));
  v = await ok(call(viewer, 'GET', `/api/competitions/${compId}`));
  assert.deepEqual(v.competition.rounds[0].qualified.map(e => e.id).sort(), [eSalma.id, eTeam.id].sort());
  assert.equal(v.competition.rounds[1].lineup.length, 2, 'the final line-up is who went through');
  assert.equal((await one(`SELECT status FROM competition_entries WHERE id = $1`, [eKarim.id])).status, 'eliminated');
  assert.ok(!JSON.stringify(v).includes('"total"'), 'still no scores after publishing');

  // ── override after publishing: Karim in, then out again ──
  await ok(admin('PATCH', `/competition-rounds/${r1.id}/lineup/${eKarim.id}`, { qualified: true }));
  d = await ok(admin('GET', `/competitions/${compId}`));
  assert.equal(d.lineup.filter(l => l.round_id === r2.id).length, 3, 'next round follows the override');
  assert.equal(d.entries.find(e => e.id === eKarim.id).status, 'active');
  await ok(admin('PATCH', `/competition-rounds/${r1.id}/lineup/${eKarim.id}`, { qualified: false }));
  d = await ok(admin('GET', `/competitions/${compId}`));
  assert.equal(d.lineup.filter(l => l.round_id === r2.id).length, 2);

  // ── the final: pair, replace, vote, override, publish ──
  assert.equal((await admin('POST', `/competition-rounds/${r2.id}/open`)).status, 409, 'no matches yet');
  await ok(admin('PUT', `/competition-rounds/${r2.id}/matches`, { pairs: [[eSalma.id, eTeam.id]] }));
  // Replace the team with Karim, then put the team back: the match follows both times.
  await ok(admin('POST', `/competition-rounds/${r2.id}/lineup`, { entry_id: eKarim.id, replace_entry_id: eTeam.id }), 201);
  d = await ok(admin('GET', `/competitions/${compId}`));
  assert.equal(d.matches.find(m => m.round_id === r2.id).entry_b, eKarim.id);
  await ok(admin('POST', `/competition-rounds/${r2.id}/lineup`, { entry_id: eTeam.id, replace_entry_id: eKarim.id }), 201);
  d = await ok(admin('GET', `/competitions/${compId}`));
  const match = d.matches.find(m => m.round_id === r2.id);
  assert.equal(match.entry_b, eTeam.id);

  v = await ok(call(viewer, 'GET', `/api/competitions/${compId}`));
  assert.equal(v.competition.rounds[1].matches[0].b.name, 'Team Delta', 'pairs are public');

  await ok(admin('POST', `/competition-rounds/${r2.id}/open`));
  const vote = (j, e) => call(j, 'POST', `/api/competitions/${compId}/vote`, { match_id: match.id, entry_id: e });
  assert.equal((await vote(judgeA, eKarim.id)).status, 400, 'only one of the two');
  await ok(vote(judgeA, eTeam.id));
  await ok(vote(judgeB, eTeam.id));
  await ok(vote(judgeB, eSalma.id));   // changed their mind: an update
  await ok(admin('POST', `/competition-rounds/${r2.id}/close`));
  d = await ok(admin('GET', `/competitions/${compId}`));
  assert.equal(d.matches.find(m => m.id === match.id).winner_entry_id, null, 'a 1–1 tie is left to the organizer');
  assert.equal((await admin('POST', `/competition-rounds/${r2.id}/publish`)).status, 409, 'undecided');
  await ok(admin('PATCH', `/competition-matches/${match.id}`, { winner_entry_id: eTeam.id }));
  await ok(admin('POST', `/competition-rounds/${r2.id}/publish`));

  v = await ok(call(viewer, 'GET', `/api/competitions/${compId}`));
  assert.equal(v.competition.status, 'done', 'publishing the last round finishes it');
  assert.deepEqual(v.competition.winners.map(w => w.name), ['Team Delta']);
  assert.ok(!JSON.stringify(v).includes('winner_entry_id'), 'no match internals');
  const list = await ok(call(viewer, 'GET', `/api/competitions`));
  assert.ok(list.competitions.some(c => c.id === compId));

  // ── another tenant ──
  const s = await call(stranger, 'GET', `/dashboard/api/competitions/${compId}`);
  assert.equal(s.status, 404, 'another tenant cannot see it');
  assert.equal((await call(stranger, 'POST', `/dashboard/api/competition-rounds/${r1.id}/open`)).status, 404);

  console.log('test-competitions-flow: ok');
} finally {
  if (compId) await pool.query(`DELETE FROM competitions WHERE id = $1`, [compId]);
  await pool.query(`DELETE FROM registrants WHERE event_id = $1 AND email LIKE $2`, [ev.id, `%-${tag}@test.local`]);
  srv.close(); await pool.end();
}
