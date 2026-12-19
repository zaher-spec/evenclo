// submit-public-renderer.js
// The public "submit your abstract" form, at /submit/<call-slug> on an event
// subdomain and embedded into the event's own site by the abstract_submission
// section of the page builder.
//
// This is NOT a second author portal. It is the one-shot door onto the same
// call: identify yourself, fill the committee's form, file it and pay, with no
// account and no ticket first. Everything after the POST — the reference code,
// the de-identification verdict, the fee, the receipt — is the portal's own
// path in routes/submit.js, and an abstract filed here is indistinguishable
// from one filed at /submit afterwards.
//
// It carries the EVENT's branding, not portal-skin.css, for the same reason the
// meetings widget does on an attendee's link: this is a page on the congress's
// public site, next to its own registration form, not a working screen the
// committee gave someone a password for.
//
// The character counter is the thing this page must get right, and it is the
// same trick submit-portal-renderer.js uses: submission-model.js's own source
// is inlined, so the count under a case section and the count that decides the
// 400 are one implementation. A committee that prints "2,000 characters" in its
// rules gets that number here too, in Arabic as well as English —
// countGraphemes() is why.

import { readFileSync } from 'fs';
import { t, dirFor } from './i18n.js';
import { scriptJson } from './script-json.js';
import { callWindowState, accessBlock } from './submission-model.js';
import { HONEYPOT_FIELD } from './bot-protection.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Same contract as the portal: no imports, and it survives having `export `
// stripped. scripts/test-submission-model.mjs asserts both.
const MODEL_SRC = readFileSync(new URL('./submission-model.js', import.meta.url), 'utf8')
  .replace(/^export /gm, '');

const STRINGS = [
  'Submit', 'Submitting…', 'About you', 'Full name', 'Email', 'Phone',
  'Affiliation', 'Department', 'Country', 'ORCID', 'Title', 'Track',
  'Authors', 'Add author', 'Remove', 'Presenting', 'Corresponding', 'City',
  'Mark which author will present.', 'characters', 'words', 'of', 'over the limit',
  'Prose only — no bullet points or numbered lists.',
  'Some answers still need attention', 'Something went wrong. Try again.',
  'Submission fee', 'You will be taken to payment after you submit.',
  'Thank you — your submission has been received.', 'Your reference',
  'We have emailed you a link to edit it, add figures and track the decision.',
  'Continue to your submissions', 'Pay the submission fee',
  'Before you submit', 'We found things that could identify a patient or an author.',
  'Submit anyway', 'Let me fix these',
  'This call has not opened yet.', 'This call is closed.',
  'Closes', 'Late-breaking until', 'Register for the event',
  'Already registered? Sign in to submit', 'Required',
  'All times are the venue’s local time',
];

