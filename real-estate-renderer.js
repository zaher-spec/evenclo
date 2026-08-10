// real-estate-renderer.js
// The public 3D property explorer at /explore on an event subdomain. Pure
// function, same branding contract as exhibit-renderer.js / form-renderer.js,
// client JS in a template literal. The page-editor's real_estate_explorer
// section embeds this same renderer via ?embed=1 — never fork them.
//
// LAYOUT: the model is the page. The stage fills the viewport edge to edge and
// everything else floats on top of it — one back button, the breadcrumb, the
// stop chips, the section-cut slider, and the spec panel as a dismissible
// overlay. A property is bought by looking at it, so nothing gets to take a
// column away from the thing being looked at.
//
// THE PANEL IS COMPOSED IN THE PAGE EDITOR. It is an ordered list of blocks
// (title / price / specs / features / payment / units / reserve / text / html)
// set on the section, and every block reads the CURRENT selection. The section
// posts that config into this page on load; this page posts the selection back
// out, so a parent page can react to it too. Block rendering itself lives in
// estate-model.js, which the server imports and the browser pulls over
// express.static — one implementation, so the first panel and every later one
// cannot disagree.
//
// ONE WEBGL CONTEXT FOR THE WHOLE VISIT: the whole scene graph ships in the
// first payload (it is rows of JSON; only the GLBs are big), scenes swap
// client-side, and history.pushState keeps Back working and every scene
// linkable.

import { scriptJson } from './script-json.js';
import { t, dirFor, fontFor } from './i18n.js';
import { THREE_VERSION } from './estate-scene.js';
import { entryScene, sceneBySlug, unitsFor, renderPanelBody } from './estate-model.js';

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
  --exp-panel-w: 360px;
}
* { box-sizing: border-box; }
/* The hidden attribute's display:none comes from the user-agent stylesheet, so
   any author-level display declaration beats it. Nearly everything floating
   over the stage is display:flex and toggled through el.hidden — without this
   they never actually hide, and the loading overlay ends up parked on top of a
   model that loaded perfectly well. */
[hidden] { display: none !important; }
html, body { margin: 0; padding: 0; background: var(--exp-bg); color: var(--exp-text); font-family: FONT; height: 100%; overflow: hidden; }

