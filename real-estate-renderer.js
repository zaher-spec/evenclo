// real-estate-renderer.js
// The public 3D property explorer at /explore on an event subdomain. Pure
// function, same branding contract as exhibit-renderer.js / form-renderer.js
// (primary/accent/bg/surface/text/font off the event row), client JS in a
// template literal. The page-editor's real_estate_explorer section embeds this
// same renderer via ?embed=1 — never fork them.
//
// Flow: load the entry scene's GLB -> pins for its hotspots -> click a pin ->
// swap to that scene (camera flies, model loads if it has its own) -> the unit
// list narrows to whatever the pin's filter said -> pick a unit -> its panel ->
// "Reserve" -> /register?unit=<id>.
//
// ONE WEBGL CONTEXT FOR THE WHOLE VISIT. Navigating a compound is a dozen
// scene changes, and a page load per tower would tear down and rebuild the
// renderer every time — browsers hand out about sixteen contexts before they
// start killing the oldest. So the whole graph ships in the first payload
// (it is rows of JSON; only the GLBs are big), scenes swap client-side, and
// history.pushState keeps Back working and every scene linkable.
//
// The rules about what a scene SHOWS live in estate-model.js, which the server
// imports and the browser pulls as /estate-model.js — one file, so the panel
// rendered here server-side and the panel re-rendered after a click cannot
// drift apart.

import { scriptJson } from './script-json.js';
import { t, dirFor, fontFor } from './i18n.js';
import { THREE_VERSION } from './estate-scene.js';
import { entryScene, sceneBySlug, unitsFor, renderPanel, formatPrice } from './estate-model.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const escAttr = esc;

