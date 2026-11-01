// venue-map-renderer.js
// The public venue map, at /venue on an event subdomain.
//
// Mirrors seating-renderer.js deliberately: pure function, same branding
// contract (primary/accent/bg/surface/text/font off the event row), client JS
// built into a template literal, ?embed=1 for the section iframe, plan-pinch.js
// for two fingers. There is ONE venue map renderer -- never fork it.
//
// Pin glyphs come from seat-decor.js through venue-map.js, and the route line
// from wayfind.js -- the same three modules venue.html imports in the browser,
// so the editor's "test a route" and this page cannot draw different lines from
// the same corridors.
//
// What it does NOT draw: the corridors themselves. An attendee is shown the
// route, not the network it was computed from -- the aisle layer is authoring
// scaffolding and putting it on a public plan makes the plan look like a
// diagram of itself.
import { scriptJson } from './script-json.js';
import { t, dirFor, fontFor } from './i18n.js';
import { DECOR_CSS } from './seat-decor.js';
import { pinHtml, pinHref, centreOf, aislesFrom, destinationsOf, PIN_CSS } from './venue-map.js';
import { ROUTE_CSS } from './wayfind.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const escAttr = esc;

const MAP_CSS = `
:root {
  --vm-primary: PRIMARY;
  --vm-accent:  ACCENT;
  --vm-bg:      BG;
  --vm-surface: SURFACE;
  --vm-text:    TEXT;
  --vm-muted:   color-mix(in srgb, TEXT 55%, transparent);
  --vm-line:    color-mix(in srgb, TEXT 16%, transparent);
  /* what DECOR_CSS and the route paint with — the event's own branding, so the
     building is drawn in the client's colours rather than ours. */
  --wf-line:    ACCENT;
  --wf-casing:  color-mix(in srgb, SURFACE 88%, #fff);
}
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: var(--vm-bg); color: var(--vm-text); font-family: FONT; }
.vm-wrap { padding: 18px; }
.vm-bar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 12px; }
.vm-map { border: 1px solid var(--vm-line); background: transparent; color: var(--vm-text); border-radius: 999px; padding: 7px 14px; font-size: 13px; font-weight: 700; cursor: pointer; font-family: inherit; }
.vm-map.on { background: var(--vm-primary); border-color: var(--vm-primary); color: #fff; }
.vm-tools { margin-inline-start: auto; display: flex; gap: 6px; align-items: center; }
.vm-tools button { width: 32px; height: 32px; border-radius: 8px; border: 1px solid var(--vm-line); background: var(--vm-surface); color: var(--vm-text); font-size: 17px; font-weight: 700; cursor: pointer; line-height: 1; }
.vm-go { border: 1px solid var(--vm-primary); background: var(--vm-primary); color: #fff; border-radius: 999px; padding: 7px 15px; font-size: 13px; font-weight: 700; cursor: pointer; font-family: inherit; }
.vm-scroll { overflow: auto; border: 1px solid var(--vm-line); border-radius: 14px; background: var(--vm-surface); -webkit-overflow-scrolling: touch; }
.vm-canvas { position: relative; aspect-ratio: 1.5; background-size: contain; background-position: center; background-repeat: no-repeat; }
.vm-pin { color: var(--vm-muted); display: flex; align-items: center; justify-content: center; user-select: none; }
.vm-pin.vm-link:hover { filter: brightness(1.15); }
.vm-empty { padding: 48px 20px; text-align: center; color: var(--vm-muted); font-size: 14px; }

/* The directions sheet. A panel rather than a page: the plan is the thing being
   read, and losing sight of it to pick a starting point is how someone loses
   their place in a hall. */
.vm-sheet-bg { position: fixed; inset: 0; background: rgba(0,0,0,.55); display: none; align-items: flex-end; justify-content: center; z-index: 20; }
.vm-sheet-bg.on { display: flex; }
.vm-sheet { background: var(--vm-surface); border-radius: 16px 16px 0 0; width: 100%; max-width: 520px; max-height: 84vh; overflow-y: auto; padding: 20px 22px 26px; }
@media (min-width: 560px) { .vm-sheet-bg { align-items: center; } .vm-sheet { border-radius: 16px; } }
.vm-sheet h3 { font-size: 19px; font-weight: 800; margin: 0 0 3px; }
.vm-sheet .vm-sub { color: var(--vm-muted); font-size: 13px; margin-bottom: 14px; }
.vm-sheet label { display: block; font-size: 11px; font-weight: 700; color: var(--vm-muted); margin: 12px 0 5px; text-transform: uppercase; letter-spacing: .05em; }
.vm-sheet select, .vm-sheet input { width: 100%; font-family: inherit; font-size: 14px; padding: 10px 11px; border-radius: 9px; border: 1px solid var(--vm-line); background: var(--vm-bg); color: var(--vm-text); }
.vm-sheet .vm-actions { display: flex; gap: 8px; margin-top: 18px; }
.vm-sheet .vm-actions button { flex: 1; padding: 12px; border-radius: 10px; font-size: 14px; font-weight: 700; font-family: inherit; cursor: pointer; border: 1px solid var(--vm-line); background: var(--vm-bg); color: var(--vm-text); }
.vm-sheet .vm-actions button.vm-primary { background: var(--vm-primary); border-color: var(--vm-primary); color: #fff; }
.vm-open { display: block; width: 100%; text-align: start; border: 1px solid var(--vm-line); background: var(--vm-bg); color: var(--vm-text); border-radius: 10px; padding: 11px 13px; font-size: 14px; font-weight: 700; font-family: inherit; cursor: pointer; text-decoration: none; margin-top: 10px; }

/* The answer, once there is one. Distance first: it is the only part anyone
   reads twice. */
.vm-answer { background: color-mix(in srgb, var(--vm-accent) 16%, transparent); border: 1px solid var(--vm-accent); border-radius: 12px; padding: 12px 15px; margin-bottom: 12px; font-size: 14px; display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.vm-answer b { font-weight: 800; }
.vm-answer .vm-clear { margin-inline-start: auto; background: none; border: none; color: var(--vm-muted); font-size: 13px; font-weight: 700; cursor: pointer; font-family: inherit; text-decoration: underline; }
.vm-nope { background: color-mix(in srgb, var(--vm-text) 6%, transparent); border: 1px solid var(--vm-line); }

/* The plan mirrors a physical building: the north door is where it is, so the
   drawing must NOT flip when the page is RTL. Only the chrome mirrors. Same
   reasoning as floorplan-renderer.js and seating-renderer.js. */
.vm-scroll { direction: ltr; }
`;

