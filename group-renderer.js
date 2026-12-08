// group-renderer.js
// The coordinator's screen, at /group?t=<qr_code> on an event subdomain.
//
// Same contract as agenda-renderer.js and seating-renderer.js: a pure function,
// branding read off the event row, client JS in a template literal, no build
// step. Phone-first for the same reason the agenda is — this gets opened in a
// taxi on the way to the venue when someone realises a name is spelt wrong.
//
// It shows one thing per person and edits three fields, and that is the whole
// screen on purpose. Status, attendee type and ticket are the organizer's, and
// a coordinator who could set them would be a way past both approval and
// payment; the API refuses them regardless (group-registration.js#updateMember)
// but a screen that offers a control the server rejects is a worse screen than
// one that never offered it.
//
// Each row carries its own ticket link. That is the coordinator's actual job
// after paying: getting nineteen people their QR when two of them never opened
// the email.

import { scriptJson } from './script-json.js';
import { t, dirFor, fontFor } from './i18n.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const escAttr = esc;

const GROUP_CSS = `
:root {
  --gp-primary: PRIMARY;
  --gp-accent:  ACCENT;
  --gp-bg:      BG;
  --gp-surface: SURFACE;
  --gp-text:    TEXT;
  --gp-muted:   color-mix(in srgb, TEXT 55%, transparent);
  --gp-line:    color-mix(in srgb, TEXT 14%, transparent);
}
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: var(--gp-bg); color: var(--gp-text); font-family: FONT;
  -webkit-text-size-adjust: 100%; }
.gp-wrap { max-width: 640px; margin: 0 auto; padding: 0 14px 44px; }

.gp-head { padding: 22px 0 14px; }
.gp-head h1 { font-size: 23px; font-weight: 800; margin: 0 0 4px; }
.gp-head p { color: var(--gp-muted); font-size: 13.5px; margin: 0; line-height: 1.5; }

.gp-card { background: var(--gp-surface); border: 1px solid var(--gp-line); border-radius: 14px;
  padding: 14px; margin-bottom: 10px; }
.gp-card.lead { border-color: var(--gp-primary); }
.gp-top { display: flex; align-items: baseline; gap: 8px; margin-bottom: 10px; }
.gp-name { font-size: 15.5px; font-weight: 700; flex: 1; min-width: 0; overflow-wrap: anywhere; }
.gp-tag { flex: 0 0 auto; font-size: 11px; font-weight: 800; border-radius: 999px; padding: 3px 9px;
  background: color-mix(in srgb, var(--gp-primary) 14%, transparent); color: var(--gp-primary); }
.gp-status { flex: 0 0 auto; font-size: 11.5px; font-weight: 700; color: var(--gp-muted); text-transform: capitalize; }
.gp-status.ok { color: var(--gp-primary); }
.gp-status.bad { color: var(--gp-accent); }

.gp-fields { display: grid; gap: 9px; }
.gp-f label { display: block; font-size: 11.5px; font-weight: 700; color: var(--gp-muted); margin-bottom: 4px; }
.gp-f input { width: 100%; font-family: inherit; font-size: 15px; color: var(--gp-text);
  background: var(--gp-bg); border: 1px solid var(--gp-line); border-radius: 10px;
  padding: 11px 12px; min-height: 44px; }
.gp-f input:focus { outline: 2px solid var(--gp-primary); outline-offset: 1px; border-color: var(--gp-primary); }
.gp-f input:disabled { opacity: .6; }

.gp-foot { display: flex; align-items: center; gap: 10px; margin-top: 11px; flex-wrap: wrap; }
.gp-save { border: 0; background: var(--gp-primary); color: #fff; font-family: inherit;
  font-size: 13.5px; font-weight: 700; border-radius: 10px; padding: 11px 18px; min-height: 44px;
  cursor: pointer; }
.gp-save:disabled { opacity: .45; cursor: default; }
.gp-ticket { font-size: 13px; font-weight: 700; text-decoration: none; color: var(--gp-primary);
  border: 1px solid var(--gp-primary); border-radius: 999px; padding: 9px 14px; min-height: 40px;
  display: inline-flex; align-items: center; }
.gp-msg { font-size: 12.5px; font-weight: 600; margin-inline-start: auto; }
.gp-msg.ok { color: var(--gp-primary); }
.gp-msg.bad { color: var(--gp-accent); }

.gp-note { text-align: center; padding: 46px 18px; }
.gp-note .gp-mark { font-size: 34px; line-height: 1; margin-bottom: 12px; }
.gp-note h2 { font-size: 18px; font-weight: 800; margin: 0 0 7px; }
.gp-note p { color: var(--gp-muted); font-size: 13.5px; margin: 0; line-height: 1.55; }
.gp-f textarea, .gp-f select { width: 100%; font-family: inherit; font-size: 15px; color: var(--gp-text);
  background: var(--gp-bg); border: 1px solid var(--gp-line); border-radius: 10px; padding: 11px 12px; min-height: 44px; }
.gp-check { display: flex; gap: 10px; align-items: flex-start; font-size: 14px; line-height: 1.45; }
.gp-check input { width: 20px; height: 20px; margin: 1px 0 0; accent-color: var(--gp-primary); flex: none; }
.gp-card h2 { font-size: 15.5px; font-weight: 800; margin: 0 0 4px; }
.gp-card .gp-sub { color: var(--gp-muted); font-size: 13px; margin: 0 0 12px; line-height: 1.5; }
.gp-tip { background: color-mix(in srgb, var(--gp-accent) 15%, transparent);
  border-radius: 12px; padding: 12px 14px; font-size: 13px; line-height: 1.5; margin-bottom: 14px; }
`;

