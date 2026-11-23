// workforce-renderer.js
// Workforce Phase 2, the two staff-facing pages on an event subdomain:
//   /staff-apply   the application form, and the widget the page editor's
//                  `staff_apply` section iframes (/staff-apply?embed=1)
//   /staff?t=      a person's own inbox: briefing, shifts, broadcasts
// Same contract as jobs-renderer.js: pure functions, branding off the event
// row, labels translated here so the dictionary never ships, client JS in a
// template literal. Data comes from routes/workforce-public.js.

import { scriptJson } from './script-json.js';
import { t, dirFor, fontFor } from './i18n.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const CSS = `
:root { --w-primary: PRIMARY; --w-accent: ACCENT; --w-bg: BG; --w-surface: SURFACE; --w-text: TEXT;
  --w-muted: color-mix(in srgb, TEXT 60%, transparent); --w-line: color-mix(in srgb, TEXT 16%, transparent); }
* { box-sizing: border-box; }
html, body { margin: 0; background: var(--w-bg); color: var(--w-text); font-family: FONT; -webkit-text-size-adjust: 100%; }
.w-wrap { max-width: 640px; margin: 0 auto; padding: 0 16px 44px; }
.w-head { padding: 22px 0 10px; }
.w-head h1 { font-size: 22px; font-weight: 800; margin: 0 0 4px; }
.w-head p { color: var(--w-muted); font-size: 13.5px; margin: 0; }
.w-card { background: var(--w-surface); border: 1px solid var(--w-line); border-radius: 14px; padding: 14px; margin: 12px 0; }
.w-card h2 { font-size: 16px; margin: 0 0 8px; }
label.w-f { display: block; font-size: 13px; font-weight: 600; margin: 12px 0 4px; }
.w-in { width: 100%; font: inherit; font-size: 15px; color: var(--w-text); background: var(--w-bg);
  border: 1px solid var(--w-line); border-radius: 10px; padding: 10px 12px; min-height: 44px; }
.w-row { display: grid; grid-template-columns: 1fr; gap: 0 12px; }
@media (min-width: 560px) { .w-row { grid-template-columns: 1fr 1fr; } }
.w-check { display: flex; gap: 8px; align-items: flex-start; font-size: 13.5px; line-height: 1.5; margin: 14px 0; }
.w-check input { margin-top: 3px; width: 18px; height: 18px; }
.w-btn { border: 0; background: var(--w-primary); color: #fff; font: inherit; font-size: 15px; font-weight: 700;
  border-radius: 10px; padding: 12px 18px; min-height: 44px; cursor: pointer; }
.w-btn:disabled { opacity: .5; cursor: default; }
.w-err { color: #c0392b; font-size: 13.5px; margin-top: 8px; min-height: 1em; }
.w-note { font-size: 14px; line-height: 1.55; }
.w-muted { color: var(--w-muted); font-size: 13px; }
.w-msg { border-top: 1px solid var(--w-line); padding: 12px 0; }
.w-msg:first-of-type { border-top: 0; }
.w-msg b { display: block; font-size: 15px; }
.w-body { white-space: pre-wrap; font-size: 14px; line-height: 1.55; margin: 6px 0; }
.w-ok { font-size: 13px; font-weight: 700; }
.w-brief { font-size: 14px; line-height: 1.6; overflow-wrap: anywhere; }
.w-brief img { max-width: 100%; }
`;

function shell(event, L, title, body, script, head = '') {
  const font = fontFor(L, event.font_family || 'Inter');
  const gf = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(font)}:wght@400;600;700;800&display=swap`;
  const css = CSS.replace(/PRIMARY/g, event.primary_color || '#624185').replace(/ACCENT/g, event.accent_color || '#FFA345')
    .replace(/BG/g, event.bg_color || '#ffffff').replace(/SURFACE/g, event.surface_color || '#f7f7fa')
    .replace(/TEXT/g, event.text_color || '#1a1a1a').replace('FONT', `'${font}', sans-serif`);
  return `<!DOCTYPE html>
<html lang="${esc(L)}" dir="${dirFor(L)}">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
<meta name="robots" content="noindex" />
<title>${esc(title)} — ${esc(event.title || '')}</title>
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link href="${esc(gf)}" rel="stylesheet" />
<style>${css}</style>${head}
</head>
<body><div class="w-wrap">${body}</div>
<script>${script}</script>
</body>
</html>`;
}

const lang = (event, l) => (l === 'ar' && event.arabic_enabled !== false ? 'ar' : 'en');

