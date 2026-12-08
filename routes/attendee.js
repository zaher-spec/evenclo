// routes/attendee.js — the attendee's own record, and the detail behind one
// session. Public, mounted at /api, event-subdomain only.
//
// What the mobile app needs that nothing else returns:
//
//   GET   /api/app/bootstrap   the event, its theme, which features it has
//   GET   /api/me              who I am, my ticket, my QR, my seat, my order
//   PATCH /api/me              the parts of that I'm allowed to change
//   POST  /api/me/photo        my face, for the badge and meeting requests
//   POST  /api/me/signout-all  lost phone
//   GET   /api/sessions/:id    the full session: speakers with bios, handouts
//   GET   /api/directory       who is exhibiting
//
// /api/me is the ONE attendee endpoint that returns contact details, and it
// does so on purpose: attendeeViewer() deliberately selects nothing but id,
// name and qr_code precisely so that /agenda, /seating, /survey and /live can
// never leak a contact record, and the one screen that genuinely shows you your
// own email asks for it here instead.
//
// The session detail is here rather than in routes/agenda.js only because
// loadAgenda's list query flattens speakers to a comma-joined string and drops
// handouts entirely — a list needs a line, a detail screen needs the rows.

import express from 'express';
import multer from 'multer';
import { resolveEvent } from '../auth.js';
import { attendeeViewer, readAttendeeToken } from '../attendee-auth.js';
import { rateLimitMiddleware } from '../bot-protection.js';
import { perPerson, perSession } from '../rate-keys.js';   // per person, not per hall wifi
import { uploadEventImage, validateImageFile } from '../image-upload.js';
import { safeTz } from '../tz.js';
import { t } from '../i18n.js';
import { eventOrigin } from '../lib/deployment.js';
import { resolveModules } from '../app-modules.js';
import { effectiveHome, effectiveDock, resolveHome, resolveDock, legacyRails } from '../app-home.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// What an attendee may change about themselves from the app, and how each is
// cleaned. Everything NOT here is deliberate: `full_name` and `email` are what
// the badge was printed from and what the ticket is addressed to — those go
// through the organizer, who can see the consequences.
const EDITABLE = {
  phone:                v => { const s = String(v ?? '').trim(); return s ? s.slice(0, 40) : null; },
  lang:                 v => (v === 'ar' ? 'ar' : 'en'),
  whatsapp_opt_in:      v => !!v,
  // Consent, so it belongs to the person giving it, not to the booth.
  lead_opt_out:         v => !!v,
  meetings_opt_out:     v => !!v,
  meeting_slot_minutes: v => {
    if (v === null || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) && n >= 5 && n <= 480 ? Math.round(n) : undefined;   // undefined = reject
  },
};

// Everything one attendee may see about themselves. Nothing here crosses to
// another registrant: every query is keyed on the resolved viewer's id and the
// event in scope.
// What this person answered on the registration form, and which of those
// answers is theirs to change. Built-in fields (`field_key` is set: full_name,
// email, phone) are excluded — they are registrants columns, they already come
// back above, and two editable copies of an email address is a bug waiting for
// a support ticket.
//
// `editable` is for drawing a lock icon and disabling an input. It is NOT the
// check: PATCH /me/responses re-reads attendee_editable from the database for
// every field_id it is handed, because a flag that arrived from the server is
// still a flag the client can send back changed.
// A member of a group booking never saw the form: the coordinator typed their
// name and address. So they may also give a FIRST answer to any question left
// blank for them (ROADMAP item 2), once; after that only the fields the
// organizer opened up stay editable. Not for uploads, IDs, or fields that are
// not a question.
export const MEMBER_FIRST_ANSWER_SQL = (r, f, rr) =>
  `(${r}.group_leader_id IS NOT NULL AND ${rr}.value IS NULL
    AND ${f}.field_type NOT IN ('file','national_id','heading','hidden','meetings','matrix','consent'))`;

export async function loadResponses(pool, event, registrantId) {
  const { rows } = await pool.query(
    `SELECT f.id AS field_id, f.label, f.field_type, f.options, f.helper_text,
            f.required, (f.attendee_editable OR ${MEMBER_FIRST_ANSWER_SQL('r', 'f', 'rr')}) AS editable, rr.value
       FROM event_registration_fields f
       JOIN registrants r ON r.id = $2 AND r.event_id = f.event_id
       LEFT JOIN registration_responses rr ON rr.field_id = f.id AND rr.registrant_id = r.id
      WHERE f.event_id = $1
        AND f.field_key IS NULL
        AND (f.attendee_type_ids IS NULL
             OR cardinality(f.attendee_type_ids) = 0
             OR r.attendee_type_id::text = ANY (f.attendee_type_ids::text[]))
      ORDER BY f.sort_order`, [event.id, registrantId]);
  return rows;
}

