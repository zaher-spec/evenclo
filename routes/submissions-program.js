// routes/submissions-program.js
// The program bridge, and the live case competition.
//
// ── THE BRIDGE ──────────────────────────────────────────────────────────────
// Every platform in this category stops at "accepted". The hours an organiser
// actually loses are between an acceptance and a presenter standing in a room
// with a badge, and closing that gap elsewhere is an integration project
// between two vendors. Here it is a foreign key, because sessions, speakers,
// registrants and badges are already in this database.
//
// publish() does, in one transaction per submission:
//   accepted oral   -> a `sessions` row, with the talk's duration from the call
//   any acceptance  -> a `speakers` row for the presenting author, bio and photo
//                      already on the submitter's own profile
//   any acceptance  -> an invitation to register as a Presenter
//   accepted poster -> eposter_published, so it appears in the gallery
//   always          -> a submission_program_links row carrying the clock
//
// It is IDEMPOTENT and it must stay that way: an organiser publishes, fixes one
// decision, and publishes again. Every write below is keyed on the link row or
// on an existing id, so the second run updates rather than duplicating — a
// bridge that creates a second session for one abstract is a bridge nobody
// presses twice.
//
// ── THE COMPETITION ─────────────────────────────────────────────────────────
// Judging is deliberately NOT in routes/review.js. A judge watches someone
// present on a stage; there is nothing to blind, and putting it there would
// mean the blinding fence had to grow an exception, which is how fences stop
// meaning anything.

import express from 'express';
import { roleGate, can, ownRoutes } from '../auth.js';
import { applyLocalFields } from '../tz.js';
import { ensurePresenterAttendeeType } from '../attendee-types.js';
import { createInvitations, sendInvitation } from '../invitations.js';
import { prizeRank, topCriterion, aggregateReviews } from '../submission-scoring.js';

// What the chase list says about one accepted presenter. Pure and exported so
// scripts/test-program-bridge.mjs can assert it without a database — the states
// drive an email an organiser sends to a professor, and getting "overdue" wrong
// is a rude message to someone who registered last week.
//
//   link: { registrant_id, register_by, enforcement_status }
export function presenterState(link, now = new Date()) {
  if (!link) return 'pending';
  // Waived is a human decision and outranks everything: an invited keynote who
  // will never register through the form still presents.
  if (link.enforcement_status === 'waived') return 'waived';
  if (link.registrant_id) return 'registered';
  if (link.enforcement_status === 'lapsed') return 'lapsed';
  if (link.register_by && new Date(link.register_by) < new Date(now)) return 'overdue';
  return 'pending';
}

// Minutes a talk gets on the agenda. The call's own setting wins; the fallback
// is the format's convention, and 0 would produce a zero-length session that
// every agenda renderer draws as a hairline.
export function talkMinutes(call, format) {
  const cfg = call?.config || {};
  const n = Number(cfg.presentation_minutes);
  if (Number.isFinite(n) && n > 0) return n;
  return format === 'oral' ? 15 : 10;
}