// `initial` ({ open, fields }) skips the fetch: the Form Builder's preview is
// served from the dashboard host, where /api has no event.
export function renderStaffApplyHtml({ event, embed = false, preview = false, initial = null, lang: l = 'en' }) {
  const L = lang(event, l), T = (s) => t(L, s);
  const field = (k, label, type = 'text', extra = '') =>
    `<label class="w-f" for="f-${k}">${esc(T(label))}</label><input class="w-in" id="f-${k}" name="${k}" type="${type}" ${extra} />`;
  const opt = (v, label) => `<option value="${v}">${esc(T(label))}</option>`;
  const body = `
  ${embed ? '' : `<div class="w-head"><h1>${esc(T('Apply to work at this event'))}</h1><p>${esc(event.title || '')}</p></div>`}
  <div id="w-closed" class="w-card w-note" hidden>${esc(T('Applications are closed.'))}</div>
  <div id="w-done" class="w-card w-note" hidden>${esc(T('Thank you. Your application has been received.'))}</div>
  <form id="w-form" class="w-card" hidden novalidate>
    ${field('full_name', 'Full name', 'text', 'required autocomplete="name"')}
    ${field('full_name_ar', 'Name in Arabic')}
    <div class="w-row"><div>${field('phone', 'Mobile number', 'tel', 'required autocomplete="tel"')}</div>
      <div>${field('email', 'Email', 'email', 'autocomplete="email"')}</div></div>
    <div class="w-row"><div><label class="w-f" for="f-gender">${esc(T('Gender'))}</label>
      <select class="w-in" id="f-gender" name="gender"><option value=""></option>${opt('male', 'Male')}${opt('female', 'Female')}</select></div>
      <div>${field('nationality', 'Nationality (two letters, e.g. SA)', 'text', 'maxlength="2" autocomplete="off"')}</div></div>
    <div class="w-row"><div><label class="w-f" for="f-id_type">${esc(T('ID type'))}</label>
      <select class="w-in" id="f-id_type" name="id_type"><option value=""></option>${opt('national_id', 'National ID')}${opt('iqama', 'Iqama')}${opt('passport', 'Passport')}${opt('other', 'Other')}</select></div>
      <div>${field('id_number', 'ID number', 'text', 'autocomplete="off" inputmode="numeric"')}</div></div>
    ${field('languages', 'Languages (separate with ;)')}
    ${field('skills', 'Skills (separate with ;)')}
    ${field('uniform_size', 'Uniform size')}
    <div id="w-custom"></div>
    <label class="w-check"><input type="checkbox" id="f-consent" /> <span>${esc(T('I agree that the organiser stores these details, including my ID number, to manage staffing for this event.'))}</span></label>
    <button class="w-btn" id="w-send" type="submit"${preview ? ' disabled' : ''}>${esc(T('Send application'))}</button>
    <div class="w-err" id="w-err" role="alert"></div>
  </form>`;
  const S = { yes: T('Yes'), no: T('No'), optional: T('(optional)'), failed: T('Something went wrong. Try again.'), consent: T('I agree that the organiser stores these details, including my ID number, to manage staffing for this event.') };
  const script = `
(function(){
  var S = ${scriptJson(S)}, LANG = ${scriptJson(L)}, PREVIEW = ${preview ? 'true' : 'false'}, INIT = ${scriptJson(initial)};
  function esc(s){ return String(s==null?'':s).replace(/[&<>"']/g, function(c){ return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]; }); }
  function $(id){ return document.getElementById(id); }
  var fields = [];
  function input(f){
    var id = 'q-' + f.id, lab = '<label class="w-f" for="' + id + '">' + esc(f.label) + (f.required ? '' : ' ' + esc(S.optional)) + '</label>';
    var opts = f.options || [], disp = f.options_display || opts;
    if (f.kind === 'select') return lab + '<select class="w-in" id="' + id + '"><option value=""></option>' + opts.map(function(o, i){ return '<option value="' + esc(o) + '">' + esc(disp[i]) + '</option>'; }).join('') + '</select>';
    if (f.kind === 'multiselect') return lab + opts.map(function(o, i){ return '<label class="w-check"><input type="checkbox" data-multi="' + esc(f.id) + '" value="' + esc(o) + '" /> <span>' + esc(disp[i]) + '</span></label>'; }).join('');
    if (f.kind === 'boolean') return lab + '<select class="w-in" id="' + id + '"><option value=""></option><option value="true">' + esc(S.yes) + '</option><option value="false">' + esc(S.no) + '</option></select>';
    if (f.kind === 'rating') return lab + '<select class="w-in" id="' + id + '"><option value=""></option><option>1</option><option>2</option><option>3</option><option>4</option><option>5</option></select>';
    return lab + '<input class="w-in" id="' + id + '" />';
  }
  (INIT ? Promise.resolve(INIT) : fetch('/api/staff-apply/form?lang=' + LANG).then(function(r){ return r.json(); })).then(function(d){
    if (!d.open) { $('w-closed').hidden = false; return; }
    fields = d.fields || [];
    $('w-custom').innerHTML = fields.map(input).join('');
    $('w-form').hidden = false;
  }).catch(function(){ $('w-closed').hidden = false; });
  $('w-form').addEventListener('submit', function(e){
    e.preventDefault(); if (PREVIEW) return;
    var body = { consent: $('f-consent').checked, form_response: {} };
    Array.prototype.forEach.call($('w-form').querySelectorAll('[name]'), function(el){ if (el.value.trim()) body[el.name] = el.value.trim(); });
    fields.forEach(function(f){
      if (f.kind === 'multiselect') {
        body.form_response[f.id] = Array.prototype.filter.call(document.querySelectorAll('[data-multi="' + f.id + '"]'), function(c){ return c.checked; }).map(function(c){ return c.value; });
      } else { var el = $('q-' + f.id); if (el && el.value !== '') body.form_response[f.id] = el.value; }
    });
    var btn = $('w-send'); btn.disabled = true; $('w-err').textContent = '';
    fetch('/api/staff-apply?lang=' + LANG, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then(function(r){ return r.json().then(function(d){ return { ok: r.ok, d: d }; }); })
      .then(function(res){
        if (!res.ok) throw new Error((res.d && res.d.error) || S.failed);
        $('w-form').hidden = true; $('w-done').hidden = false; window.scrollTo(0, 0);
      })
      .catch(function(err){ btn.disabled = false; $('w-err').textContent = err.message || S.failed; });
  });
})();`;
  return shell(event, L, T('Apply to work at this event'), body, script);
}


