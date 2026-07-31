// form-renderer.js
// Server-side renderer for the registration form.
// Used by:
//   - /dashboard/api/events/:id/form/preview  (editor live preview)
//   - section-renderer.js renderRegistrationForm()  (public page)
//   - POST /registrants server-side logic evaluation
//
// No external dependencies.

import { t, tf, localize, fontFor } from './i18n.js';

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

// ── logic evaluator (runs both server + client-side) ─────

/**
 * Evaluate whether a single condition passes.
 * @param {object} cond  - {field_id, op, value}
 * @param {object} vals  - current form values keyed by field_id
 */
function evalCondition(cond, vals) {
  const actual = vals[cond.field_id];
  const target = cond.value;
  const actualStr = actual == null ? '' : String(actual).toLowerCase();
  const targetStr = target == null ? '' : String(target).toLowerCase();

  switch (cond.op) {
    case 'equals':         return actualStr === targetStr;
    case 'not_equals':     return actualStr !== targetStr;
    case 'contains':       return actualStr.includes(targetStr);
    case 'not_contains':   return !actualStr.includes(targetStr);
    case 'is_empty':       return !actual || actual === '';
    case 'is_not_empty':   return !!(actual && actual !== '');
    case 'greater_than':   return parseFloat(actual) > parseFloat(target);
    case 'less_than':      return parseFloat(actual) < parseFloat(target);
    case 'is_one_of': {
      const targets = Array.isArray(target) ? target.map(t => String(t).toLowerCase()) : [targetStr];
      // actual can be a JSON array (multiselect) or a plain string
      let actuals;
      try { actuals = JSON.parse(actual); } catch (_) { actuals = [actual]; }
      if (!Array.isArray(actuals)) actuals = [actuals];
      return actuals.some(a => targets.includes(String(a).toLowerCase()));
    }
    case 'is_not_one_of': {
      const targets = Array.isArray(target) ? target.map(t => String(t).toLowerCase()) : [targetStr];
      let actuals;
      try { actuals = JSON.parse(actual); } catch (_) { actuals = [actual]; }
      if (!Array.isArray(actuals)) actuals = [actuals];
      return !actuals.some(a => targets.includes(String(a).toLowerCase()));
    }
    default: return true;
  }
}

/**
 * Evaluate a rule group.
 * @param {object[]} conditions
 * @param {'all'|'any'} match
 * @param {object} vals
 */
function evalRuleGroup(conditions, match, vals) {
  if (!conditions?.length) return true;
  if (match === 'any') return conditions.some(c => evalCondition(c, vals));
  return conditions.every(c => evalCondition(c, vals));
}

/**
 * Given all fields and current values, return the set of visible field ids
 * and which fields are required.
 *
 * @param {object[]} fields  - DB field rows
 * @param {object}   vals    - {field_id: value}
 * @param {string}   attendeeTypeId
 * @returns {{ visibleIds: Set<string>, requiredIds: Set<string> }}
 */
function evaluateLogic(fields, vals, attendeeTypeId) {
  const visibleIds  = new Set();
  const requiredIds = new Set();

  for (const field of fields) {
    // Attendee-type filter
    if (field.attendee_type_ids?.length && attendeeTypeId) {
      if (!field.attendee_type_ids.includes(attendeeTypeId)) continue;
    }

    // Default state: visible, required as configured
    let visible  = true;
    let required = field.required;

    const rules = Array.isArray(field.logic_rules) ? field.logic_rules : [];
    for (const rule of rules) {
      const passes = evalRuleGroup(rule.conditions, rule.match || 'all', vals);
      if (!passes) continue;
      switch (rule.action) {
        case 'hide':      visible  = false; break;
        case 'show':      visible  = true;  break;
        case 'require':   required = true;  break;
        case 'unrequire': required = false; break;
      }
    }

    if (visible) {
      visibleIds.add(field.id);
      if (required) requiredIds.add(field.id);
    }
  }

  return { visibleIds, requiredIds };
}

/**
 * Server-side submission validation.
 * Returns { ok: true } or { ok: false, errors: {field_id: message} }
 */
