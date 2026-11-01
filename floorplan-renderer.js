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
/* What the stand sells (migration 062). */
.fp-day { font-size: 11px; font-weight: 800; text-transform: uppercase; letter-spacing: .06em;
  opacity: .6; margin: 14px 0 2px; }
.fp-prods { display: flex; flex-direction: column; gap: 8px; margin-top: 10px; }
.fp-prod { display: flex; gap: 10px; align-items: center; }
.fp-prod img { width: 46px; height: 46px; border-radius: 8px; object-fit: cover; flex: 0 0 46px; }
.fp-prod-main { flex: 1; min-width: 0; }
.fp-prod-name { font-weight: 700; font-size: 13.5px; }
.fp-prod-meta { font-size: 11.5px; opacity: .7; }
.fp-prod-head { font-size: 11px; letter-spacing: .06em; text-transform: uppercase; opacity: .6; margin-bottom: 2px; }
/* 34px tall: this panel is opened one-handed in a hall, so the two buttons sit
   above the 30px that a thumb misses. */
/* 34px tall because this panel is opened one-handed in a hall, so both buttons
   clear the 30px a thumb misses. They use the same tokens as .fp-hall above:
   Enquire is the quiet one, Buy is the filled one, and the filled one takes
   white text rather than inherit — currentColor on both would be invisible. */
.fp-mini { flex: 0 0 auto; min-height: 34px; padding: 6px 12px; border-radius: 8px;
  border: 1px solid var(--fp-line); background: var(--fp-surface); color: var(--fp-text);
  font-family: inherit; font-size: 12.5px; font-weight: 700; cursor: pointer; }
