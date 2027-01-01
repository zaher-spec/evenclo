// Build the built-in stands in booths/ from their Sculta scripts in
// scripts/booth-designs/<key>.sculta (https://github.com/wrong-nebula/sculta).
//   node scripts/build-booth-designs.mjs          build all
//   node scripts/build-booth-designs.mjs corner   build one
// Writes booths/<key>-stand-<hash>.glb and points STAND_TYPES in booth-3d.js at
// it: /booths is served immutable for a year (server.js), so a changed stand
// must be a new filename. Prints each footprint; then run test-booth-model.mjs.
//
// Sculta runs through a pinned npx rather than a dependency: only this script
// needs it, and the server image should not carry it.
//
// One fix-up after Sculta: the logo panels. Sculta's unwrap() packs a box's six
// faces into an atlas, so a logo hung on it (booth-scene.js#brand) would show
// rotated and cropped. Each face of a panel gets a flat projection instead:
// u runs left to right as seen from that face, v bottom (0) to top (1), which
// is what a TextureLoader texture (flipY) reads upright.
//
// Then the textures, which Sculta cannot author: MATERIALS below maps a
// material name to a set in scripts/booth-designs/textures (512px colour and
// normal maps cut from ambientCG CC0 sets, named beside each entry). Colour maps
// are grey except wood, so the material's own colour from the .sculta still
// tints them. Textured parts get box-projected UVs in metres, so a carpet tile
// stays 1 m whatever the size of the floor; curved parts (project: 'cylinder')
// are unrolled around their arc instead, so the projection has no seam.
import fs from 'node:fs';
import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SCULTA = 'npx -y sculta-3d@0.6.0';
const KEYS = ['corner', 'island', 'curve', 'modern'];
const TEX = join(ROOT, 'scripts', 'booth-designs', 'textures');

// material -> texture set (tile in metres), roughness, normal strength
const MATERIALS = {
  carpet:    { set: 'carpet', tile: 1.0, roughness: 1.0 },      // Carpet012
  floor:     { set: 'carpet', tile: 1.0, roughness: 1.0 },
  pouf:      { set: 'fabric', tile: 0.4, roughness: 0.9 },      // Fabric026
  sofa:      { set: 'fabric', tile: 0.5, roughness: 0.9 },
  banner:    { project: 'cylinder', set: 'fabric', tile: 0.6, roughness: 0.85, normal: 0.5 },
  banner_in: { project: 'cylinder', set: 'fabric', tile: 0.6, roughness: 0.85, normal: 0.5 },
  graphic:   { project: 'cylinder', set: 'fabric', tile: 0.6, roughness: 0.8, normal: 0.4 },
  white:     { set: 'plaster', tile: 1.5, roughness: 0.75, normal: 0.5 }, // PaintedPlaster017
  wall:      { set: 'plaster', tile: 1.5, roughness: 0.75, normal: 0.5 },
  brand:     { set: 'plaster', tile: 1.5, roughness: 0.7, normal: 0.5 },
  door:      { set: 'plaster', tile: 1.0, roughness: 0.6, normal: 0.3 },
  canopy:    { set: 'plaster', tile: 2.0, roughness: 0.7, normal: 0.4 },
  concrete:  { set: 'concrete', tile: 2.0, roughness: 0.55 },   // Concrete034
  alu:       { set: 'metal', tile: 0.5, roughness: 0.35, metallic: 0.9 }, // Metal009
  seat:      { set: 'leather', tile: 0.4, roughness: 0.5 },     // Leather037
  wood:      { set: 'wood', tile: 1.0, roughness: 0.6, color: [1, 1, 1] }, // Wood099, keeps its own colour
  // no texture, finish only: a screen that is on, glass that reflects
  screen:    { roughness: 0.12, metallic: 0.2, emissive: [0.02, 0.035, 0.07] },
  glass:     { roughness: 0.05 },
};

