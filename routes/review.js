// routes/review.js
// The reviewer's portal API. Mounted at /api, AFTER resolveEvent — a reviewer
// arrives at the congress's own address and their session is pinned to it.
//
// ── THE BLINDING FENCE ──────────────────────────────────────────────────────
// The most expensive failure in this category is a blinded interface backed by
// an unblinded API response, discovered by the one reviewer who opens devtools.
// So blinding here is a QUERY rule, not a view rule, and it has three parts:
//
//   1. No query in this file names `submission_authors`. The author columns are
//      in their own table precisely so that "never join it" is a rule a test
//      can walk the source and enforce — a scrub function over a loaded row is
//      a rule that has to be remembered by every future handler.
//   2. Files are filtered to the reviewer-visible kinds. Consent and ethics
//      approval documents are ADMIN-ONLY and are never listed, never streamed.
//   3. Fields the call marked `blind: true`, and real filenames, are dropped by
//      blindedView() before serialisation.
//
// scripts/test-review-fence.mjs asserts all three. If a future endpoint needs
// author names, it does not belong in this file.

import express from 'express';
import {
  requireReviewer, issueLink, redeemLink, issueLoginCode, verifyLoginCode,
  issueSubmissionSession, clearSubmissionSession, findByEmail,
} from '../submission-auth.js';
import { sendReviewerInvite, sendLoginCode } from '../submission-emails.js';
import { blindKeys } from '../submission-model.js';
import { weightedTotal, missingCriteria } from '../submission-scoring.js';
import { streamPrivateFile } from '../private-upload.js';

// The only file kinds a reviewer may ever see.
const REVIEWER_FILE_KINDS = ['figure', 'table', 'video', 'slide_deck'];

const LINK_WINDOW_MS = 60 * 1000;
const lastLinkAt = new Map();
function tooSoon(key) {
  const now = Date.now();
  const prev = lastLinkAt.get(key);
  if (prev && now - prev < LINK_WINDOW_MS) return true;
  lastLinkAt.set(key, now);
  if (lastLinkAt.size > 5000) lastLinkAt.clear();
  return false;
}

// The projection. Pure and exported so the fence test can assert it directly
// rather than inferring it from a response body.
//
// `blind_mode`:
//   open   — nothing is withheld; some tracks review openly on purpose
//   single — the reviewer is anonymous to the author, not the other way round,
//            so the author-identifying fields still go
//   double — everything the schema marked blind is dropped
export function blindedView(submission, files, blindMode) {
  const schema = Array.isArray(submission.form_schema) ? submission.form_schema : [];
  const data = { ...(submission.form_data || {}) };
  const hidden = [];

  if (blindMode !== 'open') {
    for (const key of blindKeys(schema)) {
      if (key in data) { delete data[key]; hidden.push(key); }
    }
  }

  return {
    id: submission.id,
    reference_code: submission.reference_code,
    title: submission.title,
    track_name: submission.track_name,
    call_name: submission.call_name,
    type_key: submission.type_key,
    is_late: submission.is_late,
    submitted_at: submission.submitted_at,
    blind_mode: blindMode,
    // Only the fields the reviewer may see, and only the definitions of those:
    // the schema is sent so the portal can render sections in the committee's
    // own order with the committee's own captions.
    form_schema: blindMode === 'open' ? schema : schema.filter(f => !f.blind),
    form_data: data,
    hidden_fields: hidden,
    files: (files || [])
      .filter(f => REVIEWER_FILE_KINDS.includes(f.kind))
      .map(f => ({
        id: f.id, kind: f.kind, caption: f.caption, mime: f.mime, bytes: f.bytes,
        // The real filename is routinely 'ahmed-kasr-alainy-case3.jpg', which
        // un-blinds a review more reliably than the body text ever would.
        filename: f.display_filename || `${f.kind}-${f.sort_order + 1}`,
      })),
  };
}

const RECOMMENDATIONS = ['accept_oral', 'accept_poster', 'accept_pub', 'revise', 'reject'];

