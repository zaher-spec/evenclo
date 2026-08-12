// routes/judging.js
// What a judge's phone talks to during a live case competition. Mounted at
// /api, after resolveEvent; the principal is a `reviewers` row with is_judge,
// so a judge signs in once with the link they already have.
//
// Deliberately NOT part of routes/review.js. A judge is watching someone present
// on a stage: there is nothing to blind, and adding an exception to the blinding
// fence is how a fence stops meaning anything. This file may show names; that
// one may not.
//
// ── OFFLINE IS THE REQUIREMENT, NOT A NICE-TO-HAVE ──────────────────────────
// Ballrooms have poor wifi and a judge who loses a score because the hotel's
// access point dropped is a judge who goes back to paper. So the write path is
// built to be replayed: `judge_scores` is unique on (slot, reviewer), every
// submit is an UPSERT, and the phone sends `scored_at` — when it captured the
// score, which is not when the server received it. A queued score that drains
// four minutes late is an update, never a second vote, and the record still
// says when it was actually given. Same shape as the lead-capture queue.
//
// The clock is server-side too: every phone counts down from the slot's
// `started_at`, so all of them show the same number and one that reconnects
// mid-talk lands on the right second instead of restarting.

import express from 'express';
import { requireJudge } from '../submission-auth.js';
import { weightedTotal, missingCriteria, aggregateReviews, prizeRank, topCriterion } from '../submission-scoring.js';

