// Test fixtures built FROM section-registry.js rather than hand-written, so a
// new field or section type is exercised the moment it's declared — no fixture
// file to forget to update. Shared by test-classnames / test-editor-bridge /
// (later) test-knobs and test-variants.
import { SECTIONS } from '../../section-registry.js';

const SAMPLE = {
  text: 'Sample text',
  textarea: 'A slightly longer sample sentence for this field.',
  url: 'https://example.com',
  image: 'https://example.com/image.jpg',
  // `lines` is edited as a textarea but stored as an array (page-editor splits
  // on newline), and every renderer .map()s it.
  lines: ['First line', 'Second line', 'Third line'],
  number: 3,
  checkbox: true,
};

function valueFor(f, i) {
  if (f.type === 'list') return [itemOf(f.itemFields, 0), itemOf(f.itemFields, 1)];
  if (f.type === 'select') {
    // optionsFrom choices are event data the renderer treats as "not chosen"
    // when blank, which is the honest default for a fixture.
    return Array.isArray(f.options) && f.options.length ? f.options[0][0] : '';
  }
  const v = SAMPLE[f.type];
  if (Array.isArray(v)) return [...v];
  return typeof v === 'string' && i ? `${v} ${i}` : v;
}

function itemOf(fields, i) {
  const o = {};
  for (const f of fields) o[f.key] = valueFor(f, i + 1);
  return o;
}

// Content that fills every declared field of a section type. `overrides` wins,
// so a test can pin one field without restating the rest.
export function contentFor(type, overrides = {}) {
  const s = SECTIONS[type];
  if (!s) throw new Error('unknown section type: ' + type);
  const c = { ...s.defaults };
  for (const f of s.fields) c[f.key] = valueFor(f, 0);
  return { ...c, ...overrides };
}

export function sectionFor(type, overrides = {}, settings = {}) {
  return { id: 'sec-' + type, type, sort_order: 0, content: contentFor(type, overrides), settings };
}

// A fully-populated event: every section that falls back to event data (hero
// meta, venue, countdown) takes the populated branch.
export const FIXTURE_EVENT = {
  id: 'evt-1', slug: 'fixture', title: 'Fixture Conference 2026',
  description: 'A conference used only by the test suite.',
  starts_at: '2026-11-12T09:00:00Z', ends_at: '2026-11-14T18:00:00Z',
  venue_name: 'Fixture Convention Centre', venue_city: 'Cairo',
  venue_address: '1 Test Street', logo_url: null, timezone: 'Africa/Cairo',
  primary_color: '#624185', accent_color: '#FFA345', bg_color: '#0f0a1a',
  surface_color: '#1a1030', text_color: '#ffffff', font_family: 'Inter',
};

export const FIXTURE_PAGE = { id: 'page-1', slug: '', title: 'Home', is_homepage: true };
