// venue-fixes.js
// "Where has this attendee probably been" -- derived, never logged, the same
// call leaderboard.js makes about points (065) and route_reports makes about
// history: every fact needed already exists as a row with a timestamp, so a
// second "position fix" table would just be something else to keep in step
// and purge on retention. `fixesFrom` turns rows the app already writes into
// the shape `locate.js#fix()` wants, so `GET /api/me/fixes` (spec s4) can be a
// handful of small queries plus this one pure function.
//
// Pure and import-free like leaderboard.js's scoring half and match-tagger's
// sanitizer -- no pool, no Date.now() (the caller's rows carry their own
// timestamps) -- so scripts/test-scan-fixes.mjs asserts it with no database.
//
// ---- INPUT ROW SHAPES, AND THE SQL THAT PRODUCES THEM ----------------------
// The route handler (routes/venue-runtime.js, GET /api/me/fixes?since=) is not
// part of this deliverable, but the query for each input IS, because getting
// the shape wrong there is invisible until an attendee's blue dot stops
// moving. Every query below is scoped to ONE viewer's own registrant id (the
// fence /api/me/fixes needs) and to `since`.
//
//   leads         { captured_at, exhibitor_id }
//     SELECT captured_at, exhibitor_id FROM leads
//      WHERE event_id = $1 AND registrant_id = $2 AND deleted_at IS NULL
//        AND captured_at > $3
//      ORDER BY captured_at DESC
//
//   activities    { started_at, exhibitor_id }
//     -- activity_queue (089) has no exhibitor_id of its own; it hangs off
//     -- exhibitor_activities, and `started_at IS NOT NULL` is the same
//     -- "actually took part" predicate leaderboard.js's activity_queue_played
//     -- index uses -- a queued-but-never-called place is not a location fix.
//     SELECT aq.started_at, ea.exhibitor_id FROM activity_queue aq
//       JOIN exhibitor_activities ea ON ea.id = aq.activity_id
//      WHERE aq.event_id = $1 AND aq.registrant_id = $2
//        AND aq.started_at IS NOT NULL AND aq.started_at > $3
//      ORDER BY aq.started_at DESC
//
//   perks         { used_at, created_at, exhibitor_id }
//     -- perks.exhibitor_id is nullable (088: an organizer's own perk belongs
//     -- to no stand), so those rows carry no booth and fixesFrom drops them
//     -- exactly like leads.js drops leads with no matching booth. Cancelled
//     -- redemptions are excluded: a cancelled swap did not happen anywhere.
//     SELECT pr.used_at, pr.created_at, p.exhibitor_id FROM perk_redemptions pr
//       JOIN perks p ON p.id = pr.perk_id
//      WHERE pr.event_id = $1 AND pr.registrant_id = $2 AND pr.status <> 'cancelled'
//        AND coalesce(pr.used_at, pr.created_at) > $3
//      ORDER BY coalesce(pr.used_at, pr.created_at) DESC
//
//   sessionScans  { scanned_at, room }
//     -- session_check_ins (baseline schema, predates migrations/) has no
//     -- `room` column itself -- the room is the session's own free-text
//     -- `sessions.room`, the SAME field link.room already matches on
//     -- (VENUE_MAPS_2.md s3.3). checked_in_at IS NOT NULL excludes a row
//     -- created for check-OUT tracking with no actual arrival stamped.
//     SELECT c.checked_in_at AS scanned_at, s.room FROM session_check_ins c
//       JOIN sessions s ON s.id = c.session_id
//      WHERE s.event_id = $1 AND c.registrant_id = $2
//        AND c.checked_in_at IS NOT NULL AND c.checked_in_at > $3
//      ORDER BY c.checked_in_at DESC
//
//   gateScans     { scanned_at, gate }
//     -- checkin_scans (027). A desk anchor's code is written into the
//     -- existing `gate` text column (091's own comment: "no new column
//     -- there") -- so this is the ONE input that needed no schema change.
//     -- Only entries and re-entries are a location fact; `denied` and the
//     -- undo actions are not "the attendee was here".
//     SELECT scanned_at, gate FROM checkin_scans
//      WHERE event_id = $1 AND registrant_id = $2 AND gate IS NOT NULL
//        AND action IN ('in', 'reentry') AND scanned_at > $3
//      ORDER BY scanned_at DESC
//
// A sign or kiosk scan (`/venue?from=<code>`) is NOT one of these five: it is
// resolved locally on the phone from the anchor code already in the URL, with
// no server round trip at all (spec s3.4's table lists it as "local, no
// server"), so it never appears in this function's input.

