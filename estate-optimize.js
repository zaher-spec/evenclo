// estate-optimize.js
// A Web Worker that turns a client's GLB into something a browser can actually
// stream, on the machine of whoever is uploading it. Runs off the main thread
// because the geometry passes take tens of seconds on a real compound and a
// frozen tab reads as a crashed one.
//
// WHY NOT ON THE SERVER. This work is minutes of CPU and gigabytes of memory
// per model. There is no queue system in this repo, and putting it in a request
// cycle on Cloud Run would take the API down with it. The browser already has
// the file in hand, has nothing else to do, and costs nothing to use.
//
// THE VERDICT COMES FIRST, ALWAYS. The kit's worst real client file was a
// 1.6 GB, 26.7M-triangle archviz scene at half scale with 8K texture sets — an
// interior rendering project, not a web export. No pipeline saves that; it has
// to go back to the client or through Blender. So the header is parsed before
// any work starts and a hopeless model is rejected with the numbers that make
// the case, rather than after ten minutes of grinding.
//
// Usage from the page:
//   const w = new Worker('/estate-optimize.js', { type: 'module' });
//   w.postMessage({ buffer }, [buffer]);          // transferred, not copied
//   w.onmessage = (e) => e.data.type === 'verdict' | 'progress' | 'done' | 'error'

const CDN = 'https://cdn.jsdelivr.net/npm';
const GT = '4.1.1';

// Past these a model is not slow, it is wrong — and the fix is upstream in
// whatever exported it. Numbers from the kit's failure log: a residential unit
// lands at 20-80 MB and under 2M triangles, and everything that ever blew up
// was an order of magnitude outside that.
export const LIMITS = {
  bytes: 400 * 1024 * 1024,
  triangles: 3_000_000,
  // A model whose longest side is under a metre or over five kilometres is in
  // the wrong units — millimetres, or centimetres read as metres. The kit hit
  // exactly this: a "5.46 x 4.37 m apartment" that was really at 0.5x scale.
  spanMin: 1,
  spanMax: 5000,
};

/* ------------------------------------------------------------------ *
 * The verdict — parsed straight out of the GLB container, no decoding.
 * This is inspect-glb.py, in about forty lines, and it runs instantly on a
 * 1.6 GB file because it never looks past the JSON chunk.
 * ------------------------------------------------------------------ */