/* ── the stage is the page ── */
.exp-stage { position: fixed; inset: 0; overflow: hidden; background: #0e1214; }
.exp-stage canvas { display: block; width: 100%; height: 100%; touch-action: none; }
/* Pins are placed from projected pixel coordinates through the physical
   left/top properties, which never mirror. The 3D scene must not flip in
   Arabic — only the furniture around it does. */
.exp-stage { direction: ltr; }

/* ── floating furniture ── */
.exp-top { position: absolute; inset-block-start: 0; inset-inline: 0; z-index: 6; padding: 14px 18px;
  display: flex; align-items: center; gap: 12px; direction: DIRVAL;
  background: linear-gradient(to bottom, rgba(0,0,0,.5), transparent); pointer-events: none; }
.exp-top > * { pointer-events: auto; }
.exp-back { display: inline-flex; align-items: center; gap: 7px; text-decoration: none;
  background: rgba(12,14,18,.62); backdrop-filter: blur(10px); color: #fff;
  border: 1px solid rgba(255,255,255,.16); border-radius: 999px; padding: 8px 15px;
  font-size: 13px; font-weight: 700; white-space: nowrap; }
.exp-back:hover { background: rgba(12,14,18,.85); }
.exp-back span { font-size: 15px; line-height: 1; }
.exp-crumbs { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font-size: 13px;
  font-weight: 600; color: #fff; text-shadow: 0 1px 5px rgba(0,0,0,.6); }
.exp-crumbs button { background: none; border: none; color: inherit; font: inherit; cursor: pointer;
  padding: 0; text-decoration: underline; text-underline-offset: 3px; }
.exp-crumbs .sep { opacity: .5 }
.exp-crumbs [aria-current] { opacity: .8 }
.exp-logo { max-height: 26px; }

.exp-bottom { position: absolute; inset-block-end: 0; inset-inline: 0; z-index: 6; padding: 16px 18px;
  display: flex; align-items: flex-end; gap: 12px; flex-wrap: wrap; direction: DIRVAL;
  background: linear-gradient(to top, rgba(0,0,0,.55), transparent); pointer-events: none; }
.exp-bottom > * { pointer-events: auto; }
.exp-stops { display: flex; gap: 7px; flex-wrap: wrap; }
.exp-stops button { background: rgba(12,14,18,.62); backdrop-filter: blur(10px); color: #fff;
  border: 1px solid rgba(255,255,255,.18); border-radius: 999px; padding: 7px 14px;
  font: 600 12.5px/1 inherit; cursor: pointer; }
.exp-stops button:hover { background: rgba(12,14,18,.85); }
.exp-stops button.on { background: var(--exp-accent); color: #1a1a1a; border-color: transparent; }
.exp-stops-list { flex-direction: column; align-items: flex-start; }
/* The bottom bar runs the width of the stage, so an open panel sits on top of
   whichever end it is pinned to — the slider on the right, the stop buttons on
   the left. Give the bar the panel's width back as padding while it is open. */
.exp-stage.panel-right .exp-bottom { padding-inline-end: calc(var(--exp-panel-w) + 30px); }
.exp-stage.panel-left  .exp-bottom { padding-inline-start: calc(var(--exp-panel-w) + 30px); }
.exp-stage.panel-left  .exp-top    { padding-inline-start: calc(var(--exp-panel-w) + 30px); }
.exp-cut { display: flex; align-items: center; gap: 9px; color: #fff; font-size: 12px; font-weight: 600;
  background: rgba(12,14,18,.62); backdrop-filter: blur(10px); border: 1px solid rgba(255,255,255,.16);
  border-radius: 999px; padding: 7px 15px; margin-inline-start: auto; }
.exp-cut input { width: 130px; accent-color: var(--exp-accent); }
.exp-note { color: rgba(255,255,255,.82); font-size: 12.5px; text-shadow: 0 1px 4px rgba(0,0,0,.6); flex-basis: 100%; }

/* ── the panel, floating over the model ── */
.exp-panel { position: absolute; z-index: 7; inset-block: 14px; inset-inline-end: 14px;
  width: var(--exp-panel-w); max-width: calc(100% - 28px); direction: DIRVAL;
  background: color-mix(in srgb, var(--exp-surface) 82%, transparent);
  backdrop-filter: blur(18px) saturate(1.3);
  border: 1px solid color-mix(in srgb, var(--exp-text) 12%, transparent);
  border-radius: 16px; box-shadow: 0 18px 50px rgba(0,0,0,.45);
  display: flex; flex-direction: column; overflow: hidden; }
.exp-panel-left { inset-inline-end: auto; inset-inline-start: 14px; }
.exp-panel-scroll { overflow-y: auto; padding: 20px; }
.exp-panel-close { position: absolute; inset-block-start: 8px; inset-inline-end: 10px; z-index: 2;
  background: none; border: none; font-size: 22px; line-height: 1; color: var(--exp-muted); cursor: pointer; }
.exp-open { position: absolute; z-index: 7; inset-block-end: 74px; inset-inline-end: 16px;
  background: var(--exp-primary); color: #fff; border: none; border-radius: 999px;
  padding: 11px 20px; font: 700 13.5px/1 inherit; cursor: pointer; box-shadow: 0 8px 24px rgba(0,0,0,.4); }

/* ── panel blocks ── */
.exp-block { margin-bottom: 18px; }
.exp-block:last-child { margin-bottom: 0; }
.exp-block-title { font-size: 11px; text-transform: uppercase; letter-spacing: .06em;
  color: var(--exp-muted); font-weight: 700; margin: 0 0 7px; }
.exp-title { font-size: 20px; font-weight: 800; margin: 0 0 4px; }
.exp-sub { font-size: 12.5px; color: var(--exp-muted); margin: 0 0 8px; }
.exp-desc { font-size: 13.5px; color: var(--exp-muted); margin: 0; line-height: 1.55; }
.exp-price { font-size: 23px; font-weight: 800; margin-bottom: 6px; }
.exp-status { display: inline-block; font-size: 10.5px; font-weight: 800; text-transform: uppercase;
  letter-spacing: .04em; padding: 3px 9px; border-radius: 999px; }
.exp-status.available { background: color-mix(in srgb, #1f9d68 22%, transparent); color: #1f9d68; }
.exp-status.reserved  { background: color-mix(in srgb, #e08a1e 22%, transparent); color: #e08a1e; }
.exp-status.sold      { background: color-mix(in srgb, var(--exp-muted) 28%, transparent); color: var(--exp-muted); }
.exp-specs, .exp-payment, .exp-units { width: 100%; border-collapse: collapse; font-size: 13px; }
.exp-specs th, .exp-payment th { text-align: start; font-weight: 600; color: var(--exp-muted); padding: 6px 0; border-bottom: 1px solid var(--exp-line); }
.exp-specs td, .exp-payment td { text-align: end; padding: 6px 0; border-bottom: 1px solid var(--exp-line); }
.exp-features { margin: 0; padding-inline-start: 18px; font-size: 13px; line-height: 1.7; }
.exp-cta { display: block; text-align: center; background: var(--exp-primary); color: #fff;
  border-radius: 10px; padding: 13px; font-size: 15px; font-weight: 700; text-decoration: none; }
.exp-cta-off { background: color-mix(in srgb, var(--exp-muted) 22%, transparent); color: var(--exp-muted); }
.exp-units td { padding: 8px 6px; border-top: 1px solid var(--exp-line); }
.exp-units tr[data-unit] { cursor: pointer; }
.exp-units tr:hover td { background: color-mix(in srgb, var(--exp-text) 7%, transparent); }
.exp-units tr.on td { background: color-mix(in srgb, var(--exp-accent) 20%, transparent); }
.exp-units a { color: var(--exp-accent); font-weight: 700; text-decoration: none; }
.exp-dot { display: inline-block; width: 7px; height: 7px; border-radius: 50%; margin-inline-end: 7px; }
.exp-dot.available { background: #1f9d68 } .exp-dot.reserved { background: #e08a1e } .exp-dot.sold { background: var(--exp-muted) }
.exp-muted { color: var(--exp-muted); }

/* ── hotspot pins ── */
.evc-est-pin { background: var(--exp-accent); color: #1a1a1a; border: 2px solid #fff; border-radius: 999px;
  padding: 6px 13px; font: 800 12px/1 sans-serif; cursor: pointer; white-space: nowrap;
  box-shadow: 0 3px 14px rgba(0,0,0,.45); transition: transform .12s; }
.evc-est-pin:hover { transform: translate(-50%,-50%) scale(1.07); }
.exp-pins-dot .evc-est-pin { padding: 0; width: 16px; height: 16px; font-size: 0; overflow: hidden; }

.exp-loading { position: absolute; inset: 0; z-index: 8; display: flex; align-items: center;
  justify-content: center; flex-direction: column; gap: 12px; color: rgba(255,255,255,.8);
  font-size: 14px; text-align: center; padding: 30px; background: #0e1214; }
.exp-bar { width: 190px; height: 3px; border-radius: 3px; background: rgba(255,255,255,.18); overflow: hidden; }
.exp-bar i { display: block; height: 100%; width: 0; background: var(--exp-accent); transition: width .2s; }
.exp-empty { position: fixed; inset: 0; display: flex; align-items: center; justify-content: center;
  color: var(--exp-muted); font-size: 14px; text-align: center; padding: 40px; }

@media (max-width: 820px) {
  /* A phone gets a bottom sheet: the model keeps the top of the screen, which
     is the half worth looking at. */
  .exp-panel { inset-block: auto 0; inset-inline: 0; width: auto; max-width: none;
    max-height: 58dvh; border-radius: 18px 18px 0 0; }
  .exp-bottom { inset-block-end: auto; inset-block-start: 58px; background: none; }
  /* The sheet spans the full width down here, so there is no side to dodge —
     the desktop padding would just squeeze the controls into a column. */
  .exp-stage.panel-right .exp-bottom,
  .exp-stage.panel-left .exp-bottom,
  .exp-stage.panel-left .exp-top { padding-inline: 18px; }
  .exp-cut { margin-inline-start: 0; }
  .exp-open { inset-block-end: 16px; inset-inline: 16px; }
}
`;

export function renderRealEstateHtml({ event, projects = [], preview = false, embed = false, lang = 'en', scene: wantScene = null }) {
  const L = lang === 'ar' && event.arabic_enabled !== false ? 'ar' : 'en';
  const T = (s) => t(L, s);
  const dir = dirFor(L);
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
    .replace(/TEXT/g, text).replace('FONT', `'${font}', sans-serif`)
    .replace(/DIRVAL/g, dir);

  const project = projects[0] || null;
  const scenes = (project && project.scenes) || [];
  const start = (project && (sceneBySlug(scenes, wantScene) || entryScene(scenes))) || null;

  // Strings resolved here, once, into one object — the dictionary never crosses
  // into the browser. Same rule floorplan-renderer.js follows.
  const STR = {
    reserve: T("I'm interested — Register"),
    reserveShort: T('Reserve'),
    reserved: T('Reserved'), sold: T('Sold'), available: T('Available'),
    units: T('Available units'), unit: T('Unit'), price: T('Price'),
    floor: T('Floor'), building: T('Building'),
    loading: T('Loading 3D model…'),
    overview: T('Overview'), section: T('Section'),
    details: T('Details'), close: T('Close'),
    back: T('Back to site'),
    no3d: T('3D is unavailable in this browser — the details below still apply.'),
  };

  // The first panel is rendered server-side, so the page is readable before any
  // JavaScript runs and stays readable if WebGL never starts.
  const firstUnits = start ? unitsFor(start, project.units, null) : [];
  const firstPanel = start
    ? renderPanelBody(null, { scene: start, unit: null, project, strings: STR, units: firstUnits })
    : '';

  const anyModel = scenes.some(s => s.model_url);
  // Standalone gets a way home; embedded, the page it sits in already has a nav
  // bar, and a second back button there is just clutter.
  const backHtml = embed ? '' :
    `<a class="exp-back" href="/" target="_top"><span>${dir === 'rtl' ? '→' : '←'}</span>${esc(STR.back)}</a>`;

  const body = !project || !start
    ? `<div class="exp-empty">${esc(T('Nothing to explore here yet.'))}</div>`
    : `<div class="exp-stage" id="exp-stage">
    <div class="exp-loading" id="exp-loading"><span id="exp-msg">${esc(STR.loading)}</span><span class="exp-bar"><i id="exp-bar"></i></span></div>
    <div class="exp-top">
      ${backHtml}
      ${event.logo_url ? `<img class="exp-logo" src="${escAttr(event.logo_url)}" alt="${escAttr(event.title || '')}" />` : ''}
      <nav class="exp-crumbs" id="exp-crumbs"><span aria-current="page">${esc(start.name)}</span></nav>
    </div>
    <div class="exp-bottom" id="exp-bottom" hidden>
      <div class="exp-stops" id="exp-stops"></div>
      <label class="exp-cut" id="exp-cutwrap" hidden>${esc(STR.section)}
        <input type="range" id="exp-cut" min="0" max="1" step="0.01" value="1" />
      </label>
      <p class="exp-note" id="exp-note"></p>
    </div>
    <button class="exp-open" id="exp-open" hidden>${esc(STR.details)}</button>
    <aside class="exp-panel" id="exp-panel">
      <button class="exp-panel-close" id="exp-close" aria-label="${escAttr(STR.close)}">×</button>
      <div class="exp-panel-scroll" id="exp-blocks">${firstPanel}</div>
    </aside>
  </div>`;

  return `<!DOCTYPE html>
<html lang="${escAttr(L)}" dir="${dir}">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
<title>${esc(T('Explore'))} ${esc(event.title || T('the compound'))}</title>
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link href="${escAttr(gfUrl)}" rel="stylesheet" />
${anyModel ? `<script type="importmap">
{"imports":{"three":"https://cdn.jsdelivr.net/npm/three@${THREE_VERSION}/build/three.module.js","three/addons/":"https://cdn.jsdelivr.net/npm/three@${THREE_VERSION}/examples/jsm/"}}
</script>` : ''}
<style>${css}</style>
${embed ? `<style>
  /* Embedded in a page-builder section: the section owns the box, so fill it
     rather than the viewport, and drop the page background. */
  html, body { background: transparent !important; }
  .exp-stage { position: absolute; }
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
  var S       = ${scriptJson(STR)};
  var START   = ${scriptJson(start && start.id)};
  var PREVIEW = ${scriptJson(!!preview)};
  if (!PROJECT || !PROJECT.scenes || !PROJECT.scenes.length) return;

  // Panel composition and the look of the furniture come from the page editor,
  // posted in by the section. Until (or unless) that arrives, the defaults
  // below are a complete product — /explore is a real page on its own.
  var CFG = { blocks: null, panel: 'right', panelWidth: 360, panelOpen: true,
              pins: 'pill', stops: 'chips', notes: true, css: null };

  // REGISTERED SYNCHRONOUSLY, BEFORE THE FIRST await, AND THEN ANNOUNCED.
  // The parent posts its config when the iframe fires its load event, which
  // happens well before a dynamic import resolves — so a listener installed
  // after the await never hears it, and the page silently keeps defaults. The
  // config is buffered here and applied once there is something to apply it
  // to; the ready ping covers the parent that has not sent yet.
  var pending = null, applyCfg = null;
  window.addEventListener('message', function(e){
    var d = e.data;
    if (!d || d.type !== 'evc-estate-config' || !d.config) return;
    for (var k in d.config) if (d.config[k] != null) CFG[k] = d.config[k];
    if (applyCfg) applyCfg(); else pending = true;
  });
  try { parent.postMessage({ type: 'evc-estate-ready' }, '*'); } catch (e) {}

  var EM = await import('/estate-model.js');
  var qs = function(s){ return document.querySelector(s); };

  // The trail behind the visitor. The breadcrumb is history, not stored
  // parentage — which is what lets one "Type A" scene read correctly whether it
  // was reached from Tower 1 or Tower 6.
  var trail = [{ scene: EM.sceneBySlug(PROJECT.scenes, START), filter: null }];
  var selected = null, view = null, loadedUrl = null;

  function here(){ return trail[trail.length - 1]; }

  applyCfg = function(){
    var panel = qs('#exp-panel');
    var root = document.documentElement;
    var C = CFG.colors || {};
    // Every surface in here is built on these three variables, so setting the
    // accent once repaints the pins, the active stop chip, the slider thumb and
    // the reserve button together.
    if (C.surface) root.style.setProperty('--exp-surface', C.surface);
    if (C.text) { root.style.setProperty('--exp-text', C.text); root.style.setProperty('--exp-muted', C.text); }
    if (C.accent) { root.style.setProperty('--exp-accent', C.accent); root.style.setProperty('--exp-primary', C.accent); }
    if (CFG.css) {
      // One style element, reused, so re-applying config does not stack copies.
      var st = document.getElementById('exp-custom-css');
      if (!st) { st = document.createElement('style'); st.id = 'exp-custom-css'; document.head.appendChild(st); }
      st.textContent = CFG.css;
    }
    document.documentElement.style.setProperty('--exp-panel-w', (CFG.panelWidth || 360) + 'px');
    panel.classList.toggle('exp-panel-left', CFG.panel === 'left');
    qs('#exp-stage').classList.toggle('exp-pins-dot', CFG.pins === 'dot');
    qs('#exp-stops').classList.toggle('exp-stops-list', CFG.stops === 'list');
    if (CFG.panel === 'hidden') { panel.hidden = true; qs('#exp-open').hidden = true; }
    else setPanel(CFG.panelOpen !== false);
    if (CFG.stops === 'hidden') qs('#exp-stops').hidden = true;
    renderSide();
  };
  // The config almost always arrives while the import above is still resolving:
  // the ready ping goes out before the await, and a postMessage beats a network
  // fetch. Buffering it was the point of `pending` — flushing it here is what
  // makes the buffer real, and without this the page keeps the default panel and
  // every page-editor setting is silently dropped.
  if (pending) { pending = null; applyCfg(); }
  function setPanel(open){
    qs('#exp-panel').hidden = !open;
    qs('#exp-open').hidden = open || CFG.panel === 'hidden';
    // Only reserve room for the panel while it is actually up — closing it
    // should give the stage its full width back.
    var stage = qs('#exp-stage');
    stage.classList.toggle('panel-right', open && CFG.panel !== 'left' && CFG.panel !== 'hidden');
    stage.classList.toggle('panel-left', open && CFG.panel === 'left');
  }
  qs('#exp-close').addEventListener('click', function(){ setPanel(false); });
  qs('#exp-open').addEventListener('click', function(){ setPanel(true); });

  function renderCrumbs(){
    var el = qs('#exp-crumbs');
    el.innerHTML = trail.map(function(step, i){
      return i === trail.length - 1
        ? '<span aria-current="page">' + EM.escapeHtml(step.scene.name) + '</span>'
        : '<button type="button" data-crumb="' + i + '">' + EM.escapeHtml(step.scene.name) + '</button><span class="sep">/</span>';
    }).join('');
    el.querySelectorAll('[data-crumb]').forEach(function(b){
      b.addEventListener('click', function(){
        trail = trail.slice(0, Number(b.dataset.crumb) + 1);
        selected = null; show(true);
      });
    });
  }

  function renderSide(){
    var step = here();
    var units = EM.unitsFor(step.scene, PROJECT.units, step.filter);
    qs('#exp-blocks').innerHTML = EM.renderPanelBody(CFG, {
      scene: step.scene, unit: selected, project: PROJECT, strings: S, units: units,
    });
    qs('#exp-blocks').querySelectorAll('[data-unit]').forEach(function(tr){
      tr.addEventListener('click', function(e){
        if (e.target.closest('a')) return;   // the reserve link is not a selection
        var id = tr.dataset.unit;
        selected = (selected && selected.id === id) ? null
          : units.filter(function(u){ return u.id === id; })[0] || null;
        renderSide();
        announce();
      });
    });
  }

  // The selection, published outward. A page that wants to react to it beyond
  // this panel listens for this; nothing here depends on anyone doing so.
  function announce(){
    try {
      parent.postMessage({ type: 'evc-estate-select',
        scene: here().scene.slug, unit: selected && selected.id,
        unit_code: selected && selected.unit_code }, '*');
    } catch (e) {}
  }

  function status(text, progress){
    var el = qs('#exp-loading'), msg = qs('#exp-msg'), bar = qs('#exp-bar');
    if (!el) return;
    el.hidden = progress === 1;
    if (progress === 1) return;
    if (msg) msg.textContent = text;
    if (bar) bar.style.width = Math.max(0, progress * 100) + '%';
  }

  async function show(push){
    var step = here();
    renderCrumbs(); renderSide(); announce();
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
    var range = view.cutRange(), input = qs('#exp-cut');
    input.min = range[0]; input.max = range[1]; input.step = (range[1] - range[0]) / 200;
    input.value = view.getCut();
    qs('#exp-cutwrap').hidden = false;
    qs('#exp-bottom').hidden = false;
  }

  function renderStops(stops){
    var el = qs('#exp-stops');
    if (CFG.stops === 'hidden') { el.hidden = true; return; }
    el.innerHTML = stops.map(function(s, i){
      return '<button type="button" data-stop="' + i + '">' + EM.escapeHtml(s.label || (S.overview + ' ' + (i + 1))) + '</button>';
    }).join('');
    el.querySelectorAll('[data-stop]').forEach(function(b){
      b.addEventListener('click', function(){
        var s = stops[Number(b.dataset.stop)];
        view.goTo(Number(b.dataset.stop));
        el.querySelectorAll('button').forEach(function(x){ x.classList.toggle('on', x === b); });
        qs('#exp-note').textContent = CFG.notes === false ? '' : (s && s.note ? s.note : '');
      });
    });
    var first = el.querySelector('button'); if (first) first.classList.add('on');
    qs('#exp-note').textContent = CFG.notes === false ? '' : ((stops[0] && stops[0].note) || '');
  }

  function go(hotspot){
    if (hotspot.unit_id) {
      // A pin on an individual apartment selects it rather than navigating —
      // there is nowhere further down to go.
      var step = here();
      var units = EM.unitsFor(step.scene, PROJECT.units, step.filter);
      selected = units.filter(function(u){ return u.id === hotspot.unit_id; })[0]
              || PROJECT.units.filter(function(u){ return u.id === hotspot.unit_id; })[0] || null;
      setPanel(true); renderSide(); announce();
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

  // 2D is a complete product on its own here: the panel, the specs and the unit
  // list are already on the page, server-rendered. No WebGL, CDN down, offline
  // or blocked falls back to that rather than showing an apology.
  var stage = qs('#exp-stage');
  if (!stage) return;
  try {
    var ES = await import('/estate-scene.js');
    if (!ES.canRender() || !PROJECT.scenes.some(function(s){ return s.model_url; })) throw new Error('no 3d');
    var M = await ES.loadThree();
    var canvas = document.createElement('canvas');
    stage.insertBefore(canvas, stage.firstChild);
    view = ES.createExplorer(M, canvas, { onStatus: status, onHotspot: go, background: 0x0e1214 });
    qs('#exp-cut').addEventListener('input', function(e){ view.setCut(Number(e.target.value)); });
  } catch (e) {
    view = null;
    var el = qs('#exp-loading');
    if (el) { el.hidden = false; el.innerHTML = EM.escapeHtml(S.no3d); }
  }
  applyCfg();
  await show(false);
})();
</script>
</body>
</html>`;
}