const EXPLORE_CSS = `
:root {
  --exp-primary: PRIMARY;
  --exp-accent:  ACCENT;
  --exp-bg:      BG;
  --exp-surface: SURFACE;
  --exp-text:    TEXT;
  --exp-muted:   color-mix(in srgb, TEXT 55%, transparent);
  --exp-line:    color-mix(in srgb, TEXT 14%, transparent);
}
* { box-sizing: border-box; }
/* The hidden attribute's display:none comes from the user-agent stylesheet, so
   any author-level display declaration beats it. .exp-loading, .exp-tools and
   .exp-cut are all display:flex and all toggled through el.hidden — without
   this they stay on screen forever, and the loading overlay in particular ends
   up parked over a model that loaded perfectly well. */
[hidden] { display: none !important; }
html, body { margin: 0; padding: 0; background: var(--exp-bg); color: var(--exp-text); font-family: FONT; height: 100%; }
.exp-wrap { display: grid; grid-template-columns: 1fr 360px; height: 100vh; min-height: 480px; }
.exp-stage { position: relative; overflow: hidden; background: #0e1214; }
.exp-stage canvas { display: block; width: 100%; height: 100%; touch-action: none; }
.exp-head { position: absolute; inset-block-start: 0; inset-inline: 0; z-index: 5; padding: 14px 18px; display: flex; align-items: center; gap: 10px; background: linear-gradient(to bottom, rgba(0,0,0,.45), transparent); pointer-events: none; }
.exp-head img { max-height: 28px; }
.exp-crumbs { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; pointer-events: auto; font-size: 13px; font-weight: 600; color: #fff; text-shadow: 0 1px 4px rgba(0,0,0,.5); }
.exp-crumbs button { background: none; border: none; color: inherit; font: inherit; cursor: pointer; padding: 0; text-decoration: underline; }
.exp-crumbs span[aria-current] { opacity: .75; text-decoration: none; }
.exp-tools { position: absolute; inset-block-end: 0; inset-inline: 0; z-index: 5; padding: 14px 18px; display: flex; align-items: center; gap: 10px; flex-wrap: wrap; background: linear-gradient(to top, rgba(0,0,0,.5), transparent); }
.exp-stops { display: flex; gap: 6px; flex-wrap: wrap; }
.exp-stops button { background: rgba(255,255,255,.12); color: #fff; border: 1px solid rgba(255,255,255,.22); border-radius: 999px; padding: 6px 12px; font: 600 12px/1 inherit; cursor: pointer; }
.exp-stops button.on { background: var(--exp-accent); color: #1a1a1a; border-color: transparent; }
.exp-cut { display: flex; align-items: center; gap: 8px; color: #fff; font-size: 12px; margin-inline-start: auto; }
.exp-cut input { width: 130px; }
/* Pins are placed from projected pixel coordinates via the physical left/top
   properties, which never mirror. The 3D scene must not flip in Arabic. */
.exp-stage { direction: ltr; }
.evc-est-pin { background: var(--exp-accent); color: #1a1a1a; border: 2px solid #fff; border-radius: 999px; padding: 5px 11px; font: 800 12px/1 sans-serif; cursor: pointer; box-shadow: 0 2px 10px rgba(0,0,0,.4); white-space: nowrap; }
.evc-est-pin:hover { transform: translate(-50%,-50%) scale(1.06); }
.exp-side { background: var(--exp-surface); overflow-y: auto; padding: 22px; direction: inherit; }
.exp-title { font-size: 15px; font-weight: 800; margin-bottom: 12px; }
.exp-panel h3 { font-size: 19px; font-weight: 800; margin: 0 0 6px; }
.exp-panel p { margin: 0 0 10px; font-size: 13.5px; color: var(--exp-muted); }
.exp-panel .exp-price { font-size: 21px; font-weight: 800; color: var(--exp-text); margin-bottom: 10px; }
.exp-specs, .exp-payment { width: 100%; border-collapse: collapse; margin-bottom: 14px; font-size: 13px; }
.exp-specs th, .exp-payment th { text-align: start; font-weight: 600; color: var(--exp-muted); padding: 5px 0; border-bottom: 1px solid var(--exp-line); }
.exp-specs td, .exp-payment td { text-align: end; padding: 5px 0; border-bottom: 1px solid var(--exp-line); }
.exp-features { margin: 0 0 14px; padding-inline-start: 18px; font-size: 13px; }
.exp-cta { display: block; text-align: center; background: var(--exp-primary); color: #fff; border-radius: 10px; padding: 13px; font-size: 15px; font-weight: 700; text-decoration: none; margin-top: 6px; }
.exp-cta-off { background: color-mix(in srgb, var(--exp-muted) 25%, transparent); color: var(--exp-muted); }
.exp-units { width: 100%; border-collapse: collapse; font-size: 13px; margin-top: 16px; }
.exp-units caption { text-align: start; font-weight: 700; font-size: 12px; text-transform: uppercase; letter-spacing: .05em; color: var(--exp-muted); padding-bottom: 6px; }
.exp-units th { text-align: start; font-size: 11px; text-transform: uppercase; color: var(--exp-muted); font-weight: 700; padding: 4px 6px; }
.exp-units td { padding: 7px 6px; border-top: 1px solid var(--exp-line); }
.exp-units tr[data-unit] { cursor: pointer; }
.exp-units tr[data-unit]:hover td { background: color-mix(in srgb, var(--exp-text) 6%, transparent); }
.exp-units tr.on td { background: color-mix(in srgb, var(--exp-accent) 18%, transparent); }
.exp-dot { display: inline-block; width: 7px; height: 7px; border-radius: 50%; margin-inline-end: 6px; }
.exp-dot.available { background: #1f9d68; } .exp-dot.reserved { background: #e08a1e; } .exp-dot.sold { background: var(--exp-muted); }
.exp-units a { color: var(--exp-accent); font-weight: 700; text-decoration: none; }
.exp-muted { color: var(--exp-muted); }
.exp-loading { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; flex-direction: column; gap: 10px; color: rgba(255,255,255,.75); font-size: 14px; text-align: center; padding: 30px; }
.exp-bar { width: 180px; height: 3px; border-radius: 3px; background: rgba(255,255,255,.18); overflow: hidden; }
.exp-bar i { display: block; height: 100%; width: 0; background: var(--exp-accent); transition: width .2s; }
.exp-empty { display: flex; align-items: center; justify-content: center; height: 100%; color: var(--exp-muted); font-size: 14px; text-align: center; padding: 40px; }
@media (max-width: 900px) {
  .exp-wrap { grid-template-columns: 1fr; grid-template-rows: 56dvh auto; height: auto; }
  .exp-stage { position: sticky; top: 0; z-index: 2; }
}
`;

