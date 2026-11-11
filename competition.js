// competition.js — the rules of a competition, with no database and no DOM.
// routes/competitions.js (the app) and routes/competitions-admin.js (the
// dashboard) both call these, and scripts/test-competitions.mjs asserts them.
//
// ── THE FENCE ──────────────────────────────────────────────────────────────
// `shapeCompetition()` is the ONLY place a competition becomes an attendee
// payload. Attendees never see a score, a total, a vote or which judge did
// what, and they see who went through a round only once that round is
// PUBLISHED. A round's line-up appears once the round before it is published
// (round 1's once the competition is live). Everything the route reads goes
// through here, so a column added to a SELECT cannot leak by accident.

export const ROUND_TYPES = ['score', 'direct', 'h2h'];
export const MAX_CRITERIA = 12;
const MAX_NAME = 120;

const intIn = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;

// ── validation ─────────────────────────────────────────────────────────────
export function roundError(b) {
  if (!ROUND_TYPES.includes(b?.type)) return 'Pick how this round is decided';
  if (b.name != null && String(b.name).length > MAX_NAME) return `Keep the round name under ${MAX_NAME} characters`;
  if (b.type === 'score') {
    const c = Array.isArray(b.criteria) ? b.criteria : [];
    if (!c.length) return 'A scored round needs at least one criterion';
    if (c.length > MAX_CRITERIA) return `At most ${MAX_CRITERIA} criteria`;
    if (c.some(x => !String(x?.label || '').trim())) return 'Every criterion needs a name';
    if (!intIn(Number(b.scale_max), 1, 100)) return 'The top score must be a whole number from 1 to 100';
    if (b.advance_count != null && b.advance_count !== '' && !intIn(Number(b.advance_count), 1, 10000)) {
      return 'How many go through must be a whole number';
    }
  }
  return null;
}

// Keeps ids a criterion already has, so renaming one does not orphan the
// scores stored under it. New ones get a short random id.
export function cleanCriteria(list) {
  const seen = new Set();
  return (Array.isArray(list) ? list : []).map(x => {
    let id = String(x?.id || '').replace(/[^\w-]/g, '').slice(0, 24);
    while (!id || seen.has(id)) id = 'c' + Math.random().toString(36).slice(2, 9);
    seen.add(id);
    return { id, label: String(x.label).trim().slice(0, MAX_NAME) };
  });
}

// A judge's scores for one entry: every criterion, a whole number 0..scale_max.
export function scoreError(round, scores) {
  if (!scores || typeof scores !== 'object' || Array.isArray(scores)) return 'Scores are missing';
  for (const c of round.criteria || []) {
    const v = scores[c.id];
    if (v === undefined || v === null || v === '') return `Score "${c.label}"`;
    if (!intIn(Number(v), 0, round.scale_max)) return `"${c.label}" must be from 0 to ${round.scale_max}`;
  }
  return null;
}

// Only the round's own criteria, as numbers. Anything else the phone sent is dropped.
export function cleanScores(round, scores) {
  const out = {};
  for (const c of round.criteria || []) out[c.id] = Number(scores[c.id]);
  return out;
}
export const sumScores = (round, scores) => (round.criteria || []).reduce((a, c) => a + Number(scores[c.id] || 0), 0);

// ── drafting a closed round's results ──────────────────────────────────────
// What the system proposes when judging stops. The organizer can change any of
// it before (and after) publishing.
//   score: each entry's total is the mean of its judges' totals; the top
//          `advance_count` go through. Entries tied across the cut are left
//          undecided (null) for the organizer — never dropped silently.
//   h2h:   each match's winner is the judges' majority; a tie is undecided; a
//          bye goes through.
//   direct: nothing is proposed; the organizer ticks who goes through.
// Returns { qualified: {entryId: true|false|null}, totals: {entryId: n|null},
//           winners: {matchId: entryId|null}, undecided: n }.
export function draftResults(round, entryIds, { scores = [], matches = [], votes = [] } = {}) {
  const qualified = {}, totals = {}, winners = {};
  for (const id of entryIds) { qualified[id] = null; totals[id] = null; }

  if (round.type === 'score') {
    const by = {};
    for (const s of scores) (by[s.entry_id] ||= []).push(Number(s.total));
    for (const id of entryIds) {
      const t = by[id];
      totals[id] = t && t.length ? Math.round(t.reduce((a, b) => a + b, 0) / t.length * 1000) / 1000 : null;
    }
    const n = round.advance_count == null || round.advance_count === '' ? null : Number(round.advance_count);
    if (n != null) {
      const ranked = entryIds.filter(id => totals[id] != null).sort((a, b) => totals[b] - totals[a]);
      for (const id of entryIds) qualified[id] = false;
      if (ranked.length <= n) for (const id of ranked) qualified[id] = true;
      else {
        const cut = totals[ranked[n - 1]];
        const tiedAcross = totals[ranked[n]] === cut;
        for (const id of ranked) {
          if (totals[id] > cut || (!tiedAcross && totals[id] === cut)) qualified[id] = true;
          else if (tiedAcross && totals[id] === cut) qualified[id] = null;
        }
      }
    }
  } else if (round.type === 'h2h') {
    const tally = {};
    for (const v of votes) ((tally[v.match_id] ||= {})[v.entry_id] = (tally[v.match_id][v.entry_id] || 0) + 1);
    for (const m of matches) {
      let w = null;
      if (!m.entry_b) w = m.entry_a;
      else {
        const a = (tally[m.id] || {})[m.entry_a] || 0, b = (tally[m.id] || {})[m.entry_b] || 0;
        w = a > b ? m.entry_a : b > a ? m.entry_b : null;
      }
      winners[m.id] = w;
      Object.assign(qualified, qualifiedFromMatch(m, w));
    }
  }
  const undecided = Object.values(qualified).filter(v => v === null).length;
  return { qualified, totals, winners, undecided };
}

