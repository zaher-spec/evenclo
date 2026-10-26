// leaderboard.js
// Points, derived — never stored.
//
// Every action worth a point is already a row with a timestamp: a session
// check-in, a badge scanned at a stand, an accepted connection, a confirmed
// meeting, a survey answered. A points ledger would be a second copy of those
// facts that needs backfilling for every event already running, drifts the
// first time a row is deleted, and answers nothing the derivation cannot. So
// the score is a query, and the only stored state is what an action is worth.
//
// The scoring half is pure and takes no pool, so the whole thing is testable
// without a database — same split as matchmaking.js, for the same reason.

// Tuned so that the things that take real effort and real time outrank the
// things you can do standing still. Visiting a stand and getting scanned is the
// behaviour an organizer most wants to reward, because it is the one exhibitors
// pay for; saving a session to your agenda is worth almost nothing, because it
// costs a tap and predicts nothing.
export const DEFAULT_POINTS = {
  event_checkin: 25,   // turning up at all — once, and the hardest one to fake
  session_checkin: 10, // per session, and a session may be worth its own number
  booth_visit: 15,     // a stand scanned your badge
  connection: 8,       // an ACCEPTED connection — a request costs nothing
  meeting: 20,         // confirmed, both sides showed intent
  survey: 12,          // the scarcest thing at any event: feedback
  poll: 5,             // a live poll in the room — one tap, so worth one tap
  question: 8,         // asked in live Q&A and not moderated away
  bookmark: 2,         // saved a session to their agenda
  // A game or demo at a stand, asserted by that stand's own staff scanning
  // the badge (089). Worth more than a booth scan because it cost real
  // minutes and somebody queued for it — and it is only safe to score at all
  // BECAUSE the exhibitor asserts it rather than the attendee.
  activity: 18,
  // A pushed trivia question answered CORRECTLY, inside its countdown (090).
  // A question may carry its own number — this is the fallback, the same way
  // session_checkin is the fallback for a session with no `points`.
  trivia: 10,
  // A completed progress card (steering, migration 101). A card may carry its
  // own reward_points; this is the fallback, the way session_checkin is the
  // fallback for a session with no `points`.
  card: 20,
  // A finished treasure hunt (steering v2, migration 104): every step done in
  // order. A hunt may carry its own reward_points; this is the fallback.
  hunt: 50,
};

// The organizer's screen needs a name and a sentence for each of these, and the
// only way those stay in step with what is actually counted is to live next to
// the counting. `earned` is the sentence an attendee would accept as the reason
// they got the points — if it can't be written, the signal isn't scoreable.
export const ACTIONS = [
  { key: 'event_checkin',   label: 'Checked in at the door',  earned: 'Their badge was scanned on arrival. Once per attendee, however many times they come and go.' },
  { key: 'session_checkin', label: 'Checked into a session',  earned: 'Scanned into a session with check-in switched on. Individual sessions can be worth more or less than this — set that below.' },
  { key: 'booth_visit',     label: 'Visited an exhibitor',    earned: 'A stand scanned their badge, or they sent it an enquiry. Counts distinct stands, so being scanned twice at one booth is still one visit.' },
  { key: 'connection',      label: 'Made a connection',       earned: 'Another attendee accepted their connection request, or they accepted one. Requests on their own are worth nothing.' },
  { key: 'meeting',         label: 'Held a 1:1 meeting',      earned: 'A meeting both sides confirmed, with an attendee or with a stand.' },
  { key: 'survey',          label: 'Answered a survey',       earned: 'Submitted one of your surveys. Feedback is the scarcest thing at any event.' },
  { key: 'poll',            label: 'Answered a live poll',    earned: 'Voted in a poll run live in a session.' },
  { key: 'question',        label: 'Asked in live Q&A',       earned: 'Asked a question that the room saw. Questions moderated away or still pending score nothing.' },
  { key: 'bookmark',        label: 'Saved a session',         earned: 'Added a session to their personal agenda. One tap, so keep it cheap or it is the easiest thing to farm.' },
  { key: 'activity',        label: 'Played at a stand',       earned: 'Took part in an exhibitor\u2019s game or demo, started by that stand scanning their badge. Counts distinct activities, so playing the same game twice is still one.' },
  { key: 'card',            label: 'Finished a progress card', earned: 'Completed one of the progress cards set on the Steering page, such as visiting five stands in a hall. A card can be worth its own number; this is what a card without one is worth.' },
  { key: 'hunt',            label: 'Finished a treasure hunt', earned: 'Did every task of a treasure hunt, in order, each one confirmed by a scan. A hunt can be worth its own number; this is what a hunt without one is worth. A hunt can also pay for each step done.' },
  { key: 'trivia',          label: 'Answered trivia',         earned: 'Got a pushed trivia question right before its countdown ran out. A wrong answer scores nothing, and individual questions can be worth more or less than this — set that on the Trivia page.' },
];

