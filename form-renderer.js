// form-renderer.js
// Server-side renderer for the registration form.
// Used by:
//   - /dashboard/api/events/:id/form/preview  (editor live preview)
//   - section-renderer.js renderRegistrationForm()  (public page)
//   - POST /registrants server-side logic evaluation
//
// No external dependencies.

import { readFileSync } from 'fs';
import { t, tf, localize, fontFor } from './i18n.js';
import { evaluateLogic } from './form-logic.js';
import { fieldTypeDef, FIELD_READERS } from './form-fields.js';
import { parseNationalId } from './national-id.js';
import { PROVIDER_ICONS } from './share-card.js';
import { FREEMAIL_DOMAINS } from './payments/pricing.js';
import { settingsOf } from './personalize.js';
import { scriptJson } from './script-json.js';

// The same evaluator, as text, for the browser. Read once at module load and
// stripped of its `export` keywords — there is no bundler here, and shipping a
// second hand-written copy is exactly how the two drifted apart before.
// form-logic.js is required to have no imports and to declare every export as a
// top-level `function`; scripts/test-form-logic.mjs asserts both, and asserts
// this inlined copy behaves identically to the imported one.
const FORM_LOGIC_SRC = readFileSync(new URL('./form-logic.js', import.meta.url), 'utf8')
  .replace(/^export\s+/gm, '');

// ── safety helpers ────────────────────────────────────────

function esc(str) {
  if (str == null) return '';
  return String(str).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}
function escAttr(str) { return esc(str); }

// ── language ──────────────────────────────────────────────
// Module-level flag set by renderFormHtml, matching how section-renderer.js
// carries language. Every renderer below is synchronous, so no request can
// observe another's language. validateSubmission is exported and called
// independently of rendering, so it takes lang as an explicit argument.
let LANG = 'en';
function T(s) { return t(LANG, s); }
// Translated string as a JS literal, for the inlined client script. The
// dictionary stays on the server; only the resolved strings ship. JSON.stringify
// handles the quoting, so Arabic text containing an apostrophe can't break out.
function J(s) { return JSON.stringify(T(s)); }
// A member/student type's email domains (payments/pricing.js#emailMeetsProof).
const proofOf = (t) => (Array.isArray(t.proof_email_domains) ? t.proof_email_domains : []).filter(Boolean);

// The "I'm attending" buttons (routes/share.js). One client function for both
// thank-you screens — the free form's and the paid return page's — so they
// cannot drift. `share` is shareOffer(event): null draws nothing at all, and
// the buttons appear only once the server has handed back a share_grant.
function shareJs(share) {
  if (!share) return 'function evcShare(){}';
  return `function evcShare(el, grant){
  if (!el || !grant) return;
  var P = ${JSON.stringify(share.providers)}, O = ${JSON.stringify(share.origin)}, I = ${JSON.stringify(PROVIDER_ICONS)};
  var h = document.createElement('p'); h.className = 'erf-share-h'; h.textContent = ${J('Tell your network you are going')};
  var row = document.createElement('div'); row.className = 'erf-share';
  P.forEach(function(p){
    var b = document.createElement('button'); b.type = 'button'; b.className = 'erf-share-btn erf-share-' + p.id;
    // The icon is our own constant; the label goes in as text.
    b.innerHTML = I[p.id] || ''; b.appendChild(document.createTextNode(${J('Share on')} + ' ' + p.label));
    b.addEventListener('click', function(){
      window.open(O + '/share/start/' + p.id + '?g=' + encodeURIComponent(grant), 'evenclo_share', 'width=620,height=780');
    });
    row.appendChild(b);
  });
  el.appendChild(h); el.appendChild(row);
}`;
}
const SHARE_CSS = `.erf-share-h { margin-top: 22px; font-weight: 700; }
.erf-share { display: flex; gap: 10px; justify-content: center; flex-wrap: wrap; margin-top: 10px; }
.erf-share-btn { display: inline-flex; align-items: center; gap: 8px; border: 0; border-radius: 50px; padding: 10px 20px; font: inherit; font-weight: 700; font-size: 14px; color: #fff; cursor: pointer; }
.erf-share-linkedin { background: #0a66c2; } .erf-share-x { background: #000; }`;

// A field's translatable text, resolved once so no per-field-type renderer has
// to know about languages. Order: the tenant's own translation, then the
// dictionary (which covers built-ins like "Full name" with nothing stored),
// then the English source.
const FIELD_TEXT_KEYS = ['label', 'placeholder', 'helper_text'];
function localizeField(field, lang = LANG) {
  if (!field) return field;
  const out = localize(field, lang, FIELD_TEXT_KEYS);
  // Options are translated BY INDEX and only their label: `value` is the answer
  // that gets stored and matched by conditional logic, so it must never change.
  if (Array.isArray(field.options)) {
    const tr = (lang !== 'en' && field.i18n && field.i18n[lang] && field.i18n[lang].options) || null;
    out.options = field.options.map((o, i) => {
      const label = (tr && tr[i]) || t(lang, o.label);
      return label === o.label ? o : { ...o, label };
    });
  }
  return out;
}

// ── logic evaluator ───────────────────────────────────────
// Lives in form-logic.js so the browser runs the same code (buildClientJs
// inlines that file's source). It used to be written twice and had drifted.

/**
 * Server-side submission validation.
 * Returns { ok: true } or { ok: false, errors: {field_id: message} }
 */
export function validateSubmission(fields, rawValues, attendeeTypeId, lang = 'en') {
  const { visibleIds, requiredIds, disqualified, disqualifyMessage } =
    evaluateLogic(fields, rawValues, attendeeTypeId);
  // A disqualifying answer stops the submission outright — the client hides the
  // submit button, but the client is never what we trust.
  if (disqualified) {
    return { ok: false, disqualified: true,
      message: disqualifyMessage || t(lang, 'Thanks — unfortunately this event is not a match for your answers.'),
      errors: {} };
  }
  const errors = {};

  for (const field of fields) {
    if (!visibleIds.has(field.id)) continue;  // hidden — skip entirely
    const val = rawValues[field.id];
    const isEmpty = val == null || val === '' || (Array.isArray(val) && !val.length);
    // The message interpolates the field's label, so it has to be the label the
    // attendee actually saw — otherwise an Arabic form reports errors against
    // English field names.
    const name = localizeField(field, lang).label;

    if (requiredIds.has(field.id) && isEmpty) {
      errors[field.id] = tf(lang, '{field} is required', { field: name });
      continue;
    }
    if (isEmpty) continue;

    const v = field.validation || {};
    const def = fieldTypeDef(field.field_type);
    // min/max LENGTH, only for the types whose editor offers length limits.
    // Number and rating keep their RANGE in the same two keys, and this used
    // to read those as lengths too: a Number field with a minimum of 1970
    // demanded 1970 characters and refused every answer.
    if ((def.validation || []).includes('min') && v.min && String(val).length < v.min) {
      errors[field.id] = tf(lang, '{field} must be at least {n} characters', { field: name, n: v.min });
    }
    if ((def.validation || []).includes('max') && v.max && String(val).length > v.max) {
      errors[field.id] = tf(lang, '{field} must be at most {n} characters', { field: name, n: v.max });
    }
    // Everything type-specific — email shape, number range, how many options —
    // is declared on the type itself (form-fields.js), so a new field type
    // brings its own rule instead of another `if` chain here.
    if (def.validate) {
      // The type interpolates and translates its own message through this tf,
      // which already knows the field's label in the attendee's language.
      const msg = def.validate(val, field, { tf: (str, vars) => tf(lang, str, { field: name, ...vars }), lang, parseNationalId });
      if (msg) errors[field.id] = msg;
    }
  }

  return Object.keys(errors).length ? { ok: false, errors } : { ok: true };
}

// ── field HTML renderers ──────────────────────────────────

function renderFieldHtml(rawField, value = '', opts = {}) {
  // Resolved once so the type's render() reads already-translated text.
  const field = localizeField(rawField);
  const id = `f_${field.id.replace(/-/g,'_')}`;
  // Built-ins carry a stable key so gatherBuyer() can find them by name in BOTH
  // single-page and multi-step forms. Everything else is addressed by uuid.
  const name = field.field_key || field.id;
  const def = fieldTypeDef(field.field_type);

  // Everything a field type needs, so form-fields.js can stay free of imports
  // and of any knowledge of how this module escapes or translates.
  const out = def.render({
    field, id, name, value, LANG,
    attrs: {
      required: field.required ? ' required' : '',
      placeholder: field.placeholder ? ` placeholder="${escAttr(field.placeholder)}"` : '',
      value: value ? ` value="${escAttr(value)}"` : '',
    },
    esc, escAttr, T, tf: (str, vars) => tf(LANG, str, vars),
  });

  // A type may override how its shell is drawn (a lone checkbox owns its label;
  // a heading has no shell at all).
  const input = typeof out === 'string' ? out : out.input;
  const wrap = (typeof out === 'string' ? def.wrap : (out.wrap || def.wrap)) || 'default';
  if (wrap === 'none') return input;
  return wrapField(field, input, id, { hideLabel: wrap === 'hide-label' });
}

function wrapField(field, inputHtml, id, { hideLabel = false } = {}) {
  if (field.field_type === 'hidden') {
    return `<div class="erf-field" data-field-id="${escAttr(field.id)}" data-field-type="${escAttr(field.field_type)}" style="display:none">${inputHtml}</div>`;
  }
  const req = field.required ? `<span class="erf-req" aria-hidden="true">*</span>` : '';
  const label = hideLabel ? '' : `<label class="erf-label" for="${id}">${esc(field.label)}${req}</label>`;
  const helper = field.helper_text && field.field_type !== 'consent'
    ? `<p class="erf-helper">${esc(field.helper_text)}</p>` : '';
  // Width is a 12-column span. 12 (the default) emits nothing, so a form that
  // has never been touched renders exactly the markup it always did.
  const w = [12, 6, 4, 3].includes(Number(field.width)) ? Number(field.width) : 12;
  const style = w === 12 ? '' : ` style="--erf-w:${w}"`;
  return `<div class="erf-field" data-field-id="${escAttr(field.id)}" data-field-type="${escAttr(field.field_type)}"${style}>${label}${helper}${inputHtml}<p class="erf-error" role="alert" aria-live="polite"></p></div>`;
}

// A `heading` field opens a group that runs until the next heading — the
// cheapest way to get real sections without a second table or a container field
// type nobody would find. group_style lives on the heading row.
// ponytail: flat groups only; add nesting if organizers actually ask for it.
function renderFieldGroups(list, render) {
  let out = '', open = false;
  for (const f of list) {
    if (f.field_type === 'heading') {
      if (open) { out += '</div>'; open = false; }
      const g = (f.group_style && typeof f.group_style === 'object') ? f.group_style : {};
      const cls = ['erf-group', g.box === 'card' ? 'erf-group--card' : '', g.divider ? 'erf-group--divider' : '']
        .filter(Boolean).join(' ');
      out += render(f);
      // A heading with no styling asked for stays a plain divider, as before.
      if (g.box === 'card' || g.divider || g.columns) { out += `<div class="${cls}">`; open = true; }
      continue;
    }
    out += render(f);
  }
  return out + (open ? '</div>' : '');
}

// ── full form HTML renderer ───────────────────────────────

// The :root block is generated by formVars() per render — the form gained its
// own design tokens (width, density, label placement, input style) and a fixed
// string of PLACEHOLDER swaps could not express them.
// theme.form.aside: the page splits into an info panel and the form. Sticky on
// wide screens; stacked above the form on a phone.
const ASIDE_CSS = `
body { padding: 0; }
.erf-page .erf-title { display: none; }
.erf-page { display: grid; grid-template-columns: minmax(320px, 0.9fr) minmax(0, 1.1fr); min-height: 100vh; }
.erf-page .erf-wrap { max-width: var(--erf-width); width: 100%; margin: 0 auto; padding: 72px 32px; }
.erf-aside { position: sticky; top: 0; align-self: start; min-height: 100vh; display: flex; flex-direction: column; gap: 18px;
  padding: 56px 48px; background: var(--erf-surface); border-inline-end: 1px solid var(--erf-border); overflow: hidden; }
.erf-aside-img { width: 100%; aspect-ratio: 16 / 10; object-fit: cover; border-radius: var(--erf-radius); }
.erf-aside-kicker { font-size: 12px; font-weight: 700; letter-spacing: .12em; text-transform: uppercase; color: var(--erf-accent); }
.erf-aside-title { font-size: clamp(40px, 5vw, 76px); line-height: .92; text-transform: uppercase; font-weight: 400; }
.erf-aside-body { color: var(--erf-muted); font-size: 15px; max-width: 46ch; }
.erf-aside-list { display: grid; grid-template-columns: 1fr 1fr; gap: 1px; background: var(--erf-border); border: 1px solid var(--erf-border); border-radius: var(--erf-radius); overflow: hidden; }
.erf-aside-list div { background: var(--erf-surface); padding: 14px 16px; }
.erf-aside-list dt { font-size: 11px; letter-spacing: .1em; text-transform: uppercase; color: var(--erf-muted); }
.erf-aside-list dd { margin: 4px 0 0; font-weight: 700; }
.erf-aside-note { margin-top: auto; font-size: 13px; color: var(--erf-muted); }
@media (max-width: 860px) {
  .erf-page { grid-template-columns: 1fr; }
  .erf-aside { position: static; min-height: 0; padding: 32px 22px; border-inline-end: 0; border-bottom: 1px solid var(--erf-border); }
  .erf-page .erf-wrap { padding: 32px 22px; }
}
`;

