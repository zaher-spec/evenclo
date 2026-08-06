// estate-scene.js
// The 3D property explorer, as an actual scene. THE one place three.js is
// driven for real estate: the public explorer (real-estate-renderer.js) and the
// authoring console (real-estate.html) both mount this, so the shot an employee
// captures is the shot a buyer flies to. Same rule booth-scene.js follows for
// halls.
//
// WHY THIS IS NOT booth-scene.js. That file lights a hall with an ambient light
// and MeshLambertMaterial, which is right for coloured boxes standing in for
// stands and wrong for a furnished apartment: no environment map, no tone
// mapping, no shadows. It also has no camera animation and no clipping plane.
// The two scenes want opposite things from the renderer, so they are two files.
// It is deliberately NOT imported here either — canRender() is five lines, and
// importing it to get them would pull booth-3d.js's hall arithmetic onto every
// public explorer page.
//
// Ported from the unit-explorer kit's app.src.js, minus its unit-local
// (centre / angleDeg / ceiling) camera frame. That frame existed so cameras
// hand-written into JSON could survive a re-export, and it cost a PCA, an SVD
// sign-normalization bug and a Python dependency. Stops here are captured by
// orbiting against the exact GLB that gets stored, so world coordinates are
// simply correct.
//
// HOSTS MUST DECLARE AN IMPORT MAP, same contract and same pinned version as
// booth-scene.js — two copies of three on one page break its instanceof checks:
//
//   <script type="importmap">
//   {"imports":{"three":"https://cdn.jsdelivr.net/npm/three@0.161.0/build/three.module.js",
//               "three/addons/":"https://cdn.jsdelivr.net/npm/three@0.161.0/examples/jsm/"}}
//   </script>

export const THREE_VERSION = '0.161.0';

let threeLib = null;

export function loadThree() {
  if (!threeLib) {
    threeLib = Promise.all([
      import('three'),
      import('three/addons/controls/OrbitControls.js'),
      import('three/addons/loaders/GLTFLoader.js'),
      import('three/addons/environments/RoomEnvironment.js'),
      // We emit meshopt from the optimizer, so the decoder is not optional.
      // booth-scene.js wires no decoder at all; adding it there would make
      // every floor-plan page download it for models that never use it.
      import('three/addons/libs/meshopt_decoder.module.js'),
    ]).then(([THREE, oc, gl, re, mo]) => ({
      THREE,
      OrbitControls: oc.OrbitControls,
      GLTFLoader: gl.GLTFLoader,
      RoomEnvironment: re.RoomEnvironment,
      MeshoptDecoder: mo.MeshoptDecoder,
    })).catch((e) => { threeLib = null; throw e; });
  }
  return threeLib;
}

export function canRender() {
  try {
    const c = document.createElement('canvas');
    return !!(c.getContext('webgl2') || c.getContext('webgl'));
  } catch (e) { return false; }
}

// The download, once per URL per page. A compound's six towers share one
// masterplan model and a visitor walks back out to it after every unit, so
// re-fetching would make the trip back feel broken. The BUFFER is cached, not
// the parsed scene: parsing per explorer keeps two explorers on one page (the
// console previews one while editing another) from fighting over one object's
// parent, and from sharing the materials each has to stamp its own clipping
// plane onto.
const bufCache = new Map();

function fetchGlb(url, onProgress) {
  if (!bufCache.has(url)) {
    bufCache.set(url, (async () => {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const total = Number(res.headers.get('content-length') || 0);
      if (!res.body || !total) return res.arrayBuffer();
      const reader = res.body.getReader();
      const chunks = [];
      let got = 0;
      for (;;) {
        const r = await reader.read();
        if (r.done) break;
        chunks.push(r.value);
        got += r.value.length;
        if (onProgress) onProgress(got / total);
      }
      const out = new Uint8Array(got);
      let at = 0;
      for (const c of chunks) { out.set(c, at); at += c.length; }
      return out.buffer;
    })().catch((e) => { bufCache.delete(url); throw e; }));
  }
  return bufCache.get(url);
}

// Generous: a heavy-but-legitimate model on a slow phone is allowed to take a
// while. This is here to turn a silent hang into a sentence, not to police
// performance.
const PARSE_TIMEOUT_MS = 90000;