export function renderVenueMapHtml({ event, maps = [], pins = [], booths = [], groups = [], embed = false, lang = 'en', from = null, mapId = null }) {
  const L = lang === 'ar' && event.arabic_enabled !== false ? 'ar' : 'en';
  const T = (s) => t(L, s);
  const primary = event.primary_color || '#624185';
  const accent  = event.accent_color  || '#FFA345';
  const bg      = event.bg_color      || '#ffffff';
  const surface = event.surface_color || '#f7f7fa';
  const text    = event.text_color    || '#1a1a1a';
  const font    = fontFor(L, event.font_family || 'Inter');
  const gfUrl   = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(font)}:wght@400;600;700;800&display=swap`;

  const css = (MAP_CSS + DECOR_CSS + PIN_CSS + ROUTE_CSS)
    .replace(/PRIMARY/g, primary).replace(/ACCENT/g, accent).replace(/BG/g, bg)
    .replace(/SURFACE/g, surface).replace(/TEXT/g, text).replace(/FONT/g, `'${font}', sans-serif`);

  // Precomputed on the server, exactly as seating-renderer.js precomputes its
  // decor markup: the glyph, the href and the route destinations all come from
  // the shared modules, so the browser never re-derives any of them.
  const glyph = {}, href = {};
  for (const p of pins) {
    glyph[p.id] = pinHtml(p);
    const h = pinHref(p.link);
    if (h) href[p.id] = h;
  }
  const dests = {}, aisles = {};
  for (const m of maps) {
    const mine = pins.filter(p => p.map_id === m.id);
    aisles[m.id] = aislesFrom(mine);
    dests[m.id] = destinationsOf(m, mine, {
      booths: booths.filter(b => b.hall_id === m.hall_id),
      groups: groups.filter(g => g.room_id === m.seating_room_id),
    });
  }

  const STR = {
    empty: T('No venue map has been published yet.'),
    directions: T('Directions'),
    from: T('Starting from'),
    to: T('Going to'),
    pick: T('Choose a place'),
    show: T('Show me the way'),
    close: T('Close'),
    open: T('Open'),
    away: T('away'),
    walk: T('about {n} min walk'),
    under: T('under a minute'),
    noRoute: T('No walking route has been drawn between those two places yet.'),
    noNet: T('Walking directions are not set up for this map yet.'),
    clear: T('Clear'),
    routeTo: T('Route to'),
    here: T('You are here'),
  };

  return `<!DOCTYPE html>