const ASIDE_EMBED_CSS = `
.erf-page { min-height: 0; }
.erf-aside { position: static; min-height: 0; }
.erf-page .erf-wrap { padding-top: 56px !important; }
`;

// theme.form.success: the thank-you becomes a pass with a perforated stub.
const PASS_CSS = `
.erf-success { text-align: start; padding: 8px 0 0; }
.erf-pass { border-radius: calc(var(--erf-radius) * 2); overflow: hidden; background: var(--erf-text); color: var(--erf-bg);
  animation: erf-pass-in .7s cubic-bezier(.22,.61,.36,1) both; }
.erf-pass-top { padding: 32px 30px 26px; background: var(--erf-primary); color: var(--erf-text); position: relative; }
.erf-pass-kicker { font-size: 12px; font-weight: 700; letter-spacing: .14em; text-transform: uppercase; opacity: .75; }
.erf-pass-title { font-size: clamp(38px, 6vw, 60px) !important; line-height: .95; margin: 8px 0 10px !important; font-weight: 400; text-transform: uppercase; }
.erf-pass-body { font-size: 15px; color: inherit !important; opacity: .85; max-width: 44ch; }
.erf-pass-stub { position: relative; display: grid; grid-template-columns: 1fr 1fr; gap: 16px 20px; padding: 26px 30px;
  border-top: 2px dashed color-mix(in srgb, var(--erf-bg) 35%, transparent); }
.erf-pass-stub::before, .erf-pass-stub::after { content: ''; position: absolute; top: -13px; width: 24px; height: 24px; border-radius: 50%; background: var(--erf-bg); }
.erf-pass-stub::before { left: -12px; } .erf-pass-stub::after { right: -12px; }
.erf-pass-stub span { display: block; font-size: 11px; letter-spacing: .1em; text-transform: uppercase; opacity: .6; }
.erf-pass-stub strong { display: block; font-size: 16px; margin-top: 3px; }
.erf-pass-steps { margin: 0; padding: 0 30px 28px 52px; font-size: 14px; opacity: .85; display: grid; gap: 6px; }
@keyframes erf-pass-in { from { opacity: 0; transform: translateY(18px) rotate(-1.5deg); } to { opacity: 1; transform: none; } }
@media (prefers-reduced-motion: reduce) { .erf-pass { animation: none; } }
`;

const FORM_CSS = `
*, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
body { font-family: var(--erf-font); background: var(--erf-bg); color: var(--erf-text); line-height: 1.6; padding: 0; }
.erf-wrap { max-width: var(--erf-width, 580px); margin: 0 auto; padding: 32px 20px 60px; }
/* Fields sit on a 12-column grid and span all 12 unless told otherwise, so a
   form that sets no widths is laid out exactly as it was before the grid. */
.erf-step, .erf-fields { display: grid; grid-template-columns: repeat(12, minmax(0, 1fr));
  column-gap: var(--erf-gap, 16px); align-content: start; }
.erf-field { grid-column: span var(--erf-w, 12); }
.erf-step-title, .erf-heading-block, .erf-group { grid-column: 1 / -1; }
@media (max-width: 560px) { .erf-field { grid-column: span 12; } }
/* A heading field opens a group that runs to the next heading. */
.erf-group { display: grid; grid-template-columns: repeat(12, minmax(0, 1fr));
  column-gap: var(--erf-gap, 16px); }
.erf-group--card { background: var(--erf-surface); border: 1px solid var(--erf-border);
  border-radius: var(--erf-radius); padding: 20px; margin-bottom: 16px; }
.erf-group--divider { border-top: 1px solid var(--erf-border); padding-top: 20px; margin-top: 4px; }
/* Label placement is a token, not a rewrite of every field's markup. */
.erf--labels-inline .erf-field { display: grid; grid-template-columns: 34% 1fr; align-items: baseline; column-gap: 12px; }
.erf--labels-inline .erf-field > .erf-error { grid-column: 2; }
.erf--labels-hidden .erf-label { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
.erf--inputs-filled input, .erf--inputs-filled select, .erf--inputs-filled textarea { background: var(--erf-surface); border-color: transparent; }
.erf--inputs-underline input, .erf--inputs-underline select, .erf--inputs-underline textarea {
  border-width: 0 0 1px 0; border-radius: 0; padding-inline: 0; background: transparent; }
.erf--compact .erf-field { margin-bottom: 10px; }
.erf--compact input, .erf--compact select, .erf--compact textarea { padding: 8px 12px; }
.erf-title { font-size: 22px; font-weight: 800; margin-bottom: 24px; }
.erf-progress { display: flex; gap: 0; margin-bottom: 28px; }
.erf-progress-step { flex: 1; text-align: center; }
.erf-progress-step-inner { font-size: 11.5px; color: var(--erf-muted); padding-bottom: 8px; border-bottom: 2px solid var(--erf-border); }
.erf-progress-step.active .erf-progress-step-inner { color: var(--erf-accent); border-color: var(--erf-accent); font-weight: 700; }
.erf-progress-step.done   .erf-progress-step-inner { border-color: var(--erf-primary); color: var(--erf-primary); }
.erf-step { display: none; }
.erf-step.active { display: block; }
.erf-step-title { font-size: 15px; font-weight: 700; color: var(--erf-text); margin-bottom: 18px; padding-bottom: 10px; border-bottom: 1px solid var(--erf-border); }
.erf-field { margin-bottom: 16px; }
.erf-label { display: block; font-size: 13px; font-weight: 600; color: var(--erf-text); margin-bottom: 5px; }
.erf-req { color: var(--erf-accent); margin-left: 2px; }
.erf-helper { font-size: 12px; color: var(--erf-muted); margin-bottom: 5px; line-height: 1.5; }
input[type=text], input[type=email], input[type=tel], input[type=url],
input[type=number], input[type=date], input[type=time],
select, textarea {
  width: 100%; background: var(--erf-surface); border: 1px solid var(--erf-border);
  border-radius: var(--erf-radius); color: var(--erf-text); font-family: var(--erf-font);
  font-size: 14px; padding: 10px 12px; transition: border-color .15s; appearance: none;
}
input:focus, select:focus, textarea:focus { outline: none; border-color: var(--erf-accent); }
select { background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='8' viewBox='0 0 12 8'%3E%3Cpath d='M1 1l5 5 5-5' stroke='%23888' stroke-width='1.5' fill='none' stroke-linecap='round'/%3E%3C/svg%3E"); background-repeat: no-repeat; background-position: right 12px center; padding-right: 32px; }
textarea { resize: vertical; min-height: 90px; }
input[type=date]::-webkit-calendar-picker-indicator { filter: invert(0.6); cursor: pointer; }
input[type=file] { padding: 8px; cursor: pointer; }
.erf-option-group { display: flex; flex-direction: column; gap: 8px; }
.erf-option { display: flex; align-items: flex-start; gap: 9px; font-size: 14px; cursor: pointer; }
.erf-option input { margin-top: 2px; accent-color: var(--erf-accent); flex-shrink: 0; width: 16px; height: 16px; }
.erf-single-check { font-size: 14px; }
.erf-date-range { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.erf-date-range > div { flex: 1; min-width: 130px; }
.erf-date-sep { color: var(--erf-muted); flex-shrink: 0; }
.erf-rating { display: flex; gap: 4px; flex-direction: row-reverse; justify-content: flex-end; }
.erf-star-label input { display: none; }
.erf-star-label span { font-size: 28px; color: var(--erf-border); cursor: pointer; transition: color .1s; }
.erf-rating:hover .erf-star-label span,
.erf-star-label:hover ~ .erf-star-label span { color: var(--erf-accent); }
.erf-rating input:checked ~ .erf-star-label span { color: var(--erf-accent); }
.erf-matrix { width: 100%; border-collapse: collapse; font-size: 13px; }
.erf-matrix th, .erf-matrix td { padding: 8px 10px; text-align: center; border: 1px solid var(--erf-border); }
.erf-matrix th { background: var(--erf-surface); font-weight: 600; color: var(--erf-muted); }
.erf-matrix td:first-child { text-align: left; color: var(--erf-text); }
.erf-matrix input[type=radio] { accent-color: var(--erf-accent); width: 16px; height: 16px; }
.erf-consent { background: var(--erf-surface); border: 1px solid var(--erf-border); border-radius: var(--erf-radius); padding: 14px; }
.erf-consent-body { font-size: 13px; color: var(--erf-muted); margin-bottom: 10px; line-height: 1.6; }
.erf-consent-check { font-size: 14px; }
.erf-heading-block { margin-bottom: 20px; margin-top: 8px; }
.erf-heading { font-size: 17px; font-weight: 700; color: var(--erf-text); margin-bottom: 4px; }
.erf-heading-sub { font-size: 13px; color: var(--erf-muted); }
.erf-consent { margin-top: 4px; }
.erf-check { display: flex; align-items: flex-start; gap: 9px; cursor: pointer; font-size: 13.5px; line-height: 1.5; }
.erf-check input { margin-top: 3px; flex-shrink: 0; width: auto; }
.erf-consent-note { font-size: 11.5px; opacity: .55; margin: 5px 0 0 26px; }
.erf-error { font-size: 12px; color: #ff5e7e; margin-top: 4px; display: none; }
.erf-disqualified { margin-top: 18px; padding: 14px 16px; border-radius: var(--erf-radius);
  border: 1px solid var(--erf-border); background: color-mix(in srgb, var(--erf-text) 5%, transparent);
  font-size: 14px; line-height: 1.55; }
.erf-field.has-error input, .erf-field.has-error select, .erf-field.has-error textarea { border-color: #ff5e7e; }
.erf-field.has-error .erf-error { display: block; }
.erf-nav { display: flex; justify-content: space-between; align-items: center; margin-top: 24px; gap: 10px; }
.erf-btn { display: inline-flex; align-items: center; justify-content: center; padding: 11px 28px; border-radius: 50px; font-family: var(--erf-font); font-weight: 700; font-size: 14px; border: 2px solid transparent; cursor: pointer; transition: transform .15s, box-shadow .15s; text-decoration: none; white-space: nowrap; }
.erf-btn:hover { transform: translateY(-1px); }
.erf-btn-primary { background: var(--erf-accent); color: #0a0515; box-shadow: 0 4px 16px color-mix(in srgb, var(--erf-accent) 40%, transparent); }
.erf-btn-secondary { background: var(--erf-surface); color: var(--erf-text); border-color: var(--erf-border); }
.erf-btn-block { width: 100%; }
.erf-btn:disabled { opacity: .5; cursor: not-allowed; transform: none; }
.erf-global-error { color: #ff5e7e; font-size: 13px; margin-top: 12px; display: none; }
.erf-success { text-align: center; padding: 48px 0; display: none; }
.erf-success-icon { width: 60px; height: 60px; border-radius: 50%; background: color-mix(in srgb, var(--erf-accent) 15%, transparent); color: var(--erf-accent); font-size: 26px; line-height: 60px; margin: 0 auto 16px; }
.erf-success h2 { font-size: 20px; font-weight: 800; margin-bottom: 8px; }
.erf-success p { font-size: 14px; color: var(--erf-muted); }
${SHARE_CSS}
.erf-type-selector { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 10px; margin-bottom: 24px; }
.erf-type-card { background: var(--erf-surface); border: 2px solid var(--erf-border); border-radius: 10px; padding: 14px 16px; cursor: pointer; text-align: center; transition: border-color .15s, transform .15s; }
.erf-type-card:hover { border-color: var(--erf-accent); transform: translateY(-2px); }
.erf-type-card.selected { border-color: var(--erf-accent); background: color-mix(in srgb, var(--erf-accent) 8%, var(--erf-surface)); }
.erf-type-card-name { font-size: 14px; font-weight: 700; color: var(--erf-text); margin-bottom: 3px; }
.erf-type-card-desc { font-size: 12px; color: var(--erf-muted); }
.erf-party-row-err { font-size: 12px; color: #ff5e7e; margin: 4px 0 0; }
.erf-party-row-err:empty { display: none; }
.erf-party-row.has-error input[data-p=email] { border-color: #ff5e7e; }
.erf-type-card-note { font-size: 11.5px; color: var(--erf-muted); margin-top: 6px; }
.erf-type-card-full { color: #ff5e7e; font-weight: 700; }
.erf-type-card.erf-type-full { opacity: .55; cursor: not-allowed; }
.erf-type-card.erf-type-full:hover { border-color: var(--erf-border); transform: none; }
.erf-type-closed { font-size: 14px; font-weight: 700; color: #ff5e7e; margin: 0 0 16px; }
.erf-type-card-price { font-size: 13px; font-weight: 700; color: var(--erf-accent); margin-top: 4px; }
.erf-ticket-phase, .erf-pay-phase { margin-top: 4px; }
.erf-ticket-card { border: 2px solid var(--erf-border); border-radius: 12px; padding: 14px 16px; margin-bottom: 10px; cursor: pointer; display: flex; align-items: center; gap: 14px; transition: border-color .12s; }
.erf-ticket-card:hover { border-color: var(--erf-primary); }
.erf-ticket-card.selected { border-color: var(--erf-primary); box-shadow: 0 0 0 3px color-mix(in srgb, var(--erf-primary) 22%, transparent); }
.erf-ticket-card .erf-tc-main { flex: 1; min-width: 0; }
.erf-ticket-card .erf-tc-name { font-weight: 700; font-size: 15px; }
.erf-ticket-card .erf-tc-desc { font-size: 12.5px; color: var(--erf-muted); margin-top: 2px; }
.erf-ticket-card .erf-tc-price { font-weight: 800; font-size: 16px; color: var(--erf-accent); white-space: nowrap; }
.erf-tc-price.free { color: #3ddc97; }
.erf-qty { display: flex; align-items: center; gap: 8px; margin-top: 10px; }
.erf-qty button { width: 30px; height: 30px; border-radius: 7px; border: 1px solid var(--erf-border); background: var(--erf-surface); color: var(--erf-text); font-size: 16px; cursor: pointer; }
.erf-qty input { width: 54px; text-align: center; }
.erf-party-phase { margin-top: 4px; }
.erf-party-row { border: 1px solid var(--erf-border); border-radius: 12px; padding: 12px 14px; margin-bottom: 10px; }
.erf-party-row .erf-party-n { font-size: 11.5px; font-weight: 800; letter-spacing: .05em; text-transform: uppercase; color: var(--erf-muted); margin-bottom: 8px; }
.erf-party-grid { display: grid; gap: 8px; }
@media (min-width: 520px) { .erf-party-grid { grid-template-columns: 1fr 1fr; } }
.erf-pay-method { border: 2px solid var(--erf-border); border-radius: 10px; padding: 12px 14px; margin-bottom: 8px; cursor: pointer; display: flex; align-items: center; gap: 10px; font-weight: 600; }
.erf-pay-method.selected { border-color: var(--erf-primary); }
.erf-pay-summary { background: var(--erf-surface); border: 1px solid var(--erf-border); border-radius: 12px; padding: 14px 16px; margin-bottom: 16px; }
.erf-pay-summary .erf-pay-row { display: flex; justify-content: space-between; font-size: 13px; padding: 3px 0; color: var(--erf-muted); }
.erf-pay-summary .erf-pay-total { display: flex; justify-content: space-between; font-size: 16px; font-weight: 800; color: var(--erf-text); border-top: 1px solid var(--erf-border); margin-top: 8px; padding-top: 10px; }
.erf-loading { text-align: center; color: var(--erf-muted); padding: 30px 0; font-size: 14px; }
@media (max-width: 480px) {
  .erf-wrap { padding: 20px 16px 48px; }
  .erf-type-selector { grid-template-columns: 1fr 1fr; }
}
`;

