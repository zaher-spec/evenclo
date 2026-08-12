// submission-allocation.js
// Who reviews what. Pure — no pool, no DOM — so scripts/test-submission-allocation.mjs
// asserts the whole thing with no database, the same split matchmaking.js uses.
//
// RULES, NOT A MODEL, for the same reasons as matchmaking.js: it works on the
// first call a society ever runs with no history to train on, and every
// assignment explains itself in a sentence a chair can defend when a professor
// asks why they got fourteen abstracts on a topic they do not work in.
//
// The hard constraints are hard. A conflict of interest is never traded off
// against load balance, and the allocator will UNDER-fill a submission rather
// than assign a reviewer who shares an institution with its authors — an
// under-reviewed abstract is a chair's problem for an afternoon, a conflicted
// review is a complaint to the society's board.

const DEFAULT_TARGET = 3;

// score is only used to ORDER candidates who are all already eligible; nothing
// here can make an ineligible reviewer eligible.
function affinity(submission, reviewer) {
  let score = 0;
  const reasons = [];

  const tags = new Set((reviewer.expertise_tags || []).map(t => String(t).toLowerCase()));
  const wanted = new Set([
    ...(submission.keywords || []),
    submission.track_name,
  ].filter(Boolean).map(t => String(t).toLowerCase()));

  let overlap = 0;
  for (const w of wanted) if (tags.has(w)) overlap++;
  if (overlap) {
    score += overlap * 10;
    reasons.push(`${overlap} matching expertise tag${overlap === 1 ? '' : 's'}`);
  }

  // An explicit track assignment is stronger than a tag match: the chair put
  // them there on purpose.
  if (submission.track_id && (reviewer.track_ids || []).some(t => String(t) === String(submission.track_id))) {
    score += 15;
    reasons.push('assigned to this track');
  }

  // Spare capacity breaks ties, so a round does not land entirely on the three
  // people who filled in their tags most enthusiastically.
  const load = reviewer.current_load || 0;
  const max = reviewer.max_load || 20;
  score += Math.max(0, (max - load)) * 0.5;

  return { score, reasons };
}

// Every reason a reviewer may not take this submission. Returned rather than
// thrown so a dry run can show a chair WHY a submission could not be filled —
// "no eligible reviewer" with no explanation is a screen nobody can act on.
export function blockers(submission, reviewer, state) {
  const out = [];
  if (reviewer.status === 'declined' || reviewer.status === 'disabled') out.push('not active');
  if ((state.conflicts.get(String(submission.id)) || new Set()).has(String(reviewer.id))) {
    out.push('conflict of interest');
  }
  if ((state.assigned.get(String(submission.id)) || new Set()).has(String(reviewer.id))) {
    out.push('already assigned');
  }
  if ((reviewer.current_load || 0) >= (reviewer.max_load || 20)) out.push('at their limit');
  // An author cannot review their own submission, and at a small society they
  // are frequently both.
  const emails = new Set((submission.author_emails || []).map(e => String(e).toLowerCase()));
  if (reviewer.email && emails.has(String(reviewer.email).toLowerCase())) out.push('is an author');
  if ((reviewer.track_ids || []).length && submission.track_id
      && !(reviewer.track_ids || []).some(t => String(t) === String(submission.track_id))) {
    out.push('reviews other tracks only');
  }
  return out;
}

