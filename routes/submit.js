// routes/submit.js
// The author's portal API. Mounted at /api, AFTER resolveEvent, because an
// author arrives at their congress's own address and everything here is scoped
// to req.event / req.tenant.
//
// The submit path is the one transaction in this module that has to be right:
// it validates against the call's own schema, claims a reference code, writes
// an immutable version and runs the de-identification scan, and either all of
// that happens or none of it does. An author who sees "submitted" and a
// committee that never receives it is the failure this module cannot have.
//
// Drafts are private. Nothing here exposes another author's work, and the
// organiser's own list excludes drafts too — an unfinished abstract is not the
// committee's business until its author says so.

import express from 'express';
import multer from 'multer';
import {
  requireSubmitter, issueLink, redeemLink, issueLoginCode, verifyLoginCode,
  issueSubmissionSession, clearSubmissionSession, findByEmail, LOGIN_CODE_MINUTES,
} from '../submission-auth.js';
import { sendAuthorLink, sendLoginCode, sendSubmissionReceipt } from '../submission-emails.js';
import {
  validateSubmission, evaluateEligibility, callWindowState, referenceCode, normalizeTitle,
  accessBlock,
} from '../submission-model.js';
import { scanSubmission } from '../submission-deident.js';
import {
  validatePrivateFile, uploadPrivateFile, streamPrivateFile, PRIVATE_MAX_BYTES,
} from '../private-upload.js';
import { fireWebhooks } from '../webhooks.js';
import { rateLimitMiddleware, looksAutomated } from '../bot-protection.js';
import { getAdapter, isValidProvider } from '../payments/index.js';
import { decryptJson } from '../crypto-util.js';

// Public columns of a call. `config` and the schema are needed by the author
// page; nothing else on the row is.
const CALL_PUBLIC = `id, slug, name, description, i18n, type_key, opens_at, closes_at,
  late_closes_at, blind_mode, requires_fee, fee_amount, fee_currency,
  form_schema, eligibility_schema, config, status, max_per_submitting_author,
  access_mode, deident_mode`;

// One link request per address per window. In memory, which is the right size
// for this: the cost of a restart is that someone can ask twice, and the thing
// being prevented is a mailbox flood, not a security boundary.
// ponytail: per-instance, not shared — move to a table if Cloud Run scales past
// a couple of instances and the flood actually gets through.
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

