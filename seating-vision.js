// seating-vision.js
// "We already have the floor plan as a PDF." Reads a venue's own seating chart
// and proposes the tables, rows and decor on it, so an organizer places 240
// tables by correcting a drawing instead of dragging 240 boxes.
//
// It is a PROPOSAL, never an insert. `readPlan()` returns rows; the organizer
// looks at them on the canvas and presses Insert, which goes through the same
// validated import endpoint a hand-drawn plan would. Same call as
// match-tagger.js#suggestInterests: the cheapest thing AI does here is the blank
// page, and a model that silently created 240 tables would be the most expensive.
//
// `sanitizePlan()` is pure -- no SDK, no pool, no DOM -- which is why
// scripts/test-seating-vision.mjs asserts the whole fence with no database and
// no API key, the same split matchmaking.js and match-tagger.js use.

import Anthropic from '@anthropic-ai/sdk';
import { DECOR_KINDS } from './seat-decor.js';

// Opus for the same reason the tagger uses it: this is reading a hand-drawn
// ballroom diagram, sometimes annotated in Arabic, and deciding what is a table.
const MODEL = 'claude-opus-5';
const MAX_GROUPS = 300;   // a large ballroom is ~200 tables; past this it guessed
const MAX_DECOR  = 120;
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

const DECOR_SET = DECOR_KINDS.map(k => k.kind);

function num(v, dflt, lo, hi) {
  const n = Number(v);
  if (!Number.isFinite(n)) return dflt;
  return Math.round(Math.min(hi, Math.max(lo, n)) * 10) / 10;
}

// {x,y,w,h,rot} in percent, clamped to stay on the canvas -- the same shape and
// the same clamping routes/seating-admin.js applies to a drag, because a model
// that answers 118% is making the same near-miss a mouse does.
function geo(o) {
  const w = num(o && o.w, 12, 1, 100);
  const h = num(o && o.h, 12, 1, 100);
  return {
    x: num(o && o.x, 0, 0, 100 - w),
    y: num(o && o.y, 0, 0, 100 - h),
    w, h,
    rot: Math.round(num(o && o.rot, 0, -360, 360)) % 360,
  };
}

