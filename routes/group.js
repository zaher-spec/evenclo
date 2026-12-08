// routes/group.js
// The coordinator's read and write on the delegation they registered.
//
// Same credential rail as /agenda, /seating, /survey and /meetings: one
// attendeeViewer() resolving either the personal ?t=<qr_code> link or the
// mobile app's Bearer session, always against THIS event. There is no new
// principal here, and there must not be — a coordinator is an attendee who
// happens to have colleagues.
//
// The permission IS the query. group-registration.js scopes every read and
// write with `id = $leader OR group_leader_id = $leader`, so a member id
// guessed from another delegation or another event touches zero rows and
// answers 404. There is no "may I edit this person" rule to remember, the same
// call routes/networking.js makes about connections.
//
// A member who opens their own link sees a party of one — themselves — and can
// fix their own name and phone. That is not a special case in the code and it
// should not become one: the clause that gives a coordinator their colleagues
// gives everyone themselves.

import express from 'express';
import { attendeeViewer, hasCredential } from '../attendee-auth.js';
import { resolveEvent } from '../auth.js';
import { loadParty, updateMember, addMember } from '../group-registration.js';
import { sendTicketEmail, logEmail, sendRegistrationStatusEmail } from '../email-templates.js';
import { fireWebhooks, registrantPayload } from '../webhooks.js';
import { eventOrigin } from '../lib/deployment.js';

// Where a coordinator manages their party. Through eventOrigin() like every
// other public URL here, so staging sends a staging link — a literal
// evenclo.com would be a staging email walking a real client into production.
//
// Deliberately NOT appLink(): that hop hands the destination to the attendee
// app, and the app has no group screen. A link that opens an installed app on
// a page it does not have is worse than a link that opens the web.
export function groupLinkFor(event, qrCode, lang) {
  return eventOrigin(event, '/group') + '?t=' + encodeURIComponent(qrCode) + (lang === 'ar' ? '&lang=ar' : '');
}

export default function groupRoutes(pool) {
  const router = express.Router();
  const withEvent = resolveEvent(pool);

  // "Who is on my booking." A stranger with no credential gets 401 rather than
  // an empty list, because an empty list reads as "your group is gone".
  async function viewerOr401(req, res) {
    const viewer = await attendeeViewer(pool, req.event, req);
    if (viewer) return viewer;
    res.status(401).json({
      error: hasCredential(req)
        ? 'That link is no longer valid. Ask the organizer to resend it.'
        : 'Open this from the link in your confirmation email.',
    });
    return null;
  }

  router.get('/group', withEvent, async (req, res, next) => {
    try {
      const viewer = await viewerOr401(req, res); if (!viewer) return;
      const members = await loadParty(pool, req.event, viewer.id);
      res.json({
        event: { title: req.event.title, slug: req.event.slug },
        members,
        // False for a member opening their own link, and for anybody who
        // registered alone. The page uses it for wording only — every rule that
        // matters is in the WHERE clause, not here.
        is_leader: members.length > 1,
      });
    } catch (e) { next(e); }
  });

  // Fix a name, correct an address, or hand a seat to the colleague who is
  // actually coming. Status, attendee type and ticket are deliberately not
  // editable — see group-registration.js#updateMember.
  router.patch('/group/:id', withEvent, async (req, res, next) => {
    try {
      const viewer = await viewerOr401(req, res); if (!viewer) return;
      const r = await updateMember(pool, req.event, viewer.id, req.params.id, req.body || {});
      if (r.error) return res.status(r.code || 400).json({ error: r.error });
      res.json(r.member);
    } catch (e) { next(e); }
  });

  // Add a colleague to a free booking (group-registration.js#addMember). They
  // get their own ticket at their own address, as at registration.
  router.post('/group', withEvent, async (req, res, next) => {
    try {
      const viewer = await viewerOr401(req, res); if (!viewer) return;
      const r = await addMember(pool, req.event, viewer.id, req.body || {});
      if (r.error) return res.status(r.code || 400).json({ error: r.error });
      const m = r.member;
      res.status(201).json({ id: m.id, full_name: m.full_name, email: m.email, phone: m.phone, status: m.status, qr_code: m.qr_code });
      fireWebhooks(pool, req.event.id, 'registration.created', { registrant: registrantPayload(m), source: 'group' });
      if (m.status === 'confirmed') {
        const sent = await sendTicketEmail(pool, req.event, m);
        await logEmail(pool, req.event.id, m.id, 'confirmation', `Your ticket for ${req.event.title}`, sent);
      } else {
        await sendRegistrationStatusEmail(pool, req.event, m, m.status);
      }
    } catch (e) { if (res.headersSent) console.error('group add email', e.message); else next(e); }
  });

  return router;
}