// ── the staff app ─────────────────────────────────────────────
// /staff?t=…        the person's own app (the link from their messages)
// /staff/clock?z=&c= what the zone screen's QR opens: clocks them in at once
// The link token is kept on the phone (localStorage), so the QR page and an
// installed home-screen icon know who it is. Clock entries that fail for want
// of a network wait on the phone with their own time and go when it is back;
// the server accepts a zone code that was valid at that time.
const APP_CSS = `
.w-wrap { padding-bottom: 96px; }
.w-tabs { position: fixed; left: 0; right: 0; bottom: 0; display: flex; background: var(--w-surface); border-top: 1px solid var(--w-line); z-index: 20;
  padding-bottom: env(safe-area-inset-bottom); }
.w-tabs button { flex: 1; border: 0; background: none; color: var(--w-muted); font: inherit; font-size: 12px; font-weight: 700; padding: 12px 2px; min-height: 56px; cursor: pointer; }
.w-tabs button.on { color: var(--w-primary); box-shadow: inset 0 3px 0 var(--w-primary); }
.w-tabs b { display: inline-block; min-width: 18px; border-radius: 9px; background: #c0392b; color: #fff; font-size: 10.5px; padding: 1px 5px; margin-inline-start: 3px; }
.w-big { font-size: 26px; font-weight: 800; margin: 4px 0; }
.w-state { display: inline-block; border-radius: 999px; padding: 4px 10px; font-size: 12px; font-weight: 700; background: color-mix(in srgb, var(--w-primary) 18%, transparent); }
.w-state.bad { background: #c0392b; color: #fff; } .w-state.good { background: #1e7b45; color: #fff; }
.w-row2 { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 10px; }
.w-row2 .w-btn { flex: 1; }
.w-btn.ghost { background: transparent; color: var(--w-text); border: 1px solid var(--w-line); }
.w-btn.warn { background: #b4530a; }
.w-kv { display: flex; justify-content: space-between; gap: 10px; font-size: 13.5px; padding: 6px 0; border-top: 1px solid var(--w-line); }
.w-kv:first-of-type { border-top: 0; }
.w-q { margin: 12px 0; } .w-q p { margin: 0 0 6px; font-weight: 600; font-size: 14px; }
.w-sos { position: fixed; inset: 0; z-index: 50; background: #8e1b10; color: #fff; padding: 28px 20px; display: flex; flex-direction: column; gap: 14px; overflow: auto; }
.w-sos h2 { font-size: 26px; margin: 0; } .w-sos .w-body { font-size: 17px; }
.w-sos .w-btn { background: #fff; color: #8e1b10; }
.w-queue { background: color-mix(in srgb, var(--w-accent) 22%, transparent); border-radius: 10px; padding: 10px 12px; font-size: 13px; margin: 10px 0; }
textarea.w-in { min-height: 90px; }
`;

