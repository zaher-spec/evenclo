// review-portal-renderer.js
// The reviewer's page, at /review on an event subdomain.
//
// Same contract as the other portals: a pure function, client JS in a template
// literal, no reviewer or submission data in the HTML — it is all fetched from
// /api/review/* after the session cookie is in place. That matters more here
// than anywhere else in the product: a cached page carrying one reviewer's
// blinded assignment to another browser is the failure this module cannot have.
//
// The page renders what the API gives it and nothing more. It never asks for an
// author list and never receives one — the blinding lives in routes/review.js's
// queries, and this page is deliberately not the place it is enforced. A UI
// that hid a field the API had already sent would be the exact bug
// scripts/test-review-fence.mjs exists to prevent.
//
// The order of the screen is the order of the job: decide whether you can
// review it at all (accept / decline / conflict), then read it, then score it.
// A reviewer who cannot find the decline button leaves the assignment sitting,
// and a stalled round is the chair's single biggest problem.

import { t, dirFor } from './i18n.js';
import { scriptJson } from './script-json.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const STRINGS = [
  'Review', 'Sign out', 'Loading…', 'Back', 'Save', 'Saved',
  'Your email', 'Email me a link', 'Enter your email address.',
  'If that address is on the review panel, a link is on its way.',
  'Something went wrong. Try again.',
  'Your assignments', 'Nothing assigned yet.', 'Due', 'Overdue', 'No due date',
  'To do', 'Done', 'Declined', 'Pending', 'Completed',
  'Can you review this one?', 'Accept', 'Decline', 'I have a conflict of interest',
  'Why are you declining?', 'You declined this assignment.',
  'Blinded — the authors and their institutions are not shown.',
  'Figures', 'No figures.', 'Your score', 'Recommendation',
  'Accept as oral', 'Accept as poster', 'Accept for publication only',
  'Revisions needed', 'Reject',
  'Comments to the authors', 'Shared with the authors in the decision letter.',
  'Comments to the committee', 'Only the scientific committee sees these.',
  'How confident are you in this review?',
  'Save draft', 'Submit review', 'Review submitted',
  'Score every criterion before submitting', 'Weighted total',
  'Late-breaking submission', 'All times are the venue’s local time',
  'Round', 'Second round', 'What you said last time',
  'This is a revision — the authors were asked to change it.',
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
.tabs { display:flex; gap:7px; margin-bottom:16px; }
.tabs button { flex:1; border:1px solid var(--border); background:transparent; color:var(--text);
  border-radius:10px; padding:10px; font-size:13px; min-height:42px; }
