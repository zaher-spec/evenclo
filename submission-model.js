// submission-model.js
// ────────────────────────────────────────────────────────────────────────────
// THE schema for a submission call, and the only validator for what an author
// typed into it. One implementation, two runtimes — the same trick, and for the
// same reason, as form-logic.js:
//
//   • server — routes/submit.js imports it. POST /submissions/:id/submit trusts
//     this and nothing the browser says about character counts.
//   • browser — the author page reads this file's SOURCE, strips the `export`
//     keywords and inlines it, so the live character counter under a case
//     section and the check that refuses the submit are the same code.
//
// That matters more here than on a registration form. A committee that caps a
// case section at 2,000 characters means it; an author who watches a counter
// say 1,987 and is then refused at submit has been lied to by the product on
// deadline night, and will say so to the committee.
//
// TWO RULES, asserted by scripts/test-submission-model.mjs:
//   1. No imports. The browser gets this file as raw text, not as a module.
//   2. Stripping /^export /gm leaves valid script-tag JavaScript.
//
// WHY THIS IS NOT THE REGISTRATION FORM BUILDER. A registration field asks one
// question. A scientific call needs per-field character caps a committee prints
// in its rules, prose-only enforcement (ESC forbids bullet points outright),
// per-field blinding, and fixed section presets that are the same at every
// cardiology congress on earth. None of that has a vocabulary in
// event_registration_fields, and bolting it on would put case-report rules in
// the path of every attendee registering for a trade show.
// ────────────────────────────────────────────────────────────────────────────

// The field kinds a call may ask. Deliberately short: a scientific call is
// mostly long prose with caps, and every kind here has to survive being
// rendered in an abstract book.
export const SUBMISSION_KINDS = [
  'text',        // one line — title, running head
  'textarea',    // the workhorse: an IMRaD block or a case section
  'select',
  'multiselect',
  'boolean',
  'number',
  'date',
  'keywords',    // a capped tag list, printed after the abstract
];

// A field the author is not allowed to leave empty, per the call.
// Shape of one schema entry (all optional but `key`, `label`, `kind`):
//   { key, label, kind, required, help, placeholder, options: [],
//     max_chars, min_chars, max_words, prose_only, max_items,
//     blind: true,      -- withheld from reviewers when the call is blinded
//     i18n: { ar: { label, help } } }

// ────────────────────────────────────────────────────────────────────────────
// Counting
// ────────────────────────────────────────────────────────────────────────────

// Arabic breaks the naive count twice over: `.length` counts UTF-16 code units,
// so an emoji or a rare glyph counts as two, and a base letter followed by a
// combining mark (tashkeel, or any Latin diacritic) counts as two characters
// for what the author sees as one. Intl.Segmenter is the only thing that gets
// this right, and it is in every runtime this ships to; Array.from is the
// fallback and is still correct on code points, which is one bug better than
// `.length`.
export function countGraphemes(text) {
  const s = String(text == null ? '' : text);
  if (!s) return 0;
  try {
    if (typeof Intl !== 'undefined' && Intl.Segmenter) {
      const seg = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
      let n = 0;
      for (const _ of seg.segment(s)) n++;
      return n;
    }
  } catch (_) { /* fall through */ }
  return Array.from(s).length;
}

// Whitespace-delimited, which is right for Arabic and English alike. Committees
// quote word counts for abstracts and character counts for case sections, so
// both are always returned and the schema decides which one is enforced.
export function countWords(text) {
  const s = String(text == null ? '' : text).trim();
  if (!s) return 0;
  return s.split(/\s+/).length;
}

export function countText(text) {
  return { chars: countGraphemes(text), words: countWords(text) };
}

// ────────────────────────────────────────────────────────────────────────────
// Prose-only
// ────────────────────────────────────────────────────────────────────────────

// ESC/EHRA case rules forbid bullet points: the section must read as prose. It
// is one of the two most common desk rejections and it is trivially detectable,
// so the author gets told while they can still fix it. Returns the 1-based line
// numbers that offend, so the editor can mark them.
export function bulletLines(text) {
  const out = [];
  const lines = String(text == null ? '' : text).split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    // A dash, bullet glyph, Arabic-Indic or Latin digit followed by . or ) —
    // anything a word processor would have turned into a list.
    if (/^\s*([-*•·‣▪]|\(?[0-9٠-٩]+[.)])\s+/.test(lines[i])) out.push(i + 1);
  }
  return out;
}

