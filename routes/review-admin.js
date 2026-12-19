// routes/review-admin.js
// The committee's side of review: the panel, who reviews what, how far along
// they are, and the decisions that come out. Mounted at /dashboard/api under
// the same can.scientific gate as routes/submissions-admin.js.
//
// Assignment is done by submission-allocation.js, which is pure and knows
// nothing about the database — this router loads the state, hands it over, and
// commits what comes back. That is what makes "dry run" and "commit" the same
// code rather than two implementations that disagree the one time it matters.
//
// The decision path is deliberately two steps: DECIDE writes what the committee
// concluded, NOTIFY tells the authors. A congress decides over an afternoon and
// sends on a chosen morning, and one endpoint that did both would mean the
// first mis-click emails four hundred people.

import express from 'express';
import { roleGate, can, ownRoutes } from '../auth.js';
import { applyLocalFields } from '../tz.js';
import { issueLink } from '../submission-auth.js';
import { sendReviewerInvite, sendReviewerReminder, sendDecisionLetter } from '../submission-emails.js';
import { allocate, detectConflicts } from '../submission-allocation.js';
import { aggregateReviews, normalizeByReviewer, suggestDecision, rankSubmissions } from '../submission-scoring.js';
import { fireWebhooks } from '../webhooks.js';

const DEFAULT_LETTERS = {
  accept: {
    subject: 'Your submission has been accepted — {{reference_code}}',
    body: `<p>We are pleased to tell you that <strong>{{title}}</strong> ({{reference_code}}) has been
           accepted for {{format}}.</p>
           <p>Please confirm on your submission page that you will present. The scientific committee
           needs your answer to build the programme.</p>`,
  },
  revise: {
    subject: 'Revisions requested — {{reference_code}}',
    body: `<p>The committee would like to see <strong>{{title}}</strong> ({{reference_code}}) again with
           revisions. Your reviewers' comments are on your submission page.</p>`,
  },
  reject: {
    subject: 'Decision on your submission — {{reference_code}}',
    body: `<p>Thank you for submitting <strong>{{title}}</strong> ({{reference_code}}). The committee
           received more submissions than the programme can hold and was not able to accept it this year.</p>
           <p>Any comments the reviewers released to you are on your submission page.</p>`,
  },
};

const FORMAT_WORDS = {
  oral: 'oral presentation', poster: 'poster presentation',
  eposter: 'e-poster', publication_only: 'publication only',
};

// An author's title goes into an HTML letter, so it is escaped there.
const escHtml = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export function fillTemplate(text, vars, html = false) {
  return String(text || '').replace(/\{\{(\w+)\}\}/g, (_, k) => html ? escHtml(vars[k]) : String(vars[k] ?? ''));
}

// The decision outcomes and formats the decisions table accepts (migration 067).
const OUTCOMES = ['accept', 'revise', 'reject'];
const FORMATS = ['oral', 'poster', 'eposter', 'publication_only'];

// The committee writes letters as plain text in the call editor (stored in
// call.config.letters); a blank subject or body falls back to the standard one.
// Plain text is escaped and split into paragraphs; {{placeholders}} survive.
export function letterTemplates(saved, override) {
  const out = {};
  for (const k of Object.keys(DEFAULT_LETTERS)) {
    const s = { ...(saved?.[k] || {}), ...(override?.[k] || {}) };
    const body = String(s.body || '').trim();
    out[k] = {
      subject: String(s.subject || '').trim() || DEFAULT_LETTERS[k].subject,
      body: body
        ? body.split(/\n{2,}/).map(p => `<p>${escHtml(p).replace(/\n/g, '<br>')}</p>`).join('')
        : DEFAULT_LETTERS[k].body,
    };
  }
  return out;
}

