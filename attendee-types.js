// attendee-types.js — the two system attendee types every event gets.
//
// "Attendee" is provisioned at event creation and is what the public
// registration form registers people as when the tenant never opens
// Categories. "Exhibitor" is provisioned by the exhibit side (first exhibit
// package, or the first staff badge) and is flagged is_exhibitor so it never
// shows up as a pickable category on the attendee registration form.
// Each gets its own badge template, so the two never print each other's badge.
// Both are idempotent — call them as often as you like.
import { DEFAULT_DESIGN } from './badges.js';

const EXHIBITOR_DESIGN = {
  elements: [
    { id: 'e-photo', type: 'field_image', x_mm: 6, y_mm: 6, w_mm: 20, h_mm: 20, z: 1, field_key: 'photo_url', radius_mm: 2 },
    { id: 'e-name', type: 'text', x_mm: 6, y_mm: 30, w_mm: 74, h_mm: 12, z: 2,
      content: '{{full_name}}', style: { font_size_pt: 16, font_weight: 'bold', align: 'left', color: '#1a1a1a' } },
    { id: 'e-company', type: 'text', x_mm: 6, y_mm: 41, w_mm: 74, h_mm: 8, z: 2,
      content: '{{company_name}}', style: { font_size_pt: 11, align: 'left', color: '#624185', uppercase: true } },
    { id: 'e-qr', type: 'qr', x_mm: 63, y_mm: 6, w_mm: 17, h_mm: 17, z: 3, source: 'qr_code' },
  ],
};

// db = pool or an in-transaction client.
async function ensureTemplate(db, eventId, name, design) {
  const hit = (await db.query(
    `SELECT id FROM badge_templates WHERE event_id = $1 AND name = $2`, [eventId, name])).rows[0];
  if (hit) return hit;
  // is_default only if the event has none yet — badge_templates allows exactly
  // one default per event (routes/badges.js) and resolveTemplate() falls back
  // to it for registrants whose type has no template of its own.
  return (await db.query(
    `INSERT INTO badge_templates (event_id, name, mode, design_json, is_default)
     SELECT $1, $2, 'visual', $3::jsonb,
            NOT EXISTS (SELECT 1 FROM badge_templates WHERE event_id = $1 AND is_default)
     RETURNING id`,
    [eventId, name, JSON.stringify(design)])).rows[0];
}

export async function ensureDefaultAttendeeType(db, eventId) {
  const existing = (await db.query(
    `SELECT * FROM event_attendee_types WHERE event_id = $1 AND NOT is_exhibitor
     ORDER BY sort_order LIMIT 1`, [eventId])).rows[0];
  if (existing) return existing;
  const template = await ensureTemplate(db, eventId, 'Attendee badge', DEFAULT_DESIGN);
  return (await db.query(
    `INSERT INTO event_attendee_types (event_id, name, price, requires_approval, is_default, sort_order, badge_template_id)
     VALUES ($1, 'Attendee', 0, false, true, 0, $2) RETURNING *`,
    [eventId, template.id])).rows[0];
}

// The type an accepted presenting author registers under. Its own type rather
// than the default one because a presenter's badge carries their reference code
// and session slot, and because "how many presenters have actually registered"
// is the question the program bridge's chase list is built on — a question that
// needs an answer in the data, not in a spreadsheet of names.
//
// Priced at 0 and marked comp: a congress that charges its own speakers to
// attend is a congress that loses them, and an organiser who does charge can
// change the price on the type.
export async function ensurePresenterAttendeeType(db, eventId) {
  const existing = (await db.query(
    `SELECT * FROM event_attendee_types WHERE event_id = $1 AND lower(name) = 'presenter' LIMIT 1`,
    [eventId])).rows[0];
  if (existing) return existing;
  const template = await ensureTemplate(db, eventId, 'Presenter badge', DEFAULT_DESIGN);
  return (await db.query(
    `INSERT INTO event_attendee_types (event_id, name, price, requires_approval, is_default, sort_order, badge_template_id)
     VALUES ($1, 'Presenter', 0, false, false, 5, $2) RETURNING *`,
    [eventId, template.id])).rows[0];
}

export async function ensureExhibitorAttendeeType(db, eventId) {
  const existing = (await db.query(
    `SELECT * FROM event_attendee_types WHERE event_id = $1 AND is_exhibitor LIMIT 1`, [eventId])).rows[0];
  if (existing) return existing;
  const template = await ensureTemplate(db, eventId, 'Exhibitor badge', EXHIBITOR_DESIGN);
  return (await db.query(
    `INSERT INTO event_attendee_types (event_id, name, price, requires_approval, is_default, is_exhibitor, badge_template_id)
     VALUES ($1, 'Exhibitor', 0, false, false, true, $2) RETURNING *`,
    [eventId, template.id])).rows[0];
}