// ────────────────────────────────────────────────────────────────────────────
// Validation
// ────────────────────────────────────────────────────────────────────────────

function isBlank(v) {
  if (v == null) return true;
  if (Array.isArray(v)) return v.length === 0;
  return String(v).trim() === '';
}

function asArray(v) {
  if (Array.isArray(v)) return v;
  if (isBlank(v)) return [];
  try {
    const parsed = JSON.parse(v);
    if (Array.isArray(parsed)) return parsed;
  } catch (_) { /* a plain string */ }
  return [String(v)];
}

// Validates `data` against `schema`.
//   draft: true  — only checks caps and formats, never requiredness. An author
//                  saving a half-written case at 1am must not be argued with.
//   draft: false — the submit gate.
// Returns { ok, errors: {key: message}, counts: {key: {chars, words}} }.
// Messages are plain sentences because they are shown to the author verbatim;
// the caller localises by looking the key up, not by parsing the string.
export function validateSubmission(schema, data, options) {
  const opts = options || {};
  const draft = !!opts.draft;
  const errors = {};
  const counts = {};
  const fields = Array.isArray(schema) ? schema : [];

  for (const f of fields) {
    if (!f || !f.key) continue;
    const raw = data ? data[f.key] : undefined;
    const blank = isBlank(raw);

    if (f.kind === 'textarea' || f.kind === 'text') counts[f.key] = countText(raw);

    if (blank) {
      if (f.required && !draft) errors[f.key] = 'This is required.';
      continue;
    }

    switch (f.kind) {
      case 'text':
      case 'textarea': {
        const c = counts[f.key];
        if (f.max_chars && c.chars > f.max_chars) {
          errors[f.key] = `${c.chars} characters — the limit is ${f.max_chars}.`;
        } else if (f.min_chars && c.chars < f.min_chars && !draft) {
          errors[f.key] = `${c.chars} characters — at least ${f.min_chars} is required.`;
        } else if (f.max_words && c.words > f.max_words) {
          errors[f.key] = `${c.words} words — the limit is ${f.max_words}.`;
        } else if (f.prose_only) {
          const lines = bulletLines(raw);
          if (lines.length) {
            errors[f.key] = 'This section must be prose — remove the bullet points or numbered list.';
          }
        }
        break;
      }
      case 'select': {
        const allowed = (f.options || []).map(o => (o && o.value != null ? o.value : o));
        if (allowed.length && allowed.indexOf(String(raw)) === -1) {
          errors[f.key] = 'Choose one of the offered options.';
        }
        break;
      }
      case 'multiselect': {
        const allowed = (f.options || []).map(o => (o && o.value != null ? o.value : o));
        const picked = asArray(raw);
        if (allowed.length && picked.some(v => allowed.indexOf(String(v)) === -1)) {
          errors[f.key] = 'Choose from the offered options.';
        } else if (f.max_items && picked.length > f.max_items) {
          errors[f.key] = `Choose at most ${f.max_items}.`;
        }
        break;
      }
      case 'keywords': {
        const picked = asArray(raw);
        if (f.max_items && picked.length > f.max_items) {
          errors[f.key] = `At most ${f.max_items} keywords.`;
        }
        break;
      }
      case 'number': {
        const n = Number(raw);
        if (!isFinite(n)) errors[f.key] = 'Enter a number.';
        else if (f.min != null && n < f.min) errors[f.key] = `Must be at least ${f.min}.`;
        else if (f.max != null && n > f.max) errors[f.key] = `Must be at most ${f.max}.`;
        break;
      }
      case 'date': {
        if (isNaN(Date.parse(String(raw)))) errors[f.key] = 'Enter a valid date.';
        break;
      }
      default:
        break;
    }
  }

  return { ok: Object.keys(errors).length === 0, errors, counts };
}

// The fields a reviewer must not be shown when the call is blinded. The values
// are dropped by the reviewer query's projection; this is only the list.
export function blindKeys(schema) {
  return (Array.isArray(schema) ? schema : []).filter(f => f && f.blind && f.key).map(f => f.key);
}

// ────────────────────────────────────────────────────────────────────────────
// Eligibility
// ────────────────────────────────────────────────────────────────────────────