export function pointsFor(event) {
  const p = event && event.point_values;
  if (!p || typeof p !== 'object' || Array.isArray(p)) return { ...DEFAULT_POINTS };
  const out = { ...DEFAULT_POINTS };
  for (const k of Object.keys(DEFAULT_POINTS)) {
    // Zero is a legitimate weight — "we do not reward this" — so the guard is
    // on finiteness, not on truthiness.
    if (typeof p[k] === 'number' && Number.isFinite(p[k]) && p[k] >= 0) out[k] = p[k];
  }
  return out;
}

// counts: one number per ACTIONS key.
// fixed: points already worked out for a key, used where a single weight cannot
// express it — session check-ins, where every session may be worth a different
// number and the sum has to happen next to the rows. When present it REPLACES
// n × weight for that key rather than adding to it.
export function scoreOf(counts, points = DEFAULT_POINTS, fixed = null) {
  let total = 0;
  const breakdown = {};
  for (const k of Object.keys(DEFAULT_POINTS)) {
    const n = Number(counts?.[k]) || 0;
    const got = (fixed && k in fixed) ? (Number(fixed[k]) || 0) : n * (points[k] ?? 0);
    if (got) breakdown[k] = got;
    total += got;
  }
  return { total, breakdown };
}

// Rank with ties sharing a place — 1, 2, 2, 4 — because two people on the same
// score are in the same position and telling one of them they are 3rd is a
// complaint at the desk.
export function rank(rows) {
  const sorted = [...rows].sort((a, b) => b.score - a.score
    || String(a.name || '').localeCompare(String(b.name || '')));
  let place = 0, seen = 0, last = null;
  return sorted.map(r => {
    seen++;
    if (r.score !== last) { place = seen; last = r.score; }
    return { ...r, place };
  });
}

// ── teams (steering P5) ─────────────────────────────────────
// A team is a delegation: a coordinator and the people they registered
// (registrants.group_leader_id). Company is not a team: it is free text, and
// matching on free text is matching on spelling. The score is the listed
// members' MEAN, so forty delegates do not win on headcount, and a team needs
// TEAM_MIN listed members to be ranked at all (Sailer & Homner 2020: a
// competitive-collaborative frame beats competition alone).
// ranked: loadBoard's rows; members: [{ id, team }] where team is the leader's id.
export const TEAM_MIN = 3;
export function teamBoard(ranked, members) {
  const byId = new Map(ranked.map(r => [String(r.id), r]));
  const teams = new Map();
  for (const m of members) {
    const r = byId.get(String(m.id)), k = String(m.team);
    if (r) (teams.get(k) || teams.set(k, []).get(k)).push(r);
  }
  return rank([...teams].filter(([, rs]) => rs.length >= TEAM_MIN).map(([id, rs]) => ({
    id, name: byId.get(id)?.name || null, size: rs.length,
    score: Math.round(rs.reduce((a, r) => a + r.score, 0) / rs.length),
  })));
}

