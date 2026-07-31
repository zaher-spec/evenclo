// tz.js — wall clock in a named timezone -> an instant.
//
// Every screen in this app that takes a time takes it on the VENUE's clock: an
// organizer in London creating a Cairo event who types 09:00 means 09:00 in
// Cairo, and so does an exhibitor setting their booth hours from a hotel room
// somewhere else.
//
// The conversion happens in POSTGRES and never in browser JavaScript. Two
// reasons, in order of how much they hurt:
//
//   1. `timestamp AT TIME ZONE '<named zone>'` carries the zone's whole DST
//      history, so a time on a changeover night resolves the way the zone
//      actually behaved. The usual browser workaround — measure the offset with
//      toLocaleString and add it — measures the offset at the wrong instant and
//      lands an hour out exactly when it matters.
//   2. Doing it client-side means one copy of the rule per client (the web
//      widget, the dashboard, two mobile apps), and copies drift.
//
// So the browsers send the string the human typed and this module turns it into
// a timestamptz. `local` is 'YYYY-MM-DDTHH:MM' — what <input type="datetime-
// local"> produces, and what a date input plus a time input join to.

// A zone Postgres will not recognise raises an error mid-query, which turns a
// mistyped setting into a 500 on a public page. Everything reading a tenant's
// timezone goes through here first.
export function safeTz(tz) {
  try { new Intl.DateTimeFormat('en', { timeZone: String(tz) }); return String(tz); }
  catch { return 'UTC'; }
}

// The validating half, for the write path: a create/update form should be told
// its timezone is nonsense rather than have it silently become UTC.
export function isValidTimezone(tz) {
  if (!tz) return false;
  try { new Intl.DateTimeFormat('en', { timeZone: String(tz) }); return true; }
  catch { return false; }
}

const LOCAL_RE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2})?$/;
export const isLocalTime = (v) => !!v && LOCAL_RE.test(String(v).trim());
const norm = (v) => String(v).trim().replace('T', ' ');

// Returns null for anything malformed — callers turn that into a 400 rather
// than letting `new Date(null)` quietly become 1970.
export async function resolveLocalTime(pool, tz, local) {
  if (!isLocalTime(local)) return null;
  const { rows } = await pool.query(
    `SELECT ($1::timestamp AT TIME ZONE $2) AS at`, [norm(local), safeTz(tz)]);
  return rows[0].at;
}

// The write path every admin endpoint uses.
//
// Takes the request body and the timestamp fields it owns, and turns any
// `<field>_local` the client sent into `<field>`, resolved against the event's
// timezone. Absent keys are left alone; a key present but null is a cleared
// field and writes a null through. One round trip for the whole body.
//
//   const r = await applyLocalFields(pool, ev.timezone, req.body, ['starts_at', 'ends_at']);
//   if (!r.ok) return res.status(400).json({ error: r.error });
//
// The point of the helper is that no route ever writes the conversion itself:
// this used to live in five copies of a browser function, each of which read
// the organizer's own clock instead of the venue's.
export async function applyLocalFields(pool, tz, body, fields) {
  if (!body) return { ok: true };
  const keys = fields.filter(f => Object.prototype.hasOwnProperty.call(body, `${f}_local`));
  if (!keys.length) return { ok: true };
  const values = await resolveLocalTimes(pool, tz, keys.map(k => body[`${k}_local`]));
  for (let i = 0; i < keys.length; i++) {
    const raw = body[`${keys[i]}_local`];
    if (raw && !values[i]) return { ok: false, error: `"${raw}" is not a valid date and time` };
    body[keys[i]] = values[i] || null;
  }
  return { ok: true };
}

// The same conversion for a batch, in one round trip rather than one per value.
// Order is preserved and unparseable entries come back as null.
export async function resolveLocalTimes(pool, tz, locals) {
  const list = (locals || []).map(v => (isLocalTime(v) ? norm(v) : null));
  if (!list.length) return [];
  const { rows } = await pool.query(
    `SELECT (v::timestamp AT TIME ZONE $2) AS at
       FROM unnest($1::text[]) WITH ORDINALITY AS u(v, ord) ORDER BY ord`,
    [list, safeTz(tz)]);
  return rows.map(r => r.at);
}
