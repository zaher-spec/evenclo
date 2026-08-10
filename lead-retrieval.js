// lead-retrieval.js
//
// Pure helpers shared by the exhibitor-facing capture router (routes/exhibitor-
// leads.js) and the organizer-facing config/reporting router (routes/leads.js).
// No DB, no express — just the shared vocabulary so both sides agree on what a
// "shared field", a rating, a temperature and a contact snapshot mean.

// name + email are the identity and are ALWAYS shared — you cannot do lead
// retrieval without knowing who the person is — so they are never listed as
// selectable share_fields. Everything else is opt-in by the organizer.
export const STANDARD_SHARE_FIELDS = [
  { key: 'phone',         label: 'Phone' },
  { key: 'attendee_type', label: 'Attendee type' },
];

// Sensible default when an event has never configured sharing.
export const DEFAULT_SHARE_FIELDS = ['phone', 'attendee_type'];

export const QUALIFIER_KINDS = ['select', 'multiselect', 'text', 'boolean', 'rating'];
const TEMPERATURES = ['hot', 'warm', 'cold'];

export function normalizeRating(v) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n) || n < 0) return 0;
  return n > 5 ? 5 : n;
}

export function normalizeTemperature(v) {
  if (v == null || v === '') return null;
  const s = String(v).toLowerCase().trim();
  return TEMPERATURES.includes(s) ? s : null;
}

export function normalizeShareFields(arr) {
  if (!Array.isArray(arr)) return null;
  const seen = new Set();
  const out = [];
  for (const raw of arr) {
    const s = String(raw || '').trim();
    // full_name / email can't be toggled off; drop them if a client sends them.
    if (!s || s === 'full_name' || s === 'email' || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}

// Build the snapshot stored on the lead. `responses` is a { field_id: value }
// map, `fieldLabels` a { field_id: label } map for registration fields. The
// snapshot is self-describing so CSV export and the UI never need the live
// schema to render an old lead.
//
//   { name, email, fields: [ { key, label, value }, ... ] }
export function buildContactSnapshot(reg, shareFields, { responses = {}, fieldLabels = {} } = {}) {
  const fields = [];
  const tokens = Array.isArray(shareFields) ? shareFields : DEFAULT_SHARE_FIELDS;
  for (const token of tokens) {
    if (token === 'phone') {
      fields.push({ key: 'phone', label: 'Phone', value: reg.phone || '' });
    } else if (token === 'attendee_type') {
      fields.push({ key: 'attendee_type', label: 'Attendee type', value: reg.attendee_type_name || '' });
    } else {
      // A registration field id.
      fields.push({ key: token, label: fieldLabels[token] || 'Field', value: responses[token] ?? '' });
    }
  }
  return { name: reg.full_name || '', email: reg.email || '', fields };
}

// Flatten a snapshot to a stable ordered list of { label, value } for display
// or CSV. name + email always lead.
export function snapshotToPairs(snapshot) {
  const s = snapshot || {};
  const pairs = [
    { label: 'Name', value: s.name || '' },
    { label: 'Email', value: s.email || '' },
  ];
  for (const f of (s.fields || [])) pairs.push({ label: f.label, value: f.value });
  return pairs;
}

// Validate/coerce a qualifier answer against its definition. Returns
// { ok, value } — value is JSON-serialisable and normalized.
export function coerceAnswer(qualifier, raw) {
  if (raw == null || raw === '') return { ok: true, value: null };
  switch (qualifier.kind) {
    case 'boolean':
      return { ok: true, value: raw === true || raw === 'true' || raw === 1 || raw === '1' };
    case 'rating':
      return { ok: true, value: normalizeRating(raw) };
    case 'multiselect': {
      const arr = Array.isArray(raw) ? raw : [raw];
      const opts = qualifier.options || [];
      const picked = arr.map(String).filter(v => !opts.length || opts.includes(v));
      return { ok: true, value: picked };
    }
    case 'select': {
      const v = String(raw);
      const opts = qualifier.options || [];
      if (opts.length && !opts.includes(v)) return { ok: false, value: null };
      return { ok: true, value: v };
    }
    case 'text':
    default:
      return { ok: true, value: String(raw).slice(0, 2000) };
  }
}

// CSV escaping shared by both export endpoints.
function csvCell(v) {
  if (v == null) return '';
  const s = Array.isArray(v) ? v.join('; ') : String(v);
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

export function csvRow(cells) {
  return cells.map(csvCell).join(',');
}

// ── outbound lead webhook ───────────────────────────────────────────────────
// The exhibitor gives us a URL; we POST each captured lead to it. That one hook
// is what HubSpot, Salesforce, Zapier and Make all accept, so it replaces a
// per-vendor integrations framework we would otherwise have to build and keep
// working.
//
// Both halves now live in webhooks.js, alongside the organizer's event-level
// hooks, so the SSRF fence and the fire-and-forget POST exist once. Re-exported
// here because this is where every caller already imports them from.
export { validateWebhookUrl, postLeadWebhook } from './webhooks.js';