.tabs button.on { background:var(--surface2); border-color:var(--purple); color:var(--purple); }
.a-row { display:flex; align-items:center; gap:12px; border-bottom:1px solid var(--border); padding:14px 0; }
.a-row:last-child { border-bottom:none; }
.a-row .m { flex:1; min-width:0; }
.a-t { font-size:14.5px; }
.a-m { font-size:12px; color:var(--text-muted); margin-top:3px; }
.ref { font-family:var(--mono,monospace); font-size:12px; color:var(--text-muted); }
.chip { font-size:11px; padding:3px 10px; border-radius:20px; display:inline-block; white-space:nowrap; }
.chip.due { background:var(--surface2); color:var(--text-muted); }
.chip.over { background:rgba(239,68,68,.12); color:#B3261E; }
.chip.done { background:rgba(30,126,58,.12); color:#1E7E3A; }
.chip.late { background:rgba(255,163,69,.16); color:#9A5B00; }
.blind { font-size:11.5px; color:var(--text-dim); border:1px dashed var(--border);
  border-radius:9px; padding:8px 11px; margin-bottom:14px; }
.sec { border-top:1px solid var(--border); padding-top:14px; margin-top:14px; }
.sec:first-of-type { border-top:none; margin-top:0; padding-top:0; }
.sec h3 { font-size:13px; color:var(--text-muted); font-weight:600; margin-bottom:6px; }
.sec p { font-size:14px; white-space:pre-wrap; line-height:1.7; }
.figs { display:flex; gap:10px; flex-wrap:wrap; margin-top:10px; }
.figs a { font-size:12.5px; color:var(--purple); border:1px solid var(--border);
  border-radius:9px; padding:8px 12px; }
label { display:block; margin:14px 0 4px; font-size:13px; }
select, textarea, input[type=email] { width:100%; background:var(--bg); border:1px solid var(--border);
  color:var(--text); border-radius:9px; padding:10px 11px; font:inherit; font-size:13.5px; }
textarea { resize:vertical; min-height:90px; }
.crit { border-bottom:1px solid var(--border); padding:14px 0; }
.crit:last-of-type { border-bottom:none; }
.crit .lab { font-size:13.5px; }
.crit .d { font-size:11.5px; color:var(--text-dim); margin-top:2px; }
.scale { display:flex; gap:6px; flex-wrap:wrap; margin-top:9px; }
.scale button { min-width:40px; min-height:40px; border:1px solid var(--border); background:transparent;
  color:var(--text); border-radius:9px; font-size:13px; }
.scale button.on { background:var(--purple); border-color:var(--purple); color:#fff; }
.total { font-size:13px; color:var(--text-muted); margin-top:12px; }
.total b { color:var(--text); font-size:16px; }
.err { background:rgba(239,68,68,.08); border:1px solid rgba(239,68,68,.3); color:#B3261E;
  border-radius:9px; padding:9px 11px; font-size:12.5px; margin-bottom:12px; display:none; }
.ok { color:#1E7E3A; font-size:12.5px; margin-top:10px; }
.empty { color:var(--text-dim); font-size:13px; text-align:center; padding:22px; }
.note { font-size:11.5px; color:var(--text-dim); margin-top:9px; line-height:1.55; }
.actions { display:flex; gap:10px; flex-wrap:wrap; align-items:center; margin-top:18px; }
.actions .spacer { flex:1; }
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

// Unlike the author gate, this one never creates an account — the committee
// decides who reviews. It still answers 200 either way, because a reviewer
// panel is exactly the list a double-blind congress must not leak.
export function renderReviewGateHtml({ event, error, lang = 'en' }) {
  const L = lang === 'ar' && event.arabic_enabled !== false ? 'ar' : 'en';
  const T = (x) => t(L, x);
  const S = {};
  for (const k of ['Your email', 'Email me a link', 'Enter your email address.',
                   'If that address is on the review panel, a link is on its way.',
                   'Something went wrong. Try again.']) S[k] = T(k);
  return `${head(event, L, T('Review'))}<body>
<div class="gate">
  ${event.logo_url ? `<img src="${esc(event.logo_url)}" alt="" style="max-height:44px;margin-bottom:18px;" />` : ''}
  <h1>${esc(T('Review'))}</h1>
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
  fetch('/api/review/auth/request-link', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: em })
  }).then(function (r) { return r.json(); }).then(function () {
    ok.textContent = S['If that address is on the review panel, a link is on its way.'];
    ok.style.display = 'block';
  }).catch(function () {
    e.textContent = S['Something went wrong. Try again.']; e.style.display = 'block';
    go.disabled = false;
  });
});
</script>
</body></html>`;
}

export function renderReviewPortalHtml({ event, lang = 'en' }) {
  const L = lang === 'ar' && event.arabic_enabled !== false ? 'ar' : 'en';
  const T = (x) => t(L, x);
  const S = {};
  for (const k of STRINGS) S[k] = T(k);

  return `${head(event, L, T('Review'))}<body>
<div class="w">
  <div class="top">
    ${event.logo_url ? `<img src="${esc(event.logo_url)}" alt="" />` : ''}
    <h1>${esc(T('Review'))}</h1>
    <button class="ghost" id="out">${esc(T('Sign out'))}</button>
  </div>
  <div class="who" id="who"></div>
  <div class="err" id="err"></div>
  <div id="app"><div class="empty">${esc(T('Loading…'))}</div></div>
  <div class="note">${esc(T('All times are the venue’s local time'))}</div>
</div>
<script>
var S = ${scriptJson(S)};
var LANG = ${scriptJson(L)};
var D = { me: null, assignments: [] };
var tab = 'todo';
var current = null;      // the loaded assignment being reviewed
var scores = {};
var saveTimer = null;

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}
function apiRaw(path, opts) {
  return fetch('/api/review' + path, Object.assign({ headers: { 'Content-Type': 'application/json' } }, opts || {}))
    .then(function (r) { return r.json().catch(function () { return {}; }).then(function (b) { return { ok: r.ok, body: b }; }); });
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

// ── the list ────────────────────────────────────────────────────────────────
function renderList() {
  var todo = D.assignments.filter(function (a) { return !a.submitted_at && a.status !== 'declined'; });
  var done = D.assignments.filter(function (a) { return !!a.submitted_at; });
  var declined = D.assignments.filter(function (a) { return a.status === 'declined'; });
  var shown = tab === 'todo' ? todo : (tab === 'done' ? done : declined);

  var h = '<div class="tabs">' +
    '<button data-tab="todo" class="' + (tab === 'todo' ? 'on' : '') + '">' + esc(S['To do']) + ' (' + todo.length + ')</button>' +
    '<button data-tab="done" class="' + (tab === 'done' ? 'on' : '') + '">' + esc(S['Done']) + ' (' + done.length + ')</button>' +
    '<button data-tab="declined" class="' + (tab === 'declined' ? 'on' : '') + '">' + esc(S['Declined']) + ' (' + declined.length + ')</button>' +
    '</div>';

  h += '<div class="card"><h2>' + esc(S['Your assignments']) + '</h2>';
  if (!shown.length) {
    h += '<div class="empty">' + esc(S['Nothing assigned yet.']) + '</div>';
  } else {
    h += shown.map(function (a) {
      var overdue = a.due_at && new Date(a.due_at) < new Date() && !a.submitted_at;
      var due = a.due_at ? (overdue ? S['Overdue'] : S['Due'] + ' ' + fmtDate(a.due_at)) : S['No due date'];
      var meta = [a.call_name, a.track_name, a.reference_code,
                  a.round > 1 ? S['Round'] + ' ' + a.round : null].filter(Boolean).join(' · ');
      return '<div class="a-row">' +
        '<div class="m"><div class="a-t">' + esc(a.title || a.reference_code) + '</div>' +
        '<div class="a-m">' + esc(meta) + '</div></div>' +
        (a.is_late ? '<span class="chip late">' + esc(S['Late-breaking submission']) + '</span> ' : '') +
        (a.submitted_at
          ? '<span class="chip done">' + esc(S['Completed']) + '</span>'
          : '<span class="chip ' + (overdue ? 'over' : 'due') + '">' + esc(due) + '</span>') +
        '<button class="ghost" data-open="' + esc(a.id) + '">' + esc(S['Review']) + '</button>' +
      '</div>';
    }).join('');
  }
  h += '</div>';
  document.getElementById('app').innerHTML = h;
  document.querySelectorAll('[data-tab]').forEach(function (b) {
    b.onclick = function () { tab = b.getAttribute('data-tab'); renderList(); };
  });
}

// ── one assignment ──────────────────────────────────────────────────────────
function renderOne() {
  var a = current.assignment, s = current.submission, r = current.review;
  var h = '<button class="ghost" id="back" style="margin-bottom:14px">' + esc(S['Back']) + '</button>';

  // The accept / decline / conflict step comes first and stays until answered.
  // It is three taps and it is the highest-friction moment in the whole
  // pipeline: an assignment nobody answers is a round that does not finish.
  if (a.status === 'assigned') {
    h += '<div class="card"><h2>' + esc(S['Can you review this one?']) + '</h2>' +
      '<div class="actions">' +
        '<button class="btn" id="acc">' + esc(S['Accept']) + '</button>' +
        '<button class="ghost" id="dec">' + esc(S['Decline']) + '</button>' +
        '<button class="danger" id="coi">' + esc(S['I have a conflict of interest']) + '</button>' +
      '</div></div>';
  }

  h += '<div class="card">';
  if (a.round > 1) {
    h += '<div class="blind" style="border-style:solid">' + esc(S['Second round']) + ' — ' +
      esc(S['This is a revision — the authors were asked to change it.']) + '</div>';
  }
  if (s.blind_mode !== 'open') h += '<div class="blind">' + esc(S['Blinded — the authors and their institutions are not shown.']) + '</div>';
  h += '<div class="ref">' + esc(s.reference_code || '') + (s.track_name ? ' · ' + esc(s.track_name) : '') + '</div>';
  h += '<h2 style="margin-top:6px;font-size:17px">' + esc(s.title || '') + '</h2>';

  h += (s.form_schema || []).map(function (f) {
    var v = (s.form_data || {})[f.key];
    if (v == null || v === '') return '';
    if (Array.isArray(v)) v = v.join(', ');
    return '<div class="sec"><h3>' + esc(f.label) + '</h3><p>' + esc(v) + '</p></div>';
  }).join('');

  h += '<div class="sec"><h3>' + esc(S['Figures']) + '</h3>';
  h += (s.files || []).length
    ? '<div class="figs">' + s.files.map(function (f) {
        return '<a href="/api/review/assignments/' + esc(a.id) + '/files/' + esc(f.id) + '" target="_blank" rel="noopener">' +
          esc(f.filename) + (f.caption ? ' — ' + esc(f.caption) : '') + '</a>';
      }).join('') + '</div>'
    : '<div class="empty">' + esc(S['No figures.']) + '</div>';
  h += '</div>';

  // Round 2 without the reviewer's own first-round comments in front of them is
  // how a revision gets scored against a memory of what was asked for. Their own
  // reviews only — what the other reviewers said stays the chair's business.
  if ((current.previous_reviews || []).length) {
    h += '<div class="sec"><h3>' + esc(S['What you said last time']) + '</h3>' +
      current.previous_reviews.map(function (p) {
        return '<div class="crit"><div class="lab">' + esc(S['Round']) + ' ' + esc(p.round) +
          ' — ' + esc(p.weighted_total == null ? '—' : p.weighted_total) +
          (p.recommendation ? ' · ' + esc(p.recommendation) : '') + '</div>' +
          (p.comments_to_author ? '<div class="d">' + esc(p.comments_to_author) + '</div>' : '') +
        '</div>';
      }).join('') + '</div>';
  }
  h += '</div>';

  if (a.status === 'declined') {
    h += '<div class="card"><div class="empty">' + esc(S['You declined this assignment.']) + '</div></div>';
    document.getElementById('app').innerHTML = h;
    wireOne();
    return;
  }

  // The scoring sheet.
  h += '<div class="card"><h2>' + esc(S['Your score']) + '</h2>';
  h += (current.criteria || []).map(function (c) {
    return '<div class="crit"><div class="lab">' + esc(c.label) + '</div>' +
      (c.description ? '<div class="d">' + esc(c.description) + '</div>' : '') +
      '<div class="scale" data-crit="' + esc(c.id) + '">' + scaleButtons(c.id) + '</div></div>';
  }).join('');
  h += '<div class="total" id="total"></div>';

  h += '<label for="rec">' + esc(S['Recommendation']) + '</label>' +
    '<select id="rec"><option value=""></option>' +
    [['accept_oral', S['Accept as oral']], ['accept_poster', S['Accept as poster']],
     ['accept_pub', S['Accept for publication only']], ['revise', S['Revisions needed']],
     ['reject', S['Reject']]].map(function (o) {
      return '<option value="' + o[0] + '"' + (r && r.recommendation === o[0] ? ' selected' : '') + '>' + esc(o[1]) + '</option>';
    }).join('') + '</select>';

  h += '<label for="cta">' + esc(S['Comments to the authors']) + '</label>' +
    '<div class="d" style="font-size:11.5px;color:var(--text-dim)">' + esc(S['Shared with the authors in the decision letter.']) + '</div>' +
    '<textarea id="cta">' + esc(r && r.comments_to_author || '') + '</textarea>';

  h += '<label for="ctc">' + esc(S['Comments to the committee']) + '</label>' +
    '<div class="d" style="font-size:11.5px;color:var(--text-dim)">' + esc(S['Only the scientific committee sees these.']) + '</div>' +
    '<textarea id="ctc">' + esc(r && r.comments_to_chair || '') + '</textarea>';

  h += '<label for="conf">' + esc(S['How confident are you in this review?']) + '</label>' +
    '<select id="conf"><option value=""></option>' +
    [1, 2, 3, 4, 5].map(function (n) {
      return '<option value="' + n + '"' + (r && Number(r.confidence) === n ? ' selected' : '') + '>' + n + '</option>';
    }).join('') + '</select>';

  h += '<div class="actions">' +
    '<button class="ghost" id="savedraft">' + esc(S['Save draft']) + '</button>' +
    (r && r.submitted_at ? '' : '<button class="btn" id="submitrev">' + esc(S['Submit review']) + '</button>') +
    '<span class="spacer"></span>' +
    (r && r.submitted_at ? '<span class="ok">' + esc(S['Review submitted']) + '</span>' : '') +
    '<span class="ok" id="savedmsg" style="display:none">' + esc(S['Saved']) + '</span>' +
  '</div></div>';

  document.getElementById('app').innerHTML = h;
  wireOne();
  updateTotal();
}

function scaleButtons(critId) {
  var rub = (D.rubrics || [])[0] || { scale_min: 1, scale_max: 10 };
  var out = '';
  for (var n = rub.scale_min; n <= rub.scale_max; n++) {
    out += '<button data-score="' + n + '" class="' + (Number(scores[critId]) === n ? 'on' : '') + '">' + n + '</button>';
  }
  return out;
}

// The weighted total, shown live. Same arithmetic the committee will read,
// computed server-side on save — this is a preview, and it is here because a
// reviewer scoring five criteria wants to see where they landed.
function updateTotal() {
  var crits = current.criteria || [];
  var num = 0, den = 0;
  crits.forEach(function (c) {
    var v = Number(scores[c.id]);
    if (!isFinite(v) || scores[c.id] == null || scores[c.id] === '') return;
    var w = Number(c.weight) > 0 ? Number(c.weight) : 1;
    num += v * w; den += w;
  });
  var el = document.getElementById('total');
  if (el) el.innerHTML = den ? esc(S['Weighted total']) + ': <b>' + (Math.round(num / den * 100) / 100) + '</b>' : '';
}

function collectReview(submitting) {
  return {
    scores: scores,
    recommendation: document.getElementById('rec') ? document.getElementById('rec').value || null : null,
    comments_to_author: document.getElementById('cta') ? document.getElementById('cta').value : null,
    comments_to_chair: document.getElementById('ctc') ? document.getElementById('ctc').value : null,
    confidence: document.getElementById('conf') && document.getElementById('conf').value
      ? Number(document.getElementById('conf').value) : null,
    submit: !!submitting,
  };
}

function saveReview(submitting, quiet) {
  clearFail();
  return apiRaw('/assignments/' + current.assignment.id + '/review',
    { method: 'PUT', body: JSON.stringify(collectReview(submitting)) })
    .then(function (res) {
      if (!res.ok) { fail(res.body.error); return; }
      current.review = res.body.review;
      if (submitting) { return openAssignment(current.assignment.id); }
      if (!quiet) {
        var m = document.getElementById('savedmsg');
        if (m) { m.style.display = 'inline'; setTimeout(function () { m.style.display = 'none'; }, 2000); }
      }
    });
}

function wireOne() {
  var back = document.getElementById('back');
  if (back) back.onclick = function () { current = null; clearFail(); load(); };

  document.querySelectorAll('[data-crit]').forEach(function (box) {
    var cid = box.getAttribute('data-crit');
    box.querySelectorAll('[data-score]').forEach(function (b) {
      b.onclick = function () {
        scores[cid] = Number(b.getAttribute('data-score'));
        box.querySelectorAll('[data-score]').forEach(function (x) { x.className = ''; });
        b.className = 'on';
        updateTotal();
        clearTimeout(saveTimer);
        saveTimer = setTimeout(function () { saveReview(false, true); }, 2500);
      };
    });
  });

  var sd = document.getElementById('savedraft');
  if (sd) sd.onclick = function () { saveReview(false, false); };
  var sr = document.getElementById('submitrev');
  if (sr) sr.onclick = function () { saveReview(true, false); };

  var acc = document.getElementById('acc');
  if (acc) acc.onclick = function () { respond('accepted'); };
  var dec = document.getElementById('dec');
  if (dec) dec.onclick = function () {
    var why = window.prompt(S['Why are you declining?']);
    if (why === null) return;
    respond('declined', why);
  };
  var coi = document.getElementById('coi');
  if (coi) coi.onclick = function () { respond('conflict'); };
}

function respond(answer, reason) {
  apiRaw('/assignments/' + current.assignment.id + '/respond',
    { method: 'POST', body: JSON.stringify({ response: answer, reason: reason || null }) })
    .then(function (res) {
      if (!res.ok) { fail(res.body.error); return; }
      // A declined assignment is no longer readable, so there is nothing to
      // return to — go back to the list rather than to a 403.
      if (answer !== 'accepted') { current = null; return load(); }
      return openAssignment(current.assignment.id);
    });
}

function openAssignment(id) {
  return apiRaw('/assignments/' + id).then(function (res) {
    if (!res.ok) { fail(res.body.error); current = null; return load(); }
    current = res.body;
    scores = (current.review && current.review.scores) || {};
    renderOne();
  });
}

function load() {
  return Promise.all([apiRaw('/me'), apiRaw('/assignments')]).then(function (r) {
    if (!r[0].ok) { window.location.href = '/review'; return; }
    D.me = r[0].body.reviewer;
    D.rubrics = r[0].body.rubrics || [];
    D.assignments = r[1].body.assignments || [];
    document.getElementById('who').textContent = D.me.full_name || D.me.email;
    renderList();
  }).catch(function (e) { fail(e.message); });
}

document.addEventListener('click', function (ev) {
  var el = ev.target;
  if (el.getAttribute && el.getAttribute('data-open')) {
    clearFail();
    openAssignment(el.getAttribute('data-open'));
  }
});

document.getElementById('out').onclick = function () {
  fetch('/api/review/auth/logout', { method: 'POST' }).then(function () { window.location.href = '/review'; });
};

load();
</script>
</body></html>`;
}
