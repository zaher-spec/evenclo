// speaker-portal-renderer.js
// The speaker's page, at /speaker on an event subdomain.
//
// Same contract as exhibitor-portal-renderer.js: a pure function, client JS in
// a template literal, and NO speaker data in the HTML — everything is fetched
// from /api/speaker/me after the session cookie is in place, so a cached page
// can never carry one speaker's bio to another.
//
// Themed by portal-skin.css like the exhibitor portal and the lead scanner: a
// speaker is working with the organizer, not browsing the event site.

import { t, dirFor } from './i18n.js';
import { scriptJson } from './script-json.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Resolved server-side and passed over as one object; the dictionary never
// ships to the browser. Listed rather than scraped so a missing translation is
// visible here.
const STRINGS = [
  'Speaker page', 'Sign out', 'Loading…', 'Save', 'Saved', 'Cancel', 'Upload', 'Remove',
  'My sessions', 'My profile', 'Nothing scheduled yet.',
  'The organizer sets the schedule. If a time or a title is wrong, tell them — it feeds the printed programme, the website and the app.',
  'with', 'no room set', 'Slides and handouts', 'Add a file',
  'Attendees can download these from the agenda.', 'No files yet.',
  'Remove this file?', 'checked in',
  'Full name', 'Job title', 'Organization', 'Bio', 'Photo',
  'This is what appears on the programme and in the app.',
  'Something went wrong. Try again.', 'That file is too big.',
  'Add your photo', 'Add your bio', 'Upload your slides',
  'Still to do', 'All done — nothing outstanding.',
  'All times are the venue’s local time',
  // v2
  'Something wrong with this session?', 'Ask the organizer to fix it',
  'The organizer owns the schedule — it feeds the printed programme, the website and the app. Tell them what is wrong and they will change it.',
  'What needs changing?', 'Send', 'Sent — waiting on the organizer', 'Withdraw',
  'How it went', 'Questions from the room', 'No questions were asked.',
  'Feedback', 'No feedback yet.', 'responses', 'average', 'votes',
  'Your email', 'Email me a link',
  'If that address is on the programme, a link is on its way.',
  'Enter your email address.',
];

