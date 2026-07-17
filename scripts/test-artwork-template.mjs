// The template must come out at EXACTLY the size we tell exhibitors to design
// at — measured with the same validator that will judge their artwork.
import assert from 'assert';
import { buildArtworkTemplate, templateStrokeWeight, templateDashLength } from '../packages/artwork-template.js';
import { measure, validateArtwork } from '../packages/artwork-validate.js';
let pass=0;
const t=async(n,f)=>{try{await f();console.log('  ok  '+n);pass++;}catch(e){console.error('  FAIL '+n+'\n       '+e.message);process.exitCode=1;}};
const near=(a,b,tol,m)=>{if(Math.abs(a-b)>tol)throw new Error(`${m||''} expected ~${b} got ${a}`);};

const SPEC = { width_mm:5000, height_mm:2500, bleed_mm:25, safe_zone_mm:50, min_dpi:100, color_mode:'CMYK', formats:['pdf'] };

console.log('\ntemplate geometry');
await t('the template is the trim size PLUS bleed on all four sides', async () => {
  const buf = await buildArtworkTemplate({ spec:SPEC, label:'Back wall', eventTitle:'Cairo Summit' });
  const m = await measure(buf);
  near(m.width_mm, 5050, 0.5, 'width');   // 5000 + 25*2
  near(m.height_mm, 2550, 0.5, 'height'); // 2500 + 25*2
});
await t('THE POINT: artwork made on the template PASSES the validator', async () => {
  // The template and the checker must agree, or we send people a template that
  // fails our own validation.
  const buf = await buildArtworkTemplate({ spec:SPEC, label:'Back wall' });
  const r = await validateArtwork(buf, 'graphic_print', SPEC);
  assert.strictEqual(r.ok, true, 'our own template failed our own spec: ' + r.errors.join(' '));
});
await t('half-scale template is half the size, and still self-consistent', async () => {
  const half = { ...SPEC, scale:0.5 };
  const buf = await buildArtworkTemplate({ spec:half, label:'Back wall' });
  const m = await measure(buf);
  near(m.width_mm, 2525, 0.5); near(m.height_mm, 1275, 0.5);
  const r = await validateArtwork(buf, 'graphic_print', half);
  assert.strictEqual(r.ok, true, r.errors.join(' '));
});
await t('no bleed, no problem', async () => {
  const buf = await buildArtworkTemplate({ spec:{ width_mm:1000, height_mm:500 }, label:'Panel' });
  const m = await measure(buf);
  near(m.width_mm, 1000, 0.5); near(m.height_mm, 500, 0.5);
});
await t('refuses to build without dimensions', async () => {
  await assert.rejects(() => buildArtworkTemplate({ spec:{}, label:'x' }), /width_mm and height_mm/);
});
await t('a small format still produces a readable label size', async () => {
  const buf = await buildArtworkTemplate({ spec:{ width_mm:100, height_mm:50, bleed_mm:3 }, label:'Shelf card' });
  assert.ok(buf.length > 500);
  const m = await measure(buf);
  near(m.width_mm, 106, 0.5);
});
console.log('\nmarks must be VISIBLE, not merely present');
await t('stroke weight scales with the panel — a hairline on a 5m wall is a blank page', () => {
  const big = templateStrokeWeight(5050, 2550);
  // 2550mm tall -> ~7228pt -> stroke ~13pt. The old fixed 1.4pt was invisible.
  assert.ok(big > 8, 'a 5m panel needs a fat line, got ' + big.toFixed(2) + 'pt');
  // Proportional in the range that matters, rather than an arbitrary ratio:
  // doubling the panel doubles the stroke.
  assert.ok(Math.abs(templateStrokeWeight(2000, 1000) * 2 - templateStrokeWeight(4000, 2000)) < 0.01,
    'stroke must be linear in panel size');
});
await t('small formats still get a printable hairline, not a fat blob', () => {
  const s = templateStrokeWeight(106, 56);
  assert.ok(s >= 0.75 && s < 1.5, 'business-card scale stroke: ' + s.toFixed(2) + 'pt');
});
await t('dashes scale too, or the safe zone reads as a solid line', () => {
  assert.ok(templateDashLength(5050, 2550) > templateDashLength(106, 56) * 10);
});

console.log(`\n${pass} passed\n`);