// WhatsApp consent. Only rendered when the event has WhatsApp switched on AND
// the form actually collects a phone -- asking permission to message a number
// you never captured is theatre, and consent you can't act on is worse than none.
function whatsappConsentHtml(event, fields, formId) {
  if (!event.whatsapp_enabled) return '';
  const hasPhone = (fields || []).some(f => f.field_key === 'phone' || f.field_type === 'phone');
  if (!hasPhone) return '';
  const label = T(event.whatsapp_consent_label
    || `Send my ticket and event updates to me on WhatsApp`);
  return `
      <div class="erf-field erf-consent">
        <label class="erf-check">
          <input type="checkbox" id="${formId}_wa" name="whatsapp_opt_in" />
          <span>${esc(label)}</span>
        </label>
        <p class="erf-consent-note">${esc(T('You can opt out at any time by replying STOP.'))}</p>
      </div>`;
}

export function renderFormHtml({ event, types, steps, fields, preview = false, previewApiBase = '', embed = false, invite = null, query = {}, lang = 'en', share = null, resume = null, currency = 'EGP', typeTaken = null }) {
  // The Exhibitor category belongs to the exhibitor portal's staff-badge flow,
  // never to the attendee form — otherwise a brand-new event whose only
  // category is Exhibitor silently registers every attendee as one. Filtered
  // here so /register, the ?embed=1 section and the editor preview all agree.
  types = (types || []).filter(t => !t.is_exhibitor);
  // An event that opted out of Arabic never serves an Arabic form.
  LANG = lang === 'ar' && event.arabic_enabled !== false ? 'ar' : 'en';
  // A field whose field_key matches a query param gets that param's value as
  // its initial value — e.g. ?unit=<id> populates the auto-provisioned
  // 'interested_unit' hidden field. Additive: nothing was ever prefilled
  // this way before, so no existing field's behavior changes.
  // A recovery link (recovery.js) fills in what was typed before, by field id.
  const resumed = (f) => resume && (f.field_key === 'email' ? resume.email : (resume.values || {})[f.id]);
  const prefillValue = (f) => resumed(f) != null ? String(resumed(f))
    : (f.field_key && query[f.field_key] != null) ? String(query[f.field_key]) : '';
  const primary  = event.primary_color  || '#6c47ff';
  const accent   = event.accent_color   || '#ffa345';
  const bg       = event.bg_color       || '#0f0a1a';
  const surface  = event.surface_color  || '#1a1030';
  const text     = event.text_color     || '#ffffff';
  // A Latin face renders Arabic as tofu, so fall back to Cairo.
  const font     = fontFor(LANG, event.font_family || 'Inter');
  const isMulti  = event.form_mode === 'multi' && steps.length > 0;
  const formId   = `erf_${Math.random().toString(36).slice(2,8)}`;
  // These two are tenant-authored but usually left at the default, so running
  // them through the dictionary translates the common case for free.
  const successMsg = esc(T(event.form_success_msg || "You're registered! Check your email for your QR ticket."));
  const submitLabel = esc(T(event.form_submit_label || 'Register'));
  const gfUrl    = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(font)}:wght@400;600;700;800&display=swap`;

  const design = (event.theme && typeof event.theme === 'object' ? event.theme : {}) || {};
  const formCfg = design.form || {};
  const num = (v, d) => (Number.isFinite(+v) ? +v : d);
  const safe = (v, allowed, d) => (allowed.includes(v) ? v : d);
  // The form's own tokens, on top of the event's colours. Absent = exactly the
  // values that were hardcoded here before, so an event with no theme renders
  // byte-identical.
  const rootCss = `:root {
  --erf-primary: ${primary};
  --erf-accent:  ${accent};
  --erf-bg:      ${bg};
  --erf-surface: ${surface};
  --erf-text:    ${text};
  --erf-muted:   color-mix(in srgb, ${text} 55%, transparent);
  --erf-border:  color-mix(in srgb, ${text} 14%, transparent);
  --erf-radius:  ${num(formCfg.radius, 8)}px;
  --erf-width:   ${num(formCfg.width, 580)}px;
  --erf-gap:     ${num(formCfg.gap, 16)}px;
  --erf-font:    '${font}', sans-serif;
}`;
  const shellClasses = [
    'erf-wrap',
    formCfg.density === 'compact' ? 'erf--compact' : '',
    formCfg.labels && formCfg.labels !== 'above' ? `erf--labels-${safe(formCfg.labels, ['inline', 'hidden'], 'above')}` : '',
    formCfg.inputs && formCfg.inputs !== 'outline' ? `erf--inputs-${safe(formCfg.inputs, ['filled', 'underline'], 'outline')}` : '',
  ].filter(Boolean).join(' ');
  // Same trust model as a page section's override_css: owner/admin authored,
  // stored as-is, appended last so it wins.
  const customCss = typeof formCfg.custom_css === 'string' ? formCfg.custom_css : '';
  // The page's display face on the form's title, when the theme names one, so
  // /register reads as the same site. Nothing is emitted without it.
  const displayRaw = design.fonts && design.fonts.display && design.fonts.display.family;
  const displayFont = typeof displayRaw === 'string' && /^[\w \-]{1,60}$/.test(displayRaw) ? fontFor(LANG, displayRaw) : '';
  const displayCss = displayFont && displayFont !== font
    ? `\n.erf-title, .erf-step-title, .erf-aside-title, .erf-pass-title { font-family: '${displayFont}', var(--erf-font); font-weight: 400; text-transform: uppercase; letter-spacing: 0.01em; }\n.erf-title { font-size: clamp(36px, 6vw, 64px); line-height: 0.95; }\n.erf-step-title { font-size: 22px; }\n`
    : '';
  // Optional side panel (theme.form.aside) and pass-style thank-you
  // (theme.form.success). Both are design data like the rest of theme.form;
  // absent, the page renders exactly as before.
  const asideCfg = formCfg.aside && typeof formCfg.aside === 'object' ? formCfg.aside : null;
  const successCfg = formCfg.success && typeof formCfg.success === 'object' ? formCfg.success : null;
  const tz = event.timezone || 'UTC';
  const fmtDay = (d, o) => { try { return new Date(d).toLocaleDateString(LANG === 'ar' ? 'ar-EG' : 'en-GB', { timeZone: tz, ...o }); } catch { return ''; } };
  const dateLine = event.starts_at
    ? (event.ends_at && fmtDay(event.ends_at, { day: 'numeric', month: 'short' }) !== fmtDay(event.starts_at, { day: 'numeric', month: 'short' })
        ? `${fmtDay(event.starts_at, { day: 'numeric' })}–${fmtDay(event.ends_at, { day: 'numeric', month: 'short', year: 'numeric' })}`
        : fmtDay(event.starts_at, { day: 'numeric', month: 'short', year: 'numeric' }))
    : '';
  const asideHtml = asideCfg ? `
  <aside class="erf-aside">
    ${asideCfg.image_url ? `<img class="erf-aside-img" src="${escAttr(asideCfg.image_url)}" alt="" />` : ''}
    ${asideCfg.kicker ? `<p class="erf-aside-kicker">${esc(T(asideCfg.kicker))}</p>` : ''}
    <h2 class="erf-aside-title">${esc(T(asideCfg.heading || event.title))}</h2>
    ${asideCfg.body ? `<p class="erf-aside-body">${esc(T(asideCfg.body))}</p>` : ''}
    ${Array.isArray(asideCfg.items) && asideCfg.items.length ? `<dl class="erf-aside-list">${asideCfg.items.slice(0, 8).map(it =>
      `<div><dt>${esc(T(it.label || ''))}</dt><dd>${esc(T(it.value || ''))}</dd></div>`).join('')}</dl>` : ''}
    ${asideCfg.note ? `<p class="erf-aside-note">${esc(T(asideCfg.note))}</p>` : ''}
  </aside>` : '';
  const successInner = successCfg ? `
    <div class="erf-pass">
      <div class="erf-pass-top">
        <p class="erf-pass-kicker">${esc(T(successCfg.kicker || "You're in"))}</p>
        <h2 class="erf-pass-title">${esc(T(successCfg.heading || "You're registered!"))}</h2>
        <p class="erf-pass-body">${successCfg.body ? esc(T(successCfg.body)) : successMsg}</p>
      </div>
      <div class="erf-pass-stub">
        <div><span>${esc(T('Event'))}</span><strong>${esc(event.title)}</strong></div>
        ${dateLine ? `<div><span>${esc(T('Dates'))}</span><strong>${esc(dateLine)}</strong></div>` : ''}
        ${event.venue_city ? `<div><span>${esc(T('City'))}</span><strong>${esc(event.venue_city)}</strong></div>` : ''}
        <div><span>${esc(T('Pass'))}</span><strong id="${formId}_pass_type">${esc(T('Registration'))}</strong></div>
      </div>
      ${Array.isArray(successCfg.steps) && successCfg.steps.length ? `<ol class="erf-pass-steps">${successCfg.steps.slice(0, 4).map(s => `<li>${esc(T(s))}</li>`).join('')}</ol>` : ''}
    </div>` : '';
  // In a section's frame the frame sizes itself to the content, so nothing may
  // be 100vh or sticky there, or the frame grows without end.
  const extraCss = (asideCfg ? ASIDE_CSS + (embed ? ASIDE_EMBED_CSS : '') : '') + (successCfg ? PASS_CSS : '');
  const css = rootCss + FORM_CSS + displayCss + extraCss + customCss;

  // ---- attendee type selector ----
  // What decides an answer before anyone types: a type that is full, nearly
  // full, or only for addresses at certain domains. Each used to surface only
  // as a refusal after the whole form was filled in. typeTaken is null in the
  // editor preview, which then shows no counts.
  const seatsLeft = (t) => (typeTaken && t.capacity != null) ? Math.max(0, t.capacity - (typeTaken[t.id] || 0)) : null;
  const typeNote = (t) => {
    const left = seatsLeft(t);
    const doms = proofOf(t);
    return [
      left === 0 ? `<div class="erf-type-card-note erf-type-card-full">${esc(T('Full'))}</div>`
        : left != null && left <= 10 ? `<div class="erf-type-card-note">${esc(T('{n} places left').replace('{n}', left))}</div>` : '',
      doms.length ? `<div class="erf-type-card-note">${esc(T('For email addresses at {domains}').replace('{domains}', doms.join(', ')))}</div>` : '',
    ].join('');
  };
  const onlyTypeFull = types.length === 1 && seatsLeft(types[0]) === 0;
  const typeSelector = types.length > 1 ? `
    <div id="${formId}_type_section">
      <div class="erf-step-title">${esc(T('Select your registration type'))}</div>
      <div class="erf-type-selector" id="${formId}_types">
        ${types.map(raw => { const t2 = localize(raw, LANG, ['name', 'description']); return `
          <div class="erf-type-card${seatsLeft(raw) === 0 ? ' erf-type-full' : ''}" data-type-id="${escAttr(raw.id)}" data-type-name="${escAttr(raw.name)}" role="button" tabindex="0"${seatsLeft(raw) === 0 ? ' aria-disabled="true"' : ''}>
            <div class="erf-type-card-name">${esc(t2.name)}</div>
            ${t2.description ? `<div class="erf-type-card-desc">${esc(t2.description)}</div>` : ''}
            <div class="erf-type-card-price">${Number(raw.price) > 0
              // The event's currency, as the ticket cards show it. This printed "$"
              // on every event, EGP ones included.
              ? `${esc(currency)} ${Number(raw.price).toLocaleString('en', { maximumFractionDigits: 2 })}` : esc(T('Free'))}</div>
            ${typeNote(raw)}
          </div>`; }).join('')}
      </div>
    </div>` : '';

  // ---- fields grouped by step ----
  let formBody = '';
  if (isMulti) {
    const progress = `
      <div class="erf-progress" id="${formId}_progress">
        ${steps.map((s, i) => `
          <div class="erf-progress-step${i===0?' active':''}" data-step-idx="${i}">
            <div class="erf-progress-step-inner">${esc(localize(s, LANG, ['title']).title)}</div>
          </div>`).join('')}
      </div>`;

    const stepDivs = steps.map((s, i) => {
      const stepFields = fields.filter(f => f.step_id === s.id);
      const fieldsHtml = renderFieldGroups(stepFields, f => renderFieldHtml(f, prefillValue(f), { preview }));
      return `
        <div class="erf-step${i===0?' active':''}" data-step-idx="${i}" id="${formId}_step_${i}">
          <div class="erf-step-title">${esc(localize(s, LANG, ['title']).title)}</div>
          ${fieldsHtml || `<p style="color:var(--erf-muted);font-size:13px;">${esc(T('No fields in this step yet.'))}</p>`}
        </div>`;
    }).join('');

    // Fields not assigned to any step go at the end
    const unassigned = fields.filter(f => !f.step_id && f.field_type !== 'hidden');
    const unassignedHtml = unassigned.length ? `
      <div class="erf-step" data-step-idx="${steps.length}" id="${formId}_step_${steps.length}">
        <div class="erf-step-title">${esc(T('Additional information'))}</div>
        ${renderFieldGroups(unassigned, f => renderFieldHtml(f, prefillValue(f), { preview }))}
        ${whatsappConsentHtml(event, fields, formId)}
      </div>` : '';
    // A hidden field with no (or a dangling) step_id must still exist in the
    // DOM for getVal() to find it — but rendering it inside the "Additional
    // information" step would spuriously create a visible-but-empty extra
    // step when it's the only unassigned field. It's display:none regardless
    // of where it sits, so render it outside the step system entirely.
    const hiddenOrphansHtml = fields
      .filter(f => f.field_type === 'hidden' && !steps.some(s => s.id === f.step_id))
      .map(f => renderFieldHtml(f, prefillValue(f), { preview })).join('');

    formBody = `${progress}${stepDivs}${unassignedHtml}${hiddenOrphansHtml}
      <input type="hidden" name="__attendee_type_id" id="${formId}_type_hidden" />
      <div class="erf-nav" id="${formId}_nav">
        <button type="button" class="erf-btn erf-btn-secondary" id="${formId}_back" style="display:none;">${esc(T('← Back'))}</button>
        <button type="button" class="erf-btn erf-btn-primary" id="${formId}_next">${esc(T('Next →'))}</button>
        <button type="submit" class="erf-btn erf-btn-primary" id="${formId}_submit" style="display:none;">${submitLabel}</button>
      </div>`;
  } else {
    // Single page. Built-ins are ordinary rows now (see migration 006), so they
    // render through the same path as everything else — which is what makes them
    // editable and reorderable, and what lets gatherBuyer() find them.
    const visibleHtml = renderFieldGroups(
      fields.filter(f => f.field_type !== 'hidden'),
      f => renderFieldHtml(f, prefillValue(f), { preview }));
    const hiddenHtml = fields
      .filter(f => f.field_type === 'hidden')
      .map(f => renderFieldHtml(f, prefillValue(f), { preview }))
      .join('');
    formBody = `<div class="erf-fields">${visibleHtml}${whatsappConsentHtml(event, fields, formId)}${hiddenHtml}</div>
      <input type="hidden" name="__attendee_type_id" id="${formId}_type_hidden" />
      <button type="submit" class="erf-btn erf-btn-primary erf-btn-block" id="${formId}_submit">${submitLabel}</button>`;
  }

  // ---- client-side JS (logic engine + form behaviour) ----
  const clientJs = buildClientJs({ formId, fields, types, isMulti, steps, preview, previewApiBase,
    submitLabelText: T(event.form_submit_label || 'Register'),
    // The "email me a link to finish" box: only where the organizer turned
    // recovery on, never on an invitation (it already is a link) or a preview.
    recovery: settingsOf(event).recovery && !invite && !preview });

  return `<!DOCTYPE html>
