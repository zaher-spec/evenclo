// booth-scene.js
// The 3D hall, as an actual scene. THE one place three.js is driven: the public
// plan (the venue viewer's 3D hall), the organizer's floor plan editor and the stand
// picker in the package editor (both exhibits.html) all mount this, so the
// stand a tenant lays out is pixel-for-pixel the stand an attendee walks up to.
// Same rule as booth-3d.js, which owns the arithmetic this draws.
//
// Geometry lives in booth-3d.js and nothing here recomputes any of it.
//
// HOSTS MUST DECLARE AN IMPORT MAP. three.js's addons import the bare specifier
// "three", so the page embedding this needs, before any module loads:
//
//   <script type="importmap">
//   {"imports":{"three":"https://cdn.jsdelivr.net/npm/three@0.161.0/build/three.module.js",
//               "three/addons/":"https://cdn.jsdelivr.net/npm/three@0.161.0/examples/jsm/"}}
//   </script>
//
// Every host does (venue-viewer-renderer.js emits it; exhibits.html has it inline).
// Keep the pinned version identical in all of them or the page loads two copies
// of three and the instanceof checks inside it start failing.

import * as B3 from './booth-3d.js';

export const THREE_VERSION = '0.161.0';

const DEFAULT_COLORS = {
  available: '#1f9d68', reserved: '#e08a1e', sold: '#624185',
  blocked: '#9aa0a6', wall: '#e9e9ef', floor: '#f7f7fa',
};

// One download per URL per page, however many scenes ask for it. A hall is
// usually fifty copies of the same package's stand, and the picker re-opens
// on every package the tenant clicks through.
let threeLib = null;
const texCache = new Map();
const glbCache = new Map();

export function loadThree() {
  if (!threeLib) {
    threeLib = Promise.all([
      import('three'),
      import('three/addons/controls/OrbitControls.js'),
      import('three/addons/utils/BufferGeometryUtils.js'),
      import('three/addons/loaders/GLTFLoader.js'),
    ]).then(([THREE, oc, bg, gl]) => ({
      THREE, OrbitControls: oc.OrbitControls,
      merge: bg.mergeGeometries, GLTFLoader: gl.GLTFLoader,
    })).catch((e) => { threeLib = null; throw e; });
  }
  return threeLib;
}

// True when this browser can show any of it. Callers use it to decide whether
// to offer the 3D switch at all rather than offering one that fails.
export function canRender() {
  try {
    const c = document.createElement('canvas');
    return !!(c.getContext('webgl2') || c.getContext('webgl'));
  } catch (e) { return false; }
}

function texture(THREE, url) {
  if (!texCache.has(url)) {
    texCache.set(url, new Promise((res, rej) => {
      new THREE.TextureLoader().load(url, (t) => {
        if (THREE.SRGBColorSpace) t.colorSpace = THREE.SRGBColorSpace;
        res(t);
      }, null, rej);
    }));
  }
  return texCache.get(url);
}

function model(M, url) {
  if (!glbCache.has(url)) {
    glbCache.set(url, new Promise((res, rej) => {
      new M.GLTFLoader().load(url, (g) => res(g.scene), null, rej);
    }));
  }
  return glbCache.get(url);
}

/**
 * Mount a hall (or one stand) onto a canvas.
 *
 * opts:
 *   hall     the hall row — plan_width_m, plan_aspect, plan_image_url
 *   booths   the placed booths in it
 *   focus    one booth to be about; the rest go translucent. null = whole hall
 *   solo     with focus: that stand ALONE on a pad — no hall, no neighbours.
 *            For a preview above a form, where the hall is not the question.
 *   colors   status palette as hex (there is no CSS inside a shader)
 *   accent   the highlight/selection colour
 *   edit     allow dragging a stand across the floor
 *   standEdit  with focus: drag the FURNITURE inside that one booth
 *   onStand  (config, index) => void  a prop was dragged; config is live
 *   onPickProp (index) => void        a prop was clicked, not dragged
 *   onPick   (booth) => void          a click that wasn't a drag or an orbit
 *   onHover  (booth, x, y) => void    x/y are canvas-relative, for a tooltip
 *   onMove   (booth, geometry) => void  drag committed; geometry is {x,y,w,h,rot}
 *   map      a MapLibre map: draw INTO it as a custom layer instead of on
 *            `canvas` (pass null). The map's camera, the map's ground (plan,
 *            streets); no floor, no orbit, no picking here: the host picks on
 *            its own 2D booth layer underneath.
 *   toMercator  with map: a THREE.Matrix4 from hall metres (x, up, z) to
 *            MapLibre mercator units
 *   beforeId with map: the layer to draw under (optional)
 *
 * Returns { dispose, setBooths, draw, canvas }.
 */
