// scripts/build-booth-model.mjs
// Turn an authoring-quality stand model into one booths/ can ship.
//
// Run by hand when a new asset arrives, NOT part of the build — the output is
// committed, the toolchain is not. It needs packages that are deliberately
// absent from package.json (they are 200MB of native image and mesh code that
// the server has no use for):
//
//   npm i --no-save @gltf-transform/core @gltf-transform/functions \
//                   @gltf-transform/extensions sharp meshoptimizer
//   node scripts/build-booth-model.mjs booths/stand.glb booths/modern-stand.glb
//   node scripts/test-booth-model.mjs        # <- the check that matters
//
// Two jobs, in this order:
//
//   1. DE-BRAND. These come from real companies' stands. The first one carried
//      live third-party marks (NEAGEO Chemicals, Omega Air), industry-specific
//      artwork and a leaflet with a photograph of an identifiable person. All
//      of it goes: a built-in stand ships to every event on the platform, so
//      anything left is evenclo publishing someone else's trademark.
//      BRANDED below is per-asset — a new source means opening it up, finding
//      what it wears, and adding a block. test-booth-model.mjs is the backstop.
//
//   2. SHRINK. The first source was 228MB and 3.17M triangles, most of it 4K
//      plant textures. That is not something you send to a phone looking at a
//      floor plan. It comes out around 3.6MB and 125k triangles.
//
//   node scripts/build-booth-model.mjs <in.glb> <out.glb>

import fs from 'fs';
import { NodeIO, getBounds } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { prune, dedup, weld, simplify, textureCompress, flatten } from '@gltf-transform/functions';
import { MeshoptSimplifier } from 'meshoptimizer';
import sharp from 'sharp';

const [inFile, outFile] = process.argv.slice(2);
const mb = (n) => (n / 1048576).toFixed(2) + 'MB';
const step = (s) => console.log('  ' + s);

// Every branded surface, by the material that wears it.
//   blank  — texture is dropped entirely and the surface becomes a flat colour.
//   wipe   — imagery is replaced but the ALPHA IS KEPT, so any cut-out shape
//            the mesh depends on survives. Only the picture goes.
const BRANDED = {
  logo_3:       { mode: 'blank', keepName: true, note: 'NEAGEO Chemicals logo -> empty logo slot' },
  front_bo_tex: { mode: 'wipe', rename: 'panel_banner',   rgb: { r: 232, g: 232, b: 236 }, note: '"Fine Chemicals" roll-up banner' },
  back_board_2: { mode: 'wipe', rename: 'panel_back',     rgb: { r: 232, g: 232, b: 236 }, note: 'Omega Air branded back panel' },
  innertext:    { mode: 'wipe', rename: 'panel_wall',     rgb: { r: 238, g: 238, b: 242 }, note: 'molecule back-wall graphic' },
  phamplet_1:   { mode: 'wipe', rename: 'panel_leaflet_a', rgb: { r: 250, g: 250, b: 250 }, note: '"Molecule" leaflet' },
  phamplet_2:   { mode: 'wipe', rename: 'panel_leaflet_b', rgb: { r: 250, g: 250, b: 250 }, note: '"Health Laboratory" leaflet (photo of a person)' },
};

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);

console.log('reading', inFile, mb(fs.statSync(inFile).size));
const doc = await io.read(inFile);
const root = doc.getRoot();

// ── 1. de-brand ────────────────────────────────────────────
console.log('de-branding');
const SLOTS = ['BaseColorTexture', 'EmissiveTexture'];
const seen = new Set();

