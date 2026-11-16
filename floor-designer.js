// floor-designer.js
// The booth Designer: a full-screen editor over the floor plan tab of
// exhibits.html, laid out the way floor plan designers a trade-show organizer
// has already used are laid out (docs/FLOORPLAN_PARITY_PLAN.md section 4):
// tools down the left edge, actions across the top, properties on the right,
// zoom bottom-left, grid and snap bottom-right.
//
// It is a second pair of hands on the SAME booths, not a second editor with
// its own data: every change is a PATCH to /booth-units/:id, the route the
// inline plan and the booth modal already use, and geometry stays {x,y,w,h,rot}
// in percent of the hall's canvas. Nothing here knows about money or sales;
// a booth that is held or sold can be moved, never deleted (the server refuses).
//
// A classic script loaded after exhibits.html's own, so it reads that page's
// state/api/toast/loadEvent/fpUnits/currentHall/boothModal directly.
// The pure rules sit between the two FD_PURE markers, with no DOM, so
// scripts/test-floor-designer.mjs can lift them out and run them.
(function () {
  'use strict';

  /* FD_PURE_START */
  // The next free code in a booth's own series: A9 -> A10, B-07 -> B-08 (the
  // padding is kept), "Stage" -> "Stage 2". `taken` is every code at the event.
  function fdNextCode(code, taken) {
    const used = new Set((taken || []).map(String));
    const m = /^(.*?)(\d+)$/.exec(String(code || ''));
    if (!m) {
      const base = String(code || '').trim() || 'B';
      let n = 2;
      while (used.has(base + ' ' + n)) n++;
      return base + ' ' + n;
    }
    const prefix = m[1], width = m[2].length;
    let n = Number(m[2]);
    for (const c of used) {
      const k = /^(.*?)(\d+)$/.exec(c);
      if (k && k[1] === prefix) n = Math.max(n, Number(k[2]));
    }
    return prefix + String(n + 1).padStart(width, '0');
  }

  // "A1" -> a function handing out A1, A2, A3 ... for bulk rename.
  function fdSeries(start) {
    const m = /^(.*?)(\d+)$/.exec(String(start || '').trim());
    if (!m) return null;
    let n = Number(m[2]);
    const width = m[2].length;
    return () => m[1] + String(n++).padStart(width, '0');
  }

  const fdSnap = (v, grid) => (grid > 0 ? Math.round(v / grid) * grid : v);
  const fdR3 = (n) => Math.round(n * 1000) / 1000;

  // Percent <-> metres for one hall. x and y measure against different edges
  // (the trap seat-layout.js documents), so every length goes through here.
  function fdScale(hall) {
    const W = Number(hall && hall.plan_width_m) > 0 ? Number(hall.plan_width_m) : 60;
    const A = Number(hall && hall.plan_aspect) > 0 ? Number(hall.plan_aspect) : 1.5;
    const H = W / A;
    return { W, H, mx: (pct) => pct / 100 * W, my: (pct) => pct / 100 * H, px: (m) => m / W * 100, py: (m) => m / H * 100 };
  }

  // Snap a geometry's corner and size to the grid, in metres, and keep it on the plan.
  function fdSnapGeo(g, sc, grid) {
    let w = Math.max(grid > 0 ? grid : 0.2, fdSnap(sc.mx(g.w), grid)), h = Math.max(grid > 0 ? grid : 0.2, fdSnap(sc.my(g.h), grid));
    w = Math.min(w, sc.W); h = Math.min(h, sc.H);
    const x = Math.min(Math.max(0, fdSnap(sc.mx(g.x), grid)), sc.W - w), y = Math.min(Math.max(0, fdSnap(sc.my(g.y), grid)), sc.H - h);
    const out = { x: fdR3(sc.px(x)), y: fdR3(sc.py(y)), w: fdR3(sc.px(w)), h: fdR3(sc.py(h)), rot: ((Math.round(Number(g.rot) || 0) % 360) + 360) % 360 };
    if (g.cut) out.cut = g.cut;   // an L stays an L through a move, a resize and a snap (booth-shape.js)
    return out;
  }

  // boxes: [{id, x, y, w, h}] in percent. Returns {id: {x, y}} for the ones that move.
  function fdAlign(boxes, how) {
    if (boxes.length < 2) return {};
    const out = {};
    const L = Math.min(...boxes.map((b) => b.x)), R = Math.max(...boxes.map((b) => b.x + b.w));
    const T = Math.min(...boxes.map((b) => b.y)), B = Math.max(...boxes.map((b) => b.y + b.h));
    const set = (b, x, y) => { if (Math.abs(x - b.x) > 1e-6 || Math.abs(y - b.y) > 1e-6) out[b.id] = { x: fdR3(x), y: fdR3(y) }; };
    if (how === 'hdist' || how === 'vdist') {
      if (boxes.length < 3) return {};
      const h = how === 'hdist', pos = h ? 'x' : 'y', size = h ? 'w' : 'h';
      const s = boxes.slice().sort((a, b) => a[pos] - b[pos]);
      const span = (h ? R - L : B - T) - s.reduce((t, b) => t + b[size], 0), gap = span / (s.length - 1);
      let at = h ? L : T;
      for (const b of s) { set(b, h ? at : b.x, h ? b.y : at); at += b[size] + gap; }
      return out;
    }
    for (const b of boxes) {
      if (how === 'left') set(b, L, b.y);
      else if (how === 'right') set(b, R - b.w, b.y);
      else if (how === 'hcentre') set(b, (L + R) / 2 - b.w / 2, b.y);
      else if (how === 'top') set(b, b.x, T);
      else if (how === 'bottom') set(b, b.x, B - b.h);
      else if (how === 'vmiddle') set(b, b.x, (T + B) / 2 - b.h / 2);
    }
    return out;
  }

  // A same-sized stand touching `g` on one side: what the four arrows make.
  function fdBeside(g, dir) {
    const n = { x: g.x, y: g.y, w: g.w, h: g.h, rot: g.rot || 0 };
    if (dir === 'e') n.x = g.x + g.w; else if (dir === 'w') n.x = g.x - g.w;
    else if (dir === 's') n.y = g.y + g.h; else if (dir === 'n') n.y = g.y - g.h;
    return n.x < -1e-6 || n.y < -1e-6 || n.x + n.w > 100 + 1e-6 || n.y + n.h > 100 + 1e-6 ? null : n;
  }

  function fdStats(units, sc) {
    const s = { total: units.length, placed: 0, unplaced: 0, available: 0, held: 0, sold: 0, blocked: 0, area: 0 };
    for (const u of units) {
      const g = u.geometry && u.geometry.w ? u.geometry : null;
      if (g) { s.placed++; s.area += sc.mx(g.w) * sc.my(g.h) * (g.cut ? 1 - g.cut.w * g.cut.h : 1); } else s.unplaced++;
      if (u.status === 'available') s.available++;
      else if (u.status === 'blocked') s.blocked++;
      else if (u.status === 'sold') s.sold++;
      else s.held++;
    }
    s.area = Math.round(s.area);
    return s;
  }
  /* FD_PURE_END */

  if (typeof document === 'undefined') return;

  const $ = (id) => document.getElementById(id);
  const GRIDS = [0.5, 1, 2, 5, 10];
  const S = { on: false, sel: new Set(), tool: 'select', zoom: 1, grid: 1, snap: true, undo: [], redo: [], clip: [], rename: null, saving: 0, lastCode: null };
  let root = null, drag = null;

  const hall = () => currentHall();
  const scale = () => fdScale(hall());
  const units = () => fpUnits();
  const placed = () => units().filter((u) => u.geometry && u.geometry.w);
  const byId = (id) => state.units.find((u) => u.id === id);
  const selected = () => [...S.sel].map(byId).filter((u) => u && u.geometry && u.geometry.w);
  const owned = (u) => u.status === 'available' || u.status === 'blocked';
  const boothPkgs = () => state.eventPkgs.filter((p) => p.has_booth_space);
  const fx = (n) => (Math.round(n * 100) / 100).toString();

  // ── the shell ───────────────────────────────────────────────────────────
  const I = (d, extra) => '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"' + (extra || '') + '>' + d + '</svg>';
  const ICON = {
    undo: I('<path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/>'),
    redo: I('<path d="m15 14 5-5-5-5"/><path d="M20 9H10a6 6 0 0 0 0 12h3"/>'),
    copy: I('<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/>'),
    paste: I('<rect x="6" y="5" width="12" height="16" rx="2"/><path d="M9 5V3h6v2"/>'),
    rotl: I('<path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 4v5h5"/>'),
    rotr: I('<path d="M21 12a9 9 0 1 1-3-6.7"/><path d="M21 4v5h-5"/>'),
    align: I('<path d="M4 3v18"/><rect x="7" y="6" width="12" height="4" rx="1"/><rect x="7" y="14" width="7" height="4" rx="1"/>'),
    trash: I('<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>'),
    stats: I('<path d="M5 21V10M12 21V4M19 21v-7"/>'),
    same: I('<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><path d="M14 17.5h7M17.5 14v7"/>'),
    select: I('<path d="m5 3 14 8-6 2-2 6z"/>'),
    pan: I('<path d="M12 3v18M3 12h18M12 3l-3 3M12 3l3 3M12 21l-3-3M12 21l3-3M3 12l3-3M3 12l3 3M21 12l-3-3M21 12l-3 3"/>'),
    fit: I('<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>'),
    close: I('<path d="M6 6l12 12M18 6 6 18"/>'),
  };
  const btn = (act, icon, title, extra) => '<button type="button" class="fd-i" data-fd="' + act + '" title="' + title + '" aria-label="' + title + '"' + (extra || '') + '>' + icon + '</button>';

  const CSS = `
.fd { position:fixed; inset:0; z-index:50; background:var(--pg); color:var(--tx); font:13px/1.4 var(--sans); user-select:none; }
.fd[hidden] { display:none; }
/* The dashboard's own nav sits above everything (shell.js); while the designer
   is open it has the whole window, and the page's modals still open over it. */
.fd-on #evenshell, .fd-on #es-menu { display:none !important; }
.fd-stage { position:absolute; inset:0; overflow:auto; }
.fd-pad { padding:76px 300px 72px 96px; min-width:100%; min-height:100%; width:max-content; box-sizing:border-box; }
.fd-canvas { position:relative; background-color:var(--cd); background-size:contain; background-repeat:no-repeat; box-shadow:0 0 0 1px var(--bd3), var(--raise); }
.fd-canvas::before { content:''; position:absolute; inset:0; pointer-events:none;
  background-image:linear-gradient(var(--bd2) 1px, transparent 1px), linear-gradient(90deg, var(--bd2) 1px, transparent 1px); background-size:var(--gx,20px) var(--gy,20px); }
.fd-canvas.pan { cursor:grab; } .fd-canvas.rename { cursor:crosshair; }
.fd-b { position:absolute; box-sizing:border-box; border:1px solid var(--pu-l); background:color-mix(in srgb, var(--pu-l) 22%, var(--cd)); display:flex; flex-direction:column;
  align-items:center; justify-content:center; overflow:visible; cursor:move; font-weight:700; font-size:11px; line-height:1.15; text-align:center; }
.fd-b > span { max-width:100%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; pointer-events:none; padding:0 2px; }
.fd-b .fd-co { font-weight:500; font-size:9.5px; opacity:.85; }
.fd-b.sold, .fd-b.held, .fd-b.awaiting_payment { background:var(--pu-d); border-color:var(--pu-d); color:#fff; }
.fd-b.blocked { background:repeating-linear-gradient(45deg, var(--wl), var(--wl) 4px, var(--bd) 4px, var(--bd) 8px); border-color:var(--bd3); color:var(--tx3); }
.fd-b.sel { outline:2px dashed var(--tx); outline-offset:1px; z-index:2; }
.fd-b.hit { box-shadow:0 0 0 3px var(--em); z-index:2; }
.fd-h { position:absolute; width:10px; height:10px; border-radius:50%; background:var(--tx); border:2px solid var(--cd); }
.fd-h[data-h="nw"] { left:-6px; top:-6px; cursor:nwse-resize; } .fd-h[data-h="ne"] { right:-6px; top:-6px; cursor:nesw-resize; }
.fd-h[data-h="sw"] { left:-6px; bottom:-6px; cursor:nesw-resize; } .fd-h[data-h="se"] { right:-6px; bottom:-6px; cursor:nwse-resize; }
.fd-h[data-h="rot"] { left:50%; top:-26px; margin-left:-5px; background:var(--er); cursor:grab; }
.fd-arr { position:absolute; width:20px; height:20px; border-radius:50%; border:1px solid var(--bd3); background:var(--cd); color:var(--pu); font-size:12px; line-height:1;
  display:grid; place-items:center; cursor:pointer; padding:0; box-shadow:var(--raise); }
.fd-arr:hover { background:var(--pu); color:#fff; }
.fd-arr[data-arr="e"] { right:-30px; top:50%; margin-top:-10px; } .fd-arr[data-arr="w"] { left:-30px; top:50%; margin-top:-10px; }
.fd-arr[data-arr="s"] { bottom:-30px; left:50%; margin-left:-10px; } .fd-arr[data-arr="n"] { top:-30px; left:calc(50% + 22px); margin-left:-10px; }
.fd-marq { position:absolute; border:1px dashed var(--pu); background:color-mix(in srgb, var(--pu) 10%, transparent); pointer-events:none; z-index:3; }
.fd-bar, .fd-tools, .fd-props, .fd-foot, .fd-tray { position:absolute; background:var(--cd); border:1px solid var(--bd); border-radius:10px; box-shadow:0 4px 14px rgba(26,21,35,.12); }
.fd-bar { top:12px; display:flex; align-items:center; gap:2px; padding:4px; }
.fd-bar.l { left:12px; } .fd-bar.r { right:12px; gap:8px; padding:4px 6px; }
.fd-sep { width:1px; align-self:stretch; margin:4px 4px; background:var(--bd); }
.fd-i { width:32px; height:32px; display:grid; place-items:center; border:0; border-radius:7px; background:none; color:var(--tx); cursor:pointer; padding:0; position:relative; }
.fd-i:hover:not(:disabled) { background:var(--wl); } .fd-i:disabled { opacity:.32; cursor:default; }
.fd-i.on { background:var(--tint); color:var(--pu); }
.fd-i b { font-size:13px; }
.fd-menu { position:absolute; top:40px; left:0; display:none; flex-direction:column; min-width:180px; padding:4px; background:var(--cd); border:1px solid var(--bd); border-radius:10px; box-shadow:0 8px 24px rgba(26,21,35,.16); z-index:4; }
.fd-menu.on { display:flex; }
.fd-menu button { text-align:start; padding:7px 10px; border:0; border-radius:6px; background:none; color:var(--tx); font:inherit; cursor:pointer; }
.fd-menu button:hover { background:var(--wl); }
.fd-find { height:30px; width:150px; border:1px solid var(--bd); border-radius:7px; background:var(--wl); padding:0 9px; font:inherit; color:var(--tx); user-select:text; }
.fd-saved { font-size:12px; color:var(--tx2); min-width:92px; text-align:center; }
.fd-tools { left:12px; top:64px; display:flex; flex-direction:column; gap:2px; padding:4px; }
.fd-swatch { margin-top:4px; padding-top:6px; border-top:1px solid var(--bd); display:grid; gap:4px; }
.fd-swatch div { width:32px; height:28px; border-radius:5px; display:grid; place-items:center; font-size:8px; font-weight:800; letter-spacing:.04em; cursor:grab;
  border:1px solid var(--pu-l); background:color-mix(in srgb, var(--pu-l) 22%, var(--cd)); }
.fd-tray { left:64px; top:64px; width:200px; max-height:calc(100% - 160px); display:flex; flex-direction:column; }
.fd-tray[hidden] { display:none; }
.fd-tray summary { padding:8px 10px; cursor:pointer; font-weight:600; }
.fd-tray .fd-chips { padding:0 8px 8px; overflow:auto; display:flex; flex-wrap:wrap; gap:4px; }
.fd-chip { border:1px solid var(--bd); border-radius:6px; background:var(--wl); padding:3px 7px; font-size:11px; font-weight:700; cursor:grab; }
.fd-props { right:12px; top:64px; width:260px; max-height:calc(100% - 140px); overflow:auto; padding:10px 12px 12px; user-select:text; }
.fd-props h4 { margin:0 0 8px; font-size:11px; letter-spacing:.06em; text-transform:uppercase; color:var(--tx2); text-align:center; }
.fd-props label { display:block; margin:8px 0 3px; font-size:11.5px; color:var(--tx2); }
.fd-props input, .fd-props select { width:100%; height:30px; box-sizing:border-box; border:1px solid var(--bd); border-radius:6px; background:var(--wl); color:var(--tx); padding:0 8px; font:inherit; }
.fd-props .fd-2 { display:grid; grid-template-columns:1fr 1fr; gap:8px; }
.fd-props .fd-ro { padding:6px 8px; border-radius:6px; background:var(--wl); }
.fd-props .fd-acts { display:flex; flex-wrap:wrap; gap:6px; margin-top:12px; }
.fd-props .fd-none { color:var(--tx3); text-align:center; padding:18px 4px; }
.fd-foot { bottom:12px; display:flex; align-items:center; gap:6px; padding:4px 8px; }
.fd-foot.l { left:12px; } .fd-foot.r { right:12px; }
.fd-foot .fd-xy { font:11.5px var(--mono); color:var(--tx2); min-width:120px; }
.fd-g { border:0; background:none; padding:3px 5px; border-radius:5px; font:inherit; color:var(--tx2); cursor:pointer; }
.fd-g.on { color:var(--pu); font-weight:700; text-decoration:underline; }
.fd-banner { position:absolute; left:50%; top:64px; transform:translateX(-50%); padding:8px 14px; border-radius:9999px; background:var(--tx); color:var(--pg); font-size:12.5px; box-shadow:0 4px 14px rgba(26,21,35,.2); }
.fd-banner:empty { display:none; }
`;

  function build() {
    const st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);
    root = document.createElement('div');
    root.className = 'fd'; root.id = 'fd'; root.hidden = true;
    root.innerHTML =
      '<div class="fd-stage" id="fd-stage"><div class="fd-pad"><div class="fd-canvas" id="fd-canvas"></div></div></div>' +
      '<div class="fd-bar l">' +
        btn('undo', ICON.undo, 'Undo (Ctrl+Z)') + btn('redo', ICON.redo, 'Redo (Ctrl+Y)') + '<span class="fd-sep"></span>' +
        btn('copy', ICON.copy, 'Copy (Ctrl+C)') + btn('paste', ICON.paste, 'Paste (Ctrl+V)') + '<span class="fd-sep"></span>' +
        btn('rotl', ICON.rotl, 'Rotate 15° left') + btn('rotr', ICON.rotr, 'Rotate 15° right') +
        '<span style="position:relative">' + btn('alignmenu', ICON.align, 'Align') +
          '<span class="fd-menu" id="fd-align">' + [['left', 'Align left'], ['hcentre', 'Align centre'], ['right', 'Align right'], ['top', 'Align top'], ['vmiddle', 'Align middle'],
            ['bottom', 'Align bottom'], ['hdist', 'Space evenly across'], ['vdist', 'Space evenly down'], ['samesize', 'Make the same size']]
            .map((a) => '<button type="button" data-fd="align" data-how="' + a[0] + '">' + a[1] + '</button>').join('') + '</span></span>' +
        btn('delete', ICON.trash, 'Delete (Del)') + '<span class="fd-sep"></span>' +
        btn('stats', ICON.stats, 'Statistics') + btn('same', ICON.same, 'Select all such booths') +
        btn('rename', '<b>B+</b>', 'Bulk rename: click booths in order') + '</div>' +
      '<div class="fd-bar r"><input class="fd-find" id="fd-find" type="search" placeholder="Find booths" aria-label="Find booths" />' +
        '<span class="fd-saved" id="fd-saved">All changes saved</span>' + btn('close', ICON.close, 'Close the designer (Esc)') + '</div>' +
      '<div class="fd-tools">' + btn('tool-select', ICON.select, 'Select (V)') + btn('tool-pan', ICON.pan, 'Pan (H, or hold Space)') +
        '<div class="fd-swatch"><div draggable="true" id="fd-new" title="Drag onto the plan to add a booth">BOOTH</div></div></div>' +
      '<details class="fd-tray" id="fd-tray"></details>' +
      '<div class="fd-props" id="fd-props"></div>' +
      '<div class="fd-banner" id="fd-banner"></div>' +
      '<div class="fd-foot l">' + btn('zoomin', '<b>+</b>', 'Zoom in') + btn('zoomout', '<b>−</b>', 'Zoom out') + btn('fit', ICON.fit, 'Fit the plan') + '<span class="fd-xy" id="fd-xy"></span></div>' +
      '<div class="fd-foot r"><span>grid:</span>' + GRIDS.map((g) => '<button type="button" class="fd-g" data-fd="grid" data-g="' + g + '">' + g + '</button>').join('') +
        '<span>m</span><span class="fd-sep"></span><label style="display:flex;gap:6px;align-items:center;cursor:pointer"><input type="checkbox" id="fd-snap" checked /> snap to grid</label></div>';
    document.body.appendChild(root);
    wire();
  }

  // An L-shaped stand is drawn by clipping its box (booth-shape.js, loaded as a
  // module by the page). While it is the one selected booth it is shown as its
  // full box instead, so the handles and arrows around it are not clipped away.
  const shapeCss = (g) => (g.cut && window.BoothShape ? 'clip-path:' + window.BoothShape.clipPath(g) + ';' : '');
  const SHAPES = [['', 'Rectangle'], ['ne', 'L: top-right corner out'], ['nw', 'L: top-left corner out'], ['se', 'L: bottom-right corner out'], ['sw', 'L: bottom-left corner out']];

  // ── drawing ─────────────────────────────────────────────────────────────
  function layout() {
    const h = hall(), sc = scale(), stage = $('fd-stage'), cv = $('fd-canvas');
    const baseW = Math.max(400, Math.min(stage.clientWidth - 96 - 300, (stage.clientHeight - 76 - 72) * (sc.W / sc.H)));
    const w = baseW * S.zoom;
    cv.style.width = w + 'px'; cv.style.height = w / (sc.W / sc.H) + 'px';
    cv.style.backgroundImage = h && h.plan_image_url ? 'url(' + JSON.stringify(h.plan_image_url) + ')' : '';
    const cell = S.grid / sc.W * w;
    // Below 6px a grid is noise: draw every 5th or 10th line instead.
    const k = cell >= 6 ? 1 : cell * 5 >= 6 ? 5 : 10;
    cv.style.setProperty('--gx', cell * k + 'px'); cv.style.setProperty('--gy', cell * k + 'px');
  }

  function render() {
    if (!S.on) return;
    layout();
    const single = S.sel.size === 1 && !S.rename;
    $('fd-canvas').className = 'fd-canvas' + (S.tool === 'pan' ? ' pan' : '') + (S.rename ? ' rename' : '');
    $('fd-canvas').innerHTML = placed().map((u) => {
      const g = u.geometry, on = S.sel.has(u.id);
      return '<div class="fd-b ' + esc(u.status) + (on ? ' sel' : '') + '" data-b="' + u.id + '" style="left:' + g.x + '%;top:' + g.y + '%;width:' + g.w + '%;height:' + g.h + '%;' +
        (g.rot ? 'transform:rotate(' + g.rot + 'deg);' : '') + (g.cut && on && single ? '' : shapeCss(g)) + '"><span>' + esc(u.code) + '</span>' + (u.company_name ? '<span class="fd-co">' + esc(u.company_name) + '</span>' : '') +
        (on && single ? ['nw', 'ne', 'sw', 'se', 'rot'].map((h) => '<i class="fd-h" data-h="' + h + '"></i>').join('') +
          [['n', '↑'], ['e', '→'], ['s', '↓'], ['w', '←']].map((a) => '<button type="button" class="fd-arr" data-arr="' + a[0] + '" title="Add the next booth on this side">' + a[1] + '</button>').join('') : '') +
        '</div>';
    }).join('');
    renderTray(); renderProps(); renderBar();
  }

  function renderBar() {
    const n = selected().length, q = (a) => root.querySelector('[data-fd="' + a + '"]');
    q('undo').disabled = !S.undo.length; q('redo').disabled = !S.redo.length;
    q('copy').disabled = !n; q('paste').disabled = !S.clip.length;
    q('rotl').disabled = q('rotr').disabled = !n; q('alignmenu').disabled = n < 2; q('delete').disabled = !n; q('same').disabled = n !== 1;
    q('tool-select').classList.toggle('on', S.tool === 'select'); q('tool-pan').classList.toggle('on', S.tool === 'pan');
    q('rename').classList.toggle('on', !!S.rename);
    root.querySelectorAll('.fd-g').forEach((b) => b.classList.toggle('on', Number(b.dataset.g) === S.grid));
    $('fd-banner').textContent = S.rename ? 'Click booths in the order you want them numbered. Next: ' + S.rename.peek + '  ·  Esc to finish' : '';
    $('fd-saved').textContent = S.saving ? 'Saving…' : 'All changes saved';
  }

  function renderTray() {
    const tray = units().filter((u) => !(u.geometry && u.geometry.w)), el = $('fd-tray');
    el.hidden = !tray.length;
    const open = el.open || !el.dataset.seen;
    el.dataset.seen = '1';
    el.innerHTML = '<summary>Not placed yet (' + tray.length + ')</summary><div class="fd-chips">' +
      tray.map((u) => '<span class="fd-chip" draggable="true" data-place="' + u.id + '" title="Drag onto the plan">' + esc(u.code) + '</span>').join('') + '</div>';
    el.open = open;
  }

  function renderProps() {
    const sel = selected(), el = $('fd-props'), sc = scale();
    if (!sel.length) {
      el.innerHTML = '<h4>Properties</h4><div class="fd-none">Select a booth to edit it.<br>Drag across the plan to select several.</div>';
      return;
    }
    const pkgOpts = (cur) => '<option value="">Unassigned (not sellable)</option>' + boothPkgs().map((p) =>
      '<option value="' + p.id + '"' + (p.id === cur ? ' selected' : '') + '>' + esc(p.name) + '</option>').join('');
    const g = sel[0].geometry, same = (f) => sel.every((u) => Math.abs(f(u.geometry) - f(g)) < 1e-6);
    const sizeRow = '<label>Size (m): width × depth</label><div class="fd-2">' +
      '<input type="number" step="0.1" min="0.2" data-p="w" value="' + (same((x) => x.w) ? fx(sc.mx(g.w)) : '') + '" />' +
      '<input type="number" step="0.1" min="0.2" data-p="h" value="' + (same((x) => x.h) ? fx(sc.my(g.h)) : '') + '" /></div>' +
      '<label>Angle</label><input type="number" step="15" data-p="rot" value="' + (same((x) => x.rot || 0) ? (g.rot || 0) : '') + '" />' +
      '<label>Shape</label><select data-p="cut">' + (sel.length > 1 ? '<option value="__keep">Leave as they are</option>' : '') +
        SHAPES.map((o) => '<option value="' + o[0] + '"' + (sel.length === 1 && ((g.cut && g.cut.corner) || '') === o[0] ? ' selected' : '') + '>' + o[1] + '</option>').join('') + '</select>' +
      (sel.length === 1 && g.cut ? '<label>Corner taken out (% of width × depth)</label><div class="fd-2">' +
        '<input type="number" min="10" max="90" step="5" data-p="cutw" value="' + Math.round(g.cut.w * 100) + '" />' +
        '<input type="number" min="10" max="90" step="5" data-p="cuth" value="' + Math.round(g.cut.h * 100) + '" /></div>' : '');
    if (sel.length > 1) {
      el.innerHTML = '<h4>' + sel.length + ' booths</h4>' + sizeRow +
        '<label>Package</label><select data-p="pkg"><option value="__keep">Leave as they are</option>' + pkgOpts(null) + '</select>' +
        '<div class="fd-acts"><button type="button" class="btn btn-sm" data-fd="unplace">Take off the plan</button></div>';
      return;
    }
    const u = sel[0];
    el.innerHTML = '<h4>Booth</h4>' +
      '<label>Booth #</label><input data-p="code" value="' + esc(u.code) + '" />' +
      sizeRow +
      '<label>Position (m): from left × from top</label><div class="fd-2">' +
        '<input type="number" step="0.1" data-p="x" value="' + fx(sc.mx(g.x)) + '" /><input type="number" step="0.1" data-p="y" value="' + fx(sc.my(g.y)) + '" /></div>' +
      '<label>Area</label><div class="fd-ro">' + fx(sc.mx(g.w) * sc.my(g.h) * (g.cut ? 1 - g.cut.w * g.cut.h : 1)) + ' m²</div>' +
      '<label>Status</label>' + (owned(u)
        ? '<select data-p="status"><option value="available"' + (u.status === 'available' ? ' selected' : '') + '>Available</option><option value="blocked"' + (u.status === 'blocked' ? ' selected' : '') + '>On hold (blocked)</option></select>'
        : '<div class="fd-ro">' + esc(String(u.status).replace(/_/g, ' ')) + '</div>') +
      '<label>Package</label><select data-p="pkg">' + pkgOpts(u.event_package_id) + '</select>' +
      '<label>Price for this booth</label><input type="number" min="0" step="0.01" data-p="price" value="' + (u.price_override ?? '') + '" placeholder="package price" />' +
      '<label>Exhibitor</label><div class="fd-ro">' + (u.company_name ? esc(u.company_name) : '<span style="color:var(--tx3)">none yet</span>') + '</div>' +
      coHtml(u) +
      '<div class="fd-acts"><button type="button" class="btn btn-sm" data-fd="more">Description, specs…</button>' +
        '<button type="button" class="btn btn-sm" data-fd="unplace">Take off the plan</button></div>';
  }

  // Others listed on the stand (migration 124): a pavilion, a distributor and
  // its brands. Sharing never sells: the stand's own exhibitor and status stay.
  function coHtml(u) {
    const ids = u.co_exhibitor_ids || [], all = (state.exhibitors || []).filter((x) => x.company_name !== u.company_name);
    const name = (id) => ((all.find((x) => x.id === id) || {}).company_name || 'Unknown exhibitor');
    const left = all.filter((x) => !ids.includes(x.id));
    return '<label>Also on this stand</label>' +
      (ids.length ? '<div style="display:flex;flex-wrap:wrap;gap:4px;margin-bottom:6px">' + ids.map((id) =>
        '<span class="fd-chip" style="cursor:default">' + esc(name(id)) + ' <button type="button" data-fd="co-del" data-x="' + id + '" title="Take off this stand" style="border:0;background:none;cursor:pointer;color:var(--tx3)">×</button></span>').join('') + '</div>' : '') +
      (left.length ? '<select data-p="co-add"><option value="">Add an exhibitor…</option>' + left.map((x) => '<option value="' + x.id + '">' + esc(x.company_name) + '</option>').join('') + '</select>'
        : ids.length ? '' : '<div class="fd-ro" style="color:var(--tx3)">No other exhibitors at this event</div>');
  }
  async function setCo(u, ids) {
    S.saving++; renderBar();
    try { u.co_exhibitor_ids = (await api('/booth-units/' + u.id + '/co-exhibitors', { method: 'PUT', body: { exhibitor_ids: ids } })).co_exhibitor_ids; }
    catch (e) { toast(e.message, true); }
    S.saving--; render();
  }

  // ── saving, undo ────────────────────────────────────────────────────────
  async function save(jobs) {
    S.saving++; renderBar();
    try { await Promise.all(jobs.map((j) => api('/booth-units/' + j.id, { method: 'PATCH', body: j.body }))); }
    catch (e) { toast(e.message, true); await loadEvent(); }
    S.saving--; renderBar();
  }

  // changes: [{ id, before, after }] of geometry. The only thing undo covers.
  function commit(changes, fromHistory) {
    changes = changes.filter((c) => JSON.stringify(c.before) !== JSON.stringify(c.after));
    if (!changes.length) return render();
    for (const c of changes) { const u = byId(c.id); if (u) u.geometry = c.after; }
    if (!fromHistory) { S.undo.push(changes); S.redo.length = 0; if (S.undo.length > 100) S.undo.shift(); }
    render();
    return save(changes.map((c) => ({ id: c.id, body: { geometry: c.after } })));
  }

  const flip = (ch) => ch.map((c) => ({ id: c.id, before: c.after, after: c.before }));
  function undo() { const ch = S.undo.pop(); if (ch) { S.redo.push(ch); commit(flip(ch), true); } }
  function redo() { const ch = S.redo.pop(); if (ch) { S.undo.push(ch); commit(ch, true); } }

  const snapped = (g) => fdSnapGeo(g, scale(), S.snap ? S.grid : 0);
  const change = (u, g) => ({ id: u.id, before: u.geometry, after: snapped(g) });

  // ── making booths ───────────────────────────────────────────────────────
  // The bulk route names a booth prefix+number, so a new one is born with a
  // throwaway code and renamed in the PATCH that also places it.
  // `exact`: the arrows make a stand that TOUCHES its neighbour, which a snap to
  // the grid would pull away from it.
  async function createBooth(geo, like, exact) {
    const taken = state.units.map((u) => u.code);
    const code = fdNextCode(like ? like.code : S.lastCode || (placed().slice(-1)[0] || {}).code || '0', taken);
    const pkg = like ? like.event_package_id : (boothPkgs()[0] || {}).id || null;
    S.saving++; renderBar();
    try {
      const r = await api('/events/' + EVENT_ID + '/booth-units/bulk', { method: 'POST', body: { event_package_id: pkg, hall_id: fpHall || null, prefix: 'new-', start: Date.now() % 1e9, count: 1 } });
      const made = r.units && r.units[0];
      if (!made) throw new Error('The booth could not be created');
      await api('/booth-units/' + made.id, { method: 'PATCH', body: { code, geometry: exact ? fdSnapGeo(geo, scale(), 0) : snapped(geo) } });
      S.lastCode = code;
      await loadEvent();
      S.sel = new Set([made.id]);
    } catch (e) { toast(e.message, true); await loadEvent(); }
    S.saving--; render();
  }

  async function place(id, at) {
    const u = byId(id), sc = scale();
    if (!u) return;
    const w = sc.px(3), h = sc.py(3);
    await commit([{ id, before: u.geometry || null, after: snapped({ x: at.x - w / 2, y: at.y - h / 2, w, h, rot: 0 }) }]);
    S.sel = new Set([id]); render();
  }

  async function paste() {
    if (!S.clip.length) return;
    const sc = scale(), dx = sc.px(Math.max(S.grid, 1)), dy = sc.py(Math.max(S.grid, 1));
    for (const c of S.clip) {
      const g = { ...c.geometry, x: Math.min(c.geometry.x + dx, 100 - c.geometry.w), y: Math.min(c.geometry.y + dy, 100 - c.geometry.h) };
      await createBooth(g, c);
    }
  }

  async function removeSelected() {
    const sel = selected();
    if (!sel.length) return;
    const kept = sel.filter((u) => !owned(u));
    if (!confirm('Delete ' + sel.length + ' booth' + (sel.length > 1 ? 's' : '') + '? This cannot be undone.' +
      (kept.length ? '\n\n' + kept.length + ' reserved or sold will be kept.' : ''))) return;
    S.saving++; renderBar();
    for (const u of sel.filter(owned)) {
      try { await api('/booth-units/' + u.id, { method: 'DELETE' }); } catch (e) { toast(e.message, true); }
    }
    S.sel.clear(); S.undo.length = 0; S.redo.length = 0;   // history may name booths that are gone
    await loadEvent();
    S.saving--; render();
  }

  function showStats() {
    const s = fdStats(units(), scale());
    alert('Booths in this hall: ' + s.total + '\n\nAvailable: ' + s.available + '\nOn hold (blocked): ' + s.blocked + '\nReserved (in checkout): ' + s.held + '\nSold: ' + s.sold +
      '\n\nOn the plan: ' + s.placed + '\nNot placed yet: ' + s.unplaced + '\nFloor area on the plan: ' + s.area + ' m²');
  }

  // ── pointer work on the plan ────────────────────────────────────────────
  const at = (e) => { const r = $('fd-canvas').getBoundingClientRect(); return { x: (e.clientX - r.left) / r.width * 100, y: (e.clientY - r.top) / r.height * 100, r }; };

  function down(e) {
    if (e.target.closest('.fd-arr')) return;
    const stage = $('fd-stage'), p = at(e), box = e.target.closest('[data-b]'), handle = e.target.dataset.h;
    if (S.tool === 'pan' || e.button === 1 || S.space) {
      drag = { mode: 'pan', sx: e.clientX, sy: e.clientY, l: stage.scrollLeft, t: stage.scrollTop };
    } else if (S.rename) {
      if (box) renameNext(byId(box.dataset.b));
      return;
    } else if (box) {
      const id = box.dataset.b;
      if (e.shiftKey) { if (S.sel.has(id)) S.sel.delete(id); else S.sel.add(id); return render(); }
      if (!S.sel.has(id)) { S.sel = new Set([id]); render(); }
      const start = selected().map((u) => ({ u, g: { ...u.geometry } }));
      drag = { mode: handle === 'rot' ? 'turn' : handle ? 'size' : 'move', handle, p, start, moved: false };
    } else {
      if (!e.shiftKey) S.sel.clear();
      const m = document.createElement('div'); m.className = 'fd-marq';
      $('fd-canvas').appendChild(m);
      drag = { mode: 'marquee', p, el: m, base: new Set(S.sel) };
    }
    $('fd-canvas').setPointerCapture(e.pointerId);
    e.preventDefault();
  }

  function live(u, g) {
    const el = $('fd-canvas').querySelector('[data-b="' + u.id + '"]');
    if (!el) return;
    el.style.left = g.x + '%'; el.style.top = g.y + '%'; el.style.width = g.w + '%'; el.style.height = g.h + '%';
    el.style.transform = g.rot ? 'rotate(' + g.rot + 'deg)' : '';
  }

  function move(e) {
    const p = at(e), sc = scale();
    $('fd-xy').textContent = p.x >= 0 && p.x <= 100 && p.y >= 0 && p.y <= 100 ? fx(sc.mx(p.x)) + ' × ' + fx(sc.my(p.y)) + ' m' : '';
    if (!drag) return;
    if (drag.mode === 'pan') { const st = $('fd-stage'); st.scrollLeft = drag.l - (e.clientX - drag.sx); st.scrollTop = drag.t - (e.clientY - drag.sy); return; }
    const dx = p.x - drag.p.x, dy = p.y - drag.p.y;
    if (drag.mode === 'marquee') {
      const x = Math.min(p.x, drag.p.x), y = Math.min(p.y, drag.p.y), w = Math.abs(dx), h = Math.abs(dy);
      Object.assign(drag.el.style, { left: x + '%', top: y + '%', width: w + '%', height: h + '%' });
      S.sel = new Set(drag.base);
      for (const u of placed()) { const g = u.geometry; if (g.x < x + w && g.x + g.w > x && g.y < y + h && g.y + g.h > y) S.sel.add(u.id); }
      $('fd-canvas').querySelectorAll('[data-b]').forEach((el) => el.classList.toggle('sel', S.sel.has(el.dataset.b)));
      return;
    }
    if (Math.abs(dx) + Math.abs(dy) > 0.15) drag.moved = true;
    for (const s of drag.start) {
      const g = { ...s.g };
      if (drag.mode === 'move') { g.x = s.g.x + dx; g.y = s.g.y + dy; }
      else if (drag.mode === 'turn') {
        const cx = g.x + g.w / 2, cy = g.y + g.h / 2;
        const a = Math.atan2((p.y - cy) * p.r.height, (p.x - cx) * p.r.width) * 180 / Math.PI + 90;
        g.rot = e.shiftKey ? Math.round(a) : Math.round(a / 15) * 15;
      } else {
        const hd = drag.handle;
        if (hd.includes('e')) g.w = s.g.w + dx; else { g.x = s.g.x + dx; g.w = s.g.w - dx; }
        if (hd.includes('s')) g.h = s.g.h + dy; else { g.y = s.g.y + dy; g.h = s.g.h - dy; }
        if (g.w < 0.3 || g.h < 0.3) continue;
      }
      s.next = snapped(g);
      live(s.u, s.next);
    }
  }

  function up() {
    const d = drag; drag = null;
    if (!d) return;
    if (d.mode === 'marquee') { d.el.remove(); return render(); }
    if (d.mode === 'pan' || !d.start) return;
    if (!d.moved) return render();
    commit(d.start.filter((s) => s.next).map((s) => ({ id: s.u.id, before: s.u.geometry, after: s.next })));
  }

  // ── bulk rename ─────────────────────────────────────────────────────────
  function startRename() {
    if (S.rename) { S.rename = null; return render(); }
    const first = prompt('Bulk rename\n\nType the first booth number, then click the booths in the order you want them numbered.', (selected()[0] || {}).code || 'A1');
    if (first == null) return;
    const next = fdSeries(first);
    if (!next) return toast('The first number must end in a digit, like A1 or 101', true);
    S.rename = { next, peek: next() };
    S.sel.clear(); render();
  }
  async function renameNext(u) {
    if (!u || !S.rename) return;
    const code = S.rename.peek;
    if (u.code !== code && state.units.some((x) => x.id !== u.id && x.code === code)) {
      // shortcut: a taken number stops the run rather than swapping two booths; rename the other one first.
      return toast(code + ' is already another booth’s number. Rename that one first, or start from a free number.', true);
    }
    u.code = code; S.rename.peek = S.rename.next();
    render();
    await save([{ id: u.id, body: { code } }]);
  }

  // ── properties ──────────────────────────────────────────────────────────
  function applyProp(key, raw) {
    const sel = selected(), sc = scale();
    if (!sel.length) return;
    if (key === 'co-add') { if (raw) setCo(sel[0], (sel[0].co_exhibitor_ids || []).concat([raw])); return; }
    if (key === 'code') {
      const u = sel[0], code = String(raw).trim();
      if (!code || code === u.code) return render();
      u.code = code;
      return save([{ id: u.id, body: { code } }]).then(render);
    }
    if (key === 'status' || key === 'pkg' || key === 'price') {
      if (key === 'pkg' && raw === '__keep') return;
      const body = key === 'status' ? { status: raw } : key === 'pkg' ? { event_package_id: raw || null } : { price_override: raw === '' ? null : Number(raw) };
      const who = key === 'status' ? sel.filter(owned) : sel;
      for (const u of who) Object.assign(u, body);
      render();
      return save(who.map((u) => ({ id: u.id, body })));
    }
    if (key === 'cut' || key === 'cutw' || key === 'cuth') {
      if (raw === '__keep' || !window.BoothShape) return render();
      return commit(sel.map((u) => {
        const g = { ...u.geometry }, old = g.cut || { w: 0.5, h: 0.5 };
        const cut = key === 'cut' ? (raw ? { corner: raw, w: old.w, h: old.h } : null)
          : { ...old, [key === 'cutw' ? 'w' : 'h']: Number(raw) / 100 };
        const clean = window.BoothShape.cleanCut(cut);
        if (clean) g.cut = clean; else delete g.cut;
        return { id: u.id, before: u.geometry, after: g };
      }));
    }
    const v = Number(raw);
    if (!Number.isFinite(v)) return render();
    commit(sel.map((u) => {
      const g = { ...u.geometry };
      if (key === 'w') g.w = sc.px(v); else if (key === 'h') g.h = sc.py(v);
      else if (key === 'x') g.x = sc.px(v); else if (key === 'y') g.y = sc.py(v);
      else if (key === 'rot') g.rot = v;
      // Typed numbers are taken as typed: snapping 2.75 m to a 1 m grid would be a surprise.
      return { id: u.id, before: u.geometry, after: fdSnapGeo(g, sc, 0) };
    }));
  }

  // ── actions ─────────────────────────────────────────────────────────────
  function zoomTo(z, cx, cy) {
    const stage = $('fd-stage'), cv = $('fd-canvas'), r = cv.getBoundingClientRect(), sr = stage.getBoundingClientRect();
    cx = cx == null ? sr.left + sr.width / 2 : cx; cy = cy == null ? sr.top + sr.height / 2 : cy;
    const fx0 = (cx - r.left) / r.width, fy0 = (cy - r.top) / r.height;
    S.zoom = Math.max(0.3, Math.min(12, z));
    layout();
    const r2 = cv.getBoundingClientRect();
    stage.scrollLeft += (r2.left + fx0 * r2.width) - cx; stage.scrollTop += (r2.top + fy0 * r2.height) - cy;
  }

  function act(a, t) {
    const sel = selected();
    if (a === 'close') return close();
    if (a === 'undo') return undo();
    if (a === 'redo') return redo();
    if (a === 'copy') { S.clip = sel.map((u) => ({ code: u.code, event_package_id: u.event_package_id, geometry: { ...u.geometry } })); return renderBar(); }
    if (a === 'paste') return paste();
    if (a === 'rotl' || a === 'rotr') return commit(sel.map((u) => change(u, { ...u.geometry, rot: (u.geometry.rot || 0) + (a === 'rotl' ? -15 : 15) })));
    if (a === 'alignmenu') return $('fd-align').classList.toggle('on');
    if (a === 'align') {
      $('fd-align').classList.remove('on');
      if (t.dataset.how === 'samesize') return commit(sel.slice(1).map((u) => change(u, { ...u.geometry, w: sel[0].geometry.w, h: sel[0].geometry.h })));
      const moved = fdAlign(sel.map((u) => ({ id: u.id, ...u.geometry })), t.dataset.how);
      return commit(sel.filter((u) => moved[u.id]).map((u) => ({ id: u.id, before: u.geometry, after: { ...u.geometry, ...moved[u.id] } })));
    }
    if (a === 'delete') return removeSelected();
    if (a === 'stats') return showStats();
    if (a === 'same') {
      const u = sel[0];
      S.sel = new Set(placed().filter((x) => x.status === u.status && x.event_package_id === u.event_package_id &&
        Math.abs(x.geometry.w - u.geometry.w) < 0.05 && Math.abs(x.geometry.h - u.geometry.h) < 0.05).map((x) => x.id));
      return render();
    }
    if (a === 'rename') return startRename();
    if (a === 'tool-select' || a === 'tool-pan') { S.tool = a.slice(5); return render(); }
    if (a === 'zoomin') return zoomTo(S.zoom * 1.25);
    if (a === 'zoomout') return zoomTo(S.zoom / 1.25);
    if (a === 'fit') { S.zoom = 1; layout(); $('fd-stage').scrollTo(0, 0); return; }
    if (a === 'grid') { S.grid = Number(t.dataset.g); return render(); }
    if (a === 'more' && sel[0]) return boothModal(sel[0].id);
    if (a === 'co-del' && sel[0]) return setCo(sel[0], (sel[0].co_exhibitor_ids || []).filter((id) => id !== t.dataset.x));
    if (a === 'unplace') { const ch = sel.map((u) => ({ id: u.id, before: u.geometry, after: null })); S.sel.clear(); return commit(ch); }
  }

  function find(q) {
    q = String(q || '').trim().toLowerCase();
    if (!q) return;
    const hits = placed().filter((u) => String(u.code).toLowerCase() === q);
    const more = hits.length ? hits : placed().filter((u) => (u.code + ' ' + (u.company_name || '')).toLowerCase().includes(q));
    if (!more.length) return toast('No booth on this plan matches “' + q + '”', true);
    S.sel = new Set(more.map((u) => u.id)); render();
    const el = $('fd-canvas').querySelector('[data-b="' + more[0].id + '"]');
    if (el) el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'smooth' });
  }

  function key(e) {
    if (!S.on || document.querySelector('.modal-bg.on')) return;
    const typing = /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName);
    if (e.key === 'Escape') {
      if (typing) return e.target.blur();
      if (S.rename) { S.rename = null; return render(); }
      if (S.sel.size) { S.sel.clear(); return render(); }
      return close();
    }
    if (typing) return;
    const mod = e.ctrlKey || e.metaKey, k = e.key.toLowerCase(), sel = selected();
    if (mod && k === 'z') { e.preventDefault(); return e.shiftKey ? redo() : undo(); }
    if (mod && k === 'y') { e.preventDefault(); return redo(); }
    if (mod && k === 'c') { e.preventDefault(); return act('copy'); }
    if (mod && k === 'v') { e.preventDefault(); return paste(); }
    if (mod && k === 'a') { e.preventDefault(); S.sel = new Set(placed().map((u) => u.id)); return render(); }
    if (k === 'delete' || k === 'backspace') { e.preventDefault(); return removeSelected(); }
    if (k === 'v') { S.tool = 'select'; return render(); }
    if (k === 'h') { S.tool = 'pan'; return render(); }
    if (k === ' ') { S.space = true; e.preventDefault(); return; }
    const arrow = { arrowleft: [-1, 0], arrowright: [1, 0], arrowup: [0, -1], arrowdown: [0, 1] }[k];
    if (arrow && sel.length) {
      e.preventDefault();
      const sc = scale(), step = e.shiftKey ? 0.1 : S.grid;
      commit(sel.map((u) => ({ id: u.id, before: u.geometry, after: fdSnapGeo({ ...u.geometry, x: u.geometry.x + sc.px(step) * arrow[0], y: u.geometry.y + sc.py(step) * arrow[1] }, sc, 0) })));
    }
  }

  function wire() {
    const cv = $('fd-canvas');
    cv.addEventListener('pointerdown', down);
    cv.addEventListener('pointermove', move);
    cv.addEventListener('pointerup', up);
    cv.addEventListener('pointercancel', up);
    cv.addEventListener('dblclick', (e) => { const b = e.target.closest('[data-b]'); if (b && !S.rename) boothModal(b.dataset.b); });
    cv.addEventListener('click', (e) => {
      const a = e.target.closest('.fd-arr'), u = selected()[0];
      if (!a || !u) return;
      const g = fdBeside(u.geometry, a.dataset.arr);
      if (!g) return toast('There is no room on the plan on that side', true);
      createBooth(g, u, true);
    });
    $('fd-stage').addEventListener('wheel', (e) => {
      if (!e.ctrlKey && !e.metaKey && !e.altKey && Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;   // sideways scroll pans
      e.preventDefault();
      zoomTo(S.zoom * (e.deltaY < 0 ? 1.12 : 1 / 1.12), e.clientX, e.clientY);
    }, { passive: false });
    root.addEventListener('click', (e) => {
      const t = e.target.closest('[data-fd]');
      if (t && !t.disabled) act(t.dataset.fd, t);
      else if (!e.target.closest('.fd-menu')) $('fd-align').classList.remove('on');
    });
    $('fd-props').addEventListener('change', (e) => { if (e.target.dataset.p) applyProp(e.target.dataset.p, e.target.value); });
    $('fd-snap').addEventListener('change', (e) => { S.snap = e.target.checked; });
    $('fd-find').addEventListener('keydown', (e) => { if (e.key === 'Enter') find(e.target.value); });
    // Dragging the BOOTH swatch makes a booth; dragging a tray chip places one that exists.
    let dragging = null;
    root.addEventListener('dragstart', (e) => {
      const chip = e.target.closest('[data-place]');
      dragging = e.target.id === 'fd-new' ? 'new' : chip ? chip.dataset.place : null;
      if (dragging) { e.dataTransfer.effectAllowed = 'copyMove'; e.dataTransfer.setData('text/plain', dragging); }
    });
    cv.addEventListener('dragover', (e) => { if (dragging) e.preventDefault(); });
    cv.addEventListener('drop', (e) => {
      if (!dragging) return;
      e.preventDefault();
      const p = at(e), sc = scale(), what = dragging; dragging = null;
      if (what === 'new') return createBooth({ x: p.x - sc.px(1.5), y: p.y - sc.py(1.5), w: sc.px(3), h: sc.py(3), rot: 0 }, null);
      place(what, p);
    });
    document.addEventListener('keydown', key);
    document.addEventListener('keyup', (e) => { if (e.key === ' ') S.space = false; });
    window.addEventListener('resize', () => { if (S.on) layout(); });
  }

  function open() {
    if (!root) build();
    S.on = true; S.sel.clear(); S.rename = null; S.zoom = 1;
    root.hidden = false;
    document.body.classList.add('fd-on');
    render();
  }
  function close() {
    S.on = false; S.rename = null;
    if (root) root.hidden = true;
    document.body.classList.remove('fd-on');
    renderFloor();
  }

  // exhibits.html calls refresh() at the end of renderFloor(), so a reload of
  // the booths (a save in the booth modal, a delete) redraws the designer too.
  window.FloorDesigner = { open, close, refresh: () => { if (S.on) { for (const id of [...S.sel]) if (!byId(id)) S.sel.delete(id); render(); } } };
})();
