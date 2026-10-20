// Pure spec logic for exhibit packages. No DB, no express — unit-testable.
//
// Two vocabularies, deliberately kept apart:
//   ENTITLEMENT = what the buyer receives  (floor space, badges, a logo slot)
//   REQUIREMENT = what the buyer must submit (the artwork, the logo file, a POC)
// They are not 1:1 — "2 lead-retrieval licences" implies nothing to submit, and
// a POC is required regardless of entitlements.

// The stand-type catalogue lives with the geometry that draws it, so the
// package editor's dropdown and the 3D renderer can't disagree about what
// "shell scheme" means.
import { STAND_TYPES } from '../booth-3d.js';

export const ENTITLEMENT_KINDS = {
  booth_space: {
    label: 'Floor space',
    v1: true,
    // Presence of this is what makes a package consume floor inventory.
    // stand_type/model_url are how the stand LOOKS in the 3D plan; they ride
    // this config rather than earning columns, because a package is exactly
    // the thing that means "Gold 6x3, shell scheme". Both optional — without
    // them booth-3d.js extrudes a shell scheme from the geometry, which is
    // what every event that predates 3D gets for free.
    fields: ['width_cm', 'height_cm', 'selection_mode', 'stand_type', 'model_url'],
  },
  staff_badges:   { label: 'Staff badges', v1: true, fields: [] },
  logo_placement: { label: 'Logo placement', fields: ['surfaces'] },
  session_slot:   { label: 'Speaking slot', fields: ['duration_min', 'track'] },
  attendee_passes:{ label: 'Attendee passes', fields: ['attendee_type_id'] },
  lead_retrieval: { label: 'Lead retrieval licences', fields: [] },
  ad_placement:   { label: 'Advertising', fields: ['surface', 'dimensions'] },
  bag_insert:     { label: 'Bag insert', fields: [] },
  // Attendee steering (migration 102): a share of the For You feed and pushes
  // sends interested attendees to this stand, measured against a holdout.
  // Budget = quantity × config.visits incremental visits.
  steering_boost: { label: 'Visit boost', fields: ['visits'] },
};

// Staff badges are deliberately NOT a requirement kind here — the exhibitor
// portal's own "Stand staff" card (routes/exhibitor-portal.js) already owns
// that roster end-to-end (allowance, add/remove, badge/QR creation), so a
// separate "badges" requirement would just be a second, unsynced place to
// manage the same thing.
export const REQUIREMENT_KINDS = {
  graphic_print:   { label: 'Print graphic', file: true },
  graphic_digital: { label: 'Screen graphic', file: true },
  video:           { label: 'Video', file: true },
  logo:            { label: 'Logo', file: true },
  document:        { label: 'Document', file: true },
  text:            { label: 'Text', file: false },
  contact:         { label: 'Contact', file: false },
  url:             { label: 'Link', file: false },
  acknowledgement: { label: 'Acknowledgement', file: false },
};

const MM_PER_INCH = 25.4;

// Print artwork is specified physically; pixels are DERIVED and shown to the
// vendor, never typed by the tenant. A 5000mm panel at 100 DPI is ~19685px —
// asking anyone to enter that by hand is how you get a 4000px file back.
export function derivePixels(spec) {
  const dpi = Number(spec?.min_dpi) || 0;
  const scale = Number(spec?.scale) || 1;
  const w = Number(spec?.width_mm) || 0;
  const h = Number(spec?.height_mm) || 0;
  if (!dpi || !w || !h) return null;
  const bleed = Number(spec?.bleed_mm) || 0;
  const totalW = (w + bleed * 2) * scale;
  const totalH = (h + bleed * 2) * scale;
  return {
    width_px: Math.ceil((totalW / MM_PER_INCH) * dpi),
    height_px: Math.ceil((totalH / MM_PER_INCH) * dpi),
    // At half scale you must double the DPI for the same output resolution —
    // the single most common template mistake in the trade.
    effective_dpi: Math.round(dpi / scale),
  };
}

export function describeSpec(kind, spec) {
  if (kind === 'graphic_print') {
    const px = derivePixels(spec);
    if (!px) return 'Incomplete print spec';
    const parts = [`${spec.width_mm}×${spec.height_mm}mm at ${spec.min_dpi} DPI`,
      `minimum ${px.width_px}×${px.height_px} px`];
    if (spec.bleed_mm) parts.push(`${spec.bleed_mm}mm bleed`);
    if (spec.color_mode) parts.push(spec.color_mode);
    if (Number(spec.scale) && Number(spec.scale) !== 1) parts.push(`built at ${spec.scale}× scale`);
    return parts.join(' · ');
  }
  if (kind === 'graphic_digital') return `${spec.width_px}×${spec.height_px} px${spec.color_mode ? ' · ' + spec.color_mode : ''}`;
  if (kind === 'video') {
    const p = [];
    if (spec.width_px && spec.height_px) p.push(`${spec.width_px}×${spec.height_px}`);
    if (spec.max_duration_s) p.push(`max ${spec.max_duration_s}s`);
    if (spec.container?.length) p.push(spec.container.join('/').toUpperCase());
    return p.join(' · ') || 'Video';
  }
  if (kind === 'logo') {
    const p = [];
    if (spec.formats?.length) p.push(spec.formats.join('/').toUpperCase());
    if (spec.min_px) p.push(`min ${spec.min_px}px`);
    if (spec.transparent_bg) p.push('transparent background');
    return p.join(' · ') || 'Logo';
  }
  return REQUIREMENT_KINDS[kind]?.label || kind;
}

