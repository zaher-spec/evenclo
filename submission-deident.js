// submission-deident.js
// The de-identification pass. Runs on submit and on every file upload, and
// produces a REPORT, not a verdict — the call decides whether a finding blocks
// (submission_calls.deident_mode), and a human always sees it either way.
//
// WHY THIS EXISTS. A clinical case must not identify the patient, and at a
// blinded call it must not identify the author either. Today that check is a
// committee member reading 300 PowerPoint decks, which is why "please remove the
// hospital name from slide 4" is the most common desk rejection in the
// category. Nobody in this market does it automatically.
//
// WHAT IT IS NOT. It is not a guarantee and the wording anywhere it surfaces
// must never imply one. It reads text the author typed; it cannot read a
// hospital logo burned into a cath-lab still, and v1 does not OCR. What it does
// is catch the identifiers that are actually typed — which, in every rejected
// case anyone has looked at, is most of them.
//
// Pure and dependency-free so scripts/test-submission-deident.mjs asserts it
// with no database. `async` on purpose: an OCR or model-assisted pass slots in
// behind the same call sites without any of them changing.

// Facility words. The scan is on the WORD, not on a list of every hospital in
// Egypt: "Kasr Al Ainy Hospital" is caught by 'hospital', and a list of names
// would be permanently out of date. Both scripts, because a case written in
// Arabic names its hospital in Arabic.
const FACILITY_WORDS = [
  'hospital', 'clinic', 'medical center', 'medical centre', 'health center', 'health centre',
  'university', 'faculty of medicine', 'medical school', 'institute', 'polyclinic',
  'infirmary', 'teaching hospital', 'general hospital', 'military hospital',
  'مستشفى', 'مستشفي', 'عيادة', 'مركز طبي', 'جامعة', 'كلية الطب', 'معهد',
];

// Egyptian governorates and the cities that turn up in case reports, plus the
// MENA capitals a regional congress sees. Transliteration variants included
// because "Alexandria", "Alex" and "الإسكندرية" are one identifier.
const PLACE_WORDS = [
  'cairo', 'alexandria', 'giza', 'mansoura', 'tanta', 'zagazig', 'assiut', 'asyut',
  'aswan', 'luxor', 'suez', 'ismailia', 'port said', 'damietta', 'fayoum', 'faiyum',
  'minya', 'sohag', 'qena', 'beni suef', 'banha', 'benha', 'shibin', 'menoufia',
  'sharqia', 'dakahlia', 'gharbia', 'beheira', 'kafr el sheikh', 'matrouh', 'hurghada',
  'sharm el sheikh', 'new cairo', 'maadi', 'heliopolis', 'nasr city', 'smouha',
  'riyadh', 'jeddah', 'dubai', 'abu dhabi', 'doha', 'kuwait city', 'manama', 'muscat',
  'amman', 'beirut', 'baghdad', 'khartoum', 'tunis', 'algiers', 'casablanca', 'rabat',
  'القاهرة', 'الإسكندرية', 'الاسكندرية', 'الجيزة', 'المنصورة', 'طنطا', 'الزقازيق',
  'أسيوط', 'اسيوط', 'أسوان', 'الأقصر', 'السويس', 'الإسماعيلية', 'بورسعيد', 'دمياط',
  'الفيوم', 'المنيا', 'سوهاج', 'قنا', 'بني سويف', 'بنها', 'الرياض', 'جدة', 'دبي',
  'أبو ظبي', 'الدوحة', 'بيروت', 'عمان', 'بغداد', 'الخرطوم',
];

// Brand → active substance. ESC rules forbid trademarks outright and this is
// the single most common reason a case gets sent back, so the finding carries
// the replacement rather than just the complaint. Seeded with what turns up in
// Egyptian cardiology cases; a call extends it through config.drug_names.
const DRUG_BRANDS = {
  plavix: 'clopidogrel', brilique: 'ticagrelor', brilinta: 'ticagrelor',
  efient: 'prasugrel', eliquis: 'apixaban', xarelto: 'rivaroxaban',
  pradaxa: 'dabigatran', lipitor: 'atorvastatin', crestor: 'rosuvastatin',
  concor: 'bisoprolol', tenormin: 'atenolol', lasix: 'furosemide',
  aldactone: 'spironolactone', capoten: 'captopril', tritace: 'ramipril',
  cordarone: 'amiodarone', digoxin: 'digoxin', lanoxin: 'digoxin',
  glucophage: 'metformin', januvia: 'sitagliptin', jardiance: 'empagliflozin',
  forxiga: 'dapagliflozin', ozempic: 'semaglutide', lantus: 'insulin glargine',
  augmentin: 'amoxicillin/clavulanate', zithromax: 'azithromycin',
  panadol: 'paracetamol', voltaren: 'diclofenac', nexium: 'esomeprazole',
  ventolin: 'salbutamol', clexane: 'enoxaparin', heparin: 'heparin',
};