export default function submitRoutes(pool) {
  const router = express.Router();
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: PRIVATE_MAX_BYTES } });
  const gate = requireSubmitter(pool);

  const eventGuard = (req, res, next) => {
    if (!req.event) return res.status(404).json({ error: 'No event in scope' });
    next();
  };

  // ---- sign-in --------------------------------------------------------------

  // Always 200, whether or not the address is known. Anything else makes this a
  // probe for who is submitting to a congress, and at a double-blind call that
  // is precisely the list that must not leak. An unknown address gets an
  // account — an author's first visit and their fifth are the same request.
  router.post('/submit/auth/request-link', eventGuard, async (req, res, next) => {
    try {
      const email = String(req.body.email || '').trim().toLowerCase();
      const ok = { ok: true, message: 'If that address can submit to this event, a link is on its way.' };
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return res.json(ok);
      if (tooSoon(`link:${email}`)) return res.json(ok);

      let submitter = await findByEmail(pool, 'submitter', email, req.tenant.id);
      if (!submitter) {
        const { rows } = await pool.query(
          `INSERT INTO submitters (tenant_id, email, full_name, preferred_language)
           VALUES ($1,$2,$3,$4)
           ON CONFLICT (tenant_id, lower(email)) DO UPDATE SET updated_at = now()
           RETURNING *`,
          [req.tenant.id, email, req.body.full_name || null,
           req.body.preferred_language === 'ar' ? 'ar' : 'en']);
        submitter = rows[0];
      }
      if (submitter.status === 'disabled') return res.json(ok);

      const link = await issueLink(pool, 'submitter', submitter.id);
      // Never awaited past the response: a mail outage must not make the box
      // look broken to someone who will just press it again.
      sendAuthorLink({
        pool, event: req.event, to: { email, name: submitter.full_name }, lang: submitter.preferred_language,
        token: link.token, expiresAt: link.expires_at,
      }).catch(err => console.error('author link email failed:', err.message));
      res.json(ok);
    } catch (err) { next(err); }
  });

  // The app's door: a 6-digit code instead of a link out to a mail client.
  router.post('/submit/auth/request-code', eventGuard, async (req, res, next) => {
    try {
      const email = String(req.body.email || '').trim().toLowerCase();
      const ok = { ok: true, message: 'If that address can submit to this event, a code is on its way.' };
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return res.json(ok);
      if (tooSoon(`code:${email}`)) return res.json(ok);
      const submitter = await findByEmail(pool, 'submitter', email, req.tenant.id);
      if (!submitter || submitter.status === 'disabled') return res.json(ok);
      const { code, ttl_minutes } = await issueLoginCode(pool, 'submitter', submitter.id);
      sendLoginCode({
        pool, event: req.event, to: { email, name: submitter.full_name }, lang: submitter.preferred_language,
        code, minutes: ttl_minutes, audience: 'submitter',
      }).catch(err => console.error('author code email failed:', err.message));
      res.json(ok);
    } catch (err) { next(err); }
  });

  router.post('/submit/auth/verify', eventGuard, async (req, res, next) => {
    try {
      const email = String(req.body.email || '').trim().toLowerCase();
      const submitter = await findByEmail(pool, 'submitter', email, req.tenant.id);
      // One message for a wrong address and a wrong code: the pair is the
      // credential, and telling a caller which half was right is half a
      // credential.
      const bad = () => res.status(401).json({ error: 'That code is not valid. Ask for a new one.' });
      if (!submitter || submitter.status === 'disabled') return bad();
      const row = await verifyLoginCode(pool, 'submitter', submitter.id, req.body.code);
      if (!row) return bad();
      await pool.query(
        `UPDATE submitters SET email_verified_at = COALESCE(email_verified_at, now()) WHERE id = $1`,
        [row.id]);
      const token = issueSubmissionSession(res, 'submitter', { id: row.id, tenantId: row.tenant_id });
      res.json({ ok: true, token, submitter: publicSubmitter(row) });
    } catch (err) { next(err); }
  });

  // Redeeming the emailed link. Also reachable from the page route in
  // server.js, which sets the cookie and redirects; this is the app's path.
  router.post('/submit/auth/redeem', eventGuard, async (req, res, next) => {
    try {
      const out = await redeemLink(pool, 'submitter', req.body.token);
      if (!out.ok) return res.status(401).json({ error: out.error });
      const token = issueSubmissionSession(res, 'submitter', { id: out.row.id, tenantId: out.row.tenant_id });
      res.json({ ok: true, token, submitter: publicSubmitter(out.row) });
    } catch (err) { next(err); }
  });

  router.post('/submit/auth/logout', (req, res) => {
    clearSubmissionSession(res, 'submitter');
    res.json({ ok: true });
  });

  function publicSubmitter(row) {
    const { portal_token_hash, login_code_hash, login_code_expires_at, ...rest } = row;
    return rest;
  }

  router.get('/submit/me', gate, async (req, res) => {
    res.json({ submitter: publicSubmitter(req.submitter) });
  });

  router.patch('/submit/me', gate, async (req, res, next) => {
    try {
      const sets = [], vals = [];
      for (const f of ['full_name', 'phone', 'affiliation', 'department', 'country', 'orcid', 'preferred_language']) {
        if (req.body[f] === undefined) continue;
        vals.push(req.body[f]);
        sets.push(`${f} = $${vals.length}`);
      }
      if (!sets.length) return res.json({ submitter: publicSubmitter(req.submitter) });
      vals.push(req.submitter.id);
      const { rows } = await pool.query(
        `UPDATE submitters SET ${sets.join(', ')}, updated_at = now()
          WHERE id = $${vals.length} RETURNING *`, vals);
      res.json({ submitter: publicSubmitter(rows[0]) });
    } catch (err) { next(err); }
  });

  // ---- the calls ------------------------------------------------------------

  // Public — this is the "call for abstracts" page's own data. Draft calls are
  // never listed: a committee builds the form in the open and an author must
  // not find it before it opens.
  router.get('/submit/calls', eventGuard, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT ${CALL_PUBLIC} FROM submission_calls
          WHERE event_id = $1 AND status IN ('open', 'closed', 'in_review', 'decided', 'published')
          ORDER BY created_at`, [req.event.id]);
      res.json({ calls: rows.map(c => ({ ...c, window: callWindowState(c) })) });
    } catch (err) { next(err); }
  });

  router.get('/submit/calls/:slug', eventGuard, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT ${CALL_PUBLIC} FROM submission_calls
          WHERE event_id = $1 AND lower(slug) = lower($2) AND status <> 'draft'`,
        [req.event.id, req.params.slug]);
      if (!rows.length) return res.status(404).json({ error: 'No such call' });
      const call = rows[0];
      const tracks = await pool.query(
        `SELECT id, name, code, i18n FROM submission_tracks WHERE call_id = $1 ORDER BY sort_order, name`,
        [call.id]);
      res.json({ call: { ...call, window: callWindowState(call) }, tracks: tracks.rows });
    } catch (err) { next(err); }
  });

  // ---- my submissions -------------------------------------------------------

  async function mine(id, submitterId) {
    const { rows } = await pool.query(
      `SELECT s.*, c.name AS call_name, c.slug AS call_slug, c.form_schema, c.eligibility_schema,
              c.config, c.status AS call_status, c.opens_at, c.closes_at, c.late_closes_at,
              c.deident_mode, c.max_per_submitting_author, c.reference_prefix,
              c.requires_fee, c.fee_amount, c.fee_currency, c.access_mode,
              -- An outstanding request for revisions. It is the one thing that
              -- reopens a closed call for one author: the committee asked for
              -- the change after the deadline by definition, so refusing the
              -- edit would be refusing the thing they asked for.
              d.round AS revision_round, d.letter_body AS revision_note
         FROM submissions s
         JOIN submission_calls c ON c.id = s.call_id
         LEFT JOIN decisions d ON d.submission_id = s.id AND d.outcome = 'revise'
              AND d.notified_at IS NOT NULL AND d.author_response = 'pending'
        WHERE s.id = $1 AND s.submitting_author_id = $2`, [id, submitterId]);
    const row = rows[0];
    if (row) row.revision_requested = !!row.revision_round;
    return row || null;
  }

  // A mine() row carries the SUBMISSION's status in `status`; the call's is
  // `call_status`, and that is the one the window is about.
  const windowOf = (sub) => callWindowState({ ...sub, status: sub.call_status });

  // A track id from the request, or null — only ever a track of THIS call. The
  // foreign key alone would accept another call's track, even another tenant's.
  async function trackFor(callId, trackId) {
    if (!trackId) return null;
    const { rows } = await pool.query(
      `SELECT id FROM submission_tracks WHERE id = $1 AND call_id = $2`, [trackId, callId]);
    return rows[0] ? rows[0].id : undefined;
  }

  // The call's window, unless this author has been asked for changes.
  function editBlock(sub) {
    if (sub.revision_requested) return null;
    const win = windowOf(sub);
    return win.reason ? windowMessage(win.reason) : null;
  }

  router.get('/submit/submissions', gate, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT s.id, s.reference_code, s.title, s.status, s.is_late, s.submitted_at,
                s.decision, s.presentation_format, s.deident_status, s.eligibility_passed,
                s.updated_at, c.name AS call_name, c.slug AS call_slug, c.closes_at, c.late_closes_at,
                d.author_response, d.letter_subject, d.notified_at
           FROM submissions s
           JOIN submission_calls c ON c.id = s.call_id
           LEFT JOIN decisions d ON d.submission_id = s.id AND d.notified_at IS NOT NULL
          WHERE s.submitting_author_id = $1 AND s.event_id = $2
          ORDER BY s.updated_at DESC`, [req.submitter.id, req.event.id]);
      res.json({ submissions: rows });
    } catch (err) { next(err); }
  });

  router.post('/submit/submissions', gate, eventGuard, async (req, res, next) => {
    try {
      const { rows: calls } = await pool.query(
        `SELECT * FROM submission_calls WHERE id = $1 AND event_id = $2`,
        [req.body.call_id, req.event.id]);
      const call = calls[0];
      if (!call) return res.status(404).json({ error: 'No such call' });
      const win = callWindowState(call);
      if (win.reason) return res.status(409).json({ error: windowMessage(win.reason) });
      const trackId = await trackFor(call.id, req.body.track_id);
      if (trackId === undefined) return res.status(400).json({ error: 'That track is not in this call' });

      const { rows } = await pool.query(
        `INSERT INTO submissions (call_id, track_id, event_id, tenant_id, submitting_author_id, title, form_data)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
        [call.id, trackId, req.event.id, req.tenant.id, req.submitter.id,
         req.body.title || null, JSON.stringify(req.body.form_data || {})]);

      // The submitting author is on the by-line by default. They can reorder or
      // remove themselves afterwards — a fellow submitting for a consultant is
      // routine — but an empty by-line is never the starting state.
      await pool.query(
        `INSERT INTO submission_authors
           (submission_id, order_index, full_name, email, affiliation, department, country, orcid,
            is_presenting, is_corresponding, is_submitter)
         VALUES ($1,0,$2,$3,$4,$5,$6,$7,true,true,true)`,
        [rows[0].id, req.submitter.full_name || req.submitter.email, req.submitter.email,
         req.submitter.affiliation || null, req.submitter.department || null,
         req.submitter.country || null, req.submitter.orcid || null]);

      res.status(201).json({ submission: rows[0] });
    } catch (err) { next(err); }
  });

  router.get('/submit/submissions/:id', gate, async (req, res, next) => {
    try {
      const sub = await mine(req.params.id, req.submitter.id);
      if (!sub) return res.status(404).json({ error: 'Submission not found' });
      const [authors, files, decision, tracks] = await Promise.all([
        pool.query(`SELECT * FROM submission_authors WHERE submission_id = $1 ORDER BY order_index`, [sub.id]),
        pool.query(`SELECT id, kind, display_filename, original_filename, mime, bytes, caption,
                           sort_order, deident_status, deident_report, created_at
                      FROM submission_files WHERE submission_id = $1 ORDER BY kind, sort_order`, [sub.id]),
        // Only a NOTIFIED decision. A committee mid-deliberation has not told
        // the author anything, and the portal must not be the leak.
        pool.query(`SELECT outcome, presentation_format, letter_subject, letter_body, notified_at,
                           author_response, author_responded_at
                      FROM decisions WHERE submission_id = $1 AND notified_at IS NOT NULL
                      ORDER BY round DESC LIMIT 1`, [sub.id]),
        pool.query(`SELECT id, name FROM submission_tracks WHERE call_id = $1 ORDER BY sort_order, name`, [sub.call_id]),
      ]);
      const check = validateSubmission(sub.form_schema, sub.form_data, { draft: true });
      res.json({
        submission: sub, authors: authors.rows, files: files.rows, tracks: tracks.rows,
        decision: decision.rows[0] || null,
        window: windowOf(sub),
        counts: check.counts, errors: check.errors,
      });
    } catch (err) { next(err); }
  });

  // Autosave. Never validates requiredness — an author typing at 1am on
  // deadline night must not be argued with about a section they have not
  // reached — but caps ARE enforced, because a counter that lets you past the
  // limit and a submit that refuses is the product lying twice.
  router.patch('/submit/submissions/:id', gate, async (req, res, next) => {
    try {
      const sub = await mine(req.params.id, req.submitter.id);
      if (!sub) return res.status(404).json({ error: 'Submission not found' });
      if (sub.status === 'withdrawn') return res.status(409).json({ error: 'This submission has been withdrawn' });
      // Editing after the deadline is refused even for a draft: the draft is
      // the thing that would be submitted, and letting it change after close is
      // a back door into a closed call. The one exception is an outstanding
      // request for revisions — editBlock() knows about it.
      const blocked = editBlock(sub);
      if (blocked) return res.status(409).json({ error: blocked });

      const nextData = req.body.form_data !== undefined ? req.body.form_data : sub.form_data;
      const check = validateSubmission(sub.form_schema, nextData, { draft: true });
      if (!check.ok) {
        return res.status(400).json({ error: 'Some answers are over the limit', field_errors: check.errors, counts: check.counts });
      }
      const title = req.body.title !== undefined ? req.body.title : sub.title;
      let trackId = sub.track_id;
      if (req.body.track_id !== undefined) {
        trackId = await trackFor(sub.call_id, req.body.track_id);
        if (trackId === undefined) return res.status(400).json({ error: 'That track is not in this call' });
      }
      const { rows } = await pool.query(
        `UPDATE submissions
            SET form_data = $2, title = $3, title_normalized = $4,
                track_id = $5,
                eligibility_data = COALESCE($6, eligibility_data),
                updated_at = now()
          WHERE id = $1 RETURNING *`,
        [sub.id, JSON.stringify(nextData), title, title ? normalizeTitle(title) : null,
         trackId,
         req.body.eligibility_data ? JSON.stringify(req.body.eligibility_data) : null]);
      res.json({ submission: rows[0], counts: check.counts });
    } catch (err) { next(err); }
  });

  // The by-line, replaced wholesale. Simpler than per-author CRUD and it is how
  // the editor works anyway — an author drags the list into order and saves.
  router.put('/submit/submissions/:id/authors', gate, async (req, res, next) => {
    const client = await pool.connect();
    try {
      const sub = await mine(req.params.id, req.submitter.id);
      if (!sub) return res.status(404).json({ error: 'Submission not found' });
      const list = Array.isArray(req.body.authors) ? req.body.authors : [];
      if (!list.length) return res.status(400).json({ error: 'A submission needs at least one author' });
      if (!list.some(a => a.is_presenting)) {
        // Not a nicety: the program bridge builds a speaker and a registration
        // invite from the presenting author, and a by-line without one is an
        // acceptance nobody can be held to.
        return res.status(400).json({ error: 'Mark which author will present' });
      }
      await client.query('BEGIN');
      await client.query(`DELETE FROM submission_authors WHERE submission_id = $1`, [sub.id]);
      for (let i = 0; i < list.length; i++) {
        const a = list[i];
        await client.query(
          `INSERT INTO submission_authors
             (submission_id, order_index, full_name, email, affiliation, department, city, country,
              orcid, is_presenting, is_corresponding, is_submitter)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
          [sub.id, i, String(a.full_name || '').trim(), a.email || null, a.affiliation || null,
           a.department || null, a.city || null, a.country || null, a.orcid || null,
           !!a.is_presenting, !!a.is_corresponding,
           String(a.email || '').toLowerCase() === String(req.submitter.email).toLowerCase()]);
      }
      await client.query('COMMIT');
      const { rows } = await pool.query(
        `SELECT * FROM submission_authors WHERE submission_id = $1 ORDER BY order_index`, [sub.id]);
      res.json({ authors: rows });
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      next(err);
    } finally { client.release(); }
  });

  // ---- submit ---------------------------------------------------------------

  // Is this author allowed through this call's door? One round trip, and only
  // for a 'registered' call — a public call has nothing to look up.
  async function registrationFor(call, email) {
    // Only an explicitly public call skips the lookup — same way round as
    // accessBlock(), which decides what the answer means.
    if (call.access_mode === 'public') return null;
    const { rows } = await pool.query(
      `SELECT id, status FROM registrants
        WHERE event_id = $1 AND lower(email) = lower($2) AND status = 'confirmed' LIMIT 1`,
      [call.event_id, email]);
    return rows[0] || null;
  }

  // Everything that happens when an author presses Submit, in one place because
  // there are now two doors onto it — the portal and the public form — and this
  // is the transaction that must never be subtly different between them: the
  // reference code, the immutable version, the de-identification verdict, the
  // fee falling due and the receipt. A second copy is a congress that loses
  // abstracts filed through whichever copy was not fixed.
  //   → { status, body } — the caller only chooses how to send it.
  async function fileSubmission(client, { sub, submitter, event, acknowledged }) {
    if (sub.status === 'withdrawn') return { status: 409, body: { error: 'This submission has been withdrawn' } };

    const win = windowOf(sub);
    const blocked = editBlock(sub);
    if (blocked) return { status: 409, body: { error: blocked } };

    // The gate is asked HERE rather than at the page, so a gated call cannot be
    // filed by posting straight at the API.
    const shut = accessBlock(sub, await registrationFor(sub, submitter.email));
    if (shut) return { status: 403, body: { error: shut } };

    if (!String(sub.title || '').trim()) return { status: 400, body: { error: 'The submission needs a title' } };

    const check = validateSubmission(sub.form_schema, sub.form_data, { draft: false });
    if (!check.ok) {
      return { status: 400, body: { error: 'Some answers still need attention', field_errors: check.errors, counts: check.counts } };
    }

    const authors = (await pool.query(
      `SELECT * FROM submission_authors WHERE submission_id = $1 ORDER BY order_index`, [sub.id])).rows;
    if (!authors.some(a => a.is_presenting)) {
      return { status: 400, body: { error: 'Mark which author will present' } };
    }

    // The per-author cap, counted at submit rather than at draft creation:
    // drafts are free, filings are what the committee limits.
    if (sub.max_per_submitting_author) {
      const { rows } = await pool.query(
        `SELECT COUNT(*)::int AS n FROM submissions
          WHERE call_id = $1 AND submitting_author_id = $2 AND id <> $3
            AND status IN ('submitted','under_review','decided')`,
        [sub.call_id, submitter.id, sub.id]);
      if (rows[0].n >= sub.max_per_submitting_author) {
        return { status: 409, body: {
          error: `This call accepts ${sub.max_per_submitting_author} submission${sub.max_per_submitting_author === 1 ? '' : 's'} per author and you have already filed that many.`,
        } };
      }
    }

    const eligibility = sub.eligibility_schema
      ? evaluateEligibility(sub.eligibility_schema, sub.eligibility_data || {})
      : null;

    // Everything the scanner reads: the answers, the title and the by-line it
    // must not find inside them.
    const scan = await scanSubmission({
      schema: sub.form_schema, data: sub.form_data, title: sub.title,
      authors, config: sub.config,
    });
    const blocking = sub.deident_mode === 'blocking' && scan.findings.length > 0;
    if (blocking && !acknowledged) {
      return { status: 409, body: {
        error: 'This call requires submissions to be de-identified. Please review what we found.',
        deident: scan,
      } };
    }

    await client.query('BEGIN');
    {
      // The reference code is claimed under a row lock on the call, so two
      // authors pressing submit in the same second cannot take the same number.
      // A sequence would leak gaps on every rolled-back submit, and a committee
      // reads gaps as lost abstracts.
      let reference = sub.reference_code;
      if (!reference) {
        const { rows: lock } = await client.query(
          `UPDATE submission_calls SET next_reference_no = next_reference_no + 1
            WHERE id = $1 RETURNING next_reference_no - 1 AS seq, reference_prefix`, [sub.call_id]);
        reference = referenceCode(lock[0].reference_prefix || 'SUB', lock[0].seq);
      }

      const { rows } = await client.query(
        `UPDATE submissions
            SET status = 'submitted', submitted_at = now(), is_late = $2,
                reference_code = $3, eligibility_passed = $4,
                deident_status = $5,
                -- The fee falls due here, not before. Already-paid and waived
                -- survive a resubmission: an author who fixes a typo and files
                -- again does not pay twice.
                fee_status = CASE
                  WHEN submissions.fee_status IN ('paid', 'waived') THEN submissions.fee_status
                  WHEN $6 THEN 'due' ELSE 'not_required' END,
                updated_at = now()
          WHERE id = $1 RETURNING *`,
        [sub.id, win.late, reference,
         eligibility ? eligibility.passed : null,
         scan.findings.length ? 'flagged' : 'cleared',
         !!sub.requires_fee]);
      const saved = rows[0];

      // The immutable record of exactly what was filed. Written inside the same
      // transaction as the status change, because a submission with no version
      // is a dispute nobody can settle.
      const files = (await client.query(
        `SELECT id, kind, sha256, display_filename FROM submission_files WHERE submission_id = $1`,
        [sub.id])).rows;
      const { rows: vrows } = await client.query(
        `SELECT COALESCE(MAX(version_no), 0) + 1 AS next FROM submission_versions WHERE submission_id = $1`,
        [sub.id]);
      await client.query(
        `INSERT INTO submission_versions
           (submission_id, version_no, snapshot, files_manifest, created_by_principal, created_by_id)
         VALUES ($1,$2,$3,$4,'submitter',$5)`,
        [sub.id, vrows[0].next,
         JSON.stringify({ ...saved, authors, deident: scan }),
         JSON.stringify(files), submitter.id]);

      await client.query(
        `UPDATE submission_files SET deident_status = 'pending' WHERE submission_id = $1 AND deident_status = 'pending'`,
        [sub.id]);

      // Resubmitting IS the answer to a request for revisions. Closing that
      // decision here is what puts the submission back in the committee's queue
      // and what stops the reopened edit window staying open forever.
      if (sub.revision_requested) {
        await client.query(
          `UPDATE decisions SET author_response = 'accepted', author_responded_at = now()
            WHERE submission_id = $1 AND round = $2 AND outcome = 'revise'`,
          [sub.id, sub.revision_round]);
        await client.query(
          `UPDATE submissions SET decision = NULL WHERE id = $1`, [sub.id]);
      }
      await client.query('COMMIT');

      sendSubmissionReceipt({
        pool, event, to: { email: submitter.email, name: submitter.full_name }, lang: submitter.preferred_language,
        submission: saved, call: sub,
      }).catch(err => console.error('receipt email failed:', err.message));

      // Never awaited and never allowed to throw — a customer's CRM being down
      // must not fail a submission.
      fireWebhooks(pool, event.id, 'submission.received', {
        id: saved.id, reference_code: saved.reference_code, title: saved.title,
        call: { id: sub.call_id, name: sub.call_name, slug: sub.call_slug },
        is_late: saved.is_late, submitted_at: saved.submitted_at,
        eligibility_passed: saved.eligibility_passed,
        deident_status: saved.deident_status,
        authors: authors.map(a => ({
          full_name: a.full_name, email: a.email, affiliation: a.affiliation,
          is_presenting: a.is_presenting, is_corresponding: a.is_corresponding,
        })),
      });

      return { status: 200, body: { submission: saved, deident: scan, eligibility } };
    }
  }

  router.post('/submit/submissions/:id/submit', gate, async (req, res, next) => {
    const client = await pool.connect();
    try {
      const sub = await mine(req.params.id, req.submitter.id);
      if (!sub) return res.status(404).json({ error: 'Submission not found' });
      const out = await fileSubmission(client, {
        sub, submitter: req.submitter, event: req.event,
        acknowledged: req.body.deident_acknowledged,
      });
      res.status(out.status).json(out.body);
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      next(err);
    } finally { client.release(); }
  });

  // Withdrawing is the author's own decision and stays available after the
  // deadline — a case that turns out to be identifiable, or a duplicate
  // publication, has to be retractable at any point.
  router.post('/submit/submissions/:id/withdraw', gate, async (req, res, next) => {
    try {
      const sub = await mine(req.params.id, req.submitter.id);
      if (!sub) return res.status(404).json({ error: 'Submission not found' });
      const { rows } = await pool.query(
        `UPDATE submissions SET status = 'withdrawn', withdrawn_at = now(),
                withdraw_reason = $2, updated_at = now()
          WHERE id = $1 RETURNING *`,
        [sub.id, String(req.body.reason || '').slice(0, 2000) || null]);
      fireWebhooks(pool, req.event.id, 'submission.withdrawn', {
        id: sub.id, reference_code: sub.reference_code, title: sub.title,
        reason: rows[0].withdraw_reason,
      });
      res.json({ submission: rows[0] });
    } catch (err) { next(err); }
  });

  // The author's answer to the offered format. The action an organiser chases
  // hardest, so it is one call with no preconditions beyond having been told.
  router.post('/submit/submissions/:id/decision/respond', gate, async (req, res, next) => {
    try {
      const sub = await mine(req.params.id, req.submitter.id);
      if (!sub) return res.status(404).json({ error: 'Submission not found' });
      const answer = req.body.response === 'accepted' ? 'accepted'
                   : req.body.response === 'declined' ? 'declined' : null;
      if (!answer) return res.status(400).json({ error: 'Answer accepted or declined' });
      const { rows } = await pool.query(
        `UPDATE decisions SET author_response = $2, author_responded_at = now(),
                author_decline_reason = $3
          WHERE submission_id = $1 AND notified_at IS NOT NULL
            AND round = (SELECT MAX(round) FROM decisions WHERE submission_id = $1)
          RETURNING *`,
        [sub.id, answer, answer === 'declined' ? (req.body.reason || null) : null]);
      if (!rows.length) return res.status(409).json({ error: 'There is no decision to answer yet' });
      fireWebhooks(pool, req.event.id, 'submission.author_responded', {
        id: sub.id, reference_code: sub.reference_code, response: answer,
        presentation_format: rows[0].presentation_format,
      });
      res.json({ decision: rows[0] });
    } catch (err) { next(err); }
  });

  // ---- the submission fee ---------------------------------------------------

  // Due ON submission, never before it. Blocking the submit button on a payment
  // gateway means an outage at 11pm on deadline night costs a congress its
  // abstracts; an unpaid submission is a row the committee can chase, which is
  // a problem with an owner.
  //
  // The order goes through the SAME `orders` table and the same gateway
  // webhook. That is safe here for the reason it is not safe for a booth's
  // product sale: this is the organiser's own money. settlePaidOrder's
  // registrant confirmation no-ops (registrant_id is NULL — paying to submit is
  // not registering to attend) and its invoice number is correctly the
  // organiser's.
  // Starting the gateway for a submission fee. Extracted because there are two
  // moments an author pays — the portal's Pay button, and the public form which
  // files and pays in one request — and the fence below is the one thing in this
  // module that must not exist twice.
  //   → { status, body }
  async function startFeeCheckout({ sub, submitter, event, origin }) {
    {
      if (!sub.requires_fee) return { status: 400, body: { error: 'This call has no submission fee' } };
      if (sub.fee_status === 'paid')   return { status: 409, body: { error: 'This fee has already been paid' } };
      if (sub.fee_status === 'waived') return { status: 409, body: { error: 'The committee has waived this fee' } };
      if (sub.status === 'draft') return { status: 409, body: { error: 'File the submission first, then pay' } };

      const amount = Number(sub.fee_amount);
      if (!Number.isFinite(amount) || amount <= 0) {
        return { status: 400, body: { error: 'This call has no fee amount set' } };
      }

      // The event's own enabled gateway. `exhibitor_id IS NULL` is the fence
      // from routes/tickets.js and it matters here for the same reason: a booth's
      // credentials are in this table too, and a submission fee settling into a
      // vendor's bank account is the worst bug this module could have.
      const { rows: provs } = await pool.query(
        `SELECT p.* FROM event_enabled_providers ep
           JOIN tenant_payment_providers p ON p.id = ep.provider_id
          WHERE ep.event_id = $1 AND p.is_active = true AND p.exhibitor_id IS NULL
          ORDER BY ep.sort_order LIMIT 1`, [event.id]);
      const prov = provs[0];
      if (!prov || !isValidProvider(prov.provider)) {
        return { status: 503, body: { error: 'This event has no payment method set up yet' } };
      }
      const currency = sub.fee_currency
        || (await pool.query(`SELECT currency FROM event_payment_settings WHERE event_id = $1`,
             [event.id])).rows[0]?.currency || 'EGP';

      const { rows: orderRows } = await pool.query(
        `INSERT INTO orders (event_id, submission_id, buyer_name, buyer_email, status, currency,
                             subtotal, tax_amount, total, provider, provider_id, idempotency_key)
         VALUES ($1,$2,$3,$4,'pending',$5,$6,0,$6,$7,$8,$9) RETURNING *`,
        [event.id, sub.id, submitter.full_name || submitter.email, submitter.email,
         currency, amount, prov.provider, prov.id, `sub-fee:${sub.id}:${Date.now()}`]);
      const order = orderRows[0];

      try {
        const adapter = getAdapter(prov.provider);
        const checkout = await adapter.createCheckout({
          creds: decryptJson(prov.credentials_enc), currency, amount,
          merchantOrderId: order.id,
          buyer: { full_name: submitter.full_name || '', email: submitter.email, phone: submitter.phone },
          items: [{ ticket_name: `Submission fee — ${sub.reference_code || sub.call_name}`,
                    unit_price: amount, quantity: 1 }],
          origin,
        });
        await pool.query(`UPDATE orders SET provider_ref = $1, updated_at = now() WHERE id = $2`,
          [checkout.provider_ref, order.id]);
        await pool.query(`UPDATE submissions SET fee_order_id = $2 WHERE id = $1`, [sub.id, order.id]);
        return { status: 200, body: { order_id: order.id, redirect_url: checkout.redirect_url } };
      } catch (gwErr) {
        await pool.query(
          `UPDATE orders SET status = 'failed', error_message = $2, updated_at = now() WHERE id = $1`,
          [order.id, String(gwErr.message).slice(0, 500)]);
        return { status: 502, body: { error: 'Could not start payment. Please try again.' } };
      }
    }
  }

  const originOf = (req) => `https://${req.get('x-forwarded-host') || req.get('host')}`;

  router.post('/submit/submissions/:id/pay', gate, async (req, res, next) => {
    try {
      const sub = await mine(req.params.id, req.submitter.id);
      if (!sub) return res.status(404).json({ error: 'Submission not found' });
      const out = await startFeeCheckout({
        sub, submitter: req.submitter, event: req.event, origin: originOf(req) });
      res.status(out.status).json(out.body);
    } catch (err) { next(err); }
  });

  // ---- the public form ------------------------------------------------------

  // One request that identifies the author, files the abstract and starts the
  // fee, for a call whose access_mode is 'public' (migration 076). It is the
  // whole of the portal flow with the sign-in step moved to the END instead of
  // the front — every rule it obeys is the one fileSubmission() already holds,
  // and nothing about a submission filed here differs from one filed in the
  // portal afterwards.
  //
  // It never signs in an EXISTING author. Typing a colleague's address would
  // otherwise hand over their drafts, their by-lines and — at a double-blind
  // call — the fact that they submitted at all. A brand-new account created by
  // this very request has nothing to steal, so that one is signed in and lands
  // straight in the portal to add figures; everybody else is emailed their link
  // exactly as request-link does.
  router.post('/submit/public/:slug',
    rateLimitMiddleware(pool, { name: 'submit-public', limit: 10, windowSec: 3600 }),
    eventGuard, async (req, res, next) => {
    try {
      if (looksAutomated(req.body)) return res.json({ ok: true }); // silently dropped
      const email = String(req.body.email || '').trim().toLowerCase();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
        return res.status(400).json({ error: 'A valid email address is needed — the receipt and the decision both go there.' });
      }

      const { rows: calls } = await pool.query(
        `SELECT * FROM submission_calls
          WHERE event_id = $1 AND lower(slug) = lower($2) AND status <> 'draft'`,
        [req.event.id, req.params.slug]);
      const call = calls[0];
      if (!call) return res.status(404).json({ error: 'No such call' });

      const win = callWindowState(call);
      if (win.reason) return res.status(409).json({ error: windowMessage(win.reason) });

      // Refused BEFORE anything is written. fileSubmission() asks the same
      // question again — that is the fence — but a gated call answering 403
      // should not leave a draft behind to do it.
      const shut = accessBlock(call, await registrationFor(call, email));
      if (shut) return res.status(403).json({ error: shut, needs_registration: true });

      // Same reason: a form that fails validation must not create a row. The
      // author is typing into a page with no account and no drafts list, so an
      // abandoned draft is one nobody can ever see or finish.
      const title = String(req.body.title || '').trim();
      if (!title) return res.status(400).json({ error: 'The submission needs a title' });
      const check = validateSubmission(call.form_schema, req.body.form_data || {}, { draft: false });
      if (!check.ok) {
        return res.status(400).json({ error: 'Some answers still need attention', field_errors: check.errors, counts: check.counts });
      }

      const posted = Array.isArray(req.body.authors) ? req.body.authors.filter(a => String(a?.full_name || '').trim()) : [];
      if (posted.length && !posted.some(a => a.is_presenting)) {
        return res.status(400).json({ error: 'Mark which author will present' });
      }

      const trackId = await trackFor(call.id, req.body.track_id);
      if (trackId === undefined) return res.status(400).json({ error: 'That track is not in this call' });

      // The account. An unknown address gets one, the same as request-link:
      // an author's first visit and their fifth are the same request.
      let submitter = await findByEmail(pool, 'submitter', email, req.tenant.id);
      const isNewAccount = !submitter;
      if (!submitter) {
        const { rows } = await pool.query(
          `INSERT INTO submitters (tenant_id, email, full_name, phone, affiliation, department, country, orcid)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
           ON CONFLICT (tenant_id, lower(email)) DO UPDATE SET updated_at = now()
           RETURNING *`,
          [req.tenant.id, email, String(req.body.full_name || '').trim() || null,
           req.body.phone || null, req.body.affiliation || null, req.body.department || null,
           req.body.country || null, req.body.orcid || null]);
        submitter = rows[0];
      }
      if (submitter.status === 'disabled') {
        return res.status(403).json({ error: 'This account cannot submit. Please contact the organisers.' });
      }

      const { rows: created } = await pool.query(
        `INSERT INTO submissions (call_id, track_id, event_id, tenant_id, submitting_author_id,
                                  title, title_normalized, form_data, eligibility_data)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [call.id, trackId, req.event.id, req.tenant.id, submitter.id,
         title, normalizeTitle(title), JSON.stringify(req.body.form_data || {}),
         req.body.eligibility_data ? JSON.stringify(req.body.eligibility_data) : null]);
      const submissionId = created[0].id;

      // The by-line. Whatever the form collected, or the submitter alone —
      // never empty, which is the same starting state the portal writes.
      const byline = posted.length ? posted : [{
        full_name: submitter.full_name || email, email,
        affiliation: submitter.affiliation, department: submitter.department,
        country: submitter.country, orcid: submitter.orcid,
        is_presenting: true, is_corresponding: true,
      }];
      for (let i = 0; i < byline.length; i++) {
        const a = byline[i];
        await pool.query(
          `INSERT INTO submission_authors
             (submission_id, order_index, full_name, email, affiliation, department, city, country,
              orcid, is_presenting, is_corresponding, is_submitter)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
          [submissionId, i, String(a.full_name || '').trim(), a.email || null, a.affiliation || null,
           a.department || null, a.city || null, a.country || null, a.orcid || null,
           !!a.is_presenting, !!a.is_corresponding,
           String(a.email || '').toLowerCase() === email]);
      }

      const client = await pool.connect();
      let out;
      try {
        out = await fileSubmission(client, {
          sub: await mine(submissionId, submitter.id), submitter, event: req.event,
          acknowledged: req.body.deident_acknowledged,
        });
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally { client.release(); }

      if (out.status !== 200) {
        // Nothing was filed, so nothing should remain. A de-identification
        // block is the common case here: the author acknowledges and posts
        // again, and must not accumulate a draft each time.
        await pool.query(`DELETE FROM submissions WHERE id = $1 AND status = 'draft'`, [submissionId]);
        return res.status(out.status).json(out.body);
      }
      const saved = out.body.submission;

      // Pay in the same breath. A gateway that is missing or down does NOT undo
      // the submission — the fee is now `due`, which is a row the committee can
      // chase, and losing an abstract to a payment outage on deadline night is
      // the failure 069 was written to avoid.
      let payment = null;
      if (saved.fee_status === 'due') {
        const pay = await startFeeCheckout({
          sub: await mine(submissionId, submitter.id), submitter,
          event: req.event, origin: originOf(req) });
        payment = pay.status === 200
          ? { redirect_url: pay.body.redirect_url, order_id: pay.body.order_id }
          : { error: pay.body.error };
      }

      let token = null;
      if (isNewAccount) {
        token = issueSubmissionSession(res, 'submitter', { id: submitter.id, tenantId: submitter.tenant_id });
      } else {
        const link = await issueLink(pool, 'submitter', submitter.id);
        sendAuthorLink({
          pool, event: req.event, to: { email, name: submitter.full_name }, lang: submitter.preferred_language,
          token: link.token, expiresAt: link.expires_at,
        }).catch(err => console.error('author link email failed:', err.message));
      }

      res.status(201).json({
        ok: true,
        submission: { id: saved.id, reference_code: saved.reference_code, is_late: saved.is_late,
                      fee_status: saved.fee_status },
        deident: out.body.deident, payment,
        // The portal, either straight in (new account) or via the emailed link.
        portal: token ? { url: '/submit' } : { emailed: true },
      });
    } catch (err) { next(err); }
  });

  // ---- files ----------------------------------------------------------------

  // Into the PRIVATE bucket. A case figure is patient-derived clinical data and
  // a public object URL is a permanent, un-revocable disclosure.
  router.post('/submit/submissions/:id/files', gate, upload.single('file'), async (req, res, next) => {
    try {
      const sub = await mine(req.params.id, req.submitter.id);
      if (!sub) return res.status(404).json({ error: 'Submission not found' });
      const blocked = editBlock(sub);
      if (blocked) return res.status(409).json({ error: blocked });

      const check = validatePrivateFile(req.file);
      if (!check.ok) return res.status(400).json({ error: check.error });

      // Mirrors the CHECK in migrations/073. Two places, because a constraint
      // cannot import — add a kind here and there, or the upload 500s on the
      // constraint instead of answering 400.
      const kind = ['figure', 'table', 'video', 'slide_deck', 'consent', 'ethics_approval', 'poster']
        .includes(req.body.kind) ? req.body.kind : 'figure';

      // The committee's own media cap, per kind.
      const caps = sub.config?.media_caps || {};
      if (caps[kind]) {
        const { rows } = await pool.query(
          `SELECT COUNT(*)::int AS n FROM submission_files WHERE submission_id = $1 AND kind = $2`,
          [sub.id, kind]);
        if (rows[0].n >= caps[kind]) {
          return res.status(409).json({ error: `This call allows ${caps[kind]} ${kind} file(s).` });
        }
      }

      const stored = await uploadPrivateFile(`submissions/${sub.id}`, req.file);
      const { rows: n } = await pool.query(
        `SELECT COUNT(*)::int AS n FROM submission_files WHERE submission_id = $1 AND kind = $2`,
        [sub.id, kind]);
      // What a reviewer is shown instead of the real name. A real filename is
      // routinely 'ahmed-kasr-alainy-case3.jpg', which un-blinds a review more
      // reliably than the body text ever would.
      const display = `${kind}-${n[0].n + 1}${(stored.file_name.match(/\.[a-z0-9]+$/i) || [''])[0]}`;

      const { rows } = await pool.query(
        `INSERT INTO submission_files
           (submission_id, kind, gcs_path, original_filename, display_filename, mime, bytes, caption, sort_order)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
         RETURNING id, kind, display_filename, original_filename, mime, bytes, caption, sort_order, created_at`,
        [sub.id, kind, stored.file_object, stored.file_name, display,
         stored.mime_type, stored.size_bytes, req.body.caption || null, n[0].n]);
      res.status(201).json({ file: rows[0] });
    } catch (err) {
      if (err?.code === 'LIMIT_FILE_SIZE') {
        return res.status(400).json({ error: `That file is too large. Max is ${Math.round(PRIVATE_MAX_BYTES / 1024 / 1024)}MB.` });
      }
      next(err);
    }
  });

  router.get('/submit/submissions/:id/files/:fileId', gate, async (req, res, next) => {
    try {
      const sub = await mine(req.params.id, req.submitter.id);
      if (!sub) return res.status(404).json({ error: 'Submission not found' });
      const { rows } = await pool.query(
        `SELECT gcs_path, mime, original_filename FROM submission_files
          WHERE id = $1 AND submission_id = $2`, [req.params.fileId, sub.id]);
      if (!rows.length) return res.status(404).json({ error: 'File not found' });
      res.setHeader('Content-Type', rows[0].mime || 'application/octet-stream');
      await streamPrivateFile(rows[0].gcs_path, res);
    } catch (err) { next(err); }
  });

  router.delete('/submit/submissions/:id/files/:fileId', gate, async (req, res, next) => {
    try {
      const sub = await mine(req.params.id, req.submitter.id);
      if (!sub) return res.status(404).json({ error: 'Submission not found' });
      const blocked = editBlock(sub);
      if (blocked) return res.status(409).json({ error: blocked });
      // The object itself is left in the bucket: a file referenced by an
      // already-written version manifest is evidence, and the retention clock
      // for consent files is a policy decision, not a DELETE handler's.
      const { rowCount } = await pool.query(
        `DELETE FROM submission_files WHERE id = $1 AND submission_id = $2`,
        [req.params.fileId, sub.id]);
      if (!rowCount) return res.status(404).json({ error: 'File not found' });
      res.json({ ok: true });
    } catch (err) { next(err); }
  });

  return router;
}

function windowMessage(reason) {
  if (reason === 'not_open') return 'This call has not opened yet.';
  if (reason === 'not_found') return 'No such call.';
  return 'This call is closed.';
}