export default function submissionsProgramRoutes(pool) {
  const router = express.Router();
  router.use(ownRoutes(router, roleGate(pool, (req, role) =>
    can.scientific(role) || (req.method === 'GET' && can.admin(role)))));

  const denied = (res) => res.status(403).json({ error: "Your role can't change this" });

  async function ownCall(id, tenantId) {
    const { rows } = await pool.query(
      `SELECT c.*, e.timezone AS event_timezone, e.id AS event_id, e.title AS event_title, e.slug AS event_slug
         FROM submission_calls c JOIN events e ON e.id = c.event_id
        WHERE c.id = $1 AND e.tenant_id = $2`, [id, tenantId]);
    return rows[0] || null;
  }
  async function eventFor(id) {
    return (await pool.query(`SELECT * FROM events WHERE id = $1`, [id])).rows[0];
  }

  // ---- the bridge -----------------------------------------------------------

  router.post('/submission-calls/:id/publish-program', async (req, res, next) => {
    if (!can.scientific(req.user.role)) return denied(res);
    const client = await pool.connect();
    try {
      const call = await ownCall(req.params.id, req.user.tenant_id);
      if (!call) return res.status(404).json({ error: 'Call not found' });
      const ev = await eventFor(call.event_id);

      const lt = await applyLocalFields(pool, call.event_timezone, req.body, ['register_by']);
      if (!lt.ok) return res.status(400).json({ error: lt.error });

      // Only what the committee has actually decided AND told the author. An
      // acceptance that has not been sent is not yet a fact the presenter can
      // be held to, and publishing it would put a session on a public agenda
      // before its author had been told.
      const { rows: accepted } = await client.query(
        `SELECT s.id, s.reference_code, s.title, s.presentation_format, s.track_id,
                t.name AS track_name,
                sub.full_name AS submitter_name, sub.affiliation, sub.country, sub.email AS submitter_email,
                l.id AS link_id, l.session_id, l.speaker_id, l.registrant_id, l.enforcement_status,
                (SELECT row_to_json(a) FROM submission_authors a
                  WHERE a.submission_id = s.id AND a.is_presenting
                  ORDER BY a.order_index LIMIT 1) AS presenter
           FROM submissions s
           JOIN decisions d ON d.submission_id = s.id AND d.notified_at IS NOT NULL
           LEFT JOIN submission_tracks t ON t.id = s.track_id
           LEFT JOIN submitters sub ON sub.id = s.submitting_author_id
           LEFT JOIN submission_program_links l ON l.submission_id = s.id
          WHERE s.call_id = $1 AND d.outcome = 'accept' AND s.status = 'decided'
          ORDER BY s.reference_code`, [call.id]);

      if (req.body.dry_run) {
        return res.json({
          dry_run: true, would_publish: accepted.length,
          oral: accepted.filter(a => a.presentation_format === 'oral').length,
          posters: accepted.filter(a => ['poster', 'eposter'].includes(a.presentation_format)).length,
          missing_presenter: accepted.filter(a => !a.presenter).map(a => a.reference_code),
        });
      }

      const roomFor = req.body.rooms || {};   // { track_id: 'Hall A' }
      const type = await ensurePresenterAttendeeType(pool, call.event_id);
      const out = { sessions: 0, speakers: 0, invited: 0, eposters: 0, skipped: [] };

      for (const a of accepted) {
        // A submission with no presenting author cannot become a session, a
        // speaker or an invitation. Reported rather than guessed at.
        if (!a.presenter || !a.presenter.full_name) {
          out.skipped.push({ reference_code: a.reference_code, why: 'no presenting author' });
          continue;
        }
        try {
          await client.query('BEGIN');

          let sessionId = a.session_id;
          if (a.presentation_format === 'oral') {
            const minutes = talkMinutes(call, 'oral');
            if (sessionId) {
              await client.query(
                `UPDATE sessions SET title = $2, track_id = $3 WHERE id = $1`,
                [sessionId, a.title, a.track_id ? null : null]);
            } else {
              const { rows } = await client.query(
                `INSERT INTO sessions (event_id, title, description, room, session_type, hidden,
                                       check_in_enabled, submission_id)
                 VALUES ($1,$2,$3,$4,'talk',true,true,$5) RETURNING id`,
                // Hidden on creation: the committee schedules the running order
                // in the Program screen and publishes when it is real. A talk
                // with no time on a public agenda is worse than no talk.
                [call.event_id, a.title, null, roomFor[a.track_id] || req.body.default_room || null, a.id]);
              sessionId = rows[0].id;
              out.sessions++;
            }
            // Duration is carried as the session's own note for the scheduler;
            // starts_at is the organiser's to set, not this endpoint's.
            await client.query(
              `UPDATE sessions SET description = COALESCE(description, $2) WHERE id = $1`,
              [sessionId, `${a.reference_code} · ${minutes} min`]);
          }

          // The speaker. Matched on the event's own unique index (event_id +
          // lower(email)) so a presenter with two accepted abstracts is one
          // speaker with two sessions, not two rows the organiser merges by
          // hand.
          let speakerId = a.speaker_id;
          const email = String(a.presenter.email || a.submitter_email || '').trim().toLowerCase() || null;
          if (!speakerId && email) {
            const { rows } = await client.query(
              `SELECT id FROM speakers WHERE event_id = $1 AND lower(email) = $2`, [call.event_id, email]);
            if (rows.length) speakerId = rows[0].id;
          }
          if (speakerId) {
            await client.query(
              `UPDATE speakers SET full_name = COALESCE(full_name, $2),
                      organization = COALESCE(organization, $3) WHERE id = $1`,
              [speakerId, a.presenter.full_name, a.presenter.affiliation || a.affiliation || null]);
          } else {
            const { rows } = await client.query(
              `INSERT INTO speakers (event_id, full_name, organization, email, hidden)
               VALUES ($1,$2,$3,$4,true) RETURNING id`,
              [call.event_id, a.presenter.full_name, a.presenter.affiliation || a.affiliation || null, email]);
            speakerId = rows[0].id;
            out.speakers++;
          }
          if (sessionId) {
            await client.query(
              `INSERT INTO session_speakers (session_id, speaker_id, role, sort_order)
               VALUES ($1,$2,'speaker',0) ON CONFLICT DO NOTHING`, [sessionId, speakerId]);
          }

          if (['poster', 'eposter'].includes(a.presentation_format)) {
            await client.query(
              `UPDATE submissions SET eposter_published = true WHERE id = $1`, [a.id]);
            out.eposters++;
          }

          // Is the presenter already registered? Matched by address, which is
          // the only thing the two sides share.
          let registrantId = a.registrant_id;
          if (!registrantId && email) {
            const { rows } = await client.query(
              `SELECT id FROM registrants WHERE event_id = $1 AND lower(email) = $2 LIMIT 1`,
              [call.event_id, email]);
            if (rows.length) registrantId = rows[0].id;
          }

          await client.query(
            `INSERT INTO submission_program_links
               (submission_id, session_id, speaker_id, registrant_id, badge_attendee_type_id,
                register_by, enforcement_status, synced_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,now())
             ON CONFLICT (submission_id) DO UPDATE
               SET session_id = COALESCE(EXCLUDED.session_id, submission_program_links.session_id),
                   speaker_id = COALESCE(EXCLUDED.speaker_id, submission_program_links.speaker_id),
                   registrant_id = COALESCE(EXCLUDED.registrant_id, submission_program_links.registrant_id),
                   badge_attendee_type_id = EXCLUDED.badge_attendee_type_id,
                   register_by = COALESCE(EXCLUDED.register_by, submission_program_links.register_by),
                   enforcement_status = CASE
                     -- A human's waiver is never overwritten by a re-run.
                     WHEN submission_program_links.enforcement_status = 'waived' THEN 'waived'
                     WHEN EXCLUDED.registrant_id IS NOT NULL THEN 'registered'
                     ELSE submission_program_links.enforcement_status END,
                   synced_at = now()`,
            [a.id, sessionId, speakerId, registrantId, type.id,
             req.body.register_by || null, registrantId ? 'registered' : 'pending']);

          await client.query('COMMIT');

          // Outside the transaction: an invitation email that fails must not
          // roll back a session that was correctly created.
          if (!registrantId && email && req.body.invite !== false) {
            try {
              const inv = await createInvitations(pool, call.event_id,
                [{ email, full_name: a.presenter.full_name }], req.user.id);
              const row = inv.created[0] || inv.updated[0];
              if (row) { await sendInvitation(pool, ev, row, 'email'); out.invited++; }
            } catch (err) {
              console.error('presenter invitation failed:', email, err.message);
            }
          }
        } catch (err) {
          await client.query('ROLLBACK').catch(() => {});
          out.skipped.push({ reference_code: a.reference_code, why: err.message });
        }
      }

      res.json(out);
    } catch (err) {
      next(err);
    } finally { client.release(); }
  });

  // The chase list. This is the revenue lever the plan is built on: an
  // acceptance is conditional on the presenter registering, and this is the
  // screen that says who has not.
  router.get('/submission-calls/:id/program-status', async (req, res, next) => {
    try {
      const call = await ownCall(req.params.id, req.user.tenant_id);
      if (!call) return res.status(404).json({ error: 'Call not found' });
      const { rows } = await pool.query(
        `SELECT s.id, s.reference_code, s.title, s.presentation_format,
                l.register_by, l.enforcement_status, l.registrant_id, l.session_id, l.speaker_id,
                l.reminded_at, l.id AS link_id,
                sp.full_name AS presenter_name, sp.email AS presenter_email,
                ses.title AS session_title, ses.starts_at, ses.room,
                r.status AS registrant_status
           FROM submissions s
           JOIN submission_program_links l ON l.submission_id = s.id
           LEFT JOIN speakers sp ON sp.id = l.speaker_id
           LEFT JOIN sessions ses ON ses.id = l.session_id
           LEFT JOIN registrants r ON r.id = l.registrant_id
          WHERE s.call_id = $1
          ORDER BY s.reference_code`, [call.id]);
      const now = new Date();
      const list = rows.map(r => ({ ...r, state: presenterState(r, now) }));
      const counts = {};
      for (const r of list) counts[r.state] = (counts[r.state] || 0) + 1;
      res.json({ presenters: list, counts });
    } catch (err) { next(err); }
  });

  // Re-checks who has registered since the last run and moves the clock on.
  // Deliberately an ENDPOINT and not a job: dropping a professor's accepted
  // case at midnight is a phone call no organiser wants to take, so 'lapsed' is
  // only ever set by a human pressing this with `lapse: true`.
  router.post('/submission-calls/:id/program-status/refresh', async (req, res, next) => {
    if (!can.scientific(req.user.role)) return denied(res);
    try {
      const call = await ownCall(req.params.id, req.user.tenant_id);
      if (!call) return res.status(404).json({ error: 'Call not found' });

      const matched = await pool.query(
        `UPDATE submission_program_links l
            SET registrant_id = r.id, enforcement_status = 'registered'
           FROM submissions s, speakers sp, registrants r
          WHERE l.submission_id = s.id AND s.call_id = $1
            AND sp.id = l.speaker_id AND r.event_id = s.event_id
            AND lower(r.email) = lower(sp.email)
            AND l.registrant_id IS NULL AND l.enforcement_status <> 'waived'
          RETURNING l.id`, [call.id]);

      const overdue = await pool.query(
        `UPDATE submission_program_links l
            SET enforcement_status = 'overdue'
           FROM submissions s
          WHERE l.submission_id = s.id AND s.call_id = $1
            AND l.registrant_id IS NULL AND l.register_by IS NOT NULL AND l.register_by < now()
            AND l.enforcement_status IN ('pending')
          RETURNING l.id`, [call.id]);

      let lapsed = { rowCount: 0 };
      if (req.body.lapse) {
        lapsed = await pool.query(
          `UPDATE submission_program_links l
              SET enforcement_status = 'lapsed'
             FROM submissions s
            WHERE l.submission_id = s.id AND s.call_id = $1 AND l.enforcement_status = 'overdue'
            RETURNING l.id`, [call.id]);
      }
      res.json({ registered: matched.rowCount, overdue: overdue.rowCount, lapsed: lapsed.rowCount });
    } catch (err) { next(err); }
  });

  router.patch('/submission-program-links/:id', async (req, res, next) => {
    if (!can.scientific(req.user.role)) return denied(res);
    try {
      const allowed = ['pending', 'registered', 'overdue', 'lapsed', 'waived'];
      if (req.body.enforcement_status && !allowed.includes(req.body.enforcement_status)) {
        return res.status(400).json({ error: 'Unknown status' });
      }
      const { rows } = await pool.query(
        `UPDATE submission_program_links l
            SET enforcement_status = COALESCE($3, l.enforcement_status),
                register_by = COALESCE($4, l.register_by)
           FROM submissions s, events e
          WHERE l.id = $1 AND s.id = l.submission_id AND e.id = s.event_id AND e.tenant_id = $2
          RETURNING l.*`,
        [req.params.id, req.user.tenant_id, req.body.enforcement_status || null, req.body.register_by || null]);
      if (!rows.length) return res.status(404).json({ error: 'Not found' });
      res.json({ link: rows[0] });
    } catch (err) { next(err); }
  });

  // ---- the competition ------------------------------------------------------

  router.get('/submission-calls/:id/judging-sessions', async (req, res, next) => {
    try {
      const call = await ownCall(req.params.id, req.user.tenant_id);
      if (!call) return res.status(404).json({ error: 'Call not found' });
      const { rows } = await pool.query(
        `SELECT j.*, (SELECT COUNT(*) FROM judging_slots s WHERE s.judging_session_id = j.id)::int AS slot_count
           FROM judging_sessions j WHERE j.call_id = $1
          ORDER BY j.competition_day, j.scheduled_at NULLS LAST`, [call.id]);
      res.json({ judging_sessions: rows });
    } catch (err) { next(err); }
  });

  router.post('/submission-calls/:id/judging-sessions', async (req, res, next) => {
    if (!can.scientific(req.user.role)) return denied(res);
    try {
      const call = await ownCall(req.params.id, req.user.tenant_id);
      if (!call) return res.status(404).json({ error: 'Call not found' });
      const lt = await applyLocalFields(pool, call.event_timezone, req.body, ['scheduled_at']);
      if (!lt.ok) return res.status(400).json({ error: lt.error });
      const { rows } = await pool.query(
        `INSERT INTO judging_sessions
           (event_id, call_id, name, competition_day, scheduled_at, presentation_minutes,
            discussion_minutes, prize_count, prize_amount, prize_currency, scores_visible_to_judges)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
        [call.event_id, call.id, String(req.body.name || 'Competition').trim(),
         req.body.competition_day || 1, req.body.scheduled_at || null,
         req.body.presentation_minutes || 12, req.body.discussion_minutes || 3,
         req.body.prize_count ?? null, req.body.prize_amount ?? null, req.body.prize_currency || null,
         !!req.body.scores_visible_to_judges]);
      res.status(201).json({ judging_session: rows[0] });
    } catch (err) { next(err); }
  });

  async function ownJudging(id, tenantId) {
    const { rows } = await pool.query(
      `SELECT j.*, c.judging_rubric_id, e.timezone AS event_timezone
         FROM judging_sessions j
         JOIN submission_calls c ON c.id = j.call_id
         JOIN events e ON e.id = j.event_id
        WHERE j.id = $1 AND e.tenant_id = $2`, [id, tenantId]);
    return rows[0] || null;
  }

  router.patch('/judging-sessions/:id', async (req, res, next) => {
    if (!can.scientific(req.user.role)) return denied(res);
    try {
      const j = await ownJudging(req.params.id, req.user.tenant_id);
      if (!j) return res.status(404).json({ error: 'Not found' });
      const lt = await applyLocalFields(pool, j.event_timezone, req.body, ['scheduled_at']);
      if (!lt.ok) return res.status(400).json({ error: lt.error });
      const sets = [], vals = [];
      for (const f of ['name', 'competition_day', 'scheduled_at', 'presentation_minutes',
                       'discussion_minutes', 'prize_count', 'prize_amount', 'prize_currency',
                       'scores_visible_to_judges', 'status', 'session_id']) {
        if (req.body[f] === undefined) continue;
        vals.push(req.body[f]);
        sets.push(`${f} = $${vals.length}`);
      }
      if (!sets.length) return res.json({ judging_session: j });
      vals.push(j.id);
      const { rows } = await pool.query(
        `UPDATE judging_sessions SET ${sets.join(', ')}, updated_at = now()
          WHERE id = $${vals.length} RETURNING *`, vals);
      res.json({ judging_session: rows[0] });
    } catch (err) { next(err); }
  });

  // The running order. Replaced wholesale, because that is how a chair edits it
  // — they drag the list and save.
  router.put('/judging-sessions/:id/slots', async (req, res, next) => {
    if (!can.scientific(req.user.role)) return denied(res);
    const client = await pool.connect();
    try {
      const j = await ownJudging(req.params.id, req.user.tenant_id);
      if (!j) return res.status(404).json({ error: 'Not found' });
      const ids = Array.isArray(req.body.submission_ids) ? req.body.submission_ids : [];
      await client.query('BEGIN');
      // Slots that already started are never removed by a re-order: a score
      // already given against one is the record of something that happened in a
      // room, and deleting it would take the judges' scores with it.
      await client.query(
        `DELETE FROM judging_slots WHERE judging_session_id = $1
           AND started_at IS NULL AND NOT (submission_id = ANY($2::uuid[]))`,
        [j.id, ids]);
      for (let i = 0; i < ids.length; i++) {
        await client.query(
          `INSERT INTO judging_slots (judging_session_id, submission_id, slot_order)
           VALUES ($1,$2,$3)
           ON CONFLICT (judging_session_id, submission_id) DO UPDATE SET slot_order = EXCLUDED.slot_order`,
          [j.id, ids[i], i]);
      }
      await client.query('COMMIT');
      const { rows } = await pool.query(
        `SELECT s.*, sub.reference_code, sub.title FROM judging_slots s
           JOIN submissions sub ON sub.id = s.submission_id
          WHERE s.judging_session_id = $1 ORDER BY s.slot_order`, [j.id]);
      res.json({ slots: rows });
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      next(err);
    } finally { client.release(); }
  });

  // The chair runs the room from here: start the clock, stop the clock. Every
  // judge's phone counts down from `started_at`, so they all show the same clock
  // without any of them agreeing on wall time — and a phone that reconnects
  // mid-talk lands on the right second instead of restarting the countdown.
  router.post('/judging-slots/:id/clock', async (req, res, next) => {
    if (!can.scientific(req.user.role)) return denied(res);
    try {
      const action = req.body.action;
      if (!['start', 'end', 'reset'].includes(action)) {
        return res.status(400).json({ error: 'action is start, end or reset' });
      }
      const set = action === 'start' ? `started_at = now(), ended_at = NULL`
                : action === 'end'   ? `ended_at = now()`
                : `started_at = NULL, ended_at = NULL`;
      const { rows } = await pool.query(
        `UPDATE judging_slots sl SET ${set}
           FROM judging_sessions j, events e
          WHERE sl.id = $1 AND j.id = sl.judging_session_id AND e.id = j.event_id AND e.tenant_id = $2
          RETURNING sl.*`, [req.params.id, req.user.tenant_id]);
      if (!rows.length) return res.status(404).json({ error: 'Slot not found' });
      // Starting a slot puts the block live, so a judge's phone showing "not
      // started yet" catches up without the chair pressing a second thing.
      if (action === 'start') {
        await pool.query(
          `UPDATE judging_sessions SET status = 'live' WHERE id = $1 AND status = 'draft'`,
          [rows[0].judging_session_id]);
      }
      res.json({ slot: rows[0] });
    } catch (err) { next(err); }
  });

  // The leaderboard. Live during the competition and final afterwards — the
  // same query either way, because a leaderboard that changes shape when the
  // last judge submits is one nobody trusts on the room screen.
  router.get('/judging-sessions/:id/leaderboard', async (req, res, next) => {
    try {
      const j = await ownJudging(req.params.id, req.user.tenant_id);
      if (!j) return res.status(404).json({ error: 'Not found' });
      const criteria = j.judging_rubric_id
        ? (await pool.query(`SELECT * FROM rubric_criteria WHERE rubric_id = $1 ORDER BY sort_order`,
            [j.judging_rubric_id])).rows
        : [];
      const top = topCriterion(criteria);

      const { rows } = await pool.query(
        `SELECT sl.id AS slot_id, sl.slot_order, sl.started_at, sl.ended_at,
                sub.id AS submission_id, sub.reference_code, sub.title,
                COALESCE(json_agg(json_build_object('id', js.id, 'reviewer_id', js.reviewer_id,
                         'weighted_total', js.weighted_total, 'scores', js.scores))
                  FILTER (WHERE js.submitted_at IS NOT NULL), '[]') AS scores
           FROM judging_slots sl
           JOIN submissions sub ON sub.id = sl.submission_id
           LEFT JOIN judge_scores js ON js.judging_slot_id = sl.id
          WHERE sl.judging_session_id = $1
          GROUP BY sl.id, sub.id ORDER BY sl.slot_order`, [j.id]);

      const board = rows.map(r => {
        const agg = aggregateReviews(r.scores);
        // The tie-break number: the mean on the heaviest criterion, which is
        // the thing the rubric says matters most.
        let topScore = null;
        if (top && r.scores.length) {
          const vals = r.scores.map(s => Number(s.scores?.[top.id])).filter(Number.isFinite);
          if (vals.length) topScore = vals.reduce((a, b) => a + b, 0) / vals.length;
        }
        return {
          submission_id: r.submission_id, reference_code: r.reference_code, title: r.title,
          slot_order: r.slot_order, started_at: r.started_at, ended_at: r.ended_at,
          judges_scored: agg.count, score: agg.mean, spread: agg.spread,
          top_criterion_score: topScore,
        };
      });

      // Only slots that have actually been judged are ranked. A presenter who
      // has not gone on yet sitting at the bottom of a screen in the room is
      // the kind of detail a chair notices immediately.
      const judged = board.filter(b => b.judges_scored > 0);
      const ranked = prizeRank(judged);
      const byId = new Map(ranked.map(r => [r.submission_id, r.place]));

      res.json({
        judging_session: j,
        leaderboard: board.map(b => ({ ...b, place: byId.get(b.submission_id) ?? null })),
        prize_count: j.prize_count,
        criteria,
      });
    } catch (err) { next(err); }
  });

  return router;
}