// Award streams gate on facts, not on merit: age ≤ 35, a completed Master's,
// the procedure performed in an Egyptian hospital. One rule per question.
//   { key, label, kind, rule: { op, value } }
// ops: lte | gte | eq | neq | in | is_true | is_false
//
// A failure FLAGS and never rejects. An eligibility rule read wrongly by
// software and applied silently is how a congress loses the case it wanted;
// the chair confirms every failure by hand.
export function evaluateEligibility(schema, data) {
  const fields = Array.isArray(schema) ? schema : [];
  const failures = [];
  for (const f of fields) {
    if (!f || !f.key || !f.rule) continue;
    const v = data ? data[f.key] : undefined;
    const r = f.rule;
    let ok = true;
    switch (r.op) {
      case 'lte':      ok = Number(v) <= Number(r.value); break;
      case 'gte':      ok = Number(v) >= Number(r.value); break;
      case 'eq':       ok = String(v) === String(r.value); break;
      case 'neq':      ok = String(v) !== String(r.value); break;
      case 'in':       ok = (r.value || []).map(String).indexOf(String(v)) !== -1; break;
      case 'is_true':  ok = v === true || v === 'true' || v === 'yes'; break;
      case 'is_false': ok = v === false || v === 'false' || v === 'no'; break;
      default:         ok = true;
    }
    // An unanswered gate is a failure, not a pass. The alternative is that
    // leaving the age box empty is the way past the age limit.
    if (isBlank(v) && r.op !== 'is_false') ok = false;
    if (!ok) failures.push({ key: f.key, label: f.label || f.key, rule: r });
  }
  return { passed: failures.length === 0, failures };
}

// ────────────────────────────────────────────────────────────────────────────
// Reference codes and titles
// ────────────────────────────────────────────────────────────────────────────

// CIT26-A-0417. Quoted on the phone, printed on the running order, read out at
// the desk — so: no ambiguity between O and 0, and a fixed width so a list of
// them sorts as text.
export function referenceCode(prefix, seq) {
  const p = String(prefix || 'SUB').toUpperCase().replace(/[^A-Z0-9-]/g, '');
  return `${p}-${String(seq).padStart(4, '0')}`;
}

// For the duplicate-title check on submit. Lowercased, diacritics and Arabic
// tashkeel stripped, alef/ya/ta-marbuta variants folded, punctuation and
// whitespace collapsed — the same title retyped by a co-author on a second
// account normalises to the same string. This is a duplicate check, not a
// plagiarism engine: that needs an external corpus and a paid API.
export function normalizeTitle(title) {
  let s = String(title == null ? '' : title).toLowerCase().trim();
  // Latin diacritics, then Arabic tashkeel and tatweel.
  if (s.normalize) s = s.normalize('NFD').replace(/[̀-ͯ]/g, '');
  s = s.replace(/[ً-ٰٟـ]/g, '');
  s = s.replace(/[أإآٱ]/g, 'ا').replace(/[ىي]/g, 'ي').replace(/ة/g, 'ه');
  s = s.replace(/[^\p{L}\p{N}\s]/gu, ' ');
  return s.replace(/\s+/g, ' ').trim();
}

// ────────────────────────────────────────────────────────────────────────────
// Presets
// ────────────────────────────────────────────────────────────────────────────

