// form-fields.js
// ────────────────────────────────────────────────────────────────────────────
// THE list of form field types. One definition per type, feeding four things
// that used to be four hand-maintained lists keyed by the same strings:
//
//   1. the editor's "add a field" menu and its labels   (form-editor.html)
//   2. the markup                                        (form-renderer.js)
//   3. how the browser reads the answer back out         (client getVal)
//   4. what counts as a valid answer                     (validateSubmission)
//
// Adding a type used to mean editing six places and hoping. Now it is one entry
// here, and scripts/test-form-model.mjs walks every entry.
//
// No imports: everything a renderer needs (escaping, translation) arrives in
// the context object, which keeps this loadable by the browser for (1) and free
// of a cycle back into form-renderer for (2).
//
// Entry shape:
//   label        what the editor calls it
//   group        how the add-menu groups it
//   hasOptions   shows the options editor
//   validation   which validation controls apply: min,max,minmax_number,
//                selections,file
//   read         how the browser reads the value: input | checkboxes | radio |
//                hidden | matrix | meetings
//   wrap         default | hide-label | none  (how the field shell is drawn)
//   render(ctx)  -> html string, or { input, wrap } to override the shell
//   validate(value, field, ctx) -> error string | null
// ────────────────────────────────────────────────────────────────────────────

const OPTIONS = (field) => (Array.isArray(field.options) ? field.options : []);
// A multi-answer value is stored as a JSON array string.
const selected = (value) => {
  try { const p = JSON.parse(value); return Array.isArray(p) ? p : (value ? [value] : []); }
  catch (e) { return value ? [value] : []; }
};

// text-ish types differ only by input type and autocomplete hint
function textish(type, autocomplete) {
  return {
    label: null, group: 'basic', hasOptions: false, validation: ['min', 'max'], read: 'input',
    render: ({ field, id, name, attrs }) =>
      `<input type="${type}" id="${id}" name="${name}"${attrs.value}${attrs.placeholder}${attrs.required}`
      + ` autocomplete="${autocomplete(field)}" />`,
  };
}

