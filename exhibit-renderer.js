// exhibit-renderer.js
// Public vendor-facing page at /exhibit on an event subdomain.
//
// Mirrors form-renderer.js deliberately: pure function, same branding contract
// (primary/accent/bg/surface/text/font off the event row), client JS built into
// a template literal. Served at /exhibit; the editor preview uses the same
// renderer — never fork them.
//
// Two flows, chosen by events.floorplan_in_apply:
//   plan off — pick a package -> pick a booth (only when selection_mode =
//              'unit') -> company details -> terms -> apply OR pay.
//   plan on  — the floor plan IS the landing view: tap a free stand -> that
//              booth's package -> company details -> terms -> apply OR pay.
//              Packages with no individual stands (sponsorships, ads) still
//              list as cards underneath, otherwise they'd be unreachable.

import { describeSpec } from './packages/spec.js';
import { scriptJson } from './script-json.js';
import { t, dirFor, fontFor } from './i18n.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const escAttr = esc;

const EXHIBIT_CSS = `
:root {
  --exb-primary: PRIMARY;
  --exb-accent:  ACCENT;
  --exb-bg:      BG;
  --exb-surface: SURFACE;
  --exb-text:    TEXT;
  --exb-font:    FONT;
  --exb-muted:   color-mix(in srgb, var(--exb-text) 62%, transparent);
  --exb-dim:     color-mix(in srgb, var(--exb-text) 40%, transparent);
  --exb-line:    color-mix(in srgb, var(--exb-text) 14%, transparent);
}
* { box-sizing: border-box; margin: 0; padding: 0; }
body { background: var(--exb-bg); color: var(--exb-text); font-family: var(--exb-font); line-height: 1.55; -webkit-font-smoothing: antialiased; }
.exb-wrap { max-width: 940px; margin: 0 auto; padding: 40px 20px 80px; }
.exb-head { text-align: center; margin-bottom: 32px; }
.exb-logo { max-height: 56px; margin-bottom: 16px; }
.exb-title { font-size: clamp(24px, 4vw, 34px); font-weight: 800; letter-spacing: -0.02em; }
.exb-sub { color: var(--exb-muted); margin-top: 6px; font-size: 15px; }
.exb-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(270px, 1fr)); gap: 16px; }
.exb-card { background: var(--exb-surface); border: 1px solid var(--exb-line); border-radius: 16px; padding: 22px; display: flex; flex-direction: column; }
.exb-card h3 { font-size: 19px; font-weight: 800; }
.exb-kind { display: inline-block; font-size: 10px; font-weight: 800; letter-spacing: .06em; text-transform: uppercase; padding: 2px 8px; border-radius: 20px; background: color-mix(in srgb, var(--exb-primary) 22%, transparent); color: var(--exb-text); margin-bottom: 10px; align-self: flex-start; }
.exb-desc { color: var(--exb-muted); font-size: 13.5px; margin: 8px 0 14px; }
.exb-price { font-size: 26px; font-weight: 800; letter-spacing: -0.02em; }
.exb-price small { font-size: 13px; font-weight: 600; color: var(--exb-muted); margin-inline-start: 4px; }
.exb-list { list-style: none; margin: 14px 0; display: flex; flex-direction: column; gap: 7px; }
.exb-list li { font-size: 13px; display: flex; gap: 8px; align-items: flex-start; color: var(--exb-muted); }
.exb-list li b { color: var(--exb-text); font-weight: 700; }
.exb-tick { color: var(--exb-accent); flex-shrink: 0; font-weight: 800; }
.exb-remaining { font-size: 11.5px; font-weight: 700; color: var(--exb-accent); margin-top: 4px; }
.exb-reqs { border-top: 1px solid var(--exb-line); margin-top: 14px; padding-top: 12px; }
.exb-reqs summary { font-size: 12px; color: var(--exb-muted); cursor: pointer; font-weight: 600; }
.exb-reqs ul { list-style: none; margin-top: 9px; display: flex; flex-direction: column; gap: 7px; }
.exb-reqs li { font-size: 11.5px; color: var(--exb-dim); line-height: 1.5; }
.exb-reqs li b { color: var(--exb-muted); display: block; font-weight: 700; }
.exb-btn { margin-top: auto; padding-top: 16px; }
button { font: inherit; cursor: pointer; }
.exb-cta { width: 100%; background: var(--exb-primary); color: #fff; border: none; border-radius: 10px; padding: 12px; font-size: 14px; font-weight: 700; }
.exb-cta:hover { filter: brightness(1.1); }
.exb-cta:disabled { opacity: .5; cursor: default; }
.exb-ghost { background: none; border: 1px solid var(--exb-line); color: var(--exb-text); border-radius: 10px; padding: 10px 16px; font-size: 13px; font-weight: 600; }
.exb-modal-bg { position: fixed; inset: 0; background: rgba(0,0,0,.72); display: none; align-items: flex-start; justify-content: center; padding: 30px 16px; overflow-y: auto; z-index: 50; }
.exb-modal-bg.on { display: flex; }
.exb-modal { background: var(--exb-surface); border: 1px solid var(--exb-line); border-radius: 16px; padding: 24px; width: 100%; max-width: 540px; }
.exb-modal h3 { font-size: 19px; font-weight: 800; margin-bottom: 4px; }
.exb-modal .exb-sub { text-align: start; margin-bottom: 16px; }
label { display: block; font-size: 12px; font-weight: 700; color: var(--exb-muted); margin: 14px 0 5px; }
input[type=text], input[type=email], input[type=tel], select { width: 100%; background: var(--exb-bg); border: 1px solid var(--exb-line); color: var(--exb-text); border-radius: 9px; padding: 11px 12px; font: inherit; font-size: 14px; }
input:focus, select:focus { outline: none; border-color: var(--exb-primary); }
.exb-row { display: flex; gap: 12px; flex-wrap: wrap; }
.exb-row > div { flex: 1; min-width: 150px; }
/* Fixed px, not vh: embedded in a page section this widget is itself inside an
   iframe that resizes to its content, and a vh height there feeds back on
   itself every fit() pass. */
.exb-plan { width: 100%; height: 640px; border: 1px solid var(--exb-line); border-radius: 14px; display: block; background: var(--exb-surface); }
@media (max-width: 700px) { .exb-plan { height: 460px; } }
/* The stand you're about to apply for, above the form asking you to commit to
   it. Short on purpose — it sits over a form somebody is trying to fill in. */
.exb-stand { width: 100%; height: 240px; border: 0; border-radius: 12px; display: block; margin-bottom: 14px; background: var(--exb-surface); }
.exb-more { font-size: 16px; font-weight: 800; margin: 36px 0 14px; }
.exb-units { display: grid; grid-template-columns: repeat(auto-fill, minmax(86px, 1fr)); gap: 8px; margin-top: 6px; max-height: 220px; overflow-y: auto; padding: 2px; }
.exb-unit { border: 1px solid var(--exb-line); background: var(--exb-bg); color: var(--exb-text); border-radius: 9px; padding: 10px 6px; font-size: 13px; font-weight: 700; text-align: center; }
.exb-unit small { display: block; font-size: 10px; font-weight: 500; color: var(--exb-dim); margin-top: 2px; }
.exb-unit.on { border-color: var(--exb-primary); background: color-mix(in srgb, var(--exb-primary) 26%, transparent); }
.exb-terms { display: flex; gap: 9px; align-items: flex-start; margin-top: 18px; font-size: 12.5px; color: var(--exb-muted); cursor: pointer; }
.exb-terms input { margin-top: 3px; flex-shrink: 0; }
.exb-total { display: flex; justify-content: space-between; align-items: baseline; border-top: 1px solid var(--exb-line); margin-top: 18px; padding-top: 14px; }
.exb-total b { font-size: 22px; font-weight: 800; }
.exb-err { background: color-mix(in srgb, #ff4d6d 18%, transparent); border: 1px solid color-mix(in srgb, #ff4d6d 40%, transparent); color: #ffd0d8; border-radius: 9px; padding: 10px 12px; font-size: 12.5px; margin-top: 14px; display: none; }
.exb-note { font-size: 11.5px; color: var(--exb-dim); margin-top: 10px; line-height: 1.5; }
.exb-done { text-align: center; padding: 30px 10px; }
.exb-done h3 { font-size: 21px; margin-bottom: 8px; }
.exb-empty { text-align: center; color: var(--exb-dim); padding: 50px 20px; }
`;

