// scripts/test-floorplan.mjs
// Pure-function checks for the floor plan: the venue viewer's floor plan
// modes, the halls package, and the profile validator. No DB.
//
//   node scripts/test-floorplan.mjs

import assert from 'assert';
import fs from 'fs';
import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';
import { renderVenueViewerHtml } from '../venue-viewer-renderer.js';
import { hallsPackage } from '../venue-package.js';
import { renderExhibitHtml } from '../exhibit-renderer.js';
import { normalizeProfile, cleanCategories } from '../packages/sales.js';
import { renderExhibitorPortalHtml } from '../exhibitor-portal-renderer.js';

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

// ── one renderer ───────────────────────────────────────────
// The venue viewer is the floor plan: browsing, picking a stand, the
// single-stand preview and the 3D hall are its modes. The old plan renderer is
// gone and must stay gone; a second one is how the two drift.
{
  assert.ok(!fs.existsSync(new URL('../floorplan-renderer.js', import.meta.url)), 'floorplan-renderer.js must not come back');
  const server = fs.readFileSync(new URL('../server.js', import.meta.url), 'utf8');
  assert.ok(!/renderFloorPlanHtml/.test(server), '/floorplan must not render a second plan');
  console.log('ok  one floor plan renderer');
}

// ── the halls as a package (no venue of the event's own) ───
{
  const hallsX = [...halls, { id: 'h2', name: 'Hall 2', plan_image_url: null, plan_aspect: 1.5, plan_width_m: 30 },
    { id: null, name: 'Unassigned', plan_image_url: null, plan_aspect: 1.5, plan_width_m: 60 }];
  const boothsX = [...booths,
    { id: 'b3', code: 'B-1', hall_id: 'h2', status: 'available', geometry: { x: 0, y: 0, w: 10, h: 10 }, company: null },
    { id: 'b4', code: 'C-1', hall_id: null, status: 'sold', geometry: { x: 5, y: 5, w: 10, h: 10 }, company: { id: 'x9', name: 'Loose Co' } },
    { id: 'b5', code: 'D-1', hall_id: 'h2', status: 'available', geometry: null, company: null }];
  const pkg = hallsPackage({ event, halls: hallsX, booths: boothsX });
  assert.deepStrictEqual(pkg.levels.map(l => l.id), ['hall:h1', 'hall:h2', 'hall:none'], 'one level per hall, the unassigned canvas too');
  assert.strictEqual(pkg.levels[0].ordinal, 0, 'the first hall is the level the viewer opens on');
  assert.strictEqual(pkg.levels[0].width_m, 60, 'a hall with no width gets the 60 m loadFloorPlan uses');
  assert.strictEqual(pkg.levels[1].width_m, 30);
  assert.strictEqual(pkg.levels[0].plan_image_url, 'https://x/plan.png', 'the hall drawing is the level drawing');
  const feats = pkg.features.features.filter(f => f.properties.feature_type === 'booth');
  assert.deepStrictEqual(feats.map(f => f.properties.booth_id).sort(), ['b1', 'b2', 'b3', 'b4'], 'every placed stand, none unplaced');
  assert.strictEqual(feats.find(f => f.properties.booth_id === 'b1').properties.company_name, null, 'a free stand names nobody');
  assert.strictEqual(feats.find(f => f.properties.booth_id === 'b4').properties.level_id, 'hall:none');
  const b3 = feats.find(f => f.properties.booth_id === 'b3').geometry.coordinates[0];
  assert.deepStrictEqual(b3[2].map(n => Math.round(n * 100) / 100), [3, 2], 'a 10% stand in a 30 m hall is 3 m wide, in level metres');
  assert.ok(pkg.places.find(p => p.booth_id === 'b2' && Number.isFinite(p.x)), 'a stand is a place the viewer can route to');
  assert.strictEqual(hallsPackage({ event, halls: [], booths: [] }).levels.length, 0, 'no halls, no levels: the viewer says nothing is published');
  console.log('ok  halls package: one level per hall, reveal rule kept');
}