function readGlb(buf) {
  const jsonLen = buf.readUInt32LE(12);
  const json = JSON.parse(buf.toString('utf8', 20, 20 + jsonLen));
  const binStart = 20 + jsonLen + 8;
  return { json, bin: Buffer.from(buf.subarray(binStart, binStart + buf.readUInt32LE(20 + jsonLen))) };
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

function flattenLogoUVs(g, bin, slotName = 'logo') {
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
  return faces;
}

// The circle through a curved part, seen from above (least-squares fit of
// x^2 + z^2 + Dx + Ez + F = 0). One part = one arc: the wall, the ring banner.
function fitCircle(P) {
  const S = Array.from({ length: 3 }, () => [0, 0, 0, 0]);
  for (let k = 0; k < P.count; k++) {
    const [x, , z] = P.get(k), row = [x, z, 1], rhs = -(x * x + z * z);
    for (let i = 0; i < 3; i++) { for (let j = 0; j < 3; j++) S[i][j] += row[i] * row[j]; S[i][3] += row[i] * rhs; }
  }
  for (let i = 0; i < 3; i++) for (let r = 0; r < 3; r++) if (r !== i) {
    const f = S[r][i] / S[i][i];
    for (let c = i; c < 4; c++) S[r][c] -= f * S[i][c];
  }
  const [D, E, F] = [0, 1, 2].map((i) => S[i][3] / S[i][i]);
  const cx = -D / 2, cz = -E / 2;
  return { cx, cz, r: Math.sqrt(cx * cx + cz * cz - F) };
}

// Append bytes to the binary chunk as a new bufferView (4-byte aligned).
function appendView(g, chunks, bytes) {
  const offset = chunks.reduce((n, b) => n + b.length, 0);
  chunks.push(bytes, Buffer.alloc((4 - (bytes.length % 4)) % 4));
  g.bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: bytes.length });
  return g.bufferViews.length - 1;
}

function applyTextures(g, bin) {
  const chunks = [bin, Buffer.alloc((4 - (bin.length % 4)) % 4)];
  g.images ||= []; g.textures ||= []; g.samplers ||= [];
  g.samplers.push({ magFilter: 9729, minFilter: 9987, wrapS: 10497, wrapT: 10497 }); // linear, mipmapped, repeat
  const sampler = g.samplers.length - 1;
  const texOf = new Map();
  const texture = (file) => {
    if (!texOf.has(file)) {
      const bufferView = appendView(g, chunks, fs.readFileSync(join(TEX, file)));
      g.images.push({ name: file.replace(/\.jpg$/, ''), mimeType: 'image/jpeg', bufferView });
      g.textures.push({ sampler, source: g.images.length - 1 });
      texOf.set(file, g.textures.length - 1);
    }
    return texOf.get(file);
  };
  const used = new Set();
  (g.materials || []).forEach((m, i) => {
    const t = MATERIALS[m.name];
    if (!t) return;
    const pbr = (m.pbrMetallicRoughness ||= {});
    pbr.roughnessFactor = t.roughness;
    if (t.metallic != null) pbr.metallicFactor = t.metallic;
    if (t.emissive) m.emissiveFactor = t.emissive;
    if (!t.set) return;
    used.add(i);
    pbr.baseColorTexture = { index: texture(`${t.set}-color.jpg`) };
    if (t.color) pbr.baseColorFactor = [...t.color, (pbr.baseColorFactor || [1, 1, 1, 1])[3]];
    m.normalTexture = { index: texture(`${t.set}-normal.jpg`), scale: t.normal ?? 1 };
  });
  // Box projection in metres: each vertex takes the plane its normal faces most.
  for (const mesh of g.meshes || []) for (const p of mesh.primitives) {
    if (!used.has(p.material)) continue;
    const { tile, project } = MATERIALS[g.materials[p.material].name];
    const P = view(g, bin, p.attributes.POSITION);
    const N = view(g, bin, p.attributes.NORMAL);
    const circle = project === 'cylinder' ? fitCircle(P) : null;
    const uv = Buffer.alloc(P.count * 8);
    let lo = [Infinity, Infinity], hi = [-Infinity, -Infinity];
    for (let k = 0; k < P.count; k++) {
      const [x, y, z] = P.get(k), [nx, ny, nz] = N.get(k).map(Math.abs);
      const t = circle && ny < 0.7
        ? [Math.atan2(z - circle.cz, x - circle.cx) * circle.r, y] // around the curve, in metres
        : ny >= nx && ny >= nz ? [x, z] : nx >= nz ? [z, y] : [x, y];
      const u = [t[0] / tile, t[1] / tile];
      uv.writeFloatLE(u[0], k * 8); uv.writeFloatLE(u[1], k * 8 + 4);
      lo = lo.map((v, i) => Math.min(v, u[i])); hi = hi.map((v, i) => Math.max(v, u[i]));
    }
    g.accessors.push({ bufferView: appendView(g, chunks, uv), componentType: 5126, count: P.count, type: 'VEC2', min: lo, max: hi });
    p.attributes.TEXCOORD_0 = g.accessors.length - 1;
    delete p.attributes.TANGENT; // made for Sculta's own UVs; three.js derives them for a normal map
    if (circle) splitSeam(g, chunks, p, (2 * Math.PI * circle.r) / tile);
  }
  const out = Buffer.concat(chunks);
  g.buffers[0].byteLength = out.length;
  return out;
}