// The allocation itself.
//
//   submissions: [{ id, reference_code, track_id, track_name, keywords, author_emails,
//                   existing_reviewer_ids }]
//   reviewers:   [{ id, email, status, expertise_tags, track_ids, max_load, current_load }]
//   conflicts:   [{ submission_id, reviewer_id }]   — enforced ones only
//
// Returns { assignments, unfilled, load } — nothing is written; the caller
// commits, which is what makes the dry run and the real run the same code.
export function allocate(submissions, reviewers, conflicts, options = {}) {
  const target = Math.max(1, options.reviewers_per_submission || DEFAULT_TARGET);

  const state = {
    conflicts: new Map(),
    assigned: new Map(),
  };
  for (const c of (conflicts || [])) {
    const k = String(c.submission_id);
    if (!state.conflicts.has(k)) state.conflicts.set(k, new Set());
    state.conflicts.get(k).add(String(c.reviewer_id));
  }

  // Working copies: current_load is mutated as the run proceeds, which is the
  // whole point — otherwise every submission picks the same three people.
  const pool = (reviewers || []).map(r => ({ ...r, current_load: Number(r.current_load) || 0 }));
  const byId = new Map(pool.map(r => [String(r.id), r]));

  for (const s of (submissions || [])) {
    const k = String(s.id);
    state.assigned.set(k, new Set((s.existing_reviewer_ids || []).map(String)));
    // Existing assignments are already counted in current_load by the caller's
    // query, so they are not added again here.
  }

  const assignments = [];
  const unfilled = [];

  // Scarcest first: a submission with two eligible reviewers must be filled
  // before one with forty, or the two get taken by the easy submissions and the
  // hard one ends up with none.
  const ordered = [...(submissions || [])].map(s => {
    const eligible = pool.filter(r => blockers(s, r, state).length === 0).length;
    return { s, eligible };
  }).sort((a, b) => a.eligible - b.eligible);

  for (const { s } of ordered) {
    const have = state.assigned.get(String(s.id)).size;
    let need = target - have;
    if (need <= 0) continue;

    const candidates = pool
      .map(r => ({ r, block: blockers(s, r, state), ...affinity(s, r) }))
      .filter(c => c.block.length === 0)
      .sort((a, b) => b.score - a.score
        || (a.r.current_load - b.r.current_load)
        || String(a.r.id).localeCompare(String(b.r.id)));

    for (const c of candidates) {
      if (need <= 0) break;
      assignments.push({
        submission_id: s.id,
        reference_code: s.reference_code,
        reviewer_id: c.r.id,
        reviewer_name: c.r.full_name,
        score: Math.round(c.score * 100) / 100,
        // Always a sentence. An assignment a chair cannot explain is one they
        // will override, and then the allocator has cost them time instead of
        // saving it.
        reason: c.reasons.length ? c.reasons.join(', ') : 'available capacity',
      });
      c.r.current_load++;
      state.assigned.get(String(s.id)).add(String(c.r.id));
      need--;
    }

    if (need > 0) {
      // Why it could not be filled, counted — this is the screen a chair acts
      // on: "eleven submissions short because every cardiologist is at their
      // limit" is a different problem from "because they all conflict".
      const why = {};
      for (const r of pool) {
        for (const b of blockers(s, r, state)) why[b] = (why[b] || 0) + 1;
      }
      unfilled.push({
        submission_id: s.id, reference_code: s.reference_code,
        short_by: need, assigned: target - need, blockers: why,
      });
    }
  }

  return {
    assignments,
    unfilled,
    load: pool.map(r => ({
      reviewer_id: r.id, full_name: r.full_name,
      load: r.current_load, max_load: r.max_load || 20,
    })).sort((a, b) => b.load - a.load),
  };
}

// Conflicts detected from the data rather than declared. Cheap, explainable
// signals only — a shared institution, a shared email domain, and being an
// author on the submission. Anything cleverer needs a publication corpus we do
// not have, and a false conflict silently removes the best reviewer for a
// paper, which is worse than missing one a human would have caught.
//
// Domain matching skips the free-mail providers, or every gmail.com reviewer
// conflicts with every gmail.com author, which is most of a congress.
const FREE_MAIL = new Set([
  'gmail.com', 'yahoo.com', 'hotmail.com', 'outlook.com', 'live.com', 'icloud.com',
  'aol.com', 'protonmail.com', 'yandex.com', 'mail.com', 'msn.com',
]);

export function detectConflicts(submission, reviewers) {
  const out = [];
  const authors = submission.authors || [];
  const authorEmails = new Set(authors.map(a => String(a.email || '').toLowerCase()).filter(Boolean));
  const authorDomains = new Set([...authorEmails]
    .map(e => e.split('@')[1]).filter(d => d && !FREE_MAIL.has(d)));
  const authorAffiliations = [...new Set(authors
    .map(a => normalise(a.affiliation)).filter(s => s.length >= 4))];

  for (const r of (reviewers || [])) {
    const email = String(r.email || '').toLowerCase();
    if (email && authorEmails.has(email)) {
      out.push({ reviewer_id: r.id, source: 'auto_coauthor',
        detail: { reason: 'The reviewer is an author on this submission' } });
      continue;
    }
    const domain = email.split('@')[1];
    const aff = normalise(r.affiliation);
    if (aff && authorAffiliations.some(a => a === aff || a.includes(aff) || aff.includes(a))) {
      out.push({ reviewer_id: r.id, source: 'auto_affiliation',
        detail: { reason: `Shares an institution with an author (${r.affiliation})` } });
    } else if (domain && authorDomains.has(domain)) {
      out.push({ reviewer_id: r.id, source: 'auto_domain',
        detail: { reason: `Shares an email domain with an author (${domain})` } });
    }
  }
  return out;
}

function normalise(s) {
  return String(s || '').toLowerCase()
    .replace(/\b(university|hospital|faculty|of|the|medicine|medical|centre|center|dept|department)\b/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}