function css(primary, accent) {
  return `
*{box-sizing:border-box;margin:0;padding:0}
:root{--p:${primary};--a:${accent};--ink:#1a1a2e;--mut:#6b7280;--line:#e5e7eb;--bg:#fff}
body{font-family:system-ui,-apple-system,'Segoe UI',Tahoma,sans-serif;color:var(--ink);background:var(--bg);line-height:1.5}
body.embed{background:transparent}
.w{max-width:820px;margin:0 auto;padding:28px 20px 48px}
body.embed .w{padding:8px 0 24px}
h1{font-size:1.6rem;margin-bottom:6px}
.lede{color:var(--mut);margin-bottom:22px}
.card{border:1px solid var(--line);border-radius:14px;padding:20px;margin-bottom:18px;background:#fff}
.card h2{font-size:1.02rem;margin-bottom:14px;color:var(--p)}
label{display:block;font-size:.86rem;font-weight:600;margin-bottom:5px}
input,textarea,select{width:100%;padding:10px 12px;border:1px solid var(--line);border-radius:9px;font:inherit;color:inherit;background:#fff}
textarea{min-height:150px;resize:vertical}
input:focus,textarea:focus,select:focus{outline:2px solid var(--p);outline-offset:1px;border-color:var(--p)}
.fieldwrap{margin-bottom:16px}
.row{display:flex;gap:12px;flex-wrap:wrap}
.row>div{flex:1;min-width:180px}
.req{color:#dc2626}
.help,.count{font-size:.78rem;color:var(--mut);margin-top:4px}
.count.over{color:#dc2626;font-weight:600}
.fielderr{font-size:.8rem;color:#dc2626;margin-top:4px}
.author{border:1px solid var(--line);border-radius:10px;padding:14px;margin-bottom:10px}
.flags{display:flex;gap:16px;align-items:center;margin-top:10px;font-size:.85rem;flex-wrap:wrap}
.flags label{font-weight:400;display:flex;align-items:center;gap:6px;margin:0}
.flags input{width:auto}
.btn{background:var(--p);color:#fff;border:0;border-radius:10px;padding:13px 22px;font:inherit;font-weight:600;cursor:pointer}
.btn:disabled{opacity:.55;cursor:default}
.ghost{background:transparent;color:var(--p);border:1px solid var(--line);border-radius:9px;padding:9px 14px;font:inherit;cursor:pointer}
.danger{background:transparent;color:#dc2626;border:0;font:inherit;cursor:pointer;padding:4px}
.err{display:none;background:#fef2f2;border:1px solid #fecaca;color:#991b1b;border-radius:10px;padding:12px;margin-bottom:16px}
.fee{background:#fff7ed;border:1px solid #fed7aa;border-radius:10px;padding:12px;font-size:.9rem;margin-bottom:16px}
.note{font-size:.8rem;color:var(--mut);margin-top:14px}
.done{text-align:center;padding:34px 20px}
.done .ref{font-size:1.5rem;font-weight:700;letter-spacing:.06em;color:var(--p);margin:10px 0 18px}
.shut{border:1px solid var(--line);border-left:4px solid var(--a);border-radius:10px;padding:20px}
.shut p{margin-bottom:14px}
.hp{position:absolute;left:-9999px;width:1px;height:1px;overflow:hidden}
@media (max-width:560px){.w{padding:18px 14px 40px}}
`;
}

function head(event, L, title, primary, accent) {
  return `<!DOCTYPE html><html lang="${esc(L)}" dir="${dirFor(L)}"><head><meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${esc(title)} — ${esc(event.title || '')}</title>
<style>${css(primary, accent)}</style></head>`;
}

// A closed call, or one an author may not use from here, still renders — a page
// that 404s the day after the deadline tells an author nothing and they email
// the committee instead. `reason` is why, and the buttons are what to do next.
function shutPanel(T, message, event) {
  return `<div class="shut">
  <p>${esc(message)}</p>
  <div class="row" style="gap:10px">
    <a class="btn" href="/register" style="text-decoration:none;display:inline-block">${esc(T('Register for the event'))}</a>
    <a class="ghost" href="/submit" style="text-decoration:none;display:inline-block;line-height:1.9">${esc(T('Already registered? Sign in to submit'))}</a>
  </div>
</div>`;
}

