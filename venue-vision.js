// venue-vision.js
// The raster reader for Venue Maps 2.0's import pipeline
// (docs/VENUE_MAPS_2_SPEC.md §4, docs/VENUE_MAPS_2.md §4): an organizer drops a
// PNG or a scanned/exported PDF of a hall or venue plan and gets units, booths,
// amenities and walls back as a PROPOSAL, never an insert -- the same call
// seating-vision.js#readPlan makes for a hand-drawn seating chart, reused
// deliberately rather than growing a second "AI reads a plan" pattern.
//
// `sanitizeVenue()` is pure -- no SDK, no pool, no DOM -- which is why
// scripts/test-venue-vision.mjs asserts the whole fence with no database and
// no API key, the same split seating-vision.js and match-tagger.js use.

import Anthropic from '@anthropic-ai/sdk';

// Same model as seating-vision.js, for the same reason: this is reading a
// hand-drawn or scanned venue plan, sometimes annotated in Arabic.
const MODEL = 'claude-opus-5';
const MAX_UNITS = 300;
const MAX_BOOTHS = 2000;
const MAX_WALLS = 500;
const MAX_POLY_POINTS = 200;
export const MAX_BYTES = 8 * 1024 * 1024;

const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
const PDF_TYPE = 'application/pdf';
export function isReadableType(t) {
  return t === PDF_TYPE || IMAGE_TYPES.indexOf(t) >= 0;
}

let client = null;
export function visionReady() { return !!process.env.ANTHROPIC_API_KEY; }
function ai() {
  if (!visionReady()) return null;
  if (!client) client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  return client;
}

// ── pure ────────────────────────────────────────────────────

// The allowed amenity vocabulary. A kind the model invents (or a category
// this product cannot draw yet) is dropped rather than guessed at, the same
// rule seating-vision.js applies to a decor kind.
export const AMENITY_KINDS = ['wc', 'prayer', 'food', 'info', 'first_aid', 'atm',
  'entrance', 'exit', 'stairs', 'elevator', 'escalator', 'parking', 'registration'];
const AMENITY_SET = new Set(AMENITY_KINDS);

function pct(v, dflt = 0) {
  const n = Number(v);
  if (!Number.isFinite(n)) return dflt;
  return Math.round(Math.min(100, Math.max(0, n)) * 10) / 10;
}

function poly(pts) {
  const out = [];
  for (const p of Array.isArray(pts) ? pts : []) {
    if (!Array.isArray(p) || p.length < 2) continue;
    out.push([pct(p[0]), pct(p[1])]);
    if (out.length >= MAX_POLY_POINTS) break;
  }
  return out;
}

// THE fence. Everything the model says is re-typed here: an amenity kind that
// is not one of ours is dropped, every coordinate is clamped to the page
// rather than trusted, and every list is capped -- a property of this
// function, not of the prompt, same split seating-vision.js#sanitizePlan uses.
export function sanitizeVenue(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};

  const units = [];
  for (const u of Array.isArray(src.units) ? src.units : []) {
    if (!u || typeof u !== 'object') continue;
    const polygon = poly(u.polygon);
    if (polygon.length < 3) continue;       // not an outline
    const name = String(u.name == null ? '' : u.name).trim().replace(/\s+/g, ' ').slice(0, 80);
    units.push({ name, polygon });
    if (units.length >= MAX_UNITS) break;
  }

  const booths = [];
  for (const b of Array.isArray(src.booths) ? src.booths : []) {
    if (!b || typeof b !== 'object') continue;
    const code = String(b.code == null ? '' : b.code).trim().replace(/\s+/g, ' ').slice(0, 16);
    if (!code) continue;                    // a booth with no code is not a proposal, it's a guess
    booths.push({ code, x: pct(b.x), y: pct(b.y), w: pct(b.w, 5), h: pct(b.h, 5) });
    if (booths.length >= MAX_BOOTHS) break;
  }

  const amenities = [];
  for (const a of Array.isArray(src.amenities) ? src.amenities : []) {
    if (!a || typeof a !== 'object') continue;
    if (!AMENITY_SET.has(a.kind)) continue;
    amenities.push({ kind: a.kind, x: pct(a.x), y: pct(a.y) });
  }

  const walls = [];
  for (const w of Array.isArray(src.walls) ? src.walls : []) {
    if (!w || typeof w !== 'object') continue;
    const points = poly(w.points);
    if (points.length < 2) continue;        // a wall needs at least two ends
    walls.push({ points });
    if (walls.length >= MAX_WALLS) break;
  }

  return { units, booths, amenities, walls };
}

// ── the call ────────────────────────────────────────────────