<html lang="${escAttr(L)}" dir="${dirFor(L)}">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${esc(T('Venue map'))} — ${esc(event.title || '')}</title>
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link href="${escAttr(gfUrl)}" rel="stylesheet" />
<style>${css}</style>
${embed ? `<style>html, body { background: transparent !important; } .vm-wrap { padding: 0; }</style>` : ''}
</head>
<body>
<div class="vm-wrap" id="vm-wrap"></div>
<div class="vm-sheet-bg" id="vm-sheet-bg"><div class="vm-sheet" id="vm-sheet"></div></div>

<script src="/plan-pinch.js"></script>
<script type="module">
import { buildGraph, route, metres, eta, routeSvg } from '/wayfind.js';

var MAPS   = ${scriptJson(maps)};
var PINS   = ${scriptJson(pins)};
var GLYPH  = ${scriptJson(glyph)};   // pin id -> its markup, built by seat-decor.js
var HREF   = ${scriptJson(href)};    // pin id -> where tapping it goes
var DESTS  = ${scriptJson(dests)};   // map id -> everything a route may end at
var AISLES = ${scriptJson(aisles)};  // map id -> the corridors, never drawn
var S      = ${scriptJson(STR)};
var FROM   = ${scriptJson(from)};    // ?from=<id> — the QR by the door, or a kiosk
var mapId  = ${scriptJson(mapId)};

if (!MAPS.filter(function(m){ return m.id === mapId; })[0]) mapId = MAPS.length ? MAPS[0].id : null;

var zoom = 1, answer = null, sheet = null;
// One graph per map, built once. Rebuilding it per route would re-split every
// corridor on every tap.
var GRAPHS = {};