export function renderPublicSubmitHtml({ event, call, tracks = [], lang = 'en', embed = false }) {
  const L = lang === 'ar' && event.arabic_enabled !== false ? 'ar' : 'en';
  const T = (x) => t(L, x);
  const S = {};
  for (const k of STRINGS) S[k] = T(k);
  const primary = event.primary_color || '#6c47ff';
  const accent = event.accent_color || '#ffa345';

  const win = callWindowState(call);
  // Two different refusals, and they are not interchangeable: a closed call is
  // shut to everyone, a gated call is open but not from this page.
  const shut = win.reason
    ? (win.reason === 'not_open' ? T('This call has not opened yet.') : T('This call is closed.'))
    : accessBlock(call, null);

  const body = shut
    ? shutPanel(T, shut, event)
    : `<div class="err" id="err"></div>
<form id="f" autocomplete="on">
  <div class="card">
    <h2>${esc(T('About you'))}</h2>
    <div class="row">
      <div class="fieldwrap"><label for="p_full_name">${esc(T('Full name'))} <span class="req">*</span></label>
        <input id="p_full_name" data-me="full_name" autocomplete="name" required /></div>
      <div class="fieldwrap"><label for="p_email">${esc(T('Email'))} <span class="req">*</span></label>
        <input id="p_email" data-me="email" type="email" autocomplete="email" required /></div>
    </div>
    <div class="row">
      <div class="fieldwrap"><label for="p_affiliation">${esc(T('Affiliation'))}</label>
        <input id="p_affiliation" data-me="affiliation" autocomplete="organization" /></div>
      <div class="fieldwrap"><label for="p_country">${esc(T('Country'))}</label>
        <input id="p_country" data-me="country" autocomplete="country-name" /></div>
      <div class="fieldwrap"><label for="p_phone">${esc(T('Phone'))}</label>
        <input id="p_phone" data-me="phone" type="tel" autocomplete="tel" /></div>
    </div>
  </div>

  <div class="card">
    <div class="fieldwrap"><label for="p_title">${esc(T('Title'))} <span class="req">*</span></label>
      <input id="p_title" required /></div>
    ${tracks.length ? `<div class="fieldwrap"><label for="p_track">${esc(T('Track'))}</label>
      <select id="p_track"><option value=""></option>${tracks.map(tr =>
        `<option value="${esc(tr.id)}">${esc(tr.name)}</option>`).join('')}</select></div>` : ''}
    <div id="fields"></div>
  </div>
${Array.isArray(call.eligibility_schema) && call.eligibility_schema.length ? `<div class="card">
    <h2>${esc(T('Eligibility'))}</h2>
    <div id="elig"></div>
  </div>` : ''}

  <div class="card">
    <h2>${esc(T('Authors'))}</h2>
    <div id="authors"></div>
    <button type="button" class="ghost" id="addauthor">${esc(T('Add author'))}</button>
    <div class="help">${esc(T('Mark which author will present.'))}</div>
  </div>

  ${call.requires_fee && Number(call.fee_amount) > 0 ? `<div class="fee">
    <strong>${esc(T('Submission fee'))}:</strong> ${esc(call.fee_amount)} ${esc(call.fee_currency || '')}
    — ${esc(T('You will be taken to payment after you submit.'))}
  </div>` : ''}

  <div class="hp" aria-hidden="true"><label>Leave empty<input type="text" id="hp" tabindex="-1" autocomplete="off" /></label></div>
  <button class="btn" id="go" type="submit">${esc(T('Submit'))}</button>
  <div class="note">${esc(T('All times are the venue’s local time'))}</div>
</form>
<div id="done" style="display:none"></div>`;

  return `${head(event, L, call.name || T('Submit'), primary, accent)}<body class="${embed ? 'embed' : ''}">
<div class="w">
  ${embed ? '' : `<h1>${esc(call.name || '')}</h1>`}
  ${!embed && call.description ? `<p class="lede">${esc(call.description)}</p>` : ''}
  ${body}
</div>
${shut ? '' : `<script>
${MODEL_SRC}
</script>
<script>
var S = ${scriptJson(S)};
var CALL = ${scriptJson({
    slug: call.slug, form_schema: call.form_schema || [],
    eligibility_schema: Array.isArray(call.eligibility_schema) ? call.eligibility_schema : [],
    requires_fee: !!call.requires_fee, deident_mode: call.deident_mode,
  })};
var SCHEMA = Array.isArray(CALL.form_schema) ? CALL.form_schema : [];
var AUTHORS = [{ is_presenting: true, is_corresponding: true }];
var STARTED = Date.now();

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}
function el(id) { return document.getElementById(id); }
function fail(msg) { var e = el('err'); e.textContent = msg; e.style.display = 'block'; window.scrollTo(0, 0); }

