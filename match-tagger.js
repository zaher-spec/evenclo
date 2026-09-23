// match-tagger.js
// The AI half of matchmaking (migration 070).
//
// It does ONE thing: read the free text a party already gave us and map it onto
// the organizer's own `event_interests` list. It does not rank, it does not
// write reasons, it does not talk to the attendee. Everything it produces is a
// `registrant_interests` / `exhibitor_interests` row with source='inferred',
// which the existing rules engine then scores exactly as it scores a picked
// one, only lower (see matchmaking.js DEFAULT_WEIGHTS.interestInferred).
//
// Why a tagger and not a re-ranker: rankCandidates() refuses to suggest anybody
// with no reason, and on a real event most people never open the interest
// picker. The list is empty before it is badly ordered. Re-ranking an empty
// list is worth nothing; filling it is worth the whole feature.
//
// Three properties keep this from becoming a liability:
//
//   1. The model picks BY NUMBER from a numbered catalogue, and pickValid()
//      drops anything out of range. It cannot invent a category, so matching
//      still runs on the shared vocabulary rather than on spelling — which is
//      the rule migration 061 exists to enforce.
//   2. It never touches a party who picked their own interests. A guess is a
//      gap-filler, never a correction.
//   3. It runs from a button, in batches, once per profile per text change —
//      never on the request path. There is no queue in this codebase and this
//      is not the feature that should invent one.
//
// pickValid(), profileText() and profileHash() are pure — no pool, no SDK — the
// same split matchmaking.js and leaderboard.js use, and the reason
// scripts/test-match-tagger.mjs can assert the fence with no database and no
// API key.

import Anthropic from '@anthropic-ai/sdk';
import { createHash } from 'node:crypto';

// Opus for the same reason the site chatbot uses it: this reads a doctor's
// half-finished job title in Arabic and decides what a congress should match
// them on. `effort: 'low'` is the cost lever, not a smaller model.
const MODEL = 'claude-opus-5';
const BATCH = 25;          // profiles per call — the catalogue is the expensive half
const MAX_TAGS = 6;        // per profile. More than this and everyone matches everyone.
const MAX_CATALOGUE = 120; // beyond this the numbering itself gets unreliable

let client = null;
export function aiReady() { return !!process.env.ANTHROPIC_API_KEY; }
function ai() {
  if (!aiReady()) return null;
  if (!client) client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  return client;
}

// ── pure ────────────────────────────────────────────────────

// Everything we know about a party as one block of text. Deliberately labelled
// line-per-fact rather than prose: the model reads "Job title: Consultant
// Cardiologist" far more reliably than a sentence we glued together, and the
// labels are the organizer's own question wording.
export function profileText(p) {
  const bits = [];
  const add = (label, v) => {
    const s = String(v ?? '').trim().replace(/\s+/g, ' ');
    if (s && s.length > 1) bits.push(`${label}: ${s.slice(0, 300)}`);
  };
  add(p.kind === 'exhibitor' ? 'Company' : 'Name', p.name);
  add('Headline', p.headline);
  add('Attendee type', p.attendee_type);
  add('About', p.description);
  for (const a of p.answers || []) add(a.label || 'Answer', a.value);
  for (const pr of p.products || []) add('Sells', pr);
  return bits.join('\n').slice(0, 2000);
}

// Not a "have we done this" flag — a "has anything changed" one. An attendee
// who fixes their job title gets re-read; one who did nothing is free.
export function profileHash(text) {
  return createHash('sha256').update(text || '').digest('hex').slice(0, 32);
}

// THE fence. The model answers with numbers into the catalogue we sent it;
// anything that is not a real position is dropped rather than guessed at. This
// is what makes "the model cannot invent an interest" a property of the code
// instead of a property of the prompt.
export function pickValid(raw, catalogue, max = MAX_TAGS) {
  const out = [];
  for (const n of Array.isArray(raw) ? raw : []) {
    const i = Number(n);
    if (!Number.isInteger(i) || i < 1 || i > catalogue.length) continue;
    const id = catalogue[i - 1].id;
    if (out.includes(id)) continue;
    out.push(id);
    if (out.length >= max) break;
  }
  return out;
}