// Shipped as DATA, not as code paths. Two congresses in the same speciality use
// two different five-section case formats — ESC/EHRA's and the one ICOM runs at
// CardioAlex — and a committee picking one on call creation must be able to
// then edit it. Hard-coding either would mean the third format needs a deploy.
export const SECTION_PRESETS = {
  // ESC / EHRA clinical case. 2,000 characters per section, prose only. This is
  // the format the whole cardiology world copies.
  esc_case: {
    label: 'Clinical case — ESC / EHRA (5 sections, 2,000 chars each)',
    type_key: 'case',
    fields: [
      { key: 'presentation', kind: 'textarea', required: true, max_chars: 2000, prose_only: true,
        label: 'Reason for admission, history, examination, medication on admission' },
      { key: 'investigations', kind: 'textarea', required: true, max_chars: 2000, prose_only: true,
        label: 'Investigations (ECG, laboratory, X-ray, echocardiography)' },
      { key: 'management', kind: 'textarea', required: true, max_chars: 2000, prose_only: true,
        label: 'Further investigations and treatment, differential diagnosis, management rationale, guideline references' },
      { key: 'outcome', kind: 'textarea', required: true, max_chars: 2000, prose_only: true,
        label: 'Clinical outcome and complications' },
      { key: 'learning_points', kind: 'textarea', required: true, max_chars: 2000, prose_only: true,
        label: 'Take-home messages and learning points' },
    ],
  },

  // The shorter five-part structure ICOM runs at CardioAlex, where the case is
  // submitted today as a PowerPoint file with no structure enforced at all.
  icom_case: {
    label: 'Clinical case — Introduction / Presentation / Management / Discussion / Conclusions',
    type_key: 'case',
    fields: [
      { key: 'introduction',      kind: 'textarea', required: true, max_chars: 1500, label: 'Introduction' },
      { key: 'case_presentation', kind: 'textarea', required: true, max_chars: 2500, label: 'Case presentation' },
      { key: 'management',        kind: 'textarea', required: true, max_chars: 2000, label: 'Management' },
      { key: 'discussion',        kind: 'textarea', required: true, max_chars: 2000, label: 'Discussion' },
      { key: 'conclusions',       kind: 'textarea', required: true, max_chars: 1000, label: 'Conclusions' },
    ],
  },

  // Original research. Word-capped as a whole in most calls, but per-block caps
  // are what an author can actually act on while writing.
  imrad_abstract: {
    label: 'Research abstract — IMRaD (300 words total)',
    type_key: 'abstract',
    fields: [
      { key: 'background',  kind: 'textarea', required: true, max_words: 80,  label: 'Background and objectives' },
      { key: 'methods',     kind: 'textarea', required: true, max_words: 80,  label: 'Methods' },
      { key: 'results',     kind: 'textarea', required: true, max_words: 100, label: 'Results' },
      { key: 'conclusions', kind: 'textarea', required: true, max_words: 60,  label: 'Conclusions' },
      { key: 'keywords',    kind: 'keywords', max_items: 5, label: 'Keywords' },
    ],
  },

  // A call with nothing but a title and a body — a nurses' track, a technicians'
  // case, a symposium proposal. Here so "start from scratch" is one click and
  // not an empty screen.
  freeform: {
    label: 'Free-form — single body',
    type_key: 'abstract',
    fields: [
      { key: 'body', kind: 'textarea', required: true, max_words: 300, label: 'Abstract' },
    ],
  },
};

// The preset as a schema, with the labels the caller can then edit. Copied, not
// referenced, because a committee editing their call must never mutate the
// preset every other call was built from.
export function presetSchema(key) {
  const p = SECTION_PRESETS[key];
  if (!p) return [];
  return p.fields.map(f => JSON.parse(JSON.stringify(f)));
}

// A section preset is worth nothing if a call cannot say which one it used --
// the abstract book prints sections in order and needs the labels.
export function schemaFieldsByKey(schema) {
  const out = {};
  for (const f of (Array.isArray(schema) ? schema : [])) {
    if (f && f.key) out[f.key] = f;
  }
  return out;
}

// ────────────────────────────────────────────────────────────────────────────
// Windows
// ────────────────────────────────────────────────────────────────────────────

// Why a call will not accept a submission right now, or null if it will.
// Late-breakers are the same call past closes_at, flagged — not a second call,
// because a committee reviews them alongside everything else and the abstract
// book prints them together.
//   → { reason, late } — `late` is what the caller writes to submissions.is_late
export function callWindowState(call, now) {
  const t = now ? new Date(now) : new Date();
  if (!call) return { reason: 'not_found', late: false };
  if (call.status !== 'open') return { reason: 'closed', late: false };
  if (call.opens_at && t < new Date(call.opens_at)) return { reason: 'not_open', late: false };
  const closes = call.closes_at ? new Date(call.closes_at) : null;
  const lateCloses = call.late_closes_at ? new Date(call.late_closes_at) : null;
  if (closes && t > closes) {
    if (lateCloses && t <= lateCloses) return { reason: null, late: true };
    return { reason: 'closed', late: false };
  }
  return { reason: null, late: false };
}

// Who may file to this call (migration 076). Pure and here rather than in the
// route because BOTH doors have to ask it — the portal's submit and the public
// form's — and because the public page inlines this file's source, so the panel
// that says "register first" and the check that refuses are the same rule.
//
// `registration` is the author's confirmed registrants row for this event, or
// null. A 'public' call never looks at it: the whole point is that the author
// has no account and no ticket yet.
//   → a message to show the author, or null if they may submit.
export function accessBlock(call, registration) {
  if (!call) return 'No such call.';
  // Gated unless the organiser explicitly said public — the same way round as
  // the column's DEFAULT. Reading an unset value as public would publish the
  // form of every call that predates migration 076, and of any query that
  // forgets to select the column.
  if (call.access_mode === 'public') return null;
  if (registration) return null;
  return 'This call is open to registered delegates. Please register for the event first, then submit with the same email address.';
}
