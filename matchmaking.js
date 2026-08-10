// matchmaking.js
// "Who you should meet", v1.
//
// Rules, not a model. Everything below is a weighted count of things that
// already happened — an interest both sides picked from the organizer's own
// list, a session both saved, a badge already scanned at that stand. That has
// three properties a model would not have here: it works on day one of an event
// with no behavioural history to train on, every score can be explained in a
// sentence the attendee reads, and the organizer can re-weight it for their
// show without a deploy.
//
// It deliberately produces DIRECTORY ENTRIES, not a new kind of object. A
// suggestion is a party the meetings widget already renders, with slots already
// attached, so the action on a recommendation is the Book button that exists.
// A "who you should meet" list that dead-ends in a name is worse than no list.
//
// scoreCandidate() is pure and takes no pool — the whole ranking is testable
// without a database, which is why the signal loading is kept out of it.

// Tuned so that a single shared interest beats a single shared session (an
// interest is a stated intent; a bookmark is a maybe), and so that being
// bookable at all is worth about as much as one shared interest — an
// unbookable recommendation is a worse recommendation.
export const DEFAULT_WEIGHTS = {
  interest: 10,        // per shared interest, up to interestCap
  interestCap: 4,
  buyerSeller: 12,     // attendee ↔ exhibitor with any overlap at all
  session: 4,          // per shared session, up to sessionCap
  sessionCap: 3,
  priorContact: 8,     // they already scanned your badge / you theirs
  bookable: 9,         // has at least one open slot
  sameType: -6,        // two of the same attendee type: likelier peers than a match
};

export function weightsFor(event) {
  const w = event && event.match_weights;
  if (!w || typeof w !== 'object' || Array.isArray(w)) return { ...DEFAULT_WEIGHTS };
  const out = { ...DEFAULT_WEIGHTS };
  for (const k of Object.keys(DEFAULT_WEIGHTS)) {
    if (typeof w[k] === 'number' && Number.isFinite(w[k])) out[k] = w[k];
  }
  return out;
}

const shared = (a, b) => {
  if (!a || !b) return [];
  const set = new Set(b);
  return [...new Set(a)].filter(x => set.has(x));
};

// Both arguments are signal bags, not database rows:
//   { kind, id, interests:[id], interestLabels:{id:label},
//     sessions:[id], attendeeTypeId, scannedBy:[exhibitorId], slots:[…] }
//
// Returns { score, reasons } — reasons are what the attendee is shown, so they
// are written as sentences and ordered strongest-first, same order as the
// weights that produced them.
export function scoreCandidate(viewer, candidate, weights = DEFAULT_WEIGHTS) {
  const w = weights;
  let score = 0;
  const reasons = [];

  const both = shared(viewer.interests, candidate.interests);
  if (both.length) {
    const counted = Math.min(both.length, w.interestCap);
    score += counted * w.interest;
    // Name the first two — "3 shared interests" tells someone less than
    // "Cold chain, Halal certification".
    const labels = both.slice(0, 2).map(id => candidate.interestLabels?.[id] || viewer.interestLabels?.[id]).filter(Boolean);
    reasons.push(labels.length
      ? (both.length > labels.length
          ? `Both interested in ${labels.join(', ')} +${both.length - labels.length} more`
          : `Both interested in ${labels.join(', ')}`)
      : `${both.length} shared interest${both.length === 1 ? '' : 's'}`);
  }

  // The buyer↔seller edge is the one the whole category is sold on, so an
  // attendee/exhibitor pair with any overlap outranks a same-kind pair with the
  // same overlap.
  if (both.length && viewer.kind !== candidate.kind) {
    score += w.buyerSeller;
    reasons.push(candidate.kind === 'exhibitor' ? 'Exhibits what you are looking for' : 'Looking for what you exhibit');
  }

  const sameSessions = shared(viewer.sessions, candidate.sessions);
  if (sameSessions.length) {
    score += Math.min(sameSessions.length, w.sessionCap) * w.session;
    reasons.push(`In ${sameSessions.length} of the same session${sameSessions.length === 1 ? '' : 's'}`);
  }

  // Already talked once. Worth a lot: a follow-up is the easiest meeting to
  // book, and the hardest one for the attendee to remember to book themselves.
  const met = candidate.kind === 'exhibitor'
    ? (viewer.scannedBy || []).some(x => String(x) === String(candidate.id))
    : false;
  if (met) {
    score += w.priorContact;
    reasons.push('You visited their stand');
  }

  if ((candidate.slots || []).length) {
    score += w.bookable;
  }

  if (viewer.kind === 'attendee' && candidate.kind === 'attendee'
      && viewer.attendeeTypeId && String(viewer.attendeeTypeId) === String(candidate.attendeeTypeId)) {
    score += w.sameType;
  }

  return { score, reasons };
}