// THE fence. Everything the model says is re-typed here: a kind that is not one
// of ours is dropped, a seat count is clamped rather than trusted, a label is
// trimmed to something that fits on a badge, and the whole answer is capped. A
// model cannot invent a decor kind, a 4,000-seat table or a plan with 30,000
// items, and that is a property of this function rather than of the prompt.
export function sanitizePlan(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const groups = [], decor = [];

  for (const g of Array.isArray(src.groups) ? src.groups : []) {
    if (!g || typeof g !== 'object') continue;
    const kind = g.kind === 'row' ? 'row' : 'table';
    const label = String(g.label == null ? '' : g.label).trim().replace(/\s+/g, ' ').slice(0, 24);
    if (!label) continue;                       // a seat label is label || seat_no
    groups.push({
      kind, label,
      seat_count: Math.min(200, Math.max(1, parseInt(g.seat_count, 10) || 8)),
      geometry: geo(g),
    });
    if (groups.length >= MAX_GROUPS) break;
  }

  for (const d of Array.isArray(src.decor) ? src.decor : []) {
    if (!d || typeof d !== 'object') continue;
    if (DECOR_SET.indexOf(d.kind) < 0) continue;
    decor.push({
      kind: d.kind,
      text: String(d.text == null ? '' : d.text).trim().slice(0, 40) || null,
      geometry: geo(d),
    });
    if (decor.length >= MAX_DECOR) break;
  }

  // Two groups sharing a label is legal now (row S twice), but two IDENTICAL
  // labels the model produced by reading the same table twice is a duplicate, and
  // the import would hand them overlapping seat numbers. Numbering is decided at
  // import; here we only refuse an exact repeat of label + position.
  const seen = new Set();
  const unique = groups.filter(g => {
    const key = `${g.label}|${Math.round(g.geometry.x)}|${Math.round(g.geometry.y)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  return { groups: unique, decor };
}

// ── the call ────────────────────────────────────────────────

const PLAN_SCHEMA = {
  type: 'object',
  properties: {
    groups: {
      type: 'array',
      description: 'Every seating table and every row of seats visible on the plan.',
      items: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['table', 'row'], description: 'A round/banquet table, or a straight row of chairs.' },
          label: { type: 'string', description: 'The name printed on the plan: "12", "T4", "A". Keep the plan\'s own wording.' },
          seat_count: { type: 'integer', description: 'Chairs at this table or in this row. Count them if drawn; otherwise say 8 for a table.' },
          x: { type: 'number', description: 'Left edge, as a percentage of the image width (0-100).' },
          y: { type: 'number', description: 'Top edge, as a percentage of the image height (0-100).' },
          w: { type: 'number', description: 'Width as a percentage of the image width.' },
          h: { type: 'number', description: 'Height as a percentage of the image height.' },
          rot: { type: 'integer', description: 'Rotation in degrees, 0 when level.' },
        },
        required: ['kind', 'label', 'seat_count', 'x', 'y', 'w', 'h', 'rot'],
        additionalProperties: false,
      },
    },
    decor: {
      type: 'array',
      description: 'Fixed features of the room, not seats.',
      items: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: DECOR_SET },
          text: { type: 'string', description: 'The words on it, if any. Empty otherwise.' },
          x: { type: 'number' }, y: { type: 'number' },
          w: { type: 'number' }, h: { type: 'number' },
          rot: { type: 'integer' },
        },
        required: ['kind', 'text', 'x', 'y', 'w', 'h', 'rot'],
        additionalProperties: false,
      },
    },
  },
  required: ['groups', 'decor'],
  additionalProperties: false,
};

const SYSTEM = `You read a venue's seating chart -- a drawing, a scan or an exported PDF -- and list what is on it so an event organizer can assign guests to those seats.

Return every table and every row of seats, with where each one sits on the page.

Rules:
- All coordinates are PERCENTAGES of the whole image: x and y are the top-left corner, w and h the size. The page is 0-100 in both directions. Getting these right matters more than anything else: the organizer drops your answer straight onto the drawing and it has to land on top of what it describes.
- A round or square table with chairs around it is "table". A straight line of chairs facing one way is "row".
- Use the label printed on the plan, exactly as printed. If a table is numbered 12, the label is "12", not "Table 12". If nothing is printed, number them in reading order.
- Count the chairs actually drawn. If the chairs are not drawn, use 8 for a table and count the row's length in chairs if you can; otherwise say 20.
- List the stage, doors, gates, stairs, fences, exits and standing text as decor. Do not invent features that are not drawn.
- Do not return anything you cannot see on the page. A missing table is easy to add by hand; an invented one has to be found first.
- The plan may be labelled in Arabic or English, or both. Treat them the same and keep the label in the language it is printed in.`;

// One call, one page. Returns the sanitized proposal; a failure returns empty
// rather than throwing, because "we could not read it" is a normal outcome for a
// photo of a whiteboard and the organizer still has the editor.
export async function readPlan({ base64, mediaType, hint }) {
  const c = ai();
  if (!c) return { groups: [], decor: [], error: 'AI reading is not configured on this deployment' };
  if (!isReadableType(mediaType)) return { groups: [], decor: [], error: 'Upload a PNG, JPEG, WebP or PDF' };

  const doc = mediaType === PDF_TYPE
    ? { type: 'document', source: { type: 'base64', media_type: PDF_TYPE, data: base64 } }
    : { type: 'image', source: { type: 'base64', media_type: mediaType, data: base64 } };

  // Streamed because a 200-table ballroom is a long answer and this model thinks
  // before it writes -- max_tokens covers both, and a non-streamed request that
  // size is how you meet an HTTP timeout instead of a floor plan.
  const stream = c.messages.stream({
    model: MODEL,
    max_tokens: 32000,
    system: SYSTEM,
    output_config: { format: { type: 'json_schema', schema: PLAN_SCHEMA } },
    messages: [{
      role: 'user',
      content: [doc, {
        type: 'text',
        text: `List the seating on this plan.${hint ? `\n\nThe organizer says: ${String(hint).slice(0, 400)}` : ''}`,
      }],
    }],
  });

  const msg = await stream.finalMessage();
  if (msg.stop_reason === 'refusal') return { groups: [], decor: [], error: 'That file could not be read' };
  const text = (msg.content || []).filter(b => b.type === 'text').map(b => b.text).join('');
  let parsed;
  try { parsed = JSON.parse(text); } catch { return { groups: [], decor: [], error: 'That file could not be read as a seating plan' }; }
  return sanitizePlan(parsed);
}
