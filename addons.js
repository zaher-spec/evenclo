// addons.js
// What a registrant has bought after registering, and what that lets them
// into. One definition shared by session check-in (the gate), the check-in
// scan result, the attendee profile and the app. docs/FOLLOW_UPS.md P3/P4.
//
// "Has an add-on" = a PAID add-on order of theirs with a line for that ticket,
// and not fully refunded (a full refund flips the order to 'refunded').

import { appLink } from './app-links.js';

const HELD = `SELECT DISTINCT oi.ticket_id FROM order_items oi JOIN orders o ON o.id = oi.order_id
               WHERE o.registrant_id = $1 AND o.kind = 'addon' AND o.status = 'paid' AND oi.ticket_id IS NOT NULL`;

// [{ id, name }] of the add-ons this person holds.
export async function addonsOf(db, registrantId) {
  const { rows } = await db.query(
    `SELECT t.id, t.name FROM tickets t WHERE t.sold_as = 'addon' AND t.id IN (${HELD}) ORDER BY t.sort_order, t.name`,
    [registrantId]);
  return rows;
}

// null when the session is open to them, else the add-ons that would unlock it.
// A session nobody gated is open to everyone.
export async function sessionGate(db, sessionId, registrantId) {
  const { rows } = await db.query(
    `SELECT t.id, t.name, t.id IN (${HELD}) AS held
       FROM ticket_sessions ts JOIN tickets t ON t.id = ts.ticket_id
      WHERE ts.session_id = $2`, [registrantId, sessionId]);
  if (!rows.length || rows.some(r => r.held)) return null;
  return rows.map(r => ({ id: r.id, name: r.name }));
}

// The personal link one attendee opens to buy from an offer: their own
// registration is the buyer, so it always carries their qr_code.
export function offerLinkFor(event, offerId, qrCode) {
  return appLink(event, `/offer/${offerId}`, qrCode);
}