// The committee's own fields. Same kinds the portal renders, because they come
// from the same schema — a field type that works in one and not the other is a
// call whose author sees a different form depending on the door they used.
function fieldHtml(f) {
  var id = 'f_' + f.key;
  var input;
  if (f.kind === 'textarea') {
    input = '<textarea id="' + esc(id) + '" data-key="' + esc(f.key) + '"></textarea>';
  } else if (f.kind === 'select') {
    input = '<select id="' + esc(id) + '" data-key="' + esc(f.key) + '"><option value=""></option>' +
      (f.options || []).map(function (o) {
        var v = (o && o.value != null) ? o.value : o;
        var l = (o && o.label != null) ? o.label : v;
        return '<option value="' + esc(v) + '">' + esc(l) + '</option>';
      }).join('') + '</select>';
  } else if (f.kind === 'boolean') {
    input = '<label class="flags" style="margin:0"><input type="checkbox" data-key="' + esc(f.key) +
      '" /> ' + esc(f.help || '') + '</label>';
  } else if (f.kind === 'number') {
    input = '<input type="text" inputmode="numeric" id="' + esc(id) + '" data-key="' + esc(f.key) + '" />';
  } else {
    input = '<input type="text" id="' + esc(id) + '" data-key="' + esc(f.key) + '" />';
  }
  var extra = '';
  if (f.kind === 'textarea' || f.kind === 'text') extra += '<div class="count" id="c_' + esc(f.key) + '"></div>';
  if (f.prose_only) extra += '<div class="help">' + esc(S['Prose only — no bullet points or numbered lists.']) + '</div>';
  else if (f.help && f.kind !== 'boolean') extra += '<div class="help">' + esc(f.help) + '</div>';
  return '<div class="fieldwrap"><label for="' + esc(id) + '">' + esc(f.label || f.key) +
    (f.required ? ' <span class="req">*</span>' : '') + '</label>' + input + extra +
    '<div class="fielderr" id="e_' + esc(f.key) + '" style="display:none"></div></div>';
}

function authorHtml(a, i) {
  return '<div class="author" data-author="' + i + '">' +
    '<div class="row">' +
      '<div><label>' + esc(S['Full name']) + '</label><input data-a="full_name" value="' + esc(a.full_name || '') + '" /></div>' +
      '<div><label>' + esc(S['Email']) + '</label><input type="email" data-a="email" value="' + esc(a.email || '') + '" /></div>' +
    '</div>' +
    '<div class="row" style="margin-top:10px">' +
      '<div><label>' + esc(S['Affiliation']) + '</label><input data-a="affiliation" value="' + esc(a.affiliation || '') + '" /></div>' +
      '<div><label>' + esc(S['City']) + '</label><input data-a="city" value="' + esc(a.city || '') + '" /></div>' +
      '<div><label>' + esc(S['Country']) + '</label><input data-a="country" value="' + esc(a.country || '') + '" /></div>' +
    '</div>' +
    '<div class="flags">' +
      '<label><input type="radio" name="presenting" data-a="is_presenting"' + (a.is_presenting ? ' checked' : '') + ' /> ' + esc(S['Presenting']) + '</label>' +
      '<label><input type="checkbox" data-a="is_corresponding"' + (a.is_corresponding ? ' checked' : '') + ' /> ' + esc(S['Corresponding']) + '</label>' +
      (i > 0 ? '<button type="button" class="danger" data-rm="' + i + '" style="margin-inline-start:auto">' + esc(S['Remove']) + '</button>' : '') +
    '</div>' +
  '</div>';
}

function readAuthors() {
  var out = [];
  var nodes = el('authors').querySelectorAll('[data-author]');
  for (var i = 0; i < nodes.length; i++) {
    var n = nodes[i], a = {};
    var ins = n.querySelectorAll('[data-a]');
    for (var j = 0; j < ins.length; j++) {
      var f = ins[j], k = f.getAttribute('data-a');
      a[k] = (f.type === 'checkbox' || f.type === 'radio') ? f.checked : f.value.trim();
    }
    out.push(a);
  }
  return out;
}
function drawAuthors() {
  AUTHORS = AUTHORS.length ? AUTHORS : [{ is_presenting: true, is_corresponding: true }];
  el('authors').innerHTML = AUTHORS.map(authorHtml).join('');
}

