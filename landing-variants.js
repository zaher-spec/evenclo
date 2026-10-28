// landing-variants.js — which version of a section a visitor sees.
// Pure and import-free: section-renderer.js applies it, personalize.js builds
// the context, and scripts/test-landing-variants.mjs asserts it with no database.
//
// A variant lives on the section's own content (content.variants), so it rides
// the published snapshot, export/import and revision history the way
// content.i18n does. It changes words, never what is offered: only a
// section's own text fields can be set (the registry says which), never a
// list, a price, a link target's existence or a package.
//
//   { id, when: { source?, campaign?, channel? }, lang?, set: { <field>: <text> } }
//
// The context comes only from the request: utm_source, utm_campaign, and the
// channel of the referring site. Nothing about who the visitor is.

export const CHANNELS = ['linkedin', 'facebook', 'instagram', 'x', 'google', 'email', 'whatsapp', 'other'];

// The referring site, as a channel. Our own host is not a referrer.
export function channelOf(referrerHost, ownSuffix = '') {
  const h = String(referrerHost || '').toLowerCase();
  if (!h || (ownSuffix && h.endsWith(ownSuffix))) return '';
  if (/(^|\.)(linkedin\.com|lnkd\.in)$/.test(h)) return 'linkedin';
  if (/(^|\.)(facebook\.com|fb\.com|fb\.me|m\.facebook\.com)$/.test(h)) return 'facebook';
  if (/(^|\.)instagram\.com$/.test(h)) return 'instagram';
  if (/(^|\.)(x\.com|twitter\.com|t\.co)$/.test(h)) return 'x';
  if (/(^|\.)google\.[a-z.]+$/.test(h)) return 'google';
  if (/(^|\.)(wa\.me|whatsapp\.com)$/.test(h)) return 'whatsapp';
  if (/mail\./.test(h) || /(^|\.)(outlook\.live\.com|outlook\.office\.com)$/.test(h)) return 'email';
  return 'other';
}

const norm = (s) => String(s || '').trim().toLowerCase();

// The first variant whose every condition holds. A variant with no
// condition never matches: "everyone" is what the base content is for.
export function matchVariant(variants, ctx, lang = 'en') {
  if (!Array.isArray(variants) || !ctx) return null;
  for (const v of variants) {
    if (!v || !v.id || !v.when || typeof v.set !== 'object') continue;
    if (v.lang && v.lang !== lang) continue;
    const conds = Object.entries(v.when).filter(([, x]) => norm(x));
    if (!conds.length) continue;
    if (conds.every(([k, x]) => norm(ctx[k]) === norm(x))) return v;
  }
  return null;
}

// Content with the variant's words on top. Only `editable` keys are taken,
// only strings, and an empty string leaves the base text.
export function applyVariant(content, variant, editable) {
  if (!variant) return content;
  const out = { ...content };
  for (const k of editable || []) {
    const val = variant.set[k];
    if (typeof val === 'string' && val.trim()) out[k] = val;
  }
  return out;
}

// The fields a variant may set for a section type: its own short text
// fields, read from the registry entry (section-registry.js).
export function editableFields(registryEntry) {
  return ((registryEntry && registryEntry.fields) || [])
    .filter(f => ['text', 'textarea'].includes(f.type))
    .map(f => f.key);
}