const VENUE_SCHEMA = {
  type: 'object',
  properties: {
    units: {
      type: 'array',
      description: 'Every enclosed hall, room or unit outline visible on the plan.',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'The name or number printed on the unit, if any.' },
          polygon: {
            type: 'array',
            description: 'The outline as [x,y] percentage pairs of the whole image, in order around the shape.',
            items: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 },
          },
        },
        required: ['name', 'polygon'],
        additionalProperties: false,
      },
    },
    booths: {
      type: 'array',
      description: 'Every exhibitor booth or stand drawn as a numbered box.',
      items: {
        type: 'object',
        properties: {
          code: { type: 'string', description: 'The booth number or code printed on it, e.g. "A12".' },
          x: { type: 'number', description: 'Left edge, percentage of image width.' },
          y: { type: 'number', description: 'Top edge, percentage of image height.' },
          w: { type: 'number', description: 'Width, percentage of image width.' },
          h: { type: 'number', description: 'Height, percentage of image height.' },
        },
        required: ['code', 'x', 'y', 'w', 'h'],
        additionalProperties: false,
      },
    },
    amenities: {
      type: 'array',
      description: 'Fixed points of interest: toilets, a prayer room, food, an info desk, first aid, an ATM, entrances/exits, stairs, elevators, escalators, parking, a registration desk.',
      items: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: AMENITY_KINDS },
          x: { type: 'number' }, y: { type: 'number' },
        },
        required: ['kind', 'x', 'y'],
        additionalProperties: false,
      },
    },
    walls: {
      type: 'array',
      description: 'Structural walls and partitions, as polylines.',
      items: {
        type: 'object',
        properties: {
          points: {
            type: 'array',
            items: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 },
          },
        },
        required: ['points'],
        additionalProperties: false,
      },
    },
  },
  required: ['units', 'booths', 'amenities', 'walls'],
  additionalProperties: false,
};

const SYSTEM = `You read a venue or exhibition-hall plan -- a drawing, a scan or an exported PDF -- and list what is on it so an organizer can build a navigable map from it.

Rules:
- All coordinates are PERCENTAGES of the whole image: x and y are the top-left corner, w and h the size. The page is 0-100 in both directions. Getting these right matters more than anything else: the organizer drops your answer straight onto the drawing and it has to land on top of what it describes.
- A unit is any enclosed room, hall or space with a boundary drawn around it. Trace its outline as a polygon, in order around the shape.
- A booth is a smaller numbered box, usually inside an exhibition hall.
- List only amenities you can actually see a symbol or a label for: toilets, a prayer room, food, an info desk, first aid, an ATM, entrances/exits, stairs, elevators, escalators, parking, a registration desk.
- Walls are the structural lines of the building, not furniture or booth partitions.
- Do not return anything you cannot see on the page. A missing element is easy to add by hand; an invented one has to be found first.
- The plan may be labelled in Arabic or English, or both. Treat them the same and keep a label in the language it is printed in.`;

// One call, one page. Returns the sanitized proposal; a failure returns empty
// rather than throwing, because "we could not read it" is a normal outcome for
// a photo of a whiteboard and the organizer still has the editor.
export async function readVenue({ base64, mediaType, hint }) {
  const c = ai();
  const empty = { units: [], booths: [], amenities: [], walls: [] };
  if (!c) return { ...empty, error: 'AI reading is not configured on this deployment' };
  if (!isReadableType(mediaType)) return { ...empty, error: 'Upload a PNG, JPEG, WebP or PDF' };

  const doc = mediaType === PDF_TYPE
    ? { type: 'document', source: { type: 'base64', media_type: PDF_TYPE, data: base64 } }
    : { type: 'image', source: { type: 'base64', media_type: mediaType, data: base64 } };

  // Streamed because a large hall's answer is long and this model thinks
  // before it writes -- max_tokens covers both, and a non-streamed request
  // that size is how you meet an HTTP timeout instead of a venue plan.
  const stream = c.messages.stream({
    model: MODEL,
    max_tokens: 32000,
    system: SYSTEM,
    output_config: { format: { type: 'json_schema', schema: VENUE_SCHEMA } },
    messages: [{
      role: 'user',
      content: [doc, {
        type: 'text',
        text: `List the units, booths, amenities and walls on this plan.${hint ? `\n\nThe organizer says: ${String(hint).slice(0, 400)}` : ''}`,
      }],
    }],
  });

  const msg = await stream.finalMessage();
  if (msg.stop_reason === 'refusal') return { ...empty, error: 'That file could not be read' };
  const text = (msg.content || []).filter(b => b.type === 'text').map(b => b.text).join('');
  let parsed;
  try { parsed = JSON.parse(text); } catch { return { ...empty, error: 'That file could not be read as a venue plan' }; }
  return sanitizeVenue(parsed);
}