export function renderRealEstateHtml({ event, projects = [], preview = false, embed = false, lang = 'en', scene: wantScene = null }) {
  const L = lang === 'ar' && event.arabic_enabled !== false ? 'ar' : 'en';
  const T = (s) => t(L, s);
  const primary = event.primary_color || '#6c47ff';
  const accent  = event.accent_color  || '#ffa345';
  const bg      = event.bg_color      || '#0f0a1a';
  const surface = event.surface_color || '#1a1030';
  const text    = event.text_color    || '#ffffff';
  const font    = fontFor(L, event.font_family || 'Inter');
  const gfUrl   = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(font)}:wght@400;600;700;800&display=swap`;

  const css = EXPLORE_CSS
    .replace(/PRIMARY/g, primary).replace(/ACCENT/g, accent)
    .replace(/BG/g, bg).replace(/SURFACE/g, surface)
    .replace(/TEXT/g, text).replace('FONT', `'${font}', sans-serif`);

  const project = projects[0] || null;
  const scenes = (project && project.scenes) || [];
  const start = (project && (sceneBySlug(scenes, wantScene) || entryScene(scenes))) || null;

  // Strings are resolved here, once, into one object. The dictionary never
  // crosses into the browser — same rule floorplan-renderer.js follows.
  const STR = {
    reserve: T("I'm interested — Register"),
    reserveShort: T('Reserve'),
    reserved: T('Reserved'), sold: T('Sold'), available: T('Available'),
    units: T('Available units'), unit: T('Unit'), price: T('Price'),
    floor: T('Floor'), building: T('Building'),
    loading: T('Loading 3D model…'),
    overview: T('Overview'),
    noModel: T("This part of the compound doesn't have a 3D model yet."),
    no3d: T('3D is unavailable in this browser — the details below still apply.'),
  };

  // The first panel is rendered server-side so the page is readable before any
  // JavaScript runs, and stays readable if WebGL never starts.
  const firstPanel = start ? renderPanel(project.panel_template, start, null, project, STR) : '';
  const firstUnits = start ? unitsFor(start, project.units, null) : [];

  // Every available unit carries its own reserve link, in the table itself.
  // Selecting a row to see its panel is a JavaScript nicety; being able to
  // register interest is the point of the page, and it must survive without.
  const unitsTableHtml = (units) => !units.length ? '' : `<table class="exp-units">
      <caption>${esc(STR.units)}</caption>
      <thead><tr><th>${esc(STR.unit)}</th><th>${esc(STR.floor)}</th><th>${esc(STR.price)}</th><th></th></tr></thead>
      <tbody>${units.map(u => `<tr data-unit="${escAttr(u.id)}">
        <td><span class="exp-dot ${escAttr(u.status)}"></span>${esc(u.unit_code)}</td>
        <td>${esc(u.floor || '')}</td>
        <td>${esc(formatPrice(u, project.currency))}</td>
        <td>${u.status === 'available'
          ? `<a target="_top" href="/register?unit=${escAttr(u.id)}">${esc(T('Reserve'))}</a>`
          : `<span class="exp-muted">${esc(u.status === 'sold' ? STR.sold : STR.reserved)}</span>`}</td>
      </tr>`).join('')}</tbody>
    </table>`;

  const body = !project || !start
    ? `<div class="exp-empty">${esc(T('Nothing to explore here yet.'))}</div>`
    : `<div class="exp-wrap">
    <div class="exp-stage" id="exp-stage">
      <div class="exp-head">
        ${event.logo_url ? `<img src="${escAttr(event.logo_url)}" alt="${escAttr(event.title || '')}" />` : ''}
        <nav class="exp-crumbs" id="exp-crumbs"><span aria-current="page">${esc(start.name)}</span></nav>
      </div>
      <div class="exp-loading" id="exp-loading">${esc(STR.loading)}<span class="exp-bar"><i id="exp-bar"></i></span></div>
      <div class="exp-tools" id="exp-tools" hidden>
        <div class="exp-stops" id="exp-stops"></div>
        <label class="exp-cut" id="exp-cutwrap" hidden>${esc(T('Section'))}
          <input type="range" id="exp-cut" min="0" max="1" step="0.01" value="1" />
        </label>
      </div>
    </div>
    <div class="exp-side">
      <div class="exp-panel" id="exp-panel">${firstPanel}</div>
      <div id="exp-unitlist">${unitsTableHtml(firstUnits)}</div>
    </div>
  </div>`;

  // three.js is only pulled in when there is actually a model to show it.
  const anyModel = scenes.some(s => s.model_url);

  return `<!DOCTYPE html>