// Language, same module-level-flag pattern as section-renderer.js: set by
// renderExhibitHtml, and every renderer here is synchronous.
let LANG = 'en';
function T(s) { return t(LANG, s); }
function J(s) { return JSON.stringify(T(s)); }

function entitlementLine(e) {
  const n = Number(e.quantity) || 1;
  // Counted nouns are picked from a singular/plural pair rather than built by
  // appending 's': Arabic inflects the noun itself and has a dual form, so an
  // English suffix rule produces nonsense. The number stays outside the phrase,
  // which reads correctly in both languages.
  const c = (one, many) => `<b>${n}</b> ${esc(T(n === 1 ? one : many))}`;
  switch (e.kind) {
    case 'booth_space':
      return e.size_cm && e.size_cm.w
        ? `<b>${(e.size_cm.w / 100)}×${(e.size_cm.h / 100)}m</b> ${esc(T('of floor space'))}`
        : `<b>${esc(T('Floor space'))}</b>`;
    case 'staff_badges':    return c('staff badge', 'staff badges');
    case 'logo_placement':  return esc(T('Logo placement'));
    case 'session_slot':    return c('speaking slot', 'speaking slots');
    case 'attendee_passes': return c('attendee pass', 'attendee passes');
    case 'lead_retrieval':  return c('lead-retrieval licence', 'lead-retrieval licences');
    case 'ad_placement':    return esc(T('Advertising placement'));
    case 'bag_insert':      return c('bag insert', 'bag inserts');
    // Visits are a budget, not a promise: the stand is suggested to attendees
    // who would find it relevant, up to this many extra visits.
    case 'steering_boost':  return `<b>${n * (Number(e.visits) || 0)}</b> ${esc(T('suggested visits from interested attendees'))}`;
    default:                return esc(e.kind);
  }
}

