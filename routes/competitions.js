// routes/competitions.js — competitions: the app's view and the organizer's console.
//
// One file, two routers, the shape routes/trivia.js uses: the reader at /api
// for the attendee app (everyone sees the competition; judges also score from
// it), the console at /dashboard/api. The rules — validation, drafting results
// and THE FENCE on what attendees see — live in ../competition.js, pure and
// tested by scripts/test-competitions.mjs.
//
// Judges and participants are registrants of the event. A judge's write path is
// replay-safe the way judge_scores (068) is: one row per (round, entry, judge)
// or (match, judge), every submit an upsert, and the phone sends `scored_at`.

import express from 'express';
import crypto from 'crypto';
import { resolveEvent, requireTenantUser, adminOrReadOnly, ownRoutes, isEmail } from '../auth.js';
import { attendeeViewer } from '../attendee-auth.js';
import { rateLimitMiddleware } from '../bot-protection.js';
import { perPerson } from '../rate-keys.js';
import { pushToEvent, pushToParty } from '../push.js';
import { applyLocalFields } from '../tz.js';
import { normalizeLang, t } from '../i18n.js';
import { fireWebhooks, registrantPayload } from '../webhooks.js';
import {
  roundError, cleanCriteria, scoreError, cleanScores, sumScores,
  draftResults, qualifiedFromMatch, entryNames, shapeCompetition, shapeJudging,
} from '../competition.js';

// Everything one competition is made of, in one round trip per table.
async function loadAll(db, compId) {
  const [rounds, entries, members, lineup, matches] = await Promise.all([
    db.query(`SELECT * FROM competition_rounds WHERE competition_id = $1 ORDER BY seq`, [compId]),
    db.query(`SELECT * FROM competition_entries WHERE competition_id = $1 ORDER BY created_at`, [compId]),
    db.query(`SELECT m.entry_id, m.registrant_id, r.full_name, r.email
                FROM competition_members m JOIN registrants r ON r.id = m.registrant_id
               WHERE m.competition_id = $1 ORDER BY r.full_name`, [compId]),
    db.query(`SELECT l.* FROM competition_lineup l JOIN competition_rounds r ON r.id = l.round_id
               WHERE r.competition_id = $1`, [compId]),
    db.query(`SELECT m.* FROM competition_matches m JOIN competition_rounds r ON r.id = m.round_id
               WHERE r.competition_id = $1 ORDER BY m.seq`, [compId]),
  ]);
  return {
    rounds: rounds.rows, entries: entries.rows, members: members.rows,
    lineup: lineup.rows, matches: matches.rows,
    names: entryNames(entries.rows, members.rows),
  };
}