export async function loadMe(pool, event, viewer) {
  const [me, seat, order, responses] = await Promise.all([
    pool.query(
      `SELECT r.id, r.full_name, r.email, r.phone, r.status, r.qr_code, r.lang,
              r.checked_in_at, r.checked_out_at, r.registered_at, r.photo_url,
              r.meeting_slot_minutes, r.meetings_opt_out, r.whatsapp_opt_in,
              r.exhibitor_id, x.company_name AS exhibitor_name,
              ty.id AS attendee_type_id, ty.name AS attendee_type_name,
              tk.name AS ticket_name
         FROM registrants r
         LEFT JOIN event_attendee_types ty ON ty.id = r.attendee_type_id
         LEFT JOIN exhibitors x ON x.id = r.exhibitor_id
         LEFT JOIN tickets tk ON tk.id = r.ticket_id
        WHERE r.id = $1 AND r.event_id = $2`, [viewer.id, event.id]),
    pool.query(
      `SELECT sa.seat_no, g.label AS group_label, rm.name AS room_name
         FROM seating_assignments sa
         JOIN seating_groups g ON g.id = sa.group_id
         LEFT JOIN seating_rooms rm ON rm.id = g.room_id
        WHERE sa.registrant_id = $1 AND sa.event_id = $2 LIMIT 1`, [viewer.id, event.id]),
    // The receipt, not the payment record: no provider ids, no gateway
    // references, nothing an attendee has no use for and a support agent should
    // be reading from the dashboard instead.
    pool.query(
      `SELECT invoice_number, status, total, currency, created_at
         FROM orders WHERE registrant_id = $1 AND event_id = $2
        ORDER BY created_at DESC LIMIT 1`, [viewer.id, event.id]),
    loadResponses(pool, event, viewer.id),
  ]);
  if (!me.rows[0]) return null;
  const r = me.rows[0];

  return {
    registrant: {
      id: r.id, name: r.full_name, email: r.email, phone: r.phone,
      status: r.status, lang: r.lang, photo_url: r.photo_url,
      registered_at: r.registered_at,
      checked_in_at: r.checked_in_at, checked_out_at: r.checked_out_at,
      attendee_type: r.attendee_type_name, attendee_type_id: r.attendee_type_id,
      ticket_name: r.ticket_name,
      // The company, when this attendee is booth staff — the app draws a
      // different home screen for them, and meetings.js already resolves them
      // to their company's diary.
      exhibitor_id: r.exhibitor_id, exhibitor_name: r.exhibitor_name,
    },
    // The badge. qr_code is what /qr/:code.png renders and what the door
    // scans, so the app draws it locally rather than fetching an image it
    // cannot show with no signal.
    ticket: {
      qr_code: r.qr_code,
      qr_image_url: eventOrigin(event, `/qr/${encodeURIComponent(r.qr_code)}.png`),
      checked_in: !!r.checked_in_at,
    },
    seat: seat.rows[0] || null,
    order: order.rows[0] || null,
    responses,
    preferences: {
      meeting_slot_minutes: r.meeting_slot_minutes,
      meetings_opt_out: !!r.meetings_opt_out,
      whatsapp_opt_in: !!r.whatsapp_opt_in,
    },
  };
}

// One session, everything a detail screen shows. Public — the programme is
// public — with `saved` filled in when there is a viewer, the same rule
// loadAgenda follows.
export async function loadSession(pool, event, sessionId, viewer) {
  if (!UUID_RE.test(String(sessionId || ''))) return null;

  const session = (await pool.query(
    `SELECT s.id, s.title, s.description, s.starts_at, s.ends_at, s.room,
            s.session_type, s.capacity, s.qa_enabled, s.highlighted, s.image_url,
            t.name AS track_name, t.color_hex AS track_color,
            (SELECT COUNT(*) FROM session_bookmarks b WHERE b.session_id = s.id)::int AS saved_count,
            (s.qa_enabled OR EXISTS (
               SELECT 1 FROM surveys p
                WHERE p.session_id = s.id AND p.kind = 'poll' AND p.status = 'open')) AS live,
            ($3::uuid IS NOT NULL AND EXISTS (
               SELECT 1 FROM session_bookmarks b
                WHERE b.session_id = s.id AND b.registrant_id = $3)) AS saved
       FROM sessions s
       LEFT JOIN tracks t ON t.id = s.track_id AND t.hidden = false
      WHERE s.id = $1 AND s.event_id = $2 AND s.hidden = false`,
    [sessionId, event.id, viewer ? viewer.id : null])).rows[0];
  if (!session) return null;

  const [speakers, handouts] = await Promise.all([
    pool.query(
      `SELECT sp.id, sp.full_name, sp.title, sp.organization, sp.bio, sp.photo_url,
              ss.role
         FROM session_speakers ss JOIN speakers sp ON sp.id = ss.speaker_id
        WHERE ss.session_id = $1 AND sp.hidden = false
        ORDER BY ss.sort_order`, [session.id]),
    pool.query(
      `SELECT id, file_name, file_url, mime_type, size_bytes FROM session_handouts
        WHERE session_id = $1 ORDER BY sort_order, file_name`, [session.id]),
  ]);

  return { session, speakers: speakers.rows, handouts: handouts.rows };
}