export function renderExhibitHtml({ event, packages = [], preview = false, previewApiBase = '', embed = false, lang = 'en' }) {
  LANG = lang === 'ar' && event.arabic_enabled !== false ? 'ar' : 'en';
  const primary = event.primary_color || '#6c47ff';
  const accent  = event.accent_color  || '#ffa345';
  const bg      = event.bg_color      || '#0f0a1a';
  const surface = event.surface_color || '#1a1030';
  const text    = event.text_color    || '#ffffff';
  const font    = fontFor(LANG, event.font_family || 'Inter');
  const gfUrl   = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(font)}:wght@400;600;700;800&display=swap`;

  const css = EXHIBIT_CSS
    .replace('PRIMARY', primary).replace('ACCENT', accent)
    .replace('BG', bg).replace('SURFACE', surface)
    .replace('TEXT', text).replace('FONT', `'${font}', sans-serif`);

  // With the plan on, stands are picked off the plan — so the cards are only
  // for what has no stand to pick (sponsorships, ad placements, model booths).
  const usePlan = !!event.floorplan_in_apply;
  const apiBase = preview ? (previewApiBase || '') : '';
  const carded = usePlan ? packages.filter(p => p.selection_mode !== 'unit') : packages;

  const cards = carded.map(p => {
    const apply = p.sales_mode === 'approval_first';
    const reqs = (p.requirements || []).length ? `
      <details class="exb-reqs">
        <summary>${esc(T("What you'll need to send us"))} (${p.requirements.length})</summary>
        <ul>${p.requirements.map(r => `<li><b>${esc(T(r.label))}${r.required ? '' : ` ${esc(T('(optional)'))}`}</b>${esc(r.spec_summary || '')}</li>`).join('')}</ul>
      </details>` : '';
    return `
    <div class="exb-card" data-pkg="${escAttr(p.id)}">
      <span class="exb-kind">${esc(T(p.kind))}</span>
      <h3>${esc(p.name)}</h3>
      ${p.description ? `<p class="exb-desc">${esc(p.description)}</p>` : ''}
      <div class="exb-price">${esc(p.currency)} ${Number(p.price).toLocaleString()}<small>${esc(T('+ tax'))}</small></div>
      ${p.remaining != null && p.remaining <= 3 ? `<div class="exb-remaining">${esc(T('Only'))} ${p.remaining} ${esc(T('left'))}</div>` : ''}
      <ul class="exb-list">${(p.includes || []).map(e => `<li><span class="exb-tick">✓</span><span>${entitlementLine(e)}</span></li>`).join('')}</ul>
      ${reqs}
      <div class="exb-btn"><button class="exb-cta" data-pick="${escAttr(p.id)}">${esc(T(apply ? 'Apply for this' : 'Get started'))}</button></div>
    </div>`;
  }).join('');

  const body = usePlan
    ? `<iframe class="exb-plan" src="${escAttr(apiBase)}/floorplan?pick=any&amp;embed=1&amp;lang=${LANG}" title="${escAttr(T('Floor plan'))}"></iframe>
       <p class="exb-note" style="text-align:center">${esc(T('Tap an available stand to apply for it.'))}</p>
       ${cards ? `<h2 class="exb-more">${esc(T('Other packages'))}</h2><div class="exb-grid">${cards}</div>` : ''}`
    : packages.length
      ? `<div class="exb-grid">${cards}</div>`
      : `<div class="exb-empty"><p>${esc(T("Exhibiting isn't open for this event yet."))}</p></div>`;

  return `<!DOCTYPE html>