<html lang="${escAttr(LANG === 'ar' ? 'ar' : (event.locale||'en'))}" dir="${LANG === 'ar' || event.rtl ? 'rtl' : 'ltr'}">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${esc(T('Register'))} — ${esc(event.title)}</title>
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link href="${escAttr(gfUrl)}" rel="stylesheet" />${displayCss ? `
<link href="${escAttr(`https://fonts.googleapis.com/css2?family=${encodeURIComponent(displayFont)}&display=swap`)}" rel="stylesheet" />` : ''}
<style>${css}</style>
${embed ? `<script>
  // ?embed=1 opened on its own, not inside a section's frame: keep the event's
  // own background, or its light text sits on a white page.
  if (window.top === window) document.documentElement.classList.add('erf-standalone');
</script>
<style>
  /* Embedded inside a page-builder section: sit flush and inherit the page's
     own background instead of painting a full dark panel, and drop the second
     event title (the host page already shows one). */
  html:not(.erf-standalone), html:not(.erf-standalone) body { background: transparent !important; min-height: 0 !important; }
  body { padding: 0 !important; display: block !important; }
  .erf-wrap { padding-top: 0 !important; margin: 0 auto; }
  .erf-title { display: none !important; }
</style>` : ''}
</head>
<body>
${asideCfg ? '<div class="erf-page">' + asideHtml : ''}
<div class="${shellClasses}">
  <h1 class="erf-title">${esc(event.title)}</h1>
  ${typeSelector}
  ${onlyTypeFull ? `<p class="erf-type-closed" role="status">${esc(T('Registration is full.'))}</p>` : ''}
  <form id="${formId}" novalidate style="${types.length > 1 ? 'display:none;' : ''}">
    <div aria-hidden="true" style="position:absolute;left:-9999px;top:-9999px;height:0;width:0;overflow:hidden;">
      <!-- Nothing here autofill recognises: Chrome ignores autocomplete=off and filled a "Company website" trap, silently dropping real registrations. -->
      <label>Leave empty<input type="text" name="evc_hp" tabindex="-1" autocomplete="off" /></label>
    </div>
    ${formBody}
    <p class="erf-disqualified" id="${formId}_disqualified" role="status" aria-live="polite" style="display:none;"></p>
    <p class="erf-global-error" id="${formId}_global_err"></p>
  </form>
  <div class="erf-success" id="${formId}_success">${successInner || `
    <div class="erf-success-icon" aria-hidden="true">✓</div>
    <h2>${esc(T("You're registered!"))}</h2>
    <p>${successMsg}</p>`}
    <div id="${formId}_share"></div>
  </div>
</div>${asideCfg ? '\n</div>' : ''}
<script>
window.__ERF_T0 = window.__ERF_T0 || Date.now();
${shareJs(share)}
${clientJs}
</script>${successCfg ? `
<script>
// The pass on the thank-you names the type that was picked.
document.addEventListener('click', function (e) {
  var c = e.target.closest && e.target.closest('.erf-type-card');
  var out = document.getElementById(${JSON.stringify(`${formId}_pass_type`)});
  if (c && out) out.textContent = (c.querySelector('.erf-type-card-name') || c).textContent.trim();
});
</script>` : ''}
${resume ? `<script>
// A recovery link: pick the type they had picked, and say why the form is full.
(function(){
  var t = ${JSON.stringify(resume.attendee_type_id || '')};
  var c = t && document.querySelector('.erf-type-card[data-type-id="' + t + '"]');
  if (c) c.click();
  var w = document.querySelector('.erf-wrap');
  if (w) { var n = document.createElement('p'); n.className = 'erf-helper'; n.style.marginBottom = '14px';
    n.textContent = ${J('Welcome back. What you typed before is filled in.')}; w.insertBefore(n, w.firstChild); }
})();
</script>` : ''}
${invite ? `<script>
// Invited registration: name + email come from the invitation, prefilled and
// locked. The server also overrides them from the invite on submit, so this is
// UX, not the security boundary.
window.__INVITE_TOKEN = ${JSON.stringify(invite.token)};
(function(){
  var pre = ${JSON.stringify({ full_name: invite.full_name || '', email: invite.email || '' })};
  function lockField(selectors, val){
    var el = null;
    for (var i=0;i<selectors.length;i++){ el = document.querySelector(selectors[i]); if (el) break; }
    if (!el) return;
    if (val) el.value = val;
    el.readOnly = true;
    el.setAttribute('aria-readonly','true');
    el.style.opacity = '0.72';
    el.style.cursor = 'not-allowed';
  }
  lockField(['[name="full_name"]','input[autocomplete="name"]'], pre.full_name);
  lockField(['[name="email"]','input[type="email"]'], pre.email);
})();
</script>` : ''}
</body>
</html>`;
}

function buildClientJs({ formId, fields, types, isMulti, steps, preview, previewApiBase = '', submitLabelText = 'Register', recovery = false }) {
  // Serialize field rules for client-side evaluation
  const fieldData = fields.map(f => ({
    id: f.id,
    field_key: f.field_key || null,
    field_type: f.field_type,
    required: f.required,
    attendee_type_ids: f.attendee_type_ids,
    logic_rules: f.logic_rules || [],
    visible_options: f.visible_options || [],
  }));

  return `
(function() {
  var FIELDS = ${JSON.stringify(fieldData)};
  var TYPES  = ${scriptJson(types.map(t => ({id:t.id, name:localize(t, LANG, ['name']).name, proof: proofOf(t)})))};
  var IS_MULTI = ${isMulti};
  var STEPS = ${JSON.stringify((steps||[]).map(s=>({id:s.id, title:s.title})))};
  var PREVIEW = ${preview};
  var formId = ${JSON.stringify(formId)};
  var currentStep = 0;
  var totalSteps  = IS_MULTI ? STEPS.length : 0;
  var selectedTypeId = ${types.length === 1 ? JSON.stringify(types[0]?.id || null) : 'null'};

  // ---- helpers ----
  function qs(sel, root) { return (root||document).querySelector(sel); }
  function qsa(sel, root) { return [...(root||document).querySelectorAll(sel)]; }
  function fieldEl(fieldId) { return qs('[data-field-id="'+fieldId+'"]'); }
  // How to read each type's answer comes from the field registry, not a switch
  // here that has to be kept in step with it by hand.
  var READERS = ${JSON.stringify(FIELD_READERS)};
  function getVal(fieldId) {
    var el = fieldEl(fieldId);
    if (!el) return '';
    switch (READERS[el.dataset.fieldType] || 'input') {
      case 'checkboxes':
        return JSON.stringify(qsa('input[type=checkbox]:checked', el).map(function(i){ return i.value; }));
      case 'radio': {
        var r = qs('input[type=radio]:checked', el);
        return r ? r.value : '';
      }
      case 'matrix': {
        var out = {};
        qsa('input[type=radio]:checked', el).forEach(function(i){
          var m = /\[(.+)\]$/.exec(i.name);
          if (m) out[m[1]] = i.value;
        });
        return JSON.stringify(out);
      }
      case 'none': return '';
      default: {
        var inp = qs('input,select,textarea', el);
        return inp ? inp.value : '';
      }
    }
  }
  function getAllVals() {
    var vals = {};
    if (selectedTypeId) vals['__attendee_type'] = selectedTypeId;
    FIELDS.forEach(function(f) { vals[f.id] = getVal(f.id); });
    return vals;
  }

  // ---- logic evaluation ----
  // The server's evaluator, inlined verbatim (see FORM_LOGIC_SRC). Same rules,
  // same edge cases, one place to change them.
${FORM_LOGIC_SRC}
  var LAST_LOGIC = null;
  function applyLogic() {
    var vals = getAllVals();
    var res = evaluateLogic(FIELDS, vals, selectedTypeId);
    LAST_LOGIC = res;
    FIELDS.forEach(function(f) {
      var el = fieldEl(f.id);
      if (!el) return;
      el.style.display = res.visibleIds.has(f.id) ? '' : 'none';
      // Required state is part of the same answer, so the asterisk and the
      // browser's own validation follow the rules too.
      var control = qs('input,select,textarea', el);
      if (control && control.type !== 'hidden') {
        var req = res.requiredIds.has(f.id);
        control.required = req;
        el.classList.toggle('erf-required', req);
      }
      var hidden = res.hiddenOptions[f.id] || [];
      qsa('[data-option-val]', el).forEach(function(optEl) {
        optEl.style.display = hidden.indexOf(optEl.dataset.optionVal) > -1 ? 'none' : '';
      });
    });
    applyDisqualified(res);
  }
  // A disqualifying answer ends the form: say so, and stop it being sent. The
  // server re-checks and 422s regardless.
  function applyDisqualified(res) {
    var panel = qs('#' + formId + '_disqualified');
    if (!panel) return;
    panel.style.display = res.disqualified ? '' : 'none';
    panel.textContent = res.disqualifyMessage || ${J('Thanks — unfortunately this event is not a match for your answers.')};
    qsa('button[type=submit], .erf-next', formEl || document).forEach(function(b) { b.disabled = res.disqualified; });
  }
  function stepIsSkipped(stepId) {
    return !!(LAST_LOGIC && stepId && LAST_LOGIC.skippedStepIds.has(stepId));
  }

  // ---- attendee type selection ----
  var typeSection = qs('#' + formId + '_type_section');
  var formEl = qs('#' + formId);
  var typeHidden = qs('#' + formId + '_type_hidden');
  if (typeSection) {
    qsa('.erf-type-card', typeSection).forEach(function(card) {
      card.addEventListener('click', function() {
        if (card.classList.contains('erf-type-full')) return;
        qsa('.erf-type-card', typeSection).forEach(function(c){c.classList.remove('selected');});
        card.classList.add('selected');
        selectedTypeId = card.dataset.typeId;
        if (typeHidden) typeHidden.value = selectedTypeId;
        typeSection.style.display = 'none';
        applyLogic();
        beginFlow();
      });
      card.addEventListener('keydown', function(e){ if(e.key==='Enter'||e.key===' ') card.click(); });
    });
  } else {
    if (typeHidden && selectedTypeId) typeHidden.value = selectedTypeId;
  }

  // ---- multi-step navigation ----
  function showStep(idx) {
    qsa('.erf-step').forEach(function(s){s.classList.remove('active');});
    var s = qs('#' + formId + '_step_' + idx);
    if (s) s.classList.add('active');
    qsa('.erf-progress-step').forEach(function(p,i){
      p.classList.toggle('active', i===idx);
      p.classList.toggle('done', i<idx);
      // Don't count a step nobody will be asked.
      p.style.display = stepIsSkipped((STEPS[i] || {}).id) ? 'none' : '';
    });
    var backBtn  = qs('#' + formId + '_back');
    var nextBtn  = qs('#' + formId + '_next');
    var subBtn   = qs('#' + formId + '_submit');
    var isLast = idx >= totalSteps - 1;
    if (backBtn)  backBtn.style.display  = idx === 0 ? 'none' : '';
    if (nextBtn)  nextBtn.style.display  = isLast ? 'none' : '';
    if (subBtn)   subBtn.style.display   = isLast ? '' : 'none';
    currentStep = idx;
  }
  // A skipped step is stepped over, not just hidden — otherwise Next lands on
  // an empty page and Back traps you on it.
  function nextVisibleStep(from, dir) {
    var i = from + dir;
    while (i > 0 && i < totalSteps - 1 && stepIsSkipped((STEPS[i] || {}).id)) i += dir;
    return Math.max(0, Math.min(totalSteps - 1, i));
  }
  var nextBtn = qs('#' + formId + '_next');
  var backBtn = qs('#' + formId + '_back');
  if (nextBtn) nextBtn.addEventListener('click', function() {
    if (currentStep < totalSteps - 1) showStep(nextVisibleStep(currentStep, 1));
  });
  if (backBtn) backBtn.addEventListener('click', function() {
    if (currentStep > 0) showStep(nextVisibleStep(currentStep, -1));
  });

  // ---- live logic on field change ----
  if (formEl) {
    formEl.addEventListener('input',  applyLogic);
    formEl.addEventListener('change', applyLogic);
  }

  // ---- tickets & payment flow (Phase 2b) ----
  var API_BASE = PREVIEW ? ${JSON.stringify(previewApiBase || '')} : window.location.pathname.replace(/\\/register.*/, '');

  // ---- "email me a link to finish" (recovery.js) ----
  // Opt-in, unticked, beside the address it would write to. While ticked, what
  // has been typed is saved a moment after each change; unticking deletes it.
  ${recovery ? `if (formEl) (function(){
    var em = qs('[name=email]', formEl) || qs('input[type=email]', formEl);
    var wrap = em && em.closest('.erf-field');
    if (!wrap) return;
    var lab = document.createElement('label');
    lab.className = 'erf-helper erf-remind';
    lab.style.cssText = 'display:flex;gap:8px;align-items:flex-start;margin:-4px 0 14px;cursor:pointer';
    lab.innerHTML = '<input type="checkbox" style="width:auto;margin-top:3px" /> <span>' + ${J('Email me a link to finish this if I stop halfway')} + '</span>';
    wrap.parentNode.insertBefore(lab, wrap.nextSibling);
    var box = lab.querySelector('input'), timer = null;
    function save(remind){
      var mail = (em.value || '').trim(); if (!mail) return;
      var vals = getAllVals(); delete vals.__attendee_type;
      fetch(API_BASE + '/api/registration/draft', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: mail, remind: remind, values: vals, attendee_type_id: selectedTypeId }) }).catch(function(){});
    }
    box.addEventListener('change', function(){ save(box.checked); });
    formEl.addEventListener('change', function(e){
      if (!box.checked || e.target === box) return;
      clearTimeout(timer); timer = setTimeout(function(){ save(true); }, 1500);
    });
  })();` : ''}

  // ---- meetings card ----
  // The frame is pointed at API_BASE here rather than in the HTML because the
  // editor preview is served from the dashboard host, where a bare /meetings
  // would 404. Picks arrive by postMessage and land in the hidden input, which
  // is what getVal() collects — so a meetings card needs no special case at
  // submit time, and an empty pick list leaves the field genuinely empty so a
  // required meetings card still bites.
  qsa('iframe[data-meetings-src]').forEach(function(fr){
    fr.src = API_BASE + fr.dataset.meetingsSrc;
  });
  if (qs('[data-meetings-input]')) {
    window.addEventListener('message', function(ev){
      var d = ev.data;
      if (!d || d.type !== 'evenclo:meetings' || !Array.isArray(d.picks)) return;
      // Only the frame that sent it — a page with two cards must not have one
      // overwrite the other.
      var frames = qsa('iframe[data-meetings-src]').filter(function(f){ return f.contentWindow === ev.source; });
      var field = frames.length ? frames[0].closest('.erf-field') : qs('[data-meetings-input]').closest('.erf-field');
      if (!field) return;
      var input = qs('[data-meetings-input]', field);
      var count = qs('[data-meetings-count]', field);
      input.value = d.picks.length ? JSON.stringify(d.picks) : '';
      if (count) {
        count.textContent = d.picks.length
          ? d.picks.map(function(p){ return p.name; }).join(', ')
          : '';
      }
      applyLogic();
    });
  }
  // ---- file fields ----
  // Uploaded when picked, not at submit: a CV is the slow part of the request
  // on a phone, and failing it alone lets the person retry the file without
  // retyping the form. The hidden input holds the upload id getVal() collects.
  qsa('[data-upload-field]').forEach(function(inp){
    inp.addEventListener('change', function(){
      var field = inp.closest('.erf-field');
      var hid = qs('[data-upload-id]', field), status = qs('[data-upload-status]', field);
      hid.value = '';
      var f = inp.files && inp.files[0];
      if (!f) { status.textContent = ''; return; }
      if (PREVIEW) { status.textContent = f.name; return; }
      status.textContent = ${J('Uploading…')};
      var fd = new FormData();
      fd.append('field_id', field.dataset.fieldId);
      fd.append('file', f);
      fetch(API_BASE + '/api/registration-files', { method: 'POST', body: fd })
        .then(function(r){ return r.json().then(function(d){ return { ok: r.ok, d: d }; }); })
        .then(function(res){
          if (!res.ok) throw new Error(res.d.error || ${J('Upload failed')});
          hid.value = res.d.id;
          status.textContent = '✓ ' + f.name;
          applyLogic();
        })
        .catch(function(e){ inp.value = ''; status.textContent = e.message; });
    });
  });
  var CFG = null, TICKETS = [], payActive = false;
  var selTicket = null, selQty = 1, selProvider = null, buyerCache = null;
  var appliedCode = '', discountAmt = 0, payQuote = null;
  // An offer link carries its code (?code=), applied once on the pay step.
  var linkCode = (function(){ try { return new URLSearchParams(location.search).get('code') || ''; } catch(e){ return ''; } })();
  function localQuote(){
    var unit = Number(selTicket.price), sub = unit * selQty, tax = 0;
    if (CFG.tax && CFG.tax.enabled && CFG.tax.rate) tax = CFG.tax.inclusive ? sub - sub / (1 + CFG.tax.rate / 100) : sub * CFG.tax.rate / 100;
    return { lines: [{ name: selTicket.name, quantity: selQty, line_total: sub, applied: selTicket.step ? [{ kind:'step', label: selTicket.step.label, ends_at: selTicket.step.ends_at }] : [] }], subtotal: sub, tax: tax };
  }
  var ticketPhaseEl = null, payPhaseEl = null, loadingEl = null, partyPhaseEl = null;
  // The people the buyer is registering besides themselves. null until the
  // party step has been filled in, which is what stops it re-opening after
  // a failed payment sends the buyer back.
  var partyCache = null;
  function escHtml(s){ return String(s==null?'':s).replace(/[&<>"]/g, function(c){ return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]; }); }
  function currC(){ return (CFG && CFG.currency) || 'EGP'; }
  function moneyC(n){ return Number(n||0).toLocaleString(undefined, {maximumFractionDigits:2}); }
  function showGlobalError(m){ var el = qs('#' + formId + '_global_err'); if (el){ el.textContent = m; el.style.display = 'block'; } }

  function fetchConfig(){
    if (CFG) return Promise.resolve(CFG);
    return fetch(API_BASE + '/api/registration-config').then(function(r){ return r.json(); })
      .then(function(c){ CFG = c || {}; return CFG; })
      .catch(function(){ CFG = { ticket_step_position:'before', currency:'EGP', payment_methods:[], tax:{enabled:false} }; return CFG; });
  }
  function fetchTickets(){
    var url = API_BASE + '/api/tickets' + (selectedTypeId ? ('?attendee_type_id=' + encodeURIComponent(selectedTypeId)) : '');
    return fetch(url).then(function(r){ return r.json(); }).then(function(list){ TICKETS = Array.isArray(list) ? list : []; return TICKETS; }).catch(function(){ TICKETS = []; return []; });
  }
  function ensurePhaseEls(){
    if (ticketPhaseEl) return;
    var wrap = qs('.erf-wrap');
    loadingEl = document.createElement('div'); loadingEl.className = 'erf-loading'; loadingEl.textContent = ${J('Loading tickets…')}; loadingEl.style.display = 'none';
    ticketPhaseEl = document.createElement('div'); ticketPhaseEl.className = 'erf-ticket-phase'; ticketPhaseEl.style.display = 'none';
    payPhaseEl = document.createElement('div'); payPhaseEl.className = 'erf-pay-phase'; payPhaseEl.style.display = 'none';
    partyPhaseEl = document.createElement('div'); partyPhaseEl.className = 'erf-party-phase'; partyPhaseEl.style.display = 'none';
    var pos = (CFG && CFG.ticket_step_position) || 'before';
    if (formEl) {
      formEl.parentNode.insertBefore(loadingEl, formEl);
      if (pos === 'before') formEl.parentNode.insertBefore(ticketPhaseEl, formEl);
      else formEl.parentNode.insertBefore(ticketPhaseEl, formEl.nextSibling);
      formEl.parentNode.insertBefore(partyPhaseEl, ticketPhaseEl.nextSibling);
      formEl.parentNode.insertBefore(payPhaseEl, partyPhaseEl.nextSibling);
    } else if (wrap) { wrap.appendChild(loadingEl); wrap.appendChild(ticketPhaseEl); wrap.appendChild(partyPhaseEl); wrap.appendChild(payPhaseEl); }
  }
  function beginFlow(){
    ensurePhaseEls();
    if (formEl) formEl.style.display = 'none';
    ticketPhaseEl.style.display = 'none'; payPhaseEl.style.display = 'none'; partyPhaseEl.style.display = 'none';
    loadingEl.style.display = '';
    fetchConfig().then(fetchTickets).then(function(){
      loadingEl.style.display = 'none';
      payActive = TICKETS.length > 0;
      var pos = (CFG && CFG.ticket_step_position) || 'before';
      if (payActive && pos === 'before') { renderTicketPhase(); ticketPhaseEl.style.display = ''; }
      else { if (formEl) { formEl.style.display = ''; if (typeof showStep === 'function') showStep(0); } }
    });
  }
  function tCur(t){ return (t && t.currency) || currC(); }
  function fmtDay(iso){ try { return new Date(iso).toLocaleDateString(document.documentElement.lang || undefined, { day:'numeric', month:'short' }); } catch(e){ return ''; } }
  // The step in force, said out loud: its name, the day it ends and the seats
  // left at this price. Only facts the server holds; nothing invented.
  function stepLine(t){
    var s = t.step; if (!s) return '';
    var bits = [];
    if (s.label) bits.push(escHtml(s.label));
    if (s.ends_at) bits.push(fillT(${J('until {date}')}, { date: escHtml(fmtDay(s.ends_at)) }));
    if (s.left != null) bits.push(fillT(${J('{n} left at this price')}, { n: s.left }));
    return bits.length ? '<div class="erf-tc-desc erf-tc-step">' + bits.join(' · ') + '</div>' : '';
  }
  function groupLine(t){
    var g = t.group_rate; if (!g) return '';
    return '<div class="erf-tc-desc">' + fillT(${J('Groups of {n}+: {price} each')}, { n: g.min, price: escHtml(tCur(t)) + ' ' + moneyC(g.unit) }) + '</div>';
  }
  // Whole sentences with {slots}, so Arabic word order is the translator's.
  function fillT(s, o){ for (var k in o) s = s.split('{' + k + '}').join(o[k]); return s; }
  function renderTicketPhase(){
    var cards = TICKETS.map(function(t){
      var price = (t.kind === 'free') ? '<span class="erf-tc-price free">Free</span>' : '<span class="erf-tc-price">' + escHtml(tCur(t)) + ' ' + moneyC(t.price) + '</span>';
      return '<div class="erf-ticket-card" data-ticket="' + t.id + '"><div class="erf-tc-main"><div class="erf-tc-name">' + escHtml(t.name) + '</div>' + (t.description ? '<div class="erf-tc-desc">' + escHtml(t.description) + '</div>' : '') + stepLine(t) + groupLine(t) + '</div>' + price + '</div>';
    }).join('');
    ticketPhaseEl.innerHTML = '<div class="erf-step-title">' + ${J('Select your ticket')} + '</div>' + cards
      + '<div class="erf-qty" id="' + formId + '_qtywrap" style="display:none;"><span style="font-size:13px;color:var(--erf-muted)">' + ${J('Quantity')} + '</span><button type="button" data-q="dec">−</button><input type="number" id="' + formId + '_qty" value="1" min="1"/><button type="button" data-q="inc">+</button></div>'
      + '<div class="erf-nav"><button type="button" class="erf-btn erf-btn-primary" id="' + formId + '_tkcont" disabled>' + ${J('Continue →')} + '</button></div>';
    qsa('.erf-ticket-card', ticketPhaseEl).forEach(function(card){
      card.addEventListener('click', function(){
        qsa('.erf-ticket-card', ticketPhaseEl).forEach(function(c){ c.classList.remove('selected'); });
        card.classList.add('selected');
        selTicket = TICKETS.filter(function(t){ return t.id === card.dataset.ticket; })[0];
        var qw = qs('#' + formId + '_qtywrap'), qi = qs('#' + formId + '_qty');
        if (selTicket && selTicket.group_enabled) { var mn = selTicket.per_order_min || 1; qw.style.display = ''; qi.value = mn; qi.min = mn; qi.max = selTicket.per_order_max || 99; selQty = mn; }
        else { if (qw) qw.style.display = 'none'; selQty = 1; }
        var cont = qs('#' + formId + '_tkcont'); if (cont) cont.disabled = false;
      });
    });
    var qi = qs('#' + formId + '_qty');
    qsa('[data-q]', ticketPhaseEl).forEach(function(b){ b.addEventListener('click', function(){ var v = parseInt(qi.value, 10) || 1; v += (b.dataset.q === 'inc' ? 1 : -1); var mn = (selTicket && selTicket.per_order_min) || 1, mx = (selTicket && selTicket.per_order_max) || 99; v = Math.max(mn, Math.min(mx, v)); qi.value = v; selQty = v; }); });
    if (qi) qi.addEventListener('input', function(){ selQty = parseInt(qi.value, 10) || 1; });
    var cont = qs('#' + formId + '_tkcont'); if (cont) cont.addEventListener('click', onTicketContinue);
  }
  function onTicketContinue(){
    if (!selTicket) return;
    var pos = (CFG && CFG.ticket_step_position) || 'before';
    if (pos === 'before') { ticketPhaseEl.style.display = 'none'; if (formEl){ formEl.style.display = ''; if (typeof showStep === 'function') showStep(0); } }
    else { proceedToPayOrRegister(); }
  }
  function proceedToPayOrRegister(){
    if (payActive && !selTicket) { showGlobalError(${J('Please select a ticket.')}); return; }
    // More tickets than people so far means the buyer is registering a group,
    // and the other seats need names before anything is charged. Asked once —
    // partyCache is what stops a failed payment reopening the step.
    if (selQty > 1 && !partyCache) { showPartyPhase(); return; }
    if (selTicket && selTicket.kind !== 'free' && Number(selTicket.price) > 0) showPayPhase();
    else doRegister();
  }

  // One row per extra seat. The buyer is person 1 and is not asked again: they
  // filled the form. Names and addresses only — a colleague answers the rest
  // themselves, and asking a coordinator twenty times for a dietary preference
  // is how a twenty-person booking becomes a phone call.
  function showPartyPhase(){
    if (formEl) formEl.style.display = 'none';
    if (ticketPhaseEl) ticketPhaseEl.style.display = 'none';
    if (payPhaseEl) payPhaseEl.style.display = 'none';
    var rows = '';
    // Reopened after the server refused a name: what was typed comes back.
    var prev = partyDraft || [];
    for (var i = 2; i <= selQty; i++) {
      var pv = prev[i - 2] || {};
      rows += '<div class="erf-party-row" data-party-row>'
        + '<div class="erf-party-n">' + ${J('Person')} + ' ' + i + '</div>'
        + '<div class="erf-party-grid">'
        + '<input type="text" data-p="full_name" placeholder="' + ${J('Full name')} + '" autocomplete="off" value="' + escHtml(pv.full_name || '') + '" />'
        + '<input type="email" data-p="email" placeholder="' + ${J('Email')} + '" autocomplete="off" value="' + escHtml(pv.email || '') + '" />'
        + '</div><p class="erf-party-row-err" role="alert" aria-live="polite"></p></div>';
    }
    partyPhaseEl.innerHTML = '<div class="erf-step-title">' + ${J('Who else are you registering?')} + '</div>'
      + '<p class="erf-helper" style="margin:-6px 0 14px">' + ${J('Each person needs their own email address — it is where their ticket and QR code go.')} + '</p>'
      + rows
      + '<p class="erf-global-error" id="' + formId + '_party_err"></p>'
      + '<div class="erf-nav"><button type="button" class="erf-btn erf-btn-primary erf-btn-block" id="' + formId + '_party_cont">' + ${J('Continue →')} + '</button></div>';
    partyPhaseEl.style.display = '';
    qs('#' + formId + '_party_cont').addEventListener('click', onPartyContinue);
    // Each address is checked when it is left, so a mistake on row 14 shows on
    // row 14 rather than as one refusal for the whole group at the end.
    qsa('[data-party-row] [data-p=email]', partyPhaseEl).forEach(function(inp){
      inp.addEventListener('change', function(){ partyRowError(inp.closest('[data-party-row]'), partyCheck(inp.value, inp)); });
    });
    if (partyNotice) { var pe = qs('#' + formId + '_party_err'); if (pe) { pe.textContent = partyNotice; pe.style.display = 'block'; } partyNotice = ''; }
  }
  var partyDraft = null, partyNotice = '';
  // The server's rules (group-registration.js#normalizeParty and the type's
  // email proof), asked here first. The server still decides.
  function partyCheck(mail, self){
    var m = String(mail || '').trim().toLowerCase();
    if (!m) return '';
    // No backslashes: this sits in a template literal, which would eat them.
    var at = m.indexOf('@'), dot = m.lastIndexOf('.');
    if (m.indexOf(' ') >= 0 || at < 1 || at !== m.lastIndexOf('@') || dot < at + 2 || dot === m.length - 1) return ${J('that is not a valid email address.')};
    var mine = String((buyerCache && buyerCache.email) || '').trim().toLowerCase();
    var dup = m === mine || qsa('[data-party-row] [data-p=email]', partyPhaseEl).some(function(o){
      return o !== self && String(o.value || '').trim().toLowerCase() === m; });
    if (dup) return ${J('this address is already used by someone else in this group.')};
    return proofMiss(m);
  }
  function partyRowError(row, msg){
    if (!row) return;
    var out = qs('.erf-party-row-err', row);
    row.classList.toggle('has-error', !!msg);
    if (out) out.textContent = msg || '';
  }
  // The server refused a name (already registered, a duplicate it caught):
  // back to the names, with them kept, instead of a dead end on the pay step.
  function reopenParty(message){
    partyDraft = partyCache; partyCache = null; partyNotice = message || '';
    if (payPhaseEl) payPhaseEl.style.display = 'none';
    showPartyPhase();
  }

  function onPartyContinue(){
    var err = qs('#' + formId + '_party_err');
    if (err) err.style.display = 'none';
    var people = [];
    var rows = qsa('[data-party-row]', partyPhaseEl);
    for (var i = 0; i < rows.length; i++) {
      var name = (qs('[data-p=full_name]', rows[i]) || {}).value || '';
      var mail = (qs('[data-p=email]', rows[i]) || {}).value || '';
      // The server checks all of this again and is the authority — this is only
      // here so the buyer is not sent to a gateway to be told about row 14.
      if (!name.trim() || !mail.trim()) {
        if (err) { err.textContent = ${J('Person')} + ' ' + (i + 2) + ': ' + ${J('enter a name and an email address.')}; err.style.display = 'block'; }
        return;
      }
      var bad = partyCheck(mail, qs('[data-p=email]', rows[i]));
      partyRowError(rows[i], bad);
      if (bad) {
        if (err) { err.textContent = ${J('Person')} + ' ' + (i + 2) + ': ' + bad; err.style.display = 'block'; }
        var bi = qs('[data-p=email]', rows[i]); if (bi) bi.focus();
        return;
      }
      people.push({ full_name: name.trim(), email: mail.trim() });
    }
    partyCache = people;
    partyPhaseEl.style.display = 'none';
    proceedToPayOrRegister();
  }
  function showPayPhase(){
    if (formEl) formEl.style.display = 'none';
    if (ticketPhaseEl) ticketPhaseEl.style.display = 'none';
    if (partyPhaseEl) partyPhaseEl.style.display = 'none';
    var cur = tCur(selTicket);
    // Only the methods that can charge this ticket's currency.
    var methods = ((CFG && CFG.payment_methods) || []).filter(function(m){
      return !m.currencies || !m.currencies.length || m.currencies.indexOf(cur) >= 0; });
    if (!methods.length) { showGlobalError(${J('No payment method is available. Please contact the organizer.')}); if (formEl) formEl.style.display = ''; return; }
    if (!methods.some(function(m){ return m.provider_id === selProvider; })) selProvider = methods[0].provider_id;
    // The server prices the selection (steps, group rate, tax) and the pay
    // step only draws what it returns, so the total shown is the total charged.
    // The local sum is a fallback for the editor preview, which has no API.
    if (!PREVIEW && !(payQuote && payQuote.key === selTicket.id + ':' + selQty)) {
      payPhaseEl.innerHTML = '<div class="erf-loading">' + ${J('Loading…')} + '</div>'; payPhaseEl.style.display = '';
      fetch(API_BASE + '/api/quote', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: [{ ticket_id: selTicket.id, quantity: selQty }] }) })
        .then(function(r){ return r.ok ? r.json() : null; })
        .then(function(q){ payQuote = { key: selTicket.id + ':' + selQty, q: q || localQuote() }; showPayPhase(); })
        .catch(function(){ payQuote = { key: selTicket.id + ':' + selQty, q: localQuote() }; showPayPhase(); });
      return;
    }
    var q = (payQuote && payQuote.q) || localQuote();
    function row(a, b){ return '<div class="erf-pay-row"><span>' + a + '</span><span>' + b + '</span></div>'; }
    function amt(n){ return escHtml(cur) + ' ' + moneyC(n); }
    var lineHtml = (q.lines || []).map(function(l){
      var notes = (l.applied || []).map(function(a){
        if (a.kind === 'step') return (a.label ? escHtml(a.label) : ${J('Current price')}) + (a.ends_at ? ' · ' + fillT(${J('until {date}')}, { date: escHtml(fmtDay(a.ends_at)) }) : '');
        if (a.kind === 'group') return fillT(${J('Group rate for {n}+ people (instead of {price} each)')}, { n: a.min, price: amt(a.unit_before) });
        return '';
      }).filter(Boolean);
      return row(escHtml(l.name) + ' × ' + l.quantity + (notes.length ? '<br><small class="erf-pay-note">' + notes.join('<br>') + '</small>' : ''), amt(l.line_total));
    }).join('');
    var taxLine = '', total = Number(q.subtotal) + (CFG.tax && CFG.tax.inclusive ? 0 : Number(q.tax || 0));
    if (Number(q.tax) > 0) taxLine = row(escHtml((CFG.tax && CFG.tax.name) || 'VAT') + (CFG.tax && CFG.tax.inclusive ? ' ' + ${J('(incl.)')} : ' (' + CFG.tax.rate + '%)'), amt(q.tax));
    var methodHtml = methods.length > 1 ? methods.map(function(m){ var on = m.provider_id === selProvider; return '<div class="erf-pay-method' + (on ? ' selected' : '') + '" data-pm="' + m.provider_id + '"><input type="radio" name="' + formId + '_pm" ' + (on ? 'checked' : '') + '/> ' + escHtml(m.label || m.provider) + '</div>'; }).join('') : '';
    var grand = Math.max(0, total - discountAmt);
    var discLine = discountAmt > 0 ? row(fillT(${J('Code {code}')}, { code: escHtml(appliedCode) }), '− ' + amt(discountAmt)) : '';
    payPhaseEl.innerHTML = '<div class="erf-step-title">' + ${J('Payment')} + '</div><div class="erf-pay-summary">'
      + lineHtml + taxLine + discLine
      + '<div class="erf-pay-total"><span>' + ${J('Total')} + '</span><span>' + amt(grand) + '</span></div></div>'
      + '<div class="erf-promo" style="display:flex;gap:8px;margin-bottom:14px;">'
      + '<input type="text" id="' + formId + '_promo" placeholder="' + ${J('Promo code')} + '" value="' + escHtml(appliedCode) + '" style="flex:1;text-transform:uppercase;" />'
      + '<button type="button" class="erf-btn" id="' + formId + '_promo_apply" style="padding:11px 18px;">' + (discountAmt > 0 ? ${J('Remove')} : ${J('Apply')}) + '</button></div>'
      + '<p class="erf-promo-msg" id="' + formId + '_promo_msg" style="font-size:12.5px;margin:-8px 0 12px;"></p>'
      + (methodHtml ? '<div style="margin-bottom:16px">' + methodHtml + '</div>' : '')
      + '<button type="button" class="erf-btn erf-btn-primary erf-btn-block" id="' + formId + '_pay">' + ${J('Pay')} + ' ' + amt(grand) + '</button>'
      + '<p class="erf-global-error" id="' + formId + '_pay_err"></p>';
    payPhaseEl.style.display = '';
    qsa('.erf-pay-method', payPhaseEl).forEach(function(m){ m.addEventListener('click', function(){ qsa('.erf-pay-method', payPhaseEl).forEach(function(x){ x.classList.remove('selected'); var r = x.querySelector('input'); if (r) r.checked = false; }); m.classList.add('selected'); var r = m.querySelector('input'); if (r) r.checked = true; selProvider = m.dataset.pm; }); });
    qs('#' + formId + '_promo_apply').addEventListener('click', function(){
      var msg = qs('#' + formId + '_promo_msg');
      if (discountAmt > 0) { appliedCode = ''; discountAmt = 0; showPayPhase(); return; } // Remove
      var code = (qs('#' + formId + '_promo').value || '').trim();
      if (!code) return;
      if (PREVIEW) { if (msg) { msg.style.color = 'var(--erf-muted,#888)'; msg.textContent = ${J('Preview: codes are checked at checkout.')}; } return; }
      fetch(API_BASE + '/api/apply-code', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: code, attendee_type_id: selectedTypeId, items: [{ ticket_id: selTicket.id, quantity: selQty }] }) })
        .then(function(r){ return r.json(); })
        .then(function(d){
          if (d && d.valid) { appliedCode = code; discountAmt = Number(d.discount_amount) || 0; showPayPhase(); }
          else if (msg) { msg.style.color = 'var(--erf-danger,#d6335a)'; msg.textContent = (d && d.message) || ${J('That code isn’t valid.')}; }
        })
        .catch(function(){ if (msg) { msg.style.color = 'var(--erf-danger,#d6335a)'; msg.textContent = ${J('Could not check that code.')}; } });
    });
    qs('#' + formId + '_pay').addEventListener('click', doCheckout);
    if (payNotice) { var pe = qs('#' + formId + '_pay_err'); if (pe) { pe.textContent = payNotice; pe.style.display = 'block'; } payNotice = ''; }
    // The offer link's code, tried once; a code that fails says why like a typed one.
    if (linkCode && !appliedCode && !PREVIEW) {
      qs('#' + formId + '_promo').value = linkCode; linkCode = '';
      qs('#' + formId + '_promo_apply').click();
    }
  }
  var payNotice = '';
  function doCheckout(){
    var btn = qs('#' + formId + '_pay'), err = qs('#' + formId + '_pay_err');
    if (err) err.style.display = 'none';
    if (PREVIEW) { if (err){ err.textContent = ${J('Preview: this is where the payment gateway opens. No order is created.')}; err.style.display = 'block'; } return; }
    if (btn) { btn.disabled = true; btn.textContent = ${J('Starting payment…')}; }
    fetch(API_BASE + '/api/checkout', {
      method: 'POST', headers: {'Content-Type':'application/json'},
      body: JSON.stringify({ attendee_type_id: selectedTypeId, provider_id: selProvider,
        buyer: { full_name: buyerCache.full_name, email: buyerCache.email, phone: buyerCache.phone,
          whatsapp_opt_in: !!(qs('[name=whatsapp_opt_in]', formEl) || {}).checked },
        items: [{ ticket_id: selTicket.id, quantity: selQty }], responses: buyerCache.responses,
        party: partyCache || undefined,
        discount_code: appliedCode || null })
    }).then(function(r){ return r.json().then(function(d){ return {ok:r.ok, data:d}; }); })
    .then(function(res){
      // A step ended while they were paying: show the new price before charging it.
      if (res.data && res.data.price_changed) {
        payQuote = null; payNotice = res.data.error;
        if (appliedCode) { linkCode = appliedCode; appliedCode = ''; discountAmt = 0; }
        showPayPhase(); return;
      }
      if (!res.ok && res.data && res.data.party && partyCache) { reopenParty(res.data.error); return; }
      if (res.data && res.data.error === 'capacity_full') throw Object.assign(new Error(res.data.seats_left > 0
        ? fillT(${J('Only {n} places are left for this registration type.')}, { n: res.data.seats_left })
        : ${J('This registration type is full.')}), { final: true });
      if (!res.ok) throw new Error(res.data.error || ${J('Could not start payment')}); window.location.href = res.data.redirect_url; })
    .catch(function(e){ if (err){ err.textContent = e.message + (e.final ? '' : ' ' + ${J('Please try again.')}); err.style.display = 'block'; } if (btn){ btn.disabled = false; btn.textContent = ${J('Retry payment')}; } });
  }
  function gatherBuyer(){
    var vals = getAllVals();
    // Built-ins render with name="<field_key>" in both form modes. Fall back to
    // scanning FIELDS by key so a renamed or re-typed built-in still resolves.
    function byKey(k){
      var el = qs('[name=' + k + ']', formEl);
      if (el && el.value != null) return el.value;
      for (var i = 0; i < FIELDS.length; i++) if (FIELDS[i].field_key === k) return vals[FIELDS[i].id] || '';
      return '';
    }
    var full_name = byKey('full_name');
    var email = byKey('email');
    var phone = byKey('phone');
    // Belt-and-suspenders: if a built-in lost its field_key, byKey can't find it
    // by name. Fall back to the input's semantic type/autocomplete so the buyer
    // details (and the payment path, which reuses this) still resolve.
    if (!email) { var eEl = qs('input[type=email]', formEl); email = eEl ? eEl.value : ''; }
    if (!full_name) { var nEl = qs('input[autocomplete=name]', formEl); full_name = nEl ? nEl.value : ''; }
    if (!phone) { var pEl = qs('input[type=tel]', formEl); phone = pEl ? pEl.value : ''; }
    var responses = FIELDS.filter(function(f){ return f.field_type !== 'heading'; })
      .map(function(f){ return { field_id: f.id, value: vals[f.id] || '' }; }).filter(function(r){ return r.value !== ''; });
    return { full_name: full_name, email: email, phone: phone, responses: responses };
  }
  function showSuccess(){
    if (formEl) formEl.style.display = 'none';
    if (ticketPhaseEl) ticketPhaseEl.style.display = 'none';
    if (payPhaseEl) payPhaseEl.style.display = 'none';
    if (partyPhaseEl) partyPhaseEl.style.display = 'none';
    if (typeSection) typeSection.style.display = 'none';
    var successEl = qs('#' + formId + '_success'); if (successEl) { successEl.style.display = 'block'; groupUpsell(successEl); }
  }
  // Someone who came alone from a work address, at an event with a group
  // rate, is told the rate exists. A stated price for a stated group size;
  // never a colleague's name, never a personal address.
  var FREEMAIL = ${JSON.stringify(FREEMAIL_DOMAINS)};
  function groupUpsell(el){
    if (selQty > 1 || !buyerCache || qs('.erf-upsell', el)) return;
    var dom = String(buyerCache.email || '').toLowerCase().split('@')[1] || '';
    if (!dom || FREEMAIL.indexOf(dom) >= 0) return;
    var g = TICKETS.filter(function(t){ return t.group_rate && t.group_enabled; })[0];
    if (!g) return;
    var p = document.createElement('p'); p.className = 'erf-helper erf-upsell'; p.style.marginTop = '14px';
    p.innerHTML = fillT(${J('Registering colleagues? Groups of {n}+ pay {price} each on “{ticket}”.')},
        { n: g.group_rate.min, price: escHtml(tCur(g)) + ' ' + moneyC(g.group_rate.unit), ticket: escHtml(g.name) })
      + ' <a href="' + escHtml(location.pathname) + '">' + ${J('Register a group')} + '</a>';
    el.appendChild(p);
  }
  function doRegister(){
    var errEl = qs('#' + formId + '_global_err');
    var submitBtn = qs('#' + formId + '_submit') || qs('#' + formId + '_tkcont');
    if (PREVIEW) { showSuccess(); return; }
    if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = ${J('Submitting…')}; }
    fetch(API_BASE + '/api/registrants', {
      method: 'POST', headers: {'Content-Type':'application/json'},
      // gatherBuyer() has always collected a phone; it was never sent, so
      // registrants.phone was empty for every registration ever taken.
      body: JSON.stringify({ full_name: buyerCache.full_name, email: buyerCache.email,
        phone: buyerCache.phone || null,
        whatsapp_opt_in: !!(qs('[name=whatsapp_opt_in]', formEl) || {}).checked,
        attendee_type_id: selectedTypeId, responses: buyerCache.responses,
        party: partyCache || undefined,
        invite_token: (window.__INVITE_TOKEN || null),
        company_website: ((qs('[name=evc_hp]', formEl) || {}).value || ''),
        form_elapsed_ms: (Date.now() - (window.__ERF_T0 || Date.now())) })
    }).then(function(r){ return r.json().then(function(d){ return {ok:r.ok, data:d}; }); })
    .then(function(result){
      if (!result.ok && result.data && result.data.party && partyCache) {
        if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = ${JSON.stringify(submitLabelText)}; }
        if (formEl) formEl.style.display = 'none';
        reopenParty(result.data.error); return;
      }
      // capacity_full is a code, not a sentence: it was shown to the attendee as is.
      if (result.data && result.data.error === 'capacity_full') throw new Error(result.data.seats_left > 0
        ? fillT(${J('Only {n} places are left for this registration type.')}, { n: result.data.seats_left })
        : ${J('This registration type is full.')});
      if (!result.ok) throw new Error(result.data.error || ${J('Registration failed')});
      showSuccess();
      evcShare(qs('#' + formId + '_share'), result.data.share_grant);
    }).catch(function(err){
      if (errEl) { errEl.textContent = err.message; errEl.style.display = 'block'; }
      // This used to read fields[0].form_submit_label — a property no field row
      // has — so a failed submit always relabelled the button 'Register',
      // discarding the tenant's own wording. Now it restores the real label.
      if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = ${JSON.stringify(submitLabelText)}; }
    });
  }

  // ---- email domain proof (a member or student type) ----
  // The same rule payments/pricing.js#emailMeetsProof enforces on submit,
  // checked as the address is typed so the answer comes before the form ends.
  function proofMiss(email){
    var ty = null; for (var i = 0; i < TYPES.length; i++) if (TYPES[i].id === selectedTypeId) ty = TYPES[i];
    if (!ty || !ty.proof || !ty.proof.length) return '';
    var host = String(email || '').toLowerCase().trim().split('@')[1] || '';
    if (!host) return '';
    var ok = ty.proof.some(function(d){
      var bare = String(d || '').toLowerCase().trim().replace(/^@/, '');
      if (bare.charAt(0) === '.') bare = bare.slice(1);
      return bare && (host === bare || host.slice(-(bare.length + 1)) === '.' + bare);
    });
    return ok ? '' : fillT(${J('{type} needs an email address at {domains}.')}, { type: ty.name, domains: ty.proof.join(', ') });
  }
  function emailInput(){ return formEl && (qs('[name=email]', formEl) || qs('input[type=email]', formEl)); }
  function showProof(msg){
    var el = emailInput(); var wrap = el && el.closest('.erf-field'); if (!wrap) return;
    var out = qs('.erf-error', wrap);
    if (msg) { wrap.classList.add('has-error'); if (out) out.textContent = msg; }
    else if (out && out.dataset.proof) { wrap.classList.remove('has-error'); out.textContent = ''; }
    if (out) out.dataset.proof = msg ? '1' : '';
  }
  (function(){ var el = emailInput(); if (el) el.addEventListener('change', function(){ showProof(proofMiss(el.value)); }); })();

  // ---- form submission ----
  if (formEl) {
    formEl.addEventListener('submit', function(e) {
      e.preventDefault();
      var errEl = qs('#' + formId + '_global_err'); if (errEl) errEl.style.display = 'none';
      buyerCache = gatherBuyer();
      var miss = proofMiss(buyerCache.email);
      if (miss) { showProof(miss); var em = emailInput(); if (em) em.focus(); return; }
      if (!payActive) { doRegister(); return; }
      var pos = (CFG && CFG.ticket_step_position) || 'before';
      if (pos === 'before') proceedToPayOrRegister();
      else { if (formEl) formEl.style.display = 'none'; renderTicketPhase(); ticketPhaseEl.style.display = ''; }
    });
  }
  // single / no attendee type: start the flow immediately (skips the type picker)
  if (!typeSection) beginFlow();

  // ---- country field population ----
  qsa('.erf-country-select').forEach(function(sel) {
    fetch('/public/countries.json').then(function(r){return r.json();}).then(function(countries){
      countries.forEach(function(c) {
        var opt = document.createElement('option');
        opt.value = c.code; opt.textContent = c.name;
        sel.appendChild(opt);
      });
    }).catch(function(){});
  });

  // initial logic pass
  applyLogic();
})();
`;
}

// The confirmation email's share link lands here (routes/share.js, GET /share).
// The same buttons the thank-you page draws, with a grant issued on the spot;
// without one it says so rather than showing buttons that would fail.
export function renderShareInviteHtml({ event, lang = 'en', share = null, grant = null }) {
  LANG = lang === 'ar' && event.arabic_enabled !== false ? 'ar' : 'en';
  const bg = event.bg_color || '#0f0a1a', surface = event.surface_color || '#1a1030', text = event.text_color || '#ffffff';
  const font = fontFor(LANG, event.font_family || 'Inter');
  const gfUrl = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(font)}:wght@400;600;700;800&display=swap`;
  return `<!DOCTYPE html>
<html lang="${escAttr(LANG)}" dir="${LANG === 'ar' || event.rtl ? 'rtl' : 'ltr'}">
<head>
<meta charset="UTF-8" /><meta name="viewport" content="width=device-width, initial-scale=1.0" />
<meta name="robots" content="noindex" />
<title>${esc(T('Tell your network you are going'))} — ${esc(event.title)}</title>
<link href="${escAttr(gfUrl)}" rel="stylesheet" />
<style>
  body { margin:0; background:${bg}; color:${text}; font-family:'${font}',sans-serif; min-height:100vh; display:flex; align-items:center; justify-content:center; padding:24px; }
  .card { background:${surface}; border-radius:16px; padding:36px 30px; max-width:440px; width:100%; text-align:center; box-shadow:0 20px 60px rgba(0,0,0,.35); }
  h1 { font-size:21px; margin:0 0 8px; } p { opacity:.75; font-size:14px; line-height:1.6; margin:0; }
  ${SHARE_CSS}
</style>
</head>
<body>
<div class="card">
  <h1>${esc(event.title)}</h1>
  ${grant ? '<div id="share"></div>' : `<p>${esc(T('Sharing is not available for this registration.'))}</p>`}
</div>
<script>
${shareJs(share)}
evcShare(document.getElementById('share'), ${JSON.stringify(grant)});
</script>
</body>
</html>`;
}