export function validateSubmission(fields, rawValues, attendeeTypeId, lang = 'en') {
  const { visibleIds, requiredIds } = evaluateLogic(fields, rawValues, attendeeTypeId);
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
    // min/max length for text fields
    if (v.min && String(val).length < v.min) {
      errors[field.id] = tf(lang, '{field} must be at least {n} characters', { field: name, n: v.min });
    }
    if (v.max && String(val).length > v.max) {
      errors[field.id] = tf(lang, '{field} must be at most {n} characters', { field: name, n: v.max });
    }
    // number min/max
    if (field.field_type === 'number' || field.field_type === 'rating') {
      const n = parseFloat(val);
      if (v.min != null && n < v.min) errors[field.id] = tf(lang, '{field} must be ≥ {n}', { field: name, n: v.min });
      if (v.max != null && n > v.max) errors[field.id] = tf(lang, '{field} must be ≤ {n}', { field: name, n: v.max });
    }
    // multiselect min/max
    if (field.field_type === 'multiselect' || field.field_type === 'checkbox') {
      let arr;
      try { arr = JSON.parse(val); } catch (_) { arr = [val]; }
      if (!Array.isArray(arr)) arr = [arr];
      if (v.min_selections && arr.length < v.min_selections) {
        errors[field.id] = tf(lang, 'Select at least {n} option(s)', { n: v.min_selections });
      }
      if (v.max_selections && arr.length > v.max_selections) {
        errors[field.id] = tf(lang, 'Select at most {n} option(s)', { n: v.max_selections });
      }
    }
    // email
    if (field.field_type === 'email' && val && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val)) {
      errors[field.id] = t(lang, 'Please enter a valid email address');
    }
    // url
    if (field.field_type === 'url' && val) {
      try { new URL(val); } catch (_) { errors[field.id] = t(lang, 'Please enter a valid URL (include https://)'); }
    }
  }

  return Object.keys(errors).length ? { ok: false, errors } : { ok: true };
}

// ── field HTML renderers ──────────────────────────────────