export default function reviewAdminRoutes(pool) {
  const router = express.Router();
  router.use(ownRoutes(router, roleGate(pool, (req, role) =>
    can.scientific(role) || (req.method === 'GET' && can.admin(role)))));

  const denied = (res) => res.status(403).json({ error: "Your role can't change this" });

  async function ownEvent(eventId, tenantId) {
    // A non-UUID (a page opened without ?event= sends 'null') is not found, not a 500.
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(eventId))) return null;
    const { rows } = await pool.query(
      `SELECT id, title, slug, timezone FROM events WHERE id = $1 AND tenant_id = $2`, [eventId, tenantId]);
    return rows[0] || null;
  }
  async function ownCall(id, tenantId) {
    const { rows } = await pool.query(
      `SELECT c.*, e.timezone AS event_timezone, e.title AS event_title, e.slug AS event_slug,
              e.id AS event_id, r.normalize_scores, r.decision_thresholds
         FROM submission_calls c
         JOIN events e ON e.id = c.event_id
         LEFT JOIN rubrics r ON r.id = c.rubric_id
        WHERE c.id = $1 AND e.tenant_id = $2`, [id, tenantId]);
    return rows[0] || null;
  }
  // The full event row, needed by the email envelope (branding, colours).
  async function eventFor(id) {
    const { rows } = await pool.query(`SELECT * FROM events WHERE id = $1`, [id]);
    return rows[0];
  }
  // Never returns the credential columns. Same rule as stripToken() on the
  // speaker row: SELECT * plus a JSON response is how a portal token ends up in
  // a dashboard payload.
  function publicReviewer(row) {
    const { portal_token_hash, login_code_hash, login_code_expires_at, portal_token_expires_at, ...rest } = row;
    return { ...rest, has_link: !!portal_token_hash };
  }

  // ---- the panel ------------------------------------------------------------

  router.get('/events/:eventId/reviewers', async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { rows } = await pool.query(
        `SELECT r.*,
                COUNT(ra.id) FILTER (WHERE ra.status <> 'declined')::int AS assigned_count,
                COUNT(rv.submitted_at)::int AS completed_count
           FROM reviewers r
           LEFT JOIN review_assignments ra ON ra.reviewer_id = r.id
           LEFT JOIN reviews rv ON rv.assignment_id = ra.id AND rv.submitted_at IS NOT NULL
          WHERE r.event_id = $1
          GROUP BY r.id ORDER BY r.full_name NULLS LAST, r.email`, [ev.id]);
      res.json({ reviewers: rows.map(publicReviewer) });
    } catch (err) { next(err); }
  });

  router.post('/events/:eventId/reviewers', async (req, res, next) => {
    if (!can.scientific(req.user.role)) return denied(res);
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      // One endpoint for one reviewer and for a pasted list: a committee adds
      // its panel in one go, and a second bulk endpoint would be the same code
      // with a different name.
      const list = Array.isArray(req.body.reviewers) ? req.body.reviewers : [req.body];
      const added = [], skipped = [];
      for (const r of list) {
        const email = String(r.email || '').trim().toLowerCase();
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { skipped.push({ email: r.email, why: 'not an address' }); continue; }
        const { rows } = await pool.query(
          `INSERT INTO reviewers (tenant_id, event_id, email, full_name, affiliation, country,
                                  expertise_tags, track_ids, max_load, is_judge, preferred_language)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
           ON CONFLICT (event_id, lower(email)) DO UPDATE
             SET full_name = COALESCE(EXCLUDED.full_name, reviewers.full_name),
                 affiliation = COALESCE(EXCLUDED.affiliation, reviewers.affiliation),
                 updated_at = now()
           RETURNING *`,
          [req.user.tenant_id, ev.id, email, r.full_name || null, r.affiliation || null,
           r.country || null, r.expertise_tags || [], r.track_ids || [],
           r.max_load ?? 20, !!r.is_judge, r.preferred_language === 'ar' ? 'ar' : 'en']);
        added.push(publicReviewer(rows[0]));
      }
      res.status(201).json({ reviewers: added, skipped });
    } catch (err) { next(err); }
  });

  async function ownReviewer(id, tenantId) {
    const { rows } = await pool.query(
      `SELECT r.*, e.title AS event_title FROM reviewers r JOIN events e ON e.id = r.event_id
        WHERE r.id = $1 AND e.tenant_id = $2`, [id, tenantId]);
    return rows[0] || null;
  }

  router.patch('/reviewers/:id', async (req, res, next) => {
    if (!can.scientific(req.user.role)) return denied(res);
    try {
      if (!await ownReviewer(req.params.id, req.user.tenant_id)) {
        return res.status(404).json({ error: 'Reviewer not found' });
      }
      const sets = [], vals = [];
      for (const f of ['full_name', 'affiliation', 'country', 'expertise_tags', 'track_ids',
                       'max_load', 'is_judge', 'status', 'preferred_language']) {
        if (req.body[f] === undefined) continue;
        vals.push(req.body[f]);
        sets.push(`${f} = $${vals.length}`);
      }
      if (!sets.length) return res.json({ ok: true });
      vals.push(req.params.id);
      const { rows } = await pool.query(
        `UPDATE reviewers SET ${sets.join(', ')}, updated_at = now()
          WHERE id = $${vals.length} RETURNING *`, vals);
      res.json({ reviewer: publicReviewer(rows[0]) });
    } catch (err) { next(err); }
  });

  router.delete('/reviewers/:id', async (req, res, next) => {
    if (!can.scientific(req.user.role)) return denied(res);
    try {
      const rv = await ownReviewer(req.params.id, req.user.tenant_id);
      if (!rv) return res.status(404).json({ error: 'Reviewer not found' });
      // Removing someone who has already scored would delete their reviews with
      // them and silently move every aggregate they contributed to. Disable
      // instead — that stops them signing in and leaves the record standing.
      const { rows } = await pool.query(
        `SELECT COUNT(*)::int AS n FROM reviews r
           JOIN review_assignments ra ON ra.id = r.assignment_id
          WHERE ra.reviewer_id = $1 AND r.submitted_at IS NOT NULL`, [rv.id]);
      if (rows[0].n) {
        return res.status(409).json({
          error: `${rv.full_name || rv.email} has submitted ${rows[0].n} review${rows[0].n === 1 ? '' : 's'}. Set them to disabled instead of deleting them.`,
        });
      }
      await pool.query(`DELETE FROM reviewers WHERE id = $1`, [rv.id]);
      res.json({ ok: true });
    } catch (err) { next(err); }
  });

  // Issuing replaces the previous link, so this is also how a link sent to the
  // wrong address is revoked.
  router.post('/reviewers/:id/invite', async (req, res, next) => {
    if (!can.scientific(req.user.role)) return denied(res);
    try {
      const rv = await ownReviewer(req.params.id, req.user.tenant_id);
      if (!rv) return res.status(404).json({ error: 'Reviewer not found' });
      if (!rv.email) return res.status(400).json({ error: 'This reviewer has no email address' });
      const ev = await eventFor(rv.event_id);
      const link = await issueLink(pool, 'reviewer', rv.id);
      const { rows } = await pool.query(
        `SELECT COUNT(*)::int AS n, MIN(due_at) AS due
           FROM review_assignments WHERE reviewer_id = $1 AND status <> 'declined'`, [rv.id]);
      const out = await sendReviewerInvite({
        pool, event: ev, to: { email: rv.email, name: rv.full_name }, lang: rv.preferred_language,
        token: link.token, expiresAt: link.expires_at,
        assignedCount: rows[0].n, dueAt: rows[0].due,
      });
      if (!out?.ok) return res.status(502).json({ error: 'The invitation email could not be sent. Try again.' });
      await pool.query(`UPDATE reviewers SET invited_at = now() WHERE id = $1`, [rv.id]);
      res.json({ ok: true, expires_at: link.expires_at });
    } catch (err) { next(err); }
  });

  // ---- assignment -----------------------------------------------------------

  // Everything the allocator needs, in two queries rather than one join that
  // multiplies submissions by authors by assignments.
  //
  // Round 2+ is a re-review: only submissions the committee sent back for
  // revision and the author resubmitted, and a reviewer counts as "already
  // assigned" only within this round, so the original reviewers can take it again.
  async function allocationState(call, submissionIds, round = 1) {
    const args = [call.id, round];
    let filter = '';
    if (submissionIds?.length) { args.push(submissionIds); filter += ` AND s.id = ANY($3::uuid[])`; }
    if (round > 1) {
      filter += ` AND EXISTS (SELECT 1 FROM decisions d WHERE d.submission_id = s.id
                    AND d.outcome = 'revise' AND d.round = $2 - 1 AND d.author_response = 'accepted')`;
    }
    const submissions = (await pool.query(
      `SELECT s.id, s.reference_code, s.track_id, t.name AS track_name,
              COALESCE(array_agg(DISTINCT lower(a.email)) FILTER (WHERE a.email IS NOT NULL), '{}') AS author_emails,
              COALESCE(array_agg(DISTINCT ra.reviewer_id::text) FILTER (WHERE ra.reviewer_id IS NOT NULL
                       AND ra.status <> 'declined'), '{}') AS existing_reviewer_ids
         FROM submissions s
         LEFT JOIN submission_tracks t ON t.id = s.track_id
         LEFT JOIN submission_authors a ON a.submission_id = s.id
         LEFT JOIN review_assignments ra ON ra.submission_id = s.id AND ra.round = $2
        WHERE s.call_id = $1 AND s.status IN ('submitted','under_review') ${filter}
        GROUP BY s.id, t.name`, args)).rows;

    const reviewers = (await pool.query(
      `SELECT r.id, r.email, r.full_name, r.status, r.expertise_tags, r.track_ids, r.max_load,
              COUNT(ra.id) FILTER (WHERE ra.status <> 'declined')::int AS current_load
         FROM reviewers r
         LEFT JOIN review_assignments ra ON ra.reviewer_id = r.id
        WHERE r.event_id = $1 AND r.status IN ('invited','active')
        GROUP BY r.id`, [call.event_id])).rows;

    const conflicts = (await pool.query(
      `SELECT c.submission_id, c.reviewer_id FROM conflicts c
         JOIN submissions s ON s.id = c.submission_id
        WHERE s.call_id = $1 AND c.status <> 'cleared'`, [call.id])).rows;

    return { submissions, reviewers, conflicts };
  }

  // Dry run by default. A chair looks at the proposal, the shortfalls and the
  // resulting load before anything is written — an allocation committed blind
  // is one that gets undone by hand.
  router.post('/submission-calls/:id/assign/auto', async (req, res, next) => {
    if (!can.scientific(req.user.role)) return denied(res);
    const client = await pool.connect();
    try {
      const call = await ownCall(req.params.id, req.user.tenant_id);
      if (!call) return res.status(404).json({ error: 'Call not found' });
      const state = await allocationState(call, req.body.submission_ids, Number(req.body.round) || 1);
      const plan = allocate(state.submissions, state.reviewers, state.conflicts, {
        reviewers_per_submission: req.body.reviewers_per_submission || 3,
      });
      if (!req.body.commit) return res.json({ ...plan, dry_run: true });

      const lt = await applyLocalFields(pool, call.event_timezone, req.body, ['due_at']);
      if (!lt.ok) return res.status(400).json({ error: lt.error });

      await client.query('BEGIN');
      for (const a of plan.assignments) {
        await client.query(
          `INSERT INTO review_assignments (submission_id, reviewer_id, round, due_at)
           VALUES ($1,$2,$3,$4)
           ON CONFLICT (submission_id, reviewer_id, round) DO NOTHING`,
          [a.submission_id, a.reviewer_id, req.body.round || 1, req.body.due_at || null]);
      }
      // A submission that has reviewers is under review, and the author's own
      // page says so — that is the whole status change.
      await client.query(
        `UPDATE submissions SET status = 'under_review', updated_at = now()
          WHERE id = ANY($1::uuid[]) AND status = 'submitted'`,
        [[...new Set(plan.assignments.map(a => a.submission_id))]]);
      await client.query('COMMIT');
      res.json({ ...plan, dry_run: false, committed: plan.assignments.length });
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      next(err);
    } finally { client.release(); }
  });

  // The chair's own override, which always wins over the allocator.
  router.post('/review-assignments', async (req, res, next) => {
    if (!can.scientific(req.user.role)) return denied(res);
    try {
      const { rows: own } = await pool.query(
        `SELECT s.id FROM submissions s JOIN events e ON e.id = s.event_id
           JOIN reviewers r ON r.id = $3 AND r.event_id = s.event_id
          WHERE s.id = $1 AND e.tenant_id = $2`,
        [req.body.submission_id, req.user.tenant_id, req.body.reviewer_id]);
      if (!own.length) return res.status(404).json({ error: 'Submission or reviewer not found' });
      const { rows } = await pool.query(
        `INSERT INTO review_assignments (submission_id, reviewer_id, round, due_at)
         VALUES ($1,$2,$3,$4)
         ON CONFLICT (submission_id, reviewer_id, round) DO UPDATE SET due_at = EXCLUDED.due_at
         RETURNING *`,
        [req.body.submission_id, req.body.reviewer_id, req.body.round || 1, req.body.due_at || null]);
      await pool.query(
        `UPDATE submissions SET status = 'under_review' WHERE id = $1 AND status = 'submitted'`,
        [req.body.submission_id]);
      res.status(201).json({ assignment: rows[0] });
    } catch (err) { next(err); }
  });

  router.delete('/review-assignments/:id', async (req, res, next) => {
    if (!can.scientific(req.user.role)) return denied(res);
    try {
      const { rowCount } = await pool.query(
        `DELETE FROM review_assignments ra USING submissions s, events e
          WHERE ra.id = $1 AND s.id = ra.submission_id AND e.id = s.event_id AND e.tenant_id = $2`,
        [req.params.id, req.user.tenant_id]);
      if (!rowCount) return res.status(404).json({ error: 'Assignment not found' });
      res.json({ ok: true });
    } catch (err) { next(err); }
  });

  // Conflicts detected from the data. Run before assignment; the rows it writes
  // are what the allocator subtracts.
  router.post('/submission-calls/:id/conflicts/detect', async (req, res, next) => {
    if (!can.scientific(req.user.role)) return denied(res);
    try {
      const call = await ownCall(req.params.id, req.user.tenant_id);
      if (!call) return res.status(404).json({ error: 'Call not found' });
      const reviewers = (await pool.query(
        `SELECT id, email, affiliation FROM reviewers WHERE event_id = $1`, [call.event_id])).rows;
      const submissions = (await pool.query(
        `SELECT s.id, COALESCE(json_agg(json_build_object('email', a.email, 'affiliation', a.affiliation))
                 FILTER (WHERE a.id IS NOT NULL), '[]') AS authors
           FROM submissions s LEFT JOIN submission_authors a ON a.submission_id = s.id
          WHERE s.call_id = $1 AND s.status <> 'draft' GROUP BY s.id`, [call.id])).rows;

      let found = 0;
      for (const s of submissions) {
        for (const c of detectConflicts(s, reviewers)) {
          const { rowCount } = await pool.query(
            `INSERT INTO conflicts (submission_id, reviewer_id, source, detail, status)
             VALUES ($1,$2,$3,$4,'enforced')
             ON CONFLICT (submission_id, reviewer_id, source) DO NOTHING`,
            [s.id, c.reviewer_id, c.source, c.detail]);
          found += rowCount;
        }
      }
      res.json({ ok: true, created: found });
    } catch (err) { next(err); }
  });

  router.get('/submission-calls/:id/conflicts', async (req, res, next) => {
    try {
      const call = await ownCall(req.params.id, req.user.tenant_id);
      if (!call) return res.status(404).json({ error: 'Call not found' });
      const { rows } = await pool.query(
        `SELECT c.id, c.source, c.detail, c.status, c.submission_id, c.reviewer_id,
                s.reference_code, s.title, r.full_name AS reviewer_name, r.email AS reviewer_email
           FROM conflicts c
           JOIN submissions s ON s.id = c.submission_id
           JOIN reviewers r ON r.id = c.reviewer_id
          WHERE s.call_id = $1
          ORDER BY c.status, s.reference_code NULLS LAST, r.full_name`, [call.id]);
      res.json({ conflicts: rows });
    } catch (err) { next(err); }
  });

  router.patch('/conflicts/:id', async (req, res, next) => {
    if (!can.scientific(req.user.role)) return denied(res);
    try {
      const status = ['open', 'cleared', 'enforced'].includes(req.body.status) ? req.body.status : null;
      if (!status) return res.status(400).json({ error: 'Unknown status' });
      const { rows } = await pool.query(
        `UPDATE conflicts c SET status = $3, resolved_by = $4, resolved_at = now()
           FROM submissions s, events e
          WHERE c.id = $1 AND s.id = c.submission_id AND e.id = s.event_id AND e.tenant_id = $2
          RETURNING c.*`,
        [req.params.id, req.user.tenant_id, status, req.user.id]);
      if (!rows.length) return res.status(404).json({ error: 'Conflict not found' });
      res.json({ conflict: rows[0] });
    } catch (err) { next(err); }
  });

  // ---- progress and reminders ----------------------------------------------

  // The screen a chair lives on for three weeks. Per reviewer, because the
  // question is never "how many reviews are missing", it is "who is holding
  // them up".
  router.get('/submission-calls/:id/review-progress', async (req, res, next) => {
    try {
      const call = await ownCall(req.params.id, req.user.tenant_id);
      if (!call) return res.status(404).json({ error: 'Call not found' });
      // Per round. A chair chasing round 2 does not want round 1's completed
      // reviews counted as done work on the screen they are acting from.
      const round = Number(req.query.round) || 1;
      const [byReviewer, totals] = await Promise.all([
        pool.query(
          `SELECT r.id, r.full_name, r.email, r.status, r.last_seen_at, r.invited_at,
                  COUNT(ra.id)::int AS assigned,
                  COUNT(ra.id) FILTER (WHERE ra.status = 'declined')::int AS declined,
                  COUNT(rv.submitted_at)::int AS completed,
                  MIN(ra.due_at) AS due_at,
                  MAX(ra.reminded_at) AS reminded_at
             FROM reviewers r
             JOIN review_assignments ra ON ra.reviewer_id = r.id
             JOIN submissions s ON s.id = ra.submission_id AND s.call_id = $1
             LEFT JOIN reviews rv ON rv.assignment_id = ra.id AND rv.submitted_at IS NOT NULL
            WHERE r.event_id = $2 AND ra.round = $3
            GROUP BY r.id ORDER BY (COUNT(ra.id) - COUNT(rv.submitted_at)) DESC`,
          [call.id, call.event_id, round]),
        pool.query(
          `SELECT COUNT(DISTINCT s.id)::int AS submissions,
                  COUNT(DISTINCT s.id) FILTER (WHERE ra.id IS NULL)::int AS unassigned,
                  COUNT(ra.id)::int AS assignments,
                  COUNT(rv.submitted_at)::int AS completed
             FROM submissions s
             LEFT JOIN review_assignments ra ON ra.submission_id = s.id AND ra.round = $2
             LEFT JOIN reviews rv ON rv.assignment_id = ra.id AND rv.submitted_at IS NOT NULL
            WHERE s.call_id = $1 AND s.status IN ('submitted','under_review','decided')`, [call.id, round]),
      ]);
      res.json({ reviewers: byReviewer.rows, totals: totals.rows[0], round });
    } catch (err) { next(err); }
  });

  // The nag. One press, everyone outstanding — chasing twelve professors by
  // hand is the job this replaces.
  router.post('/submission-calls/:id/remind', async (req, res, next) => {
    if (!can.scientific(req.user.role)) return denied(res);
    try {
      const call = await ownCall(req.params.id, req.user.tenant_id);
      if (!call) return res.status(404).json({ error: 'Call not found' });
      const ev = await eventFor(call.event_id);
      const only = Array.isArray(req.body.reviewer_ids) && req.body.reviewer_ids.length
        ? req.body.reviewer_ids : null;

      const { rows } = await pool.query(
        `SELECT r.id, r.email, r.full_name, r.portal_token_hash, r.preferred_language,
                COUNT(ra.id)::int AS pending, MIN(ra.due_at) AS due_at
           FROM reviewers r
           JOIN review_assignments ra ON ra.reviewer_id = r.id AND ra.status IN ('assigned','accepted')
           JOIN submissions s ON s.id = ra.submission_id AND s.call_id = $1
           LEFT JOIN reviews rv ON rv.assignment_id = ra.id AND rv.submitted_at IS NOT NULL
          WHERE r.status <> 'disabled' AND rv.id IS NULL AND ra.round = $3
            AND ($2::uuid[] IS NULL OR r.id = ANY($2::uuid[]))
          GROUP BY r.id HAVING COUNT(ra.id) > 0`, [call.id, only, Number(req.body.round) || 1]);

      const round = Number(req.body.round) || 1;
      let sent = 0;
      const sentIds = [];
      for (const r of rows) {
        if (!r.email) continue;
        // Every reminder carries a working link. A nag that lands on a sign-in
        // wall is a nag that produces an email back asking for the link.
        const link = await issueLink(pool, 'reviewer', r.id);
        try {
          const out = await sendReviewerReminder({
            pool, event: ev, to: { email: r.email, name: r.full_name }, lang: r.preferred_language,
            token: link.token, pending: r.pending, dueAt: r.due_at,
          });
          if (!out?.ok) throw new Error(out?.error || 'not sent');
          sent++;
          sentIds.push(r.id);
        } catch (err) { console.error('reviewer reminder failed:', r.email, err.message); }
      }
      await pool.query(
        `UPDATE review_assignments ra SET reminded_at = now(), reminder_count = reminder_count + 1
           FROM submissions s
          WHERE s.id = ra.submission_id AND s.call_id = $2 AND ra.round = $3
            AND ra.reviewer_id = ANY($1::uuid[]) AND ra.status IN ('assigned','accepted')`,
        [sentIds, call.id, round]);
      res.json({ ok: true, reminded: sent, considered: rows.length });
    } catch (err) { next(err); }
  });

  // ---- decisions ------------------------------------------------------------

  // What the committee concluded. Writes nothing to the author.
  //
  // apply_thresholds fills in every submission the committee did not name, from
  // the rubric's own cut points -- a suggestion the chair has already seen on
  // the table, applied in bulk. Explicit decisions in the body always win.
  router.post('/submission-calls/:id/decide', async (req, res, next) => {
    if (!can.scientific(req.user.role)) return denied(res);
    const client = await pool.connect();
    try {
      const call = await ownCall(req.params.id, req.user.tenant_id);
      if (!call) return res.status(404).json({ error: 'Call not found' });
      const round = req.body.round || 1;

      const scored = await scoredSubmissions(call, round);
      const explicit = new Map((req.body.decisions || []).map(d => [String(d.submission_id), d]));

      for (const d of (req.body.decisions || [])) {
        if (!OUTCOMES.includes(d.outcome)) {
          return res.status(400).json({ error: `Unknown outcome "${d.outcome}". Use accept, revise or reject.` });
        }
        if (d.presentation_format && !FORMATS.includes(d.presentation_format)) {
          return res.status(400).json({ error: `Unknown format "${d.presentation_format}".` });
        }
      }

      const plan = [];
      for (const s of scored) {
        const named = explicit.get(String(s.id));
        if (named) {
          plan.push({
            id: s.id, reference_code: s.reference_code, title: s.title, mean: s.mean,
            outcome: named.outcome,
            // A format only means something on an acceptance.
            presentation_format: named.outcome === 'accept' ? (named.presentation_format || null) : null,
          });
        } else if (req.body.apply_thresholds) {
          const suggestion = suggestDecision(call.decision_thresholds, s.mean);
          if (!suggestion) continue;   // unreviewed: never decided by machine
          plan.push({
            id: s.id, reference_code: s.reference_code, title: s.title, mean: s.mean,
            outcome: suggestion === 'reject' ? 'reject' : 'accept',
            presentation_format: suggestion === 'accept_oral' ? 'oral'
              : suggestion === 'accept_poster' ? 'poster'
              : suggestion === 'accept_pub' ? 'publication_only' : null,
          });
        }
      }
      if (!plan.length) return res.status(400).json({ error: 'Nothing to decide' });
      if (req.body.dry_run) return res.json({ plan, dry_run: true });

      await client.query('BEGIN');
      for (const p of plan) {
        await client.query(
          `INSERT INTO decisions (submission_id, round, outcome, presentation_format, decided_by)
           VALUES ($1,$2,$3,$4,$5)
           ON CONFLICT (submission_id, round) DO UPDATE
             SET outcome = EXCLUDED.outcome,
                 presentation_format = EXCLUDED.presentation_format,
                 decided_by = EXCLUDED.decided_by, decided_at = now()`,
          [p.id, round, p.outcome, p.presentation_format, req.user.id]);
        // 'revise' is NOT a terminal state, and marking it one is how an author
        // is told to make changes and then given nothing to change. It stays
        // under review, and routes/submit.js lets the author edit and resubmit
        // while it stands — deadline or no deadline, because the committee
        // asked for this after the deadline by definition.
        await client.query(
          `UPDATE submissions
              SET status = $5, decision = $2, presentation_format = $3,
                  final_score = $4, updated_at = now()
            WHERE id = $1`,
          [p.id, p.outcome, p.presentation_format, p.mean,
           p.outcome === 'revise' ? 'under_review' : 'decided']);
      }
      // Ranks are recorded once the round is decided, so an exported list and
      // the screen a chair read agree afterwards.
      const ranked = rankSubmissions(plan.map(p => ({ id: p.id, score: p.mean ?? -1, name: p.reference_code })));
      for (const r of ranked) {
        await client.query(`UPDATE submissions SET score_rank = $2 WHERE id = $1`, [r.id, r.place]);
      }
      await client.query('COMMIT');
      res.json({ decided: plan.length, plan });
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      next(err);
    } finally { client.release(); }
  });

  async function scoredSubmissions(call, round = 1) {
    const { rows } = await pool.query(
      `SELECT s.id, s.reference_code, s.title,
              json_agg(json_build_object('id', rv.id, 'reviewer_id', ra.reviewer_id,
                       'weighted_total', rv.weighted_total, 'recommendation', rv.recommendation))
                FILTER (WHERE rv.submitted_at IS NOT NULL) AS reviews
         FROM submissions s
         LEFT JOIN review_assignments ra ON ra.submission_id = s.id AND ra.round = $2
         LEFT JOIN reviews rv ON rv.assignment_id = ra.id
        WHERE s.call_id = $1 AND s.status IN ('submitted','under_review','decided')
        GROUP BY s.id`, [call.id, round]);
    return rows.map(r => {
      const reviews = r.reviews || [];
      const normalized = normalizeByReviewer(reviews);
      const agg = aggregateReviews(
        reviews.map(x => ({ ...x, normalized_total: normalized[x.id] })),
        { normalize: !!call.normalize_scores });
      return { ...r, mean: agg.mean, spread: agg.spread, review_count: agg.count };
    });
  }

  // Telling the authors. Separate from deciding on purpose: a congress decides
  // over an afternoon and sends on a chosen morning.
  router.post('/submission-calls/:id/notify', async (req, res, next) => {
    if (!can.scientific(req.user.role)) return denied(res);
    try {
      const call = await ownCall(req.params.id, req.user.tenant_id);
      if (!call) return res.status(404).json({ error: 'Call not found' });
      const ev = await eventFor(call.event_id);
      const round = req.body.round || 1;
      const templates = letterTemplates(call.config?.letters, req.body.letters);

      const { rows } = await pool.query(
        `SELECT d.*, s.reference_code, s.title, s.final_score,
                sub.id AS submitter_id, sub.email AS submitter_email, sub.full_name AS submitter_name,
                sub.preferred_language
           FROM decisions d
           JOIN submissions s ON s.id = d.submission_id
           JOIN submitters sub ON sub.id = s.submitting_author_id
          WHERE s.call_id = $1 AND d.round = $2 AND d.notified_at IS NULL`,
        [call.id, round]);
      if (req.body.dry_run) return res.json({ would_notify: rows.length, dry_run: true });

      let sent = 0;
      for (const d of rows) {
        const t = templates[d.outcome] || DEFAULT_LETTERS.reject;
        const vars = {
          reference_code: d.reference_code, title: d.title,
          format: FORMAT_WORDS[d.presentation_format] || 'presentation',
          event: ev.title,
        };
        const subject = fillTemplate(t.subject, vars, false);
        const bodyHtml = fillTemplate(t.body, vars, true);
        // Each author gets their own working link with the letter, so "accept
        // the format" is one tap from the email that offered it.
        const link = await issueLink(pool, 'submitter', d.submitter_id);
        try {
          // sendRawEmail answers { ok:false } rather than throwing.
          const out = await sendDecisionLetter({
            event: ev, to: { email: d.submitter_email, name: d.submitter_name }, lang: d.preferred_language,
            submission: d, subject, bodyHtml, token: link.token,
          });
          if (!out?.ok) throw new Error(out?.error || 'not sent');
        } catch (err) {
          console.error('decision letter failed:', d.submitter_email, err.message);
          continue;   // leave notified_at NULL so a retry picks it up
        }
        await pool.query(
          `UPDATE decisions SET notified_at = now(), letter_subject = $2, letter_body = $3 WHERE id = $1`,
          [d.id, subject, bodyHtml]);
        sent++;
        fireWebhooks(pool, call.event_id, 'submission.decided', {
          id: d.submission_id, reference_code: d.reference_code, title: d.title,
          outcome: d.outcome, presentation_format: d.presentation_format,
          round: d.round, mean_score: d.final_score, decided_at: d.decided_at,
        });
      }
      res.json({ ok: true, notified: sent, pending: rows.length - sent });
    } catch (err) { next(err); }
  });

  return router;
}
