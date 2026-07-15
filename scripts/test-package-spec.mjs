import assert from 'assert';
import { derivePixels, describeSpec, validateEntitlement, validateRequirement,
         mergeRequirements, mergeEntitlements, hasBoothSpace } from '../packages/spec.js';
let pass = 0;
const t = (n, fn) => { try { fn(); console.log('  ok  ' + n); pass++; } catch (e) { console.error('  FAIL ' + n + '\n       ' + e.message); process.exitCode = 1; } };

console.log('\nderivePixels — pixels are derived, never typed');
t('5000x2500mm @100dpi resolves to ~19685px wide', () => {
  const px = derivePixels({ width_mm: 5000, height_mm: 2500, min_dpi: 100 });
  assert.strictEqual(px.width_px, 19686);
  assert.strictEqual(px.height_px, 9843);
});
t('the original brief: 4000px would be ~20 DPI on a 5m panel', () => {
  const px = derivePixels({ width_mm: 5000, height_mm: 5000, min_dpi: 20 });
  assert.ok(px.width_px < 4000, `got ${px.width_px}`);
});
t('bleed grows the canvas', () => {
  const a = derivePixels({ width_mm: 1000, height_mm: 1000, min_dpi: 100 });
  const b = derivePixels({ width_mm: 1000, height_mm: 1000, min_dpi: 100, bleed_mm: 25 });
  assert.ok(b.width_px > a.width_px);
});
t('half scale halves effective dpi', () => {
  assert.strictEqual(derivePixels({ width_mm: 1000, height_mm: 1000, min_dpi: 200, scale: 0.5 }).effective_dpi, 400);
  assert.strictEqual(derivePixels({ width_mm: 1000, height_mm: 1000, min_dpi: 100, scale: 2 }).effective_dpi, 50);
});
t('incomplete spec returns null, not NaN', () => {
  assert.strictEqual(derivePixels({ width_mm: 5000 }), null);
  assert.strictEqual(derivePixels({}), null);
});

console.log('\ndescribeSpec — what the vendor is shown');
t('print spec spells out the derived pixels', () => {
  const s = describeSpec('graphic_print', { width_mm: 5000, height_mm: 2500, min_dpi: 100, bleed_mm: 25, color_mode: 'CMYK' });
  assert.ok(s.includes('19771×10039 px') || /minimum \d+×\d+ px/.test(s), s);
  assert.ok(s.includes('CMYK') && s.includes('25mm bleed'));
});
t('digital spec is raw px', () => {
  assert.strictEqual(describeSpec('graphic_digital', { width_px: 4000, height_px: 4000 }), '4000×4000 px');
});

console.log('\nvalidateEntitlement');
t('booth_space needs dimensions', () => {
  assert.strictEqual(validateEntitlement('booth_space', 1, {}).ok, false);
  assert.strictEqual(validateEntitlement('booth_space', 1, { width_cm: 400, height_cm: 500 }).ok, true);
});
t('two booths on one package is rejected', () => {
  const v = validateEntitlement('booth_space', 2, { width_cm: 400, height_cm: 500 });
  assert.strictEqual(v.ok, false); assert.match(v.error, /two packages/);
});
t('sponsorship entitlements need no booth', () => {
  assert.strictEqual(validateEntitlement('logo_placement', 1, { surfaces: ['web'] }).ok, true);
  assert.strictEqual(validateEntitlement('staff_badges', 4, {}).ok, true);
});
t('unknown kind rejected', () => assert.strictEqual(validateEntitlement('free_hugs', 1).ok, false));
t('fractional quantity rejected', () => assert.strictEqual(validateEntitlement('staff_badges', 1.5).ok, false));

console.log('\nvalidateRequirement');
t('valid print requirement', () => {
  assert.strictEqual(validateRequirement({ key: 'back_wall', kind: 'graphic_print', label: 'Back wall',
    spec: { width_mm: 5000, height_mm: 2500, min_dpi: 100 } }).ok, true);
});
t('catches an unprintable spec before a vendor ever sees it', () => {
  const v = validateRequirement({ key: 'back_wall', kind: 'graphic_print', label: 'Back wall',
    spec: { width_mm: 5000, height_mm: 2500, min_dpi: 20 } });
  assert.strictEqual(v.ok, false); assert.match(v.error, /blurry/);
});
t('rejects a non-slug key', () => {
  assert.strictEqual(validateRequirement({ key: 'Back Wall!', kind: 'text', label: 'x' }).ok, false);
  assert.strictEqual(validateRequirement({ key: 'back_wall_2', kind: 'text', label: 'x' }).ok, true);
});
t('digital graphic needs px', () => {
  assert.strictEqual(validateRequirement({ key: 'screen', kind: 'graphic_digital', label: 'x', spec: {} }).ok, false);
  assert.strictEqual(validateRequirement({ key: 'screen', kind: 'graphic_digital', label: 'x', spec: { width_px: 4000, height_px: 4000 } }).ok, true);
});
t('video duration sanity', () => {
  assert.strictEqual(validateRequirement({ key: 'v', kind: 'video', label: 'x', spec: { min_duration_s: 90, max_duration_s: 60 } }).ok, false);
});

console.log('\nmergeRequirements — dedup across packages');
const booth = { id: 'p1', requirements: [
  { key: 'back_wall', label: 'Back wall', required: true, due_offset_days: -30, sort_order: 1 },
  { key: 'company_logo', label: 'Logo', required: false, due_offset_days: -45, sort_order: 3 } ] };
const gold = { id: 'p2', requirements: [
  { key: 'company_logo', label: 'Logo', required: true, due_offset_days: -60, sort_order: 2 } ] };
t('logo asked once, not twice', () => {
  const m = mergeRequirements([booth, gold]);
  assert.strictEqual(m.length, 2);
  assert.strictEqual(m.filter(r => r.key === 'company_logo').length, 1);
});
t('earliest deadline wins', () => {
  assert.strictEqual(mergeRequirements([booth, gold]).find(r => r.key === 'company_logo').due_offset_days, -60);
});
t('required is sticky — one package requiring it makes it required', () => {
  assert.strictEqual(mergeRequirements([booth, gold]).find(r => r.key === 'company_logo').required, true);
});
t('both contributing packages are remembered', () => {
  assert.deepStrictEqual(mergeRequirements([booth, gold]).find(r => r.key === 'company_logo').source_package_ids, ['p1', 'p2']);
});
t('order of packages does not change the result', () => {
  const a = mergeRequirements([booth, gold]).find(r => r.key === 'company_logo');
  const b = mergeRequirements([gold, booth]).find(r => r.key === 'company_logo');
  assert.strictEqual(a.due_offset_days, b.due_offset_days);
  assert.strictEqual(a.required, b.required);
});

console.log('\nmergeEntitlements — aggregate across packages');
t('4 badges + 2 badges = 6', () => {
  const m = mergeEntitlements([
    { entitlements: [{ kind: 'staff_badges', quantity: 4, config: {} }, { kind: 'booth_space', quantity: 1, config: {} }] },
    { entitlements: [{ kind: 'staff_badges', quantity: 2, config: {} }] } ]);
  assert.strictEqual(m.find(e => e.kind === 'staff_badges').quantity, 6);
});
t('hasBoothSpace distinguishes sponsor from exhibitor', () => {
  assert.strictEqual(hasBoothSpace([{ kind: 'staff_badges' }, { kind: 'booth_space' }]), true);
  assert.strictEqual(hasBoothSpace([{ kind: 'logo_placement' }, { kind: 'session_slot' }]), false);
});

console.log(`\n${pass} passed\n`);