.fp-mini:hover:not(:disabled) { border-color: var(--fp-primary); }
.fp-mini:disabled { opacity: .5; cursor: default; }
.fp-mini-buy { background: var(--fp-primary); border-color: var(--fp-primary); color: #fff; }
.fp-ask { border: 1px solid currentColor; background: none; color: inherit; border-radius: 999px;
  padding: 7px 13px; font: inherit; font-size: 12px; cursor: pointer; min-height: 36px; flex: none; }
.fp-ask:disabled { opacity: .55; cursor: default; }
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
/* A segmented control, not a single toggle. The old one showed the mode you
   would switch TO while highlighting itself when 3D was active — so in 3D it
   was a filled button reading "2D", which says the opposite of what is true.
   Both options are on screen now and the live one is lit, same as the
   organizer's editor. */
.fp-seg { display: inline-flex; border: 1px solid var(--fp-line); border-radius: 8px; overflow: hidden; }
.fp-seg button { border: none; background: var(--fp-surface); color: var(--fp-text); font-family: inherit; font-size: 12px; font-weight: 800; letter-spacing: .03em; padding: 0 12px; height: 32px; cursor: pointer; }
.fp-seg button.on { background: var(--fp-primary); color: #fff; }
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
    products: T('What they sell'), enquire: T('Enquire'), enquired: T('Sent'),
    buy: T('Buy'), buying: T('One moment…'),
    // The receipt for a stand that has no gateway connected. It has to name the
    // reference, because that is the only thing the vendor can look the order
    // up by when the visitor walks over to pay.
    payAtStand: T('Ordered. Pay at the stand — quote {ref}.'),
    buyFailed: T('That did not work. Try again.'),
    enquireHint: T('Open the personal link from your email to enquire.'),
    enquireFailed: T('That did not work. Try again.'),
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

<script src="/plan-pinch.js"></script>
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
  // The plan itself is public. Enquiring is not — it hands your details to a
  // company — so it rides the attendee's own personal link, the same ?t= the
  // confirmation email hands out, and simply is not offered without one.
  var TOK = (location.search.match(/[?&]t=([^&]+)/) || [])[1] || '';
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
      // Just this stand. It used to get the whole hall with the neighbours
      // ghosted, which above an application form reads as "here is the floor
      // plan again" rather than "here is the booth you picked".
      if (is3d) mount3d('fp-stage', h, [solo], solo, true);
      return;
    }

    wrap.innerHTML =
      '<div class="fp-bar">' +
        (HALLS.length > 1 ? HALLS.map(function(x){
          return '<button class="fp-hall' + ((x.id||null)===(hall||null)?' on':'') + '" data-hall="' + esc(x.id||'') + '">' + esc(x.name) + '</button>';
        }).join('') : '') +
        (CAN3D ? '<div class="fp-seg">' +
          '<button' + (is3d ? '' : ' class="on"') + ' data-mode="2d">' + esc(S.view2d) + '</button>' +
          '<button' + (is3d ? ' class="on"' : '') + ' data-mode="3d">' + esc(S.view3d) + '</button>' +
        '</div>' : '') +
        // Zoom is a 2D idea — in 3D you orbit. Dropped entirely rather than
        // left as an empty bordered box next to the switch.
        (is3d ? '' : '<div class="fp-zoom"><button data-zoom="-1">\\u2212</button><button data-zoom="1">+</button></div>') +
      '</div>' +
      (is3d
        ? '<div class="fp-stage" id="fp-stage"><div class="fp-tip" id="fp-tip"></div></div>'
        : '<div class="fp-scroll"><div class="fp-canvas" id="fp-canvas" style="' +
            'aspect-ratio:' + (Number(h.plan_aspect) || 1.5) + ';' +
            (h.plan_image_url ? 'background-image:url(' + esc(h.plan_image_url).replace(/[()]/g,'') + ');' : '') +
          '">' + placed.map(boothHtml).join('') + '</div></div>') +
      '<div class="fp-legend"><span class="l-available">' + esc(S.available) + '</span><span class="l-reserved">' + esc(S.reserved) + '</span><span class="l-sold">' + esc(S.taken) + '</span></div>' +
      (loose.length ? '<div class="fp-unplaced"><h4>' + esc(S.unplaced) + '</h4><div class="fp-unplaced-grid">' +
        loose.map(function(b){ return '<button class="fp-chip" data-booth="' + esc(b.id) + '">' + esc(b.code) + '</button>'; }).join('') +
      '</div></div>' : '');

    if (is3d) mount3d('fp-stage', h, placed, null);

    // Re-bound on every render because render() replaces the whole wrap, so the
    // scroll box and the canvas are new elements each time — the old listeners
    // go with the old nodes. Not in 3D: the scene has its own orbit controls,
    // and two things reading the same two fingers is neither.
    if (!is3d && window.EvPlanFit) window.EvPlanFit(qs('.fp-scroll'), qs('#fp-canvas'), h.plan_aspect, zoom);
    if (!is3d && window.EvPlanPinch) {
      window.EvPlanPinch(qs('.fp-scroll'), qs('#fp-canvas'), {
        min: 1, max: 4,
        get: function(){ return zoom; },
        set: function(z){ zoom = z; render(); },
      });
    }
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
        // The catalogue. routes/floorplan.js has always returned company.products
        // and the CSS and the enquire handler have always been here — this
        // markup was the missing third of it, so the list rendered nowhere.
        //
        // Enquire needs a real attendee (it hands your details to a company) and
        // so does buying, which is why both buttons only appear on a personal
        // ?t= link. Without one the catalogue still renders: a shop window
        // nobody can knock on is still a shop window.
        ((co.products && co.products.length) ? '<div class="fp-prods">' +
          '<div class="fp-prod-head">' + esc(S.products) + '</div>' +
          co.products.map(function(p){
            var price = (p.price != null && Number(p.price) > 0)
              ? esc(p.currency || '') + ' ' + money(p.price) : '';
            return '<div class="fp-prod">' +
              (p.image_url ? '<img src="' + esc(p.image_url) + '" alt="" />' : '') +
              '<div class="fp-prod-main">' +
                '<div class="fp-prod-name">' + esc(p.name) + '</div>' +
                '<div class="fp-prod-meta">' + [price, esc(p.sku || '')].filter(Boolean).join(' · ') + '</div>' +
              '</div>' +
              (TOK ? '<button class="fp-mini" data-ask="' + esc(p.id) + '">' + esc(S.enquire) + '</button>' : '') +
              // Buying only makes sense with a price on it. A product with no
              // price is "ask the stand", which is what Enquire is for.
              (TOK && price ? '<button class="fp-mini fp-mini-buy" data-buy="' + esc(p.id) +
                 '" data-booth="' + esc(co.id || '') + '">' + esc(S.buy) + '</button>' : '') +
            '</div>';
          }).join('') + '</div>' : '') +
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
    [].forEach.call(document.querySelectorAll('#fp-panel [data-ask]'), function(btn){
      btn.addEventListener('click', function(){
        btn.disabled = true;
        fetch('/api/exhibitor-products/' + encodeURIComponent(btn.dataset.ask) +
              '/enquire?t=' + encodeURIComponent(TOK), {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin', body: '{}',
        }).then(function(r){
          return r.json().catch(function(){ return {}; }).then(function(d){
            if (!r.ok) throw new Error(d.error || S.enquireFailed);
            // No toast framework on this page, and the button IS the receipt.
            btn.textContent = S.enquired;
          });
        }).catch(function(e){ btn.disabled = false; alert(e.message); });
      });
    });
    // Buying. One product, quantity one — a cart on a floor-plan panel would be
    // a second checkout to keep in step with the one the server already has.
    // The money goes to the BOOTH's own gateway, so an online sale leaves this
    // page entirely and a stand with no gateway gets an order to settle by hand.
    [].forEach.call(document.querySelectorAll('#fp-panel [data-buy]'), function(btn){
      btn.addEventListener('click', function(){
        var was = btn.textContent;
        btn.disabled = true; btn.textContent = S.buying;
        fetch('/api/exhibitors/' + encodeURIComponent(btn.dataset.booth) +
              '/checkout?t=' + encodeURIComponent(TOK), {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({ items: [{ product_id: btn.dataset.buy, quantity: 1 }] }),
        }).then(function(r){
          return r.json().catch(function(){ return {}; }).then(function(d){
            if (!r.ok) throw new Error(d.error || S.buyFailed);
            if (d.pay === 'online' && d.redirect_url) { window.location.href = d.redirect_url; return; }
            btn.textContent = was;
            alert(S.payAtStand.replace('{ref}', d.reference || ''));
            btn.disabled = false;
          });
        }).catch(function(e){ btn.disabled = false; btn.textContent = was; alert(e.message); });
      });
    });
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
  // The scene itself is booth-scene.js, which the organizer's own floor plan
  // editor also mounts — so the hall a tenant lays out in exhibits.html is the
  // hall an attendee walks through here, down to the mesh.
  //
  // Two scenes can be alive at once — the hall behind, and the stand preview
  // inside an open booth panel — so they're kept by container id.
  var scenes = {};

  function drop3d(key){
    (key ? [key] : Object.keys(scenes)).forEach(function(k){
      if (!scenes[k]) return;
      try { scenes[k].dispose(); } catch (e) {}
      delete scenes[k];
    });
  }

  // focus = the booth this scene is about, or null for the whole hall.
  // solo  = that booth on its own, with no hall under it.
  function mount3d(key, h, placed, focus, solo){
    var stage = document.getElementById(key);
    if (!stage) return;
    // Claimed synchronously, so a hall switch during the import still tears
    // down the scene that is on its way.
    var token = {};
    scenes[key] = { dispose: function(){ token.dead = true; } };

    import('/booth-scene.js').then(function(BS){
      if (token.dead) return null;
      if (!BS.canRender()) throw new Error('no webgl');
      return BS.loadThree().then(function(M){
        if (token.dead) return;
        var canvas = document.createElement('canvas');
        stage.insertBefore(canvas, stage.firstChild);
        var tip = document.getElementById('fp-tip');
        scenes[key] = BS.createScene(M, canvas, {
          hall: h, booths: placed, focus: focus, solo: !!solo, colors: C, accent: '${accent}',
          onPick: function(b){ openBooth(b.id); },
          onHover: tip && !focus ? function(b, x, y){
            if (!b) { tip.style.display = 'none'; return; }
            tip.textContent = b.code + (b.company ? ' — ' + b.company.name : '');
            tip.style.left = (x + 14) + 'px';
            tip.style.top  = (y + 14) + 'px';
            tip.style.display = 'block';
          } : null,
        });
      });
    }).catch(function(){
      // No WebGL, CDN down, offline, blocked: the 2D plan is a complete
      // product on its own, so drop back to it instead of showing an apology.
      if (token.dead) return;
      delete scenes[key];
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


  render();
})();
</script>
</body>
</html>`;
}