// Rank a directory. `candidates` is what meetings.js#loadDirectory returned,
// decorated with the signal fields above; anything already connected or already
// met is dropped rather than scored, because the answer to "who should I meet"
// is never someone whose meeting is already in the diary.
export function rankCandidates(viewer, candidates, { weights = DEFAULT_WEIGHTS, exclude = new Set(), limit = 20 } = {}) {
  const out = [];
  for (const c of candidates) {
    if (String(c.id) === String(viewer.id) && c.kind === viewer.kind) continue;
    if (exclude.has(`${c.kind}:${c.id}`)) continue;
    const { score, reasons } = scoreCandidate(viewer, c, weights);
    // A candidate with nothing in common is not a recommendation, it is the
    // directory. Being merely bookable is not a reason to suggest someone.
    if (!reasons.length) continue;
    out.push({ ...c, score, reasons });
  }
  // Score first, then name — so the same event produces the same order twice,
  // which matters when someone screenshots a list and asks why it changed.
  out.sort((a, b) => b.score - a.score || String(a.name || '').localeCompare(String(b.name || '')));
  return out.slice(0, limit);
}

// ── signals ─────────────────────────────────────────────────
// One query per signal across the WHOLE event, then grouped in JS. The
// alternative is a query per candidate, and the directory is already N+1 on
// slots; this at least does not make it worse.
export async function loadSignals(pool, event) {
  const [interests, regInt, exhInt, bookmarks, checkins, scans] = await Promise.all([
    pool.query(`SELECT id, label FROM event_interests WHERE event_id = $1 AND active`, [event.id]),
    pool.query(
      `SELECT ri.registrant_id, ri.interest_id FROM registrant_interests ri
         JOIN event_interests ei ON ei.id = ri.interest_id WHERE ei.event_id = $1`, [event.id]),
    pool.query(
      `SELECT xi.exhibitor_id, xi.interest_id FROM exhibitor_interests xi
         JOIN event_interests ei ON ei.id = xi.interest_id WHERE ei.event_id = $1`, [event.id]),
    pool.query(`SELECT registrant_id, session_id FROM session_bookmarks WHERE event_id = $1`, [event.id]),
    pool.query(
      `SELECT c.registrant_id, c.session_id FROM session_check_ins c
         JOIN sessions s ON s.id = c.session_id
        WHERE s.event_id = $1 AND c.checked_in_at IS NOT NULL`, [event.id]),
    pool.query(
      `SELECT registrant_id, exhibitor_id FROM leads
        WHERE event_id = $1 AND deleted_at IS NULL AND registrant_id IS NOT NULL`, [event.id]),
  ]);

  const labels = {};
  for (const r of interests.rows) labels[r.id] = r.label;

  const push = (map, k, v) => { (map[k] ||= []).push(v); };
  const byRegInterest = {}, byExhInterest = {}, bySession = {}, byScan = {};
  for (const r of regInt.rows) push(byRegInterest, r.registrant_id, r.interest_id);
  for (const r of exhInt.rows) push(byExhInterest, r.exhibitor_id, r.interest_id);
  for (const r of bookmarks.rows) push(bySession, r.registrant_id, r.session_id);
  for (const r of checkins.rows) push(bySession, r.registrant_id, r.session_id);
  for (const r of scans.rows) push(byScan, r.registrant_id, r.exhibitor_id);

  return {
    labels,
    // One accessor so a caller cannot pick the wrong map for the party kind.
    forParty(kind, id) {
      return {
        kind, id,
        interestLabels: labels,
        interests: (kind === 'exhibitor' ? byExhInterest[id] : byRegInterest[id]) || [],
        sessions: kind === 'attendee' ? (bySession[id] || []) : [],
        scannedBy: kind === 'attendee' ? (byScan[id] || []) : [],
      };
    },
  };
}
