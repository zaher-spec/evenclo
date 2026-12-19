// submit-portal-renderer.js
// The author's page, at /submit on an event subdomain.
//
// Same contract as speaker-portal-renderer.js: a pure function, client JS in a
// template literal, and NO author data in the HTML — everything is fetched from
// /api/submit/* once the session cookie is in place, so a cached page can never
// carry one author's abstract to another.
//
// THE ONE THING THIS PAGE MUST GET RIGHT is the character counter. A committee
// caps a case section at 2,000 characters and prints that in its rules; an
// author who watches a counter say 1,987 and is then refused at submit has been
// lied to by the product on deadline night, and says so to the committee. So
// the counter is not a second implementation — submission-model.js's own source
// is inlined below and the browser runs the same countGraphemes() the server
// validates with. That is the trick form-renderer.js uses for form-logic.js, and
// scripts/test-inline-js.mjs parses what actually reaches the browser.
//
// Themed by portal-skin.css: an author is working with the committee, not
// browsing the event site.

import { readFileSync } from 'fs';
import { t, dirFor } from './i18n.js';
import { scriptJson } from './script-json.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// submission-model.js is required to have no imports and to survive having its
// `export ` keywords stripped; scripts/test-submission-model.mjs asserts both.
const MODEL_SRC = readFileSync(new URL('./submission-model.js', import.meta.url), 'utf8')
  .replace(/^export /gm, '');

const STRINGS = [
  'Submissions', 'Sign out', 'Loading…', 'Save', 'Saved', 'Cancel', 'Submit', 'Back',
  'Your email', 'Email me a link', 'Enter your email address.',
  'If that address can submit to this event, a link is on its way.',
  'Something went wrong. Try again.',
  'Your submissions', 'Nothing yet.', 'Open calls', 'Start a submission', 'Open',
  'No calls are open right now.', 'Closes', 'Late-breaking until', 'Opens',
  'Draft', 'Submitted', 'Under review', 'Decided', 'Withdrawn', 'Late',
  'Title', 'Authors', 'Add author', 'Remove', 'Presenting', 'Corresponding',
  'Full name', 'Email', 'Affiliation', 'City', 'Country',
  'Mark which author will present.', 'Files', 'Add a file', 'No files yet.',
  'characters', 'words', 'of', 'over the limit',
  'Save draft', 'Submit to the committee', 'Withdraw this submission',
  'Why are you withdrawing?', 'This cannot be undone.',
  'Before you submit', 'We found things that could identify a patient or an author.',
  'Nothing that identifies a patient or an author was found in the text.',
  'Submit anyway', 'Let me fix these',
  'Some answers still need attention', 'Your reference',
  'Submission fee', 'Pay the submission fee', 'The fee has been paid.',
  'The committee has waived this fee.',
  'The committee has decided', 'Accept', 'Decline', 'You accepted this offer.',
  'You declined this offer.', 'Eligibility', 'This call is closed.',
  'Prose only — no bullet points or numbered lists.',
  'All times are the venue’s local time', 'Track',
];

