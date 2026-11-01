// seating-renderer.js
// The public seating plan, at /seating on an event subdomain.
// Mirrors floorplan-renderer.js deliberately: pure function, same branding
// contract (primary/accent/bg/surface/text/font off the event row), client JS
// built into a template literal, ?embed=1 for the section iframe. There is ONE
// seating renderer — never fork it.
//
// Two modes, decided by the event and applied by loadSeatingPlan (routes/
// seating.js), not here:
//   lookup — seats are numbers and a taken/free state, no names. ?t=<qr_code>
//            adds exactly one name: the holder's own, highlighted.
//   names  — an open seating board, every taken seat named. For galas where
//            the guests expect to read the list off the wall.
//
// Seat positions come from seat-layout.js, the same module seating.html loads in
// the browser, so the editor and this page cannot disagree about where seat 7 is.

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const escAttr = esc;
import { scriptJson } from './script-json.js';
import { t, dirFor, fontFor } from './i18n.js';
import { seatPositions, firstSeat, initialsOf, SEAT_CSS } from './seat-layout.js';
import { decorHtml, DECOR_CSS } from './seat-decor.js';

const PLAN_CSS = `
:root {
  --sp-primary: PRIMARY;
  --sp-accent:  ACCENT;
  --sp-bg:      BG;
  --sp-surface: SURFACE;
  --sp-text:    TEXT;
  --sp-muted:   color-mix(in srgb, TEXT 55%, transparent);
  --sp-line:    color-mix(in srgb, TEXT 16%, transparent);
  /* what SEAT_CSS and DECOR_CSS paint with — the event's own branding, so the
     furniture is the client's colours rather than ours. */
  --sp-chair-line:  color-mix(in srgb, TEXT 32%, transparent);
  --sp-chair-bg:    SURFACE;
  --sp-chair-taken: color-mix(in srgb, PRIMARY 70%, transparent);
  --sp-chair-hi:    ACCENT;
  --sp-av-bg:       PRIMARY;
  --sp-av-ring:     SURFACE;
  --sp-top-bg:      color-mix(in srgb, TEXT 6%, transparent);
  --sp-top-line:    color-mix(in srgb, TEXT 15%, transparent);
}
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: var(--sp-bg); color: var(--sp-text); font-family: FONT; }
.sp-wrap { padding: 18px; }
.sp-bar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 12px; }
.sp-room { border: 1px solid var(--sp-line); background: transparent; color: var(--sp-text); border-radius: 999px; padding: 7px 14px; font-size: 13px; font-weight: 700; cursor: pointer; font-family: inherit; }
.sp-room.on { background: var(--sp-primary); border-color: var(--sp-primary); color: #fff; }
.sp-tools { margin-inline-start: auto; display: flex; gap: 6px; align-items: center; }
.sp-find { border: 1px solid var(--sp-line); background: var(--sp-surface); color: var(--sp-text); border-radius: 8px; padding: 7px 11px; font-size: 13px; font-family: inherit; width: 190px; max-width: 44vw; }
.sp-tools button { width: 32px; height: 32px; border-radius: 8px; border: 1px solid var(--sp-line); background: var(--sp-surface); color: var(--sp-text); font-size: 17px; font-weight: 700; cursor: pointer; line-height: 1; }
.sp-you { background: color-mix(in srgb, var(--sp-accent) 18%, transparent); border: 1px solid var(--sp-accent); border-radius: 12px; padding: 12px 16px; margin-bottom: 12px; font-size: 14px; }
.sp-you b { font-weight: 800; }
.sp-scroll { overflow: auto; border: 1px solid var(--sp-line); border-radius: 14px; background: var(--sp-surface); -webkit-overflow-scrolling: touch; }
.sp-canvas { position: relative; aspect-ratio: 1.5; background-size: contain; background-position: center; background-repeat: no-repeat; }

/* A group is the table or the row; the dots inside it are its seats. Rotating
   the group rotates its seats with it, which is the whole reason seats have no
   position of their own. */
/* The group box is now only the furniture's footprint: the table top is drawn
   inside it (.sp-top) and the chairs sit around that, so a table reads as a
   table instead of as one big circle. A row draws no box at all. */
.sp-g { position: absolute; border: 1.5px solid transparent; border-radius: 7px; cursor: pointer; }
.sp-g.round { border-radius: 50%; }
.sp-g-label { position: absolute; inset-block-start: 50%; inset-inline-start: 50%; transform: translate(-50%, -50%) rotate(calc(-1 * var(--rot, 0deg))); font-size: 11px; font-weight: 800; white-space: nowrap; pointer-events: none; color: var(--sp-muted); }
.sp-g.row .sp-g-label { inset-block-start: -16px; inset-inline-start: 0; transform: none; }
.sp-g.has-you, .sp-g.has-hit { border-color: var(--sp-accent); }

.sp-legend { display: flex; gap: 16px; flex-wrap: wrap; margin-top: 12px; font-size: 12px; color: var(--sp-muted); }
.sp-legend span::before { content: ''; display: inline-block; width: 10px; height: 10px; border-radius: 50%; margin-inline-end: 6px; vertical-align: -1px; border: 1px solid var(--sp-line); }
.sp-legend .l-free::before  { background: var(--sp-surface); }
.sp-legend .l-taken::before { background: color-mix(in srgb, var(--sp-primary) 55%, transparent); border-color: var(--sp-primary); }
.sp-legend .l-you::before   { background: var(--sp-accent); border-color: var(--sp-accent); }
.sp-loose { margin-top: 14px; }
.sp-loose h4 { font-size: 12px; text-transform: uppercase; letter-spacing: .05em; color: var(--sp-muted); margin: 0 0 8px; }
.sp-loose-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(84px, 1fr)); gap: 8px; }
.sp-chip { border: 1px solid var(--sp-line); background: var(--sp-surface); color: var(--sp-text); border-radius: 9px; padding: 10px 6px; font-size: 13px; font-weight: 700; cursor: pointer; font-family: inherit; }
.sp-empty { padding: 48px 20px; text-align: center; color: var(--sp-muted); font-size: 14px; }

.sp-panel-bg { position: fixed; inset: 0; background: rgba(0,0,0,.55); display: none; align-items: center; justify-content: center; z-index: 20; padding: 18px; }
.sp-panel-bg.on { display: flex; }
.sp-panel { position: relative; background: var(--sp-surface); border-radius: 16px; width: 100%; max-width: 420px; max-height: 88vh; overflow-y: auto; padding: 22px 24px 24px; }
.sp-panel h3 { font-size: 20px; font-weight: 800; margin: 0 0 4px; }
.sp-panel .sp-sub { color: var(--sp-muted); font-size: 13px; margin-bottom: 14px; }
.sp-list { display: flex; flex-direction: column; gap: 6px; }
.sp-li { display: flex; align-items: center; gap: 10px; font-size: 13.5px; padding: 7px 10px; border: 1px solid var(--sp-line); border-radius: 9px; }
.sp-li.mine { border-color: var(--sp-accent); background: color-mix(in srgb, var(--sp-accent) 14%, transparent); font-weight: 700; }
.sp-li b { font-weight: 800; min-width: 42px; }
.sp-li span { color: var(--sp-muted); }
.sp-close { position: absolute; inset-block-start: 10px; inset-inline-end: 14px; background: none; border: none; font-size: 24px; color: var(--sp-muted); cursor: pointer; line-height: 1; }

/* The plan mirrors a physical room: table 12 is where it is in the building, so
   the drawing must NOT flip when the page is RTL. Only the surrounding chrome
   mirrors. Same reasoning as floorplan-renderer.js. */
.sp-scroll { direction: ltr; }
`;

