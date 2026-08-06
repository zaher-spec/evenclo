// scripts/test-floorplan.mjs
// Pure-function checks for the floor plan: the renderer and the profile
// validator. No DB — everything here is a function of its arguments, which is
// the point of keeping the plan in one renderer.
//
//   node scripts/test-floorplan.mjs

import assert from 'assert';
import fs from 'fs';
import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';
import { renderFloorPlanHtml } from '../floorplan-renderer.js';
import { renderExhibitHtml } from '../exhibit-renderer.js';
import { normalizeProfile } from '../packages/sales.js';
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

// ── the 3D view ────────────────────────────────────────────
// Opt-in per event. Off, the page must be exactly the page it was before 3D
// existed — no import map, no toggle, no three.js on a plan nobody asked to be
// three-dimensional.
{
  const flat = renderFloorPlanHtml({ event, halls, booths });
  assert.ok(!flat.includes('importmap'), 'no import map without floorplan_3d');
  assert.ok(!flat.includes('cdn.jsdelivr.net'), 'three.js must not be referenced at all');
  // The toggle is built from this flag at runtime, so this is what gates it.
  assert.match(scriptOf(flat), /var CAN3D\s*=\s*false/, 'no 2D/3D toggle without floorplan_3d');

  const html = renderFloorPlanHtml({ event: { ...event, floorplan_3d: true }, halls, booths });
  const js = scriptOf(html);
  assert.ok(html.includes('type="importmap"'), 'three.js needs its import map');
  assert.match(js, /var CAN3D\s*=\s*true/);
  assert.ok(js.includes("import('/booth-scene.js')"), 'the plan must mount the one shared scene');
  // Colours cross into WebGL, where there is no color-mix() and no CSS variable.
  assert.match(js, /"available":"#1f9d68"/, 'the legend palette must reach the shader as hex');
  // Every failure path ends at the 2D plan, which is a complete product alone.
  assert.match(js, /mode = '2d'/, 'a browser without WebGL must fall back, not blank');
  console.log('ok  3D view is opt-in and falls back to 2D');
}