function css() {
  return `
* { box-sizing:border-box; margin:0; padding:0; }
body { background:var(--bg); color:var(--text); line-height:1.55; }
.w { max-width:820px; margin:0 auto; padding:30px 18px 90px; }
.top { display:flex; align-items:center; gap:12px; margin-bottom:10px; }
.top img { max-height:34px; }
.top h1 { font-size:19px; flex:1; }
.who { font-size:12.5px; color:var(--text-muted); margin-bottom:22px; }
button { font:inherit; cursor:pointer; }
.btn { background:var(--purple); color:#fff; border:none; border-radius:9px; padding:11px 18px; font-size:13.5px; }
.btn:disabled { opacity:.5; cursor:default; }
.ghost { background:none; border:1px solid var(--border); color:var(--text); border-radius:9px; padding:9px 15px; font-size:12.5px; }
.danger { background:none; border:1px solid var(--border); color:var(--danger); border-radius:9px; padding:9px 15px; font-size:12.5px; }
.card { background:var(--surface); border:1px solid var(--border); border-radius:14px; padding:20px; margin-bottom:14px; }
.card h2 { font-size:15px; margin-bottom:3px; }
.card .sub { font-size:12.5px; color:var(--text-muted); margin-bottom:14px; }
.sub-row { display:flex; align-items:flex-start; gap:12px; border-bottom:1px solid var(--border); padding:14px 0; }
.sub-row:last-child { border-bottom:none; }
.sub-row .m { flex:1; min-width:0; }
.sub-t { font-size:14.5px; }
.sub-m { font-size:12px; color:var(--text-muted); margin-top:3px; }
.ref { font-family:var(--mono,monospace); font-size:12px; color:var(--text-muted); }
.chip { font-size:11px; padding:3px 10px; border-radius:20px; display:inline-block; white-space:nowrap; }
.chip.draft { background:var(--surface2); color:var(--text-muted); }
.chip.submitted, .chip.under_review { background:rgba(98,65,133,.12); color:var(--purple); }
.chip.decided { background:rgba(30,126,58,.12); color:#1E7E3A; }
.chip.withdrawn { background:var(--surface2); color:var(--text-dim); text-decoration:line-through; }
.chip.late { background:rgba(255,163,69,.16); color:#9A5B00; }
label { display:block; margin:14px 0 4px; font-size:13px; }
label .req { color:var(--danger); }
input[type=text], input[type=email], select, textarea {
  width:100%; background:var(--bg); border:1px solid var(--border); color:var(--text);
  border-radius:9px; padding:10px 11px; font:inherit; font-size:13.5px; }
textarea { resize:vertical; min-height:150px; line-height:1.6; }
.count { font-size:11.5px; color:var(--text-dim); margin-top:4px; text-align:end; }
.count.over { color:var(--danger); }
.help { font-size:11.5px; color:var(--text-dim); margin-top:4px; }
.fielderr { font-size:12px; color:var(--danger); margin-top:4px; }
.row { display:flex; gap:10px; flex-wrap:wrap; } .row>div { flex:1; min-width:150px; }
.author { border:1px solid var(--border); border-radius:11px; padding:12px; margin-bottom:10px; }
.author .flags { display:flex; gap:16px; margin-top:10px; font-size:12.5px; align-items:center; }
.author .flags label { display:flex; align-items:center; gap:6px; margin:0; }
.file { display:flex; align-items:center; gap:9px; font-size:12.5px; padding:7px 0; border-bottom:1px solid var(--border); }
.file span { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.file button { background:none; border:none; color:var(--danger); font-size:12px; }
.err { background:rgba(239,68,68,.08); border:1px solid rgba(239,68,68,.3); color:#B3261E;
  border-radius:9px; padding:9px 11px; font-size:12.5px; margin-bottom:12px; display:none; }
.ok { color:#1E7E3A; font-size:12.5px; margin-top:10px; }
.empty { color:var(--text-dim); font-size:13px; text-align:center; padding:22px; }
.note { font-size:11.5px; color:var(--text-dim); margin-top:9px; line-height:1.55; }
.actions { display:flex; gap:10px; flex-wrap:wrap; align-items:center; margin-top:18px; }
.actions .spacer { flex:1; }
/* The de-identification report. Deliberately not styled as an error: it is a
   list of things to look at, and a committee may not be blocking on it. */
.deident { border:1px solid rgba(255,163,69,.4); background:rgba(255,163,69,.07);
  border-radius:11px; padding:14px; margin-bottom:14px; }
.deident h3 { font-size:13.5px; margin-bottom:8px; }
.find { font-size:12.5px; padding:8px 0; border-bottom:1px solid rgba(255,163,69,.25); }
.find:last-child { border-bottom:none; }
.find b { font-weight:600; }
.find .ctx { color:var(--text-muted); font-size:11.5px; margin-top:3px; font-style:italic; }
.find .fix { color:var(--text-muted); font-size:11.5px; margin-top:3px; }
.decision { border:1px solid rgba(30,126,58,.35); background:rgba(30,126,58,.06);
  border-radius:11px; padding:16px; margin-bottom:14px; }
.gate { max-width:420px; margin:14vh auto; text-align:center; padding:0 20px; }
.gate h1 { font-size:22px; margin-bottom:10px; }
.gate p { color:var(--text-muted); font-size:14px; line-height:1.6; }
.gate input { text-align:start; margin-top:14px; }
`;
}

function head(event, L, title) {
  return `<!DOCTYPE html><html lang="${esc(L)}" dir="${dirFor(L)}"><head><meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<meta name="robots" content="noindex" />
<title>${esc(title)} — ${esc(event.title || '')}</title>
<style>${css()}</style>
<link rel="stylesheet" href="/portal-skin.css" /></head>`;
}