export const FIELD_TYPES = {
  text: { ...textish('text', (f) => (f.field_key === 'full_name' ? 'name' : 'off')),
    label: 'Short text' },
  email: { ...textish('email', () => 'email'), label: 'Email',
    validate: (v, field, { tf }) =>
      (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? null : tf('Please enter a valid email address')) },
  phone: { ...textish('tel', () => 'tel'), label: 'Phone' },
  url: { ...textish('url', () => 'off'), label: 'URL',
    validate: (v, field, { tf }) => {
      try { new URL(v); return null; } catch (e) { return tf('Please enter a valid URL (include https://)'); }
    } },

  textarea: {
    label: 'Long text', group: 'basic', hasOptions: false, validation: ['min', 'max'], read: 'input',
    render: ({ id, name, value, attrs, esc }) =>
      `<textarea id="${id}" name="${name}" rows="4"${attrs.placeholder}${attrs.required}>${esc(value)}</textarea>`,
  },

  number: {
    label: 'Number', group: 'basic', hasOptions: false, validation: ['minmax_number'], read: 'input',
    render: ({ field, id, name, attrs, escAttr }) => {
      const v = field.validation || {};
      return `<input type="number" id="${id}" name="${name}"${attrs.value}${attrs.placeholder}${attrs.required}`
        + `${v.min != null ? ` min="${escAttr(v.min)}"` : ''}`
        + `${v.max != null ? ` max="${escAttr(v.max)}"` : ''}`
        + `${v.step != null ? ` step="${escAttr(v.step)}"` : ''} />`;
    },
    validate: (v, field, { tf }) => {
      const val = field.validation || {}, n = parseFloat(v);
      if (val.min != null && n < val.min) return tf('{field} must be ≥ {n}', { n: val.min });
      if (val.max != null && n > val.max) return tf('{field} must be ≤ {n}', { n: val.max });
      return null;
    },
  },

  rating: {
    label: 'Rating', group: 'choice', hasOptions: false, validation: ['minmax_number'], read: 'radio',
    render: ({ field, name, value, escAttr, tf }) => {
      const max = (field.validation && field.validation.max) || 5;
      const stars = Array.from({ length: max }, (_, i) => i + 1).map(n => `
        <label class="erf-star-label" title="${escAttr(tf('{n} of {max}', { n, max }))}">
          <input type="radio" name="${name}" value="${n}"${value === String(n) ? ' checked' : ''} />
          <span>★</span>
        </label>`).join('');
      return `<div class="erf-rating" role="group" aria-label="${escAttr(field.label)}">${stars}</div>`;
    },
    validate: (v, field, { tf }) => {
      const val = field.validation || {}, n = parseFloat(v);
      if (val.min != null && n < val.min) return tf('{field} must be ≥ {n}', { n: val.min });
      if (val.max != null && n > val.max) return tf('{field} must be ≤ {n}', { n: val.max });
      return null;
    },
  },

  select: {
    label: 'Dropdown', group: 'choice', hasOptions: true, validation: [], read: 'input',
    render: ({ field, id, name, value, attrs, esc, escAttr, T }) => {
      const opts = OPTIONS(field).map(o =>
        `<option value="${escAttr(o.value)}"${value === o.value ? ' selected' : ''} data-option-val="${escAttr(o.value)}">${esc(o.label)}</option>`).join('');
      return `<select id="${id}" name="${name}"${attrs.required}><option value="">${esc(T('Select…'))}</option>${opts}</select>`;
    },
  },

  multiselect: {
    label: 'Multi-select', group: 'choice', hasOptions: true, validation: ['selections'], read: 'checkboxes',
    render: ({ field, name, value, esc, escAttr }) => {
      const sel = selected(value);
      const opts = OPTIONS(field).map(o =>
        `<label class="erf-option" data-option-val="${escAttr(o.value)}"><input type="checkbox" name="${name}" value="${escAttr(o.value)}"${sel.includes(o.value) ? ' checked' : ''} /> ${esc(o.label)}</label>`).join('');
      return `<div class="erf-option-group" role="group">${opts}</div>`;
    },
    validate: selectionCount,
  },

  checkbox: {
    label: 'Checkboxes', group: 'choice', hasOptions: true, validation: ['selections'], read: 'checkboxes',
    render: ({ field, name, value, esc, escAttr }) => {
      // No options at all means a single consent-style tick, and then the label
      // belongs beside the box rather than above it.
      if (!OPTIONS(field).length) {
        return { wrap: 'hide-label',
          input: `<label class="erf-option erf-single-check"><input type="checkbox" name="${name}" value="true"${value === 'true' ? ' checked' : ''} /> ${esc(field.label)}</label>` };
      }
      const sel = selected(value);
      const opts = OPTIONS(field).map(o =>
        `<label class="erf-option" data-option-val="${escAttr(o.value)}"><input type="checkbox" name="${name}" value="${escAttr(o.value)}"${sel.includes(o.value) ? ' checked' : ''} /> ${esc(o.label)}</label>`).join('');
      return `<div class="erf-option-group" role="group">${opts}</div>`;
    },
    validate: selectionCount,
  },

  radio: {
    label: 'Radio buttons', group: 'choice', hasOptions: true, validation: [], read: 'radio',
    render: ({ field, name, value, esc, escAttr }) => {
      const opts = OPTIONS(field).map(o =>
        `<label class="erf-option" data-option-val="${escAttr(o.value)}"><input type="radio" name="${name}" value="${escAttr(o.value)}"${value === o.value ? ' checked' : ''} /> ${esc(o.label)}</label>`).join('');
      return `<div class="erf-option-group" role="radiogroup">${opts}</div>`;
    },
  },

  date: {
    label: 'Date', group: 'datetime', hasOptions: false, validation: [], read: 'input',
    render: ({ id, name, attrs }) => `<input type="date" id="${id}" name="${name}"${attrs.value}${attrs.required} />`,
  },

  daterange: {
    label: 'Date range', group: 'datetime', hasOptions: false, validation: [], read: 'input',
    render: ({ id, name, attrs, esc, T }) => `
        <div class="erf-date-range">
          <div><label style="font-size:11.5px;margin-bottom:3px;display:block;">${esc(T('From'))}</label><input type="date" name="${name}_from" id="${id}_from"${attrs.required} /></div>
          <span class="erf-date-sep">→</span>
          <div><label style="font-size:11.5px;margin-bottom:3px;display:block;">${esc(T('To'))}</label><input type="date" name="${name}_to" id="${id}_to"${attrs.required} /></div>
        </div>`,
  },

  time: {
    label: 'Time', group: 'datetime', hasOptions: false, validation: [], read: 'input',
    render: ({ id, name, attrs }) => `<input type="time" id="${id}" name="${name}"${attrs.value}${attrs.required} />`,
  },

  // The file goes up the moment it is picked (POST /api/registration-files,
  // into the PRIVATE bucket) and the answer is the upload's id, carried by the
  // hidden input — which comes FIRST so the default reader finds it. Before
  // this, the answer was the browser's `C:\fakepath\cv.pdf` and no file was
  // ever stored. routes/public.js claims the id inside the registration
  // transaction, checking it belongs to this event and this field.
  file: {
    label: 'File upload', group: 'advanced', hasOptions: false, validation: ['file'], read: 'input',
    render: ({ field, id, name, attrs, escAttr }) =>
      `<input type="hidden" name="${name}" data-upload-id="1" />`
      + `<input type="file" id="${id}" data-upload-field="1"${attrs.required} accept="${escAttr(((field.validation || {}).allowed_types || []).join(',') || 'image/*,.pdf')}" />`
      + `<p class="erf-helper" data-upload-status="1"></p>`,
    validate: (v, field, { tf }) =>
      (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v) ? null
        : tf('Please upload {field} again')),
  },

  // The Egyptian national ID. Read by national-id.js, which arrives in ctx so
  // this file stays import-free for the browser.
  national_id: {
    label: 'National ID (Egypt)', group: 'advanced', hasOptions: false, validation: [], read: 'input',
    render: ({ id, name, attrs }) =>
      `<input type="text" id="${id}" name="${name}"${attrs.value}${attrs.placeholder}${attrs.required}`
      + ` inputmode="numeric" maxlength="20" autocomplete="off" dir="ltr" />`,
    validate: (v, field, { tf, parseNationalId }) =>
      (!parseNationalId || parseNationalId(v).ok ? null
        : tf('Please enter a valid 14-digit national ID')),
  },

  country: {
    label: 'Country', group: 'advanced', hasOptions: false, validation: [], read: 'input',
    // Options are filled in client-side from /public/countries.json — shipping
    // 250 <option>s in every render is a lot of bytes for one field.
    render: ({ id, name, attrs, esc, T }) =>
      `<select id="${id}" name="${name}"${attrs.required} class="erf-country-select" data-country-field="true"><option value="">${esc(T('Select country…'))}</option></select>`,
  },

  consent: {
    label: 'Consent', group: 'advanced', hasOptions: false, validation: [], read: 'input',
    render: ({ field, name, value, esc, attrs, T }) => `
        <div class="erf-consent">
          <div class="erf-consent-body">${T(field.helper_text || 'I agree to the terms and conditions.')}</div>
          <label class="erf-option erf-consent-check">
            <input type="checkbox" name="${name}" value="true"${value === 'true' ? ' checked' : ''}${attrs.required} />
            ${esc(T('I agree'))}
          </label>
        </div>`,
  },

  meetings: {
    label: '1:1 meeting picker', group: 'advanced', hasOptions: false, validation: [], read: 'meetings',
    // Embeds /meetings?pick=1 — the SAME widget the attendee and exhibitor apps
    // use — rather than a second slot picker that could drift from the real
    // availability. The frame postMessages its picks into the hidden input,
    // which stays empty until something is picked so `required` still means
    // something. src is set client-side from API_BASE, because in the editor
    // preview the page is served from the dashboard host, not the event's.
    render: ({ field, id, name, escAttr, LANG }) => {
      const h = Number((field.validation || {}).height) || 470;
      return `<input type="hidden" id="${id}" name="${name}" data-meetings-input="1" />
        <iframe class="erf-meetings-frame" data-meetings-src="/meetings?pick=1&amp;lang=${LANG}"
                title="${escAttr(field.label)}" loading="lazy"
                style="width:100%;border:1px solid var(--erf-border);border-radius:var(--erf-radius);display:block;height:${h}px;background:var(--erf-surface);"></iframe>
        <p class="erf-helper" data-meetings-count="1" style="margin-top:6px"></p>`;
    },
  },

  heading: {
    label: 'Section heading', group: 'layout', hasOptions: false, validation: [], read: 'none',
    wrap: 'none',
    render: ({ field, esc }) =>
      `<div class="erf-heading-block"><h3 class="erf-heading">${esc(field.label)}</h3>`
      + `${field.helper_text ? `<p class="erf-heading-sub">${esc(field.helper_text)}</p>` : ''}</div>`,
  },

  matrix: {
    label: 'Matrix', group: 'advanced', hasOptions: false, validation: [], read: 'matrix',
    render: ({ field, name, value, esc, escAttr, T }) => {
      const opts = field.options || {};
      const rows = Array.isArray(opts.rows) ? opts.rows : [];
      const cols = Array.isArray(opts.columns) ? opts.columns : [];
      let picked = {};
      try { picked = JSON.parse(value || '{}'); } catch (e) { picked = {}; }
      // Rows/columns are bare strings, not {label,value} options, so they only
      // get the dictionary — a tenant's own matrix wording stays English until
      // matrix gains its own translation shape.
      const head = `<tr><th></th>${cols.map(c => `<th>${esc(T(c))}</th>`).join('')}</tr>`;
      const body = rows.map(r => `
        <tr>
          <td>${esc(T(r))}</td>
          ${cols.map(c => `<td><input type="radio" name="${name}[${escAttr(r)}]" value="${escAttr(c)}"${picked[r] === c ? ' checked' : ''} /></td>`).join('')}
        </tr>`).join('');
      return `<table class="erf-matrix"><thead>${head}</thead><tbody>${body}</tbody></table>`;
    },
  },

  hidden: {
    label: 'Hidden value', group: 'layout', hasOptions: false, validation: [], read: 'hidden',
    wrap: 'hidden',
    render: ({ id, name, attrs }) => `<input type="hidden" id="${id}" name="${name}"${attrs.value} />`,
  },
};