export function createScene(M, canvas, opts) {
  const { THREE } = M;
  const o = opts || {};
  const C = { ...DEFAULT_COLORS, ...(o.colors || {}) };
  const hall = o.hall || {};
  const HM = B3.hallMetres(hall);
  let booths = o.booths || [];
  const focus = o.focus || null;

  const onMap = !!o.map;
  let renderer = onMap ? null : new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });   // alpha: the host's background, never black
  const mobile = matchMedia('(max-width: 768px)').matches;
  if (renderer) renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, mobile ? 1.5 : 2));

  const scene = new THREE.Scene();
  // Near plane at 10cm: close enough to put your nose against a fascia and read
  // it, which is half the point of the 3D view.
  const camera = onMap ? new THREE.Camera() : new THREE.PerspectiveCamera(45, 1.6, 0.1, Math.max(HM.w, HM.d) * 8);
  // On a map the map is the camera, so no orbit controls.
  const controls = onMap ? null : new M.OrbitControls(camera, canvas);
  if (controls) controls.maxPolarAngle = Math.PI / 2 - 0.05;   // never go under the floor

  const fm = focus ? B3.toMetres(focus.geometry, hall) : null;
  if (onMap) { /* the map's camera */ } else if (focus) {
    // Stood back from the stand at about the height of someone looking at it
    // across the aisle, aimed at the fascia rather than down at the floor.
    const far = Math.max(fm.w, fm.d) * 1.9;
    controls.target.set(fm.x, 1.2, fm.z);
    camera.position.set(fm.x + far * 0.55, far * 0.75, fm.z + far);
    controls.maxDistance = far * 4;
  } else {
    controls.target.set(HM.w / 2, 0, HM.d / 2);
    camera.position.set(HM.w / 2, Math.max(HM.w, HM.d) * 0.75, HM.d * 1.5);
  }
  if (controls) controls.update();

  scene.add(new THREE.AmbientLight(0xffffff, 1.5));
  const key = new THREE.DirectionalLight(0xffffff, 1.6);
  key.position.set(HM.w * 0.4, HM.w, HM.d * 0.2);
  scene.add(key);

  // Two kinds of ground. A hall view stands on the organizer's own plan image,
  // which is the whole point of it. A `solo` view is a product shot of one
  // stand — showing the hall under it puts the booth in the corner of a mostly
  // empty floor and answers a question nobody asked, so it gets a pad just
  // wider than the stand and no plan image at all.
  const solo = !!(focus && o.solo);
  const floorMat = new THREE.MeshBasicMaterial({ color: C.floor });
  if (hall.plan_image_url && !solo) {
    texture(THREE, hall.plan_image_url)
      .then((t) => { floorMat.map = t; floorMat.needsUpdate = true; draw(); })
      .catch(() => {});
  }
  const pad = solo ? Math.max(fm.w, fm.d) * 1.8 : 0;
  const floor = new THREE.Mesh(
    solo ? new THREE.PlaneGeometry(pad, pad) : new THREE.PlaneGeometry(HM.w, HM.d), floorMat);
  floor.rotation.x = -Math.PI / 2;
  if (solo) floor.position.set(fm.x, 0, fm.z);
  else floor.position.set(HM.w / 2, 0, HM.d / 2);
  if (!onMap) scene.add(floor);   // on a map, the map's plan and streets are the floor

  // Everything that depends on the booths hangs here, so a rebuild is one
  // clear() rather than a hunt through the scene graph.
  const stands = new THREE.Group();
  scene.add(stands);

  const mark = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshBasicMaterial({ color: o.accent || '#FFA345', transparent: true, opacity: 0.28 }));
  mark.visible = false;
  scene.add(mark);

  // Outward normal of each face, and how far to turn a plane to look that way.
  const FACE = { n: { x: 0, z: -1, y: Math.PI }, s: { x: 0, z: 1, y: 0 },
                 e: { x: 1, z: 0, y: Math.PI / 2 }, w: { x: -1, z: 0, y: -Math.PI / 2 } };
  // The wall behind a stand is the one opposite the side facing the aisle.
  const OPPOSITE = { n: 's', s: 'n', e: 'w', w: 'e' };

  const push = (map, key, g) => { const a = map.get(key); if (a) a.push(g); else map.set(key, [g]); };

  function clearStands() {
    stands.traverse((n) => {
      if (n === stands) return;
      if (n.geometry) n.geometry.dispose();
      // Textures are shared through the cache and outlive any one scene.
      if (n.material) (Array.isArray(n.material) ? n.material : [n.material]).forEach((m) => m.dispose());
    });
    stands.clear();
  }

  // Nothing here builds a mesh per booth. Every stand's boxes are merged into
  // one geometry per status, so a 500-stand hall is a handful of draw calls
  // instead of two thousand. Clicks are resolved against the FLOOR and
  // booth-3d.js's rectangle test, which needs no per-booth mesh at all.
  function build() {
    clearStands();
    let near = booths;
    if (focus) {
      // A stand preview only needs what you can see from the stand. Loading
      // five hundred neighbours to look at one booth is the difference between
      // this opening instantly and it not being worth having.
      const reach = Math.max(fm.w, fm.d) * 3;
      near = booths.filter((b) => {
        const m = B3.toMetres(b.geometry, hall);
        return Math.abs(m.x - fm.x) < reach + m.w && Math.abs(m.z - fm.z) < reach + m.d;
      });
    }

    // One bucket per status the host gave a colour to, so a console that knows
    // more statuses than the public plan (held, awaiting_payment) can paint
    // them without this file learning that vocabulary.
    const buckets = { ghost: [] };
    for (const k of Object.keys(C)) if (k !== 'floor') buckets[k] = [];
    // In a stand preview the neighbours are context, not subject: they go into
    // one translucent bucket so the stand being looked at is the only thing
    // with a colour on it.
    const bucketFor = (b, kind) => {
      if (focus && b.id !== focus.id) return 'ghost';
      return kind === 'wall' ? 'wall' : (buckets[b.status] ? b.status : 'blocked');
    };
    const logos = [], models = [], walls = [];
    // Props carry their own colours, so they merge by colour instead of by
    // status — a handful more draw calls for a whole hall of furnished stands.
    const props = new Map();
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion();
    const v = new THREE.Vector3(), sc = new THREE.Vector3(1, 1, 1), UP = new THREE.Vector3(0, 1, 0);

    for (const b of near) {
      const s = B3.standParts(b, hall, near, { standType: b.stand_type });
      const p = s.placement;
      const rot = p.rot * Math.PI / 180;
      const only = !focus || b.id === focus.id;
      // What the exhibitor built. On the public plan it rides the company (only
      // a booth someone holds can have been dressed); the portal editor hands
      // it in directly on the booth.
      const cfg = b.stand_config || (b.company && b.company.stand) || null;

      const url = B3.modelFor(b);
      if (url) {
        // A ghosted neighbour keeps its slab but not its download.
        if (only) models.push({ b, p, rot, url, type: s.type });
        const slab = new THREE.BoxGeometry(p.w, 0.02, p.d);
        q.setFromAxisAngle(UP, rot);
        slab.applyMatrix4(m4.compose(v.set(p.x, 0.01, p.z), q, sc));
        buckets[bucketFor(b, 'carpet')].push(slab);
        continue;
      }

      for (const part of s.parts) {
        const g = new THREE.BoxGeometry(part.w, part.h, part.d);
        // booth-local -> world: turn about the stand's own centre, then move.
        const lx = part.x * Math.cos(rot) - part.z * Math.sin(rot);
        const lz = part.x * Math.sin(rot) + part.z * Math.cos(rot);
        q.setFromAxisAngle(UP, rot);
        v.set(p.x + lx, part.y, p.z + lz);
        g.applyMatrix4(m4.compose(v, q, sc));
        // A stand whose carpet the exhibitor chose keeps that colour: only a
        // booth someone holds can have been dressed, so nothing legible about
        // the status is lost by not painting its floor.
        const dyed = part.kind === 'carpet' && cfg && cfg.carpet;
        if (dyed) push(props, cfg.carpet, g);
        else buckets[bucketFor(b, part.kind)].push(g);
      }

      // The furniture. Ghosted neighbours keep their shell and skip it.
      if (cfg && only) {
        for (const part of B3.standConfigParts(cfg, p)) {
          const g = part.shape === 'cyl'
            // 12 sides: these are 20cm stools seen across a hall, not hero props.
            ? new THREE.CylinderGeometry(part.w / 2, part.w / 2, part.h, 12)
            : new THREE.BoxGeometry(part.w, part.h, part.d);
          // The solid turns by the booth AND the prop; its position was already
          // put in booth-local space by standConfigParts, so that only turns by
          // the booth.
          const lx = part.x * Math.cos(rot) - part.z * Math.sin(rot);
          const lz = part.x * Math.sin(rot) + part.z * Math.cos(rot);
          q.setFromAxisAngle(UP, rot + (part.rot || 0) * Math.PI / 180);
          v.set(p.x + lx, part.y, p.z + lz);
          g.applyMatrix4(m4.compose(v, q, sc));
          push(props, part.color, g);
        }
        // Their artwork, hung on the inside of the wall behind the stand.
        const back = OPPOSITE[B3.frontFace(p, s.open)];
        if (cfg.wall_image_url && back) {
          const panel = s.parts.find((x) => x.kind === 'wall' && x.face === back);
          if (panel) walls.push({ band: panel, face: back, p, rot, url: cfg.wall_image_url, inward: true });
        }
      }

      // The fascia is the branded band at a real show, so that is where the
      // logo goes — on the widest open side, which is where the aisle is.
      const logoUrl = b.company && b.company.logo_url;
      const face = B3.frontFace(p, s.open);
      if (logoUrl && face && only) {
        const band = s.parts.find((x) => x.kind === 'fascia' && x.face === face);
        if (band) logos.push({ band, face, p, rot, url: logoUrl });
      }
    }

    for (const k of Object.keys(buckets)) {
      if (!buckets[k].length) continue;
      const merged = M.merge(buckets[k], false);
      buckets[k].forEach((g) => g.dispose());
      if (!merged) continue;
      stands.add(new THREE.Mesh(merged, k === 'ghost'
        ? new THREE.MeshLambertMaterial({ color: C.wall, transparent: true, opacity: 0.35, depthWrite: false })
        : new THREE.MeshLambertMaterial({ color: C[k] })));
    }

    // Same trick one level down: a whole hall of furniture collapses to one
    // mesh per colour used.
    for (const [color, list] of props) {
      const merged = M.merge(list, false);
      list.forEach((g) => g.dispose());
      if (merged) stands.add(new THREE.Mesh(merged, new THREE.MeshLambertMaterial({ color })));
    }

    // Wall art and fascia logos are the same job — a texture on one face of one
    // part — so they run through the same placement.
    for (const L of logos.concat(walls)) {
      texture(THREE, L.url).then((tex) => {
        const f = FACE[L.face];
        // A fascia logo sells to the aisle; wall art is for the people standing
        // in the booth. Same face, opposite side of it.
        const dir = L.inward ? -1 : 1;
        const span = (L.face === 'n' || L.face === 's') ? L.band.w : L.band.d;
        const mesh = new THREE.Mesh(
          new THREE.PlaneGeometry(span * 0.7, L.band.h * 0.72),
          new THREE.MeshBasicMaterial({ map: tex, transparent: true }));
        const lx = L.band.x + f.x * 0.08 * dir, lz = L.band.z + f.z * 0.08 * dir;
        mesh.position.set(L.p.x + lx * Math.cos(L.rot) - lz * Math.sin(L.rot), L.band.y,
                          L.p.z + lx * Math.sin(L.rot) + lz * Math.cos(L.rot));
        mesh.rotation.y = f.y + L.rot + (L.inward ? Math.PI : 0);
        stands.add(mesh); draw();
      }).catch(() => {});
    }

    for (const mo of models) {
      model(M, mo.url).then((proto) => {
        const obj = proto.clone(true);
        const size = new THREE.Box3().setFromObject(obj).getSize(new THREE.Vector3());
        obj.scale.setScalar(B3.modelScale(mo.p, [size.x, size.z]) || 1);
        obj.position.set(mo.p.x, 0, mo.p.z);
        obj.rotation.y = mo.rot;
        stands.add(obj);
        brand(obj, mo);
        draw();
      // A broken or missing model must not take the hall down with it — the
      // slab underneath already says where the stand is and whether it's sold.
      }).catch(() => {});
    }
  }

  // The built-in stands ship with an EMPTY logo panel — the original artwork
  // was another company's and was stripped out at build time. This fills it:
  // the exhibitor holding the booth gets their own logo on their own fascia,
  // which is the entire reason to look at a stand rather than a rectangle.
  function brand(obj, mo) {
    const slot = mo.type && mo.type.logoMaterial;
    const url = mo.b.company && mo.b.company.logo_url;
    if (!slot || !url) return;
    texture(THREE, url).then((tex) => {
      obj.traverse((n) => {
        if (!n.isMesh || !n.material || n.material.name !== slot) return;
        // Object3D.clone() shares materials by reference, so painting one
        // stand's logo would otherwise paint every stand in the hall with it.
        const mat = n.material.clone();
        mat.map = tex;
        mat.transparent = true;
        // The slot ships fully transparent so an unsold stand shows nothing; it
        // has to be opened back up once there is something to show.
        mat.color = new THREE.Color(0xffffff);
        mat.opacity = 1;
        if (mat.emissiveMap !== undefined) { mat.emissiveMap = tex; mat.emissive = new THREE.Color(0x808080); }
        n.material = mat;
      });
      draw();
    }).catch(() => {});
  }

  // ── interaction ──────────────────────────────────────────
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
  let hover = null, drag = null, moved = 0;

  function floorAt(e) {
    const r = canvas.getBoundingClientRect();
    ndc.x = (e.clientX - r.left) / r.width * 2 - 1;
    ndc.y = -((e.clientY - r.top) / r.height) * 2 + 1;
    ray.setFromCamera(ndc, camera);
    const hit = ray.intersectObject(floor)[0];
    return hit ? hit.point : null;
  }
  function boothAt(e) {
    const p = floorAt(e);
    return p ? B3.hitTest(p.x, p.z, booths, hall) : null;
  }

  function highlight(b, at) {
    if (!b) { mark.visible = false; return; }
    const p = at || B3.toMetres(b.geometry, hall);
    const t = B3.standType(b.stand_type);
    const tall = Math.max(t.wall + t.fascia, 0.4);
    mark.scale.set(p.w, tall, p.d);
    mark.position.set(p.x, tall / 2, p.z);
    mark.rotation.y = (p.rot || 0) * Math.PI / 180;
    mark.visible = true;
  }

  function setHover(b) {
    if (b === hover) return;
    hover = b;
    canvas.style.cursor = b ? (o.edit ? 'grab' : 'pointer') : '';
    highlight(b);
    draw();
  }

  // Reported on every move rather than only on change, so a tooltip can follow
  // the cursor across a stand instead of pinning to wherever it first entered.
  function report(e) {
    if (!o.onHover) return;
    const r = canvas.getBoundingClientRect();
    o.onHover(hover, e.clientX - r.left, e.clientY - r.top);
  }

  const onDown = (e) => {
    moved = 0;
    if (!o.edit) return;
    const b = boothAt(e);
    const p = floorAt(e);
    if (!b || !p) return;
    // Take the pointer away from the orbit controls for the duration, or the
    // camera swings while the stand is being placed.
    controls.enabled = false;
    const m = B3.toMetres(b.geometry, hall);
    drag = { b, grabX: p.x - m.x, grabZ: p.z - m.z, at: { ...m } };
    canvas.setPointerCapture(e.pointerId);
    canvas.style.cursor = 'grabbing';
  };

  const onMoveEvt = (e) => {
    moved++;
    if (!drag) { setHover(boothAt(e)); report(e); return; }
    const p = floorAt(e);
    if (!p) return;
    // Clamped to the hall: a stand dragged off the edge is a booth nobody can
    // find, and the percentages it would save are outside 0-100.
    drag.at.x = Math.min(Math.max(p.x - drag.grabX, drag.at.w / 2), HM.w - drag.at.w / 2);
    drag.at.z = Math.min(Math.max(p.z - drag.grabZ, drag.at.d / 2), HM.d - drag.at.d / 2);
    highlight(drag.b, drag.at);
    draw();
  };

  const onUp = (e) => {
    if (drag) {
      const d = drag; drag = null;
      controls.enabled = true;
      canvas.style.cursor = 'grab';
      if (moved > 3) {
        // Metres back to the percentages the database stores. Corner, not
        // centre — that is what geometry.x/y mean.
        const g = d.b.geometry;
        o.onMove && o.onMove(d.b, {
          x: round1((d.at.x - d.at.w / 2) / HM.w * 100),
          y: round1((d.at.z - d.at.d / 2) / HM.d * 100),
          w: round1(Number(g.w)), h: round1(Number(g.h)), rot: Number(g.rot) || 0,
        });
        return;
      }
      // Barely moved: that was a click on the stand, not a drag.
      o.onPick && o.onPick(d.b);
      return;
    }
    // A drag that ended over a stand was orbiting the hall, not choosing it.
    if (moved > 4) return;
    const b = boothAt(e);
    if (b) o.onPick && o.onPick(b);
  };
  const onLeave = () => { setHover(null); if (o.onHover) o.onHover(null, 0, 0); };

  const round1 = (n) => Math.round(n * 10) / 10;

  // ── dressing one stand ───────────────────────────────────
  // Same three handlers one scale down: the floor is the booth's own carpet and
  // the things being dragged are its furniture. Positions stay booth-local, so
  // a layout survives the organizer moving the booth across the hall.
  function localAt(e) {
    const p = floorAt(e);
    if (!p || !focus) return null;
    const m = B3.toMetres(focus.geometry, hall);
    const a = -(m.rot || 0) * Math.PI / 180;
    const dx = p.x - m.x, dz = p.z - m.z;
    return { x: dx * Math.cos(a) - dz * Math.sin(a), z: dx * Math.sin(a) + dz * Math.cos(a) };
  }

  const onPropDown = (e) => {
    moved = 0;
    const l = localAt(e);
    if (!l) return;
    const i = B3.hitTestProp(focus.stand_config, null, l.x, l.z);
    if (i < 0) return;
    const it = focus.stand_config.items[i];
    controls.enabled = false;
    drag = { i, grabX: l.x - (it.x || 0), grabZ: l.z - (it.z || 0) };
    canvas.setPointerCapture(e.pointerId);
    canvas.style.cursor = 'grabbing';
  };

  const onPropMove = (e) => {
    moved++;
    const l = localAt(e);
    if (!l) return;
    if (!drag) {
      // Only the cursor changes on hover — a highlight box round a stool at
      // this zoom is more clutter than help.
      canvas.style.cursor = B3.hitTestProp(focus.stand_config, null, l.x, l.z) >= 0 ? 'grab' : '';
      return;
    }
    const it = focus.stand_config.items[drag.i];
    it.x = l.x - drag.grabX;
    it.z = l.z - drag.grabZ;
    // standConfigParts does the clamping, so the prop stops at the wall here
    // for exactly the same reason it will when it is saved and re-read.
    build();
  };

  const onPropUp = () => {
    if (!drag) return;
    const d = drag; drag = null;
    controls.enabled = true;
    canvas.style.cursor = 'grab';
    if (moved > 3) o.onStand && o.onStand(focus.stand_config, d.i);
    else o.onPickProp && o.onPickProp(d.i);
  };

  // A focused preview is already about the one booth you asked for: it orbits
  // and nothing else, so there is no second way to choose a stand.
  if (onMap) { /* the host picks on its own map layers */ } else if (focus && o.standEdit) {
    canvas.addEventListener('pointerdown', onPropDown);
    canvas.addEventListener('pointermove', onPropMove);
    canvas.addEventListener('pointerup', onPropUp);
  } else if (!focus) {
    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointermove', onMoveEvt);
    canvas.addEventListener('pointerup', onUp);
    canvas.addEventListener('pointerleave', onLeave);
  }

  // ── render loop that isn't a loop ────────────────────────
  // On-demand rendering: no requestAnimationFrame loop, so an idle plan costs
  // nothing and a phone doesn't cook in someone's hand while they read a booth
  // panel. Everything that changes the picture calls draw() itself.
  let queued = false;
  function draw() {
    if (onMap) { o.map.triggerRepaint(); return; }
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; renderer.render(scene, camera); });
  }
  if (controls) controls.addEventListener('change', draw);

  function resize() {
    const r = canvas.parentElement ? canvas.parentElement.getBoundingClientRect() : canvas.getBoundingClientRect();
    if (!r.width || !r.height) return;
    renderer.setSize(r.width, r.height, false);
    camera.aspect = r.width / r.height;
    camera.updateProjectionMatrix();
    draw();
  }
  const ro = onMap ? null : new ResizeObserver(resize);
  if (ro && canvas.parentElement) ro.observe(canvas.parentElement);

  const layerId = 'booth-scene-3d';
  if (onMap) {
    o.map.addLayer({
      id: layerId, type: 'custom', renderingMode: '3d',
      onAdd(map, gl) {
        renderer = new THREE.WebGLRenderer({ canvas: map.getCanvas(), context: gl, antialias: true });
        renderer.autoClear = false;
      },
      render(gl, args) {
        // MapLibre 5 hands the matrix in args; 4 handed it as the argument itself.
        const mm = (args && args.defaultProjectionData && args.defaultProjectionData.mainMatrix) || args;
        camera.projectionMatrix = new THREE.Matrix4().fromArray(mm).multiply(o.toMercator);
        // A level drawn y-up mirrors the hall, which turns every face inside out
        // to three's culling: both sides, so the walls stand whichever way it is.
        scene.traverse((n) => { if (n.material) (Array.isArray(n.material) ? n.material : [n.material]).forEach((m) => { m.side = THREE.DoubleSide; }); });
        renderer.resetState();
        renderer.render(scene, camera);
      },
    }, o.beforeId);
  }

  build();
  if (!onMap) resize();
  draw();

  return {
    canvas, draw,
    setBooths(next) { booths = next || []; build(); draw(); },
    // The stand editor edits the config in place and asks for a redraw; it owns
    // the object, so there is nothing to copy back.
    setStand(cfg) { if (focus) focus.stand_config = cfg; build(); draw(); },
    // Where a screen point lands on the hall floor, in the plan percentages the
    // database stores. Lets a host make the 3D view a drop target without
    // knowing anything about cameras. Null when the pointer is off the floor.
    hallPointAt(clientX, clientY) {
      const r = canvas.getBoundingClientRect();
      ndc.x = (clientX - r.left) / r.width * 2 - 1;
      ndc.y = -((clientY - r.top) / r.height) * 2 + 1;
      ray.setFromCamera(ndc, camera);
      const hit = ray.intersectObject(floor)[0];
      return hit ? { x: hit.point.x / HM.w * 100, y: hit.point.z / HM.d * 100 } : null;
    },
    // A WebGL context left undisposed is not free: browsers hand out about 16
    // before they start killing the oldest, and switching halls or reopening
    // the picker would burn through them.
    dispose() {
      if (ro) ro.disconnect();
      if (onMap && o.map.getLayer(layerId)) o.map.removeLayer(layerId);
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointermove', onMoveEvt);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('pointerdown', onPropDown);
      canvas.removeEventListener('pointermove', onPropMove);
      canvas.removeEventListener('pointerup', onPropUp);
      canvas.removeEventListener('pointerleave', onLeave);
      if (controls) controls.dispose();
      clearStands();
      floor.geometry.dispose(); floorMat.dispose();
      mark.geometry.dispose(); mark.material.dispose();
      // On a map the GL context is the map's: dropping it would kill the map.
      if (renderer && !onMap) renderer.dispose();
    },
  };
}

/**
 * One stand on a turntable, for the model picker. No hall, no neighbours, no
 * status colour — this answers "what does this look like", nothing else.
 */
export function createStandPreview(M, canvas, standTypeKey, opts) {
  const hall = { plan_width_m: 20, plan_aspect: 1 };
  const type = B3.standType(standTypeKey);
  const size = type.footprint || [6, 4];
  // A booth exactly the size the model was built at, centred, so the preview
  // shows the stand at its intended proportions rather than squeezed.
  const booth = {
    id: 'preview', status: 'available', stand_type: standTypeKey,
    geometry: {
      x: 50 - size[0] / 2 / hall.plan_width_m * 100,
      y: 50 - size[1] / 2 / hall.plan_width_m * 100,
      w: size[0] / hall.plan_width_m * 100,
      h: size[1] / hall.plan_width_m * 100,
    },
    specs: [], company: null,
  };
  return createScene(M, canvas, {
    hall, booths: [booth], focus: booth, solo: true,
    colors: { ...(opts && opts.colors), floor: (opts && opts.floor) || '#f2f2f6' },
    accent: opts && opts.accent,
  });
}