export function renderSeatingPlanHtml({ event, rooms = [], groups = [], seats = [], decor = [], mode = 'lookup', viewer = null, embed = false, lang = 'en' }) {
  // dir does not inherit across an iframe boundary, so an embedded plan has to be
  // told the language explicitly — the host page appends &lang= to its src.
  const L = lang === 'ar' && event.arabic_enabled !== false ? 'ar' : 'en';
  const T = (s) => t(L, s);
  const primary = event.primary_color || '#624185';
  const accent  = event.accent_color  || '#FFA345';
  const bg      = event.bg_color      || '#ffffff';
  const surface = event.surface_color || '#f7f7fa';
  const text    = event.text_color    || '#1a1a1a';
  const font    = fontFor(L, event.font_family || 'Inter');
  const gfUrl   = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(font)}:wght@400;600;700;800&display=swap`;

  // The UI is built by client-side string concatenation, so strings are resolved
  // here and handed over as one object. Only resolved strings cross to the
  // browser, never the dictionary.
  const STR = {
    empty: T('No seating has been laid out yet.'),
    // 'Vacant'/'Occupied' rather than the existing 'Free'/'Taken', which the
    // dictionary already reads as "no charge" and "fully booked" — both wrong
    // for one chair.
    free: T('Vacant'), taken: T('Occupied'), you: T('Your seat'),
    loose: T('Not placed on the plan'),
    seat: T('Seat'), available: T('Available'), reserved: T('Reserved for'),
    find: T('Find a name'), noHit: T('No match'),
    yourSeatIs: T('Your seat is'), close: T('Close'),
  };

  const css = PLAN_CSS
    .replace(/PRIMARY/g, primary).replace(/ACCENT/g, accent)
    .replace(/BG/g, bg).replace(/SURFACE/g, surface)
    .replace(/TEXT/g, text).replace('FONT', `'${font}', sans-serif`)
    // Appended after the token substitution so the shared sheets can never be
    // rewritten by it — they speak in var() and know nothing about branding.
    + SEAT_CSS + DECOR_CSS;

  // Seat coordinates and decor markup are computed once, here, rather than
  // shipping seat-layout.js and seat-decor.js to the browser as well.
  //
  // The aspect is the group box's real width/height in pixels: x% and y% are
  // measured against different edges, so a bend expressed only in x% would look
  // flat in a wide box. Only a curved row uses it.
  const aspectOf = (rooms.filter(r => r).reduce((m, r) => (m[r.id] = Number(r.plan_aspect) || 1.5, m), {}));
  const layouts = {};
  for (const g of groups) {
    const geo = g.geometry || {};
    const boxAspect = geo.w && geo.h ? (geo.w * (aspectOf[g.room_id] || 1.5)) / geo.h : 1;
    layouts[g.id] = seatPositions(g.kind, g.seat_count, g.style, boxAspect);
  }
  const decorMarkup = {};
  for (const d of decor) decorMarkup[d.id] = decorHtml(d);

  // The face above the chair is built here too, so initialsOf() has one caller
  // per renderer rather than a hand-copied version living in the client string.
  const seatRows = seats.map(s => ({
    ...s,
    av: s.photo ? `<u class="sp-av"><img src="${escAttr(s.photo)}" alt="" /></u>`
      : s.name ? `<u class="sp-av">${esc(initialsOf(s.name))}</u>` : '',
  }));

  return `<!DOCTYPE html>