// A full ring unrolled by angle has one seam where u jumps by a whole
// circumference; a triangle across it would smear the texture over one strip.
// Give that triangle's low-u corners copies of themselves with u + period.
function splitSeam(g, chunks, p, period) {
  if (p.indices == null) return;
  const all = Buffer.concat(chunks); // views address the whole chunk, old and appended
  const ia = g.accessors[p.indices], iv = g.bufferViews[ia.bufferView];
  const size = { 5121: 1, 5123: 2, 5125: 4 }[ia.componentType];
  const read = { 1: 'readUInt8', 2: 'readUInt16LE', 4: 'readUInt32LE' }[size];
  const idx = Array.from({ length: ia.count }, (_, k) => all[read]((iv.byteOffset || 0) + (ia.byteOffset || 0) + k * size));
  const U = view(g, all, p.attributes.TEXCOORD_0);
  const copies = new Map(); // old vertex -> its copy across the seam
  let count = U.count;
  for (let t = 0; t < idx.length; t += 3) {
    const us = [0, 1, 2].map((c) => U.get(idx[t + c])[0]);
    if (Math.max(...us) - Math.min(...us) < period / 2) continue;
    const mid = (Math.max(...us) + Math.min(...us)) / 2;
    for (let c = 0; c < 3; c++) if (us[c] < mid) {
      const v = idx[t + c];
      if (!copies.has(v)) copies.set(v, count++);
      idx[t + c] = copies.get(v);
    }
  }
  if (!copies.size) return;
  for (const [name, i] of Object.entries(p.attributes)) {
    const A = view(g, all, i); // throws on a non-float attribute rather than corrupting it
    const n = { VEC2: 2, VEC3: 3, VEC4: 4 }[g.accessors[i].type];
    const out = Buffer.alloc(count * n * 4);
    for (let k = 0; k < A.count; k++) A.get(k).forEach((x, c) => out.writeFloatLE(x, (k * n + c) * 4));
    for (const [v, k] of copies) A.get(v).forEach((x, c) => out.writeFloatLE(name === 'TEXCOORD_0' && c === 0 ? x + period : x, (k * n + c) * 4));
    const acc = { ...g.accessors[i], bufferView: appendView(g, chunks, out), byteOffset: 0, count };
    if (name === 'TEXCOORD_0') acc.max = [acc.max[0] + period, acc.max[1]];
    g.accessors.push(acc);
    p.attributes[name] = g.accessors.length - 1;
  }
  const ib = Buffer.alloc(idx.length * 4);
  idx.forEach((v, k) => ib.writeUInt32LE(v, k * 4));
  g.accessors.push({ bufferView: appendView(g, chunks, ib), componentType: 5125, count: idx.length, type: 'SCALAR' });
  p.indices = g.accessors.length - 1;
}