// ── one scene, three hosts ─────────────────────────────────
// booth-scene.js is the public plan, the organizer's floor plan editor and the
// stand picker. It cannot be imported here (it pulls three.js off a CDN by a
// bare specifier), so this checks the contract around it instead — which is
// where the silent breakages live.
{
  const scene = fs.readFileSync(new URL('../booth-scene.js', import.meta.url), 'utf8');
  // A syntax error here is a blank 3D view on every surface at once, and no
  // other test loads this file.
  execFileSync(process.execPath, ['--check', fileURLToPath(new URL('../booth-scene.js', import.meta.url))]);
  assert.ok(scene.includes("from './booth-3d.js'"), 'the scene must take its geometry from the one module');
  assert.match(scene, /if \(!focus\)/, 'a focused preview must not wire booth picking');

  // Every host pins three.js in its own import map, because an import map has
  // to be inline HTML. Two different pins on one page load two copies of
  // three, and its instanceof checks then start failing in ways that look
  // like anything but a version mismatch.
  const pin = /three@(\d+\.\d+\.\d+)/;
  const hosts = {
    'floorplan-renderer.js': renderFloorPlanHtml({ event: { ...event, floorplan_3d: true }, halls, booths }),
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
  const versions = [...new Set(Object.values(pins))];
  assert.strictEqual(versions.length, 1,
    'every host must pin the same three.js: ' + JSON.stringify(pins));
  console.log(`ok  one scene module, hosts agree on three ${versions[0]}`);
}

// ── stand mode (?booth=<id>) ───────────────────────────────
// One booth on its own, iframed above the application form and mounted inside
// the detail panel. Same renderer, same data, aimed at one stand.
{
  const ev3d = { ...event, floorplan_3d: true };
  const html = renderFloorPlanHtml({ event: ev3d, halls, booths, focus: 'b2', pick: 'any', embed: true });
  const js = scriptOf(html);
  assert.match(js, /var FOCUS\s*=\s*"b2"/, 'stand mode carries the booth id');
  assert.ok(js.includes('fp-solo'), 'the stand stage is shorter than a hall view');
  // It picks nothing — that invariant lives in booth-scene.js and is asserted
  // in the "one scene, three hosts" block below.
  assert.ok(js.includes('focus: focus'), 'the stand must be handed to the scene as its focus');

  // Above an application form this is a picture of the booth you chose, not the
  // floor plan again: the scene is handed ONE booth and told to stand it on a
  // pad. It used to get every placed booth in the hall with the neighbours
  // ghosted, so the plan showed up underneath the thing it was meant to show.
  assert.match(js, /mount3d\('fp-stage',\s*h,\s*\[solo\],\s*solo,\s*true\)/,
    'stand mode must hand the scene only the chosen booth, with solo set');
  assert.ok(js.includes('solo: !!solo'), 'the solo flag must reach createScene');
  // The panel preview on the hall plan is the opposite case and keeps its
  // neighbours — who is next door is half of why anyone picks a spot.
  assert.ok(js.includes('A-1'), 'the hall data still carries the neighbours');
}

// ── the 2D/3D switch ───────────────────────────────────────
// A segmented control showing both options with the live one lit. The old
// single button showed the mode you would switch TO while highlighting itself
// when 3D was on — a filled button reading "2D" while you were looking at 3D.
{
  const swHtml = renderFloorPlanHtml({ event: { ...event, floorplan_3d: true }, halls, booths });
  const swJs = scriptOf(swHtml);
  assert.ok(!swHtml.includes('fp-mode'), 'the old single-button toggle is gone');
  assert.ok(swHtml.includes('.fp-seg'), 'the segmented control must be styled');
  assert.match(swJs, /data-mode="2d"/, 'both modes must be on screen');
  assert.match(swJs, /data-mode="3d"/, 'both modes must be on screen');
  // Exactly one side is lit, whichever way round the flag falls.
  const lit = swJs.match(/is3d \? '' : ' class="on"'/) && swJs.match(/is3d \? ' class="on"' : ''/);
  assert.ok(lit, 'exactly one segment is lit, and it is the live one');
  console.log('ok  2D/3D switch is a segmented control, live side lit');
}

// ── stand mode, continued ──────────────────────────────────
{
  const ev3d = { ...event, floorplan_3d: true };
  const js = scriptOf(renderFloorPlanHtml({ event: ev3d, halls, booths, focus: 'b2', pick: 'any', embed: true }));

  // Without the flag it degrades to the 2D hall with that booth outlined,
  // which still answers "where is it and what is around it".
  const flat = scriptOf(renderFloorPlanHtml({ event, halls, booths, focus: 'b2', pick: 'any', embed: true }));
  assert.match(flat, /var CAN3D\s*=\s*false/);
  assert.match(flat, /picked = solo\.id/, '2D fallback must outline the booth asked for');

  // A booth that isn't laid out has no shape to build, and an id that no
  // longer resolves must collapse rather than dropping a whole hall into the
  // small box a caller sized for one stand.
  assert.match(js, /solo\.geometry && solo\.geometry\.w/, 'an unplaced booth must not go 3D');
  assert.match(js, /if \(FOCUS && !solo\)/, 'a stale booth id must render nothing');

  // The hall view is unchanged by any of this.
  assert.match(scriptOf(renderFloorPlanHtml({ event: ev3d, halls, booths })), /var FOCUS\s*=\s*null/);
  console.log('ok  stand mode renders one booth, picks nothing');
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

// ── plan-first pick mode (?pick=any) ───────────────────────
{
  const html = renderFloorPlanHtml({ event, halls, booths, pick: 'any', embed: true });
  const js = scriptOf(html);
  assert.match(js, /var PICK\s*=\s*"any"/, 'plan-first mode carries the "any" sentinel');
  assert.match(js, /PICK === 'any'/, 'every free booth must be pickable, not just one package');
  assert.match(js, /pkg: b\.event_package_id/, 'the pick must report which package the booth belongs to');

  // The chosen stand is shown above the form that asks you to commit to it.
  // The iframe is the same /floorplan route on the same switch, so plan-off
  // events (which have nothing to point it at) must not emit it.
  const on = renderExhibitHtml({ event: { ...event, floorplan_in_apply: true }, packages: [] });
  const onJs = on.match(/<script>([\s\S]*?)<\/script>/)[1];
  new Function(onJs);
  assert.match(onJs, /PLAN_FIRST && sel\.unit/, 'the stand preview is gated on the plan being on');
  assert.ok(onJs.includes('/floorplan?booth='), 'and reuses the one plan renderer rather than a second viewer');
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