export default function judgingRoutes(pool) {
  const router = express.Router();
  const gate = requireJudge(pool);

  // Which competition blocks this judge is on. Everything at the event they are
  // a judge for — a panel is appointed per congress, not per block, and asking
  // a chair to also assign judges to blocks is a step they will skip on the day.
  router.get('/judging/sessions', gate, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT j.id, j.name, j.competition_day, j.scheduled_at, j.status,
                j.presentation_minutes, j.discussion_minutes, j.scores_visible_to_judges,
                c.name AS call_name,
                (SELECT COUNT(*) FROM judging_slots s WHERE s.judging_session_id = j.id)::int AS slot_count,
                (SELECT COUNT(*) FROM judging_slots s
                   JOIN judge_scores sc ON sc.judging_slot_id = s.id AND sc.reviewer_id = $2
                  WHERE s.judging_session_id = j.id AND sc.submitted_at IS NOT NULL)::int AS scored_count
           FROM judging_sessions j
           JOIN submission_calls c ON c.id = j.call_id
          WHERE j.event_id = $1 AND j.status <> 'draft'
          ORDER BY j.competition_day, j.scheduled_at NULLS LAST`,
        [req.reviewer.event_id, req.reviewer.id]);
      res.json({ sessions: rows });
    } catch (err) { next(err); }
  });

  async function judgingFor(id, eventId) {
    const { rows } = await pool.query(
      `SELECT j.*, c.judging_rubric_id, c.name AS call_name
         FROM judging_sessions j JOIN submission_calls c ON c.id = j.call_id
        WHERE j.id = $1 AND j.event_id = $2`, [id, eventId]);
    return rows[0] || null;
  }

  // The running order, the rubric and this judge's own scores, in one call —
  // the phone loads this once when the block opens and should not need the
  // network again to render a scoring sheet.
  router.get('/judging/sessions/:id/slots', gate, async (req, res, next) => {
    try {
      const j = await judgingFor(req.params.id, req.reviewer.event_id);
      if (!j) return res.status(404).json({ error: 'Not found' });
      if (j.status === 'draft') return res.status(403).json({ error: 'This block has not opened yet' });

      const [slots, criteria, rubric] = await Promise.all([
        pool.query(
          `SELECT sl.id, sl.slot_order, sl.started_at, sl.ended_at,
                  sub.id AS submission_id, sub.reference_code, sub.title,
                  (SELECT a.full_name FROM submission_authors a
                    WHERE a.submission_id = sub.id AND a.is_presenting
                    ORDER BY a.order_index LIMIT 1) AS presenter,
                  sc.scores, sc.weighted_total, sc.comments, sc.submitted_at, sc.scored_at
             FROM judging_slots sl
             JOIN submissions sub ON sub.id = sl.submission_id
             LEFT JOIN judge_scores sc ON sc.judging_slot_id = sl.id AND sc.reviewer_id = $2
            WHERE sl.judging_session_id = $1
            ORDER BY sl.slot_order`, [j.id, req.reviewer.id]),
        j.judging_rubric_id
          ? pool.query(`SELECT * FROM rubric_criteria WHERE rubric_id = $1 ORDER BY sort_order`, [j.judging_rubric_id])
          : Promise.resolve({ rows: [] }),
        j.judging_rubric_id
          ? pool.query(`SELECT id, name, scale_min, scale_max, allow_half_points FROM rubrics WHERE id = $1`,
              [j.judging_rubric_id])
          : Promise.resolve({ rows: [] }),
      ]);

      res.json({
        judging_session: {
          id: j.id, name: j.name, competition_day: j.competition_day, status: j.status,
          presentation_minutes: j.presentation_minutes, discussion_minutes: j.discussion_minutes,
          scores_visible_to_judges: j.scores_visible_to_judges, call_name: j.call_name,
        },
        slots: slots.rows,
        criteria: criteria.rows,
        rubric: rubric.rows[0] || null,
        // The phone's clock is set against this, not against its own idea of
        // now — a device an hour out otherwise counts down from the wrong place.
        server_time: new Date().toISOString(),
      });
    } catch (err) { next(err); }
  });

  // One score. Safe to replay: the unique index makes the retry an update.
  router.post('/judging/slots/:id/score', gate, async (req, res, next) => {
    try {
      const { rows: slotRows } = await pool.query(
        `SELECT sl.*, j.id AS judging_session_id, j.status, c.judging_rubric_id
           FROM judging_slots sl
           JOIN judging_sessions j ON j.id = sl.judging_session_id
           JOIN submission_calls c ON c.id = j.call_id
          WHERE sl.id = $1 AND j.event_id = $2`, [req.params.id, req.reviewer.event_id]);
      const slot = slotRows[0];
      if (!slot) return res.status(404).json({ error: 'Slot not found' });
      if (slot.status === 'draft') return res.status(403).json({ error: 'This block has not opened yet' });

      const criteria = slot.judging_rubric_id
        ? (await pool.query(`SELECT * FROM rubric_criteria WHERE rubric_id = $1`, [slot.judging_rubric_id])).rows
        : [];
      const scores = req.body.scores || {};
      const submitting = req.body.submit !== false;

      if (submitting) {
        const missing = missingCriteria(criteria, scores);
        if (missing.length) return res.status(400).json({ error: 'Score every criterion', missing });
      }

      // A judge who has already submitted cannot quietly re-score after seeing
      // the next presenter. Re-opening is the chair's call, and it is a
      // different endpoint on the organiser's side.
      const existing = (await pool.query(
        `SELECT submitted_at FROM judge_scores WHERE judging_slot_id = $1 AND reviewer_id = $2`,
        [slot.id, req.reviewer.id])).rows[0];
      if (existing && existing.submitted_at && submitting && !req.body.replay) {
        return res.status(409).json({ error: 'You have already scored this one', locked: true });
      }

      const total = weightedTotal(criteria, scores);
      // scored_at comes from the phone: a queued score that drains four minutes
      // later still says when it was actually given, which is the only thing
      // that can settle a dispute about a slot.
      const scoredAt = req.body.scored_at && !isNaN(Date.parse(req.body.scored_at))
        ? new Date(req.body.scored_at) : new Date();

      const { rows } = await pool.query(
        `INSERT INTO judge_scores (judging_slot_id, reviewer_id, scores, weighted_total, comments, submitted_at, scored_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (judging_slot_id, reviewer_id) DO UPDATE
           SET scores = EXCLUDED.scores, weighted_total = EXCLUDED.weighted_total,
               comments = EXCLUDED.comments,
               submitted_at = COALESCE(judge_scores.submitted_at, EXCLUDED.submitted_at),
               scored_at = COALESCE(judge_scores.scored_at, EXCLUDED.scored_at),
               updated_at = now()
         RETURNING *`,
        [slot.id, req.reviewer.id, JSON.stringify(scores), total,
         req.body.comments || null, submitting ? new Date() : null, scoredAt]);
      res.json({ score: rows[0] });
    } catch (err) { next(err); }
  });

  // What a judge may see of the standings, which is usually nothing until the
  // block closes: live scores are how a room's third judge anchors on the first
  // two, and a competition decided by anchoring is a competition with a
  // complaint attached.
  router.get('/judging/sessions/:id/leaderboard', gate, async (req, res, next) => {
    try {
      const j = await judgingFor(req.params.id, req.reviewer.event_id);
      if (!j) return res.status(404).json({ error: 'Not found' });
      if (!j.scores_visible_to_judges && j.status !== 'closed') {
        return res.status(403).json({ error: 'Scores are shown once the chair closes this block' });
      }
      const criteria = j.judging_rubric_id
        ? (await pool.query(`SELECT * FROM rubric_criteria WHERE rubric_id = $1 ORDER BY sort_order`,
            [j.judging_rubric_id])).rows
        : [];
      const top = topCriterion(criteria);
      const { rows } = await pool.query(
        `SELECT sub.id AS submission_id, sub.reference_code, sub.title,
                COALESCE(json_agg(json_build_object('id', js.id, 'weighted_total', js.weighted_total,
                         'scores', js.scores)) FILTER (WHERE js.submitted_at IS NOT NULL), '[]') AS scores
           FROM judging_slots sl
           JOIN submissions sub ON sub.id = sl.submission_id
           LEFT JOIN judge_scores js ON js.judging_slot_id = sl.id
          WHERE sl.judging_session_id = $1
          GROUP BY sub.id ORDER BY MIN(sl.slot_order)`, [j.id]);

      const board = rows.map(r => {
        const agg = aggregateReviews(r.scores);
        let topScore = null;
        if (top && r.scores.length) {
          const vals = r.scores.map(s => Number(s.scores?.[top.id])).filter(Number.isFinite);
          if (vals.length) topScore = vals.reduce((a, b) => a + b, 0) / vals.length;
        }
        return { submission_id: r.submission_id, reference_code: r.reference_code, title: r.title,
          score: agg.mean, spread: agg.spread, judges_scored: agg.count, top_criterion_score: topScore };
      }).filter(b => b.judges_scored > 0);

      res.json({ leaderboard: prizeRank(board), prize_count: j.prize_count });
    } catch (err) { next(err); }
  });

  return router;
}
