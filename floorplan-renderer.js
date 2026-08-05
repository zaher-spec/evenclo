// floorplan-renderer.js
// The interactive floor plan, at /floorplan on an event subdomain.
// Mirrors real-estate-renderer.js/exhibit-renderer.js deliberately: pure
// function, same branding contract (primary/accent/bg/surface/text/font off the
// event row), client JS built into a template literal, ?embed=1 for the section
// iframe. There is ONE plan renderer — never fork it.
//
// Two modes, one file:
//   public  — attendees browse; taken booths show the exhibitor's name, logo,
//             description, links and handouts. No reserve anything.
//   stand   — ?booth=<id>. One stand on its own, with its neighbours ghosted so
//             you can see what you'd be next to. Iframed above the exhibitor's
//             application form and mounted inside the booth detail panel; it is
//             the same scene builder as the hall, just aimed at one booth.
//   pick    — rendered inside the exhibit apply widget. ?pick=any is the plan-first
//             flow (the plan IS the package chooser — every free booth is
//             selectable and the pick reports its package back); ?pick=<event_package_id>
//             narrows it to one package. Either way picking postMessages the
//             booth back to the parent widget, which owns the actual
//             application/checkout. The plan never touches money.

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const escAttr = esc;
import { scriptJson } from './script-json.js';
import { t, dirFor, fontFor } from './i18n.js';