// ── the derivation ──────────────────────────────────────────
// Session check-ins, each worth its session's own points (or the event's), times
// a goal's bonus multiplier when the check-in fell inside a goal window that
// covers that session (steering, P3). Never announced beforehand — the app only
// says so after the check-in — so it rewards without steering (Deci et al.:
// unexpected rewards do no harm). Shared by the board and earnedFor so the two
// cannot disagree. $1 = event id, $2 = the session_checkin weight; `extra` adds
// a further condition (one registrant).
const SESSION_POINTS_SQL = (extra = '') => `
  SELECT c.registrant_id AS id, count(*)::int AS n,
         coalesce(sum(coalesce(s.points, $2) * coalesce(gm.m, 1)), 0)::int AS pts
    FROM session_check_ins c
    JOIN sessions s ON s.id = c.session_id
    JOIN events e ON e.id = s.event_id
    LEFT JOIN LATERAL (
      SELECT max(g.bonus_multiplier) AS m FROM steering_goals g
       WHERE g.event_id = s.event_id AND g.active AND NOT g.held_out AND g.bonus_multiplier IS NOT NULL
         AND c.checked_in_at >= g.starts_at AND c.checked_in_at < g.ends_at
         AND ((g.target_kind = 'session' AND s.id = ANY(g.target_ids))
           OR (g.target_kind = 'track' AND s.track_id = ANY(g.target_ids))
           OR (g.target_kind = 'day' AND (s.starts_at AT TIME ZONE COALESCE(e.timezone, 'UTC'))::date
                                       = (g.ends_at AT TIME ZONE COALESCE(e.timezone, 'UTC'))::date))) gm ON true
   WHERE s.event_id = $1 AND c.checked_in_at IS NOT NULL ${extra}
   GROUP BY 1`;
// Steering v2 §4: a personal bonus, paid when the thing it was offered for is
// done after the offer — a session checked into, or a stand that scanned the
// badge within four hours. Frozen on the impression row when it was offered,
// so changing a goal later cannot take back what was promised. max per item,
// not sum: three cards for one session are one offer. A holdout (shadow) row
// never pays. Added to the session and booth totals ($1 = event id).
const BONUS_SQL = (extra = '') => `
  SELECT b.id, b.kind, sum(b.x)::int AS pts FROM (
    SELECT i.registrant_id AS id, i.item_kind AS kind, i.item_id, max(i.bonus_points) AS x
      FROM steering_impressions i
     WHERE i.event_id = $1 AND i.steered AND NOT i.shadow AND i.bonus_points > 0 ${extra}
       AND ((i.item_kind = 'session' AND EXISTS (SELECT 1 FROM session_check_ins c
               WHERE c.event_id = $1 AND c.session_id = i.item_id AND c.registrant_id = i.registrant_id
                 AND c.checked_in_at >= i.shown_at))
         OR (i.item_kind = 'exhibitor' AND EXISTS (SELECT 1 FROM leads l
               WHERE l.event_id = $1 AND l.exhibitor_id = i.item_id AND l.registrant_id = i.registrant_id AND l.deleted_at IS NULL
                 AND l.captured_at >= i.shown_at AND l.captured_at < i.shown_at + interval '4 hours')))
     GROUP BY 1, 2, 3) b
   GROUP BY 1, 2`;
// Treasure hunts: a finished one is worth its own reward, else the event's
// weight; every step done is worth the hunt's step_points (108), paid as the
// step's scan happens, finished or not. A head-start step (the door scan given
// to one arm of the huntHeadStart coin) earns nothing, or that arm would be
// paid for being in the experiment. n counts finished hunts only.
const HUNT_POINTS_SQL = (extra = '') => `
  SELECT hr.registrant_id AS id, count(hr.completed_at)::int AS n,
         coalesce(sum(CASE WHEN hr.completed_at IS NULL THEN 0 WHEN h.reward_points > 0 THEN h.reward_points ELSE $2 END
           + h.step_points * (SELECT count(*) FROM hunt_steps hs WHERE hs.hunt_id = hr.hunt_id AND hs.registrant_id = hr.registrant_id
                                 AND NOT (coalesce(hr.head_start, false) AND hs.idx = 0))), 0)::int AS pts
    FROM hunt_runs hr JOIN hunts h ON h.id = hr.hunt_id
   WHERE h.event_id = $1 AND (hr.completed_at IS NOT NULL OR h.step_points > 0) ${extra}
   GROUP BY 1`;
// Completed progress cards: each worth its own reward, else the event's weight.
const CARD_POINTS_SQL = (extra = '') => `
  SELECT pc.registrant_id AS id, count(*)::int AS n,
         coalesce(sum(CASE WHEN c.reward_points > 0 THEN c.reward_points ELSE $2 END), 0)::int AS pts
    FROM progress_card_completions pc JOIN progress_cards c ON c.id = pc.card_id
   WHERE c.event_id = $1 ${extra}
   GROUP BY 1`;