// A head-to-head winner IS who goes through: the winner yes, the other no,
// nobody decided while there is no winner.
export function qualifiedFromMatch(m, winner) {
  const out = { [m.entry_a]: winner ? winner === m.entry_a : null };
  if (m.entry_b) out[m.entry_b] = winner ? winner === m.entry_b : null;
  return out;
}

// ── names ──────────────────────────────────────────────────────────────────
// entries: [{id, team_name, status}], members: [{entry_id, full_name}]
export function entryNames(entries, members) {
  const by = {};
  for (const m of members) (by[m.entry_id] ||= []).push(m.full_name);
  const out = {};
  for (const e of entries) {
    const names = by[e.id] || [];
    out[e.id] = { id: e.id, name: e.team_name || names[0] || '—', team: !!e.team_name, members: e.team_name ? names : [] };
  }
  return out;
}

// ── THE ATTENDEE PAYLOAD ───────────────────────────────────────────────────
// comp: the competitions row. rounds: rows ordered by seq. lineup:
// [{round_id, entry_id, qualified}]. matches: [{id, round_id, seq, entry_a,
// entry_b}]. names: entryNames(). Scores, totals, votes and winners are not
// arguments, so they cannot come out.
export function shapeCompetition(comp, rounds, lineup, matches, names, { lang = 'en' } = {}) {
  const ar = lang === 'ar' && comp.i18n && comp.i18n.ar ? comp.i18n.ar : {};
  const who = id => names[id] || { id, name: '—', team: false, members: [] };
  const sorted = rounds.slice().sort((a, b) => a.seq - b.seq);
  let prevPublished = comp.status !== 'draft';   // round 1's line-up shows once live
  const out = [];
  for (const r of sorted) {
    const visible = prevPublished;
    const published = r.status === 'published';
    const rows = visible ? lineup.filter(l => l.round_id === r.id) : [];
    out.push({
      id: r.id, seq: r.seq, name: r.name || null, type: r.type,
      state: published ? 'done' : r.status === 'pending' ? 'upcoming' : 'live',
      starts_at: r.starts_at || null, location: r.location || null,
      lineup: visible ? rows.map(l => who(l.entry_id)) : null,
      // Who faces whom is part of the line-up; who won is not, until published.
      matches: visible && r.type === 'h2h'
        ? matches.filter(m => m.round_id === r.id).sort((a, b) => a.seq - b.seq)
          .map(m => ({ a: who(m.entry_a), b: m.entry_b ? who(m.entry_b) : null }))
        : null,
      qualified: published ? rows.filter(l => l.qualified === true).map(l => who(l.entry_id)) : null,
    });
    prevPublished = published;
  }
  const last = out[out.length - 1];
  return {
    id: comp.id,
    name: ar.name || comp.name,
    description: ar.description || comp.description || null,
    status: comp.status,
    rounds: out,
    // The final round's qualifiers are the winners, once it is published.
    winners: last && last.state === 'done' ? last.qualified : null,
  };
}

// What a judge's phone gets for a round that is open: the line-up (or the
// matches) and THIS judge's own scores or votes. Never another judge's — a
// third judge anchoring on the first two is a complaint attached to a prize.
export function shapeJudging(round, lineup, matches, names, mine) {
  const who = id => names[id] || { id, name: '—', team: false, members: [] };
  return {
    round_id: round.id, seq: round.seq, name: round.name || null, type: round.type,
    criteria: round.type === 'score' ? round.criteria : [],
    scale_max: round.type === 'score' ? round.scale_max : null,
    entries: round.type === 'score'
      ? lineup.map(l => ({ ...who(l.entry_id), my_scores: (mine.scores[l.entry_id] || null) }))
      : [],
    matches: round.type === 'h2h'
      ? matches.filter(m => m.entry_b).sort((a, b) => a.seq - b.seq).map(m => ({
          id: m.id, a: who(m.entry_a), b: who(m.entry_b), my_vote: mine.votes[m.id] || null,
        }))
      : [],
  };
}