// min/max chosen options, shared by the two multi-answer types.
function selectionCount(value, field, { tf }) {
  const v = field.validation || {};
  const arr = selected(value);
  if (v.min_selections && arr.length < v.min_selections) return tf('Select at least {n} option(s)', { n: v.min_selections });
  if (v.max_selections && arr.length > v.max_selections) return tf('Select at most {n} option(s)', { n: v.max_selections });
  return null;
}

// An unknown type in the database still has to render something rather than
// disappearing out of a form someone is trying to submit.
export const FALLBACK_TYPE = FIELD_TYPES.text;
export function fieldTypeDef(type) { return FIELD_TYPES[type] || FALLBACK_TYPE; }

// Serialised into the page so the client reads each answer the right way,
// instead of a switch that has to be kept in step with this file by hand.
export const FIELD_READERS = Object.fromEntries(
  Object.entries(FIELD_TYPES).map(([k, d]) => [k, d.read || 'input']));

// What the editor's "add a field" menu offers, in menu order.
export const FIELD_TYPE_GROUPS = [
  ['basic', 'Basic'],
  ['choice', 'Choices'],
  ['datetime', 'Date & time'],
  ['advanced', 'Advanced'],
  ['layout', 'Layout'],
];
export const FIELD_TYPE_LIST = Object.entries(FIELD_TYPES)
  .map(([key, d]) => ({ key, label: d.label, group: d.group || 'advanced', hasOptions: !!d.hasOptions }));