<html lang="${escAttr(L)}" dir="${dirFor(L)}">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${esc(T('Seating plan'))} — ${esc(event.title || '')}</title>
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link href="${escAttr(gfUrl)}" rel="stylesheet" />
<style>${css}</style>
${embed ? `<style>html, body { background: transparent !important; } .sp-wrap { padding: 0; }</style>` : ''}
</head>
<body>
<div class="sp-wrap" id="sp-wrap"></div>
<div class="sp-panel-bg" id="sp-panel-bg"><div class="sp-panel" id="sp-panel"></div></div>

<script src="/plan-pinch.js"></script>
<script>
(function(){
  var ROOMS  = ${scriptJson(rooms)};
  var GROUPS = ${scriptJson(groups)};
  var SEATS  = ${scriptJson(seatRows)};
  var DECOR  = ${scriptJson(decor)};
  var DHTML  = ${scriptJson(decorMarkup)};  // decor id -> its glyph, built by seat-decor.js
  var POS    = ${scriptJson(layouts)};   // group id -> [{x,y,a}] in % of the group box
  var MODE   = ${scriptJson(mode)};      // 'lookup' | 'names'
  var VIEWER = ${scriptJson(viewer)};    // { name } when a personal link was used
  var S      = ${scriptJson(STR)};
  var room   = ROOMS.length ? ROOMS[0].id : null;
  var zoom   = 1, find = '';

  function qs(s, r){ return (r||document).querySelector(s); }
  function esc(s){ return String(s==null?'':s).replace(/[&<>"]/g, function(c){ return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]; }); }
  function seatsOf(gid){ return SEATS.filter(function(s){ return s.group_id === gid; }); }
  function seatAt(gid, n){ return SEATS.filter(function(s){ return s.group_id === gid && s.seat_no === n; })[0] || null; }
  // Seat numbers are absolute since 080: row S used twice runs S1..S20 then
  // S21..S40, so the number on the chair is seat_start + index, never index + 1.
  function firstOf(g){ var n = parseInt(g.seat_start || 1, 10); return n >= 1 ? n : 1; }
  function isHit(s){ return !!(find && s && s.name && s.name.toLowerCase().indexOf(find) >= 0); }

  // The room that holds the viewer's own seat is the one worth opening on, not
  // whichever room happens to sort first.
  (function(){
    var mine = SEATS.filter(function(s){ return s.you; })[0];
    if (!mine) return;
    var g = GROUPS.filter(function(x){ return x.id === mine.group_id; })[0];
    if (g) room = g.room_id;
  })();

  function render(){
    var wrap = qs('#sp-wrap');
    if (!GROUPS.length) { wrap.innerHTML = '<div class="sp-empty">' + esc(S.empty) + '</div>'; return; }
    var r = ROOMS.filter(function(x){ return x.id === room; })[0] || ROOMS[0] || {};
    var mine  = GROUPS.filter(function(g){ return g.room_id === r.id; });
    var placed = mine.filter(function(g){ return g.geometry && g.geometry.w; });
    var loose  = mine.filter(function(g){ return !(g.geometry && g.geometry.w); });
    var you = SEATS.filter(function(s){ return s.you; })[0];
    var yg = you ? GROUPS.filter(function(g){ return g.id === you.group_id; })[0] : null;

    wrap.innerHTML =
      (you && yg ? '<div class="sp-you">' + esc(S.yourSeatIs) + ' <b>' + esc(yg.label + you.seat_no) + '</b>' +
        ' — ' + esc(yg.label) + ', ' + esc(S.seat) + ' ' + you.seat_no + '</div>' : '') +
      '<div class="sp-bar">' +
        (ROOMS.length > 1 ? ROOMS.map(function(x){
          return '<button class="sp-room' + (x.id===r.id?' on':'') + '" data-room="' + esc(x.id) + '">' + esc(x.name) + '</button>';
        }).join('') : '') +
        '<div class="sp-tools">' +
          (MODE === 'names' ? '<input class="sp-find" id="sp-find" type="search" placeholder="' + esc(S.find) + '" value="' + esc(find) + '" />' : '') +
          '<button data-zoom="-1">\\u2212</button><button data-zoom="1">+</button>' +
        '</div>' +
      '</div>' +
      // sp-bare is the room's "our own drawing already shows the rows" switch:
      // the boxes, labels, decor and empty chairs go, the people stay.
      '<div class="sp-scroll"><div class="sp-canvas' + (r.hide_layout ? ' sp-bare' : '') + '" id="sp-canvas" style="' +
        'aspect-ratio:' + (Number(r.plan_aspect) || 1.5) + ';' +
        (r.plan_image_url ? 'background-image:url(' + esc(r.plan_image_url).replace(/[()]/g,'') + ');' : '') +
      '">' +
        DECOR.filter(function(d){ return d.room_id === r.id; }).map(decorBox).join('') +
        placed.map(groupHtml).join('') +
      '</div></div>' +
      '<div class="sp-legend"><span class="l-free">' + esc(S.free) + '</span><span class="l-taken">' + esc(S.taken) + '</span>' +
        (you || find ? '<span class="l-you">' + esc(you ? S.you : S.find) + '</span>' : '') + '</div>' +
      (loose.length ? '<div class="sp-loose"><h4>' + esc(S.loose) + '</h4><div class="sp-loose-grid">' +
        loose.map(function(g){ return '<button class="sp-chip" data-g="' + esc(g.id) + '">' + esc(g.label) + '</button>'; }).join('') +
      '</div></div>' : '');

    var f = qs('#sp-find');
    if (f) f.addEventListener('input', function(e){
      find = e.target.value.trim().toLowerCase();
      // Re-render rather than patch: the whole plan's highlight state depends on
      // this one string, and a room is a few dozen boxes.
      var at = e.target.selectionStart; render();
      var g2 = qs('#sp-find'); if (g2) { g2.focus(); try { g2.setSelectionRange(at, at); } catch (_) {} }
    });

    // Re-bound on every render because render() replaces the whole wrap, so the
    // scroll box and the canvas are new elements each time — the old listeners
    // go with the old nodes.
    if (window.EvPlanFit) window.EvPlanFit(qs('.sp-scroll'), qs('#sp-canvas'), r.plan_aspect, zoom);
    if (window.EvPlanPinch) {
      window.EvPlanPinch(qs('.sp-scroll'), qs('#sp-canvas'), {
        min: 1, max: 4,
        get: function(){ return zoom; },
        set: function(z){ zoom = z; render(); },
      });
    }
  }

  function decorBox(d){
    var geo = d.geometry || {};
    return '<div class="sp-decor" style="left:' + geo.x + '%;top:' + geo.y + '%;' +
      'width:' + geo.w + '%;height:' + geo.h + '%;' +
      (d.color ? 'color:' + esc(String(d.color).replace(/[^#\\w(),.% -]/g, '')) + ';' : '') +
      (geo.rot ? 'transform:rotate(' + geo.rot + 'deg);' : '') + '">' +
      (DHTML[d.id] || '') + '</div>';
  }

  function groupHtml(g){
    var geo = g.geometry, pos = POS[g.id] || [], first = firstOf(g);
    var taken = seatsOf(g.id);
    var hasYou = taken.some(function(s){ return s.you; });
    var hasHit = taken.some(isHit);
    var size = g.style && g.style.seatSize ? g.style.seatSize : 0;
    return '<div class="sp-g ' + esc(g.kind === 'row' ? 'row' : 'round') +
        (hasYou ? ' has-you' : '') + (hasHit ? ' has-hit' : '') + '" data-g="' + esc(g.id) + '"' +
      ' title="' + esc(g.label + (g.category ? ' — ' + g.category : '')) + '"' +
      ' style="left:' + geo.x + '%;top:' + geo.y + '%;width:' + geo.w + '%;height:' + geo.h + '%;' +
        // --rot is what keeps a face upright while its chair turns with the table.
        '--rot:' + (geo.rot || 0) + 'deg;' + (size ? '--seat:' + size + 'px;' : '') +
        (geo.rot ? 'transform:rotate(' + geo.rot + 'deg);' : '') + '">' +
      '<span class="sp-top"></span>' +
      '<span class="sp-g-label">' + esc(g.label) + '</span>' +
      pos.map(function(p, i){
        var n = first + i;
        var s = seatAt(g.id, n);
        var cls = s ? (s.you ? 'taken you' : isHit(s) ? 'taken hit' : 'taken') : '';
        // A name in the tooltip only if we were allowed to know it at all -- and
        // a face on the chair on exactly the same terms (routes/seating.js).
        var tip = g.label + n + (s && s.name ? ' — ' + s.name : '');
        return '<i class="sp-seat ' + cls + '" style="left:' + p.x + '%;top:' + p.y + '%;--a:' + (p.a || 0) + 'deg;"' +
          ' title="' + esc(tip) + '"><b class="sp-chair"></b>' + ((s && s.av) || '') + '</i>';
      }).join('') +
    '</div>';
  }

  function openGroup(id){
    var g = GROUPS.filter(function(x){ return x.id === id; })[0];
    if (!g) return;
    var rows = '', first = firstOf(g);
    for (var n = first; n < first + g.seat_count; n++) {
      var s = seatAt(g.id, n);
      rows += '<div class="sp-li' + (s && s.you ? ' mine' : '') + '"><b>' + esc(g.label + n) + '</b>' +
        (s ? (s.name ? esc(s.name) + (s.you ? ' — ' + esc(S.you) : '') : '<span>' + esc(S.taken) + '</span>')
           : '<span>' + esc(S.available) + '</span>') + '</div>';
    }
    qs('#sp-panel').innerHTML =
      '<button class="sp-close" data-close aria-label="' + esc(S.close) + '">\\u00d7</button>' +
      '<h3>' + esc(g.label) + '</h3>' +
      '<div class="sp-sub">' + esc(g.seat_count + ' ' + S.seat.toLowerCase()) +
        (g.category ? ' · ' + esc(S.reserved) + ' ' + esc(g.category) : '') + '</div>' +
      '<div class="sp-list">' + rows + '</div>';
    qs('#sp-panel-bg').classList.add('on');
    qs('[data-close]').addEventListener('click', close);
  }
  function close(){ qs('#sp-panel-bg').classList.remove('on'); }
  qs('#sp-panel-bg').addEventListener('click', function(e){ if (e.target.id === 'sp-panel-bg') close(); });

  qs('#sp-wrap').addEventListener('click', function(e){
    var t = e.target.closest ? e.target.closest('[data-g],[data-room],[data-zoom]') : null;
    if (!t) return;
    if (t.dataset.g) return openGroup(t.dataset.g);
    if (t.dataset.room) { room = t.dataset.room; return render(); }
    // ponytail: buttons only, no pinch — the scroll container already pans on
    // touch. Same ceiling as the floor plan.
    zoom = Math.min(4, Math.max(1, zoom + Number(t.dataset.zoom) * 0.5));
    render();
  });

  render();
})();
</script>
</body>
</html>`;
}