function writeGlb(json, bin) {
  let text = JSON.stringify(json);
  while (Buffer.byteLength(text) % 4) text += ' ';
  const jsonHead = Buffer.alloc(8), binHead = Buffer.alloc(8), head = Buffer.alloc(12);
  jsonHead.writeUInt32LE(Buffer.byteLength(text), 0); jsonHead.writeUInt32LE(0x4E4F534A, 4);
  binHead.writeUInt32LE(bin.length, 0); binHead.writeUInt32LE(0x004E4942, 4);
  head.write('glTF', 0, 'ascii'); head.writeUInt32LE(2, 4);
  head.writeUInt32LE(12 + 8 + Buffer.byteLength(text) + 8 + bin.length, 8);
  return Buffer.concat([head, jsonHead, Buffer.from(text), binHead, bin]);
}

// Self-check: a 4.2 m circle centred at (1, -2) must come back as itself.
{
  const pts = Array.from({ length: 12 }, (_, k) => [1 + 4.2 * Math.cos(k / 2), 0, -2 + 4.2 * Math.sin(k / 2)]);
  const c = fitCircle({ count: pts.length, get: (k) => pts[k] });
  if (Math.abs(c.cx - 1) > 1e-6 || Math.abs(c.cz + 2) > 1e-6 || Math.abs(c.r - 4.2) > 1e-6) throw new Error('fitCircle is wrong');
}

const only = process.argv[2];
for (const key of only ? [only] : KEYS) {
  const src = join(ROOT, 'scripts', 'booth-designs', `${key}.sculta`);
  const tmp = join(ROOT, 'booths', `${key}-stand.build.glb`);
  const report = JSON.parse(execSync(`${SCULTA} eval --scene --json -o "${tmp}" "${src}"`, { encoding: 'utf8' }));
  const { json, bin } = readGlb(fs.readFileSync(tmp));
  fs.rmSync(tmp);
  if (!flattenLogoUVs(json, bin)) throw new Error(`${key}: no "logo" panel found`);
  const glb = writeGlb(json, applyTextures(json, bin));
  const name = `${key}-stand-${createHash('sha256').update(glb).digest('hex').slice(0, 8)}.glb`;
  for (const f of fs.readdirSync(join(ROOT, 'booths'))) if (new RegExp(`^${key}-stand(-[0-9a-f]{8})?\\.glb$`).test(f)) fs.rmSync(join(ROOT, 'booths', f));
  const out = join(ROOT, 'booths', name);
  fs.writeFileSync(out, glb);
  const b3 = join(ROOT, 'booth-3d.js');
  const before = fs.readFileSync(b3, 'utf8');
  const after = before.replace(new RegExp(`'/booths/${key}-stand(-[0-9a-f]{8})?\\.glb'`), `'/booths/${name}'`);
  if (after === before && !before.includes(`'/booths/${name}'`)) throw new Error(`${key}: no model path for it in booth-3d.js STAND_TYPES`);
  fs.writeFileSync(b3, after);
  // Sculta reports Z-up bounds per part: [width, depth, height] of their union.
  const parts = Object.values(report.parts);
  const [w, d, h] = [0, 1, 2].map((i) => Math.max(...parts.map((q) => q.bbox_max[i])) - Math.min(...parts.map((q) => q.bbox_min[i])));
  console.log(`${name}: footprint [${w.toFixed(1)}, ${d.toFixed(1)}], ${h.toFixed(1)}m tall, ${(fs.statSync(out).size / 1024).toFixed(0)} KB`);
}
