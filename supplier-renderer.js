// supplier-renderer.js
// The vendor portal, /vendor on an event subdomain (docs/ARCHITECTURE.md
// "Vendors"). Mobile first, three tabs (Tasks, Payments, My team) shown by
// role, one main action per screen, plain words. Same page shell and tab bar
// as the Workforce staff app. Data comes from routes/suppliers-public.js.
//
//   /vendor?t=<link>   a magic link: traded for a session, then dropped from the URL
//   /vendor?p=<token>  the organizer's read-only preview of one person's view
//   /vendor            the signed-in view, or email + one-time code

import { scriptJson } from './script-json.js';
import { t } from './i18n.js';
import { shell, APP_CSS, pickLang } from './workforce-renderer.js';

const STRINGS = ['Vendor page', 'Tasks', 'Payments', 'My team', 'Sign in', 'Your email', 'Email me a code', 'Code', 'Sign in with the code',
  'We sent a code if this email is on a vendor team for this event.', 'Which one?', 'Something went wrong. Try again.',
  'Preview: this is what they see. Nothing can be changed here.', 'Late by', 'day', 'days', 'Due today', 'Due in', 'Waiting on the organizer',
  'Waiting', 'Done', 'Signed off', 'Declined', 'Blocked', 'New', 'Accepted', 'In progress', 'Accept', 'Start', 'Mark done', "I'm blocked",
  "I can't do this", 'Add proof', 'Take a photo or choose a file', 'Ask for more time', 'Report a problem', 'Assign to', 'Nobody yet', 'Back',
  'Write a message', 'Send', 'Attach', 'Organizer', 'Documents', 'Upload', 'Expiry date', 'Approved', 'Sent, waiting for review', 'Needs a new copy',
  'Missing', 'Details', 'Save details', 'Saved', 'On the day', 'Ask or report', 'What is it?', 'Short title', 'More detail', 'Amount', 'How serious?',
  'Low', 'Medium', 'High', 'New date', 'Send request', 'Your requests', 'Open', 'Needs more information', 'Rejected', 'Contract', 'Ask for payment',
  'Invoice', 'VAT %', 'Opens later', 'Requested', 'Scheduled', 'Paid', 'Received', 'Disputed', 'Did you get it?', 'Yes, I got it',
  "No, something's wrong", 'What is wrong?', 'Add someone', 'Name', 'Email', 'Mobile', 'Role', 'Remove', 'seats used', 'Invite sent',
  'Load-in', 'On-site contact', "I'm here", 'Checked in', 'Daily summary email instead of one per update', 'Sign out', 'Nothing here yet.',
  'Readiness', 'This link has expired. Sign in with a code instead.', 'Change of scope', 'Extra cost', 'Extension', 'Information', 'Issue',
  'Proof needed', 'file', 'photo', 'Waiting on', 'Sent back', 'Finance', 'Supervisor', 'Crew'];

