// group-registration.js
// One coordinator, a party of people, one payment — and the ability to fix a
// misspelled name three weeks later.
//
// The whole feature is one column (migration 083). A member of a party is an
// ordinary `registrants` row with `group_leader_id` pointing at the
// coordinator, which is what makes the badge, the QR, the check-in scan, the
// certificate and the seat work with no code at all: none of them were asking
// about groups, they were asking about registrants.
//
// So there are exactly three things this file owns:
//
//   1. normalizeParty() — what a valid party is. Pure, no pool, no DOM, the
//      same split matchmaking.js and leaderboard.js use, so
//      scripts/test-group-registration.mjs asserts every rule with no database.
//   2. createParty() — the insert, run inside the caller's transaction so a
//      party that cannot be created rolls the coordinator back with it. A
//      registration that half-happened is worse than one that did not.
//   3. loadParty() / updateMember() — the coordinator's read and write.
//
// Two rules are load-bearing and neither is obvious:
//
// **Every member needs their own email.** Not a preference: `registrants`
// carries the event's own uniqueness on addresses, the confirmation mail and
// the `?t=` personal link are how a QR reaches a human, and the attendee app
// signs in by address. Twenty delegates sharing procurement@ministry.gov.eg
// would be one attendee who can check in and nineteen who cannot. The party is
// deduped HERE, with the row named, rather than left to the database's 23505 —
// a coordinator who typed the same address twice on row 14 of 20 needs to be
// told which row, not told "this email is already registered".
//
// **A member is never a second buyer.** They carry no order of their own; the
// order belongs to the coordinator and `order_id` is copied onto them so the
// settlement, refund and hold-expiry paths that already filter on it act on the
// whole party. Money has one owner here, and it is the person who paid.

import { randomUUID } from 'node:crypto';
import { isEmail } from './auth.js';
import { normalizePhone } from './whatsapp.js';

// A ceiling, not a policy. The organizer's real limit is the ticket's
// per_order_max, which the checkout already enforces; this is the guard on the
// free path, where nothing else caps a JSON array posted at the endpoint.
export const MAX_PARTY = 100;

// ── pure ────────────────────────────────────────────────────

// `raw` is what the browser sent: [{ full_name, email, phone }]. `leaderEmail`
// is the coordinator's, because they are member zero of their own party and an
// address that collides with theirs is the same mistake as one that collides
// with a colleague's.
//
// Returns { members } or { error } — never both, and the error names the row
// the way the form numbers it (1-based, coordinator excluded).
export function normalizeParty(raw, { leaderEmail = '', max = MAX_PARTY } = {}) {
  if (raw == null || raw === '') return { members: [] };
  if (!Array.isArray(raw)) return { error: 'Group members must be a list.' };
  if (raw.length > max) return { error: `A group can hold at most ${max} people.` };

  const key = (e) => String(e || '').trim().toLowerCase();
  const seen = new Set();
  if (key(leaderEmail)) seen.add(key(leaderEmail));

  const members = [];
  for (let i = 0; i < raw.length; i++) {
    const m = raw[i] || {};
    const at = `Person ${i + 1}`;
    const full_name = String(m.full_name ?? '').trim().slice(0, 200);
    const email = String(m.email ?? '').trim().slice(0, 320);
    if (!full_name) return { error: `${at}: enter a name.` };
    if (!email) return { error: `${at}: enter an email address.` };
    if (!isEmail(email)) return { error: `${at}: that is not a valid email address.` };
    if (seen.has(key(email))) {
      return { error: `${at}: ${email} is already used by someone else in this group. Each person needs their own address — it is where their ticket and QR code go.` };
    }
    seen.add(key(email));
    const phone = String(m.phone ?? '').trim().slice(0, 40);
    members.push({ full_name, email, phone: phone || null });
  }
  return { members };
}

// The one place the arithmetic between "how many tickets" and "how many people"
// lives. A group order buys one seat per person, coordinator included, so the
// quantity IS the party size — which is why the coordinator only ever fills in
// quantity − 1 rows. Stated once here rather than in the two callers, because
// two callers disagreeing about it is a delegation of twenty that paid for one.
export function partySizeError(quantity, memberCount) {
  const q = Number(quantity);
  if (!Number.isFinite(q) || q < 1) return 'Invalid quantity.';
  if (q === memberCount + 1) return null;
  const people = memberCount + 1;
  return `You selected ${q} ticket${q === 1 ? '' : 's'} but entered ${people} ${people === 1 ? 'person' : 'people'} including yourself. They have to match.`;
}

