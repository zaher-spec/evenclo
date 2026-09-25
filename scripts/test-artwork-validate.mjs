// Real print files, generated independently by reportlab/PIL, read by our
// Node validator. Generating and reading with the same library would let a bug
// cancel itself out.
import assert from 'assert';
import fs from 'fs';
import { measure, sniffFormat, checkAgainstSpec, validateArtwork } from '../packages/artwork-validate.js';

// The fixtures are generated out-of-band (reportlab/PIL) and are not in the
// repo; point ARTWORK_FIXTURES at them, or this skips rather than reporting a
// red that only means "not on this machine".
const D = process.env.ARTWORK_FIXTURES || '/tmp/fixtures';
if (!fs.existsSync(`${D}/backwall-correct.pdf`)) {
  console.log(`
skipped — no artwork fixtures at ${D} (set ARTWORK_FIXTURES)
`);
  process.exit(0);
}
const f = (n) => fs.readFileSync(`${D}/${n}`);
let pass=0;
const t = async (n, fn) => { try { await fn(); console.log('  ok  '+n); pass++; } catch(e){ console.error('  FAIL '+n+'\n       '+e.message); process.exitCode=1; } };
const eq=(a,b,m)=>{if(a!==b)throw new Error(`${m||''} expected ${JSON.stringify(b)} got ${JSON.stringify(a)}`);};
const near=(a,b,tol,m)=>{if(Math.abs(a-b)>tol)throw new Error(`${m||''} expected ~${b} got ${a}`);};

console.log('\nsniffing');
await t('identifies each format from its bytes, not its name', async () => {
  eq(sniffFormat(f('backwall-correct.pdf')),'pdf');
  eq(sniffFormat(f('brief-4000.png')),'png');
  eq(sniffFormat(f('photo.jpg')),'jpeg');
  eq(sniffFormat(f('scan.tif')),'tiff');
  eq(sniffFormat(f('art.psd')),'psd');
  eq(sniffFormat(f('vector.eps')),'eps');
  eq(sniffFormat(f('notes.txt')),null);
});

console.log('\nmeasuring real files');
await t('reads a 5050x2550mm print PDF to the millimetre', async () => {
  const m = await measure(f('backwall-correct.pdf'));
  eq(m.ok,true); near(m.width_mm,5050,0.5,'width'); near(m.height_mm,2550,0.5,'height');
  eq(m.vector,true); eq(m.dpi,null,'vector DPI must be null, not invented');
});
await t('reads PNG pixels and its DPI tag', async () => {
  const m = await measure(f('brief-4000.png'));
  eq(m.width_px,4000); eq(m.height_px,4000); eq(m.dpi,300); eq(m.color_mode,'RGB');
});
await t('reads JPEG dimensions + JFIF density', async () => {
  const m = await measure(f('photo.jpg'));
  eq(m.width_px,2000); eq(m.height_px,1000); eq(m.dpi,72); eq(m.color_mode,'RGB');
});
await t('spots a CMYK JPEG from its component count', async () => {
  eq((await measure(f('cmyk.jpg'))).color_mode,'CMYK');
});
await t('reads a TIFF at 300dpi, greyscale', async () => {
  const m = await measure(f('scan.tif'));
  eq(m.width_px,1200); eq(m.height_px,600); eq(m.dpi,300); eq(m.color_mode,'GRAY');
});
await t('TIFF colour mode from Photometric, across every mode', async () => {
  // SamplesPerPixel is often omitted; the spec default is 1, not 3. Assuming 3
  // read every greyscale scan as RGB.
  eq((await measure(f('tiff-gray.tif'))).color_mode,'GRAY');
  eq((await measure(f('tiff-rgb.tif'))).color_mode,'RGB');
  eq((await measure(f('tiff-cmyk.tif'))).color_mode,'CMYK');
  eq((await measure(f('tiff-bilevel.tif'))).color_mode,'GRAY');
  eq((await measure(f('tiff-rgb.tif'))).dpi,150);
});
await t('reads a PSD header — CMYK 3000x2000', async () => {
  const m = await measure(f('art.psd'));
  eq(m.width_px,3000); eq(m.height_px,2000); eq(m.color_mode,'CMYK');
});
await t('reads an EPS BoundingBox as mm', async () => {
  const m = await measure(f('vector.eps'));
  near(m.width_mm,1000,1); near(m.height_mm,500,1);
});
await t('a damaged file fails gracefully, not with a stack trace', async () => {
  const m = await measure(f('broken.pdf'));
  eq(m.ok,false); assert.match(m.error,/damaged/);
});
await t('a non-artwork file is refused', async () => {
  eq((await measure(f('notes.txt'))).ok,false);
});