const PLAN_CSS = `
:root {
  --fp-primary: PRIMARY;
  --fp-accent:  ACCENT;
  --fp-bg:      BG;
  --fp-surface: SURFACE;
  --fp-text:    TEXT;
  --fp-muted:   color-mix(in srgb, TEXT 55%, transparent);
  --fp-line:    color-mix(in srgb, TEXT 16%, transparent);
}
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: var(--fp-bg); color: var(--fp-text); font-family: FONT; }
.fp-wrap { padding: 18px; }
.fp-bar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 12px; }
.fp-hall { border: 1px solid var(--fp-line); background: transparent; color: var(--fp-text); border-radius: 999px; padding: 7px 14px; font-size: 13px; font-weight: 700; cursor: pointer; font-family: inherit; }
.fp-hall.on { background: var(--fp-primary); border-color: var(--fp-primary); color: #fff; }
.fp-zoom { margin-inline-start: auto; display: flex; gap: 6px; }
.fp-zoom button { width: 32px; height: 32px; border-radius: 8px; border: 1px solid var(--fp-line); background: var(--fp-surface); color: var(--fp-text); font-size: 17px; font-weight: 700; cursor: pointer; line-height: 1; }
.fp-scroll { overflow: auto; border: 1px solid var(--fp-line); border-radius: 14px; background: var(--fp-surface); -webkit-overflow-scrolling: touch; }
.fp-canvas { position: relative; aspect-ratio: 1.5; background-size: contain; background-position: center; background-repeat: no-repeat; }
.fp-booth { position: absolute; border: 1.5px solid var(--fp-line); border-radius: 5px; display: flex; align-items: center; justify-content: center; overflow: hidden; font-size: 11px; font-weight: 800; text-align: center; padding: 2px; cursor: pointer; background: color-mix(in srgb, var(--fp-text) 8%, transparent); }
.fp-booth img { max-width: 92%; max-height: 92%; object-fit: contain; }
.fp-booth.available { background: color-mix(in srgb, #1f9d68 26%, transparent); border-color: #1f9d68; }
.fp-booth.reserved  { background: color-mix(in srgb, #e08a1e 26%, transparent); border-color: #e08a1e; }
.fp-booth.sold      { background: color-mix(in srgb, var(--fp-primary) 26%, transparent); border-color: var(--fp-primary); }
.fp-booth.blocked   { background: repeating-linear-gradient(45deg, transparent, transparent 4px, color-mix(in srgb, var(--fp-text) 12%, transparent) 4px, color-mix(in srgb, var(--fp-text) 12%, transparent) 8px); color: var(--fp-muted); cursor: default; }
.fp-booth.picked    { outline: 3px solid var(--fp-accent); outline-offset: 1px; }
.fp-legend { display: flex; gap: 16px; flex-wrap: wrap; margin-top: 12px; font-size: 12px; color: var(--fp-muted); }
.fp-legend span::before { content: ''; display: inline-block; width: 10px; height: 10px; border-radius: 3px; margin-inline-end: 6px; vertical-align: -1px; }
.fp-legend .l-available::before { background: #1f9d68; }
.fp-legend .l-reserved::before  { background: #e08a1e; }
.fp-legend .l-sold::before      { background: var(--fp-primary); }
.fp-unplaced { margin-top: 14px; }
.fp-unplaced h4 { font-size: 12px; text-transform: uppercase; letter-spacing: .05em; color: var(--fp-muted); margin: 0 0 8px; }
.fp-unplaced-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(84px, 1fr)); gap: 8px; }
.fp-chip { border: 1px solid var(--fp-line); background: var(--fp-surface); color: var(--fp-text); border-radius: 9px; padding: 10px 6px; font-size: 13px; font-weight: 700; cursor: pointer; font-family: inherit; }
.fp-empty { padding: 48px 20px; text-align: center; color: var(--fp-muted); font-size: 14px; }

.fp-panel-bg { position: fixed; inset: 0; background: rgba(0,0,0,.55); display: none; align-items: center; justify-content: center; z-index: 20; padding: 18px; }
.fp-panel-bg.on { display: flex; }
.fp-panel { position: relative; background: var(--fp-surface); border-radius: 16px; width: 100%; max-width: 480px; max-height: 88vh; overflow-y: auto; padding: 22px 24px 24px; }
.fp-panel h3 { font-size: 20px; font-weight: 800; margin: 0 0 4px; }
.fp-panel .fp-sub { color: var(--fp-muted); font-size: 13px; margin-bottom: 12px; }
.fp-status { display: inline-block; font-size: 11px; font-weight: 800; text-transform: uppercase; padding: 3px 9px; border-radius: 20px; margin-bottom: 12px; }
.fp-status.available { background: color-mix(in srgb, #1f9d68 20%, transparent); color: #1f9d68; }
.fp-status.reserved  { background: color-mix(in srgb, #e08a1e 20%, transparent); color: #e08a1e; }
.fp-status.sold      { background: color-mix(in srgb, var(--fp-primary) 24%, transparent); color: var(--fp-primary); }
.fp-status.blocked   { background: color-mix(in srgb, var(--fp-muted) 26%, transparent); color: var(--fp-muted); }
.fp-price { font-size: 23px; font-weight: 800; margin-bottom: 12px; }
.fp-specs { display: grid; grid-template-columns: 1fr 1fr; gap: 8px 16px; margin-bottom: 16px; font-size: 13.5px; }
.fp-specs b { display: block; font-size: 11px; text-transform: uppercase; letter-spacing: .04em; color: var(--fp-muted); font-weight: 700; margin-bottom: 2px; }
.fp-co { border-top: 1px solid var(--fp-line); padding-top: 16px; margin-top: 4px; }
.fp-co-head { display: flex; align-items: center; gap: 12px; margin-bottom: 10px; }
.fp-co-head img { width: 54px; height: 54px; object-fit: contain; border-radius: 8px; background: #fff; padding: 4px; flex: none; }
.fp-co-head b { font-size: 16px; font-weight: 800; }
.fp-co p { font-size: 13.5px; line-height: 1.6; margin: 0 0 12px; }
.fp-links { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 12px; }
.fp-links a, .fp-docs a { display: inline-block; font-size: 12.5px; font-weight: 700; text-decoration: none; color: var(--fp-text); border: 1px solid var(--fp-line); border-radius: 999px; padding: 6px 12px; }
.fp-docs { display: flex; flex-direction: column; gap: 6px; }
.fp-docs a { border-radius: 8px; }
.fp-cta { display: block; width: 100%; text-align: center; background: var(--fp-primary); color: #fff; border: none; border-radius: 10px; padding: 14px; font-size: 15px; font-weight: 700; cursor: pointer; font-family: inherit; margin-top: 6px; }
.fp-cta:disabled { opacity: .45; cursor: default; }
.fp-close { position: absolute; inset-block-start: 10px; inset-inline-end: 14px; background: none; border: none; font-size: 24px; color: var(--fp-muted); cursor: pointer; line-height: 1; }

/* The plan mirrors a physical hall: booth A-12 is where it is in the building,
   so the drawing must NOT flip when the page is RTL. Booth positions use the
   physical left property, which never mirrors — but the scroll container would
   otherwise start scrolled to the right edge under RTL, so it is pinned to LTR.
   Only the surrounding chrome (bar, legend, panel) mirrors. */
.fp-scroll { direction: ltr; }

/* 3D view. The 2D plan above is the default and the fallback — everything here
   is additive and only reaches the page for an event with floorplan_3d on. */
.fp-mode { border: 1px solid var(--fp-line); background: var(--fp-surface); color: var(--fp-text); border-radius: 8px; padding: 0 11px; height: 32px; font-size: 12px; font-weight: 800; cursor: pointer; font-family: inherit; letter-spacing: .03em; }
.fp-mode.on { background: var(--fp-primary); border-color: var(--fp-primary); color: #fff; }
.fp-stage { position: relative; direction: ltr; border: 1px solid var(--fp-line); border-radius: 14px; overflow: hidden; background: var(--fp-surface); aspect-ratio: 1.6; max-height: 72vh; }
.fp-stage canvas { display: block; width: 100%; height: 100%; touch-action: none; }
/* The stand preview: shorter than a hall view, because it sits above a form
   somebody is trying to fill in. */
.fp-stage.fp-solo { aspect-ratio: 1.9; margin-bottom: 14px; }
body.fp-solo-page { background: transparent; }
body.fp-solo-page .fp-wrap { padding: 0; }
.fp-tip { position: absolute; z-index: 2; pointer-events: none; display: none; background: var(--fp-surface); border: 1px solid var(--fp-line); border-radius: 8px; padding: 5px 9px; font-size: 12px; font-weight: 700; white-space: nowrap; box-shadow: 0 4px 14px rgba(0,0,0,.14); }
.fp-note3d { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; text-align: center; padding: 20px; color: var(--fp-muted); font-size: 13px; }
`;

