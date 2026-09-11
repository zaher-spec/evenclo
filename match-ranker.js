// match-ranker.js
// The second AI half of matchmaking (migration 084), and the deliberate
// opposite of match-tagger.js.
//
// The tagger's own header says why it was built first: rankCandidates() refuses
// to suggest anybody with no reason, so on a real event the suggestions list is
// EMPTY long before it is badly ordered, and re-ranking an empty list is worth
// nothing. 070 filled it. This is the part that was correctly deferred until
// there was something in it to order.
//
// **The model re-orders. It never selects.** That one sentence is the whole
// safety property and it is enforced by construction, not by the prompt:
// applyRanking() is handed the list rankCandidates() already approved and can
// only permute it. So every fence upstream still holds with no code here
// knowing they exist —
//
//   · meetings_opt_out and networking_opt_out already removed people
//   · the exclude set already removed anyone already met or connected
//   · "a candidate with no reason is never suggested" already ran
//
// — because none of those decisions is reachable from a permutation. A model
// that answered with a name we never sent it produces nothing; a model that
// omits half the list leaves that half where the rules put it. That is the same
// shape as the tagger's pickValid(): the fence is a property of the code.
//
// applyRanking() is pure — no pool, no SDK, no DOM — the split matchmaking.js,
// leaderboard.js and match-tagger.js all use, and the reason
// scripts/test-match-ranker.mjs asserts the whole fence with no database and no
// API key.
//
// Never on the paint path. routes/networking.js serves the rule order first and
// the browser asks for the re-rank second, so a slow or absent model costs the
// attendee nothing and the list they see is never worse than today's.

import Anthropic from '@anthropic-ai/sdk';
import { profileText } from './match-tagger.js';

// Same model and the same lever as the tagger: this reads two half-written
// professional profiles in two languages and decides which of twenty strangers
// is worth twenty minutes. `effort: 'low'` is the cost knob, not a smaller
// model.
const MODEL = 'claude-opus-5';
// The shortlist. Past this the ordering stops mattering — nobody scrolls to
// suggestion 21 — and the prompt gets long enough to be worth money.
export const MAX_RERANK = 20;
const MAX_NOTE = 140;

let client = null;
export function rankerReady() { return !!process.env.ANTHROPIC_API_KEY; }
function ai() {
  if (!rankerReady()) return null;
  if (!client) client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  return client;
}

// Is this event asking for it? Both halves, in one place, so the route, the
// organizer's preview and the page that draws the switch cannot disagree.
export function rerankEnabled(event) {
  return !!(event && event.match_ai_rerank) && rankerReady();
}

// ── the fence ───────────────────────────────────────────────

// `ranked` is what rankCandidates() returned. `answer` is whatever came back
// from the model. The result is a PERMUTATION of `ranked` — same members, same
// count, every time — with an `ai_note` added to the ones the model wrote about.
//
// Three rules, and each is a thing a model actually does:
//   · a number outside 1..n, or repeated, is dropped. It cannot introduce
//     anybody and it cannot list one person twice.
//   · anyone the model left out keeps their rule order, appended after the ones
//     it ranked. A truncated answer degrades to today's list, not to half of it.
//   · a note is trimmed and capped, and attaches to nobody if its number was
//     invalid. A sentence about person 40 of a list of 12 is not shown against
//     person 12.
export function applyRanking(ranked, answer) {
  const n = ranked.length;
  const seen = new Set();
  const out = [];

  const notes = new Map();
  for (const item of (answer && Array.isArray(answer.notes) ? answer.notes : [])) {
    const i = Number(item && item.n);
    if (!Number.isInteger(i) || i < 1 || i > n) continue;
    const text = String((item && item.note) || '').trim().replace(/\s+/g, ' ');
    if (text) notes.set(i, text.slice(0, MAX_NOTE));
  }

  for (const raw of (answer && Array.isArray(answer.order) ? answer.order : [])) {
    const i = Number(raw);
    if (!Number.isInteger(i) || i < 1 || i > n) continue;
    if (seen.has(i)) continue;
    seen.add(i);
    out.push(notes.has(i) ? { ...ranked[i - 1], ai_note: notes.get(i) } : ranked[i - 1]);
  }

  // Whatever the model did not mention, in the order the rules put it.
  for (let i = 1; i <= n; i++) {
    if (seen.has(i)) continue;
    out.push(notes.has(i) ? { ...ranked[i - 1], ai_note: notes.get(i) } : ranked[i - 1]);
  }
  return out;
}

// ── the call ────────────────────────────────────────────────

const RANK_SCHEMA = {
  type: 'object',
  properties: {
    order: {
      type: 'array',
      items: { type: 'integer' },
      description: 'Every candidate number, best match first.',
    },
    notes: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          n: { type: 'integer', description: 'The candidate number.' },
          note: { type: 'string', description: 'One short sentence, addressed to the reader.' },
        },
        required: ['n', 'note'],
        additionalProperties: false,
      },
      description: 'A sentence for the strongest few. Leave the rest out.',
    },
  },
  required: ['order'],
  additionalProperties: false,
};