<html lang="${escAttr(LANG)}" dir="${dirFor(LANG)}">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${esc(T('Exhibit at'))} ${esc(event.title || T('our event'))}</title>
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link href="${escAttr(gfUrl)}" rel="stylesheet" />
<style>${css}</style>
${embed ? `<style>
  /* Embedded inside a page-builder section: sit flush and inherit the page's
     own background instead of painting a full panel, and drop the second
     event title (the host page already shows one). */
  html, body { background: transparent !important; min-height: 0 !important; }
  .exb-head { display: none !important; }
</style>` : ''}
</head>
<body>
<div class="exb-wrap">
  <div class="exb-head">
    ${event.logo_url ? `<img class="exb-logo" src="${escAttr(event.logo_url)}" alt="${escAttr(event.title || '')}" />` : ''}
    <h1 class="exb-title">${esc(T('Exhibit at'))} ${esc(event.title || T('our event'))}</h1>
    <p class="exb-sub">${esc(T(usePlan ? 'Pick your stand on the floor plan.' : 'Choose a package to get started.'))}</p>
  </div>
  ${body}
</div>

<div class="exb-modal-bg" id="exb-modal-bg"><div class="exb-modal" id="exb-modal"></div></div>

<script>
(function(){
  var PREVIEW = ${preview};
  var API_BASE = PREVIEW ? ${scriptJson(previewApiBase || '')} : '';
  var PACKAGES = ${scriptJson(packages)};
  var METHODS = [];
  var FIELDS = [];
  var PLAN_FIRST = ${!!event.floorplan_in_apply};
  var sel = { pkg: null, unit: null, code: null };

  // The plan reports which booth was tapped, and which package it belongs to.
  // Both ids are untrusted — /exhibit/apply and /exhibit/checkout re-check that
  // the booth belongs to the package and is still free, so this only drives the
  // UI. Tapping a stand goes straight to the application form.
  window.addEventListener('message', function(e){
    if (!e.data || e.data.type !== 'evc-booth-pick') return;
    var p = PACKAGES.filter(function(x){ return x.id === e.data.pkg; })[0];
    if (!p) return open('<h3>' + ${J('Not available')} + '</h3>' +
      '<p class="exb-sub">' + ${J("That stand isn't on sale right now. Please pick another one.")} + '</p>' +
      '<button class="exb-ghost" data-close>' + ${J('Close')} + '</button>');
    sel.pkg = p; sel.unit = e.data.id; sel.code = e.data.code;
    stepDetails();
  });

  function qs(s, r){ return (r||document).querySelector(s); }
  function esc(s){ return String(s==null?'':s).replace(/[&<>"]/g, function(c){ return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]; }); }
  function money(n){ return Number(n||0).toLocaleString(); }
  var bg = qs('#exb-modal-bg'), modal = qs('#exb-modal');
  function open(html){ modal.innerHTML = html; bg.classList.add('on'); }
  function close(){ bg.classList.remove('on'); sel = { pkg:null, unit:null, code:null }; }
  bg.addEventListener('click', function(e){ if (e.target === bg) close(); });

  // Payment methods are only needed for a real purchase, so don't block the
  // page render on them.
  function loadMethods(){
    return fetch(API_BASE + '/api/registration-config', { credentials:'include' })
      .then(function(r){ return r.ok ? r.json() : {}; })
      .then(function(c){ METHODS = (c && c.payment_methods) || []; })
      .catch(function(){ METHODS = []; });
  }

  // Organizer's custom application questions, if any — collected alongside
  // company/contact info, same modal (see fieldInput/collectAnswers below).
  function loadFormFields(){
    return fetch(API_BASE + '/api/exhibit/form-fields', { credentials:'include' })
      .then(function(r){ return r.ok ? r.json() : {}; })
      .then(function(d){ FIELDS = (d && d.fields) || []; })
      .catch(function(){ FIELDS = []; });
  }

  function fieldInput(f){
    var id = 'ff-' + f.id;
    var req = f.required ? ' *' : '';
    var opts = f.options || [];
    // The option's VALUE stays the English string — that is what gets stored as
    // the answer. Only the visible text is swapped, matched by index.
    var shown = f.options_display || opts;
    function label(i, o){ return esc(shown[i] != null ? shown[i] : o); }
    if (f.kind === 'select') {
      return '<label>' + esc(f.label) + req + '</label><select id="' + id + '"><option value="">' + ${J('Choose…')} + '</option>' +
        opts.map(function(o, i){ return '<option value="' + escAttr(o) + '">' + label(i, o) + '</option>'; }).join('') + '</select>';
    }
    if (f.kind === 'multiselect') {
      return '<label>' + esc(f.label) + req + '</label>' +
        opts.map(function(o, i){ return '<label class="exb-terms" style="margin-top:6px"><input type="checkbox" name="' + id + '" value="' + escAttr(o) + '" /><span>' + label(i, o) + '</span></label>'; }).join('');
    }
    if (f.kind === 'boolean') {
      return '<label class="exb-terms"><input type="checkbox" id="' + id + '" /><span>' + esc(f.label) + req + '</span></label>';
    }
    if (f.kind === 'rating') {
      return '<label>' + esc(f.label) + req + '</label><select id="' + id + '"><option value="">—</option>' +
        [1,2,3,4,5].map(function(n){ return '<option value="' + n + '">' + n + '</option>'; }).join('') + '</select>';
    }
    return '<label>' + esc(f.label) + req + '</label><input type="text" id="' + id + '" />';
  }
  function escAttr(s){ return esc(s).replace(/"/g, '&quot;'); }

  function collectAnswers(){
    var out = {};
    FIELDS.forEach(function(f){
      var id = 'ff-' + f.id;
      if (f.kind === 'multiselect') {
        var boxes = modal.querySelectorAll('input[name="' + id + '"]:checked');
        out[f.id] = Array.prototype.slice.call(boxes).map(function(b){ return b.value; });
      } else if (f.kind === 'boolean') {
        var el = qs('#' + id); out[f.id] = !!(el && el.checked);
      } else {
        var el2 = qs('#' + id); out[f.id] = el2 ? el2.value : '';
      }
    });
    return out;
  }

  document.addEventListener('click', function(e){
    var pick = e.target.closest && e.target.closest('[data-pick]');
    if (pick) { pickPackage(pick.getAttribute('data-pick')); return; }
    var unit = e.target.closest && e.target.closest('[data-unit]');
    if (unit) {
      sel.unit = unit.getAttribute('data-unit');
      var all = modal.querySelectorAll('[data-unit]');
      for (var i=0;i<all.length;i++) all[i].classList.toggle('on', all[i] === unit);
      var go = qs('#exb-go'); if (go) go.disabled = false;
      return;
    }
    if (e.target.hasAttribute && e.target.hasAttribute('data-close')) close();
  });

  function pickPackage(id){
    sel.pkg = PACKAGES.filter(function(p){ return p.id === id; })[0];
    if (!sel.pkg) return;
    sel.unit = null; sel.code = null;
    if (sel.pkg.selection_mode === 'unit' && sel.pkg.units.length) return stepUnits();
    stepDetails();
  }

  // Only reached with the plan off — with it on, stands are picked off the plan
  // itself and unit packages are not carded at all.
  function stepUnits(){
    var p = sel.pkg;
    open(
      '<h3>' + ${J('Pick your booth')} + '</h3>' +
      '<p class="exb-sub">' + esc(p.name) + ' — ' + p.units.length + ' ' + ${J('available')} + '</p>' +
      '<div class="exb-units">' + p.units.map(function(u){
        return '<button class="exb-unit" data-unit="' + esc(u.id) + '">' + esc(u.code) +
               (u.hall ? '<small>' + esc(u.hall) + '</small>' : '') + '</button>';
      }).join('') + '</div>' +
      '<div class="exb-total"><span>' + esc(p.currency) + '</span><b>' + money(p.price) + '</b></div>' +
      '<div style="display:flex;gap:8px;margin-top:16px;">' +
        '<button class="exb-ghost" data-close>' + ${J('Cancel')} + '</button>' +
        '<button class="exb-cta" id="exb-go" disabled style="flex:1">' + ${J('Continue')} + '</button>' +
      '</div>');
    qs('#exb-go').addEventListener('click', stepDetails);
  }

  function stepDetails(){
    var p = sel.pkg;
    var apply = p.sales_mode === 'approval_first';
    var picked = sel.code || (sel.unit ? (p.units.filter(function(u){ return u.id === sel.unit; })[0] || {}).code : null);
    open(
      // The stand itself, above the form. Only with the plan on: the same
      // /floorplan route serves it, gated on the same floorplan_in_apply
      // switch, so a list-mode event has nothing to point the iframe at.
      (PLAN_FIRST && sel.unit
        ? '<iframe class="exb-stand" src="' + esc(API_BASE) + '/floorplan?booth=' + encodeURIComponent(sel.unit) +
          '&pick=any&embed=1&lang=' + ${scriptJson(LANG)} + '" title="' + esc(${J('Booth')}) + '"></iframe>'
        : '') +
      '<h3>' + (apply ? ${J('Apply for')} : ${J('Buy')}) + ' ' + esc(p.name) + '</h3>' +
      '<p class="exb-sub">' + (picked ? ${J('Booth')} + ' ' + esc(picked) + ' · ' : '') + esc(p.currency) + ' ' + money(p.price) + '</p>' +
      '<label>' + ${J('Company name')} + ' *</label><input type="text" id="f-co" autocomplete="organization" />' +
      '<div class="exb-row">' +
        '<div><label>' + ${J('Your name')} + '</label><input type="text" id="f-name" autocomplete="name" /></div>' +
        '<div><label>' + ${J('Email')} + ' *</label><input type="email" id="f-email" autocomplete="email" /></div>' +
      '</div>' +
      '<div class="exb-row">' +
        '<div><label>' + ${J('Phone')} + '</label><input type="tel" id="f-phone" autocomplete="tel" /></div>' +
        (apply ? '' : '<div><label>' + ${J('Tax ID')} + '</label><input type="text" id="f-tax" /></div>') +
      '</div>' +
      (apply ? FIELDS.map(fieldInput).join('') : '') +
      (apply ? '' :
        '<label>' + ${J('Commercial register')} + '</label><input type="text" id="f-cr" />' +
        '<label>' + ${J('How would you like to pay?')} + '</label><select id="f-prov">' +
          METHODS.map(function(m){ return '<option value="' + esc(m.id) + '">' + esc(m.label || m.provider) + '</option>'; }).join('') +
        '</select>' +
        (METHODS.length ? '' : '<p class="exb-note">' + ${J('No payment method is available for this event yet — please contact the organizer.')} + '</p>') +
        '<label class="exb-terms"><input type="checkbox" id="f-terms" /><span>' + ${J('I have read and accept the exhibitor terms and conditions.')} + '</span></label>') +
      '<div class="exb-err" id="f-err"></div>' +
      '<div style="display:flex;gap:8px;margin-top:18px;">' +
        '<button class="exb-ghost" data-close>' + ${J('Cancel')} + '</button>' +
        '<button class="exb-cta" id="f-submit" style="flex:1">' + (apply ? ${J('Submit application')} : ${J('Continue to payment')}) + '</button>' +
      '</div>' +
      (apply ? '<p class="exb-note">' + ${J("The organizer reviews applications and will email you if you're approved. Nothing is charged now and no space is held yet.")} + '</p>' : ''));
    qs('#f-submit').addEventListener('click', apply ? submitApply : submitCheckout);
  }

  function fail(msg){
    var e = qs('#f-err'); if (e) { e.textContent = msg; e.style.display = 'block'; }
    var b = qs('#f-submit'); if (b) { b.disabled = false; b.textContent = sel.pkg.sales_mode === 'approval_first' ? ${J('Submit application')} : ${J('Continue to payment')}; }
  }
  function busy(){ var b = qs('#f-submit'); if (b) { b.disabled = true; b.textContent = ${J('Working…')}; } var e = qs('#f-err'); if (e) e.style.display = 'none'; }

  function submitApply(){
    if (PREVIEW) return fail(${J('Preview: applications are not submitted from the editor.')});
    busy();
    fetch(API_BASE + '/api/exhibit/apply', {
      method:'POST', headers:{'Content-Type':'application/json'}, credentials:'include',
      body: JSON.stringify({
        event_package_id: sel.pkg.id,
        preferred_unit_ids: sel.unit ? [sel.unit] : [],
        company_name: (qs('#f-co')||{}).value, contact_name: (qs('#f-name')||{}).value,
        contact_email: (qs('#f-email')||{}).value, contact_phone: (qs('#f-phone')||{}).value,
        form_response: collectAnswers()
      })
    }).then(function(r){ return r.json().then(function(d){ return { ok:r.ok, d:d }; }); })
      .then(function(x){
        if (!x.ok) throw new Error(x.d.error || ${J('Could not submit')});
        open('<div class="exb-done"><h3>' + ${J('Application received')} + '</h3>' +
             '<p class="exb-sub" style="text-align:center">' + ${J("We've sent a copy to")} + ' ' + esc((qs('#f-email')||{}).value) + '. ' +
             ${J('The organizer will review it and email you either way.')} + '</p>' +
             '<button class="exb-ghost" style="margin-top:18px" data-close>' + ${J('Close')} + '</button></div>');
      }).catch(function(err){ fail(err.message); });
  }

  function submitCheckout(){
    if (PREVIEW) return fail(${J('Preview: this is where the payment starts. No order is created.')});
    if (!qs('#f-terms') || !qs('#f-terms').checked) return fail(${J('Please accept the terms to continue.')});
    if (!METHODS.length) return fail(${J('No payment method is available for this event yet.')});
    busy();
    fetch(API_BASE + '/api/exhibit/checkout', {
      method:'POST', headers:{'Content-Type':'application/json'}, credentials:'include',
      body: JSON.stringify({
        event_package_id: sel.pkg.id, event_booth_unit_id: sel.unit,
        provider_id: (qs('#f-prov')||{}).value,
        company_name: (qs('#f-co')||{}).value, contact_name: (qs('#f-name')||{}).value,
        contact_email: (qs('#f-email')||{}).value, contact_phone: (qs('#f-phone')||{}).value,
        tax_id: (qs('#f-tax')||{}).value, commercial_register: (qs('#f-cr')||{}).value,
        terms_accepted: true, terms_version: 'v1'
      })
    }).then(function(r){ return r.json().then(function(d){ return { ok:r.ok, d:d }; }); })
      .then(function(x){
        if (!x.ok) throw new Error(x.d.error || ${J('Could not start payment')});
        window.location.href = x.d.redirect_url;
      }).catch(function(err){ fail(err.message); });
  }

  loadMethods();
  loadFormFields();
})();
</script>
</body>
</html>`;
}

// Bank transfer landing page. The buyer arrives here instead of a gateway,
// because there is no gateway — this IS the handoff.
export function renderTransferHtml({ event, order, account, note, lang = 'en' }) {
  LANG = lang === 'ar' && event.arabic_enabled !== false ? 'ar' : 'en';
  const primary = event.primary_color || '#6c47ff';
  const bg      = event.bg_color      || '#0f0a1a';
  const surface = event.surface_color || '#1a1030';
  const text    = event.text_color    || '#ffffff';
  const font    = fontFor(LANG, event.font_family || 'Inter');
  // `key` drives the Reference highlight below, so it stays English while
  // `label` is what the buyer reads.
  const rows = [
    ['Bank', T('Bank'), account.bank_name],
    ['Account name', T('Account name'), account.account_name],
    account.iban ? ['IBAN', T('IBAN'), account.iban]
                 : ['Account number', T('Account number'), account.account_number],
    account.swift ? ['SWIFT', T('SWIFT'), account.swift] : null,
    ['Amount', T('Amount'), `${order.currency} ${Number(order.total).toLocaleString()}`],
    // Short and quotable: this is transcribed by hand into a bank form and read
    // back off a statement that may truncate it.
    ['Reference', T('Reference'), order.payment_reference || order.invoice_number || order.id],
  ].filter(Boolean);

  return `<!DOCTYPE html>
<html lang="${escAttr(LANG)}" dir="${dirFor(LANG)}"><head>
<meta charset="UTF-8" /><meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${esc(T('Payment instructions'))} — ${esc(event.title || '')}</title>
<link href="https://fonts.googleapis.com/css2?family=${encodeURIComponent(font)}:wght@400;600;700;800&display=swap" rel="stylesheet" />
<style>
* { box-sizing:border-box; margin:0; padding:0; }
body { background:${bg}; color:${text}; font-family:'${font}',sans-serif; line-height:1.55; }
.w { max-width:560px; margin:0 auto; padding:48px 20px 80px; }
h1 { font-size:26px; font-weight:800; letter-spacing:-.02em; margin-bottom:6px; }
.sub { color:color-mix(in srgb, ${text} 62%, transparent); font-size:14.5px; margin-bottom:26px; }
.card { background:${surface}; border:1px solid color-mix(in srgb, ${text} 14%, transparent); border-radius:16px; padding:22px; }
table { width:100%; border-collapse:collapse; }
td { padding:11px 0; border-bottom:1px solid color-mix(in srgb, ${text} 10%, transparent); font-size:14px; vertical-align:top; }
tr:last-child td { border-bottom:none; }
td:first-child { color:color-mix(in srgb, ${text} 55%, transparent); font-size:12.5px; font-weight:600; width:38%; }
td:last-child { font-weight:700; word-break:break-all; }
.ref { background:color-mix(in srgb, ${primary} 22%, transparent); border-radius:8px; padding:2px 8px; display:inline-block; }
.warn { background:color-mix(in srgb, #ffa345 16%, transparent); border:1px solid color-mix(in srgb,#ffa345 38%,transparent); border-radius:12px; padding:13px 15px; font-size:13px; margin-top:18px; line-height:1.6; }
.note { font-size:12.5px; color:color-mix(in srgb, ${text} 45%, transparent); margin-top:18px; line-height:1.6; }
</style></head><body>
<div class="w">
  <h1>${esc(T('Almost there'))}</h1>
  <p class="sub">${esc(T('Transfer the amount below, then send us the receipt.'))} ${esc(T('Your booth is held until'))} ${order.hold_expires_at ? esc(new Date(order.hold_expires_at).toDateString()) : esc(T('the deadline'))}.</p>
  <div class="card">
    <table>${rows.map(([key, label, v]) => `<tr><td>${esc(label)}</td><td>${key === 'Reference' ? `<span class="ref">${esc(v)}</span>` : esc(v)}</td></tr>`).join('')}</table>
  </div>
  <div class="warn"><b>${esc(T('Quote the reference'))}</b> ${esc(T("on the transfer. Without it we can't match your payment to your booth, and confirmation will be delayed."))}</div>
  ${note ? `<p class="note">${esc(note)}</p>` : ''}
  <p class="note">${esc(T("Once the transfer has cleared we'll confirm your booth by email and send you a link to upload your artwork and staff details."))}</p>
</div>
</body></html>`;
}