export default function reviewRoutes(pool) {
  const router = express.Router();
  const gate = requireReviewer(pool);

  const eventGuard = (req, res, next) => {
    if (!req.event) return res.status(404).json({ error: 'No event in scope' });
    next();
  };

  // ---- sign-in --------------------------------------------------------------

  // Always 200. A reviewer panel is exactly the list a double-blind congress
  // must not leak, and an endpoint that answers differently for a known address
  // is a probe for it.
  router.post('/review/auth/request-link', eventGuard, async (req, res, next) => {
    try {
      const email = String(req.body.email || '').trim().toLowerCase();
      const ok = { ok: true, message: 'If that address is on the review panel, a link is on its way.' };
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return res.json(ok);
      if (tooSoon(`rev:${email}`)) return res.json(ok);
      // Note the difference from the author door: a reviewer is never created
      // here. The committee decides who reviews.
      const rv = await findByEmail(pool, 'reviewer', email, req.event.id);
      if (!rv || rv.status === 'disabled') return res.json(ok);
      const link = await issueLink(pool, 'reviewer', rv.id);
      const { rows } = await pool.query(
        `SELECT COUNT(*)::int AS n, MIN(due_at) AS due FROM review_assignments
          WHERE reviewer_id = $1 AND status <> 'declined'`, [rv.id]);
      sendReviewerInvite({
        pool, event: req.event, to: { email, name: rv.full_name }, lang: rv.preferred_language,
        token: link.token, expiresAt: link.expires_at,
        assignedCount: rows[0].n, dueAt: rows[0].due,
      }).catch(err => console.error('reviewer link email failed:', err.message));
      res.json(ok);
    } catch (err) { next(err); }
  });

  router.post('/review/auth/request-code', eventGuard, async (req, res, next) => {
    try {
      const email = String(req.body.email || '').trim().toLowerCase();
      const ok = { ok: true, message: 'If that address is on the review panel, a code is on its way.' };
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return res.json(ok);
      if (tooSoon(`revcode:${email}`)) return res.json(ok);
      const rv = await findByEmail(pool, 'reviewer', email, req.event.id);
      if (!rv || rv.status === 'disabled') return res.json(ok);
      const { code, ttl_minutes } = await issueLoginCode(pool, 'reviewer', rv.id);
      sendLoginCode({
        pool, event: req.event, to: { email, name: rv.full_name }, lang: rv.preferred_language,
        code, minutes: ttl_minutes, audience: 'reviewer',
      }).catch(err => console.error('reviewer code email failed:', err.message));
      res.json(ok);
    } catch (err) { next(err); }
  });

  router.post('/review/auth/verify', eventGuard, async (req, res, next) => {
    try {
      const email = String(req.body.email || '').trim().toLowerCase();
      const bad = () => res.status(401).json({ error: 'That code is not valid. Ask for a new one.' });
      const rv = await findByEmail(pool, 'reviewer', email, req.event.id);
      if (!rv || rv.status === 'disabled') return bad();
      const row = await verifyLoginCode(pool, 'reviewer', rv.id, req.body.code);
      if (!row) return bad();
      await activate(row.id);
      const token = issueSubmissionSession(res, 'reviewer', { id: row.id, eventId: row.event_id });
      res.json({ ok: true, token, reviewer: publicReviewer(row) });
    } catch (err) { next(err); }
  });

  router.post('/review/auth/redeem', eventGuard, async (req, res, next) => {
    try {
      const out = await redeemLink(pool, 'reviewer', req.body.token);
      if (!out.ok) return res.status(401).json({ error: out.error });
      await activate(out.row.id);
      const token = issueSubmissionSession(res, 'reviewer', { id: out.row.id, eventId: out.row.event_id });
      res.json({ ok: true, token, reviewer: publicReviewer(out.row) });
    } catch (err) { next(err); }
  });

  router.post('/review/auth/logout', (req, res) => {
    clearSubmissionSession(res, 'reviewer');
    res.json({ ok: true });
  });

  // An invited reviewer becomes active the first time they actually arrive,
  // which is what the chair's progress screen means by "has not started".
  async function activate(id) {
    await pool.query(
      `UPDATE reviewers SET status = 'active' WHERE id = $1 AND status = 'invited'`, [id]);
  }

  function publicReviewer(row) {
    const { portal_token_hash, login_code_hash, login_code_expires_at, portal_token_expires_at, ...rest } = row;
    return rest;
  }

  router.get('/review/me', gate, async (req, res, next) => {
    try {
      // The rubric rides along: the portal cannot render a scoring sheet
      // without it and would otherwise fetch it per assignment.
      const { rows } = await pool.query(
        `SELECT DISTINCT r.id, r.name, r.scale_min, r.scale_max, r.allow_half_points
           FROM rubrics r
           JOIN submission_calls c ON c.rubric_id = r.id
          WHERE c.event_id = $1`, [req.reviewer.event_id]);
      const criteria = rows.length
        ? (await pool.query(
            `SELECT * FROM rubric_criteria WHERE rubric_id = ANY($1::uuid[]) ORDER BY sort_order`,
            [rows.map(r => r.id)])).rows
        : [];
      res.json({ reviewer: publicReviewer(req.reviewer), rubrics: rows, criteria });
    } catch (err) { next(err); }
  });

  // ---- assignments ----------------------------------------------------------

  router.get('/review/assignments', gate, async (req, res, next) => {
    try {
      const where = ['ra.reviewer_id = $1'];
      const vals = [req.reviewer.id];
      if (req.query.status) { vals.push(req.query.status); where.push(`ra.status = $${vals.length}`); }
      if (req.query.round)  { vals.push(req.query.round);  where.push(`ra.round = $${vals.length}`); }
      // No join to submission_authors anywhere in this file — see the header.
      const { rows } = await pool.query(
        `SELECT ra.id, ra.status, ra.round, ra.due_at, ra.assigned_at,
                s.id AS submission_id, s.reference_code, s.title, s.is_late,
                t.name AS track_name, c.name AS call_name, c.type_key, c.blind_mode,
                rv.submitted_at, rv.weighted_total
           FROM review_assignments ra
           JOIN submissions s ON s.id = ra.submission_id
           JOIN submission_calls c ON c.id = s.call_id
           LEFT JOIN submission_tracks t ON t.id = s.track_id
           LEFT JOIN reviews rv ON rv.assignment_id = ra.id
          WHERE ${where.join(' AND ')}
          ORDER BY ra.due_at NULLS LAST, ra.assigned_at`, vals);
      // At an open-review call the title is the title; at a blinded one it
      // still is — the fence is on the by-line, not on the work.
      res.json({
        assignments: rows,
        pending: rows.filter(r => !r.submitted_at && r.status !== 'declined').length,
      });
    } catch (err) { next(err); }
  });

  async function assignmentFor(id, reviewerId) {
    const { rows } = await pool.query(
      `SELECT ra.*, s.id AS submission_id, s.reference_code, s.title, s.is_late, s.submitted_at AS filed_at,
              s.form_data,
              c.blind_mode, c.form_schema, c.name AS call_name, c.type_key, c.rubric_id,
              t.name AS track_name
         FROM review_assignments ra
         JOIN submissions s ON s.id = ra.submission_id
         JOIN submission_calls c ON c.id = s.call_id
         LEFT JOIN submission_tracks t ON t.id = s.track_id
        WHERE ra.id = $1 AND ra.reviewer_id = $2`, [id, reviewerId]);
    return rows[0] || null;
  }

  router.get('/review/assignments/:id', gate, async (req, res, next) => {
    try {
      const a = await assignmentFor(req.params.id, req.reviewer.id);
      if (!a) return res.status(404).json({ error: 'Assignment not found' });
      // A declined assignment is not readable: declining is how a reviewer says
      // they should not see it, and leaving it open afterwards defeats that.
      if (a.status === 'declined') return res.status(403).json({ error: 'You declined this one' });

      const files = (await pool.query(
        `SELECT id, kind, display_filename, caption, mime, bytes, sort_order
           FROM submission_files
          WHERE submission_id = $1 AND kind = ANY($2::text[])
          ORDER BY kind, sort_order`, [a.submission_id, REVIEWER_FILE_KINDS])).rows;

      const [review, criteria, previous] = await Promise.all([
        pool.query(`SELECT * FROM reviews WHERE assignment_id = $1`, [a.id]),
        a.rubric_id
          ? pool.query(`SELECT * FROM rubric_criteria WHERE rubric_id = $1 ORDER BY sort_order`, [a.rubric_id])
          : Promise.resolve({ rows: [] }),
        // In a second round, what THIS reviewer said the first time. Without it
        // they are re-reviewing a revision against a memory of what they asked
        // for, which is how round 2 produces a contradictory score. Their own
        // reviews only — the other reviewers' remain the chair's business, and
        // this query names no author table.
        a.round > 1
          ? pool.query(
              `SELECT ra.round, r.weighted_total, r.recommendation,
                      r.comments_to_author, r.submitted_at
                 FROM review_assignments ra
                 JOIN reviews r ON r.assignment_id = ra.id
                WHERE ra.submission_id = $1 AND ra.reviewer_id = $2
                  AND ra.round < $3 AND r.submitted_at IS NOT NULL
                ORDER BY ra.round`, [a.submission_id, req.reviewer.id, a.round])
          : Promise.resolve({ rows: [] }),
      ]);

      res.json({
        assignment: {
          id: a.id, status: a.status, round: a.round, due_at: a.due_at, assigned_at: a.assigned_at,
        },
        submission: blindedView(a, files, a.blind_mode),
        review: review.rows[0] || null,
        criteria: criteria.rows,
        previous_reviews: previous.rows,
      });
    } catch (err) { next(err); }
  });

  // Accept / decline / conflict. Three taps, and the highest-friction step in
  // the whole pipeline: a round stalls on reviewers who never start, not on
  // reviewers who lack a form.
  router.post('/review/assignments/:id/respond', gate, async (req, res, next) => {
    try {
      const a = await assignmentFor(req.params.id, req.reviewer.id);
      if (!a) return res.status(404).json({ error: 'Assignment not found' });
      const answer = req.body.response;
      if (!['accepted', 'declined', 'conflict'].includes(answer)) {
        return res.status(400).json({ error: 'Answer accepted, declined or conflict' });
      }
      if (answer === 'conflict') {
        // A declared conflict is BOTH: the assignment goes away and the row is
        // written, so the allocator never offers this pair again.
        await pool.query(
          `INSERT INTO conflicts (submission_id, reviewer_id, source, detail, status)
           VALUES ($1,$2,'declared',$3,'enforced')
           ON CONFLICT (submission_id, reviewer_id, source) DO UPDATE SET status = 'enforced'`,
          [a.submission_id, req.reviewer.id,
           { reason: String(req.body.reason || 'Declared by the reviewer').slice(0, 1000) }]);
      }
      const { rows } = await pool.query(
        `UPDATE review_assignments
            SET status = $2, responded_at = now(), declined_reason = $3
          WHERE id = $1 RETURNING *`,
        [a.id, answer === 'accepted' ? 'accepted' : 'declined',
         answer === 'accepted' ? null : String(req.body.reason || (answer === 'conflict' ? 'Conflict of interest' : '')).slice(0, 1000)]);
      res.json({ assignment: rows[0] });
    } catch (err) { next(err); }
  });

  // Save a draft review or submit it. One endpoint, because a reviewer scoring
  // on a phone in a taxi and one finishing at a desk are the same act split
  // across two sittings.
  router.put('/review/assignments/:id/review', gate, async (req, res, next) => {
    try {
      const a = await assignmentFor(req.params.id, req.reviewer.id);
      if (!a) return res.status(404).json({ error: 'Assignment not found' });
      if (a.status === 'declined') return res.status(403).json({ error: 'You declined this one' });

      const criteria = a.rubric_id
        ? (await pool.query(`SELECT * FROM rubric_criteria WHERE rubric_id = $1`, [a.rubric_id])).rows
        : [];
      const scores = req.body.scores || {};
      const submitting = !!req.body.submit;

      if (submitting) {
        const missing = missingCriteria(criteria, scores);
        if (missing.length) {
          return res.status(400).json({ error: 'Score every criterion before submitting', missing });
        }
      }
      // Scores outside the rubric's own scale are refused rather than clamped:
      // a 12 on a 1–10 scale is a typo, and silently storing 10 hides it from
      // the person who could fix it.
      const rubric = a.rubric_id
        ? (await pool.query(`SELECT scale_min, scale_max FROM rubrics WHERE id = $1`, [a.rubric_id])).rows[0]
        : null;
      if (rubric) {
        for (const c of criteria) {
          const v = scores[c.id];
          if (v == null || v === '') continue;
          const n = Number(v);
          if (!Number.isFinite(n) || n < rubric.scale_min || n > rubric.scale_max) {
            return res.status(400).json({ error: `Scores run from ${rubric.scale_min} to ${rubric.scale_max}.` });
          }
        }
      }

      // Mirrors reviews_recommendation_chk (migration 067): a bad value is the
      // caller's mistake, answered 400, not a constraint failure answered 500.
      if (req.body.recommendation && !RECOMMENDATIONS.includes(req.body.recommendation)) {
        return res.status(400).json({ error: 'Unknown recommendation' });
      }
      const total = weightedTotal(criteria, scores);
      const { rows } = await pool.query(
        `INSERT INTO reviews (assignment_id, scores, weighted_total, recommendation,
                              comments_to_author, comments_to_chair, confidence, submitted_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (assignment_id) DO UPDATE
           SET scores = EXCLUDED.scores, weighted_total = EXCLUDED.weighted_total,
               recommendation = EXCLUDED.recommendation,
               comments_to_author = EXCLUDED.comments_to_author,
               comments_to_chair = EXCLUDED.comments_to_chair,
               confidence = EXCLUDED.confidence,
               -- A submitted review stays submitted: re-saving edits it, it does
               -- not un-submit it under a chair who has already read it.
               submitted_at = COALESCE(reviews.submitted_at, EXCLUDED.submitted_at),
               updated_at = now()
         RETURNING *`,
        [a.id, JSON.stringify(scores), total, req.body.recommendation || null,
         req.body.comments_to_author || null, req.body.comments_to_chair || null,
         req.body.confidence ?? null, submitting ? new Date() : null]);

      if (submitting) {
        await pool.query(
          `UPDATE review_assignments SET status = 'completed' WHERE id = $1`, [a.id]);
      }
      res.json({ review: rows[0] });
    } catch (err) { next(err); }
  });

  // Figures. Filtered to the reviewer-visible kinds in the query itself, so a
  // guessed file id from a consent document is a 404 and not a disclosure.
  router.get('/review/assignments/:id/files/:fileId', gate, async (req, res, next) => {
    try {
      const a = await assignmentFor(req.params.id, req.reviewer.id);
      if (!a || a.status === 'declined') return res.status(404).json({ error: 'File not found' });
      const { rows } = await pool.query(
        `SELECT gcs_path, mime, display_filename FROM submission_files
          WHERE id = $1 AND submission_id = $2 AND kind = ANY($3::text[])`,
        [req.params.fileId, a.submission_id, REVIEWER_FILE_KINDS]);
      if (!rows.length) return res.status(404).json({ error: 'File not found' });
      res.setHeader('Content-Type', rows[0].mime || 'application/octet-stream');
      // The display name, never the original — the filename is a blinding hole.
      res.setHeader('Content-Disposition', `inline; filename="${rows[0].display_filename || 'figure'}"`);
      await streamPrivateFile(rows[0].gcs_path, res);
    } catch (err) { next(err); }
  });

  return router;
}