// ── the call ────────────────────────────────────────────────

const TAG_SCHEMA = {
  type: 'object',
  properties: {
    assignments: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          ref: { type: 'string', description: 'The profile reference exactly as given.' },
          categories: {
            type: 'array',
            items: { type: 'integer' },
            description: 'Category numbers from the list. Empty if none genuinely apply.',
          },
        },
        required: ['ref', 'categories'],
        additionalProperties: false,
      },
    },
  },
  required: ['assignments'],
  additionalProperties: false,
};

const TAG_SYSTEM = `You match people and companies at a professional event to the event's own list of interest categories, so the event can recommend who they should meet.

You are given a numbered list of categories and a batch of profiles. For each profile, return the numbers of the categories that genuinely describe what that person is looking for, or what that company sells.

Rules:
- Only use numbers from the list. Never invent a category.
- Return at most ${MAX_TAGS} per profile, best first.
- Return an empty list when nothing genuinely applies. A wrong category is worse than none: it puts two people in a room who have nothing to discuss.
- Judge on what the profile actually says. Do not guess from a person's name, their gender, their nationality, or the language they wrote in.
- Profiles may be in Arabic or English, and one profile may mix both. Treat them the same.
- Return exactly one entry per profile, using the ref given.`;

// One call, one batch. Returns Map<ref, interestId[]>; a profile the model left
// out simply gets no tags, which is the same as it having none.
async function tagBatch(catalogue, profiles) {
  const c = ai();
  if (!c) return new Map();

  const list = catalogue.map((x, i) => `${i + 1}. ${x.label}`).join('\n');
  const body = profiles.map(p => `### ${p.ref}\n${p.text}`).join('\n\n');

  const msg = await c.messages.create({
    model: MODEL,
    max_tokens: 4000,
    system: [
      // The catalogue is identical across every batch of a run and is the
      // larger half of the prompt, so it is cached rather than re-read 40 times
      // for a 1,000-attendee event.
      { type: 'text', text: TAG_SYSTEM },
      { type: 'text', text: `CATEGORIES\n${list}`, cache_control: { type: 'ephemeral' } },
    ],
    output_config: { effort: 'low', format: { type: 'json_schema', schema: TAG_SCHEMA } },
    messages: [{ role: 'user', content: `PROFILES\n\n${body}` }],
  });

  const out = new Map();
  if (msg.stop_reason === 'refusal') return out;
  const text = (msg.content || []).filter(b => b.type === 'text').map(b => b.text).join('');
  let parsed;
  try { parsed = JSON.parse(text); } catch { return out; }
  for (const a of parsed?.assignments || []) {
    if (!a || typeof a.ref !== 'string') continue;
    out.set(a.ref, pickValid(a.categories, catalogue));
  }
  return out;
}

// ── loading what there is to read ───────────────────────────
// One query per kind. Both skip anyone who picked their own interests — the
// tagger fills gaps and never argues with a human.

async function loadAttendees(pool, event) {
  const { rows } = await pool.query(
    `SELECT r.id, r.full_name AS name, r.headline, r.tagged_hash,
            t.name AS attendee_type,
            COALESCE((SELECT json_agg(json_build_object('label', COALESCE(f.label, f.field_key), 'value', rr.value)
                                        ORDER BY f.sort_order)
                        FROM registration_responses rr
                        JOIN event_registration_fields f ON f.id = rr.field_id
                       WHERE rr.registrant_id = r.id
                         AND f.field_type NOT IN ('email','phone','file','meetings','hidden')), '[]'::json) AS answers
       FROM registrants r
       LEFT JOIN event_attendee_types t ON t.id = r.attendee_type_id
      WHERE r.event_id = $1 AND r.exhibitor_id IS NULL AND r.status = 'confirmed'
        AND NOT EXISTS (SELECT 1 FROM registrant_interests ri
                         WHERE ri.registrant_id = r.id AND ri.source = 'picked')
      ORDER BY r.registered_at`, [event.id]);
  return rows.map(r => ({ ...r, kind: 'attendee', answers: r.answers || [] }));
}