// Who is exhibiting, for an attendee to browse. NOT meetings.js#loadDirectory,
// which answers a different question — that one lists who you may *book*, so it
// drops everyone with meetings_opt_out and applies the event's pairing rules. A
// sponsor who takes no meetings still belongs on the exhibitor list.
//
// Public, because it is the same information the floor plan and the sponsors
// section already publish. `notes` and every column about what they paid stay
// out; `links` and `handouts` are what the exhibitor wrote for visitors to read.
// `staff` is who an attendee will actually meet at the stand — name, face and
// what they do, nothing more. No email, no phone: the way to reach a booth is
// the meeting request, which meetings.js already routes to the company, and a
// public list of contact details is a scrape with a nicer name on it.
//
// One diary, not one per person: meetings.js#loadParty collapses every
// registrant with an exhibitor_id into their company, so a booth has exactly
// one availability set. The staff list says who is there; /api/meetings/slots
// says when the booth is free. Those are two different questions and this
// endpoint only answers the first.
export async function loadExhibitorDirectory(pool, event) {
  const { rows } = await pool.query(
    `SELECT x.id, x.company_name, x.logo_url, x.description, x.links, x.handouts,
            NOT x.meetings_opt_out AS meetings_open,
            COALESCE((SELECT jsonb_agg(DISTINCT jsonb_build_object('id', u.id, 'code', u.code, 'hall_id', u.hall_id))
                        FROM exhibitor_packages xp
                        JOIN event_booth_units u ON u.id = xp.event_booth_unit_id
                       WHERE xp.exhibitor_id = x.id AND xp.status <> 'cancelled'), '[]'::jsonb) AS booths,
            COALESCE((SELECT jsonb_agg(jsonb_build_object(
                               'id', r.id, 'name', r.full_name,
                               'role', ty.name, 'photo_url', r.photo_url) ORDER BY r.full_name)
                        FROM registrants r
                        LEFT JOIN event_attendee_types ty ON ty.id = r.attendee_type_id
                       WHERE r.exhibitor_id = x.id AND r.event_id = $1
                         AND r.status = 'confirmed'), '[]'::jsonb) AS staff,
            -- What they sell (migration 062). Rides along rather than being a
            -- second call: the app and the floor plan both open a stand and
            -- immediately want to know what is on it.
            COALESCE((SELECT jsonb_agg(jsonb_build_object(
                               'id', pr.id, 'name', pr.name, 'sku', pr.sku,
                               'description', pr.description, 'price', pr.price,
                               'currency', pr.currency, 'image_url', pr.image_url)
                             ORDER BY pr.sort_order, pr.created_at)
                        FROM exhibitor_products pr
                       WHERE pr.exhibitor_id = x.id AND pr.active), '[]'::jsonb) AS products
       FROM exhibitors x
      WHERE x.event_id = $1 AND x.status = 'active'
      ORDER BY x.company_name`, [event.id]);
  return { exhibitors: rows };
}

// Everyone speaking, for a speakers screen. Public, because the programme is
// public and every one of these names is already on GET /api/sessions/:id —
// this endpoint only saves the app fetching every session to build a list.
//
// `hidden` is the organizer's draft switch and it is honoured on both sides:
// a hidden speaker is absent, and a visible speaker's hidden sessions are not
// listed under them.
export async function loadSpeakers(pool, event) {
  const { rows } = await pool.query(
    `SELECT sp.id, sp.full_name, sp.title, sp.organization, sp.bio, sp.photo_url,
            COALESCE((SELECT jsonb_agg(jsonb_build_object(
                               'id', s.id, 'title', s.title,
                               'starts_at', s.starts_at, 'room', s.room) ORDER BY s.starts_at)
                        FROM session_speakers ss JOIN sessions s ON s.id = ss.session_id
                       WHERE ss.speaker_id = sp.id AND s.hidden = false), '[]'::jsonb) AS sessions
       FROM speakers sp
      WHERE sp.event_id = $1 AND sp.hidden = false
      ORDER BY sp.sort_order, sp.full_name`, [event.id]);
  return { speakers: rows };
}

