// Build the built-in stands in booths/ from their Sculta scripts in
// scripts/booth-designs/<key>.sculta (https://github.com/wrong-nebula/sculta).
//   node scripts/build-booth-designs.mjs          build all
//   node scripts/build-booth-designs.mjs corner   build one
// Prints each footprint for STAND_TYPES; then run test-booth-model.mjs.
//
// Sculta runs through a pinned npx rather than a dependency: only this script
// needs it, and the server image should not carry it.
//
// One fix-up after Sculta: the logo panels. Sculta's unwrap() packs a box's six
// faces into an atlas, so a logo hung on it (booth-scene.js#brand) would show
// rotated and cropped. Each face of a panel gets a flat projection instead:
// u runs left to right as seen from that face, v bottom (0) to top (1), which
// is what a TextureLoader texture (flipY) reads upright.
import fs from 'node:fs';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SCULTA = 'npx -y sculta-3d@0.6.0';
const KEYS = ['corner', 'island', 'curve', 'modern'];

function readGlb(buf) {
  const jsonLen = buf.readUInt32LE(12);
  const json = JSON.parse(buf.toString('utf8', 20, 20 + jsonLen));
  const binStart = 20 + jsonLen + 8;
  return { json, bin: buf.subarray(binStart) };
}

// A float accessor as an array of tuples, plus a writer back into the same bytes.
function view(g, bin, index) {
  const a = g.accessors[index];
  const v = g.bufferViews[a.bufferView];
  const n = { VEC2: 2, VEC3: 3, VEC4: 4 }[a.type];
  if (a.componentType !== 5126) throw new Error('expected float accessor');
  const stride = v.byteStride || n * 4;
  const at = (k, c) => (v.byteOffset || 0) + (a.byteOffset || 0) + k * stride + c * 4;
  return {
    count: a.count,
    get: (k) => Array.from({ length: n }, (_, c) => bin.readFloatLE(at(k, c))),
    set: (k, vals) => vals.forEach((x, c) => bin.writeFloatLE(x, at(k, c))),
  };
}

function flattenLogoUVs(buf, slotName = 'logo') {
  const { json: g, bin } = readGlb(buf);
  let faces = 0;
  for (const mesh of g.meshes || []) {
    for (const p of mesh.primitives) {
      if (g.materials?.[p.material]?.name !== slotName) continue;
      if (p.attributes.TEXCOORD_0 == null) throw new Error('logo panel has no UVs: add unwrap() to slot()');
      const P = view(g, bin, p.attributes.POSITION);
      const N = view(g, bin, p.attributes.NORMAL);
      const U = view(g, bin, p.attributes.TEXCOORD_0);
      // Group vertices by the face they belong to (same normal), then
      // normalise each face's projection to 0..1.
      const groups = new Map();
      for (let k = 0; k < P.count; k++) {
        const n = N.get(k);
        const key = n.map((x) => Math.round(x * 100)).join(',');
        if (!groups.has(key)) groups.set(key, { n, ks: [] });
        groups.get(key).ks.push(k);
      }
      for (const { n, ks } of groups.values()) {
        // glTF is Y-up. Seen from outside this face, "right" is up x normal.
        const right = [n[2], 0, -n[0]];
        const uv = ks.map((k) => {
          const q = P.get(k);
          return [q[0] * right[0] + q[2] * right[2], q[1]];
        });
        const lo = [0, 1].map((i) => Math.min(...uv.map((t) => t[i])));
        const hi = [0, 1].map((i) => Math.max(...uv.map((t) => t[i])));
        ks.forEach((k, i) => U.set(k, [0, 1].map((c) => (hi[c] - lo[c] > 1e-6 ? (uv[i][c] - lo[c]) / (hi[c] - lo[c]) : 0))));
        faces++;
      }
      // Keep the accessor's bounds true to the new values (test-booth-model reads them).
      const a = g.accessors[p.attributes.TEXCOORD_0];
      a.min = [0, 0]; a.max = [1, 1];
    }
  }
  return { faces, json: g };
}

// Rewrite the JSON chunk (the accessor bounds changed), padded to 4 bytes with spaces.
function writeGlb(buf, json) {
  const jsonLen = buf.readUInt32LE(12);
  const rest = buf.subarray(20 + jsonLen);
  let text = JSON.stringify(json);
  while (Buffer.byteLength(text) % 4) text += ' ';
  const head = Buffer.alloc(20);
  head.write('glTF', 0, 'ascii'); head.writeUInt32LE(2, 4);
  head.writeUInt32LE(20 + Buffer.byteLength(text) + rest.length, 8);
  head.writeUInt32LE(Buffer.byteLength(text), 12); head.writeUInt32LE(0x4E4F534A, 16);
  return Buffer.concat([head, Buffer.from(text), rest]);
}

const only = process.argv[2];
for (const key of only ? [only] : KEYS) {
  const src = join(ROOT, 'scripts', 'booth-designs', `${key}.sculta`);
  const out = join(ROOT, 'booths', `${key}-stand.glb`);
  const report = JSON.parse(execSync(`${SCULTA} eval --scene --json -o "${out}" "${src}"`, { encoding: 'utf8' }));
  const buf = fs.readFileSync(out);
  const { faces, json } = flattenLogoUVs(buf);
  if (!faces) throw new Error(`${key}: no "logo" panel found`);
  fs.writeFileSync(out, writeGlb(buf, json));
  // Sculta reports Z-up bounds per part: [width, depth, height] of their union.
  const parts = Object.values(report.parts);
  const [w, d, h] = [0, 1, 2].map((i) => Math.max(...parts.map((q) => q.bbox_max[i])) - Math.min(...parts.map((q) => q.bbox_min[i])));
  console.log(`${key}: footprint [${w.toFixed(1)}, ${d.toFixed(1)}], ${h.toFixed(1)}m tall, ${(fs.statSync(out).size / 1024).toFixed(0)} KB`);
}
