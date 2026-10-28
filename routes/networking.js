// routes/networking.js
// The attendee's networking surface: who to meet, who is here, and the threads
// with the people they have connected to. Mounted at /api, event-subdomain only.
//
// Identity is attendee-auth.js#attendeeViewer — the `?t=` personal link or the
// app's Bearer session, the same pair every other attendee route accepts. There
// is no second credential here.
//
// Two rules this file exists to keep in one place:
//
//   1. The delegate list is the most valuable thing an event holds. Nothing
//      below lists a person unless the ORGANIZER switched networking on AND
//      that person has not opted out. Both, every time, on every route.
//   2. A connection is the authorisation for a thread. There is no "may I
//      message this person" check anywhere else, because there is no thread
//      without an accepted connection row.

import express from 'express';
import { resolveEvent } from '../auth.js';
import { attendeeViewer } from '../attendee-auth.js';
import { rateLimitMiddleware } from '../bot-protection.js';
import { perPerson } from '../rate-keys.js';   // per person, not per hall wifi
import { t } from '../i18n.js';
import { loadDirectory, meetingSettings } from '../meetings.js';
import { weightsFor, rankCandidates, loadSignals } from '../matchmaking.js';
import { rerank, rerankEnabled, withProfiles, viewerProfileText, MAX_RERANK } from '../match-ranker.js';
import { loadBoard, ACTIONS } from '../leaderboard.js';
import { steerPeople } from '../steering-feed.js';
import { pushToParty } from '../push.js';
import { sendConnectionRequest } from '../networking-emails.js';

const MSG_MAX = 2000;