// ── the app ────────────────────────────────────────────────────────────────
export default function competitionRoutes(pool) {
  const router = express.Router();
  const withEvent = resolveEvent(pool);
  const judgeLimiter = rateLimitMiddleware(pool, { name: 'competition_judge', limit: 1200, windowSec: 3600, keyFn: perPerson });

  async function viewerOr401(req, res) {
    const viewer = await attendeeViewer(pool, req.event, req);
    if (!viewer) res.status(401).json({ error: t(req.lang, 'Sign in first') });
    return viewer;
  }
  async function visibleComp(req, res) {
    const { rows } = await pool.query(
      `SELECT * FROM competitions WHERE id = $1 AND event_id = $2 AND status <> 'draft'`,
      [req.params.id, req.event.id]);
    if (!rows.length) res.status(404).json({ error: t(req.lang, 'Competition not found') });
    return rows[0] || null;
  }
  async function isJudge(compId, registrantId) {
    const { rows } = await pool.query(
      `SELECT 1 FROM competition_judges WHERE competition_id = $1 AND registrant_id = $2`, [compId, registrantId]);
    return rows.length > 0;
  }

  router.get('/competitions', withEvent, async (req, res, next) => {
    try {
      const viewer = await viewerOr401(req, res); if (!viewer) return;
      const { rows } = await pool.query(
        `SELECT c.*, EXISTS (SELECT 1 FROM competition_judges j
                              WHERE j.competition_id = c.id AND j.registrant_id = $2) AS am_judge
           FROM competitions c WHERE c.event_id = $1 AND c.status <> 'draft'
          ORDER BY c.status = 'done', c.created_at`, [req.event.id, viewer.id]);
      const out = [];
      for (const c of rows) {
        const all = await loadAll(pool, c.id);
        out.push({ ...shapeCompetition(c, all.rounds, all.lineup, all.matches, all.names, { lang: req.lang }),
          am_judge: c.am_judge && c.status === 'live' });
      }
      res.json({ competitions: out });
    } catch (e) { next(e); }
  });

  router.get('/competitions/:id', withEvent, async (req, res, next) => {
    try {
      const viewer = await viewerOr401(req, res); if (!viewer) return;
      const c = await visibleComp(req, res); if (!c) return;
      const all = await loadAll(pool, c.id);
      const competition = shapeCompetition(c, all.rounds, all.lineup, all.matches, all.names, { lang: req.lang });

      let judging = null;
      if (c.status === 'live' && await isJudge(c.id, viewer.id)) {
        const open = all.rounds.filter(r => r.status === 'open' && r.type !== 'direct');
        const ids = open.map(r => r.id);
        const [sc, vt] = await Promise.all([
          pool.query(`SELECT round_id, entry_id, scores FROM competition_scores
                       WHERE judge_id = $1 AND round_id = ANY($2::uuid[])`, [viewer.id, ids]),
          pool.query(`SELECT v.match_id, v.entry_id FROM competition_votes v
                        JOIN competition_matches m ON m.id = v.match_id
                       WHERE v.judge_id = $1 AND m.round_id = ANY($2::uuid[])`, [viewer.id, ids]),
        ]);
        const votes = Object.fromEntries(vt.rows.map(v => [v.match_id, v.entry_id]));
        judging = open.map(r => {
          const scores = Object.fromEntries(sc.rows.filter(s => s.round_id === r.id).map(s => [s.entry_id, s.scores]));
          const seq = all.rounds.indexOf(r) + 1;
          return shapeJudging({ ...r, seq }, all.lineup.filter(l => l.round_id === r.id),
            all.matches.filter(m => m.round_id === r.id), all.names, { scores, votes });
        });
      }
      res.json({ competition, judging });
    } catch (e) { next(e); }
  });

  // Shared by score and vote: a live competition, a judge of it, an open round.
  async function judgeContext(req, res, roundId) {
    const viewer = await viewerOr401(req, res); if (!viewer) return null;
    const c = await visibleComp(req, res); if (!c) return null;
    if (!(await isJudge(c.id, viewer.id))) {
      res.status(403).json({ error: t(req.lang, 'You are not a judge in this competition') }); return null;
    }
    const { rows } = await pool.query(
      `SELECT * FROM competition_rounds WHERE id = $1 AND competition_id = $2`, [roundId, c.id]);
    const round = rows[0];
    if (!round || round.status !== 'open' || c.status !== 'live') {
      res.status(409).json({ error: t(req.lang, 'Judging for this round is not open') }); return null;
    }
    return { viewer, c, round };
  }
  const when = v => { const d = v ? new Date(v) : null; return d && !isNaN(d) ? d : new Date(); };

  router.post('/competitions/:id/score', withEvent, judgeLimiter, async (req, res, next) => {
    try {
      const b = req.body || {};
      const ctx = await judgeContext(req, res, b.round_id); if (!ctx) return;
      if (ctx.round.type !== 'score') return res.status(409).json({ error: t(req.lang, 'Judging for this round is not open') });
      const inRound = await pool.query(`SELECT 1 FROM competition_lineup WHERE round_id = $1 AND entry_id = $2`,
        [ctx.round.id, b.entry_id]);
      if (!inRound.rows.length) return res.status(404).json({ error: t(req.lang, 'This participant is not in this round') });
      const err = scoreError(ctx.round, b.scores);
      if (err) return res.status(400).json({ error: err });
      const scores = cleanScores(ctx.round, b.scores);
      await pool.query(
        `INSERT INTO competition_scores (round_id, entry_id, judge_id, scores, total, scored_at)
         VALUES ($1,$2,$3,$4::jsonb,$5,$6)
         ON CONFLICT (round_id, entry_id, judge_id)
         DO UPDATE SET scores = EXCLUDED.scores, total = EXCLUDED.total,
                       scored_at = EXCLUDED.scored_at, updated_at = now()`,
        [ctx.round.id, b.entry_id, ctx.viewer.id, JSON.stringify(scores), sumScores(ctx.round, scores), when(b.scored_at)]);
      res.json({ ok: true, scores });
    } catch (e) { next(e); }
  });

  router.post('/competitions/:id/vote', withEvent, judgeLimiter, async (req, res, next) => {
    try {
      const b = req.body || {};
      const { rows } = await pool.query(`SELECT * FROM competition_matches WHERE id = $1`, [b.match_id]);
      const m = rows[0];
      if (!m) return res.status(404).json({ error: t(req.lang, 'This participant is not in this round') });
      const ctx = await judgeContext(req, res, m.round_id); if (!ctx) return;
      if (!m.entry_b || (b.entry_id !== m.entry_a && b.entry_id !== m.entry_b)) {
        return res.status(400).json({ error: t(req.lang, 'Pick one of the two') });
      }
      await pool.query(
        `INSERT INTO competition_votes (match_id, judge_id, entry_id, scored_at) VALUES ($1,$2,$3,$4)
         ON CONFLICT (match_id, judge_id)
         DO UPDATE SET entry_id = EXCLUDED.entry_id, scored_at = EXCLUDED.scored_at, updated_at = now()`,
        [m.id, ctx.viewer.id, b.entry_id, when(b.scored_at)]);
      res.json({ ok: true, entry_id: b.entry_id });
    } catch (e) { next(e); }
  });

  return router;
}