// The way in, and the way back in when a link has expired. The endpoint behind
// it ALWAYS answers 200, so the copy must not promise an email went out —
// anything that confirmed the address would turn this into a probe for who is
// submitting to the congress.
export function renderSubmitGateHtml({ event, error, lang = 'en' }) {
  const L = lang === 'ar' && event.arabic_enabled !== false ? 'ar' : 'en';
  const T = (x) => t(L, x);
  const S = {};
  for (const k of ['Your email', 'Email me a link', 'Enter your email address.',
                   'If that address can submit to this event, a link is on its way.',
                   'Something went wrong. Try again.']) S[k] = T(k);
  return `${head(event, L, T('Submissions'))}<body>
<div class="gate">
  ${event.logo_url ? `<img src="${esc(event.logo_url)}" alt="" style="max-height:44px;margin-bottom:18px;" />` : ''}
  <h1>${esc(T('Submissions'))}</h1>
  <p>${esc(event.title || '')}</p>
  ${error ? `<div class="err" style="display:block;margin-top:16px;text-align:start">${esc(error)}</div>` : ''}
  <form id="f" style="margin-top:18px">
    <input type="email" id="em" placeholder="${esc(S['Your email'])}" autocomplete="email" required />
    <div class="err" id="e"></div>
    <div class="ok" id="ok" style="display:none"></div>
    <button class="btn" id="go" type="submit" style="width:100%;margin-top:14px;padding:12px">${esc(S['Email me a link'])}</button>
  </form>
</div>
<script>
var S = ${scriptJson(S)};
document.getElementById('f').addEventListener('submit', function (ev) {
  ev.preventDefault();
  var em = document.getElementById('em').value.trim();
  var e = document.getElementById('e'), ok = document.getElementById('ok'), go = document.getElementById('go');
  e.style.display = 'none';
  if (!em) { e.textContent = S['Enter your email address.']; e.style.display = 'block'; return; }
  go.disabled = true;
  fetch('/api/submit/auth/request-link', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: em })
  }).then(function (r) { return r.json(); }).then(function () {
    ok.textContent = S['If that address can submit to this event, a link is on its way.'];
    ok.style.display = 'block';
  }).catch(function () {
    e.textContent = S['Something went wrong. Try again.']; e.style.display = 'block';
    go.disabled = false;
  });
});
</script>
</body></html>`;
}