// ── the viewer's floor plan modes ──────────────────────────
{
  const cfg = (html) => JSON.parse(html.match(/boot\((\{[\s\S]*?\})\);\n<\/script>/)[1]);
  const flat = renderVenueViewerHtml({ event, pkgUrl: '/api/floorplan/package' });
  assert.ok(!flat.includes('importmap'), 'no three.js without floorplan_3d');
  assert.strictEqual(cfg(flat).can3d, false);
  assert.strictEqual(cfg(flat).pkgUrl, '/api/floorplan/package');
  assert.strictEqual(cfg(renderVenueViewerHtml({ event })).pkgUrl, '/api/venue/package', '/venue keeps the venue package');

  const solo = renderVenueViewerHtml({ event: { ...event, floorplan_3d: true }, focus: 'b2', pick: 'any', embed: true });
  assert.ok(solo.includes('type="importmap"'), 'the 3D hall needs its import map');
  assert.ok(/<body class="[^"]*\bvv-solo\b/.test(solo), 'the stand preview has no chrome');
  assert.strictEqual(cfg(solo).focus, 'b2');
  assert.strictEqual(cfg(solo).can3d, true);

  const js = fs.readFileSync(new URL('../venue-viewer.js', import.meta.url), 'utf8');
  assert.ok(js.includes("import('/booth-scene.js')"), 'the 3D hall mounts the one shared scene');
  assert.match(js, /booths: solo \? \[solo\] : h\.booths/, 'the stand preview hands the scene only that stand');
  assert.match(js, /function onMapClick\(e\) \{\r?\n  if \(C\.focus\) return;/, 'the stand preview picks nothing');
  assert.match(js, /if \(solo\) return show3d\(false\)/, 'no WebGL falls back to the map, never a blank');
  assert.match(js, /available: '#1f9d68'/, 'status colours reach WebGL as hex');
  console.log('ok  viewer modes: stand preview, 3D hall, halls package');
}

// ── one scene, three hosts ─────────────────────────────────
{
  const scene = fs.readFileSync(new URL('../booth-scene.js', import.meta.url), 'utf8');
  execFileSync(process.execPath, ['--check', fileURLToPath(new URL('../booth-scene.js', import.meta.url))]);
  assert.ok(scene.includes("from './booth-3d.js'"), 'the scene must take its geometry from the one module');
  assert.match(scene, /if \(!focus\)/, 'a focused preview must not wire booth picking');
  // Two different three.js pins on one page load two copies of three.
  const pin = /three@(\d+\.\d+\.\d+)/;
  const hosts = {
    'venue-viewer-renderer.js': renderVenueViewerHtml({ event: { ...event, floorplan_3d: true } }),
    'exhibits.html': fs.readFileSync(new URL('../exhibits.html', import.meta.url), 'utf8'),
    'exhibitor-portal-renderer.js': renderExhibitorPortalHtml({ event }),
    'booth-scene.js': scene,
  };
  const pins = {};
  for (const [name, src] of Object.entries(hosts)) {
    const m = src.match(pin);
    assert.ok(m, `${name} does not pin a three.js version`);
    pins[name] = m[1];
  }
  assert.strictEqual(new Set(Object.values(pins)).size, 1, 'every host must pin the same three.js: ' + JSON.stringify(pins));
  console.log('ok  one scene module, hosts agree on three');
}

// ── the stand preview in the apply widget ──────────────────
{
  const on = renderExhibitHtml({ event: { ...event, floorplan_in_apply: true }, packages: [] });
  const onJs = on.match(/<script>([\s\S]*?)<\/script>/)[1];
  new Function(onJs);
  assert.match(onJs, /PLAN_FIRST && sel\.unit/, 'the stand preview is gated on the plan being on');
  assert.ok(onJs.includes('/floorplan?booth='), 'and reuses the floor plan URL');
  assert.ok(on.includes('.exb-stand'), 'the preview needs its own height above a form');
}