for (const mat of root.listMaterials()) {
  const rule = BRANDED[mat.getName()];
  if (!rule) continue;
  step(mat.getName() + ' — ' + rule.note);

  if (rule.mode === 'blank') {
    // The fascia logo slot. Emptied rather than repainted: it is the surface
    // an exhibitor's own logo is swapped onto at runtime, so anything left
    // here would show through under somebody else's brand.
    mat.setBaseColorTexture(null).setEmissiveTexture(null);
    mat.setBaseColorFactor([1, 1, 1, 0]);
    mat.setAlphaMode('BLEND');
    mat.setEmissiveFactor([0, 0, 0]);
    continue;
  }

  for (const slot of SLOTS) {
    const tex = mat['get' + slot]();
    if (!tex || seen.has(tex)) continue;
    seen.add(tex);
    const src = Buffer.from(tex.getImage());
    const meta = await sharp(src).metadata();
    // Keep the alpha, throw away the picture. A flat fill of the same size
    // composited under the original alpha leaves the cut-out shape intact.
    const flat = await sharp({
      create: { width: meta.width, height: meta.height, channels: 3, background: rule.rgb },
    }).png().toBuffer();
    const out = meta.hasAlpha
      ? await sharp(flat).joinChannel(await sharp(src).ensureAlpha().extractChannel('alpha').toBuffer(),
          { raw: undefined }).png().toBuffer()
      : flat;
    tex.setImage(new Uint8Array(out)).setMimeType('image/png');
  }
}

// Names are shipped data too — they show up in any viewer's outliner — so the
// old owner's vocabulary goes with the artwork. The logo material is the one
// exception: the renderer finds it BY NAME to hang the exhibitor's own logo on,
// so renaming it here would quietly break that.
for (const mat of root.listMaterials()) {
  const rule = BRANDED[mat.getName()];
  if (rule && rule.rename) { step('renamed material ' + mat.getName() + ' -> ' + rule.rename); mat.setName(rule.rename); }
}
let t = 0;
for (const tex of root.listTextures()) {
  if (/neageo|omega|chemical|molecule|health|laborator|logo_3|inner_?text|phamplet/i.test(tex.getName() || '')) {
    tex.setName('stand_panel_' + (++t));
  }
}

// ── 2. shrink ──────────────────────────────────────────────
console.log('optimising');
const before = root.listMeshes().reduce((n, m) =>
  n + m.listPrimitives().reduce((k, p) => k + (p.getIndices()?.getCount() || 0) / 3, 0), 0);
step('triangles in: ' + Math.round(before).toLocaleString());

await doc.transform(
  dedup(),
  flatten(),
  weld(),
  simplify({ simplifier: MeshoptSimplifier, ratio: 0.05, error: 0.005 }),
  // Plants at 4K were over half the file. Nothing on a stand seen from across
  // an aisle needs more than 512, and the leaves need far less than that.
  textureCompress({ encoder: sharp, targetFormat: 'webp', resize: [512, 512], quality: 85 }),
  prune(),
);

const after = root.listMeshes().reduce((n, m) =>
  n + m.listPrimitives().reduce((k, p) => k + (p.getIndices()?.getCount() || 0) / 3, 0), 0);
step('triangles out: ' + Math.round(after).toLocaleString());
step('textures: ' + root.listTextures().length + ', materials: ' + root.listMaterials().length);

// ── 3. put the origin where the renderer expects it ────────
// The asset contract for a stand model (booth-3d.js / floorplan-renderer.js) is
// origin at the centre of the footprint, +Y up, sitting on y=0 — because the
// renderer drops it at the booth's centre and scales it to the booth's real
// dimensions. This one was authored 4m off to one side, which would have hung
// it half out in the aisle.
const scene = root.listScenes()[0];
const bb = getBounds(scene);
const shift = [-(bb.max[0] + bb.min[0]) / 2, -bb.min[1], -(bb.max[2] + bb.min[2]) / 2];
step('recentred by ' + shift.map(n => n.toFixed(2)).join(', '));
for (const node of scene.listChildren()) {
  const t = node.getTranslation();
  node.setTranslation([t[0] + shift[0], t[1] + shift[1], t[2] + shift[2]]);
}
const bb2 = getBounds(scene);
step('footprint ' + (bb2.max[0] - bb2.min[0]).toFixed(2) + 'm x ' + (bb2.max[2] - bb2.min[2]).toFixed(2) +
     'm, ' + (bb2.max[1] - bb2.min[1]).toFixed(2) + 'm tall');

await io.write(outFile, doc);
console.log('wrote', outFile, mb(fs.statSync(outFile).size));
