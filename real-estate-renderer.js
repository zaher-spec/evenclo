// real-estate-renderer.js
// Public 3D compound/unit explorer at /explore on an event subdomain.
// Mirrors exhibit-renderer.js/form-renderer.js deliberately: pure function,
// same branding contract (primary/accent/bg/surface/text/font off the event
// row), client JS built into a template literal. Served at /explore; the
// exhibit_apply-style section iframe uses the same renderer via ?embed=1 —
// never fork them.
//
// Flow: load the compound model (Autodesk Viewer) -> hotspot per unit,
// positioned via viewer.worldToClient() and repositioned on camera change ->
// click a hotspot -> detail panel with that unit's own Viewer instance +
// specs -> "I'm interested" CTA -> /register?unit=<unit_id>.
//
// NOTE: the exact Autodesk Viewer SDK API surface below (env string, event
// constant names) follows Autodesk's own current documentation, but this
// can't be exercised end-to-end without real APS credentials — verify
// against Autodesk's docs during the first real integration pass.

import { scriptJson } from './script-json.js';
import { t, dirFor, fontFor } from './i18n.js';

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
html, body { margin: 0; padding: 0; background: var(--exp-bg); color: var(--exp-text); font-family: FONT; height: 100%; }
.exp-wrap { position: relative; width: 100%; height: 100vh; min-height: 480px; overflow: hidden; }
.exp-head { position: absolute; inset-block-start: 0; inset-inline: 0; z-index: 5; padding: 16px 20px; display: flex; align-items: center; gap: 12px; background: linear-gradient(to bottom, color-mix(in srgb, var(--exp-bg) 85%, transparent), transparent); pointer-events: none; }
.exp-head img { max-height: 30px; }
.exp-title { font-size: 16px; font-weight: 800; }
#exp-viewer { position: absolute; inset: 0; }
.exp-hotspot { position: absolute; width: 26px; height: 26px; margin: -13px 0 0 -13px; border-radius: 50%; background: var(--exp-accent); border: 2px solid #fff; box-shadow: 0 2px 8px rgba(0,0,0,.35); cursor: pointer; z-index: 4; display: flex; align-items: center; justify-content: center; font-size: 12px; font-weight: 800; color: #1a1a1a; animation: exp-pulse 2s infinite; }
@keyframes exp-pulse { 0%,100% { box-shadow: 0 2px 8px rgba(0,0,0,.35), 0 0 0 0 color-mix(in srgb, var(--exp-accent) 60%, transparent); } 50% { box-shadow: 0 2px 8px rgba(0,0,0,.35), 0 0 0 8px transparent; } }
.exp-hotspot.sold, .exp-hotspot.reserved { background: var(--exp-muted); animation: none; }
.exp-panel-bg { position: fixed; inset: 0; background: rgba(0,0,0,.55); display: none; align-items: center; justify-content: center; z-index: 20; padding: 20px; }
.exp-panel-bg.on { display: flex; }
.exp-panel { background: var(--exp-surface); border-radius: 16px; width: 100%; max-width: 720px; max-height: 90vh; overflow-y: auto; }
.exp-panel-viewer { width: 100%; height: 320px; background: #10131a; position: relative; }
.exp-panel-body { padding: 20px 24px 24px; }
.exp-panel h3 { font-size: 19px; font-weight: 800; margin-bottom: 4px; }
.exp-panel .exp-sub { color: var(--exp-muted); font-size: 13px; margin-bottom: 14px; }
.exp-specs { display: grid; grid-template-columns: 1fr 1fr; gap: 8px 16px; margin-bottom: 16px; font-size: 13.5px; }
.exp-specs div b { display: block; font-size: 11px; text-transform: uppercase; letter-spacing: .04em; color: var(--exp-muted); font-weight: 700; margin-bottom: 2px; }
.exp-price { font-size: 22px; font-weight: 800; margin-bottom: 4px; }
.exp-status { display: inline-block; font-size: 11px; font-weight: 800; text-transform: uppercase; padding: 3px 9px; border-radius: 20px; margin-bottom: 14px; }
.exp-status.available { background: color-mix(in srgb, #1f9d68 20%, transparent); color: #1f9d68; }
.exp-status.reserved  { background: color-mix(in srgb, #e08a1e 20%, transparent); color: #e08a1e; }
.exp-status.sold      { background: color-mix(in srgb, var(--exp-muted) 30%, transparent); color: var(--exp-muted); }
.exp-cta { display: inline-block; width: 100%; text-align: center; background: var(--exp-primary); color: #fff; border: none; border-radius: 10px; padding: 14px; font-size: 15px; font-weight: 700; cursor: pointer; text-decoration: none; }
.exp-cta:disabled, .exp-cta.disabled { opacity: .5; cursor: default; pointer-events: none; }
.exp-close { position: absolute; inset-block-start: 12px; inset-inline-end: 14px; background: none; border: none; font-size: 22px; color: var(--exp-muted); cursor: pointer; z-index: 2; }
/* Hotspots are positioned from worldToClient() pixel coordinates via the
   physical left property, which never mirrors: the 3D scene must not flip. */
#exp-viewer { direction: ltr; }
.exp-loading { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; color: var(--exp-muted); font-size: 14px; }
.exp-empty { display: flex; align-items: center; justify-content: center; height: 100%; color: var(--exp-muted); font-size: 14px; text-align: center; padding: 40px; }
`;

export function renderRealEstateHtml({ event, projects = [], preview = false, previewApiBase = '', embed = false, lang = 'en' }) {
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

  // Spec labels double as the KEYS of unit.specs_override, so they can only be
  // translated at display time — never in the merge. This map is display-only;
  // specsList() below still matches on the untranslated English label.
  const specLabels = {};
  for (const ty of (project && project.unit_types) || []) {
    for (const s of (ty.specs || [])) if (s && s.label) specLabels[s.label] = T(s.label);
    for (const u of (project.units || [])) {
      for (const k of Object.keys(u.specs_override || {})) specLabels[k] = T(k);
    }
  }
  const STR = {
    floor: T('Floor'),
    interested: T("I'm interested — Register"),
    reserved: T('Reserved'), sold: T('Sold'), close: T('Close'),
    unitNotReady: T("This unit's 3D model isn't ready yet."),
    compoundNotReady: T("This compound's 3D model isn't ready yet."),
    status: { available: T('Available'), reserved: T('Reserved'), sold: T('Sold') },
    spec: specLabels,
  };

  const body = project
    ? `<div class="exp-head">
         ${event.logo_url ? `<img src="${escAttr(event.logo_url)}" alt="${escAttr(event.title || '')}" />` : ''}
         <span class="exp-title">${esc(project.name)}</span>
       </div>
       <div id="exp-viewer"></div>
       <div class="exp-loading" id="exp-loading">${esc(T('Loading 3D model…'))}</div>`
    : `<div class="exp-empty">${esc(T('Nothing to explore here yet.'))}</div>`;

  return `<!DOCTYPE html>
<html lang="${escAttr(L)}" dir="${dirFor(L)}">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${esc(T('Explore'))} ${esc(event.title || T('the compound'))}</title>
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link href="${escAttr(gfUrl)}" rel="stylesheet" />
<link rel="stylesheet" href="https://developer.api.autodesk.com/modelderivative/v2/viewers/7.*/style.min.css" type="text/css" />
<script src="https://developer.api.autodesk.com/modelderivative/v2/viewers/7.*/viewer3D.min.js"></script>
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
<div class="exp-wrap">${body}</div>

<div class="exp-panel-bg" id="exp-panel-bg">
  <div class="exp-panel" id="exp-panel"></div>
</div>

<script>
(function(){
  var PREVIEW = ${preview};
  var API_BASE = PREVIEW ? ${scriptJson(previewApiBase || '')} : '';
  var PROJECT = ${scriptJson(project)};
  var S       = ${scriptJson(STR)};   // resolved UI strings for this language
  var mainViewer = null, panelViewer = null;
  var hotspots = [];

  function qs(s, r){ return (r||document).querySelector(s); }
  function esc(s){ return String(s==null?'':s).replace(/[&<>"]/g, function(c){ return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]; }); }
  function money(n){ return n==null ? null : Number(n).toLocaleString(); }

  function getAccessToken(onSuccess){
    fetch(API_BASE + '/api/real-estate/viewer-token', { credentials: 'include' })
      .then(function(r){ return r.json(); })
      .then(function(d){ onSuccess(d.access_token, 3600); })
      .catch(function(){ /* Viewer surfaces its own auth error */ });
  }

  function initViewer(container, urn, onLoaded){
    var options = { env: 'AutodeskProduction2', api: 'streamingV2', getAccessToken: getAccessToken };
    Autodesk.Viewing.Initializer(options, function(){
      var viewer = new Autodesk.Viewing.GuiViewer3D(container);
      viewer.start();
      Autodesk.Viewing.Document.load('urn:' + urn, function(doc){
        var viewable = doc.getRoot().getDefaultGeometry();
        viewer.loadDocumentNode(doc, viewable).then(function(){ onLoaded(viewer); });
      }, function(){ /* translation not ready or load failed */ });
    });
  }

  function placeHotspots(){
    if (!PROJECT || !mainViewer) return;
    var wrap = qs('.exp-wrap');
    hotspots.forEach(function(h){ h.el.remove(); });
    hotspots = [];
    (PROJECT.units || []).forEach(function(u){
      if (!u.hotspot_position) return;
      var el = document.createElement('div');
      el.className = 'exp-hotspot' + (u.status !== 'available' ? ' ' + u.status : '');
      el.title = u.unit_code;
      el.addEventListener('click', function(){ openUnit(u); });
      wrap.appendChild(el);
      hotspots.push({ el: el, pos: u.hotspot_position });
    });
    repositionHotspots();
  }

  function repositionHotspots(){
    if (!mainViewer) return;
    hotspots.forEach(function(h){
      var pt = mainViewer.worldToClient({ x: h.pos.x, y: h.pos.y, z: h.pos.z });
      if (!pt) { h.el.style.display = 'none'; return; }
      h.el.style.display = '';
      h.el.style.left = pt.x + 'px';
      h.el.style.top = pt.y + 'px';
    });
  }

  function openUnit(u){
    var type = (PROJECT.unit_types || []).filter(function(t){ return t.id === u.unit_type_id; })[0] || null;
    var specs = specsList(type, u);
    var canRegister = u.status === 'available';
    qs('#exp-panel').innerHTML =
      '<button class="exp-close" data-close aria-label="' + esc(S.close) + '">×</button>' +
      '<div class="exp-panel-viewer" id="exp-panel-viewer"></div>' +
      '<div class="exp-panel-body">' +
        '<h3>' + esc(u.unit_code) + '</h3>' +
        '<div class="exp-sub">' + esc([u.building, u.floor ? S.floor + ' ' + u.floor : ''].filter(Boolean).join(' · ')) + '</div>' +
        '<span class="exp-status ' + esc(u.status) + '">' + esc(S.status[u.status] || u.status) + '</span>' +
        (money(u.price) ? '<div class="exp-price">' + esc(u.currency || '') + ' ' + money(u.price) + '</div>' : '') +
        (type && type.description ? '<p style="margin-bottom:12px;">' + esc(type.description) + '</p>' : '') +
        // Spec labels are translated for display only. specsList() matched them
        // against specs_override's keys using the untranslated label above.
        (specs.length ? '<div class="exp-specs">' + specs.map(function(s){ return '<div><b>' + esc(S.spec[s.label] || s.label) + '</b>' + esc(s.value) + '</div>'; }).join('') + '</div>' : '') +
        '<a class="exp-cta' + (canRegister ? '' : ' disabled') + '" href="' + (canRegister ? '/register?unit=' + encodeURIComponent(u.id) : '#') + '">' +
          esc(canRegister ? S.interested : (u.status === 'reserved' ? S.reserved : S.sold)) +
        '</a>' +
      '</div>';
    qs('#exp-panel-bg').classList.add('on');
    qs('[data-close]').addEventListener('click', closeUnit);
    if (type && type.status === 'ready' && type.urn) {
      initViewer(qs('#exp-panel-viewer'), type.urn, function(v){ panelViewer = v; });
    } else {
      qs('#exp-panel-viewer').innerHTML = '<div class="exp-loading">' + esc(S.unitNotReady) + '</div>';
    }
  }
  function closeUnit(){
    qs('#exp-panel-bg').classList.remove('on');
    if (panelViewer) { panelViewer.finish(); panelViewer = null; }
  }
  qs('#exp-panel-bg').addEventListener('click', function(e){ if (e.target.id === 'exp-panel-bg') closeUnit(); });

  function specsList(type, unit){
    var base = (type && Array.isArray(type.specs)) ? type.specs : [];
    var overrides = (unit.specs_override && typeof unit.specs_override === 'object') ? unit.specs_override : {};
    var merged = base.map(function(s){ return { label: s.label, value: (overrides[s.label] !== undefined ? overrides[s.label] : s.value) }; });
    Object.keys(overrides).forEach(function(label){
      if (!merged.some(function(m){ return m.label === label; })) merged.push({ label: label, value: overrides[label] });
    });
    return merged;
  }

  if (PROJECT && PROJECT.overview_urn) {
    initViewer(qs('#exp-viewer'), PROJECT.overview_urn, function(v){
      mainViewer = v;
      var loading = qs('#exp-loading'); if (loading) loading.remove();
      placeHotspots();
      v.addEventListener(Autodesk.Viewing.CAMERA_CHANGE_EVENT, repositionHotspots);
      window.addEventListener('resize', repositionHotspots);
    });
  } else if (PROJECT) {
    var loading = qs('#exp-loading');
    if (loading) loading.textContent = S.compoundNotReady;
  }
})();
</script>
</body>
</html>`;
}
