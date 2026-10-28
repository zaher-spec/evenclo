// session-recommendations.js
// "Talks you should be at." Rules, not a model — the same call matchmaking.js
// makes, for the same three reasons: it works on day one of an event with no
// history to train on, every score explains itself in a sentence the attendee
// reads, and an organizer can see why a talk was suggested without asking
// anybody.
//
// Collaborative filtering is the obvious alternative and it is the wrong one
// here. "People who saved this also saved that" needs a crowd that has already
// saved things, and a programme is published before anyone has saved anything —
// so the feature would be empty on the morning it matters most and would only
// warm up as the event ends.
//
// The whole thing is pure: no pool, no DOM. scripts/test-session-recommendations.mjs
// asserts the ranking with no database, the same split matchmaking.js,
// leaderboard.js and submission-scoring.js use.

export const DEFAULT_WEIGHTS = {
  interest: 3,          // they said they care about this, the talk says it is about it
  interestInferred: 1.5, // the tagger guessed one side of that
  speaker: 2,           // a speaker they already chose to go and see
  highlighted: 1,       // the organizer put it forward
  siteLook: 1,          // they opened it, or its speaker, on the event's site before registering
};

// A talk cannot be recommended for merely existing. This is the rule that stops
// the tab quietly becoming "the programme, reordered" — which is the failure
// matchmaking.js names, and it is the same failure here.
const MIN_REASONS = 1;

// Does [aStart,aEnd) overlap [bStart,bEnd)? Touching ends do not clash: a talk
// that begins exactly when another ends is the normal way a programme is built.
export function overlaps(aStart, aEnd, bStart, bEnd) {
  const as = +new Date(aStart), ae = +new Date(aEnd);
  const bs = +new Date(bStart), be = +new Date(bEnd);
  if (![as, ae, bs, be].every(Number.isFinite)) return false;
  return as < be && bs < ae;
}

// Score one session against one viewer. Returns null when there is no reason to
// suggest it at all, so a caller cannot accidentally show a scoreless row.
export function scoreSession(viewer, session, weights = DEFAULT_WEIGHTS) {
  const reasons = [];
  let score = 0;

  const mine = viewer.interests || {};          // { interest_id: 'picked' | 'inferred' }
  const theirs = session.interests || {};

  // Interests, on the shared vocabulary. Stated on both sides is the strong
  // signal; a guess on either side is worth half and SAYS it is a guess —
  // "Likely about X" is a different sentence from "About X", and mixing the two
  // is how an attendee stops trusting the list.
  const shared = [];
  for (const id of Object.keys(theirs)) {
    if (!(id in mine)) continue;
    const guessed = mine[id] === 'inferred' || theirs[id] === 'inferred';
    shared.push({ id, guessed, label: (session.interestLabels || {})[id] || '' });
  }
  // Capped: a session tagged with nine topics must not outrank a sharply
  // relevant one just for being vague.
  for (const s of shared.slice(0, 3)) {
    score += s.guessed ? weights.interestInferred : weights.interest;
    if (s.label) reasons.push(`${s.guessed ? 'Likely about' : 'About'} ${s.label}`);
  }

  // A speaker they have already chosen to go and see. This is the signal that
  // works when nobody has picked any interests, which is most attendees.
  const seen = viewer.savedSpeakerIds instanceof Set ? viewer.savedSpeakerIds : new Set(viewer.savedSpeakerIds || []);
  const speaker = (session.speakers || []).find(sp => seen.has(sp.id));
  if (speaker) {
    score += weights.speaker;
    reasons.push(`${speaker.name}, who you are already seeing`);
  }

  // What they opened on the event's site before registering (personalize.js
  // #siteInterestOf): only for someone who said yes on the banner and then
  // registered. It is what they chose to read, so it is a reason they will
  // recognise, and it is the one signal a new registrant with no saves and no
  // interests already has. Weak on purpose: reading is not deciding.
  const siteSessions = viewer.siteSessionIds instanceof Set ? viewer.siteSessionIds : new Set(viewer.siteSessionIds || []);
  const siteSpeakers = viewer.siteSpeakerIds instanceof Set ? viewer.siteSpeakerIds : new Set(viewer.siteSpeakerIds || []);
  const readSpeaker = (session.speakers || []).find(sp => siteSpeakers.has(sp.id) && !seen.has(sp.id));
  if (siteSessions.has(session.id)) {
    score += weights.siteLook;
    reasons.push('You looked at this on the event site');
  } else if (readSpeaker) {
    score += weights.siteLook;
    reasons.push(`You read about ${readSpeaker.name} on the event site`);
  }

  // The organizer's own pick. Weak on its own, and deliberately still a reason:
  // "the organisers put this forward" is something an attendee accepts.
  if (session.highlighted) {
    score += weights.highlighted;
    reasons.push('Featured by the organisers');
  }

  if (reasons.length < MIN_REASONS) return null;
  return { score: Math.round(score * 100) / 100, reasons };
}

// The list. `sessions` are candidates already scoped to the event; `viewer`
// carries what they have saved and what they are interested in.
//
// Three things are removed before scoring, because a recommendation an attendee
// cannot act on is worse than a shorter list:
//   * anything they have already saved — they have decided,
//   * anything that has already started — the agenda is for what is next,
//   * anything clashing with something they saved — they cannot be in two
//     rooms, and telling them to be is how the tab loses its credibility.
export function recommendSessions(viewer, sessions, { weights = DEFAULT_WEIGHTS, limit = 10, now = new Date() } = {}) {
  const saved = viewer.savedSessionIds instanceof Set ? viewer.savedSessionIds : new Set(viewer.savedSessionIds || []);
  const savedSlots = viewer.savedSlots || [];
  const t = +new Date(now);

  const out = [];
  for (const s of sessions || []) {
    if (!s || !s.id) continue;
    if (saved.has(s.id)) continue;
    if (s.starts_at && +new Date(s.starts_at) <= t) continue;
    if (savedSlots.some(slot => overlaps(s.starts_at, s.ends_at, slot.starts_at, slot.ends_at))) continue;

    const hit = scoreSession(viewer, s, weights);
    if (!hit) continue;
    out.push({ ...s, score: hit.score, reasons: hit.reasons });
  }

  // Highest score first; the earlier talk wins a tie, because the one sooner is
  // the one they have to decide about sooner.
  out.sort((a, b) => b.score - a.score || (+new Date(a.starts_at) - +new Date(b.starts_at)));
  return out.slice(0, limit);
}

// How much of the programme can be recommended at all. The same "coverage
// first" number matchmaking.html leads with, and for the same reason: it is the
// only figure that says whether the feature will do anything for this event.
export function coverage(sessions) {
  const total = (sessions || []).length;
  const tagged = (sessions || []).filter(s => Object.keys(s.interests || {}).length).length;
  return { total, tagged, percent: total ? Math.round((tagged / total) * 100) : 0 };
}