// Everything the app needs before it can draw a single screen, in one call.
//
// PUBLIC, and it has to be: this is what paints the sign-in screen, so it is
// answered before anyone has a credential. Nothing here is secret — the event's
// name, dates, venue and colours are on the public landing page already.
//
// The feature flags are what stops the app shipping a tab that leads to an
// empty screen or a 404. They are derived, not configured: an event has an
// agenda tab because it has sessions, not because someone remembered to tick a
// box. `meetings` is the exception, and correctly so — that one IS a switch the
// organizer throws (`meetings_enabled`), and routes/meetings.js 404s on it.
export async function loadBootstrap(pool, event) {
  const f = (await pool.query(
    `SELECT EXISTS (SELECT 1 FROM sessions WHERE event_id = $1 AND hidden = false)      AS agenda,
            EXISTS (SELECT 1 FROM surveys  WHERE event_id = $1)                          AS surveys,
            EXISTS (SELECT 1 FROM seating_rooms WHERE event_id = $1)                     AS seating,
            EXISTS (SELECT 1 FROM exhibitors WHERE event_id = $1 AND status = 'active')  AS directory,
            EXISTS (SELECT 1 FROM event_booth_units WHERE event_id = $1)                 AS floorplan,
            EXISTS (SELECT 1 FROM venue_maps WHERE event_id = $1)                        AS venue,
            EXISTS (SELECT 1 FROM event_venues WHERE event_id = $1 AND package IS NOT NULL) AS venue_v2,
            EXISTS (SELECT 1 FROM speakers WHERE event_id = $1 AND hidden = false)        AS speakers,
            EXISTS (SELECT 1 FROM sponsors WHERE event_id = $1)                           AS sponsors,
            EXISTS (SELECT 1 FROM badge_templates
                     WHERE event_id = $1 AND kind = 'certificate' AND published)         AS certificates`,
    [event.id])).rows[0];

  // Two of the derived flags were lying. `seating` and `floorplan` are true as
  // soon as the ROWS exist, but GET /api/seating and GET /api/floorplan 404
  // unless the organizer has also published them (`seating_public`,
  // `floorplan_public` — migrations 032 and 026). A tab that opens onto a 404
  // is exactly what the derived-flags rule exists to prevent, so the switch is
  // part of the derivation.
  const seating = f.seating && !!event.seating_public;
  const floorplan = f.floorplan && !!event.floorplan_public;
  // The venue map (migration 081) has the same shape and the same trap: rows
  // exist as soon as somebody starts drawing, and GET /api/venue 404s until
  // `venue_map_public` is on.
  // A Venue Maps 2.0 package (091) is the same tab, reached with no 081 rows.
  // So is a published floor plan on its own: the app draws its halls as the
  // new map (/api/floorplan/package), the way the web's /floorplan does.
  const venue2 = (!!f.venue_v2 && !!event.venue_map_public) || floorplan;
  const venue = (!!f.venue && !!event.venue_map_public) || venue2;

  // The e-poster hall, asked separately because `submission_calls` arrives with
  // migration 066 and is not on every environment yet — a missing table has to
  // read as "no gallery" rather than as a 500 on the one endpoint that paints
  // the sign-in screen. `poster_gallery` is per CALL, so this is "does any call
  // at this event publish its posters".
  const posters = await pool.query(
    `SELECT EXISTS (SELECT 1 FROM submission_calls
                     WHERE event_id = $1 AND poster_gallery) AS on`, [event.id])
    .then(r => r.rows[0].on).catch(() => false);

  // The home screen's carousels, unlike the tabs, ARE configurable: an event
  // with 300 exhibitors may still not want an exhibitor rail on the first
  // screen. `!== false` rather than `!!` so an events row that predates
  // migration 043 reads as on, which is what the derived flag promised before
  // the column existed.
  // The points store (088). Derived, not configured: it exists where the
  // leaderboard it spends from is on AND somebody has put a perk on the shelf.
  // Adding a perk IS the decision to open the store, which is the house rule —
  // a flag comes from whether the data exists. The .catch mirrors `posters`
  // above: a server running ahead of its migration must not 500 the endpoint
  // that paints the sign-in screen.
  const storePerks = await pool.query(
    `SELECT EXISTS (SELECT 1 FROM perks WHERE event_id = $1 AND status = 'active') AS on`,
    [event.id]).then(r => r.rows[0].on).catch(() => false);

  // Activity queues at stands (089). Derived like everything else: the node
  // exists where a stand is actually running one, never because a box was
  // ticked. The .catch mirrors `posters` and `storePerks` — a server running
  // ahead of its migration must not 500 the sign-in screen.
  const activities = await pool.query(
    `SELECT EXISTS (SELECT 1 FROM exhibitor_activities
                     WHERE event_id = $1 AND status = 'active') AS on`,
    [event.id]).then(r => r.rows[0].on).catch(() => false);

  // Trivia (090). Derived like the rest: the tab exists once a question has
  // actually been asked, never because a box was ticked — a Trivia tab on an
  // event that has never sent one opens onto an empty screen. The .catch is the
  // same rule as `posters`, `storePerks` and `activities` above.
  const trivia = await pool.query(
    `SELECT EXISTS (SELECT 1 FROM trivia_questions
                     WHERE event_id = $1 AND sent_at IS NOT NULL) AS on`,
    [event.id]).then(r => r.rows[0].on).catch(() => false);

  // Treasure hunts (104). Derived the same way: the tab exists while a hunt
  // with tasks is open or about to be, never because one was created empty.
  const hunts = await pool.query(
    `SELECT EXISTS (SELECT 1 FROM hunts h WHERE h.event_id = $1 AND h.active AND h.ends_at > now()
                       AND EXISTS (SELECT 1 FROM hunt_tasks k WHERE k.hunt_id = h.id)) AS on`,
    [event.id]).then(r => r.rows[0].on).catch(() => false);

  // Competitions (120). The tab exists once one is live or finished.
  const competitions = await pool.query(
    `SELECT EXISTS (SELECT 1 FROM competitions WHERE event_id = $1 AND status <> 'draft') AS on`,
    [event.id]).then(r => r.rows[0].on).catch(() => false);


  // The DERIVED answer, before the organizer has been asked. `networking` and
  // `gamification` join it here: the app's launcher has always drawn those two
  // nodes and this payload never mentioned them, so they showed at every event
  // whether or not the switch was on.
  const derived = {
    agenda: f.agenda, surveys: f.surveys, seating, directory: f.directory,
    floorplan, venue, certificates: f.certificates, posters,
    speakers: f.speakers, sponsors: f.sponsors,
    meetings: !!event.meetings_enabled,
    networking: !!event.networking_enabled,
    gamification: !!event.gamification_enabled,
    photo_hub: !!event.photo_hub_enabled,
    store: !!event.gamification_enabled && storePerks,
    activities,
    trivia,
    hunts,
    competitions,
    announcements: true,
  };

  // What the organizer actually wants shown, and what they call it
  // (migration 077). One entry per tappable node, resolved in app-modules.js so
  // this route and app-settings.html cannot disagree about the rule — which is
  // that a switch may only ever narrow what the data supports.
  const modules = resolveModules(derived, event.app_modules);
  const homeWidgets = resolveHome(effectiveHome(event), derived, modules);
  // What builds older than the widget home read. Until an organizer saves a
  // layout, exactly the old app_show_* answer — the default layout carries no
  // exhibitors rail, and an unedited event must not lose one on an old phone.
  const rails = event.app_home && Array.isArray(event.app_home.widgets)
    ? legacyRails(homeWidgets)
    : { sessions: event.app_show_sessions !== false, speakers: event.app_show_speakers !== false,
        exhibitors: event.app_show_exhibitors !== false, sponsors: event.app_show_sponsors !== false };

  return {
    event: {
      id: event.id, slug: event.slug, title: event.title, description: event.description,
      starts_at: event.starts_at, ends_at: event.ends_at,
      // safeTz because every time the app formats comes back as an instant and
      // has to be drawn on the VENUE's clock — see tz.js. An event row with a
      // junk zone must not make the app render in the phone's.
      timezone: safeTz(event.timezone),
      venue_name: event.venue_name, venue_city: event.venue_city, venue_address: event.venue_address,
      logo_url: event.logo_url,
      // Shown once, after the attendee has picked which event they are here
      // for — the app cannot know whose brand to wear before that (migration
      // 078). Null is the normal case and means our own splash plays alone.
      splash_url: event.app_splash_url || null,
      // The desk (migration 079). Null is the normal case and the app draws
      // nothing — an event that never filled these in looks as it did.
      support_phone: event.support_phone || null,
      support_email: event.support_email || null,
      theme: {
        primary_color: event.primary_color, accent_color: event.accent_color,
        bg_color: event.bg_color, surface_color: event.surface_color,
        text_color: event.text_color, font_family: event.font_family,
      },
      locale: event.locale || 'en', rtl: !!event.rtl, arabic_enabled: event.arabic_enabled !== false,
    },
    // Still the derived flags, unchanged, because plenty of the app asks "does
    // this event HAVE meetings" rather than "is the tab showing" —
    // AgendaScreen fetches meetings to interleave them, MeScreen counts unanswered
    // surveys. `modules` below is the other question, and they are not the same
    // one: an organizer who hides the Feedback tab has not deleted the surveys.
    features: {
      ...derived,
      push: !!process.env.FCM_PROJECT_ID,
    },
    // Venue Maps 2.0 (091). v2 = there is a package to draw (a published venue,
    // or the published floor plan's halls), so the app draws the new map
    // instead of the 081 one. The other three are the organizer's
    // switches for things that collect or share something; each still needs
    // the attendee's own consent, which the app asks for separately.
    venue: {
      v2: venue2,
      analytics: !!event.venue_analytics_enabled,
      proximity: !!event.venue_proximity_enabled,
      sharing: !!event.venue_sharing_enabled,
      // Event mode's linked visit record (107). Event mode itself needs no
      // switch: it is the attendee's own, and positions never leave the phone
      // unless this or analytics is on.
      trails: !!event.venue_trails_enabled,
    },
    // Which nodes the app draws, and what each is called at THIS event. `label`
    // is null unless the organizer renamed it, so the app keeps its own
    // translated name — a custom label is one string and is shown as typed in
    // both languages, which is what an organizer who typed it expects.
    modules,
    // The home screen, as the organizer laid it out (app-home.js, migration
    // 100). `widgets` is the list in order with each tile's width and shape;
    // the phone places them with app-home.js#placeTiles, its own copy of the
    // file, after dropping whatever has nothing to show. `dock` is the five
    // slots of the bottom navigation. The four booleans are for builds older than the widget home; they are
    // derived from the same layout, so the two can never disagree. Separate
    // from `features`, which answers "does this tab lead anywhere" — a widget
    // can be off while the tab behind it stays open.
    home: {
      sessions:   f.agenda    && rails.sessions,
      speakers:   f.speakers  && rails.speakers,
      exhibitors: f.directory && rails.exhibitors,
      sponsors:   f.sponsors  && rails.sponsors,
      widgets: homeWidgets,
      dock: resolveDock(effectiveDock(event), modules),
    },
    // An APK in someone's hand cannot be told anything except here. `min` is the
    // version below which the app must refuse to run — the only lever there is
    // once a build with a broken assumption is in the wild.
    app: {
      min_version: process.env.APP_MIN_VERSION || '0.0.0',
      latest_version: process.env.APP_LATEST_VERSION || null,
      store_url_ios: process.env.APP_STORE_URL_IOS || null,
      store_url_android: process.env.APP_STORE_URL_ANDROID || null,
    },
  };
}