const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const v3 = (THREE, a, fallback) => new THREE.Vector3(
  ...(Array.isArray(a) && a.length === 3 ? a.map(Number) : (fallback || [0, 0, 0])));

/**
 * Mount the explorer onto a canvas.
 *
 * opts:
 *   onStatus  (text, progress) => void   progress 0..1, or -1 for a failure
 *   onStop    (index, stop) => void      a flight to stop `index` began
 *   onCut     (height) => void           the section cut moved
 *   onHotspot (hotspot) => void          a pin was clicked
 *   onPickPoint ([x,y,z]) => void        a genuine click landed on the model.
 *                                        The console arms itself before using
 *                                        this; the public page ignores it.
 *   idleOrbit  false to disable the drift after 9s (the console does)
 *
 * Returns the API at the bottom of this function.
 */
export function createExplorer(M, canvas, opts = {}) {
  const { THREE } = M;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;

  const renderer = new THREE.WebGLRenderer({
    canvas, antialias: true, alpha: false,
    powerPreference: 'high-performance',
    preserveDrawingBuffer: true,          // snapshot() reads the buffer back
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.12;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.localClippingEnabled = true;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(opts.background || 0x0e1214);

  const camera = new THREE.PerspectiveCamera(45, 1.6, 0.05, 4000);
  camera.position.set(8, 6, 10);

  const controls = new M.OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.055;
  controls.maxPolarAngle = Math.PI * 0.495;   // never drop below the floor
  controls.screenSpacePanning = false;

  // The section cut, and the signature interaction: one real clipping plane
  // stamped onto every material. Doubles as ceiling removal on an interior
  // (doll-house) and as a floor reveal on a tower exterior.
  let cutHeight = 1e6;
  const cutPlane = new THREE.Plane(new THREE.Vector3(0, -1, 0), cutHeight);

  const pmrem = new THREE.PMREMGenerator(renderer);
  const envRT = pmrem.fromScene(new M.RoomEnvironment(), 0.04);
  scene.environment = envRT.texture;

  const sun = new THREE.DirectionalLight(0xffe9cf, 2.4);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.bias = -0.0008;
  sun.shadow.normalBias = 0.02;
  const fill = new THREE.DirectionalLight(0xbcd4e0, 0.55);
  scene.add(sun, sun.target, fill, new THREE.HemisphereLight(0xdfe8ec, 0x2a2622, 0.35));

  /* ---------------- the model ---------------- */
  let root = null;
  let bbox = new THREE.Box3(new THREE.Vector3(-5, 0, -5), new THREE.Vector3(5, 3, 5));
  const parsed = new Map();     // url -> parsed scene, per explorer instance

  function applyClipping(mat) {
    if (!mat) return;
    mat.clippingPlanes = [cutPlane];
    mat.clipShadows = true;
    mat.needsUpdate = true;
  }

  function disposeObject(obj) {
    obj.traverse((o) => {
      if (!o.isMesh) return;
      o.geometry?.dispose();
      for (const m of (Array.isArray(o.material) ? o.material : [o.material])) {
        if (!m) continue;
        for (const k of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'emissiveMap']) m[k]?.dispose();
        m.dispose();
      }
    });
  }

  function mount(obj) {
    if (root) scene.remove(root);
    root = obj;
    scene.add(root);

    bbox = new THREE.Box3().setFromObject(root);
    const size = bbox.getSize(new THREE.Vector3());
    const centre = bbox.getCenter(new THREE.Vector3());
    const span = Math.max(size.x, size.z, 1);

    // Fit the shadow camera to what actually has to cast: a fixed frustum is
    // either starved on a compound or wasting all its resolution on one flat.
    sun.position.set(centre.x - span * 0.5, bbox.max.y + span * 0.8, centre.z + span * 0.9);
    sun.target.position.copy(centre).setY(bbox.min.y);
    const sc = sun.shadow.camera;
    sc.near = 0.5; sc.far = span * 4;
    sc.left = -span; sc.right = span; sc.top = span; sc.bottom = -span;
    sc.updateProjectionMatrix();
    fill.position.set(centre.x + span * 0.6, bbox.max.y + span * 0.5, centre.z - span * 0.8);

    controls.minDistance = Math.max(0.3, span * 0.01);
    controls.maxDistance = span * 6;
    camera.far = Math.max(400, span * 20);
    camera.updateProjectionMatrix();

    // Nothing is cut until someone asks. A model arriving with its ceiling
    // sliced off would look broken, not clever.
    setCut(bbox.max.y + 1);
  }

  async function load(url, onStatus) {
    const report = onStatus || opts.onStatus || (() => {});
    // Silenced once disposed. A load in flight when the host swaps scenes would
    // otherwise keep writing into a status line that now belongs to the scene
    // that replaced it — the stale message wins because it arrives last.
    const status = (text, progress) => { if (alive) report(text, progress); };
    if (!url) { status('No model for this scene.', -1); return false; }

    if (parsed.has(url)) { mount(parsed.get(url)); status('Ready', 1); return true; }

    try {
      status('Downloading model', 0.02);
      const buf = await fetchGlb(url, (p) => status('Downloading model', 0.02 + 0.58 * p));
      status('Building geometry', 0.65);
      const loader = new M.GLTFLoader();
      loader.setMeshoptDecoder(M.MeshoptDecoder);
      // GLTFLoader.parse() can hang with NEITHER callback firing — a texture
      // that never decodes is enough to do it, and an uncompressed 28 MB PNG
      // set will sit here for minutes looking identical to a deadlock. Without
      // this the only symptom is a status line that never changes, which is
      // unactionable for whoever is looking at it and nearly undiagnosable
      // remotely. Say so instead, and name the likely cause.
      const gltf = await Promise.race([
        new Promise((res, rej) => loader.parse(buf, '', res, rej)),
        new Promise((_, rej) => setTimeout(
          () => rej(new Error(`still decoding after ${Math.round(PARSE_TIMEOUT_MS / 1000)}s — the model is probably carrying uncompressed textures. Re-upload it so the optimizer can convert them.`)),
          PARSE_TIMEOUT_MS)),
      ]);
      const obj = gltf.scene;
      obj.traverse((o) => {
        if (!o.isMesh) return;
        o.castShadow = true;
        o.receiveShadow = true;
        for (const m of (Array.isArray(o.material) ? o.material : [o.material])) applyClipping(m);
      });
      parsed.set(url, obj);
      mount(obj);
      status('Ready', 1);
      return true;
    } catch (err) {
      // Never assert a cause from a catch-all. The kit's handler claimed
      // "meshopt GLBs can't be measured" for every failure and sent two rounds
      // of debugging the wrong way.
      console.error('[estate-scene] load failed', url, err);
      status(`The model failed to load: ${err && err.message ? err.message : 'unknown error'}`, -1);
      return false;
    }
  }

  /* ---------------- camera flight ---------------- */
  let stops = [];
  let stopIndex = 0;
  let flight = null;
  let playing = false;
  let nextAt = 0;
  let idleAt = performance.now();
  let autoOrbit = false;

  const toStop = (s) => ({
    id: s.id, label: s.label || '', note: s.note || '',
    cam: v3(THREE, s.cam, [8, 6, 10]),
    tgt: v3(THREE, s.tgt, [0, 1, 0]),
    cut: s.cut == null ? bbox.max.y + 1 : Number(s.cut),
    fov: Number(s.fov) || 50,
  });

  function flyTo(stop, dur) {
    const d = reduced ? 0 : (dur == null ? 2300 : dur);
    if (d === 0) {
      camera.position.copy(stop.cam);
      controls.target.copy(stop.tgt);
      camera.fov = stop.fov; camera.updateProjectionMatrix();
      setCut(stop.cut);
      flight = null;
      return;
    }
    const from = { pos: camera.position.clone(), tgt: controls.target.clone(), cut: cutHeight, fov: camera.fov };
    const horiz = Math.hypot(stop.cam.x - from.pos.x, stop.cam.z - from.pos.z);
    // Lift the camera over the walls when moving between two interior stops.
    // A straight lerp between two rooms drags the camera through the wall
    // between them, which reads as a bug rather than as a transition.
    // "Interior" is derived from the model's own bounds, not the kit's
    // hardcoded 3 m ceiling, so a masterplan flyover doesn't get craned.
    const inside = (p) => p.x > bbox.min.x && p.x < bbox.max.x
                       && p.z > bbox.min.z && p.z < bbox.max.z
                       && p.y < bbox.max.y;
    const interior = inside(from.pos) && inside(stop.cam);
    const hump = interior ? THREE.MathUtils.clamp(horiz * 0.5, 1.2, 5.0) : horiz * 0.06;
    flight = { from, to: stop, t0: performance.now(), dur: d, hump };
  }

  function tickFlight(now) {
    if (!flight) return;
    const raw = Math.min(1, (now - flight.t0) / flight.dur);
    const p = easeInOut(raw);
    const { from: f, to: s } = flight;
    camera.position.lerpVectors(f.pos, s.cam, p);
    camera.position.y += Math.sin(Math.PI * p) * flight.hump;
    controls.target.lerpVectors(f.tgt, s.tgt, p);
    camera.fov = f.fov + (s.fov - f.fov) * p;
    camera.updateProjectionMatrix();
    setCut(f.cut + (s.cut - f.cut) * p);
    if (raw >= 1) flight = null;
  }

  function setCut(h) {
    cutHeight = h;
    cutPlane.constant = h;
    if (opts.onCut) opts.onCut(h);
  }

  function goTo(i, dur) {
    if (!stops.length) return;
    stopIndex = ((i % stops.length) + stops.length) % stops.length;
    flyTo(stops[stopIndex], dur);
    nextAt = performance.now() + (dur == null ? 2300 : dur) + 4200;
    if (opts.onStop) opts.onStop(stopIndex, stops[stopIndex]);
  }

  function setPlaying(v) {
    playing = v;
    autoOrbit = false;
    if (v) nextAt = performance.now() + 1200;
    if (opts.onPlaying) opts.onPlaying(v);
  }

  const markActive = () => {
    idleAt = performance.now();
    autoOrbit = false;
    if (playing) setPlaying(false);
    flight = null;
  };
  controls.addEventListener('start', markActive);
  canvas.addEventListener('wheel', markActive, { passive: true });

  /* ---------------- hotspots ---------------- */
  // DOM pins over the canvas, not sprites: the label has to stay crisp at any
  // zoom, wrap in Arabic, and be a real click target for a keyboard.
  const stage = canvas.parentElement;
  const layer = document.createElement('div');
  layer.className = 'evc-est-pins';
  layer.style.cssText = 'position:absolute;inset:0;pointer-events:none;overflow:hidden;';
  if (stage) {
    if (getComputedStyle(stage).position === 'static') stage.style.position = 'relative';
    stage.appendChild(layer);
  }

  let hotspots = [];
  let pins = [];
  const proj = new THREE.Vector3();

  function setHotspots(list) {
    for (const p of pins) p.el.remove();
    hotspots = Array.isArray(list) ? list : [];
    pins = hotspots.map((h) => {
      const el = document.createElement('button');
      el.type = 'button';
      el.className = 'evc-est-pin';
      el.textContent = h.label || '';
      el.style.cssText = 'position:absolute;pointer-events:auto;transform:translate(-50%,-50%);';
      el.addEventListener('click', (e) => { e.stopPropagation(); if (opts.onHotspot) opts.onHotspot(h); });
      layer.appendChild(el);
      return { el, pos: v3(THREE, h.pos), hotspot: h };
    });
  }

  function placePins() {
    if (!pins.length) return;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    for (const p of pins) {
      proj.copy(p.pos).project(camera);
      // z > 1 means the point is behind the camera; a projected point there
      // mirrors to the wrong side of the screen if you don't drop it.
      const off = proj.z > 1 || proj.x < -1.3 || proj.x > 1.3 || proj.y < -1.3 || proj.y > 1.3;
      p.el.style.display = off ? 'none' : '';
      if (off) continue;
      p.el.style.left = `${(proj.x * 0.5 + 0.5) * w}px`;
      p.el.style.top = `${(-proj.y * 0.5 + 0.5) * h}px`;
    }
  }

  /* ---------------- picking ---------------- */
  const ray = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  let moved = 0;

  function pickPoint(clientX, clientY) {
    if (!root) return null;
    const r = canvas.getBoundingClientRect();
    ndc.x = ((clientX - r.left) / r.width) * 2 - 1;
    ndc.y = -((clientY - r.top) / r.height) * 2 + 1;
    ray.setFromCamera(ndc, camera);
    const hit = ray.intersectObject(root, true)[0];
    return hit ? [hit.point.x, hit.point.y, hit.point.z] : null;
  }

  // Same click-vs-orbit discipline booth-scene.js uses: a pointerup that
  // travelled more than a few pixels was someone turning the model, not
  // choosing a spot on it.
  canvas.addEventListener('pointerdown', () => { moved = 0; });
  canvas.addEventListener('pointermove', () => { moved += 1; });
  canvas.addEventListener('pointerup', (e) => {
    if (moved > 4) return;
    const p = pickPoint(e.clientX, e.clientY);
    if (p && opts.onPickPoint) opts.onPickPoint(p);
  });

  /* ---------------- loop ---------------- */
  let alive = true;

  function resize() {
    const w = canvas.clientWidth || 1;
    const h = canvas.clientHeight || 1;
    const dpr = renderer.getPixelRatio();
    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    }
  }

  let last = performance.now();
  // ponytail: renders every frame rather than on demand, because the idle
  // drift and the flights both need it and rAF already stops in a hidden tab.
  // Gate it on a dirty flag if a page ever shows several of these at once.
  function frame(now) {
    if (!alive) return;
    requestAnimationFrame(frame);
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    resize();
    tickFlight(now);

    if (playing && !flight && now > nextAt) goTo(stopIndex + 1);

    if (!playing && !flight && !reduced && opts.idleOrbit !== false) {
      if (now - idleAt > 9000) autoOrbit = true;
      if (autoOrbit) {
        const off = camera.position.clone().sub(controls.target);
        const a = 0.06 * dt;
        camera.position.set(
          controls.target.x + off.x * Math.cos(a) - off.z * Math.sin(a),
          camera.position.y,
          controls.target.z + off.x * Math.sin(a) + off.z * Math.cos(a));
      }
    }

    controls.update();
    renderer.render(scene, camera);
    placePins();
  }
  requestAnimationFrame(frame);

  return {
    canvas,
    load,
    setStops(list) {
      stops = (Array.isArray(list) ? list : []).map(toStop);
      stopIndex = 0;
      if (stops.length) goTo(0, 0);
      else frameAll();
      return stops.length;
    },
    setHotspots,
    goTo,
    next: () => goTo(stopIndex + 1),
    prev: () => goTo(stopIndex - 1),
    stopCount: () => stops.length,
    currentStop: () => stopIndex,
    setPlaying,
    isPlaying: () => playing,
    setCut: (h) => { markActive(); setCut(Number(h)); },
    getCut: () => cutHeight,
    // The slider's range. Below the floor there is nothing left to look at,
    // and above the roof the plane has stopped doing anything.
    cutRange: () => [bbox.min.y, bbox.max.y + 0.05],
    bounds: () => ({ min: bbox.min.toArray(), max: bbox.max.toArray() }),

    /**
     * The console's "Capture stop" button, and the reason the kit's ~20
     * minutes of hand-tuned camera arrays per unit type is now a click.
     */
    capture() {
      return {
        cam: camera.position.toArray().map((n) => +n.toFixed(3)),
        tgt: controls.target.toArray().map((n) => +n.toFixed(3)),
        fov: +camera.fov.toFixed(1),
        cut: +cutHeight.toFixed(3),
      };
    },

    pickPoint,
    snapshot() { resize(); renderer.render(scene, camera); return renderer.domElement.toDataURL('image/png'); },

    dispose() {
      alive = false;
      controls.dispose();
      for (const p of pins) p.el.remove();
      layer.remove();
      for (const obj of parsed.values()) disposeObject(obj);
      parsed.clear();
      envRT.texture.dispose();
      pmrem.dispose();
      renderer.dispose();
      // renderer.dispose() frees three's own objects but NOT the WebGL context
      // itself — only this does. The console mounts a new renderer on every
      // scene click and every upload, and a browser hands out about sixteen
      // contexts before it starts killing the oldest, so without this a long
      // authoring session quietly runs the tab out of them.
      try { renderer.forceContextLoss(); } catch (e) { /* already lost */ }
    },
  };

  // Frames the whole model — the opening shot for a scene nobody has captured
  // a stop for yet, so an unauthored scene still shows up looking deliberate.
  function frameAll() {
    const size = bbox.getSize(new THREE.Vector3());
    const centre = bbox.getCenter(new THREE.Vector3());
    const far = Math.max(size.x, size.y, size.z) * 1.5 || 10;
    controls.target.copy(centre);
    camera.position.set(centre.x + far * 0.7, centre.y + far * 0.6, centre.z + far);
    camera.updateProjectionMatrix();
  }
}