function qs(s, r){ return (r||document).querySelector(s); }
function e(s){ return String(s==null?'':s).replace(/[&<>"]/g, function(c){ return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]; }); }
function cur(){ return MAPS.filter(function(m){ return m.id === mapId; })[0] || null; }
function destsOf(id){ return DESTS[id] || []; }
function destById(id, d){ return destsOf(id).filter(function(x){ return x.id === d; })[0] || null; }

function graphOf(m){
  if (!GRAPHS[m.id]) GRAPHS[m.id] = buildGraph(AISLES[m.id] || [], Number(m.plan_aspect) || 1.5);
  return GRAPHS[m.id];
}

function pinBox(p){
  var g = p.geometry || {};
  if (!g || g.points) return '';                 // a corridor draws nothing
  var link = HREF[p.id];
  var style = 'left:' + (+g.x||0) + '%;top:' + (+g.y||0) + '%;width:' + (+g.w||0) + '%;height:' + (+g.h||0) + '%;'
    + (g.rot ? 'transform:rotate(' + (+g.rot) + 'deg);--rot:' + (+g.rot) + 'deg;' : '')
    + (p.color ? 'color:' + e(String(p.color).replace(/[^#\\w(),.% -]/g, '')) + ';' : '');
  var body = GLYPH[p.id] || '';
  var label = p.text ? ' aria-label="' + e(p.text) + '"' : '';
  return link
    ? '<a class="sp-decor vm-pin vm-link" href="' + e(link) + '" style="' + style + '"' + label + '>' + body + '</a>'
    : '<div class="sp-decor vm-pin" style="' + style + '"' + label + '>' + body + '</div>';
}

function humanDistance(m, len){
  var d = metres(len, m.plan_width_m);
  if (d == null) return '';
  var secs = eta(d);
  var mins = Math.round(secs / 60);
  var walk = mins < 1 ? S.under : S.walk.replace('{n}', mins);
  return Math.round(d) + ' m ' + S.away + ' · ' + walk;
}

function render(){
  var wrap = qs('#vm-wrap');
  var m = cur();
  if (!m) { wrap.innerHTML = '<div class="vm-empty">' + e(S.empty) + '</div>'; return; }

  var mine = PINS.filter(function(p){ return p.map_id === m.id; });
  var svg = answer && answer.map === m.id ? routeSvg(answer.points) : '';

  wrap.innerHTML =
    (answer && answer.map === m.id
      ? '<div class="vm-answer' + (answer.points ? '' : ' vm-nope') + '">' +
          (answer.points
            ? '<span>' + e(S.routeTo) + ' <b>' + e(answer.toLabel) + '</b></span><span>' + e(answer.meta) + '</span>'
            : '<span>' + e(answer.meta) + '</span>') +
          '<button class="vm-clear" data-clear="1">' + e(S.clear) + '</button>' +
        '</div>'
      : '') +
    '<div class="vm-bar">' +
      (MAPS.length > 1 ? MAPS.map(function(x){
        return '<button class="vm-map' + (x.id===m.id?' on':'') + '" data-map="' + e(x.id) + '">' + e(x.name) + '</button>';
      }).join('') : '') +
      '<div class="vm-tools">' +
        (destsOf(m.id).length ? '<button class="vm-go" data-go="1">' + e(S.directions) + '</button>' : '') +
        '<button data-zoom="-1">\\u2212</button><button data-zoom="1">+</button>' +
      '</div>' +
    '</div>' +
    // vm-bare is the map's "the venue's own drawing already shows the doors"
    // switch. Unlike the seating plan's, the pins stay: the glyph goes, the
    // link does not.
    '<div class="vm-scroll"><div class="vm-canvas' + (m.hide_layout ? ' vm-bare' : '') + '" id="vm-canvas" style="' +
      'aspect-ratio:' + (Number(m.plan_aspect) || 1.5) + ';' +
      (m.plan_image_url ? 'background-image:url(' + e(String(m.plan_image_url).replace(/[()]/g,'')) + ');' : '') +
    '">' + mine.map(pinBox).join('') + svg + '</div></div>';

  if (window.EvPlanFit) window.EvPlanFit(qs('.vm-scroll'), qs('#vm-canvas'), m.plan_aspect, zoom);
  if (window.EvPlanPinch) {
    window.EvPlanPinch(qs('.vm-scroll'), qs('#vm-canvas'), {
      min: 1, max: 4, get: function(){ return zoom; }, set: function(z){ zoom = z; render(); },
    });
  }
}

function optionList(list, sel){
  return list.map(function(d){
    return '<option value="' + e(d.id) + '"' + (d.id === sel ? ' selected' : '') + '>' +
      e(d.label + (d.sub ? ' — ' + d.sub : '')) + '</option>';
  }).join('');
}

function openSheet(toId){
  var m = cur();
  if (!m) return;
  var list = destsOf(m.id);
  sheet = { to: toId || (list[0] && list[0].id) || '', from: FROM || '' };
  var body = qs('#vm-sheet');
  body.innerHTML =
    '<h3>' + e(S.directions) + '</h3>' +
    '<div class="vm-sub">' + e(m.name) + '</div>' +
    '<label>' + e(S.from) + '</label>' +
    '<select id="vm-from"><option value="">' + e(S.pick) + '</option>' + optionList(list, sheet.from) + '</select>' +
    '<label>' + e(S.to) + '</label>' +
    '<select id="vm-to">' + optionList(list, sheet.to) + '</select>' +
    '<div class="vm-actions">' +
      '<button data-close="1">' + e(S.close) + '</button>' +
      '<button class="vm-primary" data-find="1">' + e(S.show) + '</button>' +
    '</div>';
  qs('#vm-sheet-bg').classList.add('on');
}

function closeSheet(){ qs('#vm-sheet-bg').classList.remove('on'); }

function find(){
  var m = cur();
  var a = destById(m.id, qs('#vm-from').value);
  var b = destById(m.id, qs('#vm-to').value);
  if (!a || !b) return;
  var g = graphOf(m);
  // No corridors drawn at all is a different answer from "those two do not
  // connect", and saying so is the difference between a bug report and an
  // organizer who knows what to draw.
  var r = g.edges.length ? route(g, a, b) : null;
  answer = r
    ? { map: m.id, points: r.points, toLabel: b.label, meta: humanDistance(m, r.len) }
    : { map: m.id, points: null, meta: g.edges.length ? S.noRoute : S.noNet };
  closeSheet();
  render();
}

document.addEventListener('click', function(ev){
  var t = ev.target;
  var pick = t.closest('[data-map]');
  if (pick) { mapId = pick.dataset.map; answer = null; return render(); }
  var z = t.closest('[data-zoom]');
  if (z) { zoom = Math.min(4, Math.max(1, zoom + (+z.dataset.zoom) * 0.25)); return render(); }
  if (t.closest('[data-go]')) return openSheet(null);
  if (t.closest('[data-clear]')) { answer = null; return render(); }
  if (t.closest('[data-close]') || t.id === 'vm-sheet-bg') return closeSheet();
  if (t.closest('[data-find]')) return find();
});

render();
// A ?from= link is a QR taped by a door or a kiosk frozen on one spot. Opening
// straight into the picker with the start already filled is the whole value of
// it: the visitor answers one question instead of two.
if (FROM && cur() && destById(cur().id, FROM)) openSheet(null);
</script>
</body>
</html>`;
}