export default function networkingRoutes(pool) {
  const router = express.Router();
  const withEvent = resolveEvent(pool);
  // Sending is the abuse vector — it puts text in a stranger's inbox — so it is
  // the tight one. Requesting is rarer still.
  const msgLimiter = rateLimitMiddleware(pool, { name: 'net_msg', limit: 120, windowSec: 600, keyFn: perPerson });
  const reqLimiter = rateLimitMiddleware(pool, { name: 'net_connect', limit: 40, windowSec: 600, keyFn: perPerson });

  // Every route starts here. Returns null for "not signed in", and 404s the
  // whole feature when the organizer has not switched it on — a disabled
  // feature must not answer differently for a real and a fake credential.
  async function gate(req, res) {
    if (!req.event.networking_enabled) {
      res.status(404).json({ error: t(req.lang, 'Networking is not switched on for this event.') });
      return null;
    }
    const viewer = await attendeeViewer(pool, req.event, req);
    if (!viewer) {
      res.status(401).json({ error: t(req.lang, 'That link is not valid for this event.') });
      return null;
    }
    return viewer;
  }

  // A person is listable when the organizer allows it and they have not opted
  // out. Written once, used by every listing query below.
  const LISTABLE = `r.event_id = $1 AND r.status = 'confirmed'
                    AND r.exhibitor_id IS NULL AND NOT r.networking_opt_out`;

  const publicPerson = (r) => ({
    id: r.id, name: r.full_name, headline: r.headline || null,
    photo_url: r.photo_url || null, attendee_type: r.attendee_type || null,
    interests: r.interests || [],
  });

  // Nothing below awaits these, and neither throws: a push outage or a bounced
  // address must not fail the connection or lose the message. Same rule
  // webhooks.js#fireWebhooks follows.
  //
  // A request gets push AND email, because it is capped at one per pair for all
  // time and is the thing that brings someone back to the app. A message gets
  // push only — an email per message is how this becomes a reason to mute the
  // event.
  function notifyRequest(event, toId, from) {
    pool.query(
      `SELECT id, full_name, email, qr_code, lang FROM registrants WHERE id = $1`, [toId])
      .then(({ rows }) => {
        const to = rows[0];
        if (!to) return;
        pushToParty(pool, { registrantIds: [to.id] }, {
          title: 'Someone wants to connect',
          body: from.name,
          data: { type: 'connection', event_id: String(event.id) },
        }).catch(e => console.error('connection push', e.message));
        if (!to.email) return;
        return sendConnectionRequest({
          pool, event, to: { email: to.email, name: to.full_name, qr_code: to.qr_code, lang: to.lang },
          fromName: from.name, fromHeadline: from.headline, note: from.note,
        });
      })
      .catch(e => console.error('connection notify', e.message));
  }

  function notifyMessage(event, toId, fromName, body) {
    pushToParty(pool, { registrantIds: [toId] }, {
      title: fromName,
      // A phone banner has room for about six words; the thread has the rest.
      body: body.length > 90 ? body.slice(0, 89) + '…' : body,
      data: { type: 'connection_message', event_id: String(event.id) },
    }).catch(e => console.error('message push', e.message));
  }

  // ── my own profile ──────────────────────────────────────
  router.get('/networking/me', withEvent, async (req, res, next) => {
    try {
      const viewer = await gate(req, res); if (!viewer) return;
      const me = (await pool.query(
        `SELECT id, full_name, headline, photo_url, networking_opt_out, activity_visible FROM registrants WHERE id = $1`,
        [viewer.id])).rows[0];
      const mine = (await pool.query(
        `SELECT interest_id FROM registrant_interests WHERE registrant_id = $1`, [viewer.id])).rows;
      const catalogue = (await pool.query(
        `SELECT id, label FROM event_interests WHERE event_id = $1 AND active ORDER BY sort_order, label`,
        [req.event.id])).rows;
      res.json({
        me: { id: me.id, name: me.full_name, headline: me.headline, photo_url: me.photo_url,
              opted_out: me.networking_opt_out, activity_visible: me.activity_visible },
        interests: mine.map(r => r.interest_id),
        catalogue,
      });
    } catch (e) { next(e); }
  });

  router.patch('/networking/me', withEvent, async (req, res, next) => {
    try {
      const viewer = await gate(req, res); if (!viewer) return;
      const b = req.body || {};
      if ('headline' in b || 'opted_out' in b || 'activity_visible' in b) {
        const sets = [], vals = [];
        if ('headline' in b) { vals.push(String(b.headline || '').trim().slice(0, 140) || null); sets.push(`headline = $${vals.length}`); }
        if ('opted_out' in b) { vals.push(!!b.opted_out); sets.push(`networking_opt_out = $${vals.length}`); }
        // Whether people suggested to others show what this person is attending
        // or which stand they are at (steering, People for you). On by default.
        if ('activity_visible' in b) { vals.push(!!b.activity_visible); sets.push(`activity_visible = $${vals.length}`); }
        vals.push(viewer.id);
        await pool.query(`UPDATE registrants SET ${sets.join(', ')} WHERE id = $${vals.length}`, vals);
      }
      // Interests are replaced wholesale, and only from this event's own
      // vocabulary — an id from another event silently drops rather than
      // becoming a cross-event join nobody meant to make.
      //
      // This is also how a guessed tag (070) gets corrected: the picker shows
      // guesses ticked like anything else, so saving turns the ones they kept
      // into their own picks and deletes the ones they unticked. That is the
      // right outcome — a person who read the list and pressed save has stated
      // an intent, and the tagger must stop second-guessing them from here on.
      if (Array.isArray(b.interests)) {
        const valid = (await pool.query(
          `SELECT id FROM event_interests WHERE event_id = $1 AND active AND id = ANY($2::uuid[])`,
          [req.event.id, b.interests.filter(x => typeof x === 'string')])).rows.map(r => r.id);
        await pool.query(`DELETE FROM registrant_interests WHERE registrant_id = $1`, [viewer.id]);
        for (const id of valid) {
          await pool.query(
            `INSERT INTO registrant_interests (registrant_id, interest_id) VALUES ($1,$2)
             ON CONFLICT DO NOTHING`, [viewer.id, id]);
        }
      }
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // ── who you should meet ─────────────────────────────────
  // The payload is a meetings directory with `score` and `reasons` added and
  // the order changed. That is the whole design: the client renders it with
  // the card it already has, and the button on a suggestion is Book.
  // Only the ?ai=1 pass costs money, so only it is limited. Everything here is
  // already behind a real registrant of this event; this stops one of them
  // holding the button down.
  const aiLimiter = rateLimitMiddleware(pool, { name: 'match_rerank', limit: 40, windowSec: 3600, keyFn: perPerson });
  const limitAiOnly = (req, res, next) => (req.query.ai === '1' ? aiLimiter(req, res, next) : next());

  router.get('/networking/suggestions', withEvent, limitAiOnly, async (req, res, next) => {
    try {
      const viewer = await gate(req, res); if (!viewer) return;
      const s = meetingSettings(req.event);
      const party = { kind: 'attendee', id: viewer.id };

      const [directory, signals, meMore] = await Promise.all([
        loadDirectory(pool, req.event, party, { withSlots: true }),
        loadSignals(pool, req.event),
        pool.query(
          `SELECT r.attendee_type_id, r.full_name, r.headline, t.name AS attendee_type
             FROM registrants r
             LEFT JOIN event_attendee_types t ON t.id = r.attendee_type_id
            WHERE r.id = $1`, [viewer.id]),
      ]);

      // Already in the diary, already connected, or already asked: none of
      // these is an answer to "who should I meet".
      const exclude = new Set();
      const met = (await pool.query(
        `SELECT to_registrant_id, to_exhibitor_id, from_registrant_id, from_exhibitor_id
           FROM meetings WHERE event_id = $1 AND status <> 'cancelled'
            AND (from_registrant_id = $2 OR to_registrant_id = $2)`, [req.event.id, viewer.id])).rows;
      for (const m of met) {
        if (m.to_exhibitor_id)   exclude.add(`exhibitor:${m.to_exhibitor_id}`);
        if (m.from_exhibitor_id) exclude.add(`exhibitor:${m.from_exhibitor_id}`);
        if (m.to_registrant_id && String(m.to_registrant_id) !== String(viewer.id)) exclude.add(`attendee:${m.to_registrant_id}`);
        if (m.from_registrant_id && String(m.from_registrant_id) !== String(viewer.id)) exclude.add(`attendee:${m.from_registrant_id}`);
      }
      const conns = (await pool.query(
        `SELECT from_registrant_id, to_registrant_id, status FROM connections
          WHERE event_id = $1 AND status <> 'declined'
            AND (from_registrant_id = $2 OR to_registrant_id = $2)`, [req.event.id, viewer.id])).rows;
      for (const c of conns) {
        const other = String(c.from_registrant_id) === String(viewer.id) ? c.to_registrant_id : c.from_registrant_id;
        exclude.add(`attendee:${other}`);
      }
      // "Not for me", pressed on an earlier suggestion.
      const dismissed = (await pool.query(
        `SELECT target_kind, target_id FROM networking_dismissals
          WHERE event_id = $1 AND registrant_id = $2`, [req.event.id, viewer.id])).rows;
      for (const d of dismissed) exclude.add(`${d.target_kind}:${d.target_id}`);

      // Hidden people stay hidden here too. loadDirectory only honours
      // meetings_opt_out — networking_opt_out is this feature's own consent and
      // has to be applied on top.
      const hidden = new Set((await pool.query(
        `SELECT id FROM registrants WHERE event_id = $1 AND networking_opt_out`, [req.event.id]))
        .rows.map(r => String(r.id)));

      const me = {
        ...signals.forParty('attendee', viewer.id),
        attendeeTypeId: meMore.rows[0]?.attendee_type_id || null,
      };
      const candidates = directory
        .filter(c => !(c.kind === 'attendee' && hidden.has(String(c.id))))
        .map(c => ({ ...c, ...signals.forParty(c.kind, c.id) }));

      const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 20));
      const ranked = rankCandidates(me, candidates, { weights: weightsFor(req.event), exclude, limit });
      // Steering may lift people from beyond the top `limit` (anyone with a
      // reason), and the viewer's own ties, whom suggestions leave out.
      const steerWith = async (list) => {
        if (!req.event.steering_enabled) return list;
        const similar = rankCandidates(me, candidates, { weights: weightsFor(req.event), exclude, limit: 2000 });
        const connected = new Set(conns.filter(c => c.status === 'accepted')
          .map(c => String(String(c.from_registrant_id) === String(viewer.id) ? c.to_registrant_id : c.from_registrant_id)));
        const { rows: party } = await pool.query(
          `SELECT r.id::text AS id FROM registrants r JOIN registrants me ON me.id = $2 AND me.event_id = $1
            WHERE r.event_id = $1 AND r.id <> me.id AND coalesce(r.group_leader_id, r.id) = coalesce(me.group_leader_id, me.id)`,
          [req.event.id, viewer.id]);
        const delegation = new Set(party.map(r => r.id));
        const ties = candidates.filter(c => c.kind === 'attendee' && (connected.has(String(c.id)) || delegation.has(String(c.id))))
          .map(c => ({ row: { ...c, reasons: [] }, tie: connected.has(String(c.id)) ? 'connection' : 'delegation' }));
        return steerPeople(pool, req.event, viewer, list, { similar, ties });
      };

      // ?ai=1 is the SECOND call the page makes: it has already painted the
      // rule order and is asking whether the model would put them in a better
      // one. Never the first — a suggestions tab that waits on a model is a
      // suggestions tab nobody sees.
      //
      // The model only ever permutes `ranked`, so everything above this line —
      // the opt-outs, the exclude set, "no reason is not a recommendation" —
      // still decides who is in the list. See match-ranker.js.
      if (req.query.ai === '1' && rerankEnabled(req.event)) {
        const meRow = meMore.rows[0] || {};
        const top = await withProfiles(pool, req.event, ranked.slice(0, MAX_RERANK));
        const ordered = await rerank(
          viewerProfileText({
            name: meRow.full_name, headline: meRow.headline, attendee_type: meRow.attendee_type,
            interests: (me.interests || []).map(i => signals.labels[i]).filter(Boolean),
          }),
          top);
        return res.json({ suggestions: await steerWith([...ordered, ...ranked.slice(MAX_RERANK)]), slot_minutes: s.slot_minutes, ai: true });
      }

      // `ai` tells the page whether asking again is worth a round trip, so a
      // switched-off event makes exactly one call instead of two.
      // Steering only re-orders this list and adds what a person is doing
      // (steering-feed.js#steerPeople); who is in it is decided above.
      res.json({ suggestions: await steerWith(ranked), slot_minutes: s.slot_minutes, ai: rerankEnabled(req.event) ? false : null });
    } catch (e) { next(e); }
  });

  // Skip a suggestion. Recorded for the suggestions query and nothing else —
  // the other party is never told and no listing reads it. Any (kind, id) is
  // accepted without a lookup: a row naming nobody excludes nobody, and
  // answering differently for a real id would say who is here.
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const dismissTarget = (b) => {
    const kind = String(b?.kind || ''), id = String(b?.id || '');
    return (kind === 'attendee' || kind === 'exhibitor') && UUID.test(id) ? { kind, id } : null;
  };

  router.post('/networking/suggestions/dismiss', withEvent, reqLimiter, async (req, res, next) => {
    try {
      const viewer = await gate(req, res); if (!viewer) return;
      const tgt = dismissTarget(req.body);
      if (!tgt) return res.status(400).json({ error: t(req.lang, 'Pick someone to connect with.') });
      await pool.query(
        `INSERT INTO networking_dismissals (event_id, registrant_id, target_kind, target_id)
         VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
        [req.event.id, viewer.id, tgt.kind, tgt.id]);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // Undo, for the toast that follows a swipe.
  router.delete('/networking/suggestions/dismiss', withEvent, async (req, res, next) => {
    try {
      const viewer = await gate(req, res); if (!viewer) return;
      const tgt = dismissTarget(req.body);
      if (!tgt) return res.status(400).json({ error: t(req.lang, 'Pick someone to connect with.') });
      await pool.query(
        `DELETE FROM networking_dismissals
          WHERE registrant_id = $1 AND target_kind = $2 AND target_id = $3`,
        [viewer.id, tgt.kind, tgt.id]);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // ── the people directory ────────────────────────────────
  router.get('/networking/people', withEvent, async (req, res, next) => {
    try {
      const viewer = await gate(req, res); if (!viewer) return;
      const q = String(req.query.q || '').trim();
      const params = [req.event.id, viewer.id];
      let where = `${LISTABLE} AND r.id <> $2`;
      if (q) { params.push(`%${q}%`); where += ` AND (r.full_name ILIKE $${params.length} OR r.headline ILIKE $${params.length})`; }
      const { rows } = await pool.query(
        `SELECT r.id, r.full_name, r.headline, r.photo_url, at.name AS attendee_type,
                COALESCE((SELECT json_agg(ei.label ORDER BY ei.sort_order)
                            FROM registrant_interests ri
                            JOIN event_interests ei ON ei.id = ri.interest_id
                           WHERE ri.registrant_id = r.id), '[]'::json) AS interests
           FROM registrants r
           LEFT JOIN event_attendee_types at ON at.id = r.attendee_type_id
          WHERE ${where}
          ORDER BY r.full_name LIMIT 100`, params);
      res.json({ people: rows.map(publicPerson) });
    } catch (e) { next(e); }
  });

  // ── connections ─────────────────────────────────────────
  router.get('/networking/connections', withEvent, async (req, res, next) => {
    try {
      const viewer = await gate(req, res); if (!viewer) return;
      const { rows } = await pool.query(
        `SELECT c.id, c.status, c.note, c.created_at, c.last_message_at,
                c.from_registrant_id = $2 AS outgoing,
                o.id AS other_id, o.full_name AS other_name, o.headline AS other_headline,
                o.photo_url AS other_photo,
                (SELECT count(*)::int FROM connection_messages m WHERE m.connection_id = c.id) AS messages
           FROM connections c
           JOIN registrants o
             ON o.id = CASE WHEN c.from_registrant_id = $2 THEN c.to_registrant_id ELSE c.from_registrant_id END
          WHERE c.event_id = $1 AND (c.from_registrant_id = $2 OR c.to_registrant_id = $2)
          ORDER BY COALESCE(c.last_message_at, c.created_at) DESC`,
        [req.event.id, viewer.id]);
      res.json({ connections: rows });
    } catch (e) { next(e); }
  });

  router.post('/networking/connections', withEvent, reqLimiter, async (req, res, next) => {
    try {
      const viewer = await gate(req, res); if (!viewer) return;
      const to = String(req.body?.registrant_id || '');
      // Or the badge that was just scanned. Two people standing together
      // pointing a phone at a badge is the oldest gesture at a conference, and
      // it should land in the SAME connections table as tapping someone in the
      // directory — not a second "contacts" store that exports a different
      // answer to the same question.
      const qr = String(req.body?.qr_code || '').trim();
      const note = String(req.body?.note || '').trim().slice(0, 300) || null;
      if (!to && !qr) return res.status(400).json({ error: t(req.lang, 'Pick someone to connect with.') });
      if (to && to === String(viewer.id)) return res.status(400).json({ error: t(req.lang, 'Pick someone to connect with.') });

      // Listable, at this event, not opted out. Same message for "no such
      // person" and "hidden" — the difference would leak who is here.
      //
      // The scan path goes through the SAME fence deliberately: holding
      // somebody's badge must not override their networking_opt_out, or the
      // consent means nothing to anyone standing next to you.
      const target = qr
        ? (await pool.query(
            `SELECT r.id FROM registrants r WHERE ${LISTABLE} AND r.qr_code = $2`, [req.event.id, qr])).rows[0]
        : (await pool.query(
            `SELECT r.id FROM registrants r WHERE ${LISTABLE} AND r.id = $2`, [req.event.id, to])).rows[0];
      if (target && String(target.id) === String(viewer.id)) {
        return res.status(400).json({ error: t(req.lang, 'That is your own badge.') });
      }
      if (!target) return res.status(404).json({ error: t(req.lang, 'That person is not available to connect with.') });

      // The pair index does the deduping, whichever way round it was asked.
      const { rows } = await pool.query(
        `INSERT INTO connections (event_id, from_registrant_id, to_registrant_id, note)
         VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING
         RETURNING id, status, created_at`,
        [req.event.id, viewer.id, target.id, note]);
      if (!rows.length) return res.status(409).json({ error: t(req.lang, 'You are already connected, or a request is waiting.') });

      const me = (await pool.query(
        `SELECT full_name, headline FROM registrants WHERE id = $1`, [viewer.id])).rows[0] || {};
      notifyRequest(req.event, target.id, { name: me.full_name, headline: me.headline, note });

      res.status(201).json(rows[0]);
    } catch (e) { next(e); }
  });

  // Accept or decline. Only the person who was ASKED may answer — the requester
  // accepting their own request is the obvious hole here.
  router.patch('/networking/connections/:id', withEvent, async (req, res, next) => {
    try {
      const viewer = await gate(req, res); if (!viewer) return;
      const action = req.body?.action;
      if (!['accept', 'decline'].includes(action)) return res.status(400).json({ error: 'action must be accept or decline' });
      const { rows } = await pool.query(
        `UPDATE connections SET status = $3, responded_at = now()
          WHERE id = $1 AND to_registrant_id = $2 AND status = 'pending'
        RETURNING id, status`,
        [req.params.id, viewer.id, action === 'accept' ? 'accepted' : 'declined']);
      if (!rows.length) return res.status(404).json({ error: t(req.lang, 'Nothing to answer.') });
      res.json(rows[0]);
    } catch (e) { next(e); }
  });

  // ── chat ────────────────────────────────────────────────
  // One helper resolves the thread AND the permission, so no handler can read a
  // thread it did not prove it belongs to.
  async function myThread(eventId, connectionId, viewerId) {
    return (await pool.query(
      `SELECT id, from_registrant_id, to_registrant_id FROM connections
        WHERE id = $1 AND event_id = $2 AND status = 'accepted'
          AND (from_registrant_id = $3 OR to_registrant_id = $3)`,
      [connectionId, eventId, viewerId])).rows[0] || null;
  }

  router.get('/networking/connections/:id/messages', withEvent, async (req, res, next) => {
    try {
      const viewer = await gate(req, res); if (!viewer) return;
      const thread = await myThread(req.event.id, req.params.id, viewer.id);
      if (!thread) return res.status(404).json({ error: t(req.lang, 'No such conversation.') });
      const { rows } = await pool.query(
        `SELECT id, sender_id, body, created_at FROM connection_messages
          WHERE connection_id = $1 ORDER BY created_at LIMIT 500`, [thread.id]);
      res.json({ messages: rows.map(m => ({ ...m, mine: String(m.sender_id) === String(viewer.id) })) });
    } catch (e) { next(e); }
  });

  router.post('/networking/connections/:id/messages', withEvent, msgLimiter, async (req, res, next) => {
    try {
      const viewer = await gate(req, res); if (!viewer) return;
      const thread = await myThread(req.event.id, req.params.id, viewer.id);
      if (!thread) return res.status(404).json({ error: t(req.lang, 'No such conversation.') });
      const body = String(req.body?.body || '').trim().slice(0, MSG_MAX);
      if (!body) return res.status(400).json({ error: t(req.lang, 'Write something first.') });
      const { rows } = await pool.query(
        `INSERT INTO connection_messages (connection_id, sender_id, body)
         VALUES ($1,$2,$3) RETURNING id, body, created_at`, [thread.id, viewer.id, body]);
      // Denormalised so the connection list can sort by activity without
      // touching the messages table on every poll.
      await pool.query(`UPDATE connections SET last_message_at = now() WHERE id = $1`, [thread.id]);

      const other = String(thread.from_registrant_id) === String(viewer.id)
        ? thread.to_registrant_id : thread.from_registrant_id;
      const me = (await pool.query(`SELECT full_name FROM registrants WHERE id = $1`, [viewer.id])).rows[0];
      notifyMessage(req.event, other, (me && me.full_name) || 'New message', body);

      res.status(201).json({ ...rows[0], mine: true });
    } catch (e) { next(e); }
  });

  // ── the leaderboard ─────────────────────────────────────
  // Its own switch, not networking's: an organizer may well want a delegate
  // directory without turning the event into a competition, and the reverse.
  // It respects networking_opt_out either way — a published list of names in
  // rank order is not something someone hidden from the directory opted into.
  router.get('/leaderboard', withEvent, async (req, res, next) => {
    try {
      if (!req.event.gamification_enabled) {
        return res.status(404).json({ error: t(req.lang, 'There is no leaderboard at this event.') });
      }
      const viewer = await attendeeViewer(pool, req.event, req);
      if (!viewer) return res.status(401).json({ error: t(req.lang, 'That link is not valid for this event.') });
      const { board, total_players, ranked, points, teams, teamOf } = await loadBoard(pool, req.event, { limit: 25 });
      // "Where am I" is the only question most people open this to answer, and
      // it is computed against the whole field rather than the visible board.
      const me = ranked.find(r => String(r.id) === String(viewer.id)) || null;
      res.json({
        board, total_players, points,
        // The names for the keys in `counts`/`breakdown`, so the app labels a
        // score from the same list the scorer counts rather than keeping its
        // own copy — a copy is how "3 × " with a blank after it ships.
        actions: ACTIONS.map(a => ({ key: a.key, label: t(req.lang, a.label) })),
        me: me ? { place: me.place, score: me.score, counts: me.counts, breakdown: me.breakdown } : null,
        // Delegations (steering P5): the top ten, and your own wherever it is.
        teams: teams.slice(0, 10), teams_total: teams.length,
        my_team: teams.find(x => x.id === teamOf.get(String(viewer.id))) || null,
      });
    } catch (e) { next(e); }
  });

  return router;
}