export function renderFloorPlanHtml({ event, halls = [], booths = [], embed = false, pick = null, lang = 'en', focus = null }) {
  // dir does not inherit across an iframe boundary, so an embedded plan has to
  // be told the language explicitly — the host page appends &lang= to its src.
  const L = lang === 'ar' && event.arabic_enabled !== false ? 'ar' : 'en';
  const T = (s) => t(L, s);
  const primary = event.primary_color || '#624185';
  const accent  = event.accent_color  || '#FFA345';
  const bg      = event.bg_color      || '#ffffff';
  const surface = event.surface_color || '#f7f7fa';
  const text    = event.text_color    || '#1a1a1a';
  const font    = fontFor(L, event.font_family || 'Inter');
  const gfUrl   = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(font)}:wght@400;600;700;800&display=swap`;

  // The whole UI is built by client-side string concatenation, so the strings
  // are resolved here and handed over as one object rather than interpolated
  // one by one. Only resolved strings cross to the browser, never the dictionary.
  const STR = {
    empty: T('No booths have been laid out yet.'),
    available: T('Available'), reserved: T('Reserved'), taken: T('Taken'),
    unplaced: T('Not placed on the plan'),
    download: T('Download'),
    choose: T('Choose this booth'),
    otherPackage: T('Part of a different package'),
    alreadyTaken: T('Already taken'),
    close: T('Close'),
    view2d: T('2D'), view3d: T('3D'),
    no3d: T('This browser can’t show the 3D view. Showing the plan instead.'),
    // Booth status comes back as a raw DB enum, so it needs an explicit map
    // rather than being printed straight into the badge.
    status: { available: T('Available'), reserved: T('Reserved'), sold: T('Taken'), blocked: T('Blocked') },
  };

  // The 3D view is opt-in per event, so an event that hasn't asked for it gets
  // exactly the page it got yesterday — no import map, no toggle, no three.js.
  const can3d = !!event.floorplan_3d;
  // Status colours have to survive the trip into WebGL, where there is no
  // color-mix() and no CSS variable — so the palette the legend uses is handed
  // over as literal hex rather than being duplicated by eye.
  const COLORS = { available: '#1f9d68', reserved: '#e08a1e', sold: primary, blocked: '#9aa0a6', wall: '#e9e9ef', floor: surface };

  const css = PLAN_CSS
    .replace(/PRIMARY/g, primary).replace(/ACCENT/g, accent)
    .replace(/BG/g, bg).replace(/SURFACE/g, surface)
    .replace(/TEXT/g, text).replace('FONT', `'${font}', sans-serif`);

  return `<!DOCTYPE html>
<html lang="${escAttr(L)}" dir="${dirFor(L)}">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${esc(T('Floor plan'))} — ${esc(event.title || '')}</title>
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link href="${escAttr(gfUrl)}" rel="stylesheet" />
<style>${css}</style>
${embed ? `<style>html, body { background: transparent !important; } .fp-wrap { padding: 0; }</style>` : ''}
${can3d ? `<script type="importmap">
{"imports":{"three":"https://cdn.jsdelivr.net/npm/three@0.161.0/build/three.module.js","three/addons/":"https://cdn.jsdelivr.net/npm/three@0.161.0/examples/jsm/"}}
</script>` : ''}
</head>
<body>
<div class="fp-wrap" id="fp-wrap"></div>
<div class="fp-panel-bg" id="fp-panel-bg"><div class="fp-panel" id="fp-panel"></div></div>

