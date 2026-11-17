// packages/portal-view.js
// Everything one exhibitor holds, owes and can do — packages and their booths,
// the requirement tasks with every submission, staff badges against the
// allowance, and the counts.
//
// It lives here rather than inside routes/exhibitor-portal.js because two
// screens now ask the same question: the vendor's own portal, and the
// organizer's exhibitor dossier in exhibits.html. One of them getting a
// different answer than the other is the whole bug class this avoids — the
// organizer's "what have they sent us" has to be the vendor's "what have I
// sent", byte for byte.
//
// It WRITES: materialising exhibitor_tasks from the live requirements is how a
// requirement added mid-show reaches an exhibitor already confirmed. Idempotent
// (ON CONFLICT DO UPDATE), so the organizer opening a dossier is harmless.

import { mergeRequirements, mergeEntitlements, describeSpec } from './spec.js';

export async function loadPortal(pool, exhibitor, event) {
  const packages = (await pool.query(
    `SELECT xp.id, xp.status, xp.acquisition, xp.charged_price, xp.currency,
            p.id AS catalog_id, p.name, p.kind,
            u.id AS booth_id, u.code AS booth_code, h.name AS hall_name,
            -- What the stand editor needs: the layout, the footprint it has
            -- to fit inside, and how the stand is built.
            xp.stand_config, u.geometry AS booth_geometry,
            h.plan_width_m, h.plan_aspect,
            pe.config->>'stand_type' AS stand_type,
            o.id AS order_id, o.status AS order_status, o.total, o.invoice_number, o.payment_reference,
            o.hold_expires_at, o.provider
     FROM exhibitor_packages xp
     JOIN event_packages ep ON ep.id = xp.event_package_id
     JOIN exhibit_packages p ON p.id = ep.package_id
     LEFT JOIN package_entitlements pe ON pe.package_id = p.id AND pe.kind = 'booth_space'
     LEFT JOIN event_booth_units u ON u.id = xp.event_booth_unit_id
     LEFT JOIN tenant_venue_halls h ON h.id = u.hall_id
     LEFT JOIN orders o ON o.id = xp.order_id
     WHERE xp.exhibitor_id = $1 AND xp.status <> 'cancelled'
     ORDER BY xp.created_at`, [exhibitor.id])).rows;

  // Entitlements come from the SNAPSHOT (Q10), not the live template — this is
  // what they were sold, and it must not drift when the catalog is edited.
  for (const p of packages) {
    p.entitlements = (await pool.query(
      `SELECT kind, quantity, config, status, fulfilled_at FROM exhibitor_entitlements
       WHERE exhibitor_package_id = $1 ORDER BY kind`, [p.id])).rows;
  }

  // Requirements stay LIVE by reference: adding one mid-show is normal ops and
  // existing exhibitors should pick it up. Deduplicated by key across packages.
  const withReqs = [];
  for (const p of packages) {
    if (p.status !== 'confirmed') continue;
    const reqs = (await pool.query(
      `SELECT key, kind, label, helper_text, spec, required, due_offset_days, sort_order
       FROM package_requirements WHERE package_id = $1 ORDER BY sort_order`, [p.catalog_id])).rows;
    withReqs.push({ id: p.id, requirements: reqs });
  }
  const merged = mergeRequirements(withReqs);

  // Materialise tasks so status survives between visits.
  for (const r of merged) {
    const dueAt = (r.due_offset_days != null && event.starts_at)
      ? new Date(new Date(event.starts_at).getTime() + Number(r.due_offset_days) * 86400000) : null;
    await pool.query(
      `INSERT INTO exhibitor_tasks (exhibitor_id, requirement_key, source_package_ids, due_at)
       VALUES ($1,$2,$3,$4)
       ON CONFLICT (exhibitor_id, requirement_key)
       DO UPDATE SET source_package_ids = EXCLUDED.source_package_ids, due_at = EXCLUDED.due_at`,
      [exhibitor.id, r.key, r.source_package_ids, dueAt]);
  }

  const tasks = (await pool.query(
    `SELECT * FROM exhibitor_tasks WHERE exhibitor_id = $1 ORDER BY due_at NULLS LAST, requirement_key`,
    [exhibitor.id])).rows;
  for (const t of tasks) {
    const def = merged.find(m => m.key === t.requirement_key);
    t.label = def ? def.label : t.requirement_key;
    t.kind = def ? def.kind : null;
    t.helper_text = def ? def.helper_text : null;
    t.required = def ? def.required : true;
    t.spec = def ? def.spec : {};
    t.spec_summary = def ? describeSpec(def.kind, def.spec) : null;
    t.submissions = (await pool.query(
      `SELECT id, version, status, file_name, reviewer_note, submitted_at, value
       FROM exhibitor_submissions WHERE task_id = $1 ORDER BY version DESC`, [t.id])).rows;
  }

  // Aggregate across packages: 2 packages x 4 badges = 8. Not a column.
  const ents = mergeEntitlements(packages.map(p => ({ entitlements: p.entitlements })));
  const badgeAllowance = (ents.find(e => e.kind === 'staff_badges') || {}).quantity || 0;
  const staff = (await pool.query(
    `SELECT id, full_name, email, status, photo_url FROM registrants WHERE exhibitor_id = $1 AND status <> 'cancelled' ORDER BY registered_at`,
    [exhibitor.id])).rows;

  // Whether the Capture leads card has anywhere to send them. Absent row means
  // on, the same default routes/exhibitor-leads.js#loadSettings applies.
  const lc = (await pool.query(
    `SELECT enabled FROM lead_capture_settings WHERE event_id = $1`, [event.id])).rows[0];

  // The three numbers the portal never showed. "You have 3 meeting requests"
  // is the one that actually costs money to miss — it was only visible by
  // opening /meetings and looking.
  const counts = (await pool.query(
    `SELECT (SELECT count(*) FROM leads
              WHERE exhibitor_id = $1 AND deleted_at IS NULL) AS leads,
            (SELECT count(*) FROM meetings
              WHERE to_exhibitor_id = $1 AND status = 'pending') AS meeting_requests`,
    [exhibitor.id])).rows[0];

  // Onboarding progress, counted the same way the tasks card renders: a
  // required task is done when the organizer has approved it, not when the
  // vendor uploaded something.
  const required = tasks.filter(t => t.required !== false);
  const done = required.filter(t => t.status === 'approved').length;

  // What this booth sells, from the event's shared vocabulary (migration 061).
  // The catalogue rides along so the portal can render the picker without a
  // second round trip, and so the organizer's dossier shows the same list.
  const interests = (await pool.query(
    `SELECT interest_id FROM exhibitor_interests WHERE exhibitor_id = $1`, [exhibitor.id])).rows.map(r => r.interest_id);
  const interestCatalogue = (await pool.query(
    `SELECT id, label FROM event_interests WHERE event_id = $1 AND active ORDER BY sort_order, label`,
    [event.id])).rows;

  return {
    lead_capture: lc ? lc.enabled : true,
    networking: !!event.networking_enabled,
    // Career fair (094/095): the portal shows the jobs card and careers page.
    career_fair: !!event.career_fair,
    interests, interest_catalogue: interestCatalogue,
    counts: {
      leads: Number(counts.leads) || 0,
      meeting_requests: Number(counts.meeting_requests) || 0,
      tasks_done: done,
      tasks_total: required.length,
    },
    exhibitor: {
      id: exhibitor.id, company_name: exhibitor.company_name, company_tax_id: exhibitor.company_tax_id,
      // What attendees see on the floor plan — edited below, live immediately.
      logo_url: exhibitor.logo_url, description: exhibitor.description,
      links: exhibitor.links || [], handouts: exhibitor.handouts || [],
      hero_url: exhibitor.hero_url || null, video_url: exhibitor.video_url || null,
      gallery: exhibitor.gallery || [], categories: exhibitor.categories || [],
      public_contact: exhibitor.public_contact || {},
      // What the organizer offers to pick from (121).
      offered_categories: (Array.isArray(event.exhibitor_categories) ? event.exhibitor_categories : []).map(c => c.name),
    },
    event: { title: event.title, starts_at: event.starts_at, slug: event.slug,
      // Which view of the venue map the portal may show a booth on (/floorplan's own gates).
      floorplan_public: !!event.floorplan_public, floorplan_in_apply: !!event.floorplan_in_apply },
    packages, tasks,
    badges: { allowance: badgeAllowance, used: staff.length, staff },
    entitlements: ents,
  };
}
