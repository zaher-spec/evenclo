// routes/vacancies.js
// Who is hiring at a career fair, for what, and who applied. Mounted at /api,
// event-subdomain scoped, the same two audiences routes/exhibitor-products.js
// serves:
//   the booth      — requireExhibitor: its own vacancies and careers page
//   a job seeker   — the public board, and attendeeViewer to apply
//
// **An application is a lead**, exactly as a product enquiry is: the contact is
// written by the same upsertInboundLead, so it reaches the booth's lead list,
// CSV, CRM webhook, ROI and — through the fence in exhibitor-leads.js — the
// candidate's CV, with none of them learning a new shape. job_applications only
// records WHICH jobs, so an employer can count applicants per vacancy.

import express from 'express';
import { resolveEvent } from '../auth.js';
import { requireExhibitor } from '../exhibitor-auth.js';
import { attendeeViewer } from '../attendee-auth.js';
import { rateLimitMiddleware } from '../bot-protection.js';
import { perPerson } from '../rate-keys.js';   // per person, not per hall wifi
import { t } from '../i18n.js';
import { snapshotToPairs, postLeadWebhook } from '../lead-retrieval.js';
import { fireWebhooks } from '../webhooks.js';
import { loadInboundContact, upsertInboundLead } from './exhibitor-products.js';
import {
  LEVELS, JOB_TYPES, cleanVacancy, cleanCareers, applicationsOpen, applicationNote,
} from '../vacancies.js';

const MAX_VACANCIES = 100;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const shape = (v) => ({
  id: v.id, exhibitor_id: v.exhibitor_id, title: v.title, interest_id: v.interest_id || null,
  level: v.level || null, job_type: v.job_type || null, location: v.location || null,
  country: v.country || null, description: v.description || null, salary: v.salary || null,
  openings: v.openings == null ? null : Number(v.openings), active: v.active,
  ...(v.applications != null ? { applications: Number(v.applications) } : {}),
});

export async function loadInterests(pool, eventId) {
  return (await pool.query(
    `SELECT id, label FROM event_interests WHERE event_id = $1 AND active ORDER BY sort_order, label`,
    [eventId])).rows;
}

// The public board: every active employer at a career fair with something to
// show, and their open jobs. One query, because an event has at most a few
// hundred jobs and the page filters in the browser.
export async function loadJobBoard(pool, event) {
  const { rows } = await pool.query(
    `SELECT x.id, x.company_name, x.logo_url, x.description, x.careers,
            COALESCE((SELECT jsonb_agg(DISTINCT u.code)
                        FROM exhibitor_packages xp JOIN event_booth_units u ON u.id = xp.event_booth_unit_id
                       WHERE xp.exhibitor_id = x.id AND xp.status <> 'cancelled'), '[]'::jsonb) AS booths,
            COALESCE((SELECT jsonb_agg(xi.interest_id) FROM exhibitor_interests xi
                       WHERE xi.exhibitor_id = x.id), '[]'::jsonb) AS interest_ids,
            COALESCE((SELECT jsonb_agg(to_jsonb(v) ORDER BY v.sort_order, v.created_at)
                        FROM exhibitor_vacancies v
                       WHERE v.exhibitor_id = x.id AND v.active), '[]'::jsonb) AS vacancies
       FROM exhibitors x
      WHERE x.event_id = $1 AND x.status = 'active'
      ORDER BY x.company_name`, [event.id]);
  return rows.map(r => ({ ...r, vacancies: r.vacancies.map(shape) }));
}

// What this person already applied to, as the board's button keys: a vacancy
// id, or `drop:<exhibitor id>` for a CV left with no job in mind.
export async function appliedKeys(pool, registrantId) {
  if (!registrantId) return [];
  return (await pool.query(
    `SELECT exhibitor_id, vacancy_id FROM job_applications WHERE registrant_id = $1`, [registrantId])).rows
    .map(r => r.vacancy_id || `drop:${r.exhibitor_id}`);
}