<script>
(function(){
  var HALLS  = ${scriptJson(halls)};
  var BOOTHS = ${scriptJson(booths)};
  var PICK   = ${scriptJson(pick)};   // event_package_id, or null for the public plan
  var S      = ${scriptJson(STR)};    // resolved UI strings for this language
  var CAN3D  = ${can3d};
  var C      = ${scriptJson(COLORS)}; // status palette, as hex WebGL can use
  // Stand mode: this whole page is one booth. Set by ?booth=<id>.
  var FOCUS  = ${scriptJson(focus)};
  var hall   = HALLS.length ? HALLS[0].id : undefined;
  var zoom   = 1, picked = null, mode = '2d';

  // A booth asked for by id may be in a hall that isn't the one that happened
  // to sort first, and 3D is the whole point of asking for it. A booth that
  // isn't on the plan yet has no shape to show, so it stays in 2D and shows up
  // as a tray chip instead of a stand built out of zeroes.
  var solo = FOCUS ? BOOTHS.filter(function(b){ return b.id === FOCUS; })[0] : null;
  if (solo) {
    hall = solo.hall_id || null;
    picked = solo.id;                    // outlines it if we end up back in 2D
    if (CAN3D && solo.geometry && solo.geometry.w) mode = '3d';
    document.body.classList.add('fp-solo-page');
  }

  function qs(s, r){ return (r||document).querySelector(s); }
  function esc(s){ return String(s==null?'':s).replace(/[&<>"]/g, function(c){ return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]; }); }
  function money(n){ return n==null ? null : Number(n).toLocaleString(); }
  function inHall(b){ return (b.hall_id || null) === (hall || null); }

  function render(){
    var wrap = qs('#fp-wrap');
    // A stand asked for by an id that no longer exists — the booth was deleted
    // out from under a link. Collapse rather than dropping a whole hall into
    // the 240px box a caller sized for one stand.
    if (FOCUS && !solo) { wrap.innerHTML = ''; return; }
    if (!BOOTHS.length) { wrap.innerHTML = '<div class="fp-empty">' + esc(S.empty) + '</div>'; return; }
    var h = HALLS.filter(function(x){ return (x.id||null) === (hall||null); })[0] || HALLS[0] || {};
    var mine = BOOTHS.filter(inHall);
    var placed = mine.filter(function(b){ return b.geometry && b.geometry.w; });
    var loose  = mine.filter(function(b){ return !(b.geometry && b.geometry.w); });

    // Swapping views destroys the canvas, so the old WebGL context has to go
    // with it — browsers only hand out about 16 before they start killing the
    // oldest, and a hall switch would burn through them.
    drop3d();
    var is3d = CAN3D && mode === '3d';

    // Stand mode is the same two renderers aimed at one booth: the 3D scene if
    // it can be had, otherwise the plain 2D hall with that booth outlined —
    // which still answers "where is it and what's around it".
    if (solo) {
      wrap.innerHTML = is3d
        ? '<div class="fp-stage fp-solo" id="fp-stage"><div class="fp-tip" id="fp-tip"></div></div>'
        : '<div class="fp-scroll"><div class="fp-canvas" style="' +
            'aspect-ratio:' + (Number(h.plan_aspect) || 1.5) + ';' +
            (h.plan_image_url ? 'background-image:url(' + esc(h.plan_image_url).replace(/[()]/g,'') + ');' : '') +
          '">' + placed.map(boothHtml).join('') + '</div></div>';
      if (is3d) mount3d('fp-stage', h, placed, solo);
      return;
    }

    wrap.innerHTML =
      '<div class="fp-bar">' +
        (HALLS.length > 1 ? HALLS.map(function(x){
          return '<button class="fp-hall' + ((x.id||null)===(hall||null)?' on':'') + '" data-hall="' + esc(x.id||'') + '">' + esc(x.name) + '</button>';
        }).join('') : '') +
        '<div class="fp-zoom">' +
          (CAN3D ? '<button class="fp-mode' + (is3d ? ' on' : '') + '" data-mode="' + (is3d ? '2d' : '3d') + '">' +
            esc(is3d ? S.view2d : S.view3d) + '</button>' : '') +
          (is3d ? '' : '<button data-zoom="-1">\\u2212</button><button data-zoom="1">+</button>') +
        '</div>' +
      '</div>' +
      (is3d
        ? '<div class="fp-stage" id="fp-stage"><div class="fp-tip" id="fp-tip"></div></div>'
        : '<div class="fp-scroll"><div class="fp-canvas" id="fp-canvas" style="' +
            'aspect-ratio:' + (Number(h.plan_aspect) || 1.5) + ';' +
            'width:' + (zoom * 100) + '%;' +
            (h.plan_image_url ? 'background-image:url(' + esc(h.plan_image_url).replace(/[()]/g,'') + ');' : '') +
          '">' + placed.map(boothHtml).join('') + '</div></div>') +
      '<div class="fp-legend"><span class="l-available">' + esc(S.available) + '</span><span class="l-reserved">' + esc(S.reserved) + '</span><span class="l-sold">' + esc(S.taken) + '</span></div>' +
      (loose.length ? '<div class="fp-unplaced"><h4>' + esc(S.unplaced) + '</h4><div class="fp-unplaced-grid">' +
        loose.map(function(b){ return '<button class="fp-chip" data-booth="' + esc(b.id) + '">' + esc(b.code) + '</button>'; }).join('') +
      '</div></div>' : '');

    if (is3d) mount3d('fp-stage', h, placed, null);
  }

  function boothHtml(b){
    var g = b.geometry;
    var logo = b.company && b.company.logo_url;
    return '<div class="fp-booth ' + esc(b.status) + (picked === b.id ? ' picked' : '') + '" data-booth="' + esc(b.id) + '"' +
      ' title="' + esc(b.code + (b.company ? ' — ' + b.company.name : '')) + '"' +
      ' style="left:' + g.x + '%;top:' + g.y + '%;width:' + g.w + '%;height:' + g.h + '%;' +
        (g.rot ? 'transform:rotate(' + g.rot + 'deg);' : '') + '">' +
      (logo ? '<img src="' + esc(logo) + '" alt="' + esc(b.company.name) + '" />' : esc(b.code)) +
    '</div>';
  }

  function openBooth(id){
    var b = BOOTHS.filter(function(x){ return x.id === id; })[0];
    if (!b || b.status === 'blocked') return;
    var co = b.company;
    // Pickable only if it's free and — unless we're the package chooser
    // ('any') — part of the package being applied for. The vendor still sees
    // every other stand, because who is next door is half of why anyone picks
    // a spot.
    var canPick = !!PICK && b.status === 'available' && (PICK === 'any' || b.event_package_id === PICK);
    // Whatever was in the panel before is gone the moment innerHTML is reset,
    // so its WebGL context has to go with it.
    drop3d('fp-panel-3d');
    var show3d = CAN3D && !!(b.geometry && b.geometry.w);
    qs('#fp-panel').innerHTML =
      '<button class="fp-close" data-close aria-label="' + esc(S.close) + '">\\u00d7</button>' +
      (show3d ? '<div class="fp-stage fp-solo" id="fp-panel-3d"></div>' : '') +
      '<h3>' + esc(b.code) + '</h3>' +
      (b.package_name ? '<div class="fp-sub">' + esc(b.package_name) + '</div>' : '') +
      '<span class="fp-status ' + esc(b.status) + '">' + esc(S.status[b.status] || b.status) + '</span>' +
      (b.status === 'available' && b.price != null ? '<div class="fp-price">' + esc(b.currency||'') + ' ' + money(b.price) + '</div>' : '') +
      (b.specs.length ? '<div class="fp-specs">' + b.specs.map(function(s){
          return '<div><b>' + esc(s.label) + '</b>' + esc(s.value) + '</div>'; }).join('') + '</div>' : '') +
      (co ? '<div class="fp-co">' +
        '<div class="fp-co-head">' + (co.logo_url ? '<img src="' + esc(co.logo_url) + '" alt="" />' : '') +
          '<b>' + esc(co.name) + '</b></div>' +
        (co.description ? '<p>' + esc(co.description) + '</p>' : '') +
        (co.links.length ? '<div class="fp-links">' + co.links.map(function(l){
            return '<a href="' + esc(l.url) + '" target="_blank" rel="noopener noreferrer">' + esc(l.label || l.url) + '</a>'; }).join('') + '</div>' : '') +
        (co.handouts.length ? '<div class="fp-docs">' + co.handouts.map(function(d){
            return '<a href="' + esc(d.url) + '" target="_blank" rel="noopener noreferrer">\\u2193 ' + esc(d.name || S.download) + '</a>'; }).join('') + '</div>' : '') +
      '</div>' : '') +
      (PICK ? '<button class="fp-cta" id="fp-pick"' + (canPick ? '' : ' disabled') + '>' +
        esc(canPick ? S.choose
         : b.status === 'available' ? S.otherPackage
         : b.status === 'reserved' ? S.reserved : S.alreadyTaken) + '</button>' : '');
    qs('#fp-panel-bg').classList.add('on');
    // The stand the panel is describing, with its neighbours ghosted — who is
    // next door is half of why anyone picks a spot, and it is the one thing a
    // list of specs can't tell you.
    if (show3d) mount3d('fp-panel-3d', HALLS.filter(function(x){ return (x.id||null) === (b.hall_id||null); })[0] || {},
                        BOOTHS.filter(function(x){ return (x.hall_id||null) === (b.hall_id||null) && x.geometry && x.geometry.w; }), b);
    qs('[data-close]').addEventListener('click', close);
    if (canPick) qs('#fp-pick').addEventListener('click', function(){
      picked = b.id;
      // The plan reports the choice; the apply widget owns the application and
      // the money. Two flows here would be two ways to double-sell a booth.
      try { parent.postMessage({ type: 'evc-booth-pick', id: b.id, code: b.code,
                                 pkg: b.event_package_id }, '*'); } catch (e) {}
      close(); render();
    });
  }
  function close(){ drop3d('fp-panel-3d'); qs('#fp-panel-bg').classList.remove('on'); }
  qs('#fp-panel-bg').addEventListener('click', function(e){ if (e.target.id === 'fp-panel-bg') close(); });

  qs('#fp-wrap').addEventListener('click', function(e){
    var t = e.target.closest ? e.target.closest('[data-booth],[data-hall],[data-zoom],[data-mode]') : null;
    if (!t) return;
    if (t.dataset.booth) return openBooth(t.dataset.booth);
    if (t.dataset.mode) { mode = t.dataset.mode; return render(); }
    if (t.dataset.hall !== undefined) { hall = t.dataset.hall || null; return render(); }
    // ponytail: buttons only, no pinch — the scroll container already pans on
    // touch. Add gesture zoom if plans get big enough that this annoys anyone.
    zoom = Math.min(4, Math.max(1, zoom + Number(t.dataset.zoom) * 0.5));
    render();
  });

  // ── the 3D view ───────────────────────────────────────────
  // A view mode, not a second flow: clicking a stand opens the very same
  // openBooth() panel, with the same pick button and the same postMessage. The
  // plan still never touches money, in either dimension.
  //
  // Nothing here builds a mesh per booth. Every stand's boxes are merged into
  // one geometry per status, and clicks are resolved by raycasting the FLOOR
  // and asking booth-3d.js which rectangle the hit landed in — the same
  // arithmetic the 2D view does. A 500-stand hall is then a handful of draw
  // calls instead of two thousand.
  // Two scenes can be alive at once — the hall behind, and the stand preview
  // inside an open booth panel — so they're kept by container id. A WebGL
  // context left undisposed is not free: browsers hand out about 16 before
  // they start killing the oldest, and hall switching would burn through them.
  var scenes = {};

  function drop3d(key){
    (key ? [key] : Object.keys(scenes)).forEach(function(k){
      if (!scenes[k]) return;
      try { scenes[k].dispose(); } catch (e) {}
      delete scenes[k];
    });
  }

  // focus = the booth this scene is about, or null for the whole hall.
  function mount3d(key, h, placed, focus){
    var stage = document.getElementById(key);
    if (!stage) return;
    var canvas = document.createElement('canvas');
    var probe = canvas.getContext('webgl2') || canvas.getContext('webgl');
    // No WebGL at all: say so and fall back rather than leaving a blank box.
    if (!probe) { return no3d(stage, focus); }
    stage.insertBefore(canvas, stage.firstChild);

    var token = {};
    scenes[key] = { dispose: function(){ token.dead = true; } };  // replaced once loaded

    Promise.all([
      import('three'),
      import('three/addons/controls/OrbitControls.js'),
      import('three/addons/utils/BufferGeometryUtils.js'),
      import('three/addons/loaders/GLTFLoader.js'),
      import('/booth-3d.js'),
    ]).then(function(mods){
      if (token.dead) return;
      build({ THREE: mods[0], OrbitControls: mods[1].OrbitControls,
              merge: mods[2].mergeGeometries, GLTFLoader: mods[3].GLTFLoader, B3: mods[4] },
            key, stage, canvas, h, placed, focus);
    }).catch(function(){
      // CDN down, offline, blocked: the 2D plan is a complete product on its
      // own, so drop back to it instead of showing an apology.
      if (token.dead) return;
      no3d(stage, focus);
    });
  }

  // A preview inside a panel just goes away — the booth's price, specs and
  // company are the panel's actual job and they're already on screen. The
  // main view instead says why, then returns to 2D.
  function no3d(stage, focus){
    if (focus && !solo) { stage.remove(); return; }
    mode = '2d';
    stage.insertAdjacentHTML('beforeend', '<div class="fp-note3d">' + esc(S.no3d) + '</div>');
    setTimeout(render, 1200);
  }

  function build(M, key, stage, canvas, h, placed, focus){
    var THREE = M.THREE, B3 = M.B3, mergeGeometries = M.merge;
    var HM = B3.hallMetres(h);
    var renderer = new THREE.WebGLRenderer({ canvas: canvas, antialias: true });
    var mobile = matchMedia('(max-width: 768px)').matches;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, mobile ? 1.5 : 2));

    // A stand preview only needs what you can see from the stand. Loading five
    // hundred neighbours to look at one booth is the difference between this
    // opening instantly inside a panel and it not being worth having.
    var fm = focus ? B3.toMetres(focus.geometry, h) : null;
    if (focus) {
      var reach = Math.max(fm.w, fm.d) * 3;
      placed = placed.filter(function(b){
        var m = B3.toMetres(b.geometry, h);
        return Math.abs(m.x - fm.x) < reach + m.w && Math.abs(m.z - fm.z) < reach + m.d;
      });
    }

    var scene = new THREE.Scene();
    // Near plane at 10cm: close enough to put your nose against a fascia and
    // read it, which is half the point of the 3D view.
    var camera = new THREE.PerspectiveCamera(45, 1.6, 0.1, HM.w * 6);
    var controls = new M.OrbitControls(camera, canvas);
    controls.maxPolarAngle = Math.PI / 2 - 0.05;   // never go under the floor
    if (focus) {
      // Stood back from the stand at about the height of someone looking at it
      // across the aisle, aimed at the fascia rather than down at the floor.
      var far = Math.max(fm.w, fm.d) * 1.9;
      controls.target.set(fm.x, 1.2, fm.z);
      camera.position.set(fm.x + far * 0.55, far * 0.75, fm.z + far);
      controls.maxDistance = far * 4;
    } else {
      controls.target.set(HM.w / 2, 0, HM.d / 2);
      camera.position.set(HM.w / 2, Math.max(HM.w, HM.d) * 0.75, HM.d * 1.5);
    }
    controls.update();

    scene.add(new THREE.AmbientLight(0xffffff, 1.5));
    var key = new THREE.DirectionalLight(0xffffff, 1.6);
    key.position.set(HM.w * 0.4, HM.w, HM.d * 0.2);
    scene.add(key);

    // The plan image the organizer already uploaded becomes the actual floor.
    var floorMat = new THREE.MeshBasicMaterial({ color: C.floor });
    if (h.plan_image_url) {
      new THREE.TextureLoader().load(h.plan_image_url, function(tex){
        if (THREE.SRGBColorSpace) tex.colorSpace = THREE.SRGBColorSpace;
        floorMat.map = tex; floorMat.needsUpdate = true; draw();
      });
    }
    var floor = new THREE.Mesh(new THREE.PlaneGeometry(HM.w, HM.d), floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.set(HM.w / 2, 0, HM.d / 2);
    scene.add(floor);

    // One bucket of boxes per status, plus one for the neutral walls, merged
    // into a single mesh each at the end.
    // In a stand preview the neighbours are context, not subject: they go into
    // one translucent bucket so the stand being looked at is the only thing
    // with a colour on it.
    var buckets = { available: [], reserved: [], sold: [], blocked: [], wall: [], ghost: [] };
    var bucketFor = function(b, kind){
      if (focus && b.id !== focus.id) return 'ghost';
      return kind === 'wall' ? 'wall' : (buckets[b.status] ? b.status : 'blocked');
    };
    var logos = [], models = [];
    var m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), v = new THREE.Vector3();
    var sc = new THREE.Vector3(1,1,1), UP = new THREE.Vector3(0,1,0);

    placed.forEach(function(b){
      var s = B3.standParts(b, h, placed, { standType: b.stand_type });
      var p = s.placement;
      var face = B3.frontFace(p, s.open);
      var rot = p.rot * Math.PI / 180;

      // A package that ships a real stand model replaces the extrusion, but
      // keeps a status-coloured slab under it — the colour is how anyone reads
      // the plan from above, and a pretty stand you can't tell is sold is worse
      // than a grey box.
      var murl = B3.modelFor(b);
      if (murl) {
        // A ghosted neighbour keeps its slab but not its download.
        if (!focus || b.id === focus.id) models.push({ b: b, p: p, rot: rot, url: murl, type: s.type });
        var slab = new THREE.BoxGeometry(p.w, 0.02, p.d);
        q.setFromAxisAngle(UP, rot);
        slab.applyMatrix4(m4.compose(v.set(p.x, 0.01, p.z), q, sc));
        buckets[bucketFor(b, 'carpet')].push(slab);
        return;
      }

      s.parts.forEach(function(part){
        var g = new THREE.BoxGeometry(part.w, part.h, part.d);
        // booth-local -> world: turn about the stand's own centre, then move.
        var lx = part.x * Math.cos(rot) - part.z * Math.sin(rot);
        var lz = part.x * Math.sin(rot) + part.z * Math.cos(rot);
        q.setFromAxisAngle(UP, rot);
        v.set(p.x + lx, part.y, p.z + lz);
        g.applyMatrix4(m4.compose(v, q, sc));
        buckets[bucketFor(b, part.kind)].push(g);
      });

      // The fascia is the branded band at a real show, so that is where the
      // logo goes — on the widest open side, which is where the aisle is.
      var logoUrl = b.company && b.company.logo_url;
      if (logoUrl && face && (!focus || b.id === focus.id)) {
        var band = s.parts.filter(function(x){ return x.kind === 'fascia' && x.face === face; })[0];
        if (band) logos.push({ b: b, band: band, face: face, p: p, rot: rot, url: logoUrl });
      }
    });

    Object.keys(buckets).forEach(function(k){
      if (!buckets[k].length) return;
      var merged = mergeGeometries(buckets[k], false);
      if (!merged) return;
      scene.add(new THREE.Mesh(merged, k === 'ghost'
        ? new THREE.MeshLambertMaterial({ color: C.wall, transparent: true, opacity: 0.35, depthWrite: false })
        : new THREE.MeshLambertMaterial({ color: C[k] })));
      buckets[k].forEach(function(g){ g.dispose(); });
    });

    // Outward normal of each face, and how far to turn a plane to look that way.
    var FACE = { n: { x: 0, z: -1, y: Math.PI }, s: { x: 0, z: 1, y: 0 },
                 e: { x: 1, z: 0, y: Math.PI / 2 }, w: { x: -1, z: 0, y: -Math.PI / 2 } };
    var texLoader = new THREE.TextureLoader();
    logos.forEach(function(L){
      texLoader.load(L.url, function(tex){
        if (THREE.SRGBColorSpace) tex.colorSpace = THREE.SRGBColorSpace;
        var f = FACE[L.face];
        var span = (L.face === 'n' || L.face === 's') ? L.band.w : L.band.d;
        var mesh = new THREE.Mesh(
          new THREE.PlaneGeometry(span * 0.7, L.band.h * 0.72),
          new THREE.MeshBasicMaterial({ map: tex, transparent: true }));
        var lx = L.band.x + f.x * 0.08, lz = L.band.z + f.z * 0.08;
        mesh.position.set(L.p.x + lx * Math.cos(L.rot) - lz * Math.sin(L.rot), L.band.y,
                          L.p.z + lx * Math.sin(L.rot) + lz * Math.cos(L.rot));
        mesh.rotation.y = f.y + L.rot;
        scene.add(mesh); draw();
      });
    });

    // Uploaded stand models. Cached by URL, because a hall is usually fifty
    // copies of the same package's stand and that should be one download and
    // one parse. The asset contract: origin at the footprint centre, +Y up,
    // sitting on y=0 — it is then scaled to fit whatever the booth's real
    // dimensions turn out to be, so one model serves every size it is sold at.
    var glb = {};
    function loadModel(url){
      if (!glb[url]) glb[url] = new Promise(function(res, rej){
        new M.GLTFLoader().load(url, function(g){ res(g.scene); }, null, rej);
      });
      return glb[url];
    }
    models.forEach(function(mo){
      loadModel(mo.url).then(function(proto){
        var o = proto.clone(true);
        var size = new THREE.Box3().setFromObject(o).getSize(new THREE.Vector3());
        o.scale.setScalar(B3.modelScale(mo.p, [size.x, size.z]) || 1);
        o.position.set(mo.p.x, 0, mo.p.z);
        o.rotation.y = mo.rot;
        scene.add(o);
        brandModel(o, mo);
        draw();
      // A broken or missing model must not take the hall down with it — the
      // slab underneath already says where the stand is and whether it's sold.
      }).catch(function(){});
    });

    // The built-in stands ship with an EMPTY logo panel — the original artwork
    // was another company's and was stripped out. This is what fills it: the
    // exhibitor who holds the booth gets their own logo on their own fascia,
    // which is the entire reason to look at a stand rather than a rectangle.
    //
    // The material has to be cloned per booth. Object3D.clone() shares
    // materials by reference, so painting one stand's logo would otherwise
    // paint every stand in the hall with it.
    function brandModel(obj, mo){
      var slot = mo.type && mo.type.logoMaterial;
      var url = mo.b.company && mo.b.company.logo_url;
      if (!slot || !url) return;
      texLoader.load(url, function(tex){
        if (THREE.SRGBColorSpace) tex.colorSpace = THREE.SRGBColorSpace;
        obj.traverse(function(n){
          if (!n.isMesh || !n.material || n.material.name !== slot) return;
          var mat = n.material.clone();
          mat.map = tex;
          mat.transparent = true;
          // The slot ships fully transparent so an unsold stand shows nothing;
          // it has to be opened back up once there is something to show.
          mat.color = new THREE.Color(0xffffff);
          mat.opacity = 1;
          if (mat.emissiveMap !== undefined) { mat.emissiveMap = tex; mat.emissive = new THREE.Color(0x808080); }
          n.material = mat;
        });
        draw();
      });
    }

    // Picking a booth is the hall view's job. A stand preview is already about
    // the one booth you asked for — it orbits and nothing else, so there is no
    // second way to choose a stand and nothing to double-sell.
    if (!focus) {
      // The hover/selection outline. One box that moves, rather than a
      // highlight material per booth — merged geometry has no per-booth
      // material to swap.
      var mark = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1),
        new THREE.MeshBasicMaterial({ color: '${accent}', transparent: true, opacity: 0.28 }));
      mark.visible = false; scene.add(mark);

      var ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
      var tip = document.getElementById('fp-tip'), hover = null;

      // Which stand is the pointer over? Raycast the floor only.
      var boothAt = function(e){
        var r = canvas.getBoundingClientRect();
        ndc.x = (e.clientX - r.left) / r.width * 2 - 1;
        ndc.y = -((e.clientY - r.top) / r.height) * 2 + 1;
        ray.setFromCamera(ndc, camera);
        var hit = ray.intersectObject(floor)[0];
        if (!hit) return null;
        return B3.hitTest(hit.point.x, hit.point.z, placed, h);
      };

      var setHover = function(b){
        if (b === hover) return;
        hover = b;
        canvas.style.cursor = b ? 'pointer' : '';
        if (!b) { mark.visible = false; tip.style.display = 'none'; draw(); return; }
        var p = B3.toMetres(b.geometry, h);
        var t = B3.standType(b.stand_type);
        var tall = Math.max(t.wall + t.fascia, 0.4);
        mark.scale.set(p.w, tall, p.d);
        mark.position.set(p.x, tall / 2, p.z);
        mark.rotation.y = p.rot * Math.PI / 180;
        mark.visible = true;
        tip.textContent = b.code + (b.company ? ' — ' + b.company.name : '');
        tip.style.display = 'block';
        draw();
      };

      var moved = 0;
      canvas.addEventListener('pointermove', function(e){
        moved++;
        var r = canvas.getBoundingClientRect();
        tip.style.left = (e.clientX - r.left + 14) + 'px';
        tip.style.top  = (e.clientY - r.top + 14) + 'px';
        setHover(boothAt(e));
      });
      canvas.addEventListener('pointerleave', function(){ setHover(null); });
      canvas.addEventListener('pointerdown', function(){ moved = 0; });
      canvas.addEventListener('pointerup', function(e){
        // A drag that ended over a stand was orbiting the hall, not choosing it.
        if (moved > 4) return;
        var b = boothAt(e);
        if (b) openBooth(b.id);
      });
    }

    // On-demand rendering: no requestAnimationFrame loop, so an idle plan costs
    // nothing and a phone doesn't cook in someone's hand while they read the
    // booth panel. Every input that changes the picture calls draw() itself.
    var queued = false;
    function draw(){
      if (queued) return; queued = true;
      requestAnimationFrame(function(){ queued = false; renderer.render(scene, camera); });
    }
    controls.addEventListener('change', draw);

    function resize(){
      var r = stage.getBoundingClientRect();
      if (!r.width || !r.height) return;
      renderer.setSize(r.width, r.height, false);
      camera.aspect = r.width / r.height; camera.updateProjectionMatrix();
      draw();
    }
    var ro = new ResizeObserver(resize); ro.observe(stage);
    resize();

    scenes[key] = { dispose: function(){
      ro.disconnect(); controls.dispose(); renderer.dispose();
      scene.traverse(function(o){
        if (o.geometry) o.geometry.dispose();
        if (o.material) { if (o.material.map) o.material.map.dispose(); o.material.dispose(); }
      });
    } };
  }

  render();
})();
</script>
</body>
</html>`;
}
