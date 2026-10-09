// registration-answers.js
// Writing a new registrant's form answers, for both doors a registration comes
// through: free (routes/public.js) and paid checkout (routes/tickets.js). Two
// answer types are not plain strings, and a door that wrote them as strings
// would undo both:
//
//   file         the answer is an upload id (POST /api/registration-files).
//                It is CLAIMED for this registrant — matched on event AND field,
//                and only while unclaimed — so an id cannot be replayed onto
//                another person or another event's form. The stored answer
//                becomes the file's own name, which is what every list and CSV
//                that prints answers should show.
//   national_id  stored as ASCII digits, so the same ID typed on an Arabic
//                keyboard is the same value, and refused if already registered
//                for this event.
//
// Runs on the caller's transaction client. Returns null when everything was
// written, or { status, error, errors } — the caller rolls back and sends it.

import { normalizeDigits } from './national-id.js';
import { t } from './i18n.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function saveRegistrationAnswers(client, { eventId, registrantId, fields, responses, lang }) {
  const byId = new Map(fields.map(f => [String(f.id), f]));
  for (const r of (responses || [])) {
    if (!r || !r.field_id || r.value == null) continue;
    const f = byId.get(String(r.field_id));
    // An answer to a question not on this event's form is dropped, not stored.
    if (!f) continue;
    let value = String(r.value);

    if (f.field_type === 'national_id' && value) {
      value = normalizeDigits(value);
      // ponytail: check-then-insert, so two simultaneous registrations with one
      // ID both pass; a unique index needs the value out of the EAV table.
      const { rows: dup } = await client.query(
        `SELECT 1 FROM registration_responses rr JOIN registrants g ON g.id = rr.registrant_id
          WHERE g.event_id = $1 AND rr.field_id = $2 AND rr.value = $3 AND g.id <> $4 LIMIT 1`,
        [eventId, f.id, value, registrantId]);
      if (dup.length) {
        const msg = t(lang, 'This national ID is already registered');
        return { status: 409, error: msg, errors: { [f.id]: msg } };
      }
    }

    if (f.field_type === 'file' && value) {
      const { rows: up } = UUID_RE.test(value) ? await client.query(
        `UPDATE registration_uploads SET registrant_id = $1
          WHERE id = $2 AND event_id = $3 AND field_id = $4 AND registrant_id IS NULL
          RETURNING original_filename`,
        [registrantId, value, eventId, f.id]) : { rows: [] };
      if (!up.length) {
        return { status: 422, error: t(lang, 'Validation failed'),
          errors: { [f.id]: t(lang, 'Please upload this file again') } };
      }
      value = up[0].original_filename || 'file';
    }

    await client.query(
      `INSERT INTO registration_responses (registrant_id, field_id, value)
       VALUES ($1,$2,$3) ON CONFLICT (registrant_id, field_id) DO UPDATE SET value = EXCLUDED.value`,
      [registrantId, f.id, value]);
  }
  return null;
}