async function loadExhibitors(pool, event) {
  const { rows } = await pool.query(
    `SELECT x.id, x.company_name AS name, x.description, x.tagged_hash,
            COALESCE((SELECT json_agg(TRIM(CONCAT(p.name, ' ', COALESCE(p.description, ''))) ORDER BY p.sort_order)
                        FROM exhibitor_products p WHERE p.exhibitor_id = x.id), '[]'::json) AS products
       FROM exhibitors x
      WHERE x.event_id = $1 AND x.status = 'active'
        AND NOT EXISTS (SELECT 1 FROM exhibitor_interests xi
                         WHERE xi.exhibitor_id = x.id AND xi.source = 'picked')
      ORDER BY x.company_name`, [event.id]);
  return rows.map(r => ({ ...r, kind: 'exhibitor', products: (r.products || []).slice(0, 20) }));
}

export async function loadCatalogue(pool, event) {
  const { rows } = await pool.query(
    `SELECT id, label FROM event_interests
      WHERE event_id = $1 AND active ORDER BY sort_order, label LIMIT ${MAX_CATALOGUE}`, [event.id]);
  return rows;
}

// ── the run ─────────────────────────────────────────────────
// Called from a button on matchmaking.html, never from a request path. Returns
// what it did in the shape the page reports, including the profiles it skipped
// and why — an organizer pressing "tag 340 people" is owed the arithmetic.
export async function tagEvent(pool, event, { kind = 'both', limit = 400 } = {}) {
  if (!aiReady()) return { error: 'AI tagging is not configured on this server.' };
  const catalogue = await loadCatalogue(pool, event);
  if (!catalogue.length) {
    return { error: 'Add some interest categories first — there is nothing to match on.' };
  }

  const parties = [];
  if (kind !== 'exhibitors') parties.push(...await loadAttendees(pool, event));
  if (kind !== 'attendees')  parties.push(...await loadExhibitors(pool, event));

  // Text first, then the cheap skip. An event re-run the next morning does one
  // query and no model calls at all.
  const todo = [];
  let unchanged = 0, empty = 0;
  for (const p of parties) {
    const text = profileText(p);
    if (text.length < 12) { empty++; continue; }   // a name and nothing else
    const hash = profileHash(text);
    if (hash === p.tagged_hash) { unchanged++; continue; }
    todo.push({ ...p, text, hash, ref: `${p.kind[0]}${todo.length + 1}` });
    if (todo.length >= limit) break;
  }

  let tagged = 0, applied = 0, failed = 0;
  for (let i = 0; i < todo.length; i += BATCH) {
    const batch = todo.slice(i, i + BATCH);
    let result;
    try {
      result = await tagBatch(catalogue, batch);
    } catch (e) {
      console.error('match-tagger batch', e.message);
      failed += batch.length;
      continue;
    }
    for (const p of batch) {
      const ids = result.get(p.ref) || [];
      await writeTags(pool, p, ids);
      tagged++;
      applied += ids.length;
    }
  }

  return {
    considered: parties.length,
    tagged, applied, failed, unchanged,
    skipped_no_text: empty,
    remaining: Math.max(0, todo.length === limit ? parties.length - unchanged - empty - todo.length : 0),
  };
}

// Delete-then-insert, scoped to source='inferred'. That clause is the reason a
// re-run cannot lose a person's own picks, and it is why a profile that now
// reads as nothing correctly ends up with no tags rather than yesterday's.
async function writeTags(pool, p, ids) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    if (p.kind === 'exhibitor') {
      await c.query(`DELETE FROM exhibitor_interests WHERE exhibitor_id = $1 AND source = 'inferred'`, [p.id]);
      for (const id of ids) {
        await c.query(
          `INSERT INTO exhibitor_interests (exhibitor_id, interest_id, source) VALUES ($1,$2,'inferred')
           ON CONFLICT DO NOTHING`, [p.id, id]);
      }
      await c.query(`UPDATE exhibitors SET tagged_hash = $2 WHERE id = $1`, [p.id, p.hash]);
    } else {
      await c.query(`DELETE FROM registrant_interests WHERE registrant_id = $1 AND source = 'inferred'`, [p.id]);
      for (const id of ids) {
        await c.query(
          `INSERT INTO registrant_interests (registrant_id, interest_id, source) VALUES ($1,$2,'inferred')
           ON CONFLICT DO NOTHING`, [p.id, id]);
      }
      await c.query(`UPDATE registrants SET tagged_hash = $2 WHERE id = $1`, [p.id, p.hash]);
    }
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