// The first author IS whoever is filling this in, kept in step as they type —
// nobody should have to enter their own name twice on one page.
function syncFirstAuthor() {
  var first = el('authors').querySelector('[data-author="0"]');
  if (!first) return;
  [['full_name', 'p_full_name'], ['email', 'p_email'], ['affiliation', 'p_affiliation'], ['country', 'p_country']]
    .forEach(function (pair) {
      var target = first.querySelector('[data-a="' + pair[0] + '"]');
      var src = el(pair[1]);
      if (target && src && !target.value.trim()) target.value = src.value;
    });
}

// Eligibility questions: the same field markup under its own attribute.
function eligHtml(f) {
  return fieldHtml(f).replace(/data-key=/g, 'data-elig=').replace(/"f_/g, '"g_')
    .replace(/"c_/g, '"gc_').replace(/"e_/g, '"ge_');
}
function collectElig() {
  var data = {};
  var nodes = document.querySelectorAll('[data-elig]');
  for (var i = 0; i < nodes.length; i++) {
    data[nodes[i].getAttribute('data-elig')] = nodes[i].type === 'checkbox' ? nodes[i].checked : nodes[i].value;
  }
  return data;
}

function collect() {
  var data = {};
  for (var i = 0; i < SCHEMA.length; i++) {
    var f = SCHEMA[i];
    var node = document.querySelector('[data-key="' + f.key + '"]');
    if (!node) continue;
    data[f.key] = node.type === 'checkbox' ? node.checked : node.value;
  }
  return data;
}

// The counter runs the server's own countText/countGraphemes, which is the
// whole reason submission-model.js is inlined above.
function updateCounts() {
  var data = collect();
  for (var i = 0; i < SCHEMA.length; i++) {
    var f = SCHEMA[i];
    var box = el('c_' + f.key);
    if (!box) continue;
    var raw = String(data[f.key] == null ? '' : data[f.key]);
    if (f.max_words || f.min_words) {
      var w = countWords(raw), lim = f.max_words;
      box.textContent = w + (lim ? ' ' + S['of'] + ' ' + lim : '') + ' ' + S['words'];
      box.className = 'count' + (lim && w > lim ? ' over' : '');
    } else {
      var c = countText(raw), cl = f.max_chars;
      box.textContent = c + (cl ? ' ' + S['of'] + ' ' + cl : '') + ' ' + S['characters'];
      box.className = 'count' + (cl && c > cl ? ' over' : '');
    }
  }
}

function showErrors(errs) {
  for (var k in errs) {
    var box = el('e_' + k);
    if (box) { box.textContent = errs[k]; box.style.display = 'block'; }
  }
}
function clearErrors() {
  var boxes = document.querySelectorAll('.fielderr');
  for (var i = 0; i < boxes.length; i++) { boxes[i].style.display = 'none'; }
  el('err').style.display = 'none';
}

function done(r) {
  var s = r.submission || {};
  var pay = r.payment && r.payment.redirect_url;
  el('f').style.display = 'none';
  var d = el('done');
  d.style.display = 'block';
  d.innerHTML = '<div class="card done"><h2>' + esc(S['Thank you — your submission has been received.']) + '</h2>' +
    '<div class="ref">' + esc(s.reference_code || '') + '</div>' +
    (pay ? '<a class="btn" style="text-decoration:none" href="' + esc(r.payment.redirect_url) + '">' + esc(S['Pay the submission fee']) + '</a>'
         : (r.portal && r.portal.url
            ? '<a class="btn" style="text-decoration:none" href="' + esc(r.portal.url) + '">' + esc(S['Continue to your submissions']) + '</a>'
            : '<p>' + esc(S['We have emailed you a link to edit it, add figures and track the decision.']) + '</p>')) +
    '</div>';
  window.scrollTo(0, 0);
  if (pay) window.top.location.href = r.payment.redirect_url;
}

function send(acknowledged) {
  var go = el('go');
  go.disabled = true;
  go.textContent = S['Submitting…'];
  clearErrors();
  var me = {};
  var mine = document.querySelectorAll('[data-me]');
  for (var i = 0; i < mine.length; i++) me[mine[i].getAttribute('data-me')] = mine[i].value.trim();
  var payload = {
    email: me.email, full_name: me.full_name, phone: me.phone,
    affiliation: me.affiliation, country: me.country,
    title: el('p_title').value.trim(),
    track_id: el('p_track') ? el('p_track').value || null : null,
    form_data: collect(), authors: readAuthors(),
    eligibility_data: CALL.eligibility_schema.length ? collectElig() : null,
    deident_acknowledged: !!acknowledged,
    form_elapsed_ms: Date.now() - STARTED
  };
  payload[${scriptJson(HONEYPOT_FIELD)}] = el('hp').value;
  fetch('/api/submit/public/' + encodeURIComponent(CALL.slug), {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  }).then(function (r) {
    return r.json().then(function (b) { return { ok: r.ok, status: r.status, body: b }; });
  }).then(function (r) {
    go.disabled = false;
    go.textContent = S['Submit'];
    if (r.ok) return done(r.body);
    if (r.status === 409 && r.body.deident) return askDeident(r.body.deident);
    if (r.body.field_errors) showErrors(r.body.field_errors);
    fail(r.body.error || S['Something went wrong. Try again.']);
  }).catch(function () {
    go.disabled = false;
    go.textContent = S['Submit'];
    fail(S['Something went wrong. Try again.']);
  });
}

// A blocking call found something. The author is shown WHAT was found and
// decides — the scanner is a report, never a verdict.
function askDeident(scan) {
  var list = (scan.findings || []).map(function (f) {
    return '<li>' + esc(f.excerpt || f.match || '') + ' — ' + esc(f.suggestion || f.label || '') + '</li>';
  }).join('');
  var d = el('done');
  d.style.display = 'block';
  d.innerHTML = '<div class="card"><h2>' + esc(S['Before you submit']) + '</h2>' +
    '<p>' + esc(S['We found things that could identify a patient or an author.']) + '</p>' +
    '<ul style="margin:12px 0 16px 20px">' + list + '</ul>' +
    '<button class="btn" id="ack">' + esc(S['Submit anyway']) + '</button> ' +
    '<button class="ghost" id="fix">' + esc(S['Let me fix these']) + '</button></div>';
  el('ack').addEventListener('click', function () { d.style.display = 'none'; send(true); });
  el('fix').addEventListener('click', function () { d.style.display = 'none'; });
  window.scrollTo(0, 0);
}

el('fields').innerHTML = SCHEMA.map(fieldHtml).join('');
if (el('elig')) el('elig').innerHTML = CALL.eligibility_schema.map(eligHtml).join('');
drawAuthors();
updateCounts();
document.addEventListener('input', function (ev) {
  if (ev.target.hasAttribute && ev.target.hasAttribute('data-key')) updateCounts();
  if (ev.target.hasAttribute && ev.target.hasAttribute('data-me')) syncFirstAuthor();
});
el('addauthor').addEventListener('click', function () {
  AUTHORS = readAuthors();
  AUTHORS.push({});
  drawAuthors();
});
el('authors').addEventListener('click', function (ev) {
  var rm = ev.target.getAttribute && ev.target.getAttribute('data-rm');
  if (rm == null) return;
  AUTHORS = readAuthors();
  AUTHORS.splice(Number(rm), 1);
  drawAuthors();
});
el('f').addEventListener('submit', function (ev) { ev.preventDefault(); send(false); });
</script>`}
</body></html>`;
}