// The first colleague already registered for this event, as { index, email }
// (index counts the coordinator as person 1, like the form), or null. Asked
// before createParty, whose INSERT would otherwise hit UNIQUE (event_id, email):
// a 500 on the paid door and an unnamed "already registered" on the free one,
// leaving the coordinator to guess which of twenty addresses it meant.
export async function partyTaken(db, eventId, members) {
  if (!members.length) return null;
  const keys = members.map(m => String(m.email).trim().toLowerCase());
  const { rows } = await db.query(
    `SELECT lower(email) AS k FROM registrants WHERE event_id = $1 AND lower(email) = ANY($2::text[])`, [eventId, keys]);
  if (!rows.length) return null;
  const hit = new Set(rows.map(r => r.k));
  const i = keys.findIndex(k => hit.has(k));
  return { index: i + 2, email: members[i].email };
}

// ── the insert ──────────────────────────────────────────────
// Runs on the CALLER'S client, inside the caller's transaction, on purpose: a
// duplicate address on person 17 has to take persons 1-16 and the coordinator
// down with it. Half a delegation is not a smaller delegation, it is a support
// ticket.
// paymentStatus defaults to the column's own default. It was null, and the
// column is NOT NULL DEFAULT 'free', so every FREE group registration (the only
// caller that leaves it out) answered 500 and registered nobody.
export async function createParty(client, event, leader, members, { status, paymentStatus = 'free', orderId = null } = {}) {
  const out = [];
  for (const m of members) {
    const { rows } = await client.query(
      // whatsapp_opt_in is false for every member and the consent log is empty,
      // because consent belongs to the person who gave it. A coordinator can
      // tick a box for their own phone; they cannot tick one for a colleague's.
      // The member opts in themselves, from their own link.
      `INSERT INTO registrants (event_id, email, full_name, phone, whatsapp_opt_in,
         attendee_type_id, status, payment_status, qr_code, ticket_id, order_id,
         group_leader_id, consent_log, lang)
       VALUES ($1,$2,$3,$4,false,$5,$6,$7,$8,$9,$10,$11,'[]'::jsonb,$12)
       RETURNING *`,
      [event.id, m.email, m.full_name, normalizePhone(m.phone) || m.phone || null,
       leader.attendee_type_id || null, status, paymentStatus, randomUUID(),
       leader.ticket_id || null, orderId, leader.id, leader.lang || 'en']);
    out.push(rows[0]);
  }
  return out;
}

// ── the coordinator's screen ────────────────────────────────

// The party as the coordinator sees it, themselves first. `qr_code` is included
// deliberately: it is how they hand a colleague their ticket link, and they are
// the person who paid for it. Every other registrant list in this codebase
// omits qr_code because it is being shown to somebody else.
export async function loadParty(pool, event, leaderId) {
  const { rows } = await pool.query(
    `SELECT r.id, r.full_name, r.email, r.phone, r.status, r.payment_status, r.qr_code,
            r.checked_in_at, t.name AS attendee_type
       FROM registrants r
       LEFT JOIN event_attendee_types t ON t.id = r.attendee_type_id
      WHERE r.event_id = $1 AND (r.id = $2 OR r.group_leader_id = $2)
      ORDER BY (r.id = $2) DESC, r.registered_at`, [event.id, leaderId]);
  return rows.map(r => ({ ...r, is_leader: String(r.id) === String(leaderId) }));
}

// A coordinator fixes a name, or swaps a colleague who is no longer coming.
// Scoped to their own party by the WHERE clause rather than by a check that can
// be forgotten — a guessed id from another event or another group updates zero
// rows and answers 404.
//
// Deliberately not editable here: status, attendee type, ticket. Those are the
// organizer's, and a coordinator confirming their own party would be a way past
// both approval and payment.
export async function updateMember(pool, event, leaderId, memberId, patch) {
  const sets = [];
  const vals = [];
  const bind = (v) => `$${vals.push(v) + 3}`;
  if (patch.full_name !== undefined) {
    const v = String(patch.full_name || '').trim().slice(0, 200);
    if (!v) return { error: 'Enter a name.' };
    sets.push(`full_name = ${bind(v)}`);
  }
  if (patch.email !== undefined) {
    const v = String(patch.email || '').trim().slice(0, 320);
    if (!isEmail(v)) return { error: 'Enter a valid email address.' };
    sets.push(`email = ${bind(v)}`);
  }
  if (patch.phone !== undefined) {
    const v = String(patch.phone || '').trim().slice(0, 40);
    sets.push(`phone = ${bind(v ? (normalizePhone(v) || v) : null)}`);
  }
  if (!sets.length) return { error: 'Nothing to update.' };

  try {
    const { rows } = await pool.query(
      `UPDATE registrants SET ${sets.join(', ')}
        WHERE id = $1 AND event_id = $2 AND (id = $3 OR group_leader_id = $3)
        RETURNING id, full_name, email, phone, status, qr_code`,
      [memberId, event.id, leaderId, ...vals]);
    if (!rows.length) return { error: 'Not found', code: 404 };
    return { member: rows[0] };
  } catch (e) {
    // The event's own uniqueness on addresses. Same message the public form
    // gives, because it is the same fact.
    if (e.code === '23505') return { error: 'That email is already registered for this event.', code: 409 };
    throw e;
  }
}