export function inspectGlb(buffer) {
  const view = new DataView(buffer);
  const bad = 'Not a .glb file, or the file is truncated. A .gltf with separate .bin/.jpg files must be packed into a .glb first.';
  if (view.byteLength < 20 || view.getUint32(0, true) !== 0x46546c67) throw new Error(bad);

  // The declared lengths are attacker-and-accident controlled: a file that
  // merely STARTS with "glTF" gets this far, and a truncated upload always
  // does. Trusting jsonLen buys a RangeError from a 2 GB allocation instead of
  // a message anyone can act on.
  const jsonLen = view.getUint32(12, true);
  if (view.getUint32(16, true) !== 0x4e4f534a) throw new Error(bad);   // chunk type 'JSON'
  if (!jsonLen || 20 + jsonLen > view.byteLength) throw new Error(bad);

  let json;
  try {
    json = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 20, jsonLen)));
  } catch (e) {
    throw new Error(`${bad} (its JSON chunk does not parse: ${e.message})`);
  }
  if (!json || typeof json !== 'object') throw new Error(bad);

  const accessors = json.accessors || [];
  const views = json.bufferViews || [];
  let triangles = 0;
  for (const mesh of json.meshes || []) {
    for (const prim of mesh.primitives || []) {
      // mode 4 (or absent) is TRIANGLES; everything else is lines or points.
      if (prim.mode != null && prim.mode !== 4) continue;
      const count = prim.indices != null
        ? (accessors[prim.indices] || {}).count
        : (accessors[(prim.attributes || {}).POSITION] || {}).count;
      triangles += Math.floor((count || 0) / 3);
    }
  }

  // Where the bytes actually are. The kit wasted a round compressing textures
  // that turned out to be 0.72 MB of an 11.53 MB model — the budget belongs to
  // whichever side dominates, so say which does.
  let textureBytes = 0;
  for (const img of json.images || []) {
    if (img.bufferView == null) continue;
    textureBytes += (views[img.bufferView] || {}).byteLength || 0;
  }

  // The scene's extent, from POSITION accessor min/max — present in every
  // conformant glTF, so no geometry has to be read to get it.
  let lo = [Infinity, Infinity, Infinity];
  let hi = [-Infinity, -Infinity, -Infinity];
  for (const a of accessors) {
    if (!a.min || !a.max || a.type !== 'VEC3' || a.min.length !== 3) continue;
    for (let i = 0; i < 3; i++) { lo[i] = Math.min(lo[i], a.min[i]); hi[i] = Math.max(hi[i], a.max[i]); }
  }
  const bbox = isFinite(lo[0]) ? { min: lo, max: hi } : null;
  // Node transforms are ignored here, so this is the extent of the raw meshes.
  // It is a scale sanity check, not a survey — an exporter writing millimetres
  // shows up as a 4000-unit "apartment" either way.
  const span = bbox ? Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) : 0;

  const report = {
    bytes: buffer.byteLength,
    generator: (json.asset || {}).generator || 'unknown',
    meshes: (json.meshes || []).length,
    materials: (json.materials || []).length,
    images: (json.images || []).length,
    triangles, textureBytes,
    geometryBytes: Math.max(0, buffer.byteLength - textureBytes),
    bbox, span,
    extensions: json.extensionsUsed || [],
  };

  const reasons = [];
  const warnings = [];
  const mb = (n) => `${(n / 1048576).toFixed(1)} MB`;

  if (report.bytes > LIMITS.bytes) {
    reasons.push(`The file is ${mb(report.bytes)}. Above ${mb(LIMITS.bytes)} the browser cannot optimize it — reduce it at source first.`);
  }
  if (triangles > LIMITS.triangles) {
    reasons.push(`${triangles.toLocaleString()} triangles. Reduce to under 2,000,000 — this is a rendering scene, not a web export. Decimate in Blender, in small batches.`);
  }
  if (bbox && span && (span < LIMITS.spanMin || span > LIMITS.spanMax)) {
    reasons.push(`The model measures ${span.toFixed(2)} units across, which is not metres. Apply scale in Blender and re-export with +Y up.`);
  }
  if (textureBytes > report.geometryBytes && textureBytes > 20 * 1048576) {
    warnings.push(`Textures are ${mb(textureBytes)} of ${mb(report.bytes)}. Geometry compression will not touch them — downscale the texture set to 2K at source for a much smaller model.`);
  }
  if (report.images > 150) {
    warnings.push(`${report.images} images. Most of these are usually a material library that was never atlased.`);
  }
  if (!triangles) warnings.push('No triangles found. This file may contain only lines, points or cameras.');

  return { ...report, ok: reasons.length === 0, reasons, warnings };
}

/* ------------------------------------------------------------------ *
 * The pipeline.
 *
 * ORDER IS LOad-BEARING and was reached the hard way — see the kit's handoff.
 * `join` on its own de-instances shared geometry: draw calls fell 4,900 -> 109
 * but triangles ROSE 439k -> 535k, because every repeated wall got its own
 * copy. flatten -> dedup -> instance -> join keeps the instancing
 * (EXT_mesh_gpu_instancing, which three.js reads natively) and lands at 140
 * draw calls with the original 439k triangles. Do not reorder these.
 *
 * `simplify` is deliberately absent: it bought 12.63 -> 11.40 MB and risks
 * eating architectural detail, which is the one thing the buyer is looking at.
 *
 * DEVIATION FROM THE KIT: no texture step. The kit resized to 1024 and
 * re-encoded to WebP, and that single step produced its entire §5.2 failure
 * class — libvips rejecting CMYK JPEGs and 16-bit PNGs out of print-sourced
 * material libraries, environment-dependent enough that "works here" meant
 * nothing. It is also usually aimed at the wrong target: meshopt on geometry
 * took 12.63 -> 5.69 MB, where the textures were 0.72 MB to begin with. So the
 * verdict REPORTS the texture/geometry split and tells the employee to fix
 * textures at source when they dominate, and the worker only touches geometry,
 * where the win is and where nothing throws.
 * ------------------------------------------------------------------ */