export function renderVendorHtml({ event, lang: l = 'en' }) {
  const L = pickLang(event, l);
  const S = Object.fromEntries(STRINGS.map((s) => [s, t(L, s)]));
  const body = `<div class="w-head"><h1 id="v-title">${S['Vendor page']}</h1><p id="v-sub"></p></div><div id="v-main"></div>
<nav class="w-tabs" id="v-tabs" hidden></nav>`;
  const script = `
(function(){
  var S = ${scriptJson(S)}, TZ = ${scriptJson(event.timezone || 'UTC')};
  var q = new URLSearchParams(location.search), PREVIEW = q.get('p') || '', LINK = q.get('t') || '';
  var D = null, TAB = null, VIEW = null, EMAIL = '';
  function $(id){ return document.getElementById(id); }
  function esc(s){ return String(s==null?'':s).replace(/[&<>"']/g, function(c){ return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]; }); }
  function api(path, opts){
    opts = opts || {}; var h = {};
    if (PREVIEW) h['x-supplier-preview'] = PREVIEW;
    var body = opts.body;
    if (body && !(body instanceof FormData)) { h['Content-Type'] = 'application/json'; body = JSON.stringify(body); }
    return fetch('/api' + path, { method: opts.method || (body ? 'POST' : 'GET'), headers: h, body: body, credentials: 'same-origin' })
      .then(function(r){ return r.json().catch(function(){ return {}; }).then(function(j){ if (!r.ok) { var e = new Error(j.error || S['Something went wrong. Try again.']); e.status = r.status; throw e; } return j; }); });
  }
  function fmtDate(at){ return at ? new Date(at).toLocaleString(undefined, { timeZone: TZ, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : ''; }
  function fmtDay(at){ return at ? new Date(at).toLocaleDateString(undefined, { timeZone: TZ, day: 'numeric', month: 'short' }) : ''; }
  function money(n, c){ return (Number(n) || 0).toLocaleString(undefined, { maximumFractionDigits: 2 }) + ' ' + (c || ''); }
  function chip(label, cls){ return '<span class="w-state ' + (cls || '') + '">' + esc(label) + '</span>'; }
  function err(id, e){ var el = $(id); if (el) el.textContent = e.message || e; }

  // Plain-words status for a task.
  function taskChip(t){
    if (t.signed_off_at) return chip(S['Signed off'], 'good');
    if (t.status === 'done') return chip(t.owner === 'organizer' ? S.Done : S['Waiting on the organizer']);
    if (t.status === 'rejected') return chip(S.Declined, 'bad');
    if (t.status === 'blocked') return chip(S.Blocked, 'bad');
    if (t.due_at) {
      var days = Math.floor((new Date(t.due_at) - Date.now()) / 86400000);
      if (days < 0) return chip(S['Late by'] + ' ' + (-days) + ' ' + (days === -1 ? S.day : S.days), 'bad');
      if (days === 0) return chip(S['Due today'], 'warnc');
      if (days <= 3) return chip(S['Due in'] + ' ' + days + ' ' + (days === 1 ? S.day : S.days), 'warnc');
    }
    if (t.owner === 'organizer') return chip(S['Waiting on the organizer']);
    return chip(t.status === 'assigned' ? S.New : t.status === 'accepted' ? S.Accepted : S['In progress']);
  }
  function payChip(p){
    var m = { requested: [S.Requested], approved: [S.Approved], scheduled: [S.Scheduled + (p.scheduled_for ? ' ' + fmtDay(p.scheduled_for) : '')],
      paid: [S.Paid, 'warnc'], confirmed: [S.Received, 'good'], disputed: [S.Disputed, 'bad'], rejected: [S.Rejected, 'bad'] }[p.status] || [p.status];
    return chip(m[0], m[1]);
  }
  function reqChip(r){ return chip({ open: S.Open, approved: S.Approved, rejected: S.Rejected, needs_info: S['Needs more information'] }[r.status] || r.status,
    r.status === 'approved' ? 'good' : r.status === 'rejected' ? 'bad' : r.status === 'needs_info' ? 'warnc' : ''); }

  // ── sign-in ──────────────────────────────────────────────
  function signIn(msg){
    $('v-tabs').hidden = true;
    $('v-main').innerHTML = '<div class="w-card"><h2>' + esc(S['Sign in']) + '</h2>' + (msg ? '<p class="w-muted">' + esc(msg) + '</p>' : '')
      + '<label class="w-f" for="si-email">' + esc(S['Your email']) + '</label><input class="w-in" id="si-email" type="email" autocomplete="email" value="' + esc(EMAIL) + '" />'
      + '<div class="w-row2"><button class="w-btn" id="si-send">' + esc(S['Email me a code']) + '</button></div>'
      + '<div id="si-code" hidden><label class="w-f" for="si-c">' + esc(S.Code) + '</label><input class="w-in" id="si-c" inputmode="numeric" autocomplete="one-time-code" maxlength="6" />'
      + '<div class="w-row2"><button class="w-btn" id="si-go">' + esc(S['Sign in with the code']) + '</button></div><div id="si-pick"></div></div><div class="w-err" id="si-err"></div></div>';
    $('si-send').onclick = function(){
      EMAIL = $('si-email').value.trim(); if (!EMAIL) return;
      this.disabled = true;
      api('/vendor/code', { body: { email: EMAIL } }).then(function(){ $('si-code').hidden = false; $('si-err').textContent = S['We sent a code if this email is on a vendor team for this event.']; $('si-c').focus(); })
        .catch(function(e){ err('si-err', e); }).then(function(){ $('si-send').disabled = false; });
    };
    function verify(pid){
      api('/vendor/code/verify', { body: { email: EMAIL, code: $('si-c').value.trim(), person_id: pid } }).then(function(j){
        if (j.choose) {
          $('si-pick').innerHTML = '<p class="w-muted">' + esc(S['Which one?']) + '</p>' + j.choose.map(function(c){
            return '<button class="w-btn ghost w-wide" data-pid="' + esc(c.person_id) + '">' + esc(c.supplier) + ' · ' + esc(c.role) + '</button>'; }).join('');
          Array.prototype.forEach.call($('si-pick').querySelectorAll('[data-pid]'), function(b){ b.onclick = function(){ verify(b.dataset.pid); }; });
          return;
        }
        load();
      }).catch(function(e){ err('si-err', e); });
    }
    $('si-go').onclick = function(){ verify(null); };
  }

  // ── load and tabs ────────────────────────────────────────
  function load(){
    return api('/vendor/me').then(function(d){
      D = d;
      $('v-title').textContent = d.supplier.name;
      $('v-sub').textContent = d.event.title + ' · ' + d.me.role_label + (d.me.name ? ' · ' + d.me.name : '');
      var tabs = [];
      if (d.sees.tasks !== 'none') tabs.push(['tasks', S.Tasks]);
      if (d.sees.payments) tabs.push(['payments', S.Payments]);
      if (d.sees.team) tabs.push(['team', S['My team']]);
      if (!TAB || !tabs.some(function(x){ return x[0] === TAB; })) TAB = tabs[0][0];
      var nav = $('v-tabs'); nav.hidden = tabs.length < 2;
      nav.innerHTML = tabs.map(function(x){ return '<button data-tab="' + x[0] + '" class="' + (x[0] === TAB ? 'on' : '') + '">' + esc(x[1]) + '</button>'; }).join('');
      render();
    }).catch(function(e){ if (e.status === 401 || e.status === 403) signIn(PREVIEW ? e.message : ''); else $('v-main').innerHTML = '<div class="w-card w-note">' + esc(e.message) + '</div>'; });
  }
  $('v-tabs').addEventListener('click', function(e){
    var b = e.target.closest('button[data-tab]'); if (!b) return;
    TAB = b.dataset.tab; VIEW = null;
    Array.prototype.forEach.call(this.children, function(x){ x.classList.toggle('on', x === b); });
    render(); window.scrollTo(0, 0);
  });
  function render(){
    var pre = D.preview ? '<div class="w-queue">' + esc(S['Preview: this is what they see. Nothing can be changed here.']) + '</div>' : '';
    if (VIEW) return VIEW();
    $('v-main').innerHTML = pre + (TAB === 'tasks' ? tasksTab() : TAB === 'payments' ? paymentsTab() : teamTab());
    wire();
  }
  var HANDLERS = {};
  function on(id, fn){ HANDLERS[id] = fn; }
  function wire(){
    Object.keys(HANDLERS).forEach(function(id){ var el = $(id); if (el) el.onclick = HANDLERS[id]; });
    Array.prototype.forEach.call(document.querySelectorAll('[data-open]'), function(el){ el.onclick = function(){ openItem(el.dataset.open, el.dataset.id); }; });
  }

  // ── tasks tab ────────────────────────────────────────────
  function tasksTab(){
    HANDLERS = {};
    var h = '';
    var s = D.supplier, today = D.event.starts_at && Math.abs(new Date(D.event.starts_at) - Date.now()) < 2 * 86400000;
    if (s.load_in_at || s.onsite_contact || today) {
      h += '<div class="w-card">' + (s.load_in_at ? '<div class="w-kv"><span>' + esc(S['Load-in']) + '</span><b>' + esc(fmtDate(s.load_in_at)) + '</b></div>' : '')
        + (s.onsite_contact ? '<div class="w-kv"><span>' + esc(S['On-site contact']) + '</span><b>' + esc(s.onsite_contact) + '</b></div>' : '')
        + (today || D.me.checked_in_at ? (D.me.checked_in_at ? '<div class="w-kv"><span>' + esc(S['Checked in']) + '</span><b>' + esc(fmtDate(D.me.checked_in_at)) + '</b></div>'
          : '<div class="w-row2"><button class="w-btn" id="ci">' + esc(S["I'm here"]) + '</button></div>') : '') + '</div>';
      on('ci', function(){ api('/vendor/checkin', { body: {} }).then(load); });
    }
    if (D.readiness) h += '<div class="w-card"><div class="w-kv"><span>' + esc(S.Readiness) + '</span><b>' + D.readiness.score + '%</b></div>'
      + D.readiness.rules.map(function(r){ return '<div class="w-kv"><span>' + esc(r.label) + '</span><b>' + (r.ok ? '✓' : '·') + '</b></div>'; }).join('') + '</div>';
    if (D.checklist && D.checklist.length && today) {
      h += '<div class="w-card"><h2>' + esc(S['On the day']) + '</h2>' + D.checklist.map(function(c){
        return '<label class="w-check"><input type="checkbox" data-ck="' + esc(c.key) + '"' + (c.done ? ' checked' : '') + ' /> ' + esc(c.label) + '</label>'; }).join('') + '</div>';
    }
    var tasks = D.tasks.slice().sort(function(a, b){ return (a.signed_off_at ? 1 : 0) - (b.signed_off_at ? 1 : 0) || (new Date(a.due_at || 8e15) - new Date(b.due_at || 8e15)); });
    h += '<div class="w-card"><h2>' + esc(S.Tasks) + '</h2>' + (tasks.length ? tasks.map(function(t){
      return '<button class="w-item" data-open="task" data-id="' + esc(t.id) + '"><span><b>' + esc(t.title) + '</b><small>' + esc(t.due_at ? fmtDay(t.due_at) : '') + '</small></span>' + taskChip(t) + '</button>'; }).join('')
      : '<p class="w-muted">' + esc(S['Nothing here yet.']) + '</p>') + '</div>';
    h += '<div class="w-row2"><button class="w-btn ghost" id="ask">' + esc(S['Ask or report']) + '</button></div>';
    on('ask', function(){ VIEW = function(){ requestForm(null); }; render(); });
    if (D.requests && D.requests.length) h += '<div class="w-card"><h2>' + esc(S['Your requests']) + '</h2>' + D.requests.map(function(r){
      return '<button class="w-item" data-open="request" data-id="' + esc(r.id) + '"><span><b>' + esc(r.title) + '</b><small>' + esc(r.type_label || '') + '</small></span>' + reqChip(r) + '</button>'; }).join('') + '</div>';
    if (D.documents) h += docsCard();
    if (D.fields && D.fields.length) h += detailsCard();
    h += '<div class="w-card"><label class="w-check"><input type="checkbox" id="dg"' + (D.me.digest ? ' checked' : '') + ' /> ' + esc(S['Daily summary email instead of one per update']) + '</label>'
      + '<button class="w-btn ghost" id="so">' + esc(S['Sign out']) + '</button></div>';
    on('so', function(){ api('/vendor/signout', { body: {} }).then(function(){ D = null; signIn(); }); });
    setTimeout(function(){
      var dg = $('dg'); if (dg) dg.onchange = function(){ api('/vendor/me', { method: 'PATCH', body: { digest: dg.checked } }); };
      Array.prototype.forEach.call(document.querySelectorAll('[data-ck]'), function(c){ c.onchange = function(){ api('/vendor/checklist', { body: { key: c.dataset.ck, done: c.checked } }); }; });
      Array.prototype.forEach.call(document.querySelectorAll('[data-doc]'), function(b){ b.onclick = function(){ uploadDoc(b.dataset.doc); }; });
      var sv = $('det-save'); if (sv) sv.onclick = saveDetails;
      Array.prototype.forEach.call(document.querySelectorAll('[data-ffile]'), function(inp){ inp.onchange = function(){
        var fd = new FormData(); fd.append('file', inp.files[0]); api('/vendor/details/' + inp.dataset.ffile + '/file', { body: fd }).then(load).catch(function(e){ err('det-err', e); }); }; });
    });
    return h;
  }
  function docsCard(){
    return '<div class="w-card"><h2>' + esc(S.Documents) + '</h2>' + D.documents.map(function(d){
      var st = d.status === 'approved' ? chip(S.Approved, 'good') : d.status === 'submitted' ? chip(S['Sent, waiting for review']) : d.status === 'rejected' ? chip(S['Needs a new copy'], 'bad') : chip(S.Missing, d.required ? 'warnc' : '');
      return '<div class="w-msg"><div class="w-kv"><span><b>' + esc(d.label) + '</b>' + (d.note ? '<small>' + esc(d.note) + '</small>' : '') + '</span>' + st + '</div>'
        + (d.status !== 'approved' ? '<input class="w-in" type="file" id="df-' + d.id + '" accept="application/pdf,image/*" />'
          + (d.expires ? '<label class="w-f" for="dx-' + d.id + '">' + esc(S['Expiry date']) + '</label><input class="w-in" type="date" id="dx-' + d.id + '" />' : '')
          + '<div class="w-row2"><button class="w-btn ghost" data-doc="' + d.id + '">' + esc(S.Upload) + '</button></div><div class="w-err" id="de-' + d.id + '"></div>' : '') + '</div>';
    }).join('') + '</div>';
  }
  function uploadDoc(id){
    var f = $('df-' + id).files[0]; if (!f) return;
    var fd = new FormData(); fd.append('file', f); var x = $('dx-' + id); if (x) fd.append('expires_at', x.value);
    api('/vendor/documents/' + id, { body: fd }).then(load).catch(function(e){ err('de-' + id, e); });
  }
  function detailsCard(){
    return '<div class="w-card"><h2>' + esc(S.Details) + '</h2>' + D.fields.map(function(f){
      var v = D.values[f.id], id = 'fv-' + f.id, lab = '<label class="w-f" for="' + id + '">' + esc(f.label) + (f.required ? ' *' : '') + '</label>';
      if (f.kind === 'select') return lab + '<select class="w-in" id="' + id + '"><option value=""></option>' + f.options.map(function(o){ return '<option' + (o === v ? ' selected' : '') + '>' + esc(o) + '</option>'; }).join('') + '</select>';
      if (f.kind === 'multiselect') return lab + f.options.map(function(o, i){ return '<label class="w-check"><input type="checkbox" name="' + id + '" value="' + esc(o) + '"' + ((v || []).indexOf(o) >= 0 ? ' checked' : '') + ' /> ' + esc(o) + '</label>'; }).join('');
      if (f.kind === 'boolean') return '<label class="w-check"><input type="checkbox" id="' + id + '"' + (v ? ' checked' : '') + ' /> ' + esc(f.label) + '</label>';
      if (f.kind === 'file' || f.kind === 'photo') return lab + (v && v.file_name ? '<p class="w-muted">' + esc(v.file_name) + '</p>' : '') + '<input class="w-in" type="file" data-ffile="' + f.id + '"' + (f.kind === 'photo' ? ' accept="image/*" capture="environment"' : ' accept="application/pdf,image/*"') + ' />';
      var type = f.kind === 'number' ? 'number' : f.kind === 'date' ? 'date' : 'text';
      return lab + '<input class="w-in" id="' + id + '" type="' + type + '" value="' + esc(v == null ? '' : v) + '" />';
    }).join('') + '<div class="w-row2"><button class="w-btn" id="det-save">' + esc(S['Save details']) + '</button></div><div class="w-err" id="det-err"></div></div>';
  }
  function saveDetails(){
    var values = {};
    D.fields.forEach(function(f){
      var id = 'fv-' + f.id;
      if (f.kind === 'file' || f.kind === 'photo') return;
      if (f.kind === 'multiselect') values[f.id] = Array.prototype.map.call(document.querySelectorAll('input[name="' + id + '"]:checked'), function(x){ return x.value; });
      else if (f.kind === 'boolean') values[f.id] = $(id).checked;
      else values[f.id] = $(id).value;
    });
    api('/vendor/details', { method: 'PATCH', body: { values: values } }).then(function(){ $('det-err').textContent = S.Saved; }).catch(function(e){ err('det-err', e); });
  }

  // ── one item: task, request or payment, with its thread ──
  function openItem(type, id){ VIEW = function(){ itemView(type, id); }; render(); window.scrollTo(0, 0); }
  function itemView(type, id){
    var x = (type === 'task' ? D.tasks : type === 'request' ? D.requests : D.payments).filter(function(y){ return y.id === id; })[0];
    if (!x) { VIEW = null; return render(); }
    var h = '<button class="w-btn ghost" id="bk">' + esc(S.Back) + '</button><div class="w-card">';
    HANDLERS = {};
    on('bk', function(){ VIEW = null; render(); });
    if (type === 'task') {
      h += '<h2>' + esc(x.title) + '</h2>' + taskChip(x) + (x.due_at ? '<p class="w-muted">' + esc(fmtDate(x.due_at)) + '</p>' : '')
        + (x.notes ? '<p class="w-body">' + esc(x.notes) + '</p>' : '') + (x.return_note ? '<div class="w-queue">' + esc(S['Sent back']) + ': ' + esc(x.return_note) + '</div>' : '')
        + (x.depends_title ? '<p class="w-muted">' + esc(S['Waiting on']) + ': ' + esc(x.depends_title) + '</p>' : '')
        + (x.proof !== 'none' ? '<p class="w-muted">' + esc(S['Proof needed']) + ': ' + esc(S[x.proof]) + ' (' + x.proofs + ')</p>' : '');
      var main = x.owner === 'organizer' || x.signed_off_at ? null : { assigned: ['accepted', S.Accept], accepted: ['working', S.Start], working: ['done', S['Mark done']], blocked: ['working', S.Start], rejected: ['accepted', S.Accept] }[x.status];
      if (main) h += '<div class="w-row2"><button class="w-btn" id="mv">' + esc(main[1]) + '</button></div>';
      if (x.owner !== 'organizer' && !x.signed_off_at && x.status !== 'done') {
        h += '<div class="w-row2">' + (x.status === 'assigned' ? '<button class="w-btn ghost" id="rj">' + esc(S["I can't do this"]) + '</button>' : '<button class="w-btn ghost" id="bl">' + esc(S["I'm blocked"]) + '</button>') + '</div>'
          + '<label class="w-f" for="pf">' + esc(S['Add proof']) + '</label><input class="w-in" type="file" id="pf"' + (x.proof === 'photo' ? ' accept="image/*" capture="environment"' : ' accept="application/pdf,image/*"') + ' />'
          + '<div class="w-row2"><button class="w-btn ghost" id="ext">' + esc(S['Ask for more time']) + '</button><button class="w-btn ghost" id="iss">' + esc(S['Report a problem']) + '</button></div>';
      }
      if (D.team && x.owner !== 'organizer') h += '<label class="w-f" for="as">' + esc(S['Assign to']) + '</label><select class="w-in" id="as"><option value="">' + esc(S['Nobody yet']) + '</option>'
        + D.team.filter(function(p){ return !p.revoked; }).map(function(p){ return '<option value="' + p.id + '"' + (p.id === x.assignee_id ? ' selected' : '') + '>' + esc((p.name || p.email) + ' · ' + p.role_label) + '</option>'; }).join('') + '</select>';
      on('mv', function(){ move(x, main[0]); });
      on('bl', function(){ var n = prompt(S["I'm blocked"]); if (n) move(x, 'blocked', n); });
      on('rj', function(){ var n = prompt(S["I can't do this"]); if (n) move(x, 'rejected', n); });
      on('ext', function(){ VIEW = function(){ requestForm(x, 'extension'); }; render(); });
      on('iss', function(){ VIEW = function(){ requestForm(x, 'issue'); }; render(); });
    } else if (type === 'request') {
      h += '<h2>' + esc(x.title) + '</h2>' + reqChip(x) + (x.body ? '<p class="w-body">' + esc(x.body) + '</p>' : '') + (x.amount ? '<p class="w-muted">' + esc(money(x.amount, D.currency)) + '</p>' : '');
    } else {
      h += '<h2>' + esc(x.label) + '</h2>' + payChip(x) + '<div class="w-kv"><span>' + esc(S.Amount) + '</span><b>' + esc(money(x.total, x.currency)) + '</b></div>'
        + (x.method ? '<div class="w-kv"><span>' + esc(x.method) + '</span><b>' + esc(x.reference || '') + '</b></div>' : '');
      if (x.status === 'paid') {
        h += '<p class="w-note"><b>' + esc(S['Did you get it?']) + '</b></p><div class="w-row2"><button class="w-btn" id="yes">' + esc(S['Yes, I got it']) + '</button><button class="w-btn ghost" id="no">' + esc(S["No, something's wrong"]) + '</button></div>';
        on('yes', function(){ api('/vendor/payments/' + x.id + '/confirm', { body: { received: true } }).then(load).catch(function(e){ err('th-err', e); }); });
        on('no', function(){ var n = prompt(S['What is wrong?']); if (n) api('/vendor/payments/' + x.id + '/confirm', { body: { received: false, note: n } }).then(load).catch(function(e){ err('th-err', e); }); });
      }
    }
    h += '</div><div class="w-card" id="th"></div><div class="w-card"><textarea class="w-in" id="th-in" placeholder="' + esc(S['Write a message']) + '"></textarea>'
      + '<input class="w-in" type="file" id="th-f" accept="application/pdf,image/*" /><div class="w-row2"><button class="w-btn" id="th-go">' + esc(S.Send) + '</button></div><div class="w-err" id="th-err"></div></div>';
    $('v-main').innerHTML = (D.preview ? '<div class="w-queue">' + esc(S['Preview: this is what they see. Nothing can be changed here.']) + '</div>' : '') + h;
    on('th-go', function(){
      var fd = new FormData(); fd.append('body', $('th-in').value); if ($('th-f').files[0]) fd.append('file', $('th-f').files[0]);
      api('/vendor/threads/' + type + '/' + id, { body: fd }).then(function(){ $('th-in').value = ''; $('th-f').value = ''; loadThread(type, id); }).catch(function(e){ err('th-err', e); });
    });
    wire();
    var pf = $('pf'); if (pf) pf.onchange = function(){ var fd = new FormData(); fd.append('file', pf.files[0]);
      api('/vendor/tasks/' + id + '/proof', { body: fd }).then(function(){ return load(); }).then(function(){ loadThread(type, id); }).catch(function(e){ err('th-err', e); }); };
    var as = $('as'); if (as) as.onchange = function(){ api('/vendor/tasks/' + id + '/assign', { body: { person_id: as.value || null } }).then(load).catch(function(e){ err('th-err', e); }); };
    loadThread(type, id);
  }
  function move(x, to, note){ api('/vendor/tasks/' + x.id + '/move', { body: { to: to, note: note } }).then(load).catch(function(e){ err('th-err', e); }); }
  function loadThread(type, id){
    api('/vendor/threads/' + type + '/' + id).then(function(j){
      $('th').innerHTML = j.messages.length ? j.messages.map(function(m){
        var who = m.system ? '' : m.from_organizer ? S.Organizer : (m.person_name || '');
        return '<div class="w-bubble ' + (m.from_organizer ? 'them' : m.system ? 'sys' : 'me') + '">' + (who ? '<small>' + esc(who) + '</small>' : '')
          + (m.body ? '<div>' + esc(m.body) + '</div>' : '') + (m.has_file ? '<a href="/api/vendor/files/message/' + m.id + (PREVIEW ? '?p=' + encodeURIComponent(PREVIEW) : '') + '" target="_blank" rel="noopener">' + esc(m.file_name || S.Attach) + '</a>' : '')
          + '<small>' + esc(fmtDate(m.created_at)) + '</small></div>'; }).join('') : '<p class="w-muted">' + esc(S['Nothing here yet.']) + '</p>';
    }).catch(function(){});
  }

  // ── ask or report ────────────────────────────────────────
  function requestForm(task, kind){
    HANDLERS = {};
    var admin = D.me.role === 'admin';
    var types = (D.request_types || []).filter(function(r){ return admin || r.kind === 'issue' || r.kind === 'information'; });
    var base = [['change', S['Change of scope']], ['extra_cost', S['Extra cost']], ['extension', S.Extension], ['information', S.Information], ['issue', S.Issue]]
      .filter(function(k){ return admin || k[0] === 'issue' || k[0] === 'information'; });
    var opts = types.map(function(r, i){ return '<option value="t' + i + '"' + (kind && r.kind === kind ? ' selected' : '') + '>' + esc(r.label) + '</option>'; }).join('')
      + base.map(function(k){ return '<option value="' + k[0] + '"' + (kind === k[0] && !types.some(function(r){ return r.kind === kind; }) ? ' selected' : '') + '>' + esc(k[1]) + '</option>'; }).join('');
    $('v-main').innerHTML = '<button class="w-btn ghost" id="bk">' + esc(S.Back) + '</button><div class="w-card"><h2>' + esc(task ? task.title : S['Ask or report']) + '</h2>'
      + '<label class="w-f" for="rq-k">' + esc(S['What is it?']) + '</label><select class="w-in" id="rq-k">' + opts + '</select>'
      + '<label class="w-f" for="rq-t">' + esc(S['Short title']) + '</label><input class="w-in" id="rq-t" maxlength="200" />'
      + '<label class="w-f" for="rq-b">' + esc(S['More detail']) + '</label><textarea class="w-in" id="rq-b"></textarea>'
      + '<div id="rq-amt"><label class="w-f" for="rq-a">' + esc(S.Amount) + ' (' + esc(D.currency || '') + ')</label><input class="w-in" id="rq-a" type="number" min="0" step="0.01" /></div>'
      + '<div id="rq-sev"><label class="w-f" for="rq-s">' + esc(S['How serious?']) + '</label><select class="w-in" id="rq-s"><option value="low">' + esc(S.Low) + '</option><option value="medium" selected>' + esc(S.Medium) + '</option><option value="high">' + esc(S.High) + '</option></select></div>'
      + '<div id="rq-due"><label class="w-f" for="rq-d">' + esc(S['New date']) + '</label><input class="w-in" id="rq-d" type="datetime-local" /></div>'
      + '<input class="w-in" type="file" id="rq-f" accept="application/pdf,image/*" />'
      + '<div class="w-row2"><button class="w-btn" id="rq-go">' + esc(S['Send request']) + '</button></div><div class="w-err" id="rq-err"></div></div>';
    function kindOf(){ var v = $('rq-k').value; return v[0] === 't' && v.length > 1 && /^t\\d+$/.test(v) ? types[+v.slice(1)].kind : v; }
    function sync(){ var k = kindOf(); $('rq-amt').hidden = !(k === 'change' || k === 'extra_cost'); $('rq-sev').hidden = k !== 'issue'; $('rq-due').hidden = k !== 'extension' || !task; }
    $('rq-k').onchange = sync; sync();
    $('bk').onclick = function(){ VIEW = null; render(); };
    $('rq-go').onclick = function(){
      var v = $('rq-k').value, fd = new FormData();
      fd.append('kind', kindOf()); if (/^t\\d+$/.test(v)) fd.append('type_label', types[+v.slice(1)].label);
      fd.append('title', $('rq-t').value); fd.append('body', $('rq-b').value); fd.append('amount', $('rq-a').value); fd.append('severity', $('rq-s').value);
      if ($('rq-d').value) fd.append('new_due_at_local', $('rq-d').value);
      if (task) fd.append('task_id', task.id); if ($('rq-f').files[0]) fd.append('file', $('rq-f').files[0]);
      api('/vendor/requests', { body: fd }).then(function(){ VIEW = null; return load(); }).catch(function(e){ err('rq-err', e); });
    };
  }

  // ── payments tab ─────────────────────────────────────────
  function paymentsTab(){
    HANDLERS = {};
    var h = D.contract ? '<div class="w-card"><div class="w-kv"><span>' + esc(S.Contract) + '</span><b>' + esc(money(D.contract, D.currency)) + '</b></div></div>' : '';
    h += '<div class="w-card"><h2>' + esc(S.Payments) + '</h2>' + (D.milestones || []).map(function(m){
      var p = D.payments.filter(function(x){ return x.milestone_key === m.key && x.status !== 'rejected'; })[0];
      return '<div class="w-msg"><div class="w-kv"><span><b>' + esc(m.label) + '</b><small>' + m.pct + '%' + (m.amount ? ' · ' + esc(money(m.amount, D.currency)) : '') + '</small></span>'
        + (p ? '<button class="w-link" data-open="payment" data-id="' + p.id + '">' + payChip(p) + '</button>' : m.open ? '<button class="w-btn" data-ms="' + esc(m.key) + '">' + esc(S['Ask for payment']) + '</button>' : chip(S['Opens later'])) + '</div></div>';
    }).join('') + D.payments.filter(function(p){ return !p.milestone_key; }).map(function(p){
      return '<button class="w-item" data-open="payment" data-id="' + p.id + '"><span><b>' + esc(p.label) + '</b><small>' + esc(money(p.total, p.currency)) + '</small></span>' + payChip(p) + '</button>'; }).join('')
      + '</div><div class="w-row2"><button class="w-btn ghost" data-ms="">' + esc(S['Ask for payment']) + '</button></div>';
    setTimeout(function(){ Array.prototype.forEach.call(document.querySelectorAll('[data-ms]'), function(b){ b.onclick = function(){ VIEW = function(){ payForm(b.dataset.ms); }; render(); }; }); });
    return h;
  }
  function payForm(key){
    var m = (D.milestones || []).filter(function(x){ return x.key === key; })[0];
    $('v-main').innerHTML = '<button class="w-btn ghost" id="bk">' + esc(S.Back) + '</button><div class="w-card"><h2>' + esc(m ? m.label : S['Ask for payment']) + '</h2>'
      + (m ? '' : '<label class="w-f" for="pq-l">' + esc(S['Short title']) + '</label><input class="w-in" id="pq-l" />')
      + '<label class="w-f" for="pq-a">' + esc(S.Amount) + ' (' + esc(D.currency) + ')</label><input class="w-in" id="pq-a" type="number" min="0" step="0.01" value="' + (m && m.amount ? m.amount : '') + '" />'
      + '<label class="w-f" for="pq-v">' + esc(S['VAT %']) + '</label><input class="w-in" id="pq-v" type="number" min="0" max="100" step="0.01" value="0" />'
      + '<label class="w-f" for="pq-f">' + esc(S.Invoice) + '</label><input class="w-in" id="pq-f" type="file" accept="application/pdf,image/*" />'
      + '<div class="w-row2"><button class="w-btn" id="pq-go">' + esc(S['Ask for payment']) + '</button></div><div class="w-err" id="pq-err"></div></div>';
    $('bk').onclick = function(){ VIEW = null; render(); };
    $('pq-go').onclick = function(){
      var fd = new FormData(); fd.append('milestone_key', key || ''); fd.append('amount', $('pq-a').value); fd.append('vat_rate', $('pq-v').value);
      if (!m) fd.append('label', $('pq-l').value); if ($('pq-f').files[0]) fd.append('file', $('pq-f').files[0]);
      api('/vendor/payments', { body: fd }).then(function(){ VIEW = null; return load(); }).catch(function(e){ err('pq-err', e); });
    };
  }

  // ── my team tab ──────────────────────────────────────────
  function teamTab(){
    HANDLERS = {};
    var h = '<div class="w-card"><h2>' + esc(S['My team']) + '</h2><p class="w-muted">' + D.seats.used + ' / ' + D.seats.cap + ' ' + esc(S['seats used']) + '</p>'
      + D.team.filter(function(p){ return !p.revoked; }).map(function(p){
        return '<div class="w-kv"><span>' + esc(p.name || p.email) + '<small>' + esc(p.role_label) + (p.checked_in_at ? ' · ' + esc(S['Checked in']) : '') + '</small></span>'
          + (p.role !== 'admin' && p.id !== D.me.id ? '<button class="w-link" data-rm="' + p.id + '">' + esc(S.Remove) + '</button>' : '') + '</div>'; }).join('') + '</div>';
    h += '<div class="w-card"><h2>' + esc(S['Add someone']) + '</h2>'
      + '<label class="w-f" for="tm-n">' + esc(S.Name) + '</label><input class="w-in" id="tm-n" />'
      + '<label class="w-f" for="tm-e">' + esc(S.Email) + '</label><input class="w-in" id="tm-e" type="email" />'
      + '<label class="w-f" for="tm-p">' + esc(S.Mobile) + '</label><input class="w-in" id="tm-p" type="tel" />'
      + '<label class="w-f" for="tm-r">' + esc(S.Role) + '</label><select class="w-in" id="tm-r"><option value="crew">' + esc(S.Crew) + '</option><option value="supervisor">' + esc(S.Supervisor) + '</option><option value="finance">' + esc(S.Finance) + '</option></select>'
      + '<div class="w-row2"><button class="w-btn" id="tm-go">' + esc(S['Add someone']) + '</button></div><div class="w-err" id="tm-err"></div></div>';
    on('tm-go', function(){ api('/vendor/team', { body: { name: $('tm-n').value, email: $('tm-e').value, phone: $('tm-p').value, role: $('tm-r').value } })
      .then(function(){ return load(); }).then(function(){ $('tm-err').textContent = S['Invite sent']; }).catch(function(e){ err('tm-err', e); }); });
    setTimeout(function(){ Array.prototype.forEach.call(document.querySelectorAll('[data-rm]'), function(b){ b.onclick = function(){
      api('/vendor/team/' + b.dataset.rm, { method: 'PATCH', body: { revoked: true } }).then(load).catch(function(e){ err('tm-err', e); }); }; }); });
    return h;
  }

  // ── start ────────────────────────────────────────────────
  if (LINK) {
    history.replaceState(null, '', location.pathname);
    api('/vendor/link', { body: { t: LINK } }).then(load).catch(function(e){ signIn(e.message); });
  } else load();
})();`;
  const css = `<style>${APP_CSS}
.w-item { display:flex; width:100%; justify-content:space-between; align-items:center; gap:10px; text-align:start; background:none; border:0; border-top:1px solid var(--w-line);
  color:var(--w-text); font:inherit; padding:12px 0; min-height:52px; cursor:pointer; }
.w-item:first-of-type { border-top:0; } .w-item b, .w-kv b { font-size:14.5px; } .w-item small, .w-kv small { display:block; color:var(--w-muted); font-size:12px; font-weight:400; }
/* Status pills are one size: the label beside them wraps, the pill never does. */
.w-state { display:inline-flex; align-items:center; justify-content:center; box-sizing:border-box; height:30px; min-width:168px; padding:0 10px; white-space:nowrap; flex-shrink:0; }
.w-kv > .w-link { flex-shrink:0; }
.w-kv > .w-link:has(> .w-state) { padding:0; }
.w-state.warnc { background:#b4530a; color:#fff; }
.w-link { background:none; border:0; color:var(--w-primary); font:inherit; font-weight:700; cursor:pointer; min-height:44px; padding:0 4px; }
.w-wide { display:block; width:100%; margin-top:8px; }
.w-bubble { max-width:86%; border-radius:14px; padding:8px 12px; margin:8px 0; font-size:14px; line-height:1.45; background:color-mix(in srgb, var(--w-primary) 14%, transparent); }
.w-bubble.me { margin-inline-start:auto; } .w-bubble.them { background:var(--w-bg); border:1px solid var(--w-line); }
.w-bubble.sys { max-width:100%; background:none; color:var(--w-muted); font-size:12.5px; text-align:center; padding:2px; }
.w-bubble small { display:block; color:var(--w-muted); font-size:11px; } .w-bubble a { color:var(--w-primary); font-weight:700; }
.w-head p { overflow-wrap:anywhere; }
</style>`;
  return shell(event, L, S['Vendor page'], body, script, css + '<meta name="referrer" content="no-referrer" />');
}