// ── the two exhibit flows ──────────────────────────────────
{
  const pkgs = [
    { id: 'ep1', name: 'Standard booth', kind: 'booth', price: 5000, currency: 'EGP',
      sales_mode: 'approval_first', selection_mode: 'unit', units: [{ id: 'b1', code: 'A-1' }],
      includes: [], requirements: [] },
    { id: 'ep2', name: 'Gold sponsor', kind: 'sponsorship', price: 20000, currency: 'EGP',
      sales_mode: 'approval_first', selection_mode: null, units: [], includes: [], requirements: [] },
  ];
  // plan off: every package is a card, nothing embeds the plan
  const off = renderExhibitHtml({ event: { ...event, floorplan_in_apply: false }, packages: pkgs });
  new Function(off.match(/<script>([\s\S]*?)<\/script>/)[1]);
  assert.ok(off.includes('data-pick="ep1"') && off.includes('data-pick="ep2"'), 'list view cards every package');
  assert.ok(!off.includes('/floorplan?pick='), 'list view must not embed the plan');

  // plan on: the plan is the landing view, unit packages are picked off it,
  // and only the packages with no stand to pick stay as cards.
  const on = renderExhibitHtml({ event: { ...event, floorplan_in_apply: true }, packages: pkgs });
  new Function(on.match(/<script>([\s\S]*?)<\/script>/)[1]);
  assert.ok(on.includes('/floorplan?pick=any&amp;embed=1'), 'plan-first embeds the plan as chooser');
  assert.ok(!on.includes(`data-pick="ep1"`), "unit packages are picked on the plan, not carded");
  assert.ok(on.includes(`data-pick="ep2"`), "packages with no stands must stay reachable");
  console.log('ok  exhibit flow: plan-first vs list view');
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

  // The card's extras (121) are addresses a visitor's browser loads.
  assert.equal(normalizeProfile({ hero_url: 'javascript:alert(1)' }).ok, false, 'cover image must be http(s)');
  assert.equal(normalizeProfile({ gallery: ['https://x/a.jpg', 'data:text/html,x'] }).ok, false, 'a photo must be http(s)');
  const card = normalizeProfile({ gallery: ['https://x/a.jpg'], video_url: 'https://youtu.be/abcdefgh', categories: [' Robotics ', 'Robotics', ''] });
  assert.equal(card.ok, true);
  assert.deepEqual(JSON.parse(card.gallery), ['https://x/a.jpg']);
  assert.deepEqual(JSON.parse(card.categories), ['Robotics'], 'categories are trimmed and de-duplicated');

  // Public contact (129): each field is shown as a link, so each is checked.
  const pc = normalizeProfile({ public_contact: { email: ' sales@acme.test ', phone: '+20 (2) 555-0100', website: 'acme.test', address: ' 1 Nile St \n Cairo ', extra: 'x' } });
  assert.equal(pc.ok, true);
  assert.deepEqual(JSON.parse(pc.public_contact), { email: 'sales@acme.test', phone: '+20 (2) 555-0100', website: 'https://acme.test/', address: '1 Nile St \n Cairo' },
    'trimmed, a bare domain gets https://, unknown keys dropped');
  assert.equal(normalizeProfile({ public_contact: { email: 'not-an-email' } }).ok, false, 'a bad email is refused');
  assert.equal(normalizeProfile({ public_contact: { phone: 'call us' } }).ok, false, 'a bad phone is refused');
  assert.equal(normalizeProfile({ public_contact: { website: 'javascript:alert(1)' } }).ok, false, 'a script URL is refused');
  assert.equal(normalizeProfile({ public_contact: { email: '' } }).public_contact, '{}', 'empty fields clear');
  assert.equal(normalizeProfile({}).public_contact, null, 'not sent: left alone');
  console.log('ok  public contact: shapes checked, empties clear');
  assert.equal(normalizeProfile({}).categories, null, 'absent categories leave the column alone');
  assert.deepEqual(cleanCategories([{ name: ' Sponsors / Gold ', colour: '#c9a227' }, { name: 'sponsors/gold' }, { name: 'X', colour: 'red;}' }, 'Plain']),
    [{ name: 'Sponsors/Gold', colour: '#c9a227' }, { name: 'X', colour: null }, { name: 'Plain', colour: null }]);
  console.log('ok  card fields: http(s) only; categories cleaned, never refused');
}

console.log('\nall floor plan checks passed');