// One query per signal across the whole event, grouped in JS. Five small
// grouped reads beat one join that multiplies rows five ways and then has to be
// de-duplicated with DISTINCTs nobody can verify.
export async function loadBoard(pool, event, { limit = 50 } = {}) {
  const points = pointsFor(event);

  const [people, checkins, visits, connections, meetings, answers, questions, bookmarks, plays, trivia, cards, members, bonuses, hunts] = await Promise.all([
    // Anyone hidden from the directory is hidden here too. A leaderboard is a
    // published list of names, and someone who opted out of being listed did
    // not opt into being listed in rank order.
    pool.query(
      `SELECT id, full_name, photo_url, (checked_in_at IS NOT NULL) AS arrived FROM registrants
        WHERE event_id = $1 AND status = 'confirmed' AND exhibitor_id IS NULL
          AND NOT networking_opt_out`, [event.id]),
    // The one signal whose weight is per-row: a session may carry its own
    // `points`, so the sum happens here rather than as count × weight. `n` is
    // still returned because the attendee is shown "3 sessions", not "30".
    pool.query(SESSION_POINTS_SQL(), [event.id, points.session_checkin]),
    // Distinct stands, not scans: being scanned twice at one booth is one
    // visit, and counting it twice rewards a queue.
    pool.query(
      `SELECT registrant_id AS id, count(DISTINCT exhibitor_id)::int AS n FROM leads
        WHERE event_id = $1 AND deleted_at IS NULL AND registrant_id IS NOT NULL GROUP BY 1`, [event.id]),
    pool.query(
      `SELECT r.id, count(*)::int AS n FROM connections c
         JOIN registrants r ON r.id IN (c.from_registrant_id, c.to_registrant_id)
        WHERE c.event_id = $1 AND c.status = 'accepted' GROUP BY 1`, [event.id]),
    pool.query(
      `SELECT r.id, count(*)::int AS n FROM meetings m
         JOIN registrants r ON r.id IN (m.from_registrant_id, m.to_registrant_id)
        WHERE m.event_id = $1 AND m.status = 'confirmed' GROUP BY 1`, [event.id]),
    // A poll is a survey with kind='poll' (037) — the same row, so the same
    // read, split in the GROUP BY rather than queried twice. They are worth
    // different amounts because one is a tap in a room and the other is five
    // minutes at the end of a long day.
    pool.query(
      `SELECT sr.registrant_id AS id, s.kind, count(*)::int AS n
         FROM survey_responses sr JOIN surveys s ON s.id = sr.survey_id
        WHERE sr.event_id = $1 AND sr.registrant_id IS NOT NULL GROUP BY 1, 2`, [event.id]),
    // Only what the room saw. Scoring a pending or moderated-away question
    // would pay people for asking things nobody read.
    pool.query(
      `SELECT registrant_id AS id, count(*)::int AS n FROM session_questions
        WHERE event_id = $1 AND registrant_id IS NOT NULL AND status = ANY($2) GROUP BY 1`,
      [event.id, ['approved', 'answered']]),
    pool.query(
      `SELECT registrant_id AS id, count(*)::int AS n FROM session_bookmarks
        WHERE event_id = $1 GROUP BY 1`, [event.id]),
    // Distinct ACTIVITIES, not turns — the same call booth_visit makes about
    // stands. Playing one game four times is one thing you did; counting each
    // turn would pay people for re-joining a queue.
    //
    // `started_at IS NOT NULL` rather than status = 'done', so a stand that
    // never closes its last round still gets its people their points.
    pool.query(
      `SELECT registrant_id AS id, count(DISTINCT activity_id)::int AS n FROM activity_queue
        WHERE event_id = $1 AND started_at IS NOT NULL GROUP BY 1`, [event.id]),
    // The second signal whose weight is per-row (090): a trivia question may
    // carry its own `points`, so the sum happens here rather than as count ×
    // weight, exactly as a session check-in does above. Only correct answers
    // are counted at all — a wrong one is a tap, not an achievement.
    pool.query(
      `SELECT a.registrant_id AS id, count(*)::int AS n,
              sum(coalesce(q.points, $2))::int AS pts
         FROM trivia_answers a JOIN trivia_questions q ON q.id = a.question_id
        WHERE a.event_id = $1 AND a.correct GROUP BY 1`,
      [event.id, points.trivia]),
    pool.query(CARD_POINTS_SQL(), [event.id, points.card]),
    // Delegations: everyone with a leader, and every leader with a member.
    pool.query(
      `SELECT r.id, coalesce(r.group_leader_id, r.id) AS team FROM registrants r
        WHERE r.event_id = $1 AND r.status = 'confirmed'
          AND (r.group_leader_id IS NOT NULL
            OR EXISTS (SELECT 1 FROM registrants m WHERE m.event_id = $1 AND m.group_leader_id = r.id))`, [event.id]),
    pool.query(BONUS_SQL(), [event.id]),
    pool.query(HUNT_POINTS_SQL(), [event.id, points.hunt]),
  ]);

  const map = (rs, f = 'n') => { const m = {}; for (const r of rs.rows) m[r.id] = r[f]; return m; };
  const c = map(checkins), cp = map(checkins, 'pts'), v = map(visits);
  const n = map(connections), mt = map(meetings), q = map(questions), bm = map(bookmarks);
  const ac = map(plays), tv = map(trivia), tvp = map(trivia, 'pts');
  const cd = map(cards), cdp = map(cards, 'pts');
  const hn = map(hunts), hnp = map(hunts, 'pts');
  const bonus = { session: {}, exhibitor: {} };
  for (const r of bonuses.rows) bonus[r.kind][r.id] = r.pts;
  const sv = {}, pl = {};
  for (const r of answers.rows) (r.kind === 'poll' ? pl : sv)[r.id] = r.n;

  const rows = people.rows.map(p => {
    const counts = {
      event_checkin: p.arrived ? 1 : 0,
      session_checkin: c[p.id] || 0, booth_visit: v[p.id] || 0,
      connection: n[p.id] || 0, meeting: mt[p.id] || 0, survey: sv[p.id] || 0,
      poll: pl[p.id] || 0, question: q[p.id] || 0, bookmark: bm[p.id] || 0,
      activity: ac[p.id] || 0, trivia: tv[p.id] || 0, card: cd[p.id] || 0, hunt: hn[p.id] || 0,
    };
    const { total, breakdown } = scoreOf(counts, points,
      { session_checkin: (cp[p.id] || 0) + (bonus.session[p.id] || 0), trivia: tvp[p.id] || 0, card: cdp[p.id] || 0,
        booth_visit: counts.booth_visit * points.booth_visit + (bonus.exhibitor[p.id] || 0), hunt: hnp[p.id] || 0 });
    return { id: p.id, name: p.full_name, photo_url: p.photo_url, score: total, counts, breakdown };
  });

  // Everyone is ranked, then the board is cut. Otherwise "my rank" would be
  // computed against the top 50 and everybody outside it would be 51st.
  const ranked = rank(rows);
  const teamOf = new Map(members.rows.map(m => [String(m.id), String(m.team)]));
  return { points, board: ranked.slice(0, limit), total_players: ranked.filter(r => r.score > 0).length, ranked,
    teams: teamBoard(ranked, members.rows), teamOf };
}