export function renderSubmitPortalHtml({ event, lang = 'en' }) {
  const L = lang === 'ar' && event.arabic_enabled !== false ? 'ar' : 'en';
  const T = (x) => t(L, x);
  const S = {};
  for (const k of STRINGS) S[k] = T(k);

  return `${head(event, L, T('Submissions'))}<body>
<div class="w">
  <div class="top">
    ${event.logo_url ? `<img src="${esc(event.logo_url)}" alt="" />` : ''}
    <h1>${esc(T('Submissions'))}</h1>
    <button class="ghost" id="out">${esc(T('Sign out'))}</button>
  </div>
  <div class="who" id="who"></div>
  <div class="err" id="err"></div>
  <div id="app"><div class="empty">${esc(T('Loading…'))}</div></div>
  <div class="note">${esc(T('All times are the venue’s local time'))}</div>
</div>
<script>
${MODEL_SRC}
</script>
<script>
var S = ${scriptJson(S)};
var LANG = ${scriptJson(L)};
var D = { me: null, submissions: [], calls: [] };
var view = { name: 'list', id: null };
var current = null;          // the loaded submission being edited
var dirty = false;
var saveTimer = null;

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}
function api(path, opts) {
  return fetch('/api/submit' + path, Object.assign({ headers: { 'Content-Type': 'application/json' } }, opts || {}))
    .then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (body) {
        if (!r.ok) throw new Error(body.error || S['Something went wrong. Try again.']);
        return body;
      });
    });
}
function fail(msg) {
  var el = document.getElementById('err');
  el.textContent = msg || S['Something went wrong. Try again.'];
  el.style.display = 'block';
  window.scrollTo(0, 0);
}
function clearFail() { document.getElementById('err').style.display = 'none'; }
function fmtDate(v) {
  if (!v) return '';
  try { return new Date(v).toLocaleDateString(LANG === 'ar' ? 'ar-EG' : 'en-GB',
    { day: 'numeric', month: 'short', year: 'numeric' }); } catch (e) { return ''; }
}
function statusLabel(s) {
  return { draft: S['Draft'], submitted: S['Submitted'], under_review: S['Under review'],
           decided: S['Decided'], withdrawn: S['Withdrawn'] }[s] || s;
}

// ── the list ────────────────────────────────────────────────────────────────
function renderList() {
  var h = '';
  h += '<div class="card"><h2>' + esc(S['Your submissions']) + '</h2>';
  if (!D.submissions.length) {
    h += '<div class="empty">' + esc(S['Nothing yet.']) + '</div>';
  } else {
    h += D.submissions.map(function (s) {
      var meta = [s.call_name, s.reference_code || '', s.submitted_at ? fmtDate(s.submitted_at) : ''].filter(Boolean).join(' · ');
      return '<div class="sub-row">' +
        '<div class="m">' +
          '<div class="sub-t">' + esc(s.title || S['Draft']) + '</div>' +
          '<div class="sub-m">' + esc(meta) + '</div>' +
        '</div>' +
        (s.is_late ? '<span class="chip late">' + esc(S['Late']) + '</span> ' : '') +
        '<span class="chip ' + esc(s.status) + '">' + esc(statusLabel(s.status)) + '</span>' +
        '<button class="ghost" data-open="' + esc(s.id) + '">' + esc(S['Open']) + '</button>' +
      '</div>';
    }).join('');
  }
  h += '</div>';

  h += '<div class="card"><h2>' + esc(S['Open calls']) + '</h2>';
  var open = D.calls.filter(function (c) { return !c.window.reason; });
  if (!open.length) {
    h += '<div class="empty">' + esc(S['No calls are open right now.']) + '</div>';
  } else {
    h += open.map(function (c) {
      var when = c.window.late
        ? S['Late-breaking until'] + ' ' + fmtDate(c.late_closes_at)
        : (c.closes_at ? S['Closes'] + ' ' + fmtDate(c.closes_at) : '');
      return '<div class="sub-row">' +
        '<div class="m"><div class="sub-t">' + esc(c.name) + '</div>' +
        '<div class="sub-m">' + esc(when) + '</div></div>' +
        '<button class="btn" data-start="' + esc(c.id) + '">' + esc(S['Start a submission']) + '</button>' +
      '</div>';
    }).join('');
  }
  h += '</div>';
  document.getElementById('app').innerHTML = h;
}

// ── the editor ──────────────────────────────────────────────────────────────
function fieldHtml(f, value, error) {
  var id = 'f_' + f.key;
  var label = '<label for="' + esc(id) + '">' + esc(f.label) +
    (f.required ? ' <span class="req">*</span>' : '') + '</label>';
  var input;
  if (f.kind === 'textarea') {
    input = '<textarea id="' + esc(id) + '" data-key="' + esc(f.key) + '">' + esc(value || '') + '</textarea>';
  } else if (f.kind === 'select') {
    input = '<select id="' + esc(id) + '" data-key="' + esc(f.key) + '"><option value=""></option>' +
      (f.options || []).map(function (o) {
        var v = (o && o.value != null) ? o.value : o;
        var l = (o && o.label != null) ? o.label : v;
        return '<option value="' + esc(v) + '"' + (String(value) === String(v) ? ' selected' : '') + '>' + esc(l) + '</option>';
      }).join('') + '</select>';
  } else if (f.kind === 'boolean') {
    input = '<label style="display:flex;align-items:center;gap:8px;margin-top:2px"><input type="checkbox" data-key="' +
      esc(f.key) + '"' + (value ? ' checked' : '') + ' /> ' + esc(f.help || '') + '</label>';
  } else if (f.kind === 'number') {
    input = '<input type="text" inputmode="numeric" id="' + esc(id) + '" data-key="' + esc(f.key) +
      '" value="' + esc(value == null ? '' : value) + '" />';
  } else {
    input = '<input type="text" id="' + esc(id) + '" data-key="' + esc(f.key) +
      '" value="' + esc(value == null ? '' : value) + '" />';
  }
  var extra = '';
  if (f.kind === 'textarea' || f.kind === 'text') {
    extra += '<div class="count" id="c_' + esc(f.key) + '"></div>';
  }
  if (f.prose_only) extra += '<div class="help">' + esc(S['Prose only — no bullet points or numbered lists.']) + '</div>';
  else if (f.help && f.kind !== 'boolean') extra += '<div class="help">' + esc(f.help) + '</div>';
  if (error) extra += '<div class="fielderr">' + esc(error) + '</div>';
  return '<div class="fieldwrap">' + label + input + extra + '</div>';
}

function authorHtml(a, i) {
  return '<div class="author" data-author="' + i + '">' +
    '<div class="row">' +
      '<div><label>' + esc(S['Full name']) + '</label><input type="text" data-a="full_name" value="' + esc(a.full_name || '') + '" /></div>' +
      '<div><label>' + esc(S['Email']) + '</label><input type="email" data-a="email" value="' + esc(a.email || '') + '" /></div>' +
    '</div>' +
    '<div class="row">' +
      '<div><label>' + esc(S['Affiliation']) + '</label><input type="text" data-a="affiliation" value="' + esc(a.affiliation || '') + '" /></div>' +
      '<div><label>' + esc(S['City']) + '</label><input type="text" data-a="city" value="' + esc(a.city || '') + '" /></div>' +
      '<div><label>' + esc(S['Country']) + '</label><input type="text" data-a="country" value="' + esc(a.country || '') + '" /></div>' +
    '</div>' +
    '<div class="flags">' +
      '<label><input type="radio" name="presenting" data-a="is_presenting"' + (a.is_presenting ? ' checked' : '') + ' /> ' + esc(S['Presenting']) + '</label>' +
      '<label><input type="checkbox" data-a="is_corresponding"' + (a.is_corresponding ? ' checked' : '') + ' /> ' + esc(S['Corresponding']) + '</label>' +
      '<button class="danger" data-rmauthor="' + i + '" style="margin-inline-start:auto">' + esc(S['Remove']) + '</button>' +
    '</div>' +
  '</div>';
}

function renderEditor(errors, deident) {
  var s = current.submission;
  var schema = s.form_schema || [];
  var readOnly = s.status === 'withdrawn' || !!current.window.reason;
  var h = '';

  if (current.decision) {
    var d = current.decision;
    h += '<div class="decision"><h3>' + esc(S['The committee has decided']) + '</h3>' +
      '<div style="margin-top:8px">' + (d.letter_body || '') + '</div>';
    if (d.author_response === 'pending') {
      h += '<div class="actions"><button class="btn" id="acc">' + esc(S['Accept']) + '</button>' +
           '<button class="ghost" id="dec">' + esc(S['Decline']) + '</button></div>';
    } else {
      h += '<div class="ok">' + esc(d.author_response === 'accepted' ? S['You accepted this offer.'] : S['You declined this offer.']) + '</div>';
    }
    h += '</div>';
  }

  // The fee falls due when the submission is filed, never before — so this
  // panel only ever appears next to something that has already been sent.
  if (s.requires_fee && s.status !== 'draft') {
    h += '<div class="card"><h2>' + esc(S['Submission fee']) + '</h2>';
    if (s.fee_status === 'paid') {
      h += '<div class="ok">' + esc(S['The fee has been paid.']) + '</div>';
    } else if (s.fee_status === 'waived') {
      h += '<div class="ok">' + esc(S['The committee has waived this fee.']) + '</div>';
    } else {
      h += '<div class="sub-m">' + esc((s.fee_amount || '') + ' ' + (s.fee_currency || '')) + '</div>' +
           '<div class="actions"><button class="btn" id="pay">' + esc(S['Pay the submission fee']) + '</button></div>';
    }
    h += '</div>';
  }

  if (deident && deident.findings && deident.findings.length) {
    h += '<div class="deident"><h3>' + esc(S['Before you submit']) + '</h3>' +
      '<div class="sub-m">' + esc(S['We found things that could identify a patient or an author.']) + '</div>' +
      deident.findings.map(function (f) {
        return '<div class="find"><b>' + esc(f.term) + '</b> — ' + esc(f.field_label) +
          '<div class="ctx">' + esc(f.context) + '</div>' +
          '<div class="fix">' + esc(f.suggestion) + '</div></div>';
      }).join('') +
      '<div class="actions"><button class="btn" id="anyway">' + esc(S['Submit anyway']) + '</button>' +
      '<button class="ghost" id="fixem">' + esc(S['Let me fix these']) + '</button></div></div>';
  }

  h += '<div class="card">';
  h += '<button class="ghost" id="back" style="margin-bottom:14px">' + esc(S['Back']) + '</button>';
  h += '<h2>' + esc(s.call_name) + '</h2>';
  if (s.reference_code) h += '<div class="ref">' + esc(S['Your reference']) + ': ' + esc(s.reference_code) + '</div>';
  if (current.window.reason) h += '<div class="sub-m">' + esc(S['This call is closed.']) + '</div>';

  h += '<label for="ti">' + esc(S['Title']) + ' <span class="req">*</span></label>' +
       '<input type="text" id="ti" value="' + esc(s.title || '') + '" />';
  if (errors && errors._title) h += '<div class="fielderr">' + esc(errors._title) + '</div>';
  if ((current.tracks || []).length) {
    h += '<label for="tr">' + esc(S['Track']) + '</label><select id="tr"><option value=""></option>' +
      current.tracks.map(function (t) {
        return '<option value="' + esc(t.id) + '"' + (String(s.track_id || '') === String(t.id) ? ' selected' : '') + '>' + esc(t.name) + '</option>';
      }).join('') + '</select>';
  }

  h += schema.map(function (f) {
    return fieldHtml(f, (s.form_data || {})[f.key], errors && errors[f.key]);
  }).join('');
  h += '</div>';

  // The committee's eligibility questions. Same field markup, its own data
  // attribute, so collect() keeps them out of form_data.
  var elig = Array.isArray(s.eligibility_schema) ? s.eligibility_schema : [];
  if (elig.length) {
    h += '<div class="card"><h2>' + esc(S['Eligibility']) + '</h2>' +
      elig.map(function (f) { return eligHtml(f, (s.eligibility_data || {})[f.key]); }).join('') + '</div>';
  }

  h += '<div class="card"><h2>' + esc(S['Authors']) + '</h2>' +
       '<div class="sub">' + esc(S['Mark which author will present.']) + '</div>' +
       '<div id="authors">' + current.authors.map(authorHtml).join('') + '</div>' +
       '<button class="ghost" id="addauthor">' + esc(S['Add author']) + '</button></div>';

  h += '<div class="card"><h2>' + esc(S['Files']) + '</h2>';
  h += current.files.length
    ? current.files.map(function (f) {
        return '<div class="file"><span>' + esc(f.display_filename || f.original_filename) + '</span>' +
          '<button data-rmfile="' + esc(f.id) + '">' + esc(S['Remove']) + '</button></div>';
      }).join('')
    : '<div class="empty">' + esc(S['No files yet.']) + '</div>';
  h += '<input type="file" id="fileinput" style="margin-top:12px" /></div>';

  h += '<div class="actions">' +
    (readOnly ? '' : '<button class="btn" id="save">' + esc(S['Save draft']) + '</button>') +
    (readOnly || s.status !== 'draft' && s.status !== 'submitted' && s.status !== 'under_review'
      ? '' : '<button class="btn" id="submit">' + esc(S['Submit to the committee']) + '</button>') +
    '<span class="spacer"></span>' +
    (s.status === 'withdrawn' ? '' : '<button class="danger" id="wd">' + esc(S['Withdraw this submission']) + '</button>') +
    '<span class="ok" id="savedmsg" style="display:none">' + esc(S['Saved']) + '</span>' +
  '</div>';

  document.getElementById('app').innerHTML = h;
  wireEditor();
  updateCounts();
}

// The live counter. countGraphemes and countWords come from the inlined
// submission-model.js — the same functions the server validates with, which is
// the entire reason this page can promise a number.
function updateCounts() {
  var s = current.submission;
  (s.form_schema || []).forEach(function (f) {
    if (f.kind !== 'textarea' && f.kind !== 'text') return;
    var el = document.querySelector('[data-key="' + f.key + '"]');
    var out = document.getElementById('c_' + f.key);
    if (!el || !out) return;
    var v = el.value || '';
    var txt = '', over = false;
    if (f.max_chars) {
      var n = countGraphemes(v);
      txt = n + ' ' + S['of'] + ' ' + f.max_chars + ' ' + S['characters'];
      over = n > f.max_chars;
    } else if (f.max_words) {
      var w = countWords(v);
      txt = w + ' ' + S['of'] + ' ' + f.max_words + ' ' + S['words'];
      over = w > f.max_words;
    } else {
      txt = countWords(v) + ' ' + S['words'];
    }
    out.textContent = txt;
    out.className = over ? 'count over' : 'count';
  });
}

function eligHtml(f, value) {
  return fieldHtml(f, value, null)
    .replace(/data-key=/g, 'data-elig=').replace(/"f_/g, '"g_').replace(/"c_/g, '"gc_');
}
function collectElig() {
  var data = {};
  document.querySelectorAll('[data-elig]').forEach(function (el) {
    data[el.getAttribute('data-elig')] = el.type === 'checkbox' ? el.checked : el.value;
  });
  return data;
}

function collect() {
  var data = {};
  document.querySelectorAll('[data-key]').forEach(function (el) {
    var k = el.getAttribute('data-key');
    data[k] = el.type === 'checkbox' ? el.checked : el.value;
  });
  return data;
}
function collectAuthors() {
  var out = [];
  document.querySelectorAll('[data-author]').forEach(function (box) {
    var a = {};
    box.querySelectorAll('[data-a]').forEach(function (el) {
      var k = el.getAttribute('data-a');
      a[k] = (el.type === 'checkbox' || el.type === 'radio') ? el.checked : el.value;
    });
    out.push(a);
  });
  return out;
}

function saveDraft(quiet) {
  var body = { form_data: collect(), title: document.getElementById('ti').value };
  if (document.querySelector('[data-elig]')) body.eligibility_data = collectElig();
  if (document.getElementById('tr')) body.track_id = document.getElementById('tr').value || null;
  return api('/submissions/' + current.submission.id, { method: 'PATCH', body: JSON.stringify(body) })
    .then(function (r) {
      current.submission.form_data = r.submission.form_data;
      current.submission.title = r.submission.title;
      current.submission.eligibility_data = r.submission.eligibility_data;
      current.submission.track_id = r.submission.track_id;
      dirty = false;
      if (!quiet) {
        var m = document.getElementById('savedmsg');
        if (m) { m.style.display = 'inline'; setTimeout(function () { m.style.display = 'none'; }, 2000); }
      }
      return api('/submissions/' + current.submission.id + '/authors',
        { method: 'PUT', body: JSON.stringify({ authors: collectAuthors() }) })
        .then(function (a) { current.authors = a.authors; });
    });
}

function wireEditor() {
  var back = document.getElementById('back');
  if (back) back.onclick = function () { view = { name: 'list' }; load(); };

  document.querySelectorAll('[data-key], [data-elig], #tr').forEach(function (el) {
    el.addEventListener(el.type === 'checkbox' || el.tagName === 'SELECT' ? 'change' : 'input', function () {
      dirty = true;
      updateCounts();
      clearTimeout(saveTimer);
      saveTimer = setTimeout(function () { saveDraft(true).catch(function () {}); }, 2500);
    });
  });

  var save = document.getElementById('save');
  if (save) save.onclick = function () { clearFail(); saveDraft(false).catch(function (e) { fail(e.message); }); };

  var submit = document.getElementById('submit');
  if (submit) submit.onclick = function () { doSubmit(false); };

  var anyway = document.getElementById('anyway');
  if (anyway) anyway.onclick = function () { doSubmit(true); };
  var fixem = document.getElementById('fixem');
  if (fixem) fixem.onclick = function () { renderEditor(null, null); };

  var add = document.getElementById('addauthor');
  if (add) add.onclick = function () {
    current.authors.push({ full_name: '', email: '' });
    renderEditor(null, null);
  };
  document.querySelectorAll('[data-rmauthor]').forEach(function (b) {
    b.onclick = function () {
      current.authors = collectAuthors();
      current.authors.splice(Number(b.getAttribute('data-rmauthor')), 1);
      renderEditor(null, null);
    };
  });

  document.querySelectorAll('[data-rmfile]').forEach(function (b) {
    b.onclick = function () {
      api('/submissions/' + current.submission.id + '/files/' + b.getAttribute('data-rmfile'), { method: 'DELETE' })
        .then(function () { return openSubmission(current.submission.id); })
        .catch(function (e) { fail(e.message); });
    };
  });

  var fi = document.getElementById('fileinput');
  if (fi) fi.onchange = function () {
    if (!fi.files || !fi.files[0]) return;
    var fd = new FormData();
    fd.append('file', fi.files[0]);
    fd.append('kind', 'figure');
    clearFail();
    // No Content-Type header: the browser sets the multipart boundary.
    fetch('/api/submit/submissions/' + current.submission.id + '/files', { method: 'POST', body: fd })
      .then(function (r) { return r.json(); })
      .then(function (b) { if (b.error) throw new Error(b.error); return openSubmission(current.submission.id); })
      .catch(function (e) { fail(e.message); });
  };

  var wd = document.getElementById('wd');
  if (wd) wd.onclick = function () {
    var why = window.prompt(S['Why are you withdrawing?'] + '\\n' + S['This cannot be undone.']);
    if (why === null) return;
    api('/submissions/' + current.submission.id + '/withdraw', { method: 'POST', body: JSON.stringify({ reason: why }) })
      .then(function () { view = { name: 'list' }; return load(); })
      .catch(function (e) { fail(e.message); });
  };

  var pay = document.getElementById('pay');
  if (pay) pay.onclick = function () {
    pay.disabled = true;
    apiRaw('/submissions/' + current.submission.id + '/pay', { method: 'POST', body: '{}' })
      .then(function (res) {
        if (!res.ok) { pay.disabled = false; fail(res.body.error); return; }
        window.location.href = res.body.redirect_url;
      });
  };

  var acc = document.getElementById('acc');
  if (acc) acc.onclick = function () { respond('accepted'); };
  var dec = document.getElementById('dec');
  if (dec) dec.onclick = function () { respond('declined'); };
}

function respond(answer) {
  api('/submissions/' + current.submission.id + '/decision/respond',
    { method: 'POST', body: JSON.stringify({ response: answer }) })
    .then(function () { return openSubmission(current.submission.id); })
    .catch(function (e) { fail(e.message); });
}

function doSubmit(acknowledged) {
  clearFail();
  saveDraft(true).then(function () {
    // apiRaw, not api: a refusal here carries field_errors and the
    // de-identification report, and those are the whole point of the refusal.
    // An Error with only a message would throw them away.
    return apiRaw('/submissions/' + current.submission.id + '/submit',
      { method: 'POST', body: JSON.stringify({ deident_acknowledged: !!acknowledged }) });
  }).then(function (res) {
    if (!res.ok) {
      fail(res.body.error);
      // Shown against the fields they belong to rather than as one sentence at
      // the top of the page.
      if (res.body.field_errors || res.body.deident) {
        renderEditor(res.body.field_errors, res.body.deident);
      }
      return;
    }
    current.submission = Object.assign(current.submission, res.body.submission);
    view = { name: 'list' };
    return load();
  }).catch(function (e) { fail(e.message); });
}

// api() throws an Error with only a message; where a refusal body matters, this
// wrapper keeps it.
function apiRaw(path, opts) {
  return fetch('/api/submit' + path, Object.assign({ headers: { 'Content-Type': 'application/json' } }, opts || {}))
    .then(function (r) { return r.json().then(function (b) { return { ok: r.ok, body: b }; }); });
}

function openSubmission(id) {
  return apiRaw('/submissions/' + id).then(function (res) {
    if (!res.ok) throw new Error(res.body.error);
    current = res.body;
    view = { name: 'edit', id: id };
    renderEditor(null, null);
  });
}

function load() {
  return Promise.all([
    apiRaw('/me'), apiRaw('/submissions'), apiRaw('/calls'),
  ]).then(function (r) {
    if (!r[0].ok) { window.location.href = '/submit'; return; }
    D.me = r[0].body.submitter;
    D.submissions = r[1].body.submissions || [];
    D.calls = r[2].body.calls || [];
    document.getElementById('who').textContent = D.me.full_name || D.me.email;
    if (view.name === 'edit' && view.id) return openSubmission(view.id);
    renderList();
  }).catch(function (e) { fail(e.message); });
}

document.addEventListener('click', function (ev) {
  var t = ev.target;
  if (t.getAttribute && t.getAttribute('data-open')) { clearFail(); openSubmission(t.getAttribute('data-open')).catch(function (e) { fail(e.message); }); }
  if (t.getAttribute && t.getAttribute('data-start')) {
    clearFail();
    apiRaw('/submissions', { method: 'POST', body: JSON.stringify({ call_id: t.getAttribute('data-start') }) })
      .then(function (res) {
        if (!res.ok) throw new Error(res.body.error);
        return openSubmission(res.body.submission.id);
      }).catch(function (e) { fail(e.message); });
  }
});

document.getElementById('out').onclick = function () {
  fetch('/api/submit/auth/logout', { method: 'POST' }).then(function () { window.location.href = '/submit'; });
};

window.addEventListener('beforeunload', function (e) {
  if (dirty) { e.preventDefault(); e.returnValue = ''; }
});

load();
</script>
</body></html>`;
}