// ── organizer console ──────────────────────────────────────────────────────
export function competitionsAdminRoutes(pool) {
  const router = express.Router();
  router.use(ownRoutes(router, adminOrReadOnly(pool)));

  const bad = (res, error, code = 400) => { res.status(code).json({ error }); return null; };

  async function ownEvent(req, res) {
    const { rows } = await pool.query(`SELECT * FROM events WHERE id = $1 AND tenant_id = $2`,
      [req.params.eventId, req.user.tenant_id]);
    return rows[0] || bad(res, 'Event not found', 404);
  }
  // Every write below is fenced to the tenant through one of these three.
  async function ownComp(req, res, id = req.params.id) {
    const { rows } = await pool.query(
      `SELECT c.*, e.timezone, e.title AS event_title, e.locale FROM competitions c JOIN events e ON e.id = c.event_id
        WHERE c.id = $1 AND e.tenant_id = $2`, [id, req.user.tenant_id]);
    return rows[0] || bad(res, 'Competition not found', 404);
  }
  async function ownRound(req, res) {
    const { rows } = await pool.query(
      `SELECT r.*, c.event_id, c.status AS comp_status, c.name AS comp_name, e.timezone, e.locale
         FROM competition_rounds r JOIN competitions c ON c.id = r.competition_id JOIN events e ON e.id = c.event_id
        WHERE r.id = $1 AND e.tenant_id = $2`, [req.params.id, req.user.tenant_id]);
    return rows[0] || bad(res, 'Round not found', 404);
  }
  async function ownEntry(req, res) {
    const { rows } = await pool.query(
      `SELECT x.*, c.event_id, c.status AS comp_status FROM competition_entries x
         JOIN competitions c ON c.id = x.competition_id JOIN events e ON e.id = c.event_id
        WHERE x.id = $1 AND e.tenant_id = $2`, [req.params.id, req.user.tenant_id]);
    return rows[0] || bad(res, 'Participant not found', 404);
  }

  // A person given as {registrant_id} (picked from the attendee list) or as
  // {email, full_name} (typed in). A typed person who is already registered is
  // that registrant; otherwise they are registered now, with no email, so they
  // are on the attendee list like anyone else (user decision, 2026-11-11).
  async function personFor(db, ev, p, req) {
    if (p?.registrant_id) {
      const { rows } = await db.query(`SELECT id, full_name FROM registrants WHERE id = $1 AND event_id = $2`,
        [p.registrant_id, ev.id]);
      if (!rows.length) throw Object.assign(new Error('That attendee is not registered for this event'), { status: 400 });
      return rows[0];
    }
    const email = String(p?.email || '').trim(), name = String(p?.full_name || '').trim();
    if (!name || !email) throw Object.assign(new Error('A name and an email are needed for each person'), { status: 400 });
    if (!isEmail(email)) throw Object.assign(new Error(`"${email}" is not a valid email address`), { status: 400 });
    const found = await db.query(`SELECT id, full_name FROM registrants WHERE event_id = $1 AND lower(email) = lower($2)`,
      [ev.id, email]);
    if (found.rows.length) return found.rows[0];
    const { rows } = await db.query(
      `INSERT INTO registrants (event_id, email, full_name, status, qr_code, tags)
       VALUES ($1,$2,$3,'confirmed',$4,$5) RETURNING *`,
      [ev.id, email, name, crypto.randomUUID(), []]);
    fireWebhooks(pool, ev.id, 'registration.created', { registrant: registrantPayload(rows[0]), source: 'organizer' });
    return rows[0];
  }
  const fail = (res, next) => e => (e.status ? res.status(e.status).json({ error: e.message }) : next(e));

  async function tx(fn) {
    const db = await pool.connect();
    try { await db.query('BEGIN'); const r = await fn(db); await db.query('COMMIT'); return r; }
    catch (e) { await db.query('ROLLBACK').catch(() => {}); throw e; }
    finally { db.release(); }
  }

  // Taking an entry out of a round: its line-up row, its marks in that round,
  // and its place in a match — where the opponent then has a bye and goes
  // through, which is the rule for a no-show.
  async function dropFromRound(db, roundId, entryId) {
    await db.query(`DELETE FROM competition_lineup WHERE round_id = $1 AND entry_id = $2`, [roundId, entryId]);
    await db.query(`DELETE FROM competition_scores WHERE round_id = $1 AND entry_id = $2`, [roundId, entryId]);
    await db.query(`DELETE FROM competition_matches WHERE round_id = $1 AND entry_a = $2 AND entry_b IS NULL`, [roundId, entryId]);
    await db.query(`UPDATE competition_matches SET entry_a = entry_b, entry_b = NULL, winner_entry_id = NULL
                     WHERE round_id = $1 AND entry_a = $2`, [roundId, entryId]);
    await db.query(`UPDATE competition_matches SET entry_b = NULL, winner_entry_id = NULL
                     WHERE round_id = $1 AND entry_b = $2`, [roundId, entryId]);
    await db.query(`DELETE FROM competition_votes v USING competition_matches m
                     WHERE v.match_id = m.id AND m.round_id = $1 AND (v.entry_id = $2 OR m.entry_b IS NULL)`, [roundId, entryId]);
  }

  // The round after this one, if any.
  async function nextRound(db, r) {
    const { rows } = await db.query(
      `SELECT * FROM competition_rounds WHERE competition_id = $1 AND seq > $2 ORDER BY seq LIMIT 1`,
      [r.competition_id, r.seq]);
    return rows[0] || null;
  }

  // After an organizer changes who went through a round that is already
  // published: the next round's line-up and the entry's status follow.
  async function syncAfterPublished(db, r, entryId, qualified) {
    const nx = await nextRound(db, r);
    if (qualified) {
      await db.query(`UPDATE competition_entries SET status = 'active' WHERE id = $1 AND status = 'eliminated'`, [entryId]);
      if (nx && nx.status !== 'published') {
        await db.query(`INSERT INTO competition_lineup (round_id, entry_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [nx.id, entryId]);
      }
    } else {
      await db.query(`UPDATE competition_entries SET status = 'eliminated' WHERE id = $1 AND status = 'active'`, [entryId]);
      if (nx && nx.status !== 'published') await dropFromRound(db, nx.id, entryId);
    }
  }

  // ── people search for the pickers ──
  router.get('/events/:eventId/competition-people', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const q = String(req.query.q || '').trim();
      if (q.length < 2) return res.json({ people: [] });
      const { rows } = await pool.query(
        `SELECT id, full_name, email FROM registrants
          WHERE event_id = $1 AND (full_name ILIKE $2 OR email ILIKE $2)
          ORDER BY full_name LIMIT 20`, [ev.id, '%' + q.replace(/[%_\\]/g, '\\$&') + '%']);
      res.json({ people: rows });
    } catch (e) { next(e); }
  });

  // ── competitions ──
  router.get('/events/:eventId/competitions', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const { rows } = await pool.query(
        `SELECT c.*,
                (SELECT COUNT(*) FROM competition_entries x WHERE x.competition_id = c.id AND x.status <> 'withdrawn')::int AS entries,
                (SELECT COUNT(*) FROM competition_judges j WHERE j.competition_id = c.id)::int AS judges,
                (SELECT COUNT(*) FROM competition_rounds r WHERE r.competition_id = c.id)::int AS rounds
           FROM competitions c WHERE c.event_id = $1 ORDER BY c.created_at DESC`, [ev.id]);
      res.json({ competitions: rows, timezone: ev.timezone });
    } catch (e) { next(e); }
  });

  router.post('/events/:eventId/competitions', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const name = String(req.body?.name || '').trim();
      if (!name) return bad(res, 'Give the competition a name');
      const { rows } = await pool.query(
        `INSERT INTO competitions (event_id, name, description, i18n) VALUES ($1,$2,$3,$4::jsonb) RETURNING *`,
        [ev.id, name.slice(0, 120), String(req.body?.description || '').trim() || null, JSON.stringify(cleanI18n(req.body))]);
      res.status(201).json(rows[0]);
    } catch (e) { next(e); }
  });

  // Everything the console draws. The organizer sees what attendees never do:
  // totals, each judge's marks, the votes.
  router.get('/competitions/:id', requireTenantUser, async (req, res, next) => {
    try {
      const c = await ownComp(req, res); if (!c) return;
      const all = await loadAll(pool, c.id);
      const [judges, scores, votes] = await Promise.all([
        pool.query(`SELECT j.registrant_id, r.full_name, r.email FROM competition_judges j
                      JOIN registrants r ON r.id = j.registrant_id
                     WHERE j.competition_id = $1 ORDER BY r.full_name`, [c.id]),
        pool.query(`SELECT s.round_id, s.entry_id, s.judge_id, s.scores, s.total, s.scored_at FROM competition_scores s
                      JOIN competition_rounds r ON r.id = s.round_id WHERE r.competition_id = $1`, [c.id]),
        pool.query(`SELECT v.match_id, v.judge_id, v.entry_id FROM competition_votes v
                      JOIN competition_matches m ON m.id = v.match_id
                      JOIN competition_rounds r ON r.id = m.round_id WHERE r.competition_id = $1`, [c.id]),
      ]);
      res.json({
        competition: c, rounds: all.rounds, entries: all.entries.map(e => ({ ...e, ...all.names[e.id],
          member_ids: all.members.filter(m => m.entry_id === e.id).map(m => ({ registrant_id: m.registrant_id, full_name: m.full_name, email: m.email })) })),
        judges: judges.rows, lineup: all.lineup, matches: all.matches, scores: scores.rows, votes: votes.rows,
      });
    } catch (e) { next(e); }
  });

  router.patch('/competitions/:id', requireTenantUser, async (req, res, next) => {
    try {
      const c = await ownComp(req, res); if (!c) return;
      const b = req.body || {};
      const status = b.status ?? c.status;
      if (!['draft', 'live', 'done'].includes(status)) return bad(res, 'Unknown status');
      const name = b.name !== undefined ? String(b.name).trim() : c.name;
      if (!name) return bad(res, 'Give the competition a name');
      const out = await tx(async db => {
        if (status === 'live' && c.status === 'draft') {
          const { rows: [first] } = await db.query(
            `SELECT * FROM competition_rounds WHERE competition_id = $1 ORDER BY seq LIMIT 1`, [c.id]);
          if (!first) throw Object.assign(new Error('Add at least one round before going live'), { status: 400 });
          const { rows: [{ n }] } = await db.query(
            `SELECT COUNT(*)::int AS n FROM competition_entries WHERE competition_id = $1 AND status = 'active'`, [c.id]);
          if (!n) throw Object.assign(new Error('Add participants before going live'), { status: 400 });
          // Round 1's line-up is everyone active, written once.
          await db.query(
            `INSERT INTO competition_lineup (round_id, entry_id)
             SELECT $1, id FROM competition_entries WHERE competition_id = $2 AND status = 'active'
             ON CONFLICT DO NOTHING`, [first.id, c.id]);
        }
        const { rows } = await db.query(
          `UPDATE competitions SET name = $2, description = $3, i18n = $4::jsonb, status = $5, updated_at = now()
            WHERE id = $1 RETURNING *`,
          [c.id, name.slice(0, 120), b.description !== undefined ? (String(b.description).trim() || null) : c.description,
            JSON.stringify(b.i18n !== undefined ? cleanI18n(b) : c.i18n), status]);
        return rows[0];
      });
      res.json(out);
    } catch (e) { fail(res, next)(e); }
  });

  router.delete('/competitions/:id', requireTenantUser, async (req, res, next) => {
    try {
      const c = await ownComp(req, res); if (!c) return;
      await pool.query(`DELETE FROM competitions WHERE id = $1`, [c.id]);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // ── participants ──
  // {team_name?, members: [{registrant_id} | {email, full_name}]}. One member
  // and no team name is a person entered under their own name.
  router.post('/competitions/:id/entries', requireTenantUser, async (req, res, next) => {
    try {
      const c = await ownComp(req, res); if (!c) return;
      const b = req.body || {};
      const members = Array.isArray(b.members) ? b.members : [];
      const team = String(b.team_name || '').trim() || null;
      if (!members.length) return bad(res, 'Add at least one person');
      if (members.length > 1 && !team) return bad(res, 'A team of more than one needs a team name');
      const ev = { id: c.event_id };
      const entry = await tx(async db => {
        const people = [];
        for (const m of members) people.push(await personFor(db, ev, m, req));
        if (new Set(people.map(p => p.id)).size !== people.length) {
          throw Object.assign(new Error('The same person is listed twice'), { status: 400 });
        }
        const clash = await db.query(
          `SELECT r.full_name, (j.registrant_id IS NOT NULL) AS judge FROM registrants r
             LEFT JOIN competition_members m ON m.registrant_id = r.id AND m.competition_id = $1
             LEFT JOIN competition_judges j ON j.registrant_id = r.id AND j.competition_id = $1
            WHERE r.id = ANY($2::uuid[]) AND (m.registrant_id IS NOT NULL OR j.registrant_id IS NOT NULL) LIMIT 1`,
          [c.id, people.map(p => p.id)]);
        if (clash.rows.length) {
          const x = clash.rows[0];
          throw Object.assign(new Error(x.judge ? `${x.full_name} is a judge in this competition`
            : `${x.full_name} is already taking part`), { status: 409 });
        }
        const { rows: [e] } = await db.query(
          `INSERT INTO competition_entries (competition_id, team_name) VALUES ($1,$2) RETURNING *`, [c.id, team]);
        for (const p of people) {
          await db.query(`INSERT INTO competition_members (competition_id, registrant_id, entry_id) VALUES ($1,$2,$3)`,
            [c.id, p.id, e.id]);
        }
        // Added after going live: into the first round, unless it is already decided.
        if (c.status !== 'draft') {
          await db.query(
            `INSERT INTO competition_lineup (round_id, entry_id)
             SELECT id, $2 FROM competition_rounds WHERE competition_id = $1 AND status <> 'published'
              AND seq = (SELECT min(seq) FROM competition_rounds WHERE competition_id = $1)
             ON CONFLICT DO NOTHING`, [c.id, e.id]);
        }
        return e;
      });
      res.status(201).json(entry);
    } catch (e) { fail(res, next)(e); }
  });

  // Rename a team, or withdraw / reinstate an entry. Withdrawing takes it out
  // of every round not yet published; its opponent in a match then has a bye.
  router.patch('/competition-entries/:id', requireTenantUser, async (req, res, next) => {
    try {
      const x = await ownEntry(req, res); if (!x) return;
      const b = req.body || {};
      if (b.status !== undefined && !['active', 'withdrawn'].includes(b.status)) return bad(res, 'Unknown status');
      const out = await tx(async db => {
        if (b.status === 'withdrawn' && x.status !== 'withdrawn') {
          const { rows } = await db.query(
            `SELECT l.round_id FROM competition_lineup l JOIN competition_rounds r ON r.id = l.round_id
              WHERE l.entry_id = $1 AND r.status <> 'published'`, [x.id]);
          for (const r of rows) await dropFromRound(db, r.round_id, x.id);
        }
        const { rows } = await db.query(
          `UPDATE competition_entries SET team_name = $2, status = $3 WHERE id = $1 RETURNING *`,
          [x.id, b.team_name !== undefined ? (String(b.team_name).trim() || null) : x.team_name, b.status ?? x.status]);
        return rows[0];
      });
      res.json(out);
    } catch (e) { fail(res, next)(e); }
  });

  router.delete('/competition-entries/:id', requireTenantUser, async (req, res, next) => {
    try {
      const x = await ownEntry(req, res); if (!x) return;
      await tx(async db => {
        const { rows } = await db.query(`SELECT round_id FROM competition_lineup WHERE entry_id = $1`, [x.id]);
        for (const r of rows) await dropFromRound(db, r.round_id, x.id);
        await db.query(`DELETE FROM competition_entries WHERE id = $1`, [x.id]);
      });
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // Add a person to a team, or take one off it.
  router.post('/competition-entries/:id/members', requireTenantUser, async (req, res, next) => {
    try {
      const x = await ownEntry(req, res); if (!x) return;
      if (!x.team_name) return bad(res, 'Give this entry a team name first');
      await tx(async db => {
        const p = await personFor(db, { id: x.event_id }, req.body, req);
        const clash = await db.query(
          `SELECT 1 FROM competition_members WHERE competition_id = $1 AND registrant_id = $2
           UNION ALL SELECT 1 FROM competition_judges WHERE competition_id = $1 AND registrant_id = $2`,
          [x.competition_id, p.id]);
        if (clash.rows.length) throw Object.assign(new Error(`${p.full_name} is already in this competition`), { status: 409 });
        await db.query(`INSERT INTO competition_members (competition_id, registrant_id, entry_id) VALUES ($1,$2,$3)`,
          [x.competition_id, p.id, x.id]);
      });
      res.status(201).json({ ok: true });
    } catch (e) { fail(res, next)(e); }
  });

  router.delete('/competition-entries/:id/members/:registrantId', requireTenantUser, async (req, res, next) => {
    try {
      const x = await ownEntry(req, res); if (!x) return;
      const { rows: [{ n }] } = await pool.query(`SELECT COUNT(*)::int AS n FROM competition_members WHERE entry_id = $1`, [x.id]);
      if (n <= 1) return bad(res, 'An entry needs at least one person. Remove the entry instead.');
      await pool.query(`DELETE FROM competition_members WHERE entry_id = $1 AND registrant_id = $2`, [x.id, req.params.registrantId]);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // ── judges ──
  router.post('/competitions/:id/judges', requireTenantUser, async (req, res, next) => {
    try {
      const c = await ownComp(req, res); if (!c) return;
      const p = await tx(async db => {
        const p = await personFor(db, { id: c.event_id }, req.body, req);
        const m = await db.query(`SELECT 1 FROM competition_members WHERE competition_id = $1 AND registrant_id = $2`, [c.id, p.id]);
        if (m.rows.length) throw Object.assign(new Error(`${p.full_name} is taking part, so cannot judge`), { status: 409 });
        await db.query(`INSERT INTO competition_judges (competition_id, registrant_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`,
          [c.id, p.id]);
        return p;
      });
      res.status(201).json({ registrant_id: p.id, full_name: p.full_name });
    } catch (e) { fail(res, next)(e); }
  });

  // Their marks stay: a judge removed mid-round has still judged what they judged.
  router.delete('/competitions/:id/judges/:registrantId', requireTenantUser, async (req, res, next) => {
    try {
      const c = await ownComp(req, res); if (!c) return;
      await pool.query(`DELETE FROM competition_judges WHERE competition_id = $1 AND registrant_id = $2`,
        [c.id, req.params.registrantId]);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // ── rounds ──
  function roundFields(b) {
    return {
      name: String(b.name || '').trim().slice(0, 120) || null,
      criteria: b.type === 'score' ? cleanCriteria(b.criteria) : [],
      scale_max: b.type === 'score' ? Number(b.scale_max) : null,
      advance_count: b.type === 'score' && b.advance_count !== '' && b.advance_count != null ? Number(b.advance_count) : null,
      location: String(b.location || '').trim().slice(0, 200) || null,
    };
  }

  router.post('/competitions/:id/rounds', requireTenantUser, async (req, res, next) => {
    try {
      const c = await ownComp(req, res); if (!c) return;
      const b = req.body || {};
      const err = roundError(b); if (err) return bad(res, err);
      const r = await applyLocalFields(pool, c.timezone, b, ['starts_at']);
      if (!r.ok) return bad(res, r.error);
      const f = roundFields(b);
      const { rows } = await pool.query(
        `INSERT INTO competition_rounds (competition_id, seq, name, type, criteria, scale_max, advance_count, starts_at, location)
         VALUES ($1, COALESCE((SELECT max(seq) FROM competition_rounds WHERE competition_id = $1), 0) + 1,
                 $2,$3,$4::jsonb,$5,$6,$7,$8) RETURNING *`,
        [c.id, f.name, b.type, JSON.stringify(f.criteria), f.scale_max, f.advance_count, b.starts_at_local !== undefined ? b.starts_at : null, f.location]);
      res.status(201).json(rows[0]);
    } catch (e) { next(e); }
  });

  // How a round is decided is frozen once judging has started on it; its name,
  // time, place and how many go through stay editable.
  router.patch('/competition-rounds/:id', requireTenantUser, async (req, res, next) => {
    try {
      const r = await ownRound(req, res); if (!r) return;
      const rb = req.body || {};
      const b = { ...r, ...rb };
      const err = roundError(b); if (err) return bad(res, err);
      if (r.status !== 'pending') {
        const frozen = ['type', 'criteria', 'scale_max']
          .filter(k => rb[k] !== undefined && JSON.stringify(k === 'criteria' ? cleanCriteria(rb[k]) : rb[k]) !== JSON.stringify(r[k]));
        if (frozen.length) return bad(res, 'Judging has started on this round, so how it is scored can no longer change', 409);
      }
      const tz = await applyLocalFields(pool, r.timezone, rb, ['starts_at']);
      if (!tz.ok) return bad(res, tz.error);
      const f = roundFields(b);
      const { rows } = await pool.query(
        `UPDATE competition_rounds SET name = $2, type = $3, criteria = $4::jsonb, scale_max = $5, advance_count = $6,
                starts_at = $7, location = $8 WHERE id = $1 RETURNING *`,
        [r.id, f.name, b.type, JSON.stringify(r.status === 'pending' ? f.criteria : r.criteria),
          r.status === 'pending' ? f.scale_max : r.scale_max, f.advance_count,
          Object.prototype.hasOwnProperty.call(rb, 'starts_at_local') ? (rb.starts_at || null) : r.starts_at, f.location]);
      res.json(rows[0]);
    } catch (e) { next(e); }
  });

  router.delete('/competition-rounds/:id', requireTenantUser, async (req, res, next) => {
    try {
      const r = await ownRound(req, res); if (!r) return;
      if (r.status !== 'pending') return bad(res, 'Only a round that has not started can be removed', 409);
      await pool.query(`DELETE FROM competition_rounds WHERE id = $1`, [r.id]);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // pending/closed -> open; open -> closed (drafts results); closed -> published.
  router.post('/competition-rounds/:id/:action(open|close|publish)', requireTenantUser, async (req, res, next) => {
    try {
      const r = await ownRound(req, res); if (!r) return;
      const action = req.params.action;
      let pushAfter = null;
      const out = await tx(async db => {
        const { rows: [prev] } = await db.query(
          `SELECT status FROM competition_rounds WHERE competition_id = $1 AND seq < $2 ORDER BY seq DESC LIMIT 1`,
          [r.competition_id, r.seq]);
        const { rows: lineup } = await db.query(`SELECT * FROM competition_lineup WHERE round_id = $1`, [r.id]);

        if (action === 'open') {
          if (r.comp_status !== 'live') throw Object.assign(new Error('Put the competition live first'), { status: 409 });
          if (!['pending', 'closed'].includes(r.status)) throw Object.assign(new Error('This round is already open or published'), { status: 409 });
          if (prev && prev.status !== 'published') throw Object.assign(new Error('Publish the round before this one first'), { status: 409 });
          if (!lineup.length) throw Object.assign(new Error('Nobody is in this round yet'), { status: 409 });
          if (r.type === 'h2h') {
            const { rows: m } = await db.query(`SELECT 1 FROM competition_matches WHERE round_id = $1 LIMIT 1`, [r.id]);
            if (!m.length) throw Object.assign(new Error('Pair the participants into matches first'), { status: 409 });
          }
          const { rows } = await db.query(
            `UPDATE competition_rounds SET status = 'open', opened_at = COALESCE(opened_at, now()) WHERE id = $1 RETURNING *`, [r.id]);
          return rows[0];
        }

        if (action === 'close') {
          if (r.status !== 'open') throw Object.assign(new Error('Only an open round can be closed'), { status: 409 });
          // One client in a transaction runs one query at a time.
          const sc = await db.query(`SELECT entry_id, total FROM competition_scores WHERE round_id = $1`, [r.id]);
          const mt = await db.query(`SELECT * FROM competition_matches WHERE round_id = $1`, [r.id]);
          const vt = await db.query(`SELECT v.* FROM competition_votes v JOIN competition_matches m ON m.id = v.match_id WHERE m.round_id = $1`, [r.id]);
          if (r.type !== 'direct') {
            const d = draftResults(r, lineup.map(l => l.entry_id), { scores: sc.rows, matches: mt.rows, votes: vt.rows });
            for (const l of lineup) {
              await db.query(`UPDATE competition_lineup SET qualified = $3, total = $4 WHERE round_id = $1 AND entry_id = $2`,
                [r.id, l.entry_id, d.qualified[l.entry_id], d.totals[l.entry_id]]);
            }
            for (const [mid, w] of Object.entries(d.winners)) {
              await db.query(`UPDATE competition_matches SET winner_entry_id = $2 WHERE id = $1`, [mid, w]);
            }
          }
          const { rows } = await db.query(`UPDATE competition_rounds SET status = 'closed' WHERE id = $1 RETURNING *`, [r.id]);
          return rows[0];
        }

        // publish
        const directOk = r.type === 'direct' && r.status === 'open';
        if (r.status !== 'closed' && !directOk) throw Object.assign(new Error('Close judging on this round first'), { status: 409 });
        if (r.type === 'direct') {
          await db.query(`UPDATE competition_lineup SET qualified = false WHERE round_id = $1 AND qualified IS NULL`, [r.id]);
        } else {
          const undecided = lineup.filter(l => l.qualified === null).length;
          if (undecided) throw Object.assign(new Error(`Decide whether ${undecided} more ${undecided === 1 ? 'participant goes' : 'participants go'} through first`), { status: 409 });
        }
        const { rows: final } = await db.query(`SELECT * FROM competition_lineup WHERE round_id = $1`, [r.id]);
        const through = final.filter(l => l.qualified).map(l => l.entry_id);
        const out = final.filter(l => !l.qualified).map(l => l.entry_id);
        if (out.length) {
          await db.query(`UPDATE competition_entries SET status = 'eliminated' WHERE id = ANY($1::uuid[]) AND status = 'active'`, [out]);
        }
        const nx = await nextRound(db, r);
        if (nx) {
          for (const id of through) {
            await db.query(`INSERT INTO competition_lineup (round_id, entry_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [nx.id, id]);
          }
        } else {
          await db.query(`UPDATE competitions SET status = 'done', updated_at = now() WHERE id = $1`, [r.competition_id]);
        }
        const { rows } = await db.query(
          `UPDATE competition_rounds SET status = 'published', published_at = now() WHERE id = $1 RETURNING *`, [r.id]);
        pushAfter = { through, final: !nx };
        return rows[0];
      });
      res.json(out);
      if (pushAfter) announce(r, pushAfter).catch(e => console.error('competition push:', e.message));
    } catch (e) { fail(res, next)(e); }
  });

  // Best-effort, after the response: a failed push must not fail a publish.
  // In the EVENT's language, as trivia does — a push has no request to read.
  async function announce(r, { through, final }) {
    const lang = normalizeLang(r.locale);
    const name = r.comp_name;
    const data = { type: 'competition', id: r.competition_id, path: '/competitions' };
    await pushToEvent(pool, r.event_id, 'attendees', {
      title: t(lang, 'Results are out'), body: t(lang, 'See who goes through in {name}.').replace('{name}', name), data,
    });
    if (!through.length) return;
    const { rows } = await pool.query(`SELECT registrant_id FROM competition_members WHERE entry_id = ANY($1::uuid[])`, [through]);
    await pushToParty(pool, { registrantIds: rows.map(x => x.registrant_id) }, {
      title: t(lang, 'You are through'),
      body: t(lang, final ? 'You won {name}.' : 'You go through to the next round of {name}.').replace('{name}', name), data,
    });
  }

  // ── line-up: add, remove, replace, and who goes through ──
  // {entry_id, replace_entry_id?}. A replacement takes the other's place in
  // its match too, and the marks given to the one replaced are dropped.
  router.post('/competition-rounds/:id/lineup', requireTenantUser, async (req, res, next) => {
    try {
      const r = await ownRound(req, res); if (!r) return;
      const b = req.body || {};
      await tx(async db => {
        const { rows: e } = await db.query(
          `SELECT id FROM competition_entries WHERE id = $1 AND competition_id = $2 AND status <> 'withdrawn'`,
          [b.entry_id, r.competition_id]);
        if (!e.length) throw Object.assign(new Error('Pick a participant of this competition'), { status: 400 });
        const ins = await db.query(`INSERT INTO competition_lineup (round_id, entry_id) VALUES ($1,$2) ON CONFLICT DO NOTHING RETURNING 1`,
          [r.id, b.entry_id]);
        if (!ins.rows.length) throw Object.assign(new Error('Already in this round'), { status: 409 });
        await db.query(`UPDATE competition_entries SET status = 'active' WHERE id = $1 AND status = 'eliminated'`, [b.entry_id]);
        if (b.replace_entry_id) {
          await db.query(`UPDATE competition_matches SET entry_a = $3, winner_entry_id = NULL WHERE round_id = $1 AND entry_a = $2`, [r.id, b.replace_entry_id, b.entry_id]);
          await db.query(`UPDATE competition_matches SET entry_b = $3, winner_entry_id = NULL WHERE round_id = $1 AND entry_b = $2`, [r.id, b.replace_entry_id, b.entry_id]);
          await db.query(`DELETE FROM competition_votes v USING competition_matches m
                           WHERE v.match_id = m.id AND m.round_id = $1 AND v.entry_id = $2`, [r.id, b.replace_entry_id]);
          await dropFromRound(db, r.id, b.replace_entry_id);
        }
      });
      res.status(201).json({ ok: true });
    } catch (e) { fail(res, next)(e); }
  });

  router.delete('/competition-rounds/:id/lineup/:entryId', requireTenantUser, async (req, res, next) => {
    try {
      const r = await ownRound(req, res); if (!r) return;
      await tx(db => dropFromRound(db, r.id, req.params.entryId));
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // The organizer's word on who goes through: {qualified: true|false|null}.
  // On a published round the next round's line-up follows.
  router.patch('/competition-rounds/:id/lineup/:entryId', requireTenantUser, async (req, res, next) => {
    try {
      const r = await ownRound(req, res); if (!r) return;
      const q = req.body?.qualified;
      if (![true, false, null].includes(q)) return bad(res, 'qualified must be true, false or null');
      if (r.status === 'published' && q === null) return bad(res, 'A published round needs a yes or a no');
      await tx(async db => {
        const u = await db.query(`UPDATE competition_lineup SET qualified = $3 WHERE round_id = $1 AND entry_id = $2 RETURNING 1`,
          [r.id, req.params.entryId, q]);
        if (!u.rows.length) throw Object.assign(new Error('Not in this round'), { status: 404 });
        if (r.status === 'published') await syncAfterPublished(db, r, req.params.entryId, q);
      });
      res.json({ ok: true });
    } catch (e) { fail(res, next)(e); }
  });

  // Who faces whom: {pairs: [[a, b|null], ...]}. Replaces the round's matches
  // (and the votes on them). Not on a published round.
  router.put('/competition-rounds/:id/matches', requireTenantUser, async (req, res, next) => {
    try {
      const r = await ownRound(req, res); if (!r) return;
      if (r.type !== 'h2h') return bad(res, 'Only a head-to-head round has matches');
      if (r.status === 'published') return bad(res, 'This round is published', 409);
      const pairs = Array.isArray(req.body?.pairs) ? req.body.pairs : null;
      if (!pairs) return bad(res, 'pairs is required');
      const { rows } = await pool.query(`SELECT entry_id FROM competition_lineup WHERE round_id = $1`, [r.id]);
      const inRound = new Set(rows.map(x => x.entry_id));
      const used = new Set();
      for (const p of pairs) {
        if (!Array.isArray(p) || !p[0]) return bad(res, 'Each match needs at least one participant');
        for (const id of [p[0], p[1]].filter(Boolean)) {
          if (!inRound.has(id)) return bad(res, 'Everyone in a match must be in this round');
          if (used.has(id)) return bad(res, 'A participant can only be in one match');
          used.add(id);
        }
      }
      await tx(async db => {
        await db.query(`DELETE FROM competition_matches WHERE round_id = $1`, [r.id]);
        let i = 0;
        for (const [a, b] of pairs) {
          await db.query(`INSERT INTO competition_matches (round_id, seq, entry_a, entry_b) VALUES ($1,$2,$3,$4)`,
            [r.id, i++, a, b || null]);
        }
      });
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // The organizer overriding a match's winner: {winner_entry_id | null}.
  router.patch('/competition-matches/:id', requireTenantUser, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT m.*, r.status, r.competition_id, r.seq FROM competition_matches m
           JOIN competition_rounds r ON r.id = m.round_id JOIN competitions c ON c.id = r.competition_id
           JOIN events e ON e.id = c.event_id WHERE m.id = $1 AND e.tenant_id = $2`, [req.params.id, req.user.tenant_id]);
      const m = rows[0]; if (!m) return bad(res, 'Match not found', 404);
      const w = req.body?.winner_entry_id ?? null;
      if (w !== null && w !== m.entry_a && w !== m.entry_b) return bad(res, 'The winner must be one of the two');
      if (m.status === 'published' && w === null) return bad(res, 'A published match needs a winner');
      await tx(async db => {
        await db.query(`UPDATE competition_matches SET winner_entry_id = $2 WHERE id = $1`, [m.id, w]);
        for (const [entryId, q] of Object.entries(qualifiedFromMatch(m, w))) {
          await db.query(`UPDATE competition_lineup SET qualified = $3 WHERE round_id = $1 AND entry_id = $2`, [m.round_id, entryId, q]);
          if (m.status === 'published') await syncAfterPublished(db, { id: m.round_id, competition_id: m.competition_id, seq: m.seq }, entryId, q);
        }
      });
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  return router;
}

// Arabic name and description only, as typed.
function cleanI18n(b) {
  const ar = (b?.i18n && b.i18n.ar) || null;
  if (!ar) return null;
  const out = {};
  if (String(ar.name || '').trim()) out.name = String(ar.name).trim().slice(0, 120);
  if (String(ar.description || '').trim()) out.description = String(ar.description).trim();
  return Object.keys(out).length ? { ar: out } : null;
}