<html lang="${escAttr(L)}" dir="${dirFor(L)}">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${esc(T('Explore'))} ${esc(event.title || T('the compound'))}</title>
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link href="${escAttr(gfUrl)}" rel="stylesheet" />
${anyModel ? `<script type="importmap">
{"imports":{"three":"https://cdn.jsdelivr.net/npm/three@${THREE_VERSION}/build/three.module.js","three/addons/":"https://cdn.jsdelivr.net/npm/three@${THREE_VERSION}/examples/jsm/"}}
</script>` : ''}
<style>${css}</style>
${embed ? `<style>
  /* Embedded inside a page-builder section: the section gives the iframe a
     fixed height (a 3D viewport, unlike the form/apply sections, isn't
     content-driven) — just fill it, no second page chrome. */
  html, body { background: transparent !important; height: 100%; }
  .exp-wrap { height: 100% !important; min-height: 0; }
</style>` : ''}
</head>
<body>
${body}
${/* A plain script, not type="module" — same as floorplan-renderer.js. Every
     import below is dynamic and absolute, and the modules they pull in are
     modules themselves, so the import map still resolves three's bare
     specifiers for them. */''}
<script>
(async function(){
  var PROJECT = ${scriptJson(project)};
  var S       = ${scriptJson(STR)};   // resolved UI strings for this language
  var START   = ${scriptJson(start && start.id)};
  var PREVIEW = ${scriptJson(!!preview)};
  if (!PROJECT || !PROJECT.scenes || !PROJECT.scenes.length) return;

  var EM = await import('/estate-model.js');
  var qs = function(s){ return document.querySelector(s); };

  // The trail behind the visitor. The breadcrumb is history, not stored
  // parentage — which is what lets one "Type A" scene read correctly whether
  // it was reached from Tower 1 or Tower 6.
  var trail = [{ scene: EM.sceneBySlug(PROJECT.scenes, START), filter: null }];
  var selected = null;
  var view = null;      // the three.js explorer, or null when there is no WebGL
  var loadedUrl = null;

  function here(){ return trail[trail.length - 1]; }

  function renderCrumbs(){
    var el = qs('#exp-crumbs');
    if (!el) return;
    el.innerHTML = trail.map(function(step, i){
      var name = step.scene.name;
      return i === trail.length - 1
        ? '<span aria-current="page">' + EM.escapeHtml(name) + '</span>'
        : '<button type="button" data-crumb="' + i + '">' + EM.escapeHtml(name) + '</button><span>/</span>';
    }).join('');
    el.querySelectorAll('[data-crumb]').forEach(function(b){
      b.addEventListener('click', function(){
        trail = trail.slice(0, Number(b.dataset.crumb) + 1);
        selected = null;
        show(true);
      });
    });
  }

  function renderSide(){
    var step = here();
    var units = EM.unitsFor(step.scene, PROJECT.units, step.filter);
    qs('#exp-panel').innerHTML = EM.renderPanel(PROJECT.panel_template, step.scene, selected, PROJECT, S);

    var list = qs('#exp-unitlist');
    list.innerHTML = !units.length ? '' :
      '<table class="exp-units"><caption>' + EM.escapeHtml(S.units) + '</caption>' +
      '<thead><tr><th>' + EM.escapeHtml(S.unit) + '</th><th>' + EM.escapeHtml(S.floor) + '</th><th>' + EM.escapeHtml(S.price) + '</th><th></th></tr></thead><tbody>' +
      units.map(function(u){
        return '<tr data-unit="' + EM.escapeHtml(u.id) + '"' + (selected && selected.id === u.id ? ' class="on"' : '') + '>' +
          '<td><span class="exp-dot ' + EM.escapeHtml(u.status) + '"></span>' + EM.escapeHtml(u.unit_code) + '</td>' +
          '<td>' + EM.escapeHtml(u.floor || '') + '</td>' +
          '<td>' + EM.escapeHtml(EM.formatPrice(u, PROJECT.currency)) + '</td>' +
          '<td>' + (EM.isSellable(u)
            ? '<a target="_top" href="' + EM.escapeHtml(EM.reserveUrl(u)) + '">' + EM.escapeHtml(S.reserveShort) + '</a>'
            : '<span class="exp-muted">' + EM.escapeHtml(u.status === 'sold' ? S.sold : S.reserved) + '</span>') + '</td></tr>';
      }).join('') + '</tbody></table>';

    list.querySelectorAll('[data-unit]').forEach(function(tr){
      tr.addEventListener('click', function(){
        var id = tr.dataset.unit;
        selected = (selected && selected.id === id) ? null : units.filter(function(u){ return u.id === id; })[0] || null;
        renderSide();
      });
    });
  }

  function status(text, progress){
    var el = qs('#exp-loading'), bar = qs('#exp-bar');
    if (!el) return;
    el.hidden = progress === 1;
    if (progress === 1) return;
    el.firstChild.textContent = text;
    if (bar) bar.style.width = Math.max(0, progress * 100) + '%';
  }

  async function show(push){
    var step = here();
    renderCrumbs();
    renderSide();
    if (push !== false && !PREVIEW) {
      try { history.pushState({ s: step.scene.slug }, '', '?s=' + encodeURIComponent(step.scene.slug)); } catch (e) {}
    }
    if (!view) return;

    var url = EM.modelUrlFor(step.scene, loadedUrl);
    if (url && url !== loadedUrl) {
      if (!(await view.load(url, status))) return;
      loadedUrl = url;
    }
    view.setStops(step.scene.stops || []);
    view.setHotspots(step.scene.hotspots || []);
    renderStops(step.scene.stops || []);
    var cut = qs('#exp-cutwrap'), range = view.cutRange();
    cut.hidden = false;
    var input = qs('#exp-cut');
    input.min = range[0]; input.max = range[1]; input.step = (range[1] - range[0]) / 200;
    input.value = view.getCut();
    qs('#exp-tools').hidden = false;
  }

  function renderStops(stops){
    var el = qs('#exp-stops');
    el.innerHTML = stops.map(function(s, i){
      return '<button type="button" data-stop="' + i + '">' + EM.escapeHtml(s.label || (S.overview + ' ' + (i + 1))) + '</button>';
    }).join('');
    el.querySelectorAll('[data-stop]').forEach(function(b){
      b.addEventListener('click', function(){
        view.goTo(Number(b.dataset.stop));
        el.querySelectorAll('button').forEach(function(x){ x.classList.toggle('on', x === b); });
      });
    });
    var first = el.querySelector('button'); if (first) first.classList.add('on');
  }

  function go(hotspot){
    if (hotspot.unit_id) {
      // A pin on an individual apartment selects it rather than navigating —
      // there is nowhere further down to go.
      var step = here();
      var units = EM.unitsFor(step.scene, PROJECT.units, step.filter);
      selected = units.filter(function(u){ return u.id === hotspot.unit_id; })[0]
              || PROJECT.units.filter(function(u){ return u.id === hotspot.unit_id; })[0] || null;
      renderSide();
      return;
    }
    var next = EM.sceneBySlug(PROJECT.scenes, hotspot.target_scene_id);
    if (!next) return;
    trail.push({ scene: next, filter: hotspot.filter || null });
    selected = null;
    show();
  }

  window.addEventListener('popstate', function(){
    if (trail.length > 1) { trail.pop(); selected = null; show(false); }
  });

  // 2D is a complete product on its own here: the panel, the specs and the
  // unit list are already on the page, server-rendered. No WebGL, CDN down,
  // offline or blocked drops back to that rather than showing an apology.
  var stage = qs('#exp-stage');
  if (!stage) return;
  try {
    var ES = await import('/estate-scene.js');
    if (!ES.canRender() || !PROJECT.scenes.some(function(s){ return s.model_url; })) throw new Error('no 3d');
    var M = await ES.loadThree();
    var canvas = document.createElement('canvas');
    stage.insertBefore(canvas, stage.firstChild);
    view = ES.createExplorer(M, canvas, {
      onStatus: status,
      onHotspot: go,
      background: 0x0e1214,
    });
    qs('#exp-cut').addEventListener('input', function(e){ view.setCut(Number(e.target.value)); });
  } catch (e) {
    view = null;
    status(S.no3d, 0);
    var el = qs('#exp-loading'); if (el) { el.hidden = false; el.innerHTML = EM.escapeHtml(S.no3d); }
  }
  await show(false);
})();
</script>
</body>
</html>`;
}