function css() {
  return `
* { box-sizing:border-box; margin:0; padding:0; }
body { background:var(--bg); color:var(--text); line-height:1.55; }
.w { max-width:760px; margin:0 auto; padding:30px 18px 80px; }
.top { display:flex; align-items:center; gap:12px; margin-bottom:10px; }
.top img { max-height:34px; }
.top h1 { font-size:19px; flex:1; }
.who { font-size:12.5px; color:var(--text-muted); margin-bottom:22px; }
button { font:inherit; cursor:pointer; }
.btn { background:var(--purple); color:#fff; border:none; border-radius:9px; padding:10px 16px; font-size:13px; }
.btn:disabled { opacity:.5; cursor:default; }
.ghost { background:none; border:1px solid var(--border); color:var(--text); border-radius:9px; padding:8px 14px; font-size:12.5px; }
.card { background:var(--surface); border:1px solid var(--border); border-radius:14px; padding:20px; margin-bottom:14px; }
.card h2 { font-size:15px; margin-bottom:3px; }
.card .sub { font-size:12.5px; color:var(--text-muted); margin-bottom:14px; }
.tabs { display:flex; gap:7px; margin-bottom:16px; }
.tabs button { flex:1; border:1px solid var(--border); background:transparent; color:var(--text);
  border-radius:10px; padding:10px; font-size:13px; min-height:42px; }
.tabs button.on { background:var(--surface2); border-color:var(--purple); color:var(--purple); }
.ses { border-bottom:1px solid var(--border); padding:14px 0; }
.ses:last-child { border-bottom:none; }
.ses-t { font-size:14.5px; }
.ses-m { font-size:12px; color:var(--text-muted); margin-top:3px; }
.ses-d { font-size:12.5px; color:var(--text-muted); margin-top:7px; }
.files { margin-top:10px; }
.file { display:flex; align-items:center; gap:9px; font-size:12.5px; padding:7px 0; }
.file a { color:var(--purple); flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.file button { background:none; border:none; color:var(--danger); font-size:12px; }
label { display:block; margin:12px 0 4px; }
input[type=text], input[type=email], textarea { width:100%; background:var(--bg); border:1px solid var(--border);
  color:var(--text); border-radius:9px; padding:10px 11px; font:inherit; font-size:13.5px; }
.ok { color:#1E7E3A; font-size:12.5px; margin-top:10px; }
textarea { resize:vertical; }
.row { display:flex; gap:10px; flex-wrap:wrap; } .row>div { flex:1; min-width:150px; }
.photo { display:flex; align-items:center; gap:10px; margin-top:4px; }
.photo img { width:56px; height:56px; border-radius:10px; object-fit:cover; background:var(--surface2); }
.todo { display:flex; flex-wrap:wrap; gap:6px; margin-bottom:14px; }
.todo .chip { font-size:11px; padding:3px 10px; border-radius:20px; display:inline-block; }
.err { background:rgba(239,68,68,.08); border:1px solid rgba(239,68,68,.3); color:#B3261E;
  border-radius:9px; padding:9px 11px; font-size:12.5px; margin-bottom:12px; display:none; }
.empty { color:var(--text-dim); font-size:13px; text-align:center; padding:22px; }
.note { font-size:11.5px; color:var(--text-dim); margin-top:9px; line-height:1.55; }
/* v2: the "ask the organizer" note and the after-the-fact panel. Both are
   <details> — the accordion is the element, not a script. */
.fold { margin-top:11px; border-top:1px solid var(--border); padding-top:9px; }
.fold > summary { list-style:none; cursor:pointer; font-size:12.5px; color:var(--purple); min-height:34px;
  display:flex; align-items:center; gap:6px; }
.fold > summary::-webkit-details-marker { display:none; }
.fold > summary::after { content:'\\25BE'; margin-inline-start:auto; font-size:11px; transition:transform .15s ease; }
.fold[open] > summary::after { transform:rotate(180deg); }
.qa { font-size:12.5px; padding:8px 0; border-bottom:1px solid var(--border); }
.qa:last-child { border-bottom:none; }
.qa b { color:var(--text-muted); font-weight:400; font-size:11.5px; }
.bar { height:6px; background:var(--surface2); border-radius:4px; overflow:hidden; margin:4px 0 8px; }
.bar i { display:block; height:100%; background:var(--purple); }
.gate { max-width:420px; margin:14vh auto; text-align:center; padding:0 20px; }
.gate h1 { font-size:22px; margin-bottom:10px; }
.gate p { color:var(--text-muted); font-size:14px; line-height:1.6; }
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

// The way back in when the emailed link has expired or was deleted. v1 stopped
// at "ask the organizer", which is a support ticket for something the speaker
// can do themselves.
//
// The endpoint behind this ALWAYS answers 200 — so the copy must not promise an
// email went out. Anything that confirmed the address would turn this box into
// a probe for who is speaking at the event.
export function renderSpeakerGateHtml({ event, error, lang = 'en' }) {
  const L = lang === 'ar' && event.arabic_enabled !== false ? 'ar' : 'en';
  const T = (x) => t(L, x);
  const S = {};
  for (const k of ['Your email', 'Email me a link', 'If that address is on the programme, a link is on its way.',
                   'Enter your email address.', 'Something went wrong. Try again.']) S[k] = T(k);
  return `${head(event, L, T('Speaker page'))}<body>
<div class="gate">
  ${event.logo_url ? `<img src="${esc(event.logo_url)}" alt="" style="max-height:44px;margin-bottom:18px;" />` : ''}
  <h1>${esc(T(error ? "This link didn't work" : 'Speaker page'))}</h1>
  <p>${error ? esc(error) : esc(T('Open the link the organizer emailed you to get to your speaker page.'))}</p>
  <form id="f" style="margin-top:22px;text-align:${L === 'ar' ? 'right' : 'left'}">
    <label for="em">${esc(T('Your email'))}</label>
    <input type="email" id="em" name="email" required autocomplete="username" style="width:100%" />
    <div class="err" id="e"></div>
    <div class="ok" id="ok" style="display:none"></div>
    <button class="btn" id="go" type="submit" style="width:100%;margin-top:14px;padding:12px">${esc(T('Email me a link'))}</button>
  </form>
</div>
<script>
(function(){
  var S = ${scriptJson(S)};
  var qs = function(x){ return document.querySelector(x); };
  qs('#f').addEventListener('submit', function(ev){
    ev.preventDefault();
    qs('#e').style.display = 'none'; qs('#ok').style.display = 'none';
    var email = qs('#em').value.trim();
    if (!email) { qs('#e').textContent = S['Enter your email address.']; qs('#e').style.display = 'block'; return; }
    var go = qs('#go'); go.disabled = true;
    fetch('/api/speaker/auth/request-link', {
      method: 'POST', headers: {'Content-Type':'application/json'}, credentials: 'include',
      body: JSON.stringify({ email: email }),
    }).then(function(r){ return r.json().catch(function(){ return {}; }).then(function(d){
        if (!r.ok) throw new Error(d.error || S['Something went wrong. Try again.']);
        // Deliberately the same words whether or not that address is a speaker.
        qs('#ok').textContent = S['If that address is on the programme, a link is on its way.'];
        qs('#ok').style.display = 'block';
      });
    }).catch(function(err){ qs('#e').textContent = err.message; qs('#e').style.display = 'block'; })
      .then(function(){ go.disabled = false; });
  });
})();
</script>
</body></html>`;
}

export function renderSpeakerPortalHtml({ event, lang = 'en' }) {
  const L = lang === 'ar' && event.arabic_enabled !== false ? 'ar' : 'en';
  const T = (x) => t(L, x);
  const S = {};
  for (const k of STRINGS) S[k] = T(k);
  return `${head(event, L, T('Speaker page'))}<body>
<div class="w">
  <div class="top">
    ${event.logo_url ? `<img src="${esc(event.logo_url)}" alt="" />` : ''}
    <h1>${esc(T('Speaker page'))}</h1>
    <button class="ghost" id="out">${esc(T('Sign out'))}</button>
  </div>
  <div class="who" id="who"></div>
  <div class="err" id="err"></div>
  <div id="app"><div class="empty">${esc(T('Loading…'))}</div></div>
</div>
<input type="file" id="picker" style="display:none" />
<script>
(function(){
  var S  = ${scriptJson(S)};
  var TZ = ${scriptJson(event.timezone || 'UTC')};
  var LOC = ${scriptJson(L === 'ar' ? 'ar' : 'en-GB')};
  var D = null, tab = 'sessions';
  var FB = {};   // sessionId -> loaded feedback, so a re-render keeps open panels
  function qs(s){ return document.querySelector(s); }
  function esc(s){ return String(s==null?'':s).replace(/[&<>"]/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c];}); }
  function showErr(m){ var e = qs('#err'); e.textContent = m || ''; e.style.display = m ? 'block' : 'none'; if (m) window.scrollTo(0,0); }

  // Every time on this page is the VENUE's clock, never the reader's — a
  // speaker flying in from another country has to see the hall's schedule.
  function fmt(iso, o){ try { return new Date(iso).toLocaleString(LOC, Object.assign({timeZone:TZ}, o)); } catch(e){ return ''; } }
  function when(s){
    if (!s.starts_at) return '';
    var d = fmt(s.starts_at, {weekday:'short', day:'numeric', month:'short'});
    var a = fmt(s.starts_at, {hour:'2-digit', minute:'2-digit'});
    var b = s.ends_at ? fmt(s.ends_at, {hour:'2-digit', minute:'2-digit'}) : '';
    return d + ' \\u00B7 ' + a + (b ? ' \\u2013 ' + b : '');
  }

  function api(path, opts){
    opts = opts || {};
    return fetch('/api/speaker' + path, {
      method: opts.method || 'GET', credentials: 'include',
      headers: opts.body instanceof FormData ? {} : {'Content-Type':'application/json'},
      body: opts.body instanceof FormData ? opts.body : (opts.body ? JSON.stringify(opts.body) : undefined),
    }).then(function(r){
      return r.json().catch(function(){ return {}; }).then(function(d){
        if (r.status === 401) { location.href = '/speaker'; throw new Error('signed out'); }
        if (!r.ok) throw new Error(d.error || S['Something went wrong. Try again.']);
        return d;
      });
    });
  }

  function load(){
    return api('/me').then(function(d){ D = d; render(); });
  }

  function todoHtml(){
    var out = [];
    if (D.missing.photo)  out.push(S['Add your photo']);
    if (D.missing.bio)    out.push(S['Add your bio']);
    if (D.missing.slides) out.push(S['Upload your slides']);
    if (!out.length) return '<div class="todo"><span class="chip confirmed">' + esc(S['All done — nothing outstanding.']) + '</span></div>';
    return '<div class="todo">' + out.map(function(x){
      return '<span class="chip pending">' + esc(x) + '</span>';
    }).join('') + '</div>';
  }

  function sessionsHtml(){
    if (!D.sessions.length) return '<div class="card"><div class="empty">' + esc(S['Nothing scheduled yet.']) + '</div></div>';
    return '<div class="card"><h2>' + esc(S['My sessions']) + '</h2>' +
      '<p class="sub">' + esc(S['The organizer sets the schedule. If a time or a title is wrong, tell them — it feeds the printed programme, the website and the app.']) + '</p>' +
      D.sessions.map(function(s){
        var co = (s.co_speakers || []).map(function(c){ return c.full_name; }).filter(Boolean);
        var meta = [when(s), s.room || S['no room set'], s.track_name || null,
                    co.length ? S['with'] + ' ' + co.join(', ') : null,
                    s.checked_in ? s.checked_in + ' ' + S['checked in'] : null].filter(Boolean).join(' \\u00B7 ');
        var files = (s.handouts || []);
        return '<div class="ses">' +
          '<div class="ses-t">' + esc(s.title) + '</div>' +
          '<div class="ses-m">' + esc(meta) + '</div>' +
          (s.description ? '<div class="ses-d">' + esc(s.description) + '</div>' : '') +
          '<div class="files">' +
            '<div class="ses-m">' + esc(S['Slides and handouts']) + '</div>' +
            (files.length ? files.map(function(f){
              return '<div class="file"><a href="' + esc(f.file_url) + '" target="_blank" rel="noopener">' + esc(f.file_name) + '</a>' +
                '<button data-del="' + esc(f.id) + '">' + esc(S['Remove']) + '</button></div>';
            }).join('') : '<div class="note">' + esc(S['No files yet.']) + '</div>') +
            '<button class="ghost" style="margin-top:8px" data-up="' + esc(s.id) + '">' + esc(S['Add a file']) + '</button>' +
            '<div class="note">' + esc(S['Attendees can download these from the agenda.']) + '</div>' +
          '</div>' +
          crHtml(s) + fbHtml(s) +
        '</div>';
      }).join('') +
      '<div class="note">' + esc(S['All times are the venue\\u2019s local time']) + ' (' + esc(TZ) + ').</div>' +
      '</div>';
  }

  function profileHtml(){
    var p = D.speaker, ar = (p.i18n && p.i18n.ar) || {};
    return '<div class="card"><h2>' + esc(S['My profile']) + '</h2>' +
      '<p class="sub">' + esc(S['This is what appears on the programme and in the app.']) + '</p>' +
      '<label>' + esc(S['Photo']) + '</label>' +
      '<div class="photo"><img id="pf-img" src="' + esc(p.photo_url || '') + '" alt="" />' +
        '<button class="ghost" id="pf-photo">' + esc(S['Upload']) + '</button></div>' +
      '<div class="row">' +
        '<div><label>' + esc(S['Full name']) + '</label><input type="text" id="pf-name" value="' + esc(p.full_name || '') + '" /></div>' +
        '<div><label>' + esc(S['Job title']) + '</label><input type="text" id="pf-title" value="' + esc(p.title || '') + '" /></div>' +
      '</div>' +
      '<label>' + esc(S['Organization']) + '</label><input type="text" id="pf-org" value="' + esc(p.organization || '') + '" />' +
      '<label>' + esc(S['Bio']) + '</label><textarea id="pf-bio" rows="5">' + esc(p.bio || '') + '</textarea>' +
      (D.event.arabic_enabled ? '<div dir="rtl" style="margin-top:14px">' +
        '<label>\\u0627\\u0644\\u0627\\u0633\\u0645</label><input type="text" id="pf-name-ar" value="' + esc(ar.full_name || '') + '" />' +
        '<label>\\u0627\\u0644\\u0645\\u0633\\u0645\\u0649 \\u0627\\u0644\\u0648\\u0638\\u064A\\u0641\\u064A</label><input type="text" id="pf-title-ar" value="' + esc(ar.title || '') + '" />' +
        '<label>\\u0627\\u0644\\u062C\\u0647\\u0629</label><input type="text" id="pf-org-ar" value="' + esc(ar.organization || '') + '" />' +
        '<label>\\u0646\\u0628\\u0630\\u0629</label><textarea id="pf-bio-ar" rows="4">' + esc(ar.bio || '') + '</textarea>' +
      '</div>' : '') +
      '<div style="margin-top:16px"><button class="btn" id="pf-save">' + esc(S['Save']) + '</button></div>' +
      '</div>';
  }

  // Asking the organizer to fix something. A note, never an edit — the copy
  // says so, because a speaker who thinks they changed the time and did not is
  // worse than one who knows they asked.
  function crHtml(s){
    if (s.change_request) {
      return '<div class="fold" style="border-top-style:dashed">' +
        '<div class="ses-m" style="color:#B3691B">' + esc(S['Sent — waiting on the organizer']) + '</div>' +
        '<div class="ses-d">' + esc(s.change_request.note) + '</div>' +
        '<button class="ghost" style="margin-top:8px" data-crdel="' + esc(s.id) + '">' + esc(S['Withdraw']) + '</button>' +
      '</div>';
    }
    return '<details class="fold"><summary>' + esc(S['Something wrong with this session?']) + '</summary>' +
      '<div class="note" style="margin-top:0">' + esc(S['The organizer owns the schedule — it feeds the printed programme, the website and the app. Tell them what is wrong and they will change it.']) + '</div>' +
      '<label for="cr_' + esc(s.id) + '">' + esc(S['What needs changing?']) + '</label>' +
      '<textarea id="cr_' + esc(s.id) + '" rows="3"></textarea>' +
      '<button class="btn" style="margin-top:8px" data-cr="' + esc(s.id) + '">' + esc(S['Send']) + '</button>' +
    '</details>';
  }

  // Loaded on demand: most of the time nobody opens this, and the aggregate is
  // several queries per session.
  function fbHtml(s){
    var d = FB[s.id];
    return '<details class="fold" data-fbfold="' + esc(s.id) + '"' + (d ? ' open' : '') + '>' +
      '<summary>' + esc(S['How it went']) + '</summary>' +
      '<div data-fbbody="' + esc(s.id) + '">' + (d ? feedbackHtml(d) : '<div class="note">' + esc(S['Loading…']) + '</div>') + '</div>' +
    '</details>';
  }

  function chartHtml(q){
    var pts = (q.chart && q.chart.points) || [];
    var max = pts.reduce(function(m, p){ return Math.max(m, p.n); }, 0) || 1;
    return pts.map(function(p){
      return '<div class="ses-m">' + esc(p.k) + ' · ' + p.n + '</div>' +
             '<div class="bar"><i style="width:' + Math.round(p.n / max * 100) + '%"></i></div>';
    }).join('');
  }

  function feedbackHtml(d){
    var qa = '<div class="ses-m">' + esc(S['Questions from the room']) + '</div>' +
      (d.questions.length ? d.questions.map(function(q){
        return '<div class="qa">' + esc(q.body) +
          ' <b>' + q.vote_count + ' ' + esc(S['votes']) + (q.asker_name ? ' · ' + esc(q.asker_name) : '') + '</b></div>';
      }).join('') : '<div class="note">' + esc(S['No questions were asked.']) + '</div>');

    var fb = d.surveys.map(function(sv){
      return '<div style="margin-top:14px"><div class="ses-m">' + esc(sv.title || S['Feedback']) +
        ' · ' + sv.responses + ' ' + esc(S['responses']) + '</div>' +
        sv.questions.map(function(q){
          if (q.kind === 'text') {
            return '<div class="qa"><b>' + esc(q.label) + '</b>' +
              (q.verbatims || []).map(function(v){ return '<div>' + esc(v) + '</div>'; }).join('') + '</div>';
          }
          return '<div class="qa"><b>' + esc(q.label) +
            (q.average != null ? ' · ' + q.average + ' ' + esc(S['average']) : '') +
            (q.nps != null ? ' · NPS ' + q.nps : '') + '</b>' + chartHtml(q) + '</div>';
        }).join('') + '</div>';
    }).join('');

    return qa + (fb || '<div class="note">' + esc(S['No feedback yet.']) + '</div>');
  }

  function render(){
    qs('#who').textContent = D.speaker.full_name + (D.speaker.email ? ' \\u00B7 ' + D.speaker.email : '');
    qs('#app').innerHTML =
      todoHtml() +
      '<div class="tabs">' +
        '<button data-tab="sessions"' + (tab === 'sessions' ? ' class="on"' : '') + '>' + esc(S['My sessions']) + '</button>' +
        '<button data-tab="profile"'  + (tab === 'profile'  ? ' class="on"' : '') + '>' + esc(S['My profile']) + '</button>' +
      '</div>' +
      (tab === 'sessions' ? sessionsHtml() : profileHtml());
  }

  // One hidden <input type=file> reused by both uploaders — a picker per
  // session would be one live file input per row for no gain.
  function pick(accept, done){
    var inp = qs('#picker');
    inp.value = ''; inp.accept = accept || '';
    inp.onchange = function(){ var f = inp.files[0]; if (f) done(f); };
    inp.click();
  }

  document.addEventListener('click', function(e){
    var el = e.target.closest ? e.target.closest('[data-tab],[data-up],[data-del],[data-cr],[data-crdel],#pf-save,#pf-photo,#out') : null;
    if (!el) return;
    if (el.id === 'out') {
      return fetch('/speaker/logout', { method:'POST', credentials:'include' })
        .then(function(){ location.href = '/speaker'; });
    }
    if (el.dataset.tab) { tab = el.dataset.tab; return render(); }
    if (el.dataset.up) {
      var sid = el.dataset.up;
      return pick('', function(f){
        var fd = new FormData(); fd.append('file', f);
        showErr('');
        api('/sessions/' + encodeURIComponent(sid) + '/handouts', { method:'POST', body: fd })
          .then(load).catch(function(err){ showErr(err.message); });
      });
    }
    if (el.dataset.del) {
      if (!confirm(S['Remove this file?'])) return;
      return api('/handouts/' + encodeURIComponent(el.dataset.del), { method:'DELETE' })
        .then(load).catch(function(err){ showErr(err.message); });
    }
    if (el.dataset.cr) {
      var box = qs('#cr_' + el.dataset.cr);
      var note = box ? box.value.trim() : '';
      if (!note) return;
      el.disabled = true; showErr('');
      return api('/sessions/' + encodeURIComponent(el.dataset.cr) + '/change-request', { method:'POST', body:{ note: note } })
        .then(load).catch(function(err){ showErr(err.message); el.disabled = false; });
    }
    if (el.dataset.crdel) {
      showErr('');
      return api('/sessions/' + encodeURIComponent(el.dataset.crdel) + '/change-request', { method:'DELETE' })
        .then(load).catch(function(err){ showErr(err.message); });
    }
    if (el.id === 'pf-photo') {
      return pick('image/*', function(f){
        var fd = new FormData(); fd.append('file', f);
        showErr('');
        api('/photo', { method:'POST', body: fd }).then(load).catch(function(err){ showErr(err.message); });
      });
    }
    if (el.id === 'pf-save') {
      el.disabled = true;
      var val = function(id){ var n = qs(id); return n ? n.value : undefined; };
      var body = {
        full_name: val('#pf-name'), title: val('#pf-title'),
        organization: val('#pf-org'), bio: val('#pf-bio'),
      };
      if (D.event.arabic_enabled) {
        body.i18n = { ar: { full_name: val('#pf-name-ar'), title: val('#pf-title-ar'),
                            organization: val('#pf-org-ar'), bio: val('#pf-bio-ar') } };
      }
      showErr('');
      return api('/me', { method:'PATCH', body: body })
        .then(load).then(function(){ el.disabled = false; })
        .catch(function(err){ showErr(err.message); el.disabled = false; });
    }
  });

  // A toggle event does not bubble, so this listens in the CAPTURE phase rather than
  // binding one handler per session — the panel is fetched the first time it is
  // opened and remembered after that.
  document.addEventListener('toggle', function(e){
    var d = e.target;
    if (!d || !d.dataset || !d.dataset.fbfold || !d.open) return;
    var id = d.dataset.fbfold;
    if (FB[id]) return;
    api('/sessions/' + encodeURIComponent(id) + '/feedback').then(function(r){
      FB[id] = r;
      var body = document.querySelector('[data-fbbody="' + id + '"]');
      if (body) body.innerHTML = feedbackHtml(r);
    }).catch(function(err){
      var body = document.querySelector('[data-fbbody="' + id + '"]');
      if (body) body.innerHTML = '<div class="note">' + esc(err.message) + '</div>';
    });
  }, true);

  load().catch(function(err){ if (err.message !== 'signed out') showErr(err.message); });
})();
</script>
</body></html>`;
}