const RADIUS_BOOTH_M = 3;
const RADIUS_ROOM_M = 5;
const RADIUS_ANCHOR_M = 2;

// pkg.places, filtered once per kind rather than per row.
function byKind(places, kind) {
  return (Array.isArray(places) ? places : []).filter((p) => p && p.kind === kind);
}

function findBooth(booths, exhibitorId) {
  if (exhibitorId == null) return null;
  return booths.find((p) => p.exhibitor_id === exhibitorId) || null;
}

// Session rooms are free text on both sides (sessions.room, and whatever an
// organizer typed as a place's label) -- matched case-insensitively, the same
// tolerance `link.room` already gets in the legacy venue-pin resolver.
function findRoom(rooms, roomName) {
  if (!roomName) return null;
  const needle = String(roomName).trim().toLowerCase();
  if (!needle) return null;
  return rooms.find((p) => String(p.label || '').trim().toLowerCase() === needle) || null;
}

// Gates match an anchor by CODE first (what a desk actually configures itself
// against -- short, typed once) and only fall back to name for a desk that
// was set up before anchors existed and still carries a human label in `gate`.
function findAnchor(anchors, gate) {
  if (!gate) return null;
  const needle = String(gate).trim();
  if (!needle) return null;
  const byCode = anchors.find((a) => a.code === needle);
  if (byCode) return byCode;
  const lower = needle.toLowerCase();
  return anchors.find((a) => String(a.name || '').trim().toLowerCase() === lower) || null;
}

function toMs(v) {
  if (v == null) return NaN;
  if (v instanceof Date) return v.getTime();
  const t = new Date(v).getTime();
  return Number.isFinite(t) ? t : NaN;
}

export function fixesFrom(rows, pkg) {
  const places = (pkg && pkg.places) || [];
  const anchors = Array.isArray(pkg && pkg.anchors) ? pkg.anchors : [];
  const booths = byKind(places, 'booth');
  const rooms = byKind(places, 'room');

  const out = [];

  for (const l of (rows && rows.leads) || []) {
    const booth = findBooth(booths, l && l.exhibitor_id);
    if (!booth) continue;
    out.push({
      source: 'lead', at: l.captured_at, level_id: booth.level_id, x: booth.x, y: booth.y,
      radius_m: RADIUS_BOOTH_M, label: booth.label,
    });
  }

  for (const a of (rows && rows.activities) || []) {
    const booth = findBooth(booths, a && a.exhibitor_id);
    if (!booth) continue;
    out.push({
      source: 'activity', at: a.started_at, level_id: booth.level_id, x: booth.x, y: booth.y,
      radius_m: RADIUS_BOOTH_M, label: booth.label,
    });
  }

  for (const p of (rows && rows.perks) || []) {
    const booth = findBooth(booths, p && p.exhibitor_id);
    if (!booth) continue;
    out.push({
      source: 'perk', at: (p.used_at ?? p.created_at), level_id: booth.level_id, x: booth.x, y: booth.y,
      radius_m: RADIUS_BOOTH_M, label: booth.label,
    });
  }

  for (const s of (rows && rows.sessionScans) || []) {
    const room = findRoom(rooms, s && s.room);
    if (!room) continue;
    out.push({
      source: 'session', at: s.scanned_at, level_id: room.level_id, x: room.x, y: room.y,
      radius_m: RADIUS_ROOM_M, label: room.label,
    });
  }

  for (const g of (rows && rows.gateScans) || []) {
    const anchor = findAnchor(anchors, g && g.gate);
    if (!anchor) continue;
    out.push({
      source: 'gate', at: g.scanned_at, level_id: anchor.level_id, x: anchor.x, y: anchor.y,
      radius_m: RADIUS_ANCHOR_M, label: anchor.name || anchor.code,
    });
  }

  out.sort((a, b) => toMs(b.at) - toMs(a.at));
  return out;
}
