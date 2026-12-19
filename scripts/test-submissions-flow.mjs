// test-submissions-flow.mjs — the abstract submission flow end to end on real Postgres.
//   DATABASE_URL=postgres://postgres@localhost:5433/evenclo node scripts/test-submissions-flow.mjs
//
// Committee: call from a preset, rubric, open. Author: signs in by link, is
// refused until registered, drafts, adds a co-author, files. Committee:
// reviewers, conflicts, auto-assign. Reviewer: sees no author names, scores.
// Committee: decide, notify (a failed letter stays pending), publish the
// program twice (idempotent), abstract book, poster hall, judging. Another
// tenant's admin: 404 everywhere.
process.env.JWT_SECRET = process.env.JWT_SECRET || 'submissions-flow-test';
process.env.ALLOW_EVENT_ID_HEADER = '1';
process.env.MANDRILL_API_KEY = process.env.MANDRILL_API_KEY || 'stub';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import express from 'express';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import pg from 'pg';
import { resolveEvent } from '../auth.js';
import { issueLink } from '../submission-auth.js';
import submissionsAdminRoutes from '../routes/submissions-admin.js';
import reviewAdminRoutes from '../routes/review-admin.js';
import submissionsProgramRoutes from '../routes/submissions-program.js';
import submitRoutes from '../routes/submit.js';
import reviewRoutes from '../routes/review.js';
import judgingRoutes from '../routes/judging.js';
import postersRoutes from '../routes/posters.js';

const pool = process.env.DATABASE_URL
  ? new pg.Pool({ connectionString: process.env.DATABASE_URL })
  : new pg.Pool({ host: '/tmp', port: 5433, user: 'postgres', database: 'evenclo' });
const one = async (sql, p) => (await pool.query(sql, p)).rows[0];

// Mail: capture Mandrill, and fail on demand for one address.
const mail = []; let failFor = null;
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opts) => {
  if (String(url).includes('mandrillapp.com')) {
    const m = JSON.parse(opts.body).message;
    mail.push(m);
    const status = failFor && m.to[0].email === failFor ? 'rejected' : 'sent';
    return new Response(JSON.stringify([{ status, _id: 'x' }]));
  }
  return realFetch(url, opts);
};

const ev = await one(`SELECT * FROM events WHERE slug = 'payment-test'`);
assert.ok(ev, 'seeded event payment-test');
const owner = await one(`SELECT * FROM users WHERE tenant_id = $1 AND role IN ('owner','admin') AND is_active LIMIT 1`, [ev.tenant_id]);
const stranger = await one(`SELECT * FROM users WHERE tenant_id <> $1 AND role IN ('owner','admin') AND is_active LIMIT 1`, [ev.tenant_id]);
assert.ok(owner && stranger, 'an owner here and an admin of another tenant');
const tag = crypto.randomBytes(3).toString('hex');
const tenantTok = u => jwt.sign({ type: 'tenant_user', id: u.id, tenant_id: u.tenant_id, role: u.role }, process.env.JWT_SECRET);

const app = express();
app.use(express.json()); app.use(cookieParser());
app.use('/dashboard/api', submissionsAdminRoutes(pool));
app.use('/dashboard/api', reviewAdminRoutes(pool));
app.use('/dashboard/api', submissionsProgramRoutes(pool));
app.use(resolveEvent(pool));
app.use('/api', submitRoutes(pool));
app.use('/api', reviewRoutes(pool));
app.use('/api', judgingRoutes(pool));
app.use('/api', postersRoutes(pool));
app.use((err, req, res, next) => { res.status(500).json({ error: err.message }); });
const srv = app.listen(0);
await new Promise(r => srv.once('listening', r));
const base = `http://127.0.0.1:${srv.address().port}`;