export default function vacanciesRoutes(pool) {
  const router = express.Router();
  const withEvent = resolveEvent(pool);
  const gate = requireExhibitor(pool);
  // Applying hands a CV to a company and emails nobody, but it writes a lead
  // and fires two webhooks, so it gets the enquiry's fuse.
  const applyLimiter = rateLimitMiddleware(pool, { name: 'job_apply', limit: 40, windowSec: 600, keyFn: perPerson });

  const careerOnly = (req, res, next) =>
    (req.event && req.event.career_fair ? next() : res.status(404).json({ error: 'Not a career fair' }));

  // ── the booth's own jobs ────────────────────────────────
  router.get('/exhibitor/vacancies', withEvent, gate, careerOnly, async (req, res, next) => {
    try {
      const [{ rows }, interests] = await Promise.all([
        pool.query(
          `SELECT v.*, (SELECT count(*) FROM job_applications a WHERE a.vacancy_id = v.id) AS applications
             FROM exhibitor_vacancies v WHERE v.exhibitor_id = $1 ORDER BY v.sort_order, v.created_at`,
          [req.exhibitor.id]),
        loadInterests(pool, req.event.id),
      ]);
      const drops = (await pool.query(
        `SELECT count(*)::int AS n FROM job_applications WHERE exhibitor_id = $1 AND vacancy_id IS NULL`,
        [req.exhibitor.id])).rows[0].n;
      res.json({
        vacancies: rows.map(shape), cv_drops: drops,
        careers: req.exhibitor.careers || null,
        interests, levels: LEVELS, job_types: JOB_TYPES,
      });
    } catch (e) { next(e); }
  });

  // An interest id must be one of THIS event's categories, or a booth could
  // file its job under another event's vocabulary.
  async function interestOk(eventId, id) {
    if (!id) return true;
    if (!UUID_RE.test(id)) return false;
    return (await pool.query(`SELECT 1 FROM event_interests WHERE id = $1 AND event_id = $2`, [id, eventId])).rows.length > 0;
  }

  router.post('/exhibitor/vacancies', withEvent, gate, careerOnly, async (req, res, next) => {
    try {
      const c = cleanVacancy(req.body);
      if (c.error) return res.status(400).json({ error: c.error });
      if (!(await interestOk(req.event.id, c.value.interest_id))) return res.status(400).json({ error: 'Unknown category' });
      const n = (await pool.query(
        `SELECT count(*)::int AS n FROM exhibitor_vacancies WHERE exhibitor_id = $1`, [req.exhibitor.id])).rows[0].n;
      if (n >= MAX_VACANCIES) return res.status(409).json({ error: `A stand can list up to ${MAX_VACANCIES} jobs.` });
      const v = c.value;
      const { rows } = await pool.query(
        `INSERT INTO exhibitor_vacancies (exhibitor_id, event_id, title, interest_id, level, job_type,
           location, country, description, salary, openings, sort_order)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
        [req.exhibitor.id, req.event.id, v.title, v.interest_id || null, v.level || null, v.job_type || null,
         v.location || null, v.country || null, v.description || null, v.salary || null, v.openings ?? null, n]);
      res.status(201).json(shape(rows[0]));
    } catch (e) { next(e); }
  });

  router.patch('/exhibitor/vacancies/:id', withEvent, gate, careerOnly, async (req, res, next) => {
    try {
      if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'Not found' });
      const c = cleanVacancy(req.body, { partial: true });
      if (c.error) return res.status(400).json({ error: c.error });
      if ('interest_id' in c.value && !(await interestOk(req.event.id, c.value.interest_id))) {
        return res.status(400).json({ error: 'Unknown category' });
      }
      const keys = Object.keys(c.value);
      if (!keys.length) return res.json({ ok: true });
      const vals = keys.map(k => c.value[k]);
      const sets = keys.map((k, i) => `${k} = $${i + 1}`);
      vals.push(req.params.id, req.exhibitor.id);
      const { rows } = await pool.query(
        `UPDATE exhibitor_vacancies SET ${sets.join(', ')}, updated_at = now()
          WHERE id = $${vals.length - 1} AND exhibitor_id = $${vals.length} RETURNING *`, vals);
      if (!rows.length) return res.status(404).json({ error: 'Not found' });
      res.json(shape(rows[0]));
    } catch (e) { next(e); }
  });

  router.delete('/exhibitor/vacancies/:id', withEvent, gate, careerOnly, async (req, res, next) => {
    try {
      if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'Not found' });
      // A job somebody applied to is HIDDEN, never deleted: the applicants keep
      // the title they applied for, and the hiring report keeps counting them.
      // (Deleting would also turn each application into a CV drop and collide
      // with one the same person already left — job_applications_once_uk.)
      const { rows } = await pool.query(
        `WITH gone AS (
           DELETE FROM exhibitor_vacancies v WHERE v.id = $1 AND v.exhibitor_id = $2
              AND NOT EXISTS (SELECT 1 FROM job_applications a WHERE a.vacancy_id = v.id)
           RETURNING 'deleted' AS outcome),
         hidden AS (
           UPDATE exhibitor_vacancies SET active = false, updated_at = now()
            WHERE id = $1 AND exhibitor_id = $2 AND NOT EXISTS (SELECT 1 FROM gone)
           RETURNING 'hidden' AS outcome)
         SELECT outcome FROM gone UNION ALL SELECT outcome FROM hidden`,
        [req.params.id, req.exhibitor.id]);
      if (!rows.length) return res.status(404).json({ error: 'Not found' });
      res.json({ deleted: rows[0].outcome === 'deleted', hidden: rows[0].outcome === 'hidden' });
    } catch (e) { next(e); }
  });

  router.put('/exhibitor/careers', withEvent, gate, careerOnly, async (req, res, next) => {
    try {
      const careers = cleanCareers(req.body);
      await pool.query(`UPDATE exhibitors SET careers = $2, updated_at = now() WHERE id = $1`,
        [req.exhibitor.id, careers ? JSON.stringify(careers) : null]);
      res.json({ careers });
    } catch (e) { next(e); }
  });

  // ── the public board ────────────────────────────────────
  // Public like a booth's catalogue: who is hiring is the fair's advertising.
  // With a personal link it also says which jobs this person already applied to.
  router.get('/vacancies', withEvent, careerOnly, async (req, res, next) => {
    try {
      const [employers, interests, viewer] = await Promise.all([
        loadJobBoard(pool, req.event), loadInterests(pool, req.event.id),
        attendeeViewer(pool, req.event, req),
      ]);
      const applied = await appliedKeys(pool, viewer && viewer.id);
      res.json({
        open: applicationsOpen(req.event), signed_in: !!viewer,
        employers, interests, levels: LEVELS, job_types: JOB_TYPES, applied,
      });
    } catch (e) { next(e); }
  });

  // ── applying ────────────────────────────────────────────
  // vacancy_id omitted = "leave my CV with this employer".
  router.post('/exhibitors/:id/apply', withEvent, careerOnly, applyLimiter, async (req, res, next) => {
    const client = await pool.connect();
    try {
      const viewer = await attendeeViewer(pool, req.event, req);
      // Applying hands your CV to a company, so it needs a real registrant —
      // the rule a product enquiry follows for the same reason.
      if (!viewer) return res.status(401).json({ error: t(req.lang, 'Open the personal link from your email to apply.') });
      if (!applicationsOpen(req.event)) return res.status(409).json({ error: t(req.lang, 'Applications for this fair are closed.') });
      if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: t(req.lang, 'That employer is not at this fair.') });

      const employer = (await pool.query(
        `SELECT id, company_name, lead_webhook_url FROM exhibitors WHERE id = $1 AND event_id = $2 AND status = 'active'`,
        [req.params.id, req.event.id])).rows[0];
      if (!employer) return res.status(404).json({ error: t(req.lang, 'That employer is not at this fair.') });

      const vacancyId = (req.body || {}).vacancy_id || null;
      let vacancy = null;
      if (vacancyId) {
        vacancy = UUID_RE.test(vacancyId) ? (await pool.query(
          `SELECT * FROM exhibitor_vacancies WHERE id = $1 AND exhibitor_id = $2 AND active`,
          [vacancyId, employer.id])).rows[0] : null;
        if (!vacancy) return res.status(404).json({ error: t(req.lang, 'That job is no longer open.') });
      }

      const contact = await loadInboundContact(pool, req.event.id, viewer.id);
      if (!contact || contact.optedOut) {
        return res.status(403).json({ error: t(req.lang, 'You have turned off sharing your details with exhibitors.') });
      }
      const note = String((req.body || {}).note || '').trim().slice(0, 1000);

      await client.query('BEGIN');
      const ins = (await client.query(
        `INSERT INTO job_applications (event_id, exhibitor_id, vacancy_id, registrant_id, note)
         VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING *`,
        [req.event.id, employer.id, vacancy ? vacancy.id : null, viewer.id, note || null])).rows[0];
      if (!ins) {
        // Already applied: their own first application back, not an error and
        // not a second row — a retry off hall wifi is the common case.
        await client.query('ROLLBACK');
        return res.json({ ok: true, already: true, employer: employer.company_name });
      }
      const lead = await upsertInboundLead(client, { eventId: req.event.id, exhibitorId: employer.id,
        registrantId: viewer.id, notes: applicationNote(vacancy, note), snapshot: contact.snapshot });
      await client.query(`UPDATE job_applications SET lead_id = $2 WHERE id = $1`, [ins.id, lead.id]);
      await client.query('COMMIT');

      const shapedLead = { id: lead.id, captured_at: lead.captured_at, notes: lead.notes,
        product: null, contact: snapshotToPairs(lead.contact_snapshot) };
      const exhibitor = { id: employer.id, company_name: employer.company_name };
      const vac = vacancy ? { id: vacancy.id, title: vacancy.title, level: vacancy.level, job_type: vacancy.job_type } : null;
      // Never awaited: an employer's CRM being down must not fail an application.
      postLeadWebhook(employer.lead_webhook_url, {
        event: { id: req.event.id, title: req.event.title, slug: req.event.slug },
        exhibitor, lead: shapedLead, vacancy: vac,
      });
      fireWebhooks(pool, req.event.id, 'lead.created', { exhibitor, lead: shapedLead });
      fireWebhooks(pool, req.event.id, 'application.submitted', {
        exhibitor, vacancy: vac,
        application: { id: ins.id, created_at: ins.created_at, note: ins.note || '' },
        lead: { id: lead.id, contact: shapedLead.contact },
      });
      res.status(201).json({ ok: true, employer: employer.company_name });
    } catch (e) { await client.query('ROLLBACK').catch(() => {}); next(e); }
    finally { client.release(); }
  });

  return router;
}