// Payment return page — where the gateway redirects the buyer back to. Reads the
// order id from the query (Paymob appends merchant_order_id) and polls order
// status; the webhook is the real source of truth, this is just UX.
export function renderPaymentReturnHtml({ event, lang = 'en', share = null }) {
  LANG = lang === 'ar' && event.arabic_enabled !== false ? 'ar' : 'en';
  const primary = event.primary_color || '#6c47ff';
  const bg = event.bg_color || '#0f0a1a';
  const surface = event.surface_color || '#1a1030';
  const text = event.text_color || '#ffffff';
  const font = fontFor(LANG, event.font_family || 'Inter');
  const gfUrl = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(font)}:wght@400;600;700;800&display=swap`;
  return `<!DOCTYPE html>
<html lang="${escAttr(LANG === 'ar' ? 'ar' : (event.locale || 'en'))}" dir="${LANG === 'ar' || event.rtl ? 'rtl' : 'ltr'}">
<head>
<meta charset="UTF-8" /><meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${esc(T('Payment'))} — ${esc(event.title)}</title>
<link href="${escAttr(gfUrl)}" rel="stylesheet" />
<style>
  body { margin:0; background:${bg}; color:${text}; font-family:'${font}',sans-serif; min-height:100vh; display:flex; align-items:center; justify-content:center; padding:24px; }
  .card { background:${surface}; border-radius:16px; padding:36px 30px; max-width:440px; width:100%; text-align:center; box-shadow:0 20px 60px rgba(0,0,0,.35); }
  .ic { width:68px; height:68px; border-radius:50%; display:flex; align-items:center; justify-content:center; font-size:36px; margin:0 auto 18px; }
  .ic.ok { background:rgba(31,157,104,.16); color:#3ddc97; } .ic.bad { background:rgba(214,51,90,.16); color:#ff6b8a; }
  .ic.wait { background:rgba(255,255,255,.08); }
  h1 { font-size:21px; margin:0 0 8px; } p { color:rgba(255,255,255,.7); font-size:14px; line-height:1.6; margin:0 0 6px; }
  .inv { font-size:12px; color:rgba(255,255,255,.5); margin-top:10px; }
  .btn { display:inline-block; margin-top:22px; background:${primary}; color:#fff; text-decoration:none; padding:12px 24px; border-radius:9px; font-weight:700; font-size:14px; border:none; cursor:pointer; }
  .spin { width:40px; height:40px; border:4px solid rgba(255,255,255,.15); border-top-color:${primary}; border-radius:50%; animation:sp 1s linear infinite; margin:0 auto 18px; }
  @keyframes sp { to { transform:rotate(360deg); } }
  ${SHARE_CSS}
</style>
</head>
<body>
<div class="card" id="card">
  <div class="spin"></div>
  <h1>${esc(T('Confirming your payment…'))}</h1>
  <p>${esc(T('Please wait a moment while we confirm your ticket.'))}</p>
  <p class="inv" id="wait-more" hidden></p>
</div>
<script>
${shareJs(share)}
(function(){
  var q = new URLSearchParams(location.search);
  var orderId = q.get('order') || q.get('merchant_order_id') || q.get('order_id');
  var card = document.getElementById('card');
  function escH(s){ return String(s == null ? '' : s).replace(/[&<>"]/g, function(c){ return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]; }); }
  function render(state, invoice, grant, up, d){
    var addon = d && d.kind === 'addon';
    if (state === 'paid' && addon) {
      card.innerHTML = '<div class="ic ok">✓</div><h1>' + ${J('Purchase complete')} + '</h1>'
        + '<p>' + ${J('Payment received. It is now on your registration, and any guests have their tickets by email.')} + '</p>'
        + (invoice ? '<p class="inv">' + ${J('Invoice')} + ' ' + invoice + '</p>' : '')
        + '<a class="btn" href="/">' + ${J('Back to event')} + '</a>';
    } else if (addon && (state === 'failed' || state === 'expired')) {
      card.innerHTML = '<div class="ic bad">✕</div><h1>' + ${J("Payment didn't go through")} + '</h1>'
        + '<p>' + ${J('Nothing was charged. Open the offer from your email or the app to try again.')} + '</p>'
        + '<a class="btn" href="/">' + ${J('Back to event')} + '</a>';
    } else if (state === 'paid') {
      card.innerHTML = '<div class="ic ok">✓</div><h1>' + ${J("You're registered!")} + '</h1>'
        + '<p>' + ${J('Payment received. Your QR ticket has been emailed to you.')} + '</p>'
        + (invoice ? '<p class="inv">' + ${J('Invoice')} + ' ' + invoice + '</p>' : '')
        + (up ? '<p>' + ${J('Registering colleagues? Groups of {n}+ pay {price} each on “{ticket}”.')}.split('{n}').join(up.min)
            .split('{price}').join(escH(up.currency) + ' ' + Number(up.unit).toLocaleString()).split('{ticket}').join(escH(up.ticket))
          + ' <a href="/register" style="color:inherit">' + ${J('Register a group')} + '</a></p>' : '')
        + '<div id="share"></div>'
        + '<a class="btn" href="/">' + ${J('Back to event')} + '</a>';
      evcShare(document.getElementById('share'), grant);
    } else if (state === 'failed' || state === 'expired') {
      card.innerHTML = '<div class="ic bad">✕</div><h1>' + ${J("Payment didn't go through")} + '</h1>'
        + '<p>' + ${J("Your payment wasn't completed and you have not been charged for a confirmed ticket. Please try again.")} + '</p>'
        + '<a class="btn" href="/register">' + ${J('Try again')} + '</a>';
    }
  }
  if (!orderId) { render('failed'); return; }
  // The reference is what a buyer quotes to the organizer if the ticket never
  // comes; the first block of the order id is enough to find it.
  var ref = escH(String(orderId).slice(0, 8).toUpperCase());
  function stillProcessing(){
    card.innerHTML = '<div class="ic wait">⏳</div><h1>' + ${J('Still processing')} + '</h1>'
      + '<p>' + ${J('This is taking longer than usual. If you completed payment, your ticket will arrive by email shortly.')} + '</p>'
      + '<p class="inv">' + ${J('Order reference')} + ' ' + ref + '</p>'
      + '<a class="btn" href="/">' + ${J('Back to event')} + '</a>';
  }
  var tries = 0;
  function again(){
    // After ~10 s, say it is normal and that leaving is safe: the webhook
    // settles the order whether or not this page is still open.
    if (tries === 5) {
      var w = document.getElementById('wait-more');
      if (w) { w.hidden = false; w.textContent = ${J('This can take up to a minute. You can close this page: your ticket will be emailed once payment is confirmed.')} + ' ' + ${J('Order reference')} + ' ' + String(orderId).slice(0, 8).toUpperCase(); }
    }
    if (tries < 30) return setTimeout(poll, 2000); // webhook may lag a few seconds
    stillProcessing();
  }
  function poll(){
    tries++;
    fetch('/api/orders/' + encodeURIComponent(orderId) + '/status')
      .then(function(r){ return r.json(); })
      .then(function(d){
        if (d.status === 'paid') return render('paid', d.invoice_number, d.share_grant, d.group_upsell, d);
        if (d.status === 'failed' || d.status === 'expired') return render(d.status, null, null, null, d);
        again();
      })
      // A dropped connection used to stop the loop with the spinner still
      // turning; it now ends on the same "still processing" screen.
      .catch(again);
  }
  poll();
})();
</script>
</body>
</html>`;
}