async function loadTools() {
  const [core, functions, extensions, meshopt] = await Promise.all([
    import(`${CDN}/@gltf-transform/core@${GT}/+esm`),
    import(`${CDN}/@gltf-transform/functions@${GT}/+esm`),
    import(`${CDN}/@gltf-transform/extensions@${GT}/+esm`),
    import(`${CDN}/meshoptimizer@0.20.0/meshopt_encoder.module.js`),
  ]);
  await meshopt.MeshoptEncoder.ready;
  return { core, functions, extensions, MeshoptEncoder: meshopt.MeshoptEncoder };
}

export async function optimizeGlb(buffer, onProgress) {
  const say = onProgress || (() => {});
  say('Loading tools', 0.05);
  const { core, functions, extensions, MeshoptEncoder } = await loadTools();

  const io = new core.WebIO()
    .registerExtensions(extensions.ALL_EXTENSIONS)
    .registerDependencies({ 'meshopt.encoder': MeshoptEncoder });

  say('Reading model', 0.15);
  const doc = await io.readBinary(new Uint8Array(buffer));

  const steps = [
    ['Flattening the scene graph', functions.flatten()],
    ['Removing duplicates', functions.dedup()],
    ['Finding repeated geometry', functions.instance({ min: 2 })],
    ['Merging draw calls', functions.join()],
    ['Welding vertices', functions.weld()],
    // meshopt() quantizes as part of its own work, so the kit's separate
    // `quantize` step is not repeated here — running both quantizes twice and
    // the second pass is measurably worse, not better.
    ['Compressing geometry', functions.meshopt({ encoder: MeshoptEncoder, level: 'high' })],
  ];

  for (let i = 0; i < steps.length; i++) {
    const [label, fn] = steps[i];
    say(label, 0.2 + 0.65 * (i / steps.length));
    try {
      await doc.transform(fn);
    } catch (err) {
      // Fail soft, one step at a time. A model that will not weld still
      // benefits from everything else, and shipping something slightly larger
      // beats handing back nothing at all.
      console.warn(`[estate-optimize] "${label}" failed, skipping:`, err);
      say(`${label} — skipped`, 0.2 + 0.65 * ((i + 1) / steps.length));
    }
  }

  say('Writing', 0.9);
  const out = await io.writeBinary(doc);
  say('Done', 1);
  // .slice() because writeBinary may hand back a view onto a larger buffer,
  // and a transferable has to be the exact bytes.
  return out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength);
}

/* ------------------------------------------------------------------ *
 * Worker entry point. Guarded so the page can import inspectGlb() directly
 * for the instant verdict without this ever binding onmessage on the window.
 * ------------------------------------------------------------------ */
if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  self.onmessage = async (e) => {
    const { buffer, force } = e.data || {};
    try {
      const verdict = inspectGlb(buffer);
      self.postMessage({ type: 'verdict', verdict });
      if (!verdict.ok && !force) {
        self.postMessage({ type: 'rejected', reasons: verdict.reasons });
        return;
      }
      const before = buffer.byteLength;
      const out = await optimizeGlb(buffer, (label, progress) =>
        self.postMessage({ type: 'progress', label, progress }));
      // Re-read the optimized file so model_meta records what is actually
      // being served, not what arrived.
      const after = inspectGlb(out);
      self.postMessage({
        type: 'done',
        buffer: out,
        meta: {
          bytes: after.bytes, triangles: after.triangles, meshes: after.meshes,
          materials: after.materials, images: after.images,
          bbox: after.bbox, source_bytes: before,
        },
      }, [out]);
    } catch (err) {
      // Never assert a cause from a catch-all — the kit lost two rounds of
      // debugging to a handler that blamed meshopt for an unrelated fault.
      self.postMessage({ type: 'error', message: (err && err.message) || String(err) });
    }
  };
}