export function renderGroupHtml({ event, members = [], is_leader = false, token = null, lang = 'en', questions = [], whatsapp_opt_in = null, can_add = false }) {
  const L = lang === 'ar' && event.arabic_enabled !== false ? 'ar' : 'en';
  const T = (s) => t(L, s);
  const font = fontFor(L, event.font_family || 'Inter');
  const gfUrl = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(font)}:wght@400;600;700;800&display=swap`;

  const css = GROUP_CSS
    .replace(/PRIMARY/g, event.primary_color || '#624185')
    .replace(/ACCENT/g, event.accent_color || '#FFA345')
    .replace(/BG/g, event.bg_color || '#ffffff')
    .replace(/SURFACE/g, event.surface_color || '#f7f7fa')
    .replace(/TEXT/g, event.text_color || '#1a1a1a')
    .replace('FONT', `'${font}', sans-serif`);

  const title = is_leader ? T('Your group') : T('Your registration');

  const page = (body, script = '') => `<!DOCTYPE html>
<html lang="${escAttr(L)}" dir="${dirFor(L)}">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
<meta name="robots" content="noindex" />
<title>${esc(title)} — ${esc(event.title || '')}</title>
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link href="${escAttr(gfUrl)}" rel="stylesheet" />
<style>${css}</style>
</head>
<body><div class="gp-wrap">
  <div class="gp-head">
    <h1>${esc(title)}</h1>
    <p>${esc(event.title || '')}</p>
  </div>${body}</div>${script}
</body>
</html>`;

  // No credential, or one that resolved to nobody. Deliberately the same
  // message either way, and deliberately not "no such registration" — that
  // would confirm which codes are real.
  if (!members.length) {
    return page(`
  <div class="gp-note">
    <div class="gp-mark" aria-hidden="true">&#128274;</div>
    <h2>${esc(T('Open this from your email'))}</h2>
    <p>${esc(T('The link in your confirmation email opens your registration. Ask the organizer to resend it if you no longer have it.'))}</p>
  </div>`);
  }

  const STR = {
    name: T('Name'), email: T('Email'), phone: T('Phone'),
    save: T('Save'), saving: T('Saving…'), saved: T('Saved'),
    ticket: T('Ticket & QR'),
    you: T('You'),
    failed: T('That did not save.'),
    // Statuses an attendee sees on their own row. Anything else falls through
    // to the raw value rather than being hidden — an unexplained blank where a
    // status should be is what generates the email to the organizer.
    confirmed: T('Confirmed'), pending: T('Pending'), waitlisted: T('Waitlisted'),
    cancelled: T('Cancelled'), rejected: T('Not accepted'),
  };

  const tip = is_leader
    ? `<div class="gp-tip">${esc(T('Everyone below is registered on your booking. Fix a name or hand a place to a different colleague — they get their own ticket at their own address.'))}</div>`
    : '';

  // The viewer's own questions (and WhatsApp choice), answered here because a
  // colleague who was booked by a coordinator never saw the form. Only the
  // simple types; anything richer is left to the app or the organizer.
  const SIMPLE = { text: 'text', email: 'email', phone: 'tel', url: 'url', number: 'number', date: 'date', textarea: 'textarea', select: 'select', radio: 'select' };
  const qs = questions.filter(q => SIMPLE[q.field_type]);
  const qInput = (q) => {
    const id = 'q_' + q.field_id, kind = SIMPLE[q.field_type];
    const req = q.required ? ' *' : '';
    const label = `<label for="${escAttr(id)}">${esc(q.label)}${req}</label>`;
    if (kind === 'textarea') return `<div class="gp-f">${label}<textarea id="${escAttr(id)}" data-q="${escAttr(q.field_id)}" rows="3">${esc(q.value || '')}</textarea></div>`;
    if (kind === 'select') {
      const opts = (Array.isArray(q.options) ? q.options : []).map(o => {
        const v = typeof o === 'object' ? o.value : o, l = typeof o === 'object' ? o.label : o;
        return `<option value="${escAttr(v)}"${String(q.value ?? '') === String(v) ? ' selected' : ''}>${esc(l)}</option>`;
      }).join('');
      return `<div class="gp-f">${label}<select id="${escAttr(id)}" data-q="${escAttr(q.field_id)}"><option value="">${esc(T('Select…'))}</option>${opts}</select></div>`;
    }
    return `<div class="gp-f">${label}<input id="${escAttr(id)}" type="${kind}" data-q="${escAttr(q.field_id)}" value="${escAttr(q.value || '')}" /></div>`;
  };
  const wa = event.whatsapp_enabled && whatsapp_opt_in !== null
    ? `<label class="gp-check"><input type="checkbox" id="gp-wa"${whatsapp_opt_in ? ' checked' : ''} /> <span>${esc(T('Send my ticket and event updates on WhatsApp'))}</span></label>` : '';
  const mine = qs.length || wa ? `<div class="gp-card" id="gp-mine">
    <h2>${esc(T('Your answers'))}</h2>
    <p class="gp-sub">${esc(T('Questions from the organizer that you can still answer or change.'))}</p>
    <div class="gp-fields">${qs.map(qInput).join('')}${wa}</div>
    <div class="gp-foot"><button type="button" class="gp-save" id="gp-mine-save" disabled>${esc(T('Save'))}</button><span class="gp-msg" id="gp-mine-msg"></span></div>
  </div>` : '';
  const mineScript = mine ? `<script>