export function renderStaffAppHtml({ event, token, lang: l = 'en', clock = null }) {
  const L = lang(event, l), T = (s) => t(L, s);
  const S = {};
  for (const k of ['Today', 'Shifts', 'Inbox', 'Learn', 'Report', 'Messages', 'No messages yet.', 'Acknowledge', 'Acknowledged', 'Briefing',
    'I have read the briefing', 'Briefing read', 'Your shifts', 'No shifts yet.', 'This link is not valid', 'Your application is being reviewed.',
    'Something went wrong. Try again.', 'Clock in', 'Clock out', 'Start break', 'End break', 'Scan the code at your zone with your phone camera, or type it here.',
    'Code', 'On shift', 'On break', 'Not clocked in', 'Late', 'Done', 'Upcoming', 'Break due', 'No-show', 'Confirm', 'Confirmed',
    "I can't make it", 'Release requested', 'Why? Your supervisor will see this.', 'Worked', 'break left', 'Radio channel', 'Transport',
    'Accommodation', 'A shift needs you', 'Accept', 'Decline', 'Your tasks', 'Mark done', 'Training', 'Passed', 'Score', 'Pass mark',
    'Submit answers', 'Contract', 'Signed by', 'Type your full name', 'I agree to this contract', 'Sign', 'The contract has changed since you signed. Sign the new text.',
    'Report an incident', 'What happened', 'How serious', 'Low', 'Medium', 'High', 'Where', 'Details', 'Photo (optional)', 'Send report',
    'Report sent. Your supervisor has it.', 'Report sent and escalated to the control room.', 'Lost item', 'Medical', 'Security', 'Crowd', 'Facility', 'Other',
    'waiting to send. They go as soon as you are online.', 'You are clocked in.', 'Clocking you in…', 'Open your staff link first, from the message we sent you.',
    'EMERGENCY', 'I have read this', 'Your badge code', 'No shift today.', 'Hours', 'Next shift', 'Now', 'h']) S[k] = T(k);
  const body = `<div class="w-head"><h1 id="w-name">${esc(T('Your staff inbox'))}</h1><p>${esc(event.title || '')}</p></div>
  <div id="w-main"></div><div id="w-sos"></div>
  <nav class="w-tabs" id="w-tabs">${['today', 'shifts', 'inbox', 'learn', 'report'].map((k, i) =>
    `<button data-tab="${k}"${i ? '' : ' class="on"'}>${esc(T(k[0].toUpperCase() + k.slice(1)))}<span data-badge="${k}"></span></button>`).join('')}</nav>`;
  const head = `<link rel="manifest" href="/staff.webmanifest" /><meta name="theme-color" content="${esc(event.primary_color || '#624185')}" />
<meta name="apple-mobile-web-app-capable" content="yes" /><style>${APP_CSS}</style>`;
  const script = `
(function(){
  var S = ${scriptJson(S)}, LANG = ${scriptJson(L)}, CLOCK = ${scriptJson(clock)};
  var KEY = 'wf_t:' + location.host;
  function store(k, v){ try { if (v === undefined) return localStorage.getItem(k); if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) { return null; } }
  var TOK = ${scriptJson(String(token || ''))} || store(KEY) || '';
  if (TOK) store(KEY, TOK);
  var DEV = store('wf_dev') || (Math.random().toString(36).slice(2) + Date.now().toString(36)); store('wf_dev', DEV);
  function esc(s){ return String(s==null?'':s).replace(/[&<>"']/g, function(c){ return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]; }); }
  function $(id){ return document.getElementById(id); }
  var D = null, TAB = 'today', TICK = null;
  function when(iso, opts){ try { return new Intl.DateTimeFormat(LANG === 'ar' ? 'ar' : 'en-GB', Object.assign({ timeZone: (D && D.timezone) || undefined }, opts)).format(new Date(iso)); } catch (e) { return iso; } }
  var DAYT = { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }, HM = { hour: '2-digit', minute: '2-digit' };
  function hrs(m){ return (Math.round(m / 6) / 10) + ' ' + S.h; }
  function api(path, body){
    var opt = body instanceof FormData ? { method: 'POST', body: body } : body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Object.assign({ t: TOK }, body)) } : {};
    return fetch('/api/staff/' + path + (path.indexOf('?') < 0 ? '?' : '&') + 'lang=' + LANG + (body ? '' : '&t=' + encodeURIComponent(TOK)), opt)
      .then(function(r){ return r.json().catch(function(){ return {}; }).then(function(d){ if (!r.ok) { var e = new Error(d.error || S['Something went wrong. Try again.']); e.status = r.status; throw e; } return d; }); });
  }
  // ── offline queue of clock entries ──
  function queue(){ try { return JSON.parse(store('wf_q') || '[]'); } catch (e) { return []; } }
  function setQueue(q){ store('wf_q', q.length ? JSON.stringify(q) : null); }
  function drain(){
    var q = queue(); if (!q.length || !navigator.onLine) return Promise.resolve();
    var item = q[0];
    return api('clock', Object.assign({ offline: true }, item)).then(function(){ setQueue(queue().slice(1)); return drain(); },
      function(e){ if (e.status) { setQueue(queue().slice(1)); alert(e.message); return drain(); } });
  }
  function where(){ return new Promise(function(res){ if (!navigator.geolocation) return res({});
    navigator.geolocation.getCurrentPosition(function(p){ res({ lat: p.coords.latitude, lng: p.coords.longitude }); }, function(){ res({}); }, { timeout: 4000, maximumAge: 60000 }); }); }
  function clock(kind, extra){
    var entry = Object.assign({ kind: kind, at: new Date().toISOString(), device_id: DEV }, extra || {});
    return where().then(function(pos){
      Object.assign(entry, pos);
      return api('clock', entry).catch(function(e){
        if (e.status) throw e;
        var q = queue(); q.push(entry); setQueue(q); return { queued: true };
      });
    }).then(function(r){ return load().then(function(){ return r; }); });
  }
  // ── rendering ──
  var STATE = { upcoming: 'Upcoming', late: 'Late', missing: 'Late', on_shift: 'On shift', break_due: 'Break due', on_break: 'On break', done: 'Done', no_show: 'No-show' };
  function current(){
    var now = Date.now();
    return D.shifts.filter(function(s){ return s.open || s.on_break; })[0]
      || D.shifts.filter(function(s){ return !s.first_in && s.status !== 'no_show' && new Date(s.ends_at).getTime() > now && new Date(s.starts_at).getTime() - now < 3 * 3600 * 1000; })[0]
      || D.shifts.filter(function(s){ return s.status === 'no_show' && new Date(s.ends_at).getTime() > now; })[0];
  }
  function today(){
    var h = '', q = queue(), s = current();
    if (q.length) h += '<div class="w-queue">' + q.length + ' ' + esc(S['waiting to send. They go as soon as you are online.']) + '</div>';
    if (D.stage === 'applied' || D.stage === 'shortlisted') h += '<div class="w-card w-note">' + esc(S['Your application is being reviewed.']) + '</div>';
    D.offers.forEach(function(o){
      h += '<div class="w-card"><h2>' + esc(S['A shift needs you']) + '</h2><b>' + esc(o.role) + ' · ' + esc(o.zone) + '</b><div class="w-muted">' + esc(when(o.starts_at, DAYT)) + ' – ' + esc(when(o.ends_at, HM)) + '</div>'
        + '<div class="w-row2"><button class="w-btn" data-offer="' + esc(o.id) + '">' + esc(S.Accept) + '</button><button class="w-btn ghost" data-decline="' + esc(o.id) + '">' + esc(S.Decline) + '</button></div></div>';
    });
    if (s) {
      var bad = s.state === 'late' || s.state === 'missing' || s.state === 'break_due' || s.state === 'no_show', good = s.state === 'on_shift';
      h += '<div class="w-card"><span class="w-state' + (bad ? ' bad' : good ? ' good' : '') + '">' + esc(S[STATE[s.state]] || s.state) + '</span>'
        + '<div class="w-big">' + esc(s.role) + '</div><div class="w-muted">' + esc(s.zone) + ' · ' + esc(when(s.starts_at, DAYT)) + ' – ' + esc(when(s.ends_at, HM)) + '</div>';
      if (s.first_in) h += '<div class="w-kv"><span>' + esc(S.Worked) + '</span><b id="w-worked">' + esc(hrs(s.worked_minutes)) + '</b></div>';
      if (s.on_break) h += '<div class="w-kv"><span>' + esc(S['break left']) + '</span><b id="w-brk" data-from="' + esc(s.break_started_at) + '"></b></div>';
      if (s.radio) h += '<div class="w-kv"><span>' + esc(S['Radio channel']) + '</span><b>' + esc(s.radio) + '</b></div>';
      if (!s.first_in) {
        h += '<p class="w-muted" style="margin-top:12px;">' + esc(S['Scan the code at your zone with your phone camera, or type it here.']) + '</p>'
          + '<div class="w-row2"><input class="w-in" id="w-code" maxlength="6" autocapitalize="characters" autocomplete="off" placeholder="' + esc(S.Code) + '" style="flex:1;text-transform:uppercase;letter-spacing:3px;" />'
          + '<button class="w-btn" data-clock="in">' + esc(S['Clock in']) + '</button></div>';
      } else if (s.on_break) h += '<div class="w-row2"><button class="w-btn" data-clock="break_end">' + esc(S['End break']) + '</button></div>';
      else if (s.open) h += '<div class="w-row2"><button class="w-btn ghost" data-clock="break_start">' + esc(S['Start break']) + '</button><button class="w-btn warn" data-clock="out">' + esc(S['Clock out']) + '</button></div>';
      h += '</div>';
    } else h += '<div class="w-card w-muted">' + esc(S['No shift today.']) + '</div>';
    var open = D.tasks.filter(function(t){ return t.status === 'open'; });
    if (open.length) h += '<div class="w-card"><h2>' + esc(S['Your tasks']) + '</h2>' + open.map(function(t){
      return '<div class="w-msg"><b>' + esc(t.title) + '</b><span class="w-muted">' + esc([t.zone, t.due_at ? when(t.due_at, HM) : ''].filter(Boolean).join(' · ')) + '</span>'
        + '<div><button class="w-btn ghost" data-task="' + esc(t.id) + '" style="margin-top:6px;">' + esc(S['Mark done']) + '</button></div></div>'; }).join('') + '</div>';
    var info = [[S.Transport, D.transport], [S.Accommodation, D.accommodation], [S['Your badge code'], D.badge_ref]].filter(function(x){ return x[1]; });
    if (info.length) h += '<div class="w-card">' + info.map(function(x){ return '<div class="w-kv"><span>' + esc(x[0]) + '</span><b>' + esc(x[1]) + '</b></div>'; }).join('') + '</div>';
    return h;
  }
  function shifts(){
    var total = D.shifts.reduce(function(t, s){ return t + (s.worked_minutes || 0); }, 0);
    return '<div class="w-card"><h2>' + esc(S['Your shifts']) + '</h2>' + (D.shifts.length ? D.shifts.map(function(s){
      var act = s.status === 'no_show' ? '' : s.release_requested ? '<span class="w-ok">' + esc(S['Release requested']) + '</span>'
        : (s.confirmed ? '<span class="w-ok">&#10003; ' + esc(S.Confirmed) + '</span> ' : '<button class="w-btn" data-confirm="' + esc(s.assignment_id) + '">' + esc(S.Confirm) + '</button> ')
          + (s.first_in ? '' : '<button class="w-btn ghost" data-release="' + esc(s.assignment_id) + '">' + esc(S["I can't make it"]) + '</button>');
      return '<div class="w-msg"><b>' + esc(s.role) + ' · ' + esc(s.zone) + '</b><span class="w-muted">' + esc(when(s.starts_at, DAYT)) + ' – ' + esc(when(s.ends_at, HM))
        + (s.worked_minutes ? ' · ' + esc(S.Worked) + ' ' + esc(hrs(s.worked_minutes)) : '') + '</span><div class="w-row2">' + act + '</div></div>'; }).join('')
      + '<div class="w-kv" style="margin-top:8px;"><span>' + esc(S.Hours) + '</span><b>' + esc(hrs(total)) + '</b></div>'
      : '<p class="w-muted">' + esc(S['No shifts yet.']) + '</p>') + '</div>';
  }
  function inbox(){
    return '<div class="w-card"><h2>' + esc(S.Messages) + '</h2>' + (D.messages.length ? D.messages.map(function(m){
      return '<div class="w-msg"><b>' + (m.emergency ? '&#9888; ' : '') + esc(m.subject) + '</b><span class="w-muted">' + esc(when(m.sent_at, DAYT)) + '</span><div class="w-body">' + esc(m.body) + '</div>'
        + (m.require_ack ? (m.acked_at ? '<span class="w-ok">&#10003; ' + esc(S.Acknowledged) + '</span>' : '<button class="w-btn" data-ack="' + esc(m.id) + '">' + esc(S.Acknowledge) + '</button>') : '') + '</div>'; }).join('')
      : '<p class="w-muted">' + esc(S['No messages yet.']) + '</p>') + '</div>';
  }
  function learn(){
    var h = '';
    if (D.briefings.length) h += '<div class="w-card"><h2>' + esc(S.Briefing) + '</h2>' + D.briefings.map(function(b){ return '<h3>' + esc(b.title) + '</h3><div class="w-brief">' + b.html + '</div>'; }).join('')
      + (D.briefing_read ? '<p class="w-ok">&#10003; ' + esc(S['Briefing read']) + '</p>' : '<button class="w-btn" id="w-brief">' + esc(S['I have read the briefing']) + '</button>') + '</div>';
    D.training.forEach(function(m){
      h += '<div class="w-card"><h2>' + esc(S.Training) + ': ' + esc(m.title) + '</h2><div class="w-brief">' + m.html + '</div>';
      if (m.passed) h += '<p class="w-ok">&#10003; ' + esc(S.Passed) + ' (' + esc(m.score) + '%)</p>';
      else {
        h += '<form data-quiz="' + esc(m.id) + '">' + m.quiz.map(function(q, i){ return '<div class="w-q"><p>' + (i + 1) + '. ' + esc(q.q) + '</p>' + q.options.map(function(o, j){
          return '<label class="w-check" style="margin:4px 0;"><input type="radio" name="q' + i + '" value="' + j + '" /> <span>' + esc(o) + '</span></label>'; }).join('') + '</div>'; }).join('')
          + (m.score != null ? '<p class="w-err">' + esc(S.Score) + ' ' + esc(m.score) + '% · ' + esc(S['Pass mark']) + ' ' + esc(m.pass_mark) + '%</p>' : '')
          + '<button class="w-btn" type="submit">' + esc(S['Submit answers']) + '</button></form>';
      }
      h += '</div>';
    });
    if (D.contract) {
      var c = D.contract;
      h += '<div class="w-card"><h2>' + esc(S.Contract) + '</h2><div class="w-brief">' + c.html + '</div>'
        + (c.signed_at && !c.changed ? '<p class="w-ok">&#10003; ' + esc(S['Signed by']) + ' ' + esc(c.signed_name) + ' · ' + esc(when(c.signed_at, DAYT)) + '</p>'
          : (c.changed ? '<p class="w-err">' + esc(S['The contract has changed since you signed. Sign the new text.']) + '</p>' : '')
            + '<input class="w-in" id="w-sign-name" placeholder="' + esc(S['Type your full name']) + '" /><label class="w-check"><input type="checkbox" id="w-sign-ok" /> <span>' + esc(S['I agree to this contract']) + '</span></label>'
            + '<button class="w-btn" id="w-sign">' + esc(S.Sign) + '</button>') + '</div>';
    }
    return h || '<div class="w-card w-muted">' + esc(S['No messages yet.']) + '</div>';
  }
  function report(){
    var cats = ['Security', 'Medical', 'Crowd', 'Facility', 'Lost item', 'Other'];
    return '<form class="w-card" id="w-inc"><h2>' + esc(S['Report an incident']) + '</h2>'
      + '<label class="w-f" for="i-cat">' + esc(S['What happened']) + '</label><select class="w-in" id="i-cat" name="category">' + cats.map(function(c){ return '<option value="' + esc(c) + '">' + esc(S[c]) + '</option>'; }).join('') + '</select>'
      + '<label class="w-f" for="i-sev">' + esc(S['How serious']) + '</label><select class="w-in" id="i-sev" name="severity"><option value="low">' + esc(S.Low) + '</option><option value="medium">' + esc(S.Medium) + '</option><option value="high">' + esc(S.High) + '</option></select>'
      + '<label class="w-f" for="i-zone">' + esc(S.Where) + '</label><select class="w-in" id="i-zone" name="zone_id"><option value=""></option>' + D.zones.map(function(z){ return '<option value="' + esc(z.id) + '">' + esc(z.name) + '</option>'; }).join('') + '</select>'
      + '<label class="w-f" for="i-note">' + esc(S.Details) + '</label><textarea class="w-in" id="i-note" name="note"></textarea>'
      + '<label class="w-f" for="i-photo">' + esc(S['Photo (optional)']) + '</label><input class="w-in" id="i-photo" name="photo" type="file" accept="image/*" capture="environment" />'
      + '<button class="w-btn" type="submit" style="margin-top:12px;">' + esc(S['Send report']) + '</button><div class="w-err" id="i-err"></div></form>';
  }
  function sos(){
    var m = D.messages.filter(function(x){ return x.emergency && !x.acked_at; })[0];
    $('w-sos').innerHTML = m ? '<div class="w-sos" role="alertdialog"><h2>&#9888; ' + esc(S.EMERGENCY) + '</h2><h2>' + esc(m.subject) + '</h2><div class="w-body">' + esc(m.body) + '</div>'
      + '<button class="w-btn" data-ack="' + esc(m.id) + '">' + esc(S['I have read this']) + '</button></div>' : '';
  }
  function render(){
    $('w-main').innerHTML = { today: today, shifts: shifts, inbox: inbox, learn: learn, report: report }[TAB]();
    var unread = D.messages.filter(function(m){ return m.require_ack && !m.acked_at; }).length;
    document.querySelector('[data-badge="inbox"]').innerHTML = unread ? '<b>' + unread + '</b>' : '';
    document.querySelector('[data-badge="today"]').innerHTML = D.offers.length ? '<b>' + D.offers.length + '</b>' : '';
    sos(); tick();
  }
  function tick(){
    var el = $('w-brk'); if (!el) return;
    var left = (D.break_minutes * 60000 - (Date.now() - new Date(el.dataset.from).getTime())) / 60000;
    el.textContent = left > 0 ? Math.ceil(left) + ' min' : '0 min';
  }
  function load(){
    if (!TOK) { $('w-main').innerHTML = '<div class="w-card w-note">' + esc(S['Open your staff link first, from the message we sent you.']) + '</div>'; return Promise.resolve(); }
    return api('inbox').then(function(d){ D = d; store('wf_d', JSON.stringify(d)); $('w-name').textContent = d.name; render(); })
      .catch(function(e){
        if (!e.status) { try { D = JSON.parse(store('wf_d')); } catch (x) {} if (D) return render(); }
        $('w-main').innerHTML = '<div class="w-card w-note">' + esc(e.message || S['This link is not valid']) + '</div>';
      });
  }
  $('w-tabs').addEventListener('click', function(e){
    var b = e.target.closest('[data-tab]'); if (!b || !D) return;
    TAB = b.dataset.tab; Array.prototype.forEach.call($('w-tabs').children, function(x){ x.classList.toggle('on', x === b); }); render(); window.scrollTo(0, 0);
  });
  document.addEventListener('click', function(e){
    var b = e.target.closest('button'); if (!b || !D || b.type === 'submit') return;
    var d = b.dataset, job = null;
    if (d.clock) {
      var code = $('w-code') ? $('w-code').value.trim() : '';
      if (d.clock === 'in' && !code) { $('w-code').focus(); return; }
      job = clock(d.clock, d.clock === 'in' ? { c: code } : {});
    }
    else if (d.ack) job = api('inbox/ack', { broadcast_id: d.ack }).then(load);
    else if (d.offer) job = api('offers/' + d.offer + '/accept', {}).then(load);
    else if (d.decline) job = api('offers/' + d.decline + '/decline', {}).then(load);
    else if (d.task) job = api('tasks/' + d.task + '/done', {}).then(load);
    else if (d.confirm) job = api('shifts/confirm', { assignment_id: d.confirm }).then(load);
    else if (d.release) { var why = prompt(S['Why? Your supervisor will see this.']); if (why === null) return; job = api('shifts/release', { assignment_id: d.release, note: why }).then(load); }
    else if (b.id === 'w-brief') job = api('inbox/briefing', {}).then(load);
    else if (b.id === 'w-sign') job = api('contract', { name: $('w-sign-name').value, agree: $('w-sign-ok').checked }).then(load);
    if (!job) return;
    b.disabled = true;
    job.catch(function(err){ alert(err.message); }).then(function(){ b.disabled = false; });
  });
  document.addEventListener('submit', function(e){
    e.preventDefault();
    var f = e.target, btn = f.querySelector('[type=submit]'); btn.disabled = true;
    var job;
    if (f.dataset.quiz) {
      var answers = Array.prototype.map.call(f.querySelectorAll('.w-q'), function(q, i){ var c = f.querySelector('input[name=q' + i + ']:checked'); return c ? Number(c.value) : null; });
      job = api('training/' + f.dataset.quiz, { answers: answers }).then(load);
    } else {
      var fd = new FormData(f); fd.append('t', TOK);
      if (!fd.get('photo') || !fd.get('photo').size) fd.delete('photo');
      job = api('incidents', fd).then(function(r){ f.reset(); $('i-err').textContent = r.escalated ? S['Report sent and escalated to the control room.'] : S['Report sent. Your supervisor has it.']; });
    }
    job.catch(function(err){ alert(err.message); }).then(function(){ btn.disabled = false; });
  });
  window.addEventListener('online', function(){ drain().then(load); });
  setInterval(function(){ if (document.visibilityState === 'visible') { drain().then(load); } }, 30000);
  setInterval(tick, 15000);
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/staff-sw.js', { scope: '/staff' }).catch(function(){});
  // Opened from a zone QR: clock in straight away, then show the app.
  drain().then(function(){ return load(); }).then(function(){
    if (!CLOCK || !TOK) return;
    history.replaceState(null, '', '/staff');
    $('w-main').insertAdjacentHTML('afterbegin', '<div class="w-queue">' + esc(S['Clocking you in…']) + '</div>');
    clock('in', { z: CLOCK.z, c: CLOCK.c }).then(function(r){ if (!r || !r.queued) alert(S['You are clocked in.']); }, function(err){ alert(err.message); load(); });
  });
})();`;
  return shell(event, L, T('Your staff inbox'), body, script, head);
}