function renderFieldHtml(rawField, value = '', opts = {}) {
  const { preview = false } = opts;
  // Resolved once, here, so every `case` below reads already-translated text.
  const field = localizeField(rawField);
  const id = `f_${field.id.replace(/-/g,'_')}`;
  // Built-ins carry a stable key so gatherBuyer() can find them by name in BOTH
  // single-page and multi-step forms. Everything else is addressed by uuid.
  const name = field.field_key || field.id;
  const reqAttr = field.required ? ' required' : '';
  const ph = field.placeholder ? ` placeholder="${escAttr(field.placeholder)}"` : '';
  const valAttr = value ? ` value="${escAttr(value)}"` : '';

  let input = '';

  switch (field.field_type) {
    case 'text':
    case 'email':
    case 'phone':
    case 'url':
      input = `<input type="${field.field_type === 'phone' ? 'tel' : field.field_type}" id="${id}" name="${name}"${valAttr}${ph}${reqAttr} autocomplete="${field.field_type === 'email' ? 'email' : field.field_key === 'full_name' ? 'name' : 'off'}" />`;
      break;

    case 'textarea':
      input = `<textarea id="${id}" name="${name}" rows="4"${ph}${reqAttr}>${esc(value)}</textarea>`;
      break;

    case 'number':
      const vn = field.validation || {};
      input = `<input type="number" id="${id}" name="${name}"${valAttr}${ph}${reqAttr}${vn.min!=null?` min="${escAttr(vn.min)}"`:''} ${vn.max!=null?`max="${escAttr(vn.max)}"`:''} ${vn.step!=null?`step="${escAttr(vn.step)}"`:''} />`;
      break;

    case 'rating': {
      const max = field.validation?.max || 5;
      const stars = Array.from({length: max}, (_, i) => i + 1).map(n => `
        <label class="erf-star-label" title="${tf(LANG, '{n} of {max}', { n, max })}">
          <input type="radio" name="${name}" value="${n}"${value===String(n)?' checked':''} />
          <span>★</span>
        </label>`).join('');
      input = `<div class="erf-rating" role="group" aria-label="${escAttr(field.label)}">${stars}</div>`;
      break;
    }

    case 'select': {
      const opts2 = Array.isArray(field.options) ? field.options : [];
      const optHtml = opts2.map(o => `<option value="${escAttr(o.value)}"${value===o.value?' selected':''}>${esc(o.label)}</option>`).join('');
      input = `<select id="${id}" name="${name}"${reqAttr}><option value="">${esc(T('Select…'))}</option>${optHtml}</select>`;
      break;
    }

    case 'multiselect': {
      const opts3 = Array.isArray(field.options) ? field.options : [];
      let selVals;
      try { selVals = JSON.parse(value); } catch (_) { selVals = value ? [value] : []; }
      const optHtml = opts3.map(o =>
        `<label class="erf-option"><input type="checkbox" name="${name}" value="${escAttr(o.value)}"${selVals.includes(o.value)?' checked':''} /> ${esc(o.label)}</label>`
      ).join('');
      input = `<div class="erf-option-group" role="group">${optHtml}</div>`;
      break;
    }

    case 'checkbox': {
      const opts4 = Array.isArray(field.options) ? field.options : [];
      if (opts4.length === 0) {
        // Single checkbox (consent-style)
        input = `<label class="erf-option erf-single-check"><input type="checkbox" name="${name}" value="true"${value==='true'?' checked':''} /> ${esc(field.label)}</label>`;
        return wrapField(field, input, id, { hideLabel: true });
      }
      let selVals4;
      try { selVals4 = JSON.parse(value); } catch (_) { selVals4 = value ? [value] : []; }
      const optHtml4 = opts4.map(o =>
        `<label class="erf-option"><input type="checkbox" name="${name}" value="${escAttr(o.value)}"${selVals4.includes(o.value)?' checked':''} /> ${esc(o.label)}</label>`
      ).join('');
      input = `<div class="erf-option-group" role="group">${optHtml4}</div>`;
      break;
    }

    case 'radio': {
      const opts5 = Array.isArray(field.options) ? field.options : [];
      const optHtml5 = opts5.map(o =>
        `<label class="erf-option"><input type="radio" name="${name}" value="${escAttr(o.value)}"${value===o.value?' checked':''} /> ${esc(o.label)}</label>`
      ).join('');
      input = `<div class="erf-option-group" role="radiogroup">${optHtml5}</div>`;
      break;
    }

    case 'date':
      input = `<input type="date" id="${id}" name="${name}"${valAttr}${reqAttr} />`;
      break;

    case 'daterange':
      input = `
        <div class="erf-date-range">
          <div><label style="font-size:11.5px;margin-bottom:3px;display:block;">${esc(T('From'))}</label><input type="date" name="${name}_from" id="${id}_from"${reqAttr} /></div>
          <span class="erf-date-sep">→</span>
          <div><label style="font-size:11.5px;margin-bottom:3px;display:block;">${esc(T('To'))}</label><input type="date" name="${name}_to" id="${id}_to"${reqAttr} /></div>
        </div>`;
      break;

    case 'time':
      input = `<input type="time" id="${id}" name="${name}"${valAttr}${reqAttr} />`;
      break;

    case 'file':
      input = `<input type="file" id="${id}" name="${name}"${reqAttr} accept="${escAttr((field.validation?.allowed_types || []).join(',') || 'image/*,.pdf')}" />`;
      break;

    case 'country': {
      // Abbreviated list — full list loaded client-side from /public/countries.json
      input = `<select id="${id}" name="${name}"${reqAttr} class="erf-country-select" data-country-field="true"><option value="">${esc(T('Select country…'))}</option></select>`;
      break;
    }

    case 'consent': {
      const body = T(field.helper_text || 'I agree to the terms and conditions.');
      input = `
        <div class="erf-consent">
          <div class="erf-consent-body">${body}</div>
          <label class="erf-option erf-consent-check">
            <input type="checkbox" name="${name}" value="true"${value==='true'?' checked':''}${reqAttr} />
            ${esc(T('I agree'))}
          </label>
        </div>`;
      return wrapField(field, input, id, { hideLabel: false });
    }

    case 'meetings': {
      // The meetings card: pick a 1:1 slot with an exhibitor while registering.
      // It embeds /meetings?pick=1 — the SAME widget the attendee and exhibitor
      // apps use — rather than a second slot picker that could drift from the
      // real availability. The frame postMessages its picks; the hidden input
      // below is what getVal() reads on submit, and it stays empty until
      // something is actually picked so `required` still means something.
      //
      // src is set by the client script from API_BASE, because in the editor's
      // preview this page is served from the dashboard host, not the event's.
      const h = Number(field.validation?.height) || 470;
      input = `<input type="hidden" id="${id}" name="${name}" data-meetings-input="1" />
        <iframe class="erf-meetings-frame" data-meetings-src="/meetings?pick=1&amp;lang=${LANG}"
                title="${escAttr(field.label)}" loading="lazy"
                style="width:100%;border:1px solid var(--erf-border);border-radius:var(--erf-radius);display:block;height:${h}px;background:var(--erf-surface);"></iframe>
        <p class="erf-helper" data-meetings-count="1" style="margin-top:6px"></p>`;
      break;
    }

    case 'heading':
      return `<div class="erf-heading-block"><h3 class="erf-heading">${esc(field.label)}</h3>${field.helper_text ? `<p class="erf-heading-sub">${esc(field.helper_text)}</p>` : ''}</div>`;

    case 'matrix': {
      const rows2  = Array.isArray(field.options?.rows)    ? field.options.rows    : [];
      const cols   = Array.isArray(field.options?.columns) ? field.options.columns : [];
      let values2 = {};
      try { values2 = JSON.parse(value || '{}'); } catch (_) {}
      // Matrix rows/columns are bare strings, not {label,value} options, so they
      // only get the dictionary — a tenant's own matrix wording stays English
      // until matrix gains its own translation shape.
      const head = `<tr><th></th>${cols.map(c=>`<th>${esc(T(c))}</th>`).join('')}</tr>`;
      const body2 = rows2.map(r => `
        <tr>
          <td>${esc(T(r))}</td>
          ${cols.map(c => `<td><input type="radio" name="${name}[${escAttr(r)}]" value="${escAttr(c)}"${values2[r]===c?' checked':''} /></td>`).join('')}
        </tr>`).join('');
      input = `<table class="erf-matrix"><thead>${head}</thead><tbody>${body2}</tbody></table>`;
      break;
    }

    case 'hidden':
      // Must still go through wrapField()'s data-field-id/data-field-type
      // wrapper — that's what getVal()/fieldEl() key off of to read this
      // field's value back out on submit. Returning bare <input> here (as
      // this used to) meant the value could never actually be collected.
      input = `<input type="hidden" id="${id}" name="${name}"${valAttr} />`;
      break;

    default:
      input = `<input type="text" id="${id}" name="${name}"${valAttr}${ph}${reqAttr} />`;
  }

  return wrapField(field, input, id);
}