(function(){
  var TOK = ${scriptJson(token)}, S = ${scriptJson({ save: T('Save'), saving: T('Saving…'), saved: T('Saved'), failed: T('That did not save.') })};
  var box = document.getElementById('gp-mine'), btn = document.getElementById('gp-mine-save'), msg = document.getElementById('gp-mine-msg');
  var q = TOK ? '?t=' + encodeURIComponent(TOK) : '';
  box.addEventListener('input', function(){ btn.disabled = false; msg.textContent = ''; });
  box.addEventListener('change', function(){ btn.disabled = false; msg.textContent = ''; });
  function send(path, method, body){
    return fetch('/api' + path + q, { method: method, headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify(body) })
      .then(function(r){ return r.json().then(function(d){ if (!r.ok) throw new Error(d.error || S.failed); return d; }); });
  }
  btn.addEventListener('click', function(){
    var answers = {}, any = false;
    box.querySelectorAll('[data-q]').forEach(function(el){ if (el.value !== '') { answers[el.dataset.q] = el.value; any = true; } });
    var wa = document.getElementById('gp-wa');
    btn.disabled = true; btn.textContent = S.saving; msg.textContent = '';
    (any ? send('/me/responses', 'PATCH', { answers: answers }) : Promise.resolve())
      .then(function(){ return wa ? send('/me', 'PATCH', { whatsapp_opt_in: wa.checked }) : null; })
      .then(function(){ btn.textContent = S.save; msg.className = 'gp-msg ok'; msg.textContent = S.saved; })
      .catch(function(e){ btn.disabled = false; btn.textContent = S.save; msg.className = 'gp-msg bad'; msg.textContent = e.message || S.failed; });
  });
})();
</script>` : '';

  const add = can_add ? `<div class="gp-card" id="gp-add">
    <h2>${esc(T('Add a person'))}</h2>
    <p class="gp-sub">${esc(T('They get their own ticket at their own email address.'))}</p>
    <div class="gp-fields">
      <div class="gp-f"><label for="ga-name">${esc(T('Name'))}</label><input id="ga-name" data-a="full_name" type="text" /></div>
      <div class="gp-f"><label for="ga-email">${esc(T('Email'))}</label><input id="ga-email" data-a="email" type="email" /></div>
      <div class="gp-f"><label for="ga-phone">${esc(T('Phone'))}</label><input id="ga-phone" data-a="phone" type="tel" /></div>
    </div>
    <div class="gp-foot"><button type="button" class="gp-save" id="gp-add-btn">${esc(T('Add'))}</button><span class="gp-msg" id="gp-add-msg"></span></div>
  </div>` : '';
  const addScript = add ? `<script>