export default function attendeeRoutes(pool) {
  const router = express.Router();
  const withEvent = resolveEvent(pool);
  const uploadImage = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024 } });
  // The one endpoint here that answers in full to a stranger. Rate limited
  // because it is the whole exhibitor list — logos, links and booth codes — and
  // an unlimited public endpoint that returns a list is a scrape waiting to
  // happen. Loose enough that a phone paging through the hall never sees it.
  const directoryLimiter = rateLimitMiddleware(pool, { name: 'directory', limit: 120, windowSec: 600, keyFn: perSession });

  // ── app telemetry (migration 075) ───────────────────────────────────────
  // What the app is actually used for, so the organizer's analytics screen can
  // answer "how did the app do" as well as "how did the website do".
  //
  // Batched, and every failure is silent by design: telemetry that can make an
  // attendee's app show an error, or retry into a loop on a flat network, has
  // cost more than it is worth. The app drops a batch it cannot send.
  //
  // NAMES ARE CLAMPED, not free text. A slug list the app controls keeps this a
  // countable dimension rather than an open write channel into the database —
  // and it is what stops a future screen quietly logging a title, an email or a
  // search query into a table the organizer exports.
  const telemetryLimiter = rateLimitMiddleware(pool, { name: 'app_telemetry', limit: 60, windowSec: 600, keyFn: perPerson });
  const MAX_BATCH = 50;
  const SLUG = /^[a-z][a-z0-9_.]{0,39}$/;

  router.post('/app/telemetry', withEvent, telemetryLimiter, async (req, res, next) => {
    try {
      // A real attendee only. Anonymous app telemetry would be a public write
      // endpoint, and the number an organizer wants ("how many of MY attendees
      // opened it") is not answerable without knowing who.
      const viewer = await attendeeViewer(pool, req.event, req);
      if (!viewer) return res.status(401).json({ error: 'Not signed in' });

      const rows = Array.isArray(req.body?.events) ? req.body.events.slice(0, MAX_BATCH) : [];
      if (!rows.length) return res.json({ accepted: 0 });

      const values = [], params = [];
      for (const e of rows) {
        const kind = ['screen', 'action', 'error'].includes(e?.kind) ? e.kind : null;
        const name = typeof e?.name === 'string' ? e.name.trim().toLowerCase() : '';
        if (!kind || !SLUG.test(name)) continue;      // dropped, not 400: one bad row must not lose the batch
        const at = e.at && !isNaN(Date.parse(e.at)) ? new Date(e.at) : new Date();
        // Props are bounded hard. Anything larger is a screen trying to log
        // something it should not be logging.
        let props = null;
        try {
          const j = e.props && typeof e.props === 'object' ? JSON.stringify(e.props) : null;
          props = j && j.length <= 500 ? j : null;
        } catch { props = null; }
        const i = params.length;
        params.push(req.event.id, viewer.id, kind, name, props,
          String(e.platform || '').slice(0, 16) || null,
          String(e.app_version || '').slice(0, 16) || null, at);
        values.push(`($${i + 1},$${i + 2},'attendee',$${i + 3},$${i + 4},$${i + 5}::jsonb,$${i + 6},$${i + 7},$${i + 8})`);
      }
      if (!values.length) return res.json({ accepted: 0 });

      await pool.query(
        `INSERT INTO app_events
           (event_id, registrant_id, principal, kind, name, props, platform, app_version, occurred_at)
         VALUES ${values.join(',')}`, params);
      res.json({ accepted: values.length });
    } catch (e) { next(e); }
  });

  router.get('/app/bootstrap', withEvent, async (req, res, next) => {
    try {
      res.json(await loadBootstrap(pool, req.event));
    } catch (e) { next(e); }
  });

  router.get('/me', withEvent, async (req, res, next) => {
    try {
      const viewer = await attendeeViewer(pool, req.event, req);
      // Same message for "no credential" and "a credential matching nobody",
      // the rule the whole attendee side follows: a different one would confirm
      // which codes are real.
      if (!viewer) return res.status(401).json({ error: t(req.lang, 'That link is not valid for this event.') });
      const data = await loadMe(pool, req.event, viewer);
      if (!data) return res.status(401).json({ error: t(req.lang, 'That link is not valid for this event.') });
      // Is this person also on the programme? The app draws its speaker screens
      // off this and nothing else, so it is computed against exactly what
      // requireSpeakerOrAttendee will accept — the app session, never the ?t=
      // link — or the app would show a door that answers 401 when pushed.
      const tok = readAttendeeToken(req);
      const mine = data.registrant && data.registrant.email;
      data.is_speaker = !!(tok && tok.type === 'attendee' && mine && (await pool.query(
        `SELECT 1 FROM speakers WHERE event_id = $1 AND lower(email) = lower($2) LIMIT 1`,
        [req.event.id, mine])).rows.length);
      res.json(data);
    } catch (e) { next(e); }
  });

  // Change what is mine to change. Same credential as GET /me — the ?t= link
  // works too, because that is the credential the confirmation email hands out
  // and someone reading their agenda in a browser has as much right to turn off
  // lead sharing as someone holding the app.
  //
  // The meeting preferences live here as well as on PATCH /meetings/prefs.
  // Deliberate: that route 404s when meetings are switched off, and "I don't
  // want my phone number shared" must not depend on a feature the organizer
  // may never have enabled. Both write the same two columns.
  router.patch('/me', withEvent, async (req, res, next) => {
    try {
      const viewer = await attendeeViewer(pool, req.event, req);
      if (!viewer) return res.status(401).json({ error: t(req.lang, 'That link is not valid for this event.') });

      const b = req.body || {};
      const sets = []; const vals = [];
      for (const [col, clean] of Object.entries(EDITABLE)) {
        if (!Object.prototype.hasOwnProperty.call(b, col)) continue;
        const v = clean(b[col]);
        if (v === undefined) return res.status(400).json({ error: t(req.lang, 'Meeting length must be between 5 and 480 minutes') });
        sets.push(`${col} = $${vals.length + 3}`); vals.push(v);
      }
      if (!sets.length) return res.status(400).json({ error: t(req.lang, 'Nothing to update') });

      await pool.query(
        `UPDATE registrants SET ${sets.join(', ')} WHERE id = $1 AND event_id = $2`,
        [viewer.id, req.event.id, ...vals]);
      res.json(await loadMe(pool, req.event, viewer));
    } catch (e) { next(e); }
  });

  // The answers I gave on the form, for the ones the organizer opened up.
  //
  // Separate from PATCH /me because it writes a different table through a
  // different rule: PATCH /me has a fixed allowlist of columns compiled into
  // EDITABLE, and this one's allowlist is a per-event, per-field database
  // column the organizer controls from the form builder.
  //
  // THE CHECK IS HERE, not on the flag the client was handed. Every field_id
  // is re-read from event_registration_fields scoped to THIS event with
  // attendee_editable true; anything else is rejected outright rather than
  // skipped, because a silent skip tells someone their answer saved when it
  // did not.
  router.patch('/me/responses', withEvent, async (req, res, next) => {
    try {
      const viewer = await attendeeViewer(pool, req.event, req);
      if (!viewer) return res.status(401).json({ error: t(req.lang, 'That link is not valid for this event.') });

      const answers = (req.body || {}).answers;
      if (!answers || typeof answers !== 'object' || Array.isArray(answers)) {
        return res.status(400).json({ error: t(req.lang, 'Nothing to update') });
      }
      const ids = Object.keys(answers);
      if (!ids.length) return res.status(400).json({ error: t(req.lang, 'Nothing to update') });
      if (ids.some(id => !UUID_RE.test(id))) {
        return res.status(400).json({ error: t(req.lang, 'That question is not on this form.') });
      }

      const { rows: allowed } = await pool.query(
        `SELECT f.id, f.label, f.required FROM event_registration_fields f
           JOIN registrants r ON r.id = $3 AND r.event_id = f.event_id
           LEFT JOIN registration_responses rr ON rr.field_id = f.id AND rr.registrant_id = r.id
          WHERE f.event_id = $1 AND f.id = ANY($2::uuid[])
            AND (f.attendee_editable = true OR ${MEMBER_FIRST_ANSWER_SQL('r', 'f', 'rr')})
            AND f.field_key IS NULL
            AND (f.attendee_type_ids IS NULL OR cardinality(f.attendee_type_ids) = 0
                 OR r.attendee_type_id::text = ANY (f.attendee_type_ids::text[]))
            -- A file answer is an upload claimed at registration and an ID is
            -- who the person is; neither is a string to retype here.
            AND f.field_type NOT IN ('file', 'national_id')`,
        [req.event.id, ids, viewer.id]);
      // One id that isn't open to the attendee fails the whole call. A partial
      // write here would leave the app showing a form it cannot explain.
      if (allowed.length !== ids.length) {
        return res.status(403).json({ error: t(req.lang, 'That question is not yours to change.') });
      }

      const values = new Map();
      for (const f of allowed) {
        const raw = answers[f.id];
        // Arrays are how a multiselect arrives, and JSON is how the form
        // renderer already stores one — see form-renderer.js's collect().
        const v = Array.isArray(raw) ? JSON.stringify(raw) : String(raw ?? '').trim();
        if (f.required && !v) {
          return res.status(400).json({ error: t(req.lang, `"${f.label}" cannot be left empty.`) });
        }
        values.set(f.id, v);
      }

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        for (const [field_id, value] of values) {
          // Clearing an optional answer deletes the row rather than storing an
          // empty string, so an unanswered question and a question answered
          // with nothing stay the same thing they were at registration.
          if (!value) {
            await client.query(
              `DELETE FROM registration_responses WHERE registrant_id = $1 AND field_id = $2`,
              [viewer.id, field_id]);
          } else {
            await client.query(
              `INSERT INTO registration_responses (registrant_id, field_id, value)
               VALUES ($1,$2,$3) ON CONFLICT (registrant_id, field_id) DO UPDATE SET value = EXCLUDED.value`,
              [viewer.id, field_id, value]);
          }
        }
        await client.query('COMMIT');
      } catch (e) {
        await client.query('ROLLBACK'); throw e;
      } finally { client.release(); }

      res.json(await loadMe(pool, req.event, viewer));
    } catch (e) { next(e); }
  });

  // A face on the badge and in the meeting request. Separate from PATCH /me
  // because it is multipart and that one is JSON, and reusing the exhibitor
  // portal's uploader rather than inventing a second image path.
  router.post('/me/photo', withEvent, uploadImage.single('photo'), async (req, res, next) => {
    try {
      const viewer = await attendeeViewer(pool, req.event, req);
      if (!viewer) return res.status(401).json({ error: t(req.lang, 'That link is not valid for this event.') });
      if (!req.file) return res.status(400).json({ error: t(req.lang, 'No photo was uploaded') });
      const v = validateImageFile(req.file);
      if (!v.ok) return res.status(400).json({ error: t(req.lang, v.error) });
      const photo_url = await uploadEventImage(req.event.id, req.file);
      await pool.query(`UPDATE registrants SET photo_url = $1 WHERE id = $2 AND event_id = $3`,
        [photo_url, viewer.id, req.event.id]);
      res.json({ photo_url });
    } catch (e) { next(e); }
  });

  // Lost phone. Kills every app session this attendee holds, on every device,
  // including the one asking — there is no "other devices" list to choose from
  // and a stolen phone is never the one making the request.
  //
  // The ?t= personal links keep working: they are in an inbox, not on the
  // handset, and killing them would lock the person out of the agenda they were
  // mailed. Ask the organizer to reissue the QR if the badge itself is gone.
  router.post('/me/signout-all', withEvent, async (req, res, next) => {
    try {
      const viewer = await attendeeViewer(pool, req.event, req);
      if (!viewer) return res.status(401).json({ error: t(req.lang, 'That link is not valid for this event.') });
      await pool.query(`UPDATE registrants SET sessions_revoked_at = now() WHERE id = $1 AND event_id = $2`,
        [viewer.id, req.event.id]);
      // The phone that was signed in stops receiving pushes too, or the "signed
      // out" is only half true.
      await pool.query(`DELETE FROM device_tokens WHERE registrant_id = $1`, [viewer.id]);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  router.get('/directory', withEvent, directoryLimiter, async (req, res, next) => {
    try {
      res.json(await loadExhibitorDirectory(pool, req.event));
    } catch (e) { next(e); }
  });

  // Same limiter as /directory and for the same reason: it is the whole
  // speaker list, photos and bios included, on a public endpoint.
  router.get('/speakers', withEvent, directoryLimiter, async (req, res, next) => {
    try {
      res.json(await loadSpeakers(pool, req.event));
    } catch (e) { next(e); }
  });

  router.get('/sessions/:id', withEvent, async (req, res, next) => {
    try {
      const viewer = await attendeeViewer(pool, req.event, req);
      const data = await loadSession(pool, req.event, req.params.id, viewer);
      if (!data) return res.status(404).json({ error: t(req.lang, 'Session not found') });
      res.json(data);
    } catch (e) { next(e); }
  });

  return router;
}