// ── one person's earned total ───────────────────────────────
//
// THE STORE NEEDS A BALANCE, AND A BALANCE NEEDS A TOTAL FOR ONE PERSON.
// loadBoard() above answers it for everybody, and the obvious move is to find
// yourself in `ranked`. Two reasons that is wrong here:
//
//   It runs eight reads across the WHOLE event to answer a question about one
//   row. The board pays that because it is showing the whole field; the store is
//   opened to check a balance, and scoped to one registrant these are eight
//   index lookups instead.
//
//   It leaves out anyone with networking_opt_out, deliberately — a published
//   list of names in rank order is not something a hidden person opted into.
//   But a BALANCE is private, it is shown only to the person who earned it, and
//   refusing to let them spend points they earned because they are not on a
//   scoreboard they never asked to be on would be a bug with a support ticket
//   attached. So this one does not filter on it.
//
// It is here, next to loadBoard, because these two must count the same nine
// signals the same way, and scripts/test-earn-swap.mjs fails if this function
// stops mentioning any ACTIONS key. A balance that disagrees with the board an
// attendee is looking at is the one arithmetic error nobody forgives.
export async function earnedFor(pool, event, registrantId) {
  const points = pointsFor(event);
  const one = (sql, params) => pool.query(sql, params).then(r => r.rows[0] || {});

  const [me, sess, visits, conns, mtgs, answers, qs, bms, plays, tv, cards, bonuses, hunt] = await Promise.all([
    one(`SELECT (checked_in_at IS NOT NULL) AS arrived FROM registrants
          WHERE id = $2 AND event_id = $1`, [event.id, registrantId]),
    // Same per-row weighting as the board: a session may carry its own points,
    // so the sum happens in SQL next to the rows and is passed to scoreOf as
    // `fixed` rather than recomputed as count × weight.
    one(SESSION_POINTS_SQL('AND c.registrant_id = $3'), [event.id, points.session_checkin, registrantId]),
    // Distinct stands, not scans — being scanned twice at one booth is one
    // visit, exactly as the board counts it.
    one(`SELECT count(DISTINCT exhibitor_id)::int AS n FROM leads
          WHERE event_id = $1 AND registrant_id = $2 AND deleted_at IS NULL`, [event.id, registrantId]),
    one(`SELECT count(*)::int AS n FROM connections
          WHERE event_id = $1 AND status = 'accepted'
            AND $2 IN (from_registrant_id, to_registrant_id)`, [event.id, registrantId]),
    one(`SELECT count(*)::int AS n FROM meetings
          WHERE event_id = $1 AND status = 'confirmed'
            AND $2 IN (from_registrant_id, to_registrant_id)`, [event.id, registrantId]),
    // A poll is a survey with kind='poll' (037), so one read split in the GROUP
    // BY rather than two queries.
    pool.query(`SELECT s.kind, count(*)::int AS n
                  FROM survey_responses sr JOIN surveys s ON s.id = sr.survey_id
                 WHERE sr.event_id = $1 AND sr.registrant_id = $2 GROUP BY 1`, [event.id, registrantId]),
    one(`SELECT count(*)::int AS n FROM session_questions
          WHERE event_id = $1 AND registrant_id = $2 AND status = ANY($3)`,
      [event.id, registrantId, ['approved', 'answered']]),
    one(`SELECT count(*)::int AS n FROM session_bookmarks
          WHERE event_id = $1 AND registrant_id = $2`, [event.id, registrantId]),
    // Distinct activities, exactly as the board counts them above.
    one(`SELECT count(DISTINCT activity_id)::int AS n FROM activity_queue
          WHERE event_id = $1 AND registrant_id = $2 AND started_at IS NOT NULL`,
      [event.id, registrantId]),
    // Correct trivia answers, summed with each question's own weight — the same
    // per-row `fixed` path the board uses above, and only correct ones.
    one(`SELECT count(*)::int AS n, coalesce(sum(coalesce(q.points, $3)), 0)::int AS pts
           FROM trivia_answers a JOIN trivia_questions q ON q.id = a.question_id
          WHERE a.event_id = $1 AND a.registrant_id = $2 AND a.correct`,
      [event.id, registrantId, points.trivia]),
    // Completed progress cards, worth what the board counts them at.
    one(CARD_POINTS_SQL('AND pc.registrant_id = $3'), [event.id, points.card, registrantId]),
    // Personal steering bonuses and finished hunts, exactly as the board counts them.
    pool.query(BONUS_SQL('AND i.registrant_id = $2'), [event.id, registrantId]),
    one(HUNT_POINTS_SQL('AND hr.registrant_id = $3'), [event.id, points.hunt, registrantId]),
  ]);
  const bonusOf = (kind) => bonuses.rows.find(r => r.kind === kind)?.pts || 0;

  let survey = 0, poll = 0;
  for (const r of answers.rows) { if (r.kind === 'poll') poll = r.n; else survey = r.n; }

  const counts = {
    event_checkin: me.arrived ? 1 : 0,
    session_checkin: sess.n || 0,
    booth_visit: visits.n || 0,
    connection: conns.n || 0,
    meeting: mtgs.n || 0,
    survey, poll,
    question: qs.n || 0,
    bookmark: bms.n || 0,
    activity: plays.n || 0,
    trivia: tv.n || 0,
    card: cards.n || 0,
    hunt: hunt.n || 0,
  };
  const { total, breakdown } = scoreOf(counts, points,
    { session_checkin: (sess.pts || 0) + bonusOf('session'), trivia: tv.pts || 0, card: cards.pts || 0,
      booth_visit: counts.booth_visit * points.booth_visit + bonusOf('exhibitor'), hunt: hunt.pts || 0 });
  return { earned: total, counts, breakdown, points };
}
