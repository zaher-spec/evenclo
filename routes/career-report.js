// routes/career-report.js
// The career fair's outcome report for the organizer — the funnel, the donor
// splits and the per-employer table. Mounted at /dashboard/api; read-only, so
// the same four roles that read Reports read this.
//
// Aggregates only: no name, email, CV or national ID ever leaves this router.
// The numbers are computed by career-report.js (pure); this file only loads.

import express from 'express';
import { requireTenantUser, roleGate, can, ownRoutes } from '../auth.js';
import { toCsv } from '../csv-util.js';
import { buildReport, STAGES, DIMENSIONS, rate } from '../career-report.js';

// The candidates: everyone registered who is not exhibitor staff and not
// cancelled. A "met" is a confirmed meeting with an employer that someone who
// actually checked in had — a booked slot that never happened is not an
// interview.
const PEOPLE_SQL = `
  SELECT r.id, r.checked_in_at IS NOT NULL AS attended,
         EXISTS (SELECT 1 FROM job_applications a WHERE a.registrant_id = r.id) AS applied,
         (r.checked_in_at IS NOT NULL AND EXISTS (
            SELECT 1 FROM meetings m
             WHERE m.event_id = r.event_id AND m.status = 'confirmed' AND m.starts_at < now()
               AND (m.from_registrant_id = r.id OR m.to_registrant_id = r.id)
               AND (m.to_exhibitor_id IS NOT NULL OR m.from_exhibitor_id IS NOT NULL))) AS met,
         (SELECT l.stage FROM leads l
           WHERE l.registrant_id = r.id AND l.deleted_at IS NULL AND l.stage IS NOT NULL
           ORDER BY CASE l.stage WHEN 'offer_accepted' THEN 4 WHEN 'offer_made' THEN 3
                                 WHEN 'interviewed' THEN 2 WHEN 'shortlisted' THEN 1 ELSE 0 END DESC
           LIMIT 1) AS best_stage
    FROM registrants r
   WHERE r.event_id = $1 AND r.exhibitor_id IS NULL AND r.status NOT IN ('cancelled', 'rejected')`;

const ANSWERS_SQL = `
  SELECT rr.registrant_id, f.profile_key, rr.value
    FROM registration_responses rr
    JOIN event_registration_fields f ON f.id = rr.field_id
   WHERE f.event_id = $1 AND f.profile_key = ANY($2)`;

// Per employer. Each column counts PEOPLE, not rows, so a candidate scanned
// twice is one, and an interview is a stage or a confirmed meeting that ran.
const EMPLOYERS_SQL = `
  SELECT x.id, x.company_name,
         (SELECT count(*) FROM exhibitor_vacancies v WHERE v.exhibitor_id = x.id AND v.active)::int AS jobs,
         (SELECT COALESCE(sum(v.openings), 0) FROM exhibitor_vacancies v WHERE v.exhibitor_id = x.id AND v.active)::int AS openings,
         (SELECT count(*) FROM leads l WHERE l.exhibitor_id = x.id AND l.deleted_at IS NULL AND l.captured_by IS NOT NULL)::int AS scanned,
         (SELECT count(DISTINCT a.registrant_id) FROM job_applications a WHERE a.exhibitor_id = x.id)::int AS applied,
         (SELECT count(DISTINCT p.id) FROM registrants p
           WHERE p.event_id = x.event_id AND (
             EXISTS (SELECT 1 FROM leads l WHERE l.exhibitor_id = x.id AND l.registrant_id = p.id AND l.deleted_at IS NULL
                       AND l.stage IN ('interviewed', 'offer_made', 'offer_accepted'))
             OR (p.checked_in_at IS NOT NULL AND EXISTS (
               SELECT 1 FROM meetings m WHERE m.status = 'confirmed' AND m.starts_at < now()
                  AND ((m.to_exhibitor_id = x.id AND m.from_registrant_id = p.id)
                    OR (m.from_exhibitor_id = x.id AND m.to_registrant_id = p.id))))))::int AS interviewed,
         (SELECT count(*) FROM leads l WHERE l.exhibitor_id = x.id AND l.deleted_at IS NULL
            AND l.stage IN ('offer_made', 'offer_accepted'))::int AS offered,
         (SELECT count(*) FROM leads l WHERE l.exhibitor_id = x.id AND l.deleted_at IS NULL
            AND l.stage = 'offer_accepted')::int AS hired
    FROM exhibitors x
   WHERE x.event_id = $1 AND x.status = 'active'
   ORDER BY x.company_name`;

export async function loadCareerReport(pool, event) {
  const [people, answers, employers] = await Promise.all([
    pool.query(PEOPLE_SQL, [event.id]),
    pool.query(ANSWERS_SQL, [event.id, ['gender', 'governorate', 'university', 'career_level', 'national_id']]),
    pool.query(EMPLOYERS_SQL, [event.id]),
  ]);
  const byPerson = new Map();
  for (const a of answers.rows) {
    if (!byPerson.has(a.registrant_id)) byPerson.set(a.registrant_id, {});
    byPerson.get(a.registrant_id)[a.profile_key] = a.value;
  }
  const report = buildReport(people.rows.map(p => ({
    answers: byPerson.get(p.id) || {},
    facts: { attended: p.attended, applied: p.applied, met: p.met, best_stage: p.best_stage },
  })), event.starts_at || new Date());
  return { ...report, employers: employers.rows };
}

export default function careerReportRoutes(pool) {
  const router = express.Router();
  router.use(ownRoutes(router, roleGate(pool, (req, role) => can.read(role))));

  async function ownEvent(eventId, tenantId) {
    if (!/^[0-9a-f-]{36}$/i.test(eventId)) return null;
    const { rows } = await pool.query(`SELECT * FROM events WHERE id = $1 AND tenant_id = $2`, [eventId, tenantId]);
    return rows[0] || null;
  }

  router.get('/events/:eventId/career-report', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      res.json({ event: { id: ev.id, title: ev.title, career_fair: ev.career_fair,
                          applications_open_days: ev.applications_open_days },
        stages: STAGES, dimensions: DIMENSIONS, ...(await loadCareerReport(pool, ev)) });
    } catch (e) { next(e); }
  });

  // Two exports, because a donor wants the splits and an employer relations
  // team wants the employer table, and neither wants the other's columns.
  router.get('/events/:eventId/career-report.csv', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const r = await loadCareerReport(pool, ev);
      let rows, name;
      if (req.query.part === 'employers') {
        name = 'employers';
        rows = r.employers.map(e => ({
          employer: e.company_name, jobs: e.jobs, openings: e.openings, badge_scans: e.scanned,
          applicants: e.applied, interviewed: e.interviewed, offers: e.offered, hires: e.hired,
          offer_rate_pct: rate(e.offered, e.interviewed) ?? '',
        }));
      } else {
        name = 'outcomes';
        rows = [{ dimension: 'all', value: 'all', ...r.totals }];
        for (const d of DIMENSIONS) for (const s of r.splits[d]) rows.push({ dimension: d, ...s });
      }
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="career-${name}-${ev.slug}.csv"`);
      // BOM so Excel opens Arabic university names correctly, like every export.
      const headers = name === 'employers'
        ? ['employer', 'jobs', 'openings', 'badge_scans', 'applicants', 'interviewed', 'offers', 'hires', 'offer_rate_pct']
        : ['dimension', 'value', ...STAGES];
      res.send('﻿' + toCsv(headers, rows));
    } catch (e) { next(e); }
  });

  return router;
}