export function validateEntitlement(kind, quantity, config = {}) {
  const def = ENTITLEMENT_KINDS[kind];
  if (!def) return { ok: false, error: `Unknown entitlement "${kind}"` };
  const q = Number(quantity);
  if (!Number.isInteger(q) || q < 1) return { ok: false, error: 'Quantity must be a whole number of at least 1' };
  if (kind === 'booth_space') {
    if (!(Number(config.width_cm) > 0) || !(Number(config.height_cm) > 0)) {
      return { ok: false, error: 'Floor space needs a width and height in cm' };
    }
    const sel = config.selection_mode || 'model';
    if (!['model', 'unit'].includes(sel)) return { ok: false, error: 'selection_mode must be "model" or "unit"' };
    if (q !== 1) return { ok: false, error: 'A package carries at most one floor space — sell two booths as two packages' };
    if (config.stand_type && !STAND_TYPES[config.stand_type]) {
      return { ok: false, error: `Unknown stand type "${config.stand_type}"` };
    }
    // The 3D plan hands this to a loader on a public page, so it is a trust
    // boundary like the profile links in packages/sales.js — http(s) only.
    if (config.model_url && !/^https?:\/\//i.test(String(config.model_url))) {
      return { ok: false, error: 'Stand model must be an http(s) URL' };
    }
  }
  if (kind === 'steering_boost') {
    const v = Number(config.visits);
    if (!Number.isInteger(v) || v < 10 || v > 100000) return { ok: false, error: 'A visit boost needs a number of visits from 10 to 100,000' };
  }
  return { ok: true };
}

export function validateRequirement({ key, kind, label, spec = {} }) {
  if (!REQUIREMENT_KINDS[kind]) return { ok: false, error: `Unknown requirement type "${kind}"` };
  if (!/^[a-z0-9_]{1,64}$/.test(String(key || ''))) {
    return { ok: false, error: 'Key must be lowercase letters, numbers and underscores (it is the stable identity used to deduplicate across packages)' };
  }
  if (!String(label || '').trim()) return { ok: false, error: 'Label is required' };

  if (kind === 'graphic_print') {
    for (const f of ['width_mm', 'height_mm', 'min_dpi']) {
      if (!(Number(spec[f]) > 0)) return { ok: false, error: `Print graphics need a ${f.replace('_', ' ')}` };
    }
    if (spec.color_mode && !['CMYK', 'RGB'].includes(spec.color_mode)) return { ok: false, error: 'color_mode must be CMYK or RGB' };
    const px = derivePixels(spec);
    // Guard-rail against the exact mistake in the original brief: a spec that
    // looks fine but resolves to an unprintable file.
    if (px && px.effective_dpi < 72) return { ok: false, error: `That resolves to ~${px.effective_dpi} DPI at full size, which prints blurry. Raise min_dpi or lower the scale.` };
  }
  if (kind === 'graphic_digital') {
    if (!(Number(spec.width_px) > 0) || !(Number(spec.height_px) > 0)) return { ok: false, error: 'Screen graphics need width_px and height_px' };
  }
  if (kind === 'video') {
    if (spec.max_duration_s && spec.min_duration_s && Number(spec.min_duration_s) > Number(spec.max_duration_s)) {
      return { ok: false, error: 'min_duration_s cannot exceed max_duration_s' };
    }
  }
  if (REQUIREMENT_KINDS[kind].file) {
    const fmts = spec.formats || spec.container;
    if (fmts && !Array.isArray(fmts)) return { ok: false, error: 'formats must be a list' };
    if (spec.max_file_mb && !(Number(spec.max_file_mb) > 0)) return { ok: false, error: 'max_file_mb must be positive' };
  }
  return { ok: true };
}

// The union a buyer of `packages` actually owes us. Deduplicated by key, taking
// the earliest deadline and remembering which packages contributed — so the
// portal asks for a logo once even when three packages want it.
export function mergeRequirements(packagesWithReqs) {
  const byKey = new Map();
  for (const p of packagesWithReqs) {
    for (const r of p.requirements || []) {
      const hit = byKey.get(r.key);
      if (!hit) {
        byKey.set(r.key, { ...r, source_package_ids: [p.id] });
        continue;
      }
      hit.source_package_ids.push(p.id);
      hit.required = hit.required || r.required;
      const a = r.due_offset_days, b = hit.due_offset_days;
      if (a != null && (b == null || a < b)) hit.due_offset_days = a;
    }
  }
  return [...byKey.values()].sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));
}

// Entitlements aggregate across packages: 2 packages x 4 badges = 8 badges.
export function mergeEntitlements(packagesWithEnts) {
  const out = new Map();
  for (const p of packagesWithEnts) {
    for (const e of p.entitlements || []) {
      const hit = out.get(e.kind);
      if (!hit) { out.set(e.kind, { kind: e.kind, quantity: e.quantity, configs: [e.config || {}] }); continue; }
      hit.quantity += e.quantity;
      hit.configs.push(e.config || {});
    }
  }
  return [...out.values()];
}

export function hasBoothSpace(entitlements = []) {
  return entitlements.some(e => e.kind === 'booth_space');
}
