// scripts/test-floorplan.mjs
// Pure-function checks for the floor plan: the renderer and the profile
// validator. No DB — everything here is a function of its arguments, which is
// the point of keeping the plan in one renderer.
//
//   node scripts/test-floorplan.mjs

import assert from 'assert';
import { renderFloorPlanHtml } from '../floorplan-renderer.js';
import { normalizeProfile } from '../packages/sales.js';

const event = { title: 'Expo', primary_color: '#624185', accent_color: '#FFA345' };
const halls = [{ id: 'h1', name: 'Hall 1', plan_image_url: 'https://x/plan.png', plan_aspect: 2 }];
const booths = [
  { id: 'b1', code: 'A-1', hall_id: 'h1', status: 'available', geometry: { x: 10, y: 10, w: 8, h: 6 },
    specs: [{ label: 'Size', value: '3x3 m' }], package_name: 'Standard', event_package_id: 'ep1',
    sales_mode: 'approval_first', price: 5000, currency: 'EGP', company: null },
  { id: 'b2', code: 'A-2', hall_id: 'h1', status: 'sold', geometry: { x: 30, y: 10, w: 8, h: 6 },
    specs: [], package_name: 'Standard', event_package_id: 'ep1', sales_mode: 'approval_first',
    price: 5000, currency: 'EGP',
    company: { name: 'Acme <script>', logo_url: 'https://x/logo.png', description: 'We make things',
               links: [{ label: 'Site', url: 'https://acme.test/' }],
               handouts: [{ name: 'Brochure', url: 'https://x/b.pdf' }] } },
];

// The client JS is built into a template literal — a stray backtick or quote
// ships a blank page, so parse what actually reaches the browser.
function scriptOf(html) {
  const m = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(m, 'no script block emitted');
  new Function(m[1]); // throws on a syntax error
  return m[1];
}

// ── public plan ────────────────────────────────────────────
{
  const html = renderFloorPlanHtml({ event, halls, booths });
  const js = scriptOf(html);
  assert.ok(js.includes('"PICK"') === false, 'PICK must be serialised as a value, not a name');
  assert.match(js, /var PICK\s*=\s*null/, 'public plan must have no pick package');
  assert.ok(js.includes('Acme'), 'sold booth carries its company through to the client');
  // The company name came off a form. It must not reach the page as markup.
  assert.ok(!html.includes('Acme <script>'), 'company name must be escaped');
  console.log('ok  public plan renders, escapes company names');
}

// ── pick mode ──────────────────────────────────────────────
{
  const html = renderFloorPlanHtml({ event, halls, booths, pick: 'ep1', embed: true });
  const js = scriptOf(html);
  assert.match(js, /var PICK\s*=\s*"ep1"/, 'pick mode carries the package id');
  assert.ok(js.includes('evc-booth-pick'), 'pick mode must postMessage the choice back');
  // A vendor picking a stand still sees the whole hall, sold neighbours included.
  assert.ok(js.includes('A-2'), 'pick mode shows booths it cannot sell too');
  console.log('ok  pick mode wires the booth choice back to the apply widget');
}

// ── empty plan ─────────────────────────────────────────────
{
  const html = renderFloorPlanHtml({ event, halls: [], booths: [] });
  scriptOf(html);
  console.log('ok  empty plan still renders');
}

// ── profile validation ─────────────────────────────────────
{
  // These render as hrefs on a public page and a vendor types them.
  const bad = normalizeProfile({ links: [{ label: 'x', url: 'javascript:alert(1)' }] });
  assert.equal(bad.ok, false, 'javascript: URL must be rejected');

  const ok = normalizeProfile({
    description: '  hi  ',
    links: [{ label: 'Site', url: 'https://acme.test' }],
    handouts: [{ name: 'Brochure', url: 'https://x/b.pdf' }],
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.description, 'hi');
  assert.equal(ok.logo_url, null, 'absent field means leave it alone');
  assert.deepEqual(JSON.parse(ok.links), [{ label: 'Site', url: 'https://acme.test/' }]);

  // An empty string is an explicit clear, not "unchanged" — otherwise a vendor
  // can never delete a description they regret.
  const cleared = normalizeProfile({ description: '' });
  assert.equal(cleared.description, '', 'empty string must clear, not no-op');
  console.log('ok  profile validation: rejects script URLs, clears on empty');
}

console.log('\nall floor plan checks passed');