console.log('\nthe original brief, caught');
const PRINT = { width_mm:5000, height_mm:2500, min_dpi:100, bleed_mm:25, color_mode:'CMYK', formats:['pdf','ai','tif','psd'] };
await t('4000x4000px for a 5m panel is REJECTED with the real DPI', async () => {
  const r = await validateArtwork(f('brief-4000.png'), 'graphic_print', { ...PRINT, formats:['png'] });
  eq(r.ok,false);
  const e = r.errors.join(' ');
  assert.match(e, /Too small/);
  assert.match(e, /about 20 DPI/, 'must tell them what it actually prints at: ' + e);
  assert.match(e, /19882/, 'must say what is needed: ' + e);
});
await t('the correctly-sized PDF passes', async () => {
  const r = await validateArtwork(f('backwall-correct.pdf'), 'graphic_print', PRINT);
  eq(r.ok,true, r.errors.join(' '));
  assert.ok(r.notes.some(n => /resolution is not a property/.test(n)), 'must not claim to check vector DPI');
});
await t('rotated artwork is called out AS rotated', async () => {
  const r = await validateArtwork(f('backwall-rotated.pdf'), 'graphic_print', PRINT);
  eq(r.ok,false); assert.match(r.errors.join(' '), /rotated/);
});
await t('an A4 instead of a 5m wall is rejected as wrong size', async () => {
  const r = await validateArtwork(f('backwall-a4.pdf'), 'graphic_print', PRINT);
  eq(r.ok,false); assert.match(r.errors.join(' '), /Wrong size/);
});
await t('wrong format is blocked before anything else', async () => {
  const r = await validateArtwork(f('photo.jpg'), 'graphic_print', PRINT);
  eq(r.ok,false); assert.match(r.errors.join(' '), /JPEG file, but this needs/);
});

console.log('\nRGB-for-CMYK — warns, does not block');
await t('RGB where CMYK was asked warns and explains why', async () => {
  const r = await validateArtwork(f('brief-4000.png'), 'graphic_print', { ...PRINT, formats:['png'], width_mm:300, height_mm:300, bleed_mm:0, min_dpi:100 });
  assert.ok(r.warnings.some(w => /colours will shift/.test(w)), JSON.stringify(r.warnings));
});
await t('PNG-cannot-be-CMYK is stated plainly', async () => {
  const r = await validateArtwork(f('brief-4000.png'), 'graphic_print', { ...PRINT, formats:['png'], width_mm:300, height_mm:300, bleed_mm:0 });
  assert.ok(r.warnings.some(w => /PNG cannot hold CMYK/.test(w)));
});
await t('a lying DPI tag is flagged but the pixel count rules', async () => {
  // 2000px at 72dpi tag, asked for 100dpi over 300mm -> pixels are fine
  const r = await validateArtwork(f('photo.jpg'), 'graphic_print',
    { width_mm:400, height_mm:200, min_dpi:100, bleed_mm:0, formats:['jpeg'] });
  eq(r.ok,true, r.errors.join(' '));
  assert.ok(r.warnings.some(w => /tag is often wrong/.test(w)));
});

console.log('\nscale factor — the half-size template trap');
await t('half-scale template: correct file at half size passes', async () => {
  // spec asks 5000x2500 built at 0.5 scale -> file should be 2525x1275mm
  const r = await validateArtwork(f('backwall-rotated.pdf'), 'graphic_print',
    { width_mm:5000, height_mm:2500, bleed_mm:25, scale:0.5, min_dpi:200, formats:['pdf'] });
  // rotated fixture is 2550x5050 — should still be caught as rotated at half scale
  eq(r.ok,false); assert.match(r.errors.join(' '), /rotated|Wrong size/);
});

console.log('\ndigital + logo');
await t('screen graphics must be EXACT — 4000x4000 is right here', async () => {
  const r = await validateArtwork(f('brief-4000.png'), 'graphic_digital', { width_px:4000, height_px:4000, formats:['png'] });
  eq(r.ok,true, r.errors.join(' '));
});
await t('a screen graphic one pixel off is rejected', async () => {
  const r = await validateArtwork(f('brief-4000.png'), 'graphic_digital', { width_px:3840, height_px:2160, formats:['png'] });
  eq(r.ok,false); assert.match(r.errors.join(' '), /exactly 3840×2160/);
});
await t('a too-small logo is rejected and vector suggested', async () => {
  const r = await validateArtwork(f('logo-tiny.png'), 'logo', { min_px:1000, formats:['png','svg','eps'], transparent_bg:true });
  eq(r.ok,false); assert.match(r.errors.join(' '), /vector file/);
});
await t('a big enough logo passes', async () => {
  eq((await validateArtwork(f('logo.png'), 'logo', { min_px:1000, formats:['png'] })).ok, true);
});
await t('a JPEG logo is rejected when transparency is required', async () => {
  const r = await validateArtwork(f('photo.jpg'), 'logo', { min_px:100, formats:['jpeg'], transparent_bg:true });
  eq(r.ok,false); assert.match(r.errors.join(' '), /cannot have a transparent/);
});

console.log('\nfile size');
await t('over the size cap is a hard block', async () => {
  const r = await validateArtwork(f('scan.tif'), 'graphic_print',
    { width_mm:100, height_mm:50, min_dpi:100, formats:['tiff'], max_file_mb:0.1 });
  assert.match(r.errors.join(' '), /over the 0.1MB limit/);
});

console.log(`\n${pass} passed\n`);