// The installable app's manifest and its service worker, per event subdomain.
export function staffManifest(event) {
  return JSON.stringify({ name: `${event.title || 'Event'} staff`, short_name: 'Staff', start_url: '/staff', scope: '/staff', display: 'standalone',
    background_color: event.bg_color || '#ffffff', theme_color: event.primary_color || '#624185' });
}
// Network first; the last good /staff page answers when there is none, so a
// phone with no signal still opens the app and queues its clock entries.
export const STAFF_SW = `const C = 'wf-staff-v1';
self.addEventListener('install', (e) => { self.skipWaiting(); });
self.addEventListener('activate', (e) => { e.waitUntil(self.clients.claim()); });
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.mode !== 'navigate' || !u.pathname.startsWith('/staff')) return;
  e.respondWith(fetch(e.request).then((r) => { if (r.ok) { const copy = r.clone(); caches.open(C).then((c) => c.put('/staff', copy)); } return r; })
    .catch(() => caches.open(C).then((c) => c.match('/staff'))));
});`;

// ── the agency portal ─────────────────────────────────────────
export function renderAgencyHtml({ event, token, lang: l = 'en' }) {
  const L = lang(event, l), T = (s) => t(L, s);
  const S = {};
  for (const k of ['Agency portal', 'Quota', 'Supplied', 'Your staff on this event', 'Upload a CSV', 'Upload', 'Template', 'This link is not valid',
    'Something went wrong. Try again.', 'added', 'Columns', 'Applied', 'Shortlisted', 'Approved', 'Onboarded', 'No one yet.',
    'People you add start as Applied; the organiser approves them.']) S[k] = T(k);
  const body = `<div class="w-head"><h1 id="a-name">${esc(T('Agency portal'))}</h1><p>${esc(event.title || '')}</p></div><div id="a-main"></div>`;
  const script = `
(function(){
  var S = ${scriptJson(S)}, LANG = ${scriptJson(L)}, TOK = ${scriptJson(String(token || ''))};
  function esc(s){ return String(s==null?'':s).replace(/[&<>"']/g, function(c){ return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]; }); }
  function $(id){ return document.getElementById(id); }
  var D;
  function load(){
    return fetch('/api/agency/portal?t=' + encodeURIComponent(TOK) + '&lang=' + LANG).then(function(r){ if (!r.ok) throw new Error(S['This link is not valid']); return r.json(); }).then(function(d){
      D = d; $('a-name').textContent = d.agency;
      $('a-main').innerHTML = '<div class="w-card"><div class="w-kv"><span>' + esc(S.Supplied) + '</span><b>' + d.staff.length + (d.quota ? ' / ' + d.quota.quota : '') + '</b></div>'
        + (d.quota && d.quota.note ? '<p class="w-muted">' + esc(d.quota.note) + '</p>' : '') + '</div>'
        + '<div class="w-card"><h2>' + esc(S['Upload a CSV']) + '</h2><p class="w-muted">' + esc(S['People you add start as Applied; the organiser approves them.']) + '</p><p class="w-muted">' + esc(S.Columns) + ': <code>' + esc(d.columns.join(', ')) + '</code></p>'
        + '<input class="w-in" type="file" id="a-file" accept=".csv,text/csv" /><div class="w-row2"><button class="w-btn ghost" id="a-tpl">' + esc(S.Template) + '</button><button class="w-btn" id="a-go">' + esc(S.Upload) + '</button></div><div class="w-err" id="a-err"></div></div>'
        + '<div class="w-card"><h2>' + esc(S['Your staff on this event']) + '</h2>' + (d.staff.length ? d.staff.map(function(s){
          return '<div class="w-kv"><span>' + esc(s.full_name) + ' <span class="w-muted">' + esc(s.phone || '') + '</span></span><b>' + esc(S[s.stage[0].toUpperCase() + s.stage.slice(1)] || s.stage) + '</b></div>'; }).join('')
          : '<p class="w-muted">' + esc(S['No one yet.']) + '</p>') + '</div>';
      $('a-tpl').onclick = function(){ var a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([d.columns.join(',') + '\\r\\n'], { type: 'text/csv' })); a.download = 'staff.csv'; a.click(); };
      $('a-go').onclick = function(){
        var f = $('a-file').files[0]; if (!f) return;
        var b = this; b.disabled = true; $('a-err').textContent = '';
        f.text().then(function(csv){ return fetch('/api/agency/staff?lang=' + LANG, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ t: TOK, csv: csv }) }); })
          .then(function(r){ return r.json().then(function(j){ if (!r.ok) throw new Error((j.error || S['Something went wrong. Try again.']) + (j.errors ? ' · ' + j.errors.map(function(x){ return x.line + ': ' + x.error; }).join(' · ') : '')); return j; }); })
          .then(function(j){ return load().then(function(){ $('a-err').textContent = j.added + ' ' + S.added; }); })
          .catch(function(e){ $('a-err').textContent = e.message; b.disabled = false; });
      };
    }).catch(function(e){ $('a-main').innerHTML = '<div class="w-card w-note">' + esc(e.message) + '</div>'; });
  }
  load();
})();`;
  return shell(event, L, T('Agency portal'), body, script, `<style>${APP_CSS}</style>`);
}

// Shared with supplier-renderer.js (the vendor portal): same page shell, same tab bar.
export { shell, APP_CSS, esc, lang as pickLang };