const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Latin word boundaries do not exist for Arabic in JavaScript's \b, so a term
// is matched with a lookaround on "not a letter" instead — which is correct in
// both scripts and is why 'عيادة' does not match inside a longer word.
function termRegex(term) {
  const t = esc(String(term).trim());
  if (!t) return null;
  return new RegExp(`(^|[^\\p{L}\\p{N}])(${t})(?=[^\\p{L}\\p{N}]|$)`, 'giu');
}

function* matches(text, term) {
  const re = termRegex(term);
  if (!re) return;
  let m;
  while ((m = re.exec(text)) !== null) {
    yield { index: m.index + m[1].length, text: m[2] };
    if (m.index === re.lastIndex) re.lastIndex++;
  }
}

// ±40 characters around the hit, so the author can see WHERE without the report
// carrying the whole section back to them.
function context(text, index, length) {
  const from = Math.max(0, index - 40);
  const to = Math.min(text.length, index + length + 40);
  return (from > 0 ? '…' : '') + text.slice(from, to).replace(/\s+/g, ' ') + (to < text.length ? '…' : '');
}

// The name check is on each NAME PART of three characters or more, not on the
// full string: a by-line reading "Ahmed M. El-Sayed" is identified in the body
// by "El-Sayed" alone. Two-letter fragments and initials are dropped, or every
// case mentioning "MI" is flagged.
function nameTerms(authors) {
  const out = new Set();
  for (const a of (authors || [])) {
    for (const part of String(a?.full_name || '').split(/[\s.,'-]+/)) {
      const p = part.trim();
      if (p.length >= 3) out.add(p);
    }
  }
  return [...out];
}

function affiliationTerms(authors) {
  const out = new Set();
  for (const a of (authors || [])) {
    for (const v of [a?.affiliation, a?.department, a?.city]) {
      const s = String(v || '').trim();
      if (s.length >= 3) out.add(s);
    }
  }
  return [...out];
}

// Every scanned string, tagged with where it came from so the report can point
// at the section rather than at an offset in a blob.
function scannableParts({ schema, data, title }) {
  const parts = [];
  if (title) parts.push({ key: '_title', label: 'Title', text: String(title) });
  const fields = Array.isArray(schema) ? schema : [];
  for (const f of fields) {
    if (!f || !f.key) continue;
    if (f.kind !== 'text' && f.kind !== 'textarea') continue;
    const v = data ? data[f.key] : undefined;
    if (v == null || String(v).trim() === '') continue;
    parts.push({ key: f.key, label: f.label || f.key, text: String(v) });
  }
  return parts;
}

// One pass over every scannable string.
//
// Returns { findings, checked, summary }. A finding is
//   { kind, term, field, field_label, context, suggestion, severity }
// kinds: author_name | affiliation | facility | place | identifier | drug_brand | custom
export async function scanSubmission({ schema, data, title, authors, config } = {}) {
  const cfg = config || {};
  const parts = scannableParts({ schema, data, title });
  const findings = [];

  const push = (f) => { if (findings.length < 200) findings.push(f); };

  const authorNames = nameTerms(authors);
  const affiliations = affiliationTerms(authors);
  const custom = Array.isArray(cfg.banned_terms) ? cfg.banned_terms : [];
  const drugs = { ...DRUG_BRANDS, ...(cfg.drug_names || {}) };
  // A call can turn off a class it does not care about — an open-review nurses'
  // track has no author blinding to protect, and flagging every author name
  // there trains people to ignore the report.
  const off = new Set(Array.isArray(cfg.deident_off) ? cfg.deident_off : []);

  for (const part of parts) {
    const text = part.text;

    if (!off.has('author_name')) {
      for (const term of authorNames) {
        for (const hit of matches(text, term)) {
          push({
            kind: 'author_name', term: hit.text, field: part.key, field_label: part.label,
            context: context(text, hit.index, hit.text.length), severity: 'high',
            suggestion: 'Remove the author name — reviewers must not be able to identify who wrote this.',
          });
        }
      }
    }

    if (!off.has('affiliation')) {
      for (const term of affiliations) {
        for (const hit of matches(text, term)) {
          push({
            kind: 'affiliation', term: hit.text, field: part.key, field_label: part.label,
            context: context(text, hit.index, hit.text.length), severity: 'high',
            suggestion: 'Remove the institution — it identifies the authors.',
          });
        }
      }
    }

    if (!off.has('facility')) {
      for (const term of FACILITY_WORDS) {
        for (const hit of matches(text, term)) {
          push({
            kind: 'facility', term: hit.text, field: part.key, field_label: part.label,
            context: context(text, hit.index, hit.text.length), severity: 'medium',
            suggestion: 'Name the type of centre, not the centre — "a tertiary referral centre".',
          });
        }
      }
    }

    if (!off.has('place')) {
      for (const term of PLACE_WORDS) {
        for (const hit of matches(text, term)) {
          push({
            kind: 'place', term: hit.text, field: part.key, field_label: part.label,
            context: context(text, hit.index, hit.text.length), severity: 'medium',
            suggestion: 'Remove the city — with a rare presentation it can identify the patient.',
          });
        }
      }
    }

    if (!off.has('drug_brand')) {
      for (const [brand, generic] of Object.entries(drugs)) {
        for (const hit of matches(text, brand)) {
          push({
            kind: 'drug_brand', term: hit.text, field: part.key, field_label: part.label,
            context: context(text, hit.index, hit.text.length), severity: 'medium',
            suggestion: `Use the active substance: ${generic}.`,
          });
        }
      }
    }

    if (!off.has('identifier')) {
      for (const hit of identifierHits(text)) {
        push({
          kind: 'identifier', term: hit.text, field: part.key, field_label: part.label,
          context: context(text, hit.index, hit.text.length), severity: hit.severity,
          suggestion: hit.suggestion,
        });
      }
    }

    for (const term of custom) {
      for (const hit of matches(text, term)) {
        push({
          kind: 'custom', term: hit.text, field: part.key, field_label: part.label,
          context: context(text, hit.index, hit.text.length), severity: 'medium',
          suggestion: 'This call does not allow this term.',
        });
      }
    }
  }

  const summary = {};
  for (const f of findings) summary[f.kind] = (summary[f.kind] || 0) + 1;

  return {
    findings,
    summary,
    checked: parts.map(p => p.key),
    // Stamped so a report read months later is read against the rules that
    // produced it, not the ones in force at the time of reading.
    scanned_at: new Date().toISOString(),
    version: 1,
  };
}

// Numbers that identify a person. Kept narrow on purpose: this is the check
// most likely to cry wolf, and a report full of false hits on "ejection
// fraction 55" is a report nobody reads.
function identifierHits(text) {
  const out = [];

  // Egyptian national ID: 14 digits. Unambiguous — nothing clinical is 14
  // digits long.
  for (const m of text.matchAll(/(?<![\d\p{L}])[0-9٠-٩]{14}(?![\d\p{L}])/gu)) {
    out.push({
      index: m.index, text: m[0], severity: 'high',
      suggestion: 'Remove the national ID number.',
    });
  }
  // A 7–12 digit run: the shape of a hospital or medical record number. Below
  // seven digits it is a lab value or a year range and the noise is not worth
  // it.
  //
  // The lookarounds exclude a decimal point only when a DIGIT is on the other
  // side of it — `(?![\d\p{L}.])` would have let a record number at the end of
  // a sentence through, because the full stop counted as part of a number.
  for (const m of text.matchAll(/(?<![\d\p{L}]|\d\.)[0-9٠-٩]{7,12}(?![\d\p{L}]|\.\d)/gu)) {
    if (m[0].length === 14) continue;
    out.push({
      index: m.index, text: m[0], severity: 'medium',
      suggestion: 'This looks like a medical record number — remove it.',
    });
  }
  // A full date. A year alone is fine and clinically necessary ("presented in
  // 2019"); a day and a month is a date of birth or an admission date, and both
  // identify.
  for (const m of text.matchAll(/(?<![\d])(\d{1,2}[\/.-]\d{1,2}[\/.-]\d{2,4}|\d{4}[\/.-]\d{1,2}[\/.-]\d{1,2})(?![\d])/g)) {
    out.push({
      index: m.index, text: m[0], severity: 'high',
      suggestion: 'Remove the exact date — use an interval such as "three months later".',
    });
  }
  // Contact details, which are never clinically necessary in a case report.
  for (const m of text.matchAll(/[^\s@]+@[^\s@]+\.[a-z]{2,}/gi)) {
    out.push({ index: m.index, text: m[0], severity: 'high', suggestion: 'Remove the email address.' });
  }
  for (const m of text.matchAll(/(?<![\d])(\+?20|0)1[0-9]{9}(?![\d])/g)) {
    out.push({ index: m.index, text: m[0], severity: 'high', suggestion: 'Remove the phone number.' });
  }
  return out;
}

// What the author sees above the submit button, and what the committee sees in
// the dossier. One sentence, because a paragraph is a paragraph nobody reads at
// 1am on deadline night.
export function deidentSummaryLine(scan) {
  const n = scan?.findings?.length || 0;
  if (!n) return 'Nothing that identifies a patient or an author was found in the text.';
  const kinds = Object.keys(scan.summary || {}).length;
  return `${n} thing${n === 1 ? '' : 's'} to check across ${kinds} categor${kinds === 1 ? 'y' : 'ies'} — review before you submit.`;
}

export const DEIDENT_KINDS = ['author_name', 'affiliation', 'facility', 'place', 'identifier', 'drug_brand', 'custom'];
