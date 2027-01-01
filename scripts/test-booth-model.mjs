// scripts/test-booth-model.mjs
// The built-in stand models in booths/ are shipped binaries: nothing else in
// the repo can tell you what is inside one, and the two things that would go
// wrong are both silent.
//
//   1. BRANDING. The stands were first drawn from real companies' stands. If a
//      mark survives into a model, evenclo ships another company's trademark to
//      every event on the platform and nobody notices until they do.
//   2. THE ORIGIN. floorplan-renderer.js drops a model at the booth's centre and
//      scales it to the booth. A model authored off to one side hangs out in
//      the aisle, and it reads as a placement bug rather than an asset bug.
//
// No dependencies — a GLB is a header plus a JSON chunk, and that is all this
// needs. (The BUILD runs Sculta; see build-booth-designs.mjs.)
//
//   node scripts/test-booth-model.mjs

import assert from 'assert';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { STAND_TYPES } from '../booth-3d.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

// Anything that would betray where a model came from. Deliberately broad: a
// false positive costs one rename, a false negative ships a trademark.
const BRANDED = /neageo|omega\b|chemical|molecule|health|laborator|inner_?text|phamplet|pamphlet/i;

function readGlb(file) {
  const fd = fs.openSync(file, 'r');
  const head = Buffer.alloc(20);
  fs.readSync(fd, head, 0, 20, 0);
  assert.strictEqual(head.toString('ascii', 0, 4), 'glTF', `${file} is not a GLB`);
  const len = head.readUInt32LE(12);
  const buf = Buffer.alloc(len);
  fs.readSync(fd, buf, 0, len, 20);
  fs.closeSync(fd);
  return JSON.parse(buf.toString('utf8'));
}

// Column-major 4x4, the layout glTF itself uses.
const mul = (a, b) => {
  const o = new Array(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++)
    for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return o;
};
const apply = (m, p) => [0, 1, 2].map(r => m[r] * p[0] + m[4 + r] * p[1] + m[8 + r] * p[2] + m[12 + r]);

// A node's local transform: an explicit matrix if it has one, otherwise
// T * R * S. Blender's exporter writes a Z-up-to-Y-up rotation onto its roots,
// so rotation is the normal case here, not an exception.
function localMatrix(n) {
  if (n.matrix) return n.matrix;
  const [x, y, z, w] = n.rotation || [0, 0, 0, 1];
  const [sx, sy, sz] = n.scale || [1, 1, 1];
  const [tx, ty, tz] = n.translation || [0, 0, 0];
  return [
    (1 - 2 * (y * y + z * z)) * sx, (2 * (x * y + z * w)) * sx, (2 * (x * z - y * w)) * sx, 0,
    (2 * (x * y - z * w)) * sy, (1 - 2 * (x * x + z * z)) * sy, (2 * (y * z + x * w)) * sy, 0,
    (2 * (x * z + y * w)) * sz, (2 * (y * z - x * w)) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
    tx, ty, tz, 1,
  ];
}

// World-space bounds, walking the node tree the way a viewer does. Each mesh's
// accessor min/max is an axis-aligned box in LOCAL space, so all eight of its
// corners have to be transformed — taking just min and max through a rotation
// gives an answer that is quietly wrong.
function bounds(g) {
  const box = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
  const walk = (idx, parent) => {
    const n = g.nodes[idx];
    const m = mul(parent, localMatrix(n));
    if (n.mesh != null) {
      for (const p of g.meshes[n.mesh].primitives) {
        const a = g.accessors[p.attributes.POSITION];
        if (!a || !a.min) continue;
        for (let c = 0; c < 8; c++) {
          const w = apply(m, [c & 1 ? a.max[0] : a.min[0], c & 2 ? a.max[1] : a.min[1], c & 4 ? a.max[2] : a.min[2]]);
          for (let i = 0; i < 3; i++) {
            box.min[i] = Math.min(box.min[i], w[i]);
            box.max[i] = Math.max(box.max[i], w[i]);
          }
        }
      }
    }
    for (const c of n.children || []) walk(c, m);
  };
  const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  for (const r of g.scenes[g.scene || 0].nodes) walk(r, I);
  return box;
}

const models = Object.entries(STAND_TYPES).filter(([, t]) => t.model);
assert.ok(models.length, 'no built-in stand models registered');