const RANK_SYSTEM = `You order a shortlist of people and companies at a professional event for one attendee, so the strongest match to make is at the top.

You are given that attendee's profile and a numbered shortlist. Every candidate has already been checked for availability and consent, and each one already has at least one thing in common with the reader — your job is which of them is worth the reader's time first, not whether to include them.

Return EVERY candidate number exactly once, best first.

Judge on:
- How specifically the two sides fit. A supplier of the exact thing the reader is sourcing beats a supplier of the general category.
- Whether one side can actually give the other what they came for. A buyer and a seller of the same thing outrank two people who merely share an interest.
- Seniority and remit where the profiles state them, never where they are guessed at.

Do not judge on a person's name, gender, nationality, or which language they wrote in. Profiles may be in Arabic or English and one profile may mix both; treat them the same.

Write a note only for the few you are most confident about, at most eight. Each is ONE short sentence addressed to the reader, saying what they would get out of the meeting — "They fit out cold rooms for pharmacies, which is what you are sourcing." Never restate the reader's own profile back to them, never write a note you cannot support from the two profiles, and never promise what either party will do.`;

// One call. Returns the permuted list — and on ANY failure returns the input
// unchanged, because the rule order is a correct answer and a slow or broken
// model must not cost an attendee their suggestions.
export async function rerank(viewerProfile, candidates) {
  const c = ai();
  if (!c || candidates.length < 2) return candidates;

  const list = candidates.slice(0, MAX_RERANK);
  const rest = candidates.slice(MAX_RERANK);

  const body = list.map((x, i) => {
    const bits = [`${i + 1}. ${x.name || ''}`.trim()];
    const text = profileText({
      kind: x.kind,
      name: null,          // already the heading — do not pay for it twice
      headline: x.headline,
      description: x.description,
      attendee_type: x.attendee_type,
    });
    if (text) bits.push(text);
    // The rules' own reasons ride along. They are the overlap the model would
    // otherwise have to rediscover from two profiles, and they are what the
    // reader will see next to the note.
    if (x.reasons && x.reasons.length) bits.push(`Already in common: ${x.reasons.join('; ')}`);
    return bits.join('\n');
  }).join('\n\n');

  let answer;
  try {
    const msg = await c.messages.create({
      model: MODEL,
      max_tokens: 2000,
      system: [
        { type: 'text', text: RANK_SYSTEM },
        // The reader's own profile is identical across every candidate and is
        // re-sent for every attendee who opens the tab, so it is cheap to cache
        // — same reasoning as the tagger caching its catalogue.
        { type: 'text', text: `THE READER\n${viewerProfile}`, cache_control: { type: 'ephemeral' } },
      ],
      output_config: { effort: 'low', format: { type: 'json_schema', schema: RANK_SCHEMA } },
      messages: [{ role: 'user', content: `CANDIDATES\n\n${body}` }],
    });
    if (msg.stop_reason === 'refusal') return candidates;
    const text = (msg.content || []).filter(b => b.type === 'text').map(b => b.text).join('');
    answer = JSON.parse(text);
  } catch (e) {
    console.error('match-ranker', e.message);
    return candidates;
  }

  // Anything past MAX_RERANK was never shown to the model and keeps its place
  // at the bottom, which is where the rules already put it.
  return [...applyRanking(list, answer), ...rest];
}

// ── what the model is allowed to read ───────────────────────
// The directory rows carry a name and, for a booth, a description. An
// attendee's headline is on registrants and is NOT in loadDirectory's SELECT —
// it is loaded here, for the shortlist only, rather than widened into a query
// four other callers make on every directory page. The shortlist is at most
// MAX_RERANK rows.
//
// Nothing else is added. No email, no phone, no registration answers: the
// tagger reads those because it is mapping a profile onto a category list the
// organizer wrote, and its output is a category. This one's output is a
// sentence an attendee reads about a stranger, and a sentence sourced from a
// stranger's dietary requirements is a different product.
export async function withProfiles(pool, event, candidates) {
  const ids = candidates.filter(c => c.kind === 'attendee').map(c => c.id);
  if (!ids.length) return candidates;
  const { rows } = await pool.query(
    `SELECT r.id, r.headline, t.name AS attendee_type
       FROM registrants r
       LEFT JOIN event_attendee_types t ON t.id = r.attendee_type_id
      WHERE r.event_id = $1 AND r.id = ANY($2::uuid[])`, [event.id, ids]);
  const by = new Map(rows.map(r => [String(r.id), r]));
  return candidates.map(c => {
    const extra = c.kind === 'attendee' ? by.get(String(c.id)) : null;
    return extra ? { ...c, headline: extra.headline, attendee_type: extra.attendee_type } : c;
  });
}

// The reader's own half of the prompt, built from the same profileText() the
// tagger uses so the two never describe a person differently.
export function viewerProfileText({ name, headline, attendee_type, interests = [] }) {
  const base = profileText({ kind: 'attendee', name, headline, attendee_type });
  return interests.length ? `${base}\nLooking for: ${interests.join(', ')}` : base;
}