async function call(bearer, method, path, body) {
  const headers = { 'Content-Type': 'application/json', 'X-Event-ID': ev.id };
  if (bearer) headers.Authorization = 'Bearer ' + bearer;
  const res = await fetch(base + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let json; try { json = JSON.parse(text); } catch { json = { text }; }
  return { status: res.status, body: json };
}
const admin = (m, p, b) => call(tenantTok(owner), m, '/dashboard/api' + p, b);
const other = (m, p, b) => call(tenantTok(stranger), m, '/dashboard/api' + p, b);
const ok = async (p, code = 200) => { const r = await p; assert.equal(r.status, code, JSON.stringify(r.body).slice(0, 400)); return r.body; };

let pass = 0, fail = 0;
async function step(label, fn) {
  try { await fn(); pass++; console.log(`  ok  ${label}`); }
  catch (err) { fail++; console.error(`FAIL  ${label}\n      ${err.message.slice(0, 600)}`); }
}

// Sign in the real way: an emailed link, redeemed through the route.
async function signIn(kind, id) {
  const link = await issueLink(pool, kind, id);
  const path = kind === 'submitter' ? '/api/submit/auth/redeem' : '/api/review/auth/redeem';
  return (await ok(call(null, 'POST', path, { token: link.token }))).token;
}

const authorEmail = `author-${tag}@test.local`;
const coEmail = `coauthor-${tag}@test.local`;
const prose = (n) => 'A sixty-two year old man presented with chest pain at rest and dyspnoea. '.repeat(n);
let callId, rubricId, author, subId, subId2, subId3, revA, revB, revC, jRubric, trackId;

try {
  await step('committee: create a call from the ESC preset, then 404 for another tenant', async () => {
    const c = await ok(admin('POST', `/events/${ev.id}/submission-calls`,
      { name: 'Clinical cases ' + tag, preset: 'esc_case', blind_mode: 'double' }), 201);
    callId = c.call.id;
    assert.equal(c.call.form_schema.length, 5);
    assert.equal(c.call.status, 'draft');
    assert.equal((await other('GET', `/submission-calls/${callId}`)).status, 404);
  });

  await step('committee: rubric with weighted criteria, attached; call opened', async () => {
    const r = await ok(admin('POST', '/rubrics', { name: 'Cases ' + tag, scale_min: 1, scale_max: 10,
      criteria: [{ label: 'Originality', weight: 2 }, { label: 'Clinical value', weight: 1 }],
      decision_thresholds: { accept_oral: 8, accept_poster: 6, reject_below: 6 } }), 201);
    rubricId = r.rubric.id;
    jRubric = (await ok(admin('POST', '/rubrics', { name: 'Judging ' + tag, criteria: [{ label: 'Delivery' }] }), 201)).rubric.id;
    await ok(admin('PATCH', `/submission-calls/${callId}`, { rubric_id: rubricId, judging_rubric_id: jRubric,
      status: 'open', poster_gallery: true, poster_gallery_audience: 'public' }));
  });

  await step('committee: eligibility rule, file limit, custom letter and a track save as JSON', async () => {
    const r = await ok(admin('PATCH', `/submission-calls/${callId}`, {
      eligibility_schema: [{ key: 'age', label: 'Age', kind: 'number', required: true, rule: { op: 'lte', value: '35' } }],
      config: { media_caps: { figure: 2 }, letters: { accept: { subject: 'Welcome aboard {{reference_code}}', body: 'Dear author,\n\n{{title}} is in.' } } } }));
    assert.ok(Array.isArray(r.call.eligibility_schema), 'eligibility stored as a JSON array');
    assert.equal(r.call.config.media_caps.figure, 2);
    trackId = (await ok(admin('POST', `/submission-calls/${callId}/tracks`, { name: 'Imaging' }), 201)).track.id;
  });

  await step('author: public call list shows the open call', async () => {
    const r = await ok(call(null, 'GET', '/api/submit/calls'));
    assert.ok(JSON.stringify(r).includes(callId));
  });

  await step('author: request-link always 200, creates the account', async () => {
    await ok(call(null, 'POST', '/api/submit/auth/request-link', { email: authorEmail, full_name: 'Dina Farouk' }));
    author = await one(`SELECT * FROM submitters WHERE lower(email) = $1`, [authorEmail]);
    assert.ok(author);
    assert.ok(mail.some(m => m.to[0].email === authorEmail), 'link email sent');
  });

  const authorTok = async () => signIn('submitter', author.id);

  await step('author: draft, by-line with a co-author, then filing refused until registered', async () => {
    const t = await authorTok();
    const s = await ok(call(t, 'POST', '/api/submit/submissions', { call_id: callId, title: 'Late presentation of an anomalous coronary & ' + tag,
      form_data: { presentation: prose(3), investigations: prose(3), management: prose(3), outcome: prose(2), learning_points: prose(2) } }), 201);
    subId = s.submission.id;
    await ok(call(t, 'PUT', `/api/submit/submissions/${subId}/authors`, { authors: [
      { full_name: 'Dina Farouk', email: authorEmail, affiliation: 'Department of Cardiology', is_presenting: true, is_corresponding: true },
      { full_name: 'Tarek Nabil', email: coEmail, affiliation: 'Department of Cardiology' }] }));
    const r = await call(t, 'POST', `/api/submit/submissions/${subId}/submit`, { deident_acknowledged: true });
    assert.ok(r.status >= 400 && r.status < 500, `unregistered author refused (${r.status})`);
  });

  await step('author: the portal offers the call\'s tracks, and refuses another call\'s', async () => {
    const t = await authorTok();
    const other = await ok(admin('POST', `/events/${ev.id}/submission-calls`, { name: 'Other call ' + tag, preset: 'freeform' }), 201);
    const foreign = (await ok(admin('POST', `/submission-calls/${other.call.id}/tracks`, { name: 'Elsewhere' }), 201)).track.id;
    try {
      const g = await ok(call(t, 'GET', `/api/submit/submissions/${subId}`));
      assert.deepEqual(g.tracks.map(x => x.id), [trackId]);
      assert.equal((await call(t, 'PATCH', `/api/submit/submissions/${subId}`, { track_id: foreign })).status, 400, 'another call\'s track refused');
      assert.equal((await call(t, 'POST', '/api/submit/submissions', { call_id: callId, title: 'x', track_id: foreign })).status, 400);
      assert.equal((await ok(call(t, 'PATCH', `/api/submit/submissions/${subId}`, { track_id: trackId }))).submission.track_id, trackId);
      assert.equal((await ok(call(t, 'PATCH', `/api/submit/submissions/${subId}`, { title: 'Late presentation of an anomalous coronary & ' + tag }))).submission.track_id, trackId, 'a save without track_id keeps it');
    } finally { await pool.query(`DELETE FROM submission_calls WHERE id = $1`, [other.call.id]); }
  });

  await step('author: bullet points refused (prose only), clean text files with a reference code', async () => {
    await pool.query(`INSERT INTO registrants (event_id, email, full_name, status, qr_code) VALUES ($1,$2,'Dina Farouk','confirmed',$3)`,
      [ev.id, authorEmail, crypto.randomUUID()]);
    const t = await authorTok();
    const full = { presentation: prose(3), investigations: prose(3), management: prose(3), outcome: prose(2) };
    const bad = await call(t, 'PATCH', `/api/submit/submissions/${subId}`, { form_data: { ...full, learning_points: '- one\n- two\n- three' } });
    assert.equal(bad.status, 400, 'bullets refused on save');
    await ok(call(t, 'PATCH', `/api/submit/submissions/${subId}`, { eligibility_data: { age: '40' } }));
    const r = await ok(call(t, 'POST', `/api/submit/submissions/${subId}/submit`, { deident_acknowledged: true }));
    assert.equal(r.submission.eligibility_passed, false, 'age 40 over a 35 limit is flagged, not refused');
    assert.ok(r.submission.reference_code, 'reference code issued');
    assert.equal(r.submission.status, 'submitted');
    // A second submission so ranking has something to rank.
    const s2 = await ok(call(t, 'POST', '/api/submit/submissions', { call_id: callId, title: 'Second case ' + tag,
      form_data: { presentation: prose(2), investigations: prose(2), management: prose(2), outcome: prose(2), learning_points: prose(2) } }), 201);
    subId2 = s2.submission.id;
    await ok(call(t, 'PATCH', `/api/submit/submissions/${subId2}`, { eligibility_data: { age: '30' } }));
    const r2 = await ok(call(t, 'POST', `/api/submit/submissions/${subId2}/submit`, { deident_acknowledged: true }));
    assert.equal(r2.submission.eligibility_passed, true);
  });

  await step('committee: sees the submissions; CSV export; another tenant 404', async () => {
    const r = await ok(admin('GET', `/submission-calls/${callId}/submissions`));
    assert.equal((r.submissions || r).length, 2);
    const csv = await admin('GET', `/submission-calls/${callId}/export.csv`);
    assert.equal(csv.status, 200);
    assert.equal((await other('GET', `/submission-calls/${callId}/submissions`)).status, 404);
  });

  await step('committee: three reviewers, one is the co-author → conflict detected, never assigned', async () => {
    const r = await ok(admin('POST', `/events/${ev.id}/reviewers`, { reviewers: [
      { email: `rev-a-${tag}@cu-test.example`, full_name: 'Reviewer A', affiliation: 'Cairo University' },
      { email: `rev-b-${tag}@asu-test.example`, full_name: 'Reviewer B', affiliation: 'Ain Shams University' },
      { email: coEmail, full_name: 'Tarek Nabil', affiliation: 'Department of Cardiology' }] }), 201);
    [revA, revB, revC] = r.reviewers.map(x => x.id);
    await ok(admin('POST', `/submission-calls/${callId}/conflicts/detect`));
    const cl = await ok(admin('GET', `/submission-calls/${callId}/conflicts`));
    const co = cl.conflicts.find(c => c.reviewer_id === revC && c.submission_id === subId);
    assert.ok(co && co.status === 'enforced', 'the co-author conflict is listed');
    assert.equal((await other('GET', `/submission-calls/${callId}/conflicts`)).status, 404);
    const plan = await ok(admin('POST', `/submission-calls/${callId}/assign/auto`, { reviewers_per_submission: 2 }));
    assert.equal(plan.dry_run, true); if (!plan.assignments.length) console.log(JSON.stringify(plan).slice(0, 800));
    assert.ok(!plan.assignments.some(a => a.reviewer_id === revC), 'the co-author is never offered');
    const done = await ok(admin('POST', `/submission-calls/${callId}/assign/auto`, { reviewers_per_submission: 2, commit: true }));
    assert.equal(done.committed, 4);
  });

  await step('cross-tenant: another tenant cannot assign a reviewer to this submission', async () => {
    assert.equal((await other('POST', '/review-assignments', { submission_id: subId, reviewer_id: revA })).status, 404);
  });

  await step('BUG CHECK: a chair cannot assign a reviewer from another event', async () => {
    const otherEv = await one(`SELECT id, tenant_id FROM events WHERE tenant_id <> $1 LIMIT 1`, [ev.tenant_id]);
    assert.ok(otherEv, 'an event of another tenant');
    const foreign = await one(`INSERT INTO reviewers (tenant_id, event_id, email, full_name) VALUES ($1,$2,$3,'Foreign') RETURNING id`,
      [otherEv.tenant_id, otherEv.id, `foreign-${tag}@elsewhere.example`]);
    const r = await admin('POST', '/review-assignments', { submission_id: subId, reviewer_id: foreign.id });
    if (r.status === 201) await pool.query(`DELETE FROM review_assignments WHERE submission_id = $1 AND reviewer_id = $2`, [subId, foreign.id]);
    assert.notEqual(r.status, 201, 'assigned a reviewer from another event/tenant');
  });

  await step('reviewer: invite email; assignments carry no author names (blinding)', async () => {
    await ok(admin('POST', `/reviewers/${revA}/invite`));
    const t = await signIn('reviewer', revA);
    const list = await ok(call(t, 'GET', '/api/review/assignments'));
    const s = JSON.stringify(list);
    assert.ok(!s.includes('Dina Farouk') && !s.includes(authorEmail), 'list is blinded');
    const a = (list.assignments || list).find(x => x.submission_id === subId) || (list.assignments || list)[0];
    const detail = await ok(call(t, 'GET', `/api/review/assignments/${a.id}`));
    const d = JSON.stringify(detail);
    assert.ok(!d.includes('Dina Farouk') && !d.includes(authorEmail) && !d.includes('Tarek Nabil'), 'detail is blinded');
  });

  await step('reviewers: out-of-scale refused, incomplete submit refused, both score', async () => {
    const scoreAll = async (rid, hi, lo) => {
      const t = await signIn('reviewer', rid);
      const list = (await ok(call(t, 'GET', '/api/review/assignments')));
      for (const a of (list.assignments || list)) {
        const det = await ok(call(t, 'GET', `/api/review/assignments/${a.id}`));
        const crit = det.criteria || det.rubric?.criteria || [];
        assert.equal(crit.length, 2, 'rubric criteria reach the reviewer');
        await ok(call(t, 'POST', `/api/review/assignments/${a.id}/respond`, { response: 'accepted' }));
        const v = a.submission_id === subId ? hi : lo;
        assert.equal((await call(t, 'PUT', `/api/review/assignments/${a.id}/review`, { scores: { [crit[0].id]: 12 }, submit: true })).status, 400);
        assert.equal((await call(t, 'PUT', `/api/review/assignments/${a.id}/review`, { scores: { [crit[0].id]: v }, submit: true })).status, 400);
        assert.equal((await call(t, 'PUT', `/api/review/assignments/${a.id}/review`, { scores: {}, recommendation: 'maybe' })).status, 400, 'unknown recommendation is a 400');
        await ok(call(t, 'PUT', `/api/review/assignments/${a.id}/review`,
          { scores: { [crit[0].id]: v, [crit[1].id]: v }, recommendation: 'accept_oral', comments_to_author: 'Well written.', submit: true }));
      }
    };
    await scoreAll(revA, 9, 5); await scoreAll(revB, 8, 4);
    const prog = await ok(admin('GET', `/submission-calls/${callId}/review-progress`));
    assert.ok(JSON.stringify(prog).length > 2);
  });

  await step('committee: decide by thresholds (dry run, then for real)', async () => {
    assert.equal((await admin('POST', `/submission-calls/${callId}/decide`, { decisions: [{ submission_id: subId, outcome: 'maybe' }] })).status, 400);
    const dry = await ok(admin('POST', `/submission-calls/${callId}/decide`, { apply_thresholds: true, dry_run: true }));
    assert.equal(dry.plan.length, 2);
    const p1 = dry.plan.find(p => p.id === subId), p2 = dry.plan.find(p => p.id === subId2);
    assert.equal(p1.outcome, 'accept'); assert.equal(p1.presentation_format, 'oral');
    assert.equal(p2.outcome, 'reject');
    // The chair overrides the second to a poster.
    await ok(admin('POST', `/submission-calls/${callId}/decide`, { apply_thresholds: true,
      decisions: [{ submission_id: subId2, outcome: 'accept', presentation_format: 'poster' }] }));
    const s = await one(`SELECT status, decision, score_rank FROM submissions WHERE id = $1`, [subId]);
    assert.equal(s.decision, 'accept'); assert.equal(s.score_rank, 1);
  });

  await step('author: decision not visible before notify', async () => {
    const t = await authorTok();
    const r = await ok(call(t, 'GET', `/api/submit/submissions/${subId}`));
    assert.ok(!JSON.stringify(r).includes('"outcome":"accept"'), 'decision hidden before the letter');
  });

  await step('BUG CHECK: a letter Mandrill rejects stays pending for the retry', async () => {
    failFor = authorEmail;
    const r = await ok(admin('POST', `/submission-calls/${callId}/notify`, {}));
    failFor = null;
    const pending = await one(`SELECT count(*)::int n FROM decisions d JOIN submissions s ON s.id = d.submission_id WHERE s.call_id = $1 AND d.notified_at IS NULL`, [callId]);
    if (pending.n === 0) {
      await pool.query(`UPDATE decisions d SET notified_at = NULL FROM submissions s WHERE s.id = d.submission_id AND s.call_id = $1`, [callId]);
      assert.fail(`failed letters marked notified (notified: ${r.notified}, pending: ${r.pending})`);
    }
  });

  await step('committee: notify sends the letters; a second run sends none', async () => {
    const before = mail.length;
    const r = await ok(admin('POST', `/submission-calls/${callId}/notify`, {}));
    assert.equal(r.notified, 2);
    const letters = mail.slice(before);
    assert.ok(letters.length >= 2);
    assert.ok(letters.every(m => /^Welcome aboard /.test(m.subject)), 'the committee\'s own subject');
    assert.ok(letters.some(m => m.html.includes('anomalous coronary &amp;')), 'the title is escaped in the letter');
    assert.equal((await ok(admin('POST', `/submission-calls/${callId}/notify`, {}))).notified, 0);
  });

  await step('revise: by hand, letter, author resubmits after the deadline, round 2 re-reviews only that one', async () => {
    const t = await authorTok();
    const s3 = await ok(call(t, 'POST', '/api/submit/submissions', { call_id: callId, title: 'Third case ' + tag,
      form_data: { presentation: prose(2), investigations: prose(2), management: prose(2), outcome: prose(2), learning_points: prose(2) },
      eligibility_data: { age: '30' } }), 201);
    subId3 = s3.submission.id;
    await ok(call(t, 'POST', `/api/submit/submissions/${subId3}/submit`, { deident_acknowledged: true }));
    // A chair's own assignment, then the reviewer scores it low.
    const as = await ok(admin('POST', '/review-assignments', { submission_id: subId3, reviewer_id: revA }), 201);
    const dz = await ok(admin('GET', `/submissions/${subId3}`));
    assert.ok(dz.reviews.some(r => r.assignment_id === as.assignment.id), 'the dossier carries the assignment id');
    assert.ok(dz.tracks.some(x => x.id === trackId), 'the dossier carries the tracks');
    const ta = await signIn('reviewer', revA);
    const crit = (await pool.query(`SELECT id FROM rubric_criteria WHERE rubric_id = $1 ORDER BY sort_order`, [rubricId])).rows;
    await ok(call(ta, 'PUT', `/api/review/assignments/${as.assignment.id}/review`, { scores: { [crit[0].id]: 3, [crit[1].id]: 3 }, submit: true }));
    await ok(admin('POST', `/submission-calls/${callId}/decide`, { decisions: [{ submission_id: subId3, outcome: 'revise', presentation_format: 'oral' }] }));
    const d1 = await one(`SELECT status, presentation_format FROM submissions WHERE id = $1`, [subId3]);
    assert.equal(d1.status, 'under_review'); assert.equal(d1.presentation_format, null, 'no format on a revise');
    const before = mail.length;
    await ok(admin('POST', `/submission-calls/${callId}/notify`, {}));
    assert.ok(mail.slice(before).some(m => /^Revisions requested/.test(m.subject)), 'the standard revise letter');
    // The call closes; the author can still revise and resubmit.
    await pool.query(`UPDATE submission_calls SET status = 'closed' WHERE id = $1`, [callId]);
    await ok(call(t, 'PATCH', `/api/submit/submissions/${subId3}`, { title: 'Third case, revised ' + tag }));
    await ok(call(t, 'POST', `/api/submit/submissions/${subId3}/submit`, { deident_acknowledged: true }));
    await pool.query(`UPDATE submission_calls SET status = 'open' WHERE id = $1`, [callId]);
    // Round 2 offers only the revised one, and its original reviewer may take it again.
    const p2 = await ok(admin('POST', `/submission-calls/${callId}/assign/auto`, { reviewers_per_submission: 1, round: 2 }));
    assert.deepEqual([...new Set(p2.assignments.map(a => a.submission_id))], [subId3], 'round 2 is only the revised submission');
    await ok(admin('POST', `/submission-calls/${callId}/assign/auto`, { reviewers_per_submission: 1, round: 2, commit: true }));
    const a2 = await one(`SELECT ra.id, ra.reviewer_id FROM review_assignments ra WHERE ra.submission_id = $1 AND ra.round = 2`, [subId3]);
    const t2 = await signIn('reviewer', a2.reviewer_id);
    await ok(call(t2, 'PUT', `/api/review/assignments/${a2.id}/review`, { scores: { [crit[0].id]: 9, [crit[1].id]: 9 }, submit: true }));
    const dry = await ok(admin('POST', `/submission-calls/${callId}/decide`, { apply_thresholds: true, dry_run: true, round: 2 }));
    const p = dry.plan.find(x => x.id === subId3);
    assert.equal(Number(p.mean), 9, 'round 2 is scored on round 2 reviews only');
    assert.ok(!dry.plan.some(x => x.id === subId), 'round 1 submissions are not re-decided in round 2');
  });

  await step('reminders: only sent ones are stamped, only for this call', async () => {
    const ra = await one(`SELECT ra.id FROM review_assignments ra WHERE ra.submission_id = $1 AND ra.reviewer_id = $2`, [subId3, revB])
      || (await ok(admin('POST', '/review-assignments', { submission_id: subId3, reviewer_id: revB }), 201)).assignment;
    failFor = `rev-b-${tag}@asu-test.example`;
    const r = await ok(admin('POST', `/submission-calls/${callId}/remind`, { round: 1 }));
    failFor = null;
    assert.equal(r.reminded, 0, 'a rejected reminder is not counted');
    assert.equal((await one(`SELECT reminded_at FROM review_assignments WHERE id = $1`, [ra.id])).reminded_at, null, 'nor stamped');
    assert.equal((await ok(admin('POST', `/submission-calls/${callId}/remind`, { round: 1 }))).reminded, 1);
    assert.ok((await one(`SELECT reminded_at FROM review_assignments WHERE id = $1`, [ra.id])).reminded_at);
    await ok(admin('DELETE', `/review-assignments/${ra.id}`));
  });

  await step('author: accepts the offered format', async () => {
    const t = await authorTok();
    const r = await call(t, 'POST', `/api/submit/submissions/${subId}/decision/respond`, { response: 'accepted' });
    assert.ok(r.status === 200, JSON.stringify(r.body).slice(0, 200));
  });

  await step('committee: publish to program → hidden sessions + one speaker; re-run is idempotent', async () => {
    const r1 = await ok(admin('POST', `/submission-calls/${callId}/publish-program`, {}));
    const n = async () => (await one(`SELECT count(*)::int n FROM submission_program_links l JOIN submissions s ON s.id = l.submission_id WHERE s.call_id = $1`, [callId])).n;
    assert.equal(await n(), 2);
    const sp = await one(`SELECT count(*)::int n FROM speakers WHERE event_id = $1 AND lower(email) = $2`, [ev.id, authorEmail]);
    assert.equal(sp.n, 1, 'one presenter with two abstracts is one speaker');
    await ok(admin('POST', `/submission-calls/${callId}/publish-program`, {}));
    assert.equal(await n(), 2, 'second publish creates nothing');
    const st = await ok(admin('GET', `/submission-calls/${callId}/program-status`));
    assert.ok(st);
    await ok(admin('POST', `/submission-calls/${callId}/program-status/refresh`));
    void r1;
  });

  await step('committee: abstract book (HTML) lists both accepted, with authors', async () => {
    const res = await fetch(`${base}/dashboard/api/submission-calls/${callId}/abstract-book`,
      { headers: { Authorization: 'Bearer ' + tenantTok(owner) } });
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.ok(html.includes('anomalous coronary') && html.includes('Second case'), 'both accepted in the book');
    assert.ok(html.includes('Dina Farouk'), 'by-line in the book');
  });

  await step('poster hall: accepted poster with a file is listed publicly', async () => {
    await pool.query(`INSERT INTO submission_files (submission_id, kind, gcs_path, original_filename, display_filename, mime, bytes)
      VALUES ($1,'poster','test/none.pdf','dina-hospital.pdf','poster-1.pdf','application/pdf',10)`, [subId2]);
    const r = await call(null, 'GET', '/api/posters');
    assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 200));
    assert.ok(JSON.stringify(r.body).includes('Second case'));
  });

  await step('judging: session, slot, clock, judge scores, replay is an update, leaderboard', async () => {
    await ok(admin('PATCH', `/reviewers/${revB}`, { is_judge: true }));
    const j = await ok(admin('POST', `/submission-calls/${callId}/judging-sessions`, { name: 'Young investigators', prize_count: 1 }), 201);
    const jid = j.judging_session.id;
    const { slots } = await ok(admin('PUT', `/judging-sessions/${jid}/slots`, { submission_ids: [subId, subId2] }));
    const t = await signIn('reviewer', revB);
    assert.equal((await call(t, 'POST', `/api/judging/slots/${slots[0].id}/score`, { scores: {} })).status, 403, 'draft block refuses');
    await ok(admin('POST', `/judging-slots/${slots[0].id}/clock`, { action: 'start' }));
    const crit = (await one(`SELECT id FROM rubric_criteria WHERE rubric_id = $1`, [jRubric])).id;
    await ok(call(t, 'POST', `/api/judging/slots/${slots[0].id}/score`, { scores: { [crit]: 7 }, scored_at: new Date().toISOString() }));
    const again = await call(t, 'POST', `/api/judging/slots/${slots[0].id}/score`, { scores: { [crit]: 7 }, scored_at: new Date().toISOString() });
    assert.ok(again.status < 500, 'replay does not crash: ' + again.status);
    const n = await one(`SELECT count(*)::int n FROM judge_scores WHERE judging_slot_id = $1`, [slots[0].id]).catch(() => null);
    if (n) assert.equal(n.n, 1, 'one score per judge per slot');
    await ok(admin('GET', `/judging-sessions/${jid}/leaderboard`));
  });

  await step('author: withdraw stays available', async () => {
    const t = await authorTok();
    const s3 = await ok(call(t, 'POST', '/api/submit/submissions', { call_id: callId, title: 'Withdrawn ' + tag }), 201);
    const r = await ok(call(t, 'POST', `/api/submit/submissions/${s3.submission.id}/withdraw`, { reason: 'duplicate' }));
    assert.equal(r.submission.status, 'withdrawn');
  });
} finally {
  if (callId) {
    await pool.query(`DELETE FROM sessions WHERE id IN (SELECT session_id FROM submission_program_links l JOIN submissions s ON s.id = l.submission_id WHERE s.call_id = $1)`, [callId]).catch(e => console.log('cleanup sessions:', e.message));
    await pool.query(`DELETE FROM submission_calls WHERE id = $1`, [callId]).catch(e => console.log('cleanup call:', e.message));
  }
  await pool.query(`DELETE FROM reviewers WHERE email LIKE $1`, [`%${tag}%`]).catch(() => {});
  await pool.query(`DELETE FROM speakers WHERE event_id = $1 AND email LIKE $2`, [ev.id, `%${tag}%`]).catch(() => {});
  await pool.query(`DELETE FROM registrants WHERE event_id = $1 AND email LIKE $2`, [ev.id, `%${tag}%`]).catch(() => {});
  await pool.query(`DELETE FROM submitters WHERE email LIKE $1`, [`%${tag}%`]).catch(() => {});
  await pool.query(`DELETE FROM rubrics WHERE id = ANY($1::uuid[])`, [[rubricId, jRubric].filter(Boolean)]).catch(() => {});
  srv.close(); await pool.end();
}
console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