(function(){
  var TOK = ${scriptJson(token)}, S = ${scriptJson({ add: T('Add'), saving: T('Saving…'), failed: T('That did not save.') })};
  var box = document.getElementById('gp-add'), btn = document.getElementById('gp-add-btn'), msg = document.getElementById('gp-add-msg');
  btn.addEventListener('click', function(){
    var body = {}; box.querySelectorAll('[data-a]').forEach(function(i){ body[i.dataset.a] = i.value.trim(); });
    btn.disabled = true; btn.textContent = S.saving; msg.textContent = '';
    fetch('/api/group' + (TOK ? '?t=' + encodeURIComponent(TOK) : ''), { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify(body) })
      .then(function(r){ return r.json().then(function(d){ if (!r.ok) throw new Error(d.error || S.failed); return d; }); })
      .then(function(){ location.reload(); })
      .catch(function(e){ btn.disabled = false; btn.textContent = S.add; msg.className = 'gp-msg bad'; msg.textContent = e.message || S.failed; });
  });
})();
</script>` : '';

  return page(`${tip}<div id="gp-root"></div>${add}${mine}`, addScript + mineScript + `
<script>
(function(){
  var MEMBERS = ${scriptJson(members)};
  var S       = ${scriptJson(STR)};
  var TOK     = ${scriptJson(token)};

  function esc(s){ return String(s==null?'':s).replace(/[&<>"]/g, function(c){ return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]; }); }
  function statusLabel(v){ return S[v] || v || ''; }
  function statusClass(v){
    if (v === 'confirmed') return 'ok';
    if (v === 'cancelled' || v === 'rejected') return 'bad';
    return '';
  }

  function field(m, key, label, type){
    var id = 'f_' + key + '_' + m.id;
    return '<div class="gp-f"><label for="' + id + '">' + esc(label) + '</label>' +
      '<input id="' + id + '" type="' + type + '" data-k="' + key + '" value="' + esc(m[key] || '') + '" />' +
    '</div>';
  }

  function card(m){
    // The ticket link is the personal ?t= link, which is the credential itself.
    // It is on this page because the person reading it paid for the seat; it is
    // not on any other list in this product for exactly that reason.
    var ticket = m.qr_code
      ? '<a class="gp-ticket" href="/agenda?t=' + encodeURIComponent(m.qr_code) + '">' + esc(S.ticket) + '</a>'
      : '';
    return '<div class="gp-card' + (m.is_leader ? ' lead' : '') + '" data-id="' + esc(m.id) + '">' +
      '<div class="gp-top">' +
        '<div class="gp-name">' + esc(m.full_name || '') + '</div>' +
        (m.is_leader ? '<span class="gp-tag">' + esc(S.you) + '</span>' : '') +
        '<span class="gp-status ' + statusClass(m.status) + '">' + esc(statusLabel(m.status)) + '</span>' +
      '</div>' +
      '<div class="gp-fields">' +
        field(m, 'full_name', S.name, 'text') +
        field(m, 'email', S.email, 'email') +
        field(m, 'phone', S.phone, 'tel') +
      '</div>' +
      '<div class="gp-foot">' +
        '<button type="button" class="gp-save" data-save disabled>' + esc(S.save) + '</button>' +
        ticket +
        '<span class="gp-msg"></span>' +
      '</div>' +
    '</div>';
  }

  var root = document.getElementById('gp-root');
  root.innerHTML = MEMBERS.map(card).join('');

  // Enable Save only once something actually changed, so the button is a
  // statement about this card rather than decoration on twenty of them.
  root.addEventListener('input', function(e){
    var card = e.target.closest('.gp-card'); if (!card) return;
    card.querySelector('[data-save]').disabled = false;
    card.querySelector('.gp-msg').textContent = '';
  });

  root.addEventListener('click', function(e){
    var btn = e.target.closest('[data-save]'); if (!btn) return;
    var card = btn.closest('.gp-card');
    var msg  = card.querySelector('.gp-msg');
    var body = {};
    card.querySelectorAll('input[data-k]').forEach(function(i){ body[i.dataset.k] = i.value; });

    btn.disabled = true; btn.textContent = S.saving; msg.textContent = '';
    fetch('/api/group/' + encodeURIComponent(card.dataset.id) + (TOK ? '?t=' + encodeURIComponent(TOK) : ''), {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify(body),
    }).then(function(r){ return r.json().then(function(d){ return { ok: r.ok, d: d }; }); })
      .then(function(res){
        btn.textContent = S.save;
        if (!res.ok) throw new Error((res.d && res.d.error) || S.failed);
        card.querySelector('.gp-name').textContent = res.d.full_name || '';
        msg.className = 'gp-msg ok'; msg.textContent = S.saved;
      })
      .catch(function(err){
        btn.disabled = false; btn.textContent = S.save;
        msg.className = 'gp-msg bad'; msg.textContent = err.message || S.failed;
      });
  });
})();
</script>`);
}