for (const [key, type] of models) {
  const file = path.join(ROOT, type.model);
  assert.ok(fs.existsSync(file), `stand type "${key}" points at ${type.model}, which is not in the repo`);
  const mb = fs.statSync(file).size / 1048576;
  const g = readGlb(file);

  // Someone re-running the build with the wrong settings, or committing the
  // authoring file by mistake, is the realistic way this regresses.
  assert.ok(mb < 12, `${type.model} is ${mb.toFixed(1)}MB — too big to send to a phone on a floor plan`);

  for (const m of g.materials || []) {
    assert.ok(!BRANDED.test(m.name || ''), `${type.model}: branded material "${m.name}"`);
  }
  for (const t of g.textures || []) {
    assert.ok(!BRANDED.test(t.name || ''), `${type.model}: branded texture "${t.name}"`);
  }
  for (const im of g.images || []) {
    assert.ok(!BRANDED.test(im.name || ''), `${type.model}: branded image "${im.name}"`);
  }

  // The logo slot the renderer hangs the exhibitor's own logo on. It must exist
  // (or branding silently does nothing) and must carry no artwork of its own
  // (or the previous owner's logo shows through under someone else's name).
  const slot = (g.materials || []).find(m => m.name === type.logoMaterial);
  assert.ok(slot, `${type.model}: no "${type.logoMaterial}" material for the exhibitor's logo`);
  const pbr = slot.pbrMetallicRoughness || {};
  assert.ok(!pbr.baseColorTexture, `${type.model}: the logo slot still has artwork on it`);
  assert.ok(!slot.emissiveTexture, `${type.model}: the logo slot still has emissive artwork on it`);
  // Empty means invisible: an unsold stand must not show a grey rectangle
  // where a logo would be.
  assert.strictEqual(slot.alphaMode, 'BLEND', `${type.model}: the empty logo slot must blend out`);
  assert.strictEqual((pbr.baseColorFactor || [1, 1, 1, 1])[3], 0, `${type.model}: the empty logo slot must be transparent`);
  // A logo needs UVs spanning the panel. Sculta's own atlas unwrap fills only a
  // corner of 0..1 per face; build-booth-designs.mjs flattens it to the full range.
  const slotIdx = g.materials.indexOf(slot);
  for (const m of g.meshes || []) for (const p of m.primitives) {
    if (p.material !== slotIdx) continue;
    const uv = g.accessors[p.attributes.TEXCOORD_0];
    assert.ok(uv, `${type.model}: a logo panel has no UVs, so a logo cannot show on it`);
    assert.deepStrictEqual([uv.min, uv.max], [[0, 0], [1, 1]], `${type.model}: logo panel UVs do not span the panel (rebuild with build-booth-designs.mjs)`);
  }

  // A texture on a part with no UVs renders as one flat colour, silently.
  (g.materials || []).forEach((m, i) => {
    if (!m.pbrMetallicRoughness?.baseColorTexture && !m.normalTexture) return;
    for (const mesh of g.meshes || []) for (const p of mesh.primitives) {
      if (p.material === i) assert.ok(p.attributes.TEXCOORD_0 != null, `${type.model}: "${m.name}" is textured but a part using it has no UVs`);
    }
  });
  for (const im of g.images || []) assert.ok(im.bufferView != null, `${type.model}: image "${im.name}" is not embedded`);

  const b = bounds(g);
  const size = [0, 1, 2].map(i => b.max[i] - b.min[i]);
  // Origin at the centre of the footprint, sitting on y=0 — the contract in
  // booth-3d.js and the one the renderer places against. 2cm of slack.
  assert.ok(Math.abs(b.max[0] + b.min[0]) < 0.02, `${type.model}: origin is ${((b.max[0] + b.min[0]) / 2).toFixed(2)}m off centre in x`);
  assert.ok(Math.abs(b.max[2] + b.min[2]) < 0.02, `${type.model}: origin is ${((b.max[2] + b.min[2]) / 2).toFixed(2)}m off centre in z`);
  assert.ok(Math.abs(b.min[1]) < 0.02, `${type.model}: does not sit on the floor (y min ${b.min[1].toFixed(2)})`);

  // Metres, not centimetres or inches. A stand is between a phone box and a
  // small building; anything else means the export scale was wrong.
  assert.ok(size[1] > 1.5 && size[1] < 12, `${type.model}: ${size[1].toFixed(1)}m tall — wrong units?`);
  assert.ok(size[0] > 1 && size[0] < 60 && size[2] > 1 && size[2] < 60, `${type.model}: implausible footprint`);

  // The declared footprint drives modelScale(), so it has to match the file.
  if (type.footprint) {
    assert.ok(Math.abs(type.footprint[0] - size[0]) < 0.2 && Math.abs(type.footprint[1] - size[2]) < 0.2,
      `${type.model}: STAND_TYPES says ${type.footprint.join('x')}m, the file is ${size[0].toFixed(1)}x${size[2].toFixed(1)}m`);
  }

  console.log(`ok  ${key}: ${mb.toFixed(2)}MB, ${size[0].toFixed(1)}×${size[2].toFixed(1)}m footprint, ` +
              `${size[1].toFixed(1)}m tall, ${(g.materials || []).length} materials, unbranded`);
}

console.log('booth models: ok');