// Undo. Not a nicety: an organizer who does not trust the guesses needs one
// button that makes the event exactly what it was, or they will never press the
// first one.
export async function clearInferred(pool, event) {
  const a = await pool.query(
    `DELETE FROM registrant_interests ri USING registrants r
      WHERE r.id = ri.registrant_id AND r.event_id = $1 AND ri.source = 'inferred'`, [event.id]);
  const x = await pool.query(
    `DELETE FROM exhibitor_interests xi USING exhibitors e
      WHERE e.id = xi.exhibitor_id AND e.event_id = $1 AND xi.source = 'inferred'`, [event.id]);
  await pool.query(`UPDATE registrants SET tagged_hash = NULL WHERE event_id = $1`, [event.id]);
  await pool.query(`UPDATE exhibitors  SET tagged_hash = NULL WHERE event_id = $1`, [event.id]);
  return { attendees: a.rowCount, exhibitors: x.rowCount };
}

// ── the starter vocabulary ──────────────────────────────────
// An event with no event_interests rows gets no matching at all — every
// suggestion list on it is empty and always will be. That is the cheapest thing
// AI fixes here, and it is one call.
//
// It returns LABELS and inserts nothing. The organizer edits the list and posts
// it through the endpoint that already exists, because a matching vocabulary
// somebody skimmed is worth more than one that appeared.
const LIST_SCHEMA = {
  type: 'object',
  properties: {
    categories: { type: 'array', items: { type: 'string' } },
  },
  required: ['categories'],
  additionalProperties: false,
};

export async function suggestInterests(event, { count = 20 } = {}) {
  const c = ai();
  if (!c) return { error: 'AI is not configured on this server.' };

  const about = [
    `Event: ${event.name || ''}`,
    event.tagline ? `Tagline: ${event.tagline}` : '',
    event.description ? `About: ${String(event.description).replace(/<[^>]*>/g, ' ').slice(0, 1500)}` : '',
    event.venue_name ? `Venue: ${event.venue_name}` : '',
  ].filter(Boolean).join('\n');

  const msg = await c.messages.create({
    model: MODEL,
    max_tokens: 2000,
    system: `You set up the matchmaking vocabulary for a professional event: the list of interest categories that attendees pick from to say what they are looking for, and exhibitors pick from to say what they sell.

Write about ${count} categories for the event described.

Rules:
- Each is a short noun phrase, 1-4 words, title case. "Cold chain logistics", not "I am looking for cold chain logistics solutions".
- They must be things a BUYER would look for and a SELLER would offer. Not job titles, not session topics, not audience segments.
- Cover the event's actual sectors, spread across them rather than ten shades of one.
- No duplicates and no overlaps.
- Write them in the language the event describes itself in.`,
    output_config: { effort: 'low', format: { type: 'json_schema', schema: LIST_SCHEMA } },
    messages: [{ role: 'user', content: about || 'A general business trade show.' }],
  });

  if (msg.stop_reason === 'refusal') return { labels: [] };
  const text = (msg.content || []).filter(b => b.type === 'text').map(b => b.text).join('');
  let parsed;
  try { parsed = JSON.parse(text); } catch { return { labels: [] }; }
  const labels = (parsed?.categories || [])
    .map(s => String(s || '').trim().slice(0, 80))
    .filter(Boolean)
    .slice(0, 60);
  return { labels: [...new Set(labels)] };
}