function wrapField(field, inputHtml, id, { hideLabel = false } = {}) {
  if (field.field_type === 'hidden') {
    return `<div class="erf-field" data-field-id="${escAttr(field.id)}" data-field-type="${escAttr(field.field_type)}" style="display:none">${inputHtml}</div>`;
  }
  const req = field.required ? `<span class="erf-req" aria-hidden="true">*</span>` : '';
  const label = hideLabel ? '' : `<label class="erf-label" for="${id}">${esc(field.label)}${req}</label>`;
  const helper = field.helper_text && field.field_type !== 'consent'
    ? `<p class="erf-helper">${esc(field.helper_text)}</p>` : '';
  return `<div class="erf-field" data-field-id="${escAttr(field.id)}" data-field-type="${escAttr(field.field_type)}">${label}${helper}${inputHtml}<p class="erf-error" role="alert" aria-live="polite"></p></div>`;
}

// ── full form HTML renderer ───────────────────────────────

const FORM_CSS = `
:root {
  --erf-primary: PRIMARY;
  --erf-accent:  ACCENT;
  --erf-bg:      BG;
  --erf-surface: SURFACE;
  --erf-text:    TEXT;
  --erf-muted:   rgba(255,255,255,0.5);
  --erf-border:  rgba(255,255,255,0.12);
  --erf-radius:  8px;
  --erf-font:    FONT;
}
*, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
body { font-family: var(--erf-font); background: var(--erf-bg); color: var(--erf-text); line-height: 1.6; padding: 0; }
.erf-wrap { max-width: 580px; margin: 0 auto; padding: 32px 20px 60px; }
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
.erf-type-selector { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 10px; margin-bottom: 24px; }
.erf-type-card { background: var(--erf-surface); border: 2px solid var(--erf-border); border-radius: 10px; padding: 14px 16px; cursor: pointer; text-align: center; transition: border-color .15s, transform .15s; }
.erf-type-card:hover { border-color: var(--erf-accent); transform: translateY(-2px); }
.erf-type-card.selected { border-color: var(--erf-accent); background: color-mix(in srgb, var(--erf-accent) 8%, var(--erf-surface)); }
.erf-type-card-name { font-size: 14px; font-weight: 700; color: var(--erf-text); margin-bottom: 3px; }
.erf-type-card-desc { font-size: 12px; color: var(--erf-muted); }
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

export function renderFormHtml({ event, types, steps, fields, preview = false, previewApiBase = '', embed = false, invite = null, query = {}, lang = 'en' }) {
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
  const prefillValue = (f) => (f.field_key && query[f.field_key] != null) ? String(query[f.field_key]) : '';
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

  const css = FORM_CSS
    .replace('PRIMARY', primary).replace('ACCENT', accent)
    .replace('BG', bg).replace('SURFACE', surface)
    .replace('TEXT', text).replace('FONT', `'${font}', sans-serif`);

  // ---- attendee type selector ----
  const typeSelector = types.length > 1 ? `
    <div id="${formId}_type_section">
      <div class="erf-step-title">${esc(T('Select your registration type'))}</div>
      <div class="erf-type-selector" id="${formId}_types">
        ${types.map(raw => { const t2 = localize(raw, LANG, ['name', 'description']); return `
          <div class="erf-type-card" data-type-id="${escAttr(raw.id)}" data-type-name="${escAttr(raw.name)}" role="button" tabindex="0">
            <div class="erf-type-card-name">${esc(t2.name)}</div>
            ${t2.description ? `<div class="erf-type-card-desc">${esc(t2.description)}</div>` : ''}
            <div class="erf-type-card-price">${raw.price != null ? `$${raw.price}` : esc(T('Free'))}</div>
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
      const fieldsHtml = stepFields.map(f => renderFieldHtml(f, prefillValue(f), { preview })).join('');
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
        ${unassigned.map(f => renderFieldHtml(f, prefillValue(f), { preview })).join('')}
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
    const visibleHtml = fields
      .filter(f => f.field_type !== 'hidden')
      .map(f => renderFieldHtml(f, prefillValue(f), { preview }))
      .join('');
    const hiddenHtml = fields
      .filter(f => f.field_type === 'hidden')
      .map(f => renderFieldHtml(f, prefillValue(f), { preview }))
      .join('');
    formBody = `${visibleHtml}${whatsappConsentHtml(event, fields, formId)}${hiddenHtml}
      <input type="hidden" name="__attendee_type_id" id="${formId}_type_hidden" />
      <button type="submit" class="erf-btn erf-btn-primary erf-btn-block" id="${formId}_submit">${submitLabel}</button>`;
  }

  // ---- client-side JS (logic engine + form behaviour) ----
  const clientJs = buildClientJs({ formId, fields, types, isMulti, steps, preview, previewApiBase,
    submitLabelText: T(event.form_submit_label || 'Register') });

  return `<!DOCTYPE html>
<html lang="${escAttr(LANG === 'ar' ? 'ar' : (event.locale||'en'))}" dir="${LANG === 'ar' || event.rtl ? 'rtl' : 'ltr'}">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${esc(T('Register'))} — ${esc(event.title)}</title>
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link href="${escAttr(gfUrl)}" rel="stylesheet" />
<style>${css}</style>
${embed ? `<style>
  /* Embedded inside a page-builder section: sit flush and inherit the page's
     own background instead of painting a full dark panel, and drop the second
     event title (the host page already shows one). */
  html, body { background: transparent !important; min-height: 0 !important; }
  body { padding: 0 !important; display: block !important; }
  .erf-wrap { padding-top: 0 !important; margin: 0 auto; }
  .erf-title { display: none !important; }
</style>` : ''}
</head>
<body>
<div class="erf-wrap">
  <h1 class="erf-title">${esc(event.title)}</h1>
  ${typeSelector}
  <form id="${formId}" novalidate style="${types.length > 1 ? 'display:none;' : ''}">
    <div aria-hidden="true" style="position:absolute;left:-9999px;top:-9999px;height:0;width:0;overflow:hidden;">
      <label>${esc(T('Company website'))}<input type="text" name="company_website" tabindex="-1" autocomplete="off" /></label>
    </div>
    ${formBody}
    <p class="erf-global-error" id="${formId}_global_err"></p>
  </form>
  <div class="erf-success" id="${formId}_success">
    <div class="erf-success-icon" aria-hidden="true">✓</div>
    <h2>${esc(T("You're registered!"))}</h2>
    <p>${successMsg}</p>
  </div>
</div>
<script>
window.__ERF_T0 = window.__ERF_T0 || Date.now();
${clientJs}
</script>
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

function buildClientJs({ formId, fields, types, isMulti, steps, preview, previewApiBase = '', submitLabelText = 'Register' }) {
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
  var TYPES  = ${JSON.stringify(types.map(t => ({id:t.id, name:t.name})))};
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
  function getVal(fieldId) {
    var el = fieldEl(fieldId);
    if (!el) return '';
    var ft = el.dataset.fieldType;
    if (ft === 'checkbox' || ft === 'multiselect') {
      var checked = qsa('input[type=checkbox]:checked', el).map(function(i){return i.value;});
      return JSON.stringify(checked);
    }
    if (ft === 'radio') {
      var r = qs('input[type=radio]:checked', el);
      return r ? r.value : '';
    }
    if (ft === 'rating') {
      var rr = qs('input[type=radio]:checked', el);
      return rr ? rr.value : '';
    }
    var inp = qs('input,select,textarea', el);
    return inp ? inp.value : '';
  }
  function getAllVals() {
    var vals = {};
    if (selectedTypeId) vals['__attendee_type'] = selectedTypeId;
    FIELDS.forEach(function(f) { vals[f.id] = getVal(f.id); });
    return vals;
  }

  // ---- logic evaluation (mirrors server-side evaluateLogic) ----
  function evalCond(cond, vals) {
    var actual = vals[cond.field_id] || '';
    var target = cond.value;
    var aStr = String(actual).toLowerCase();
    var tStr = String(target||'').toLowerCase();
    switch (cond.op) {
      case 'equals':       return aStr === tStr;
      case 'not_equals':   return aStr !== tStr;
      case 'contains':     return aStr.includes(tStr);
      case 'not_contains': return !aStr.includes(tStr);
      case 'is_empty':     return !actual || actual === '';
      case 'is_not_empty': return !!(actual && actual !== '');
      case 'greater_than': return parseFloat(actual) > parseFloat(target);
      case 'less_than':    return parseFloat(actual) < parseFloat(target);
      case 'is_one_of': {
        var targets = Array.isArray(target) ? target.map(function(t){return String(t).toLowerCase();}) : [tStr];
        var actuals; try { actuals = JSON.parse(actual); } catch(_) { actuals = [actual]; }
        if (!Array.isArray(actuals)) actuals = [actuals];
        return actuals.some(function(a){return targets.indexOf(String(a).toLowerCase())>-1;});
      }
      case 'is_not_one_of': {
        var targets2 = Array.isArray(target) ? target.map(function(t){return String(t).toLowerCase();}) : [tStr];
        var actuals2; try { actuals2 = JSON.parse(actual); } catch(_) { actuals2 = [actual]; }
        if (!Array.isArray(actuals2)) actuals2 = [actuals2];
        return !actuals2.some(function(a){return targets2.indexOf(String(a).toLowerCase())>-1;});
      }
      default: return true;
    }
  }
  function evalGroup(conds, match, vals) {
    if (!conds||!conds.length) return true;
    if (match === 'any') return conds.some(function(c){return evalCond(c,vals);});
    return conds.every(function(c){return evalCond(c,vals);});
  }
  function applyLogic() {
    var vals = getAllVals();
    FIELDS.forEach(function(f) {
      var el = fieldEl(f.id);
      if (!el) return;
      // attendee type filter
      if (f.attendee_type_ids && f.attendee_type_ids.length && selectedTypeId) {
        if (f.attendee_type_ids.indexOf(selectedTypeId) === -1) {
          el.style.display = 'none'; return;
        }
      }
      var visible = true;
      var rules = Array.isArray(f.logic_rules) ? f.logic_rules : [];
      rules.forEach(function(rule) {
        var passes = evalGroup(rule.conditions, rule.match||'all', vals);
        if (!passes) return;
        if (rule.action === 'hide') visible = false;
        if (rule.action === 'show') visible = true;
      });
      el.style.display = visible ? '' : 'none';
      // option visibility
      if (f.visible_options && f.visible_options.length) {
        var optEls = el.querySelectorAll('[data-option-val]');
        optEls.forEach(function(optEl) {
          var optVal = optEl.dataset.optionVal;
          var rule = f.visible_options.find(function(r){return r.option_value===optVal;});
          if (!rule) return;
          var show = evalGroup(rule.conditions, rule.match||'all', vals);
          optEl.style.display = show ? '' : 'none';
        });
      }
    });
  }

  // ---- attendee type selection ----
  var typeSection = qs('#' + formId + '_type_section');
  var formEl = qs('#' + formId);
  var typeHidden = qs('#' + formId + '_type_hidden');
  if (typeSection) {
    qsa('.erf-type-card', typeSection).forEach(function(card) {
      card.addEventListener('click', function() {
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
  var nextBtn = qs('#' + formId + '_next');
  var backBtn = qs('#' + formId + '_back');
  if (nextBtn) nextBtn.addEventListener('click', function() {
    if (currentStep < totalSteps - 1) showStep(currentStep + 1);
  });
  if (backBtn) backBtn.addEventListener('click', function() {
    if (currentStep > 0) showStep(currentStep - 1);
  });

  // ---- live logic on field change ----
  if (formEl) {
    formEl.addEventListener('input',  applyLogic);
    formEl.addEventListener('change', applyLogic);
  }

  // ---- tickets & payment flow (Phase 2b) ----
  var API_BASE = PREVIEW ? ${JSON.stringify(previewApiBase || '')} : window.location.pathname.replace(/\\/register.*/, '');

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
  var CFG = null, TICKETS = [], payActive = false;
  var selTicket = null, selQty = 1, selProvider = null, buyerCache = null;
  var appliedCode = '', discountAmt = 0;
  var ticketPhaseEl = null, payPhaseEl = null, loadingEl = null;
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
    var pos = (CFG && CFG.ticket_step_position) || 'before';
    if (formEl) {
      formEl.parentNode.insertBefore(loadingEl, formEl);
      if (pos === 'before') formEl.parentNode.insertBefore(ticketPhaseEl, formEl);
      else formEl.parentNode.insertBefore(ticketPhaseEl, formEl.nextSibling);
      formEl.parentNode.insertBefore(payPhaseEl, ticketPhaseEl.nextSibling);
    } else if (wrap) { wrap.appendChild(loadingEl); wrap.appendChild(ticketPhaseEl); wrap.appendChild(payPhaseEl); }
  }
  function beginFlow(){
    ensurePhaseEls();
    if (formEl) formEl.style.display = 'none';
    ticketPhaseEl.style.display = 'none'; payPhaseEl.style.display = 'none';
    loadingEl.style.display = '';
    fetchConfig().then(fetchTickets).then(function(){
      loadingEl.style.display = 'none';
      payActive = TICKETS.length > 0;
      var pos = (CFG && CFG.ticket_step_position) || 'before';
      if (payActive && pos === 'before') { renderTicketPhase(); ticketPhaseEl.style.display = ''; }
      else { if (formEl) { formEl.style.display = ''; if (typeof showStep === 'function') showStep(0); } }
    });
  }
  function renderTicketPhase(){
    var cards = TICKETS.map(function(t){
      var price = (t.kind === 'free') ? '<span class="erf-tc-price free">Free</span>' : '<span class="erf-tc-price">' + currC() + ' ' + moneyC(t.price) + '</span>';
      return '<div class="erf-ticket-card" data-ticket="' + t.id + '"><div class="erf-tc-main"><div class="erf-tc-name">' + escHtml(t.name) + '</div>' + (t.description ? '<div class="erf-tc-desc">' + escHtml(t.description) + '</div>' : '') + '</div>' + price + '</div>';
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
    if (selTicket && selTicket.kind !== 'free' && Number(selTicket.price) > 0) showPayPhase();
    else doRegister();
  }
  function showPayPhase(){
    if (formEl) formEl.style.display = 'none';
    if (ticketPhaseEl) ticketPhaseEl.style.display = 'none';
    var methods = (CFG && CFG.payment_methods) || [];
    if (!methods.length) { showGlobalError(${J('No payment method is available. Please contact the organizer.')}); if (formEl) formEl.style.display = ''; return; }
    selProvider = methods[0].provider_id;
    var unit = Number(selTicket.price), sub = unit * selQty, total = sub, taxLine = '';
    function row(a, b){ return '<div class="erf-pay-row"><span>' + a + '</span><span>' + b + '</span></div>'; }
    if (CFG.tax && CFG.tax.enabled && CFG.tax.rate) {
      if (CFG.tax.inclusive) { var net = sub / (1 + CFG.tax.rate / 100); taxLine = row(escHtml(CFG.tax.name) + ' ' + ${J('(incl.)')}, currC() + ' ' + moneyC(sub - net)); }
      else { var tax = sub * CFG.tax.rate / 100; taxLine = row(escHtml(CFG.tax.name) + ' (' + CFG.tax.rate + '%)', currC() + ' ' + moneyC(tax)); total = sub + tax; }
    }
    var methodHtml = methods.length > 1 ? methods.map(function(m, i){ return '<div class="erf-pay-method' + (i === 0 ? ' selected' : '') + '" data-pm="' + m.provider_id + '"><input type="radio" name="' + formId + '_pm" ' + (i === 0 ? 'checked' : '') + '/> ' + escHtml(m.label || m.provider) + '</div>'; }).join('') : '';
    var grand = Math.max(0, total - discountAmt);
    var discLine = discountAmt > 0 ? row(${J('Discount')}, '− ' + currC() + ' ' + moneyC(discountAmt)) : '';
    payPhaseEl.innerHTML = '<div class="erf-step-title">' + ${J('Payment')} + '</div><div class="erf-pay-summary">'
      + row(escHtml(selTicket.name) + ' × ' + selQty, currC() + ' ' + moneyC(sub)) + taxLine + discLine
      + '<div class="erf-pay-total"><span>' + ${J('Total')} + '</span><span>' + currC() + ' ' + moneyC(grand) + '</span></div></div>'
      + '<div class="erf-promo" style="display:flex;gap:8px;margin-bottom:14px;">'
      + '<input type="text" id="' + formId + '_promo" placeholder="' + ${J('Promo code')} + '" value="' + escHtml(appliedCode) + '" style="flex:1;text-transform:uppercase;" />'
      + '<button type="button" class="erf-btn" id="' + formId + '_promo_apply" style="padding:11px 18px;">' + (discountAmt > 0 ? ${J('Remove')} : ${J('Apply')}) + '</button></div>'
      + '<p class="erf-promo-msg" id="' + formId + '_promo_msg" style="font-size:12.5px;margin:-8px 0 12px;"></p>'
      + (methodHtml ? '<div style="margin-bottom:16px">' + methodHtml + '</div>' : '')
      + '<button type="button" class="erf-btn erf-btn-primary erf-btn-block" id="' + formId + '_pay">' + ${J('Pay')} + ' ' + currC() + ' ' + moneyC(grand) + '</button>'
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
  }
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
        discount_code: appliedCode || null })
    }).then(function(r){ return r.json().then(function(d){ return {ok:r.ok, data:d}; }); })
    .then(function(res){ if (!res.ok) throw new Error(res.data.error || ${J('Could not start payment')}); window.location.href = res.data.redirect_url; })
    .catch(function(e){ if (err){ err.textContent = e.message + ' ' + ${J('Please try again.')}; err.style.display = 'block'; } if (btn){ btn.disabled = false; btn.textContent = ${J('Retry payment')}; } });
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
    if (typeSection) typeSection.style.display = 'none';
    var successEl = qs('#' + formId + '_success'); if (successEl) successEl.style.display = 'block';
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
        invite_token: (window.__INVITE_TOKEN || null),
        company_website: ((qs('[name=company_website]', formEl) || {}).value || ''),
        form_elapsed_ms: (Date.now() - (window.__ERF_T0 || Date.now())) })
    }).then(function(r){ return r.json().then(function(d){ return {ok:r.ok, data:d}; }); })
    .then(function(result){
      if (!result.ok) throw new Error(result.data.error || ${J('Registration failed')});
      showSuccess();
    }).catch(function(err){
      if (errEl) { errEl.textContent = err.message; errEl.style.display = 'block'; }
      // This used to read fields[0].form_submit_label — a property no field row
      // has — so a failed submit always relabelled the button 'Register',
      // discarding the tenant's own wording. Now it restores the real label.
      if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = ${JSON.stringify(submitLabelText)}; }
    });
  }

  // ---- form submission ----
  if (formEl) {
    formEl.addEventListener('submit', function(e) {
      e.preventDefault();
      var errEl = qs('#' + formId + '_global_err'); if (errEl) errEl.style.display = 'none';
      buyerCache = gatherBuyer();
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

// Payment return page — where the gateway redirects the buyer back to. Reads the
// order id from the query (Paymob appends merchant_order_id) and polls order
// status; the webhook is the real source of truth, this is just UX.
export function renderPaymentReturnHtml({ event, lang = 'en' }) {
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
</style>
</head>
<body>
<div class="card" id="card">
  <div class="spin"></div>
  <h1>${esc(T('Confirming your payment…'))}</h1>
  <p>${esc(T('Please wait a moment while we confirm your ticket.'))}</p>
</div>
<script>
(function(){
  var q = new URLSearchParams(location.search);
  var orderId = q.get('order') || q.get('merchant_order_id') || q.get('order_id');
  var card = document.getElementById('card');
  function render(state, invoice){
    if (state === 'paid') {
      card.innerHTML = '<div class="ic ok">✓</div><h1>' + ${J("You're registered!")} + '</h1>'
        + '<p>' + ${J('Payment received. Your QR ticket has been emailed to you.')} + '</p>'
        + (invoice ? '<p class="inv">' + ${J('Invoice')} + ' ' + invoice + '</p>' : '')
        + '<a class="btn" href="/">' + ${J('Back to event')} + '</a>';
    } else if (state === 'failed' || state === 'expired') {
      card.innerHTML = '<div class="ic bad">✕</div><h1>' + ${J("Payment didn't go through")} + '</h1>'
        + '<p>' + ${J("Your payment wasn't completed and you have not been charged for a confirmed ticket. Please try again.")} + '</p>'
        + '<a class="btn" href="/register">' + ${J('Try again')} + '</a>';
    }
  }
  if (!orderId) { render('failed'); return; }
  var tries = 0;
  function poll(){
    tries++;
    fetch('/api/orders/' + encodeURIComponent(orderId) + '/status')
      .then(function(r){ return r.json(); })
      .then(function(d){
        if (d.status === 'paid') return render('paid', d.invoice_number);
        if (d.status === 'failed' || d.status === 'expired') return render(d.status);
        if (tries < 30) return setTimeout(poll, 2000); // webhook may lag a few seconds
        card.innerHTML = '<div class="ic wait">⏳</div><h1>' + ${J('Still processing')} + '</h1>'
          + '<p>' + ${J('This is taking longer than usual. If you completed payment, your ticket will arrive by email shortly.')} + '</p>'
          + '<a class="btn" href="/">' + ${J('Back to event')} + '</a>';
      })
      .catch(function(){ if (tries < 30) setTimeout(poll, 2000); });
  }
  poll();
})();
</script>
</body>
</html>`;
}
