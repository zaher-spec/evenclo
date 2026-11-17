// exhibitor-portal-renderer.js
// The vendor's portal shell. Data is fetched client-side from /api/exhibitor/me
// so the page itself carries no exhibitor data — a cached HTML page can't leak
// another company's booth.

import { t, dirFor, fontFor } from './i18n.js';
import { scriptJson } from './script-json.js';
import { PRIVATE_MAX_BYTES } from './private-upload.js';

// One number, from the module that enforces it — so the copy can never promise
// a size the upload will reject.
const MAX_UPLOAD_MB = Math.round(PRIVATE_MAX_BYTES / (1024 * 1024));

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Every string the client script needs, resolved server-side. Listed rather than
// scraped so a translation that goes missing is visible here, and so the
// dictionary itself never ships to the browser.
const PORTAL_STRINGS = [
  'Sign out', 'Loading…', 'Cancel', 'Save', 'Submit', 'Send', 'Add', 'Edit', 'Remove',
  'approved', 'in review', 'needs changes', 'optional', 'to do',
  'confirmed', 'awaiting payment',
  'What you have', 'Your booking for', 'Booth', 'Send transfer receipt', 'Nothing yet.', 'See it on the venue map',
  'Capture leads', 'Open lead capture',
  // The same cards at a career fair, in the words recruiters use (D.career_fair).
  'Scan candidates', 'Open the candidate scanner', 'total candidates', 'candidates scanned',
  'Scan candidate badges at your stand — see their profile and CV, rate them, set where they are in your hiring and add notes. Works on your phone, even offline.',
  'What you sell', 'Save',
  'Get paid', 'Connect', 'Connected', 'Disconnect', 'Test', 'Working', 'Test mode', 'Live',
  'Connect your own payment account and money from your products goes straight to you, it never passes through the organizer.',
  'Nothing is connected yet. Your products still show; there is just no way to pay for them.',
  'Your numbers', 'enquiries', 'badge scans', 'total leads', 'confirmed meetings',
  'Your visit boost', 'visits budgeted', 'visits added so far', 'people shown your stand',
  'Too early to say how many visits the boost added. The number appears once enough people have been shown your stand.',
  'Steering can bring about {n} extra visits to your stand at this event, so part of this budget may go unused.',
  'Who came', 'Rate a lead 4 or 5 stars and the boost looks for more people like them.',
  'Most asked about', 'Nothing yet, numbers appear as people find your stand.',
  'cost per lead', 'you paid',
  'Your products', 'Add a product', 'Name', 'SKU', 'Price', 'Photo', 'Description',
  // Career fair (095): the booth's jobs and its careers page.
  'Jobs you are hiring for', 'Add a job', 'Job title', 'Category', 'Level', 'Job type', 'City',
  'Country code', 'Salary', 'Openings', 'No jobs yet.', 'Remove this job?', 'applicants',
  'CVs left without a job in mind', 'Hidden from the board',
  'Candidates see these on the job board and apply with their profile and CV. Every applicant becomes a lead — in your lead list, your export and your CRM.',
  'Your careers page', 'Why join us', 'Benefits', 'one per line', 'Levels you hire',
  'Shown to candidates next to your jobs.', 'Show on the board', 'Any',
  'Full time', 'Part time', 'Internship', 'Contract',
  'Student', 'Fresh graduate', 'Entry level (1–3 years)', 'Experienced (3+ years)', 'Manager',
  'Listed on your stand for attendees to browse. Someone who enquires becomes a lead — in your lead list, your export and your CRM, exactly like a badge scan.',
  'No products yet.', 'Remove this product?', 'enquiries',
  // Rewards the stand offers into the organizer's points store (088).
  'Rewards you offer', 'Offer a reward', 'Cost in points', 'Limit', 'Expires', 'Terms of use',
  'Attendees spend the points they earn at this event. Offer a discount or a session and the organizer approves it before it appears.',
  'Nothing offered yet.', 'Waiting for the organizer', 'Live in the store', 'Paused',
  'Withdraw this offer?', 'Leave empty for no limit', 'taken', 'honoured',
  'Once the organizer approves it you can no longer edit it - ask them.',
  'Pick what you sell and attendees looking for it are shown your stand. This is the only thing matchmaking has to go on.',
  'The organizer has not set up any categories yet.', 'Saved',
  'meeting requests', 'leads captured', 'requirements done',
  'Meetings', 'Open my meetings',
  'Set the hours you can take meetings, approve or move the requests you get, and book other exhibitors. Your booth is the default place to meet.',
  'Scan attendee badges at your booth — rate each lead, add notes and answer the qualifying questions. Works on your phone, even offline.',
  'Your stand listing', 'Shown to attendees when they tap your booth on the floor plan.',
  'Design your stand', 'Click a piece to add it, then drag it around your booth.',
  'Turn', 'Artwork for the back wall', 'Carpet colour',
  '3D is unavailable in this browser. You can still set the artwork and carpet below.',
  'No description yet.', 'link(s)', 'No links', 'handout(s)', 'No handouts',
  'What we need from you', 'Deadlines are set by the organizer.',
  'Overdue by', 'Due in', 'days', 'Upload', 'Replace', 'Nothing outstanding.',
  'Your deadlines appear here as soon as your booking is confirmed.',
  'You can add stand staff once your booking is confirmed.',
  'Stand staff', '{used} of {total} badges used', '(no photo)', 'No staff added yet.',
  'Add staff member', "You've used all your badges. Ask the organizer if you need more.",
  'Remove this staff member?',
  'Download the template',
  'it has the trim, bleed and safe zone already marked. Design into it and your artwork will be the right size.',
  'File',
  'Up to {mb} MB. Larger print files have to go to the organizer directly — they can mark this done for you.',
  'That file is over {mb} MB. Send it to the organizer directly.',
  'Something went wrong. Try again.',
  'Your answer', 'Choose a file first.', 'Enter something first.',
  'They get a badge and can scan in at the door.', 'Full name', 'Email',
  'Edit staff badge', 'Badge photo', '(optional)',
  'This is public — attendees see it on the floor plan.', 'Logo', 'About your company',
  'Links', 'one per line: Label | https://…', 'Handouts', 'brochures attendees can download',
  'Categories', 'Cover image', 'the wide photo at the top of your card on the map', 'Photos',
  'up to 8', 'Remove all photos', 'Video link', 'YouTube or Vimeo',
  'How attendees reach you', 'Shown on your card on the map. Leave a field empty to hide it.',
  'Public email', 'Public phone', 'Website', 'Address',
  'Send your transfer receipt', 'Reference', 'Receipt', 'Amount sent', 'Transfer date',
  'Reference you quoted', 'Attach the receipt.',
  "We'll check it against our bank statement and confirm by email. Your space stays held meanwhile.",
  // Sales. The money is the booth's own, and the copy has to keep saying so —
  // a vendor's first question about a marketplace is always who holds the cash.
  'Your sales', 'Orders from attendees who bought from your catalogue. The money goes straight to your own payment account — it never passes through the organizer, so refunds happen in your gateway and you record them here.',
  'No orders yet.', 'paid', 'awaiting payment', 'refunded', 'expired', 'cancelled', 'failed',
  'orders paid', 'taken', 'awaiting', 'average order',
  'Mark as paid', 'Record a refund', 'Mark this order paid? Do it once the money is actually in your account.',
  'How much did you refund? Leave it as it is to refund the whole order.',
  'Paid by hand', 'Paid online', 'Reference',
];

// The sign-in gate's own strings. Separate from PORTAL_STRINGS because the gate
// ships to people who are NOT signed in and needs none of the portal's copy.
const GATE_STRINGS = [
  'Your email', 'Continue', 'Sign in', 'Password', '6-digit code',
  'Email me a sign-in link instead',
  'Enter your email address.',
  'Something went wrong. Try again.',
  'If that address is on a booth here, a sign-in link is on its way. It works for 30 days.',
  'We emailed you a code. It expires in a few minutes.',
  'Use the password from your booth confirmation email.',
];

function css(event, lang = 'en') {
  const primary = event.primary_color || '#6c47ff';
  const accent  = event.accent_color  || '#ffa345';
  const bg      = event.bg_color      || '#0f0a1a';
  const surface = event.surface_color || '#1a1030';
  const text    = event.text_color    || '#ffffff';
  const font    = fontFor(lang, event.font_family || 'Inter');
  return `
:root { --p:${primary}; --a:${accent}; --bg:${bg}; --s:${surface}; --t:${text};
  --muted:color-mix(in srgb,${text} 62%,transparent); --dim:color-mix(in srgb,${text} 40%,transparent);
  --line:color-mix(in srgb,${text} 14%,transparent); }
* { box-sizing:border-box; margin:0; padding:0; }
body { background:var(--bg); color:var(--t); font-family:'${font}',sans-serif; line-height:1.55; -webkit-font-smoothing:antialiased; }
.w { max-width:820px; margin:0 auto; padding:34px 18px 80px; }
.top { display:flex; align-items:center; gap:12px; margin-bottom:28px; }
.top img { max-height:38px; }
.top h1 { font-size:19px; font-weight:800; flex:1; }
.co { font-size:12.5px; color:var(--muted); }
button { font:inherit; cursor:pointer; }
.btn { background:var(--p); color:#fff; border:none; border-radius:9px; padding:10px 16px; font-size:13px; font-weight:700; }
.btn:hover { filter:brightness(1.1); }
.btn:disabled { opacity:.5; cursor:default; }
.ghost { background:none; border:1px solid var(--line); color:var(--t); border-radius:9px; padding:8px 14px; font-size:12.5px; font-weight:600; }
.card { background:var(--s); border:1px solid var(--line); border-radius:15px; padding:20px; margin-bottom:16px; }
.card h2 { font-size:15px; font-weight:800; margin-bottom:3px; }
.card .sub { font-size:12.5px; color:var(--muted); margin-bottom:14px; }
.pk { display:flex; gap:14px; align-items:flex-start; padding:13px 0; border-bottom:1px solid var(--line); }
.pk:last-child { border-bottom:none; }
.pk-main { flex:1; min-width:0; }
.pk-name { font-weight:700; font-size:14.5px; }
.pk-meta { font-size:12px; color:var(--muted); margin-top:3px; }
.pk-map { display:block; width:100%; height:220px; border:1px solid var(--border, #e0d9ec); border-radius:10px; margin-top:10px; background:#f5f3f9; }
.pk-maplink { display:inline-block; margin-top:8px; text-decoration:none; }
.chip { display:inline-block; font-size:10px; font-weight:800; text-transform:uppercase; letter-spacing:.05em; padding:2px 8px; border-radius:20px; }
.chip-ok { background:color-mix(in srgb,#2e7d5b 40%,transparent); color:#8fe3ba; }
.chip-wait { background:color-mix(in srgb,var(--a) 26%,transparent); color:var(--a); }
.chip-due { background:color-mix(in srgb,#d6335a 28%,transparent); color:#ffb3c1; }
.chip-dim { background:color-mix(in srgb,var(--t) 12%,transparent); color:var(--dim); }
.task { display:flex; gap:12px; align-items:center; padding:13px 0; border-bottom:1px solid var(--line); }
.task:last-child { border-bottom:none; }
.task-main { flex:1; min-width:0; }
.task-name { font-weight:700; font-size:14px; }
.task-spec { font-size:11.5px; color:var(--dim); margin-top:3px; line-height:1.5; }
.task-due { font-size:11.5px; color:var(--muted); margin-top:3px; }
.task-due.late { color:#ff8fa3; font-weight:700; }
.empty { color:var(--dim); font-size:13px; text-align:center; padding:22px; }
label { display:block; font-size:11.5px; font-weight:700; color:var(--muted); margin:12px 0 4px; }
input[type=text],input[type=email],input[type=password],input[type=file],input[type=date],input[type=number],textarea {
  width:100%; background:var(--bg); border:1px solid var(--line); color:var(--t); border-radius:8px; padding:10px 11px; font:inherit; font-size:13.5px; }
input:focus,textarea:focus { outline:none; border-color:var(--p); }
.row { display:flex; gap:10px; flex-wrap:wrap; } .row>div { flex:1; min-width:130px; }
.bar { height:6px; background:color-mix(in srgb,var(--t) 12%,transparent); border-radius:4px; overflow:hidden; margin:8px 0 4px; }
.bar i { display:block; height:100%; background:var(--p); transition:width .3s ease; }
.tiles { display:flex; gap:10px; flex-wrap:wrap; margin-bottom:16px; }
.tile { flex:1; min-width:104px; background:var(--s); border:1px solid var(--line); border-radius:13px; padding:14px 15px; }
.tile-due { border-color:color-mix(in srgb,var(--a) 55%,transparent); }
.tile-n { font-size:25px; font-weight:800; line-height:1.1; }
.tile-due .tile-n { color:var(--a); }
.tile-l { font-size:11px; color:var(--muted); margin-top:3px; }
.modal-bg { position:fixed; inset:0; background:rgba(0,0,0,.72); display:none; align-items:flex-start; justify-content:center; padding:30px 16px; overflow-y:auto; z-index:50; }
.modal-bg.on { display:flex; }
.modal { background:var(--s); border:1px solid var(--line); border-radius:15px; padding:22px; width:100%; max-width:500px; }
.modal h3 { font-size:17px; font-weight:800; margin-bottom:4px; }
.err { background:color-mix(in srgb,#ff4d6d 18%,transparent); border:1px solid color-mix(in srgb,#ff4d6d 40%,transparent); color:#ffd0d8; border-radius:8px; padding:9px 11px; font-size:12.5px; margin-top:12px; display:none; }
.note { font-size:11.5px; color:var(--dim); margin-top:9px; line-height:1.55; }
.gate { max-width:420px; margin:14vh auto; text-align:center; padding:0 20px; }
.gate h1 { font-size:22px; font-weight:800; margin-bottom:10px; }
.gate p { color:var(--muted); font-size:14px; line-height:1.6; }
.gate form { margin-top:22px; text-align:${lang === 'ar' ? 'right' : 'left'}; }
.gate .btn { width:100%; margin-top:14px; padding:12px; }
.gate .linkish { background:none; border:none; color:var(--p); font-size:12.5px; font-weight:700; padding:10px 0 0; text-decoration:underline; }
.gate .ok { color:#8fe3ba; font-size:12.5px; margin-top:12px; }

/* the stand editor */
.st-view { position:relative; border:1px solid var(--line); border-radius:10px; overflow:hidden; background:var(--card2); aspect-ratio:1.6; min-height:260px; margin:10px 0; }
.st-view canvas { display:block; width:100%; height:100%; touch-action:none; }
.st-msg { position:absolute; inset:0; display:flex; align-items:center; justify-content:center; text-align:center; padding:18px; color:var(--muted); font-size:12.5px; }
.st-pal { display:flex; flex-wrap:wrap; gap:6px; }
.st-pal button, .st-sel button { padding:6px 10px; font-size:12px; }
.st-sel { display:flex; align-items:center; gap:6px; flex-wrap:wrap; margin-top:10px; padding:8px; border:1px solid var(--line); border-radius:9px; }
.st-sel b { font-size:12.5px; margin-inline-end:auto; text-transform:capitalize; }
`;
}

// The way in when the emailed link is gone. It used to say "There is no
// password" and stop there — which was never true (039 gave every event a
// password/OTP mode) and left an exhibitor whose link expired with nothing to do
// but phone the organizer, who until now had no resend button either.
//
// No new server routes: this drives the same /api/exhibitor/auth/* endpoints the
// mobile app uses. They sit above resolveEvent, so they answer on the event
// subdomain too, and they set the portal cookie on success — the page just
// reloads into the portal afterwards.
export function renderExhibitorGateHtml({ event, error, lang = 'en' }) {
  const L = lang === 'ar' && event.arabic_enabled !== false ? 'ar' : 'en';
  const T = (x) => t(L, x);
  const S = {};
  for (const k of GATE_STRINGS) S[k] = T(k);
  return `<!DOCTYPE html><html lang="${esc(L)}" dir="${dirFor(L)}"><head><meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${esc(T('Exhibitor portal'))} — ${esc(event.title || '')}</title>
<style>${css(event, L)}</style>
<link rel="stylesheet" href="/portal-skin.css" /></head><body>
<div class="gate">
  ${event.logo_url ? `<img src="${esc(event.logo_url)}" alt="" style="max-height:44px;margin-bottom:18px;" />` : ''}
  <h1>${esc(T(error ? "This link didn't work" : 'Exhibitor portal'))}</h1>
  <p>${error ? esc(error) : esc(T('Sign in with the email address the organizer has for your company.'))}</p>
  <form id="f" autocomplete="on">
    <label for="em">${esc(T('Your email'))}</label>
    <input type="email" id="em" name="email" required autocomplete="username" />
    <div id="step"></div>
    <div class="err" id="e"></div>
    <div class="ok" id="okmsg" style="display:none"></div>
    <button class="btn" id="go" type="submit">${esc(T('Continue'))}</button>
    <button class="linkish" id="magic" type="button">${esc(T('Email me a sign-in link instead'))}</button>
  </form>
</div>
<script>
(function(){
  var S = ${scriptJson(S)};
  // ?to=leads is how the lead scanner sends people here mid-show; put them back
  // on the scanner rather than the portal home.
  var TO = /(^|[?&])to=leads(&|$)/.test(location.search) ? '/lead-capture.html' : '/exhibitor';
  var qs = function(s){ return document.querySelector(s); };
  var mode = null, step = 'email';
  function fail(m){ var e = qs('#e'); e.textContent = m; e.style.display = 'block'; }
  function note(m){ var o = qs('#okmsg'); o.textContent = m; o.style.display = 'block'; }
  function clear(){ qs('#e').style.display='none'; qs('#okmsg').style.display='none'; }
  function post(p, b){
    return fetch(p, { method:'POST', headers:{'Content-Type':'application/json'}, credentials:'include',
      body: JSON.stringify(b) }).then(function(r){
        return r.json().catch(function(){ return {}; }).then(function(d){
          if (!r.ok) throw new Error(d.error || S['Something went wrong. Try again.']);
          return d;
        });
      });
  }
  qs('#magic').addEventListener('click', function(){
    clear();
    var email = qs('#em').value.trim();
    if (!email) return fail(S['Enter your email address.']);
    qs('#magic').disabled = true;
    // Always answers 200, even for an address that matches nobody — so this
    // cannot be used to probe who exhibits here, and the copy must not promise
    // that an email definitely went out.
    post('/api/exhibitor/auth/request-link', { email: email }).then(function(){
      note(S['If that address is on a booth here, a sign-in link is on its way. It works for 30 days.']);
    }).catch(function(err){ fail(err.message); }).then(function(){ qs('#magic').disabled = false; });
  });
  qs('#f').addEventListener('submit', function(ev){
    ev.preventDefault(); clear();
    var email = qs('#em').value.trim();
    if (!email) return fail(S['Enter your email address.']);
    var go = qs('#go'); go.disabled = true;
    var done = function(){ go.disabled = false; };
    if (step === 'email') {
      return post('/api/exhibitor/auth/start', { email: email }).then(function(d){
        mode = d.mode;
        if (mode === 'otp') {
          return post('/api/exhibitor/auth/request-otp', { email: email }).then(function(r){
            step = 'otp';
            qs('#step').innerHTML = '<label for="code">' + S['6-digit code'] + '</label>' +
              '<input type="text" id="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" />';
            note(S['We emailed you a code. It expires in a few minutes.']);
            go.textContent = S['Sign in'];
          });
        }
        step = 'password';
        qs('#step').innerHTML = '<label for="pw">' + S['Password'] + '</label>' +
          '<input type="password" id="pw" autocomplete="current-password" />';
        note(S['Use the password from your booth confirmation email.']);
        go.textContent = S['Sign in'];
      }).then(done, function(err){ fail(err.message); done(); });
    }
    var path = step === 'otp' ? '/api/exhibitor/auth/verify-otp' : '/api/exhibitor/auth/login';
    var body = step === 'otp'
      ? { email: email, code: (qs('#code').value || '').trim() }
      : { email: email, password: qs('#pw').value || '' };
    // These set the portal cookie themselves, so there is nothing to store here.
    post(path, body).then(function(){ location.href = TO; })
      .catch(function(err){ fail(err.message); done(); });
  });
})();
</script>
</body></html>`;
}

export function renderExhibitorPortalHtml({ event, lang = 'en' }) {
  const L = lang === 'ar' && event.arabic_enabled !== false ? 'ar' : 'en';
  const T = (x) => t(L, x);
  // The whole portal body is built by client-side string concatenation, so its
  // strings are resolved here and passed over as one object. Only resolved
  // strings reach the browser, never the dictionary.
  const S = {};
  for (const k of PORTAL_STRINGS) S[k] = T(k);
  return `<!DOCTYPE html><html lang="${esc(L)}" dir="${dirFor(L)}"><head><meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${esc(T('Exhibitor portal'))} — ${esc(event.title || '')}</title>
<style>${css(event, L)}</style>
<link rel="stylesheet" href="/portal-skin.css" />
<!-- The stand editor mounts the same booth-scene.js the plan and the console
     do, and three's addons import the bare specifier "three". Declaring a map
     costs nothing until something imports; the pin must match the other hosts
     or the page loads two copies of three (test-floorplan.mjs checks). -->
<script type="importmap">
{"imports":{"three":"https://cdn.jsdelivr.net/npm/three@0.161.0/build/three.module.js","three/addons/":"https://cdn.jsdelivr.net/npm/three@0.161.0/examples/jsm/"}}
</script>
</head><body>
<div class="w">
  <div class="top">
    ${event.logo_url ? `<img src="${esc(event.logo_url)}" alt="" />` : ''}
    <h1>${esc(T('Exhibitor portal'))}</h1>
    <span class="co" id="co"></span>
    <button class="ghost" id="out">${esc(T('Sign out'))}</button>
  </div>
  <div id="app"><div class="empty">${esc(T('Loading…'))}</div></div>
</div>
<div class="modal-bg" id="mb"><div class="modal" id="m"></div></div>
<script>
(function(){
  var D = null;
  var S = ${scriptJson(S)};   // resolved UI strings for this language
  var MEETINGS_ON = ${event.meetings_enabled ? 'true' : 'false'};
  var MAX_UPLOAD_MB = ${MAX_UPLOAD_MB};
  function qs(s,r){ return (r||document).querySelector(s); }
  function esc(s){ return String(s==null?'':s).replace(/[&<>"]/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c];}); }
  function money(n){ return Number(n||0).toLocaleString(); }
  var mb = qs('#mb'), m = qs('#m');
  function open(h){ m.innerHTML = h; mb.classList.add('on'); }
  // dropStand: the editor holds a WebGL context, and a modal dismissed by
  // clicking the backdrop would otherwise leak one per open.
  function close(){ dropStand(); mb.classList.remove('on'); }
  mb.addEventListener('click', function(e){ if (e.target === mb) close(); });
  qs('#out').addEventListener('click', function(){
    fetch('/exhibitor/logout',{method:'POST',credentials:'include'}).then(function(){ location.href='/exhibitor'; });
  });

  function daysLeft(d){ return Math.ceil((new Date(d) - new Date()) / 86400000); }

  // ── the stand editor ─────────────────────────────────────
  // Drag the furniture around your own booth. The same booth-scene.js the
  // public plan and the organizer's console mount, in its one-booth mode with
  // the props draggable — so what you arrange here is literally what a visitor
  // walking the plan will see.
  var stand = null;   // { scene, cfg, pkg, sel } while the editor is open
  function dropStand(){
    if (stand && stand.scene) { try { stand.scene.dispose(); } catch(e){} }
    stand = null;
  }
  function standMsg(t){ var e = qs('#st-msg'); if (e) e.textContent = t; }

  function openStand(pkg){
    var cfg = pkg.stand_config && typeof pkg.stand_config === 'object'
      ? JSON.parse(JSON.stringify(pkg.stand_config)) : {};
    if (!Array.isArray(cfg.items)) cfg.items = [];
    open(
      '<h3>' + esc(S['Design your stand']) + ' — ' + esc(pkg.booth_code) + '</h3>' +
      '<p class="sub">' + esc(S['Click a piece to add it, then drag it around your booth.']) + '</p>' +
      '<div class="st-view" id="st-view"><div class="st-msg" id="st-msg">' + esc(S['Loading…']) + '</div></div>' +
      '<div class="st-pal" id="st-pal"></div>' +
      '<div class="st-sel" id="st-sel" hidden>' +
        '<b id="st-selname"></b>' +
        '<button class="ghost" data-act="rot">' + esc(S['Turn']) + '</button>' +
        '<button class="ghost" data-act="small">–</button>' +
        '<button class="ghost" data-act="big">+</button>' +
        '<button class="ghost" data-act="del">' + esc(S['Remove']) + '</button>' +
      '</div>' +
      '<label>' + esc(S['Artwork for the back wall']) + '</label>' +
      '<input id="st-wall" type="url" placeholder="https://…/artwork.png" value="' + esc(cfg.wall_image_url || '') + '" />' +
      '<label>' + esc(S['Carpet colour']) + '</label>' +
      '<input id="st-carpet" type="color" value="' + esc(cfg.carpet || '#efeaf6') + '" style="width:64px;padding:2px" />' +
      '<div class="row"><button class="ghost" id="st-cancel">' + esc(S['Cancel']) + '</button>' +
      '<button class="btn" id="st-save">' + esc(S['Save']) + '</button></div>');

    var booth = { id: pkg.id, code: pkg.booth_code, status: 'sold',
                  geometry: pkg.booth_geometry, stand_type: pkg.stand_type, stand_config: cfg };
    var hall = { plan_width_m: pkg.plan_width_m, plan_aspect: pkg.plan_aspect };
    stand = { cfg: cfg, pkg: pkg, sel: -1, scene: null };

    Promise.all([import('/booth-scene.js'), import('/booth-3d.js')]).then(function(mods){
      var BS = mods[0], B3 = mods[1];
      if (!stand) return;
      // The palette is the catalogue itself, so a prop added to booth-3d.js
      // shows up here without this file being touched.
      qs('#st-pal').innerHTML = Object.keys(B3.PROP_TYPES).map(function(k){
        return '<button class="ghost" data-add="' + esc(k) + '">' + esc(B3.PROP_TYPES[k].label) + '</button>';
      }).join('');
      if (!BS.canRender()) throw new Error('no webgl');
      return BS.loadThree().then(function(M){
        if (!stand) return;
        var view = qs('#st-view');
        view.innerHTML = '';
        var canvas = document.createElement('canvas');
        view.appendChild(canvas);
        stand.scene = BS.createScene(M, canvas, {
          hall: hall, booths: [booth], focus: booth, standEdit: true,
          accent: '#FFA345',
          onPickProp: function(i){ selectProp(i); },
          onStand: function(){ selectProp(stand.sel); },
        });
      });
    }).catch(function(){
      if (!stand) return;
      // No 3D: the wall artwork and carpet still save, which is most of the
      // value for an exhibitor on a locked-down machine.
      standMsg(S['3D is unavailable in this browser. You can still set the artwork and carpet below.']);
      var pal = qs('#st-pal'); if (pal) pal.innerHTML = '';
    });

    function selectProp(i){
      if (!stand) return;
      stand.sel = i;
      var it = stand.cfg.items[i];
      var box = qs('#st-sel');
      box.hidden = !it;
      if (it) qs('#st-selname').textContent = it.type;
    }

    qs('#st-pal').addEventListener('click', function(e){
      var k = e.target.getAttribute('data-add');
      if (!k || !stand) return;
      // New pieces land in the middle; standConfigParts pulls them inside if
      // the booth is too small for that.
      stand.cfg.items.push({ type: k, x: 0, z: 0, rot: 0, scale: 1 });
      if (stand.scene) stand.scene.setStand(stand.cfg);
      selectProp(stand.cfg.items.length - 1);
    });

    qs('#st-sel').addEventListener('click', function(e){
      var a = e.target.getAttribute('data-act');
      if (!a || !stand || stand.sel < 0) return;
      var it = stand.cfg.items[stand.sel];
      if (!it) return;
      if (a === 'rot') it.rot = ((it.rot || 0) + 90) % 360;
      if (a === 'big') it.scale = Math.min(2, (it.scale || 1) + 0.25);
      if (a === 'small') it.scale = Math.max(0.5, (it.scale || 1) - 0.25);
      if (a === 'del') { stand.cfg.items.splice(stand.sel, 1); stand.sel = -1; }
      if (stand.scene) stand.scene.setStand(stand.cfg);
      selectProp(stand.sel);
    });

    qs('#st-cancel').addEventListener('click', function(){ dropStand(); close(); });

    qs('#st-save').addEventListener('click', function(){
      var btn = qs('#st-save'); btn.disabled = true;
      var body = {
        items: stand.cfg.items,
        wall_image_url: qs('#st-wall').value.trim(),
        carpet: qs('#st-carpet').value,
      };
      fetch('/exhibitor/packages/' + encodeURIComponent(pkg.id) + '/stand', {
        method: 'PUT', credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }).then(function(r){ return r.json().then(function(j){ if (!r.ok) throw new Error(j.error || 'Save failed'); return j; }); })
        .then(function(saved){ pkg.stand_config = saved; dropStand(); close(); })
        .catch(function(err){ btn.disabled = false; standMsg(err.message); });
    });
  }

  function taskChip(t){
    if (t.status === 'approved') return '<span class="chip chip-ok">' + esc(S['approved']) + '</span>';
    if (t.status === 'submitted') return '<span class="chip chip-wait">' + esc(S['in review']) + '</span>';
    if (t.status === 'rejected') return '<span class="chip chip-due">' + esc(S['needs changes']) + '</span>';
    if (!t.required) return '<span class="chip chip-dim">' + esc(S['optional']) + '</span>';
    return '<span class="chip chip-due">' + esc(S['to do']) + '</span>';
  }

  function render(){
    var d = D;
    qs('#co').textContent = d.exhibitor.company_name;
    var h = '';

    // The numbers, before the cards. Pending meeting requests in particular were
    // invisible unless you opened /meetings and went looking — a booth could sit
    // on three unanswered requests for the whole show.
    var c = d.counts || {};
    var tiles = [];
    if (c.meeting_requests) tiles.push(['<a href="/meetings" style="text-decoration:none;color:inherit">' + c.meeting_requests + '</a>', S['meeting requests'], true]);
    if (d.lead_capture) tiles.push(['<a href="/lead-capture.html" style="text-decoration:none;color:inherit">' + (c.leads || 0) + '</a>', W('leads captured', 'candidates scanned'), false]);
    if (c.tasks_total) tiles.push([c.tasks_done + '/' + c.tasks_total, S['requirements done'], c.tasks_done < c.tasks_total]);
    if (tiles.length) {
      h += '<div class="tiles">' + tiles.map(function(t){
        return '<div class="tile' + (t[2] ? ' tile-due' : '') + '"><div class="tile-n">' + t[0] + '</div><div class="tile-l">' + esc(t[1]) + '</div></div>';
      }).join('') + '</div>';
      if (c.tasks_total) {
        h += '<div class="bar" style="margin:-4px 0 18px"><i style="width:' + Math.round(c.tasks_done / c.tasks_total * 100) + '%"></i></div>';
      }
    }

    h += '<div class="card"><h2>' + esc(S['What you have']) + '</h2><p class="sub">' + esc(S['Your booking for']) + ' ' + esc(d.event.title) + '</p>';
    h += d.packages.length ? d.packages.map(function(p){
      var meta = [];
      if (p.booth_code) meta.push(esc(S['Booth']) + ' <b>' + esc(p.booth_code) + '</b>' + (p.hall_name ? ' · ' + esc(p.hall_name) : ''));
      meta.push(p.acquisition === 'paid' ? esc(p.currency||'') + ' ' + money(p.charged_price) : esc(p.acquisition));
      var chip = p.status === 'confirmed' ? '<span class="chip chip-ok">' + esc(S['confirmed']) + '</span>'
               : p.status === 'awaiting_payment' ? '<span class="chip chip-wait">' + esc(S['awaiting payment']) + '</span>'
               : '<span class="chip chip-dim">' + esc(S[p.status] || p.status) + '</span>';
      var pay = '';
      if (p.status !== 'confirmed' && p.order_status === 'pending' && p.provider === 'manual_transfer') {
        pay = '<div style="margin-top:9px"><button class="ghost" data-proof="' + esc(p.id) + '">' + esc(S['Send transfer receipt']) + '</button></div>';
      }
      // Only a booth you actually hold can be dressed, which is also what the
      // server checks — the button is just the visible half of that rule.
      var stand = '';
      if (p.booth_code && p.booth_geometry) {
        stand = '<div style="margin-top:9px"><button class="ghost" data-stand="' + esc(p.id) + '">' +
                esc(S['Design your stand']) + '</button></div>';
      }
      // Where the stand is, on the venue map visitors use: its single-stand view
      // (/floorplan?booth=), and the whole map opened on it once the plan is
      // public. Each only behind the gate /floorplan itself applies.
      var where = '';
      var ev = d.event || {};
      if (p.booth_id && p.booth_geometry && (ev.floorplan_public || ev.floorplan_in_apply)) {
        where = '<iframe class="pk-map" src="/floorplan?booth=' + encodeURIComponent(p.booth_id) + (ev.floorplan_public ? '' : '&pick=any') + '&embed=1&lang=' + document.documentElement.lang +
                '" title="' + esc(S['Booth']) + ' ' + esc(p.booth_code) + '" loading="lazy"></iframe>' +
                (ev.floorplan_public ? '<a class="ghost pk-maplink" href="/floorplan?to=' + encodeURIComponent('booth:' + p.booth_id) + '&lang=' + document.documentElement.lang +
                  '" target="_blank" rel="noopener">' + esc(S['See it on the venue map']) + ' →</a>' : '');
      }
      return '<div class="pk"><div class="pk-main"><div class="pk-name">' + esc(p.name) + ' ' + chip + '</div>' +
             '<div class="pk-meta">' + meta.join(' · ') + '</div>' + pay + stand + where + '</div></div>';
    }).join('') : '<div class="empty">' + esc(S['Nothing yet.']) + '</div>';
    h += '</div>';

    // The door to lead capture. Without this the scanner is unreachable from the
    // portal — an exhibitor would have to be told the URL out of band. Gated the
    // way MEETINGS_ON gates meetings: when the organizer has capture switched off
    // the link only leads to "Lead capture is turned off for this event."
    if (d.lead_capture) {
      h += '<div class="card"><h2>' + esc(W('Capture leads', 'Scan candidates')) + '</h2>' +
           '<p class="sub">' + esc(W('Scan attendee badges at your booth — rate each lead, add notes and answer the qualifying questions. Works on your phone, even offline.',
                                    'Scan candidate badges at your stand — see their profile and CV, rate them, set where they are in your hiring and add notes. Works on your phone, even offline.')) + '</p>' +
           '<a class="btn" href="/lead-capture.html" style="display:inline-block;text-decoration:none">' + esc(W('Open lead capture', 'Open the candidate scanner')) + ' →</a></div>';
    }

    // The catalogue. Deliberately below the listing and above requirements:
    // this is the part of the portal a vendor comes back to during the show.
    h += '<div class="card"><h2>' + esc(S['Your products']) + '</h2>' +
         '<p class="sub">' + esc(S['Listed on your stand for attendees to browse. Someone who enquires becomes a lead — in your lead list, your export and your CRM, exactly like a badge scan.']) + '</p>' +
         '<div id="prod-list"><div class="empty">' + esc(S['Loading…']) + '</div></div>' +
         '<button class="ghost" id="prod-add" style="margin-top:10px">' + esc(S['Add a product']) + '</button></div>';

    // Jobs, at a career fair only. Above the rewards for the same reason the
    // catalogue is: it is what a recruiter comes back to during the fair.
    if (d.career_fair) {
      h += '<div class="card"><h2>' + esc(S['Jobs you are hiring for']) + '</h2>' +
           '<p class="sub">' + esc(S['Candidates see these on the job board and apply with their profile and CV. Every applicant becomes a lead — in your lead list, your export and your CRM.']) + '</p>' +
           '<div id="job-list"><div class="empty">' + esc(S['Loading…']) + '</div></div>' +
           '<div style="display:flex;gap:8px;margin-top:10px">' +
             '<button class="ghost" id="job-add">' + esc(S['Add a job']) + '</button>' +
             '<button class="ghost" id="careers-edit">' + esc(S['Your careers page']) + '</button></div></div>';
    }

    // Rewards, straight after the catalogue: both are "what I put in front of
    // attendees", and a vendor who has just added a product is the one who
    // thinks of offering a discount for points.
    h += '<div class="card"><h2>' + esc(S['Rewards you offer']) + '</h2>' +
         '<p class="sub">' + esc(S['Attendees spend the points they earn at this event. Offer a discount or a session and the organizer approves it before it appears.']) + '</p>' +
         '<div id="perk-list"><div class="empty">' + esc(S['Loading…']) + '</div></div>' +
         '<button class="ghost" id="perk-add" style="margin-top:10px">' + esc(S['Offer a reward']) + '</button></div>';

    // Their own numbers, above the catalogue on purpose: an exhibitor opens
    // this page during the show to find out whether it is working, not to add
    // another product.
    h += '<div class="card"><h2>' + esc(S['Your numbers']) + '</h2>' +
         '<div class="tiles" id="rep-tiles"></div><div id="rep-products"></div></div>';
    // Only drawn when the stand bought a visit boost.
    h += '<div class="card" id="boost-card" hidden><h2>' + esc(S['Your visit boost']) + '</h2>' +
         '<div class="tiles" id="boost-tiles"></div><div id="boost-more"></div>' +
         '<p class="sub" style="margin-top:10px">' + esc(S['Rate a lead 4 or 5 stars and the boost looks for more people like them.']) + '</p></div>';

    // Sales sit between the catalogue and the gateway, which is the order a
    // vendor actually thinks in: what I sell, what sold, how I get paid.
    h += '<div class="card"><h2>' + esc(S['Your sales']) + '</h2>' +
         '<p class="sub">' + esc(S['Orders from attendees who bought from your catalogue. The money goes straight to your own payment account — it never passes through the organizer, so refunds happen in your gateway and you record them here.']) + '</p>' +
         '<div class="tiles" id="sales-tiles"></div>' +
         '<div id="order-list"><div class="empty">' + esc(S['Loading…']) + '</div></div></div>';

    h += '<div class="card"><h2>' + esc(S['Get paid']) + '</h2>' +
         '<p class="sub">' + esc(S['Connect your own payment account and money from your products goes straight to you, it never passes through the organizer.']) + '</p>' +
         '<div id="pay-list"></div></div>';

    // What this booth sells. It is the only input matchmaking has for the
    // buyer↔seller side, so it says so — an exhibitor who skips this is simply
    // never recommended to anybody.
    if (d.networking) {
      var picked = {};
      (d.interests || []).forEach(function(i){ picked[i] = true; });
      h += '<div class="card"><h2>' + esc(S['What you sell']) + '</h2>' +
           '<p class="sub">' + esc(S['Pick what you sell and attendees looking for it are shown your stand. This is the only thing matchmaking has to go on.']) + '</p>' +
           ((d.interest_catalogue || []).length
             ? '<div class="st-pal" id="int-list">' + d.interest_catalogue.map(function(i){
                 return '<button class="ghost' + (picked[i.id] ? ' on' : '') + '" data-int="' + esc(i.id) + '"' +
                        (picked[i.id] ? ' style="border-color:var(--p);color:var(--p)"' : '') + '>' + esc(i.label) + '</button>';
               }).join('') + '</div>' +
               '<button class="btn" id="int-save" style="margin-top:12px">' + esc(S['Save']) + '</button>'
             : '<div class="empty">' + esc(S['The organizer has not set up any categories yet.']) + '</div>') +
           '</div>';
    }

    // Meetings, when the organizer runs them. A link rather than an embedded
    // copy: /meetings is the same screen the exhibitor app shows, and the
    // portal session cookie already signs them into it.
    if (MEETINGS_ON) {
      h += '<div class="card"><h2>' + esc(S['Meetings']) + '</h2>' +
           '<p class="sub">' + esc(S['Set the hours you can take meetings, approve or move the requests you get, and book other exhibitors. Your booth is the default place to meet.']) + '</p>' +
           '<a class="btn" href="/meetings" style="display:inline-block;text-decoration:none">' + esc(S['Open my meetings']) + ' →</a></div>';
    }

    // What attendees see when they tap this stand on the floor plan. Edited
    // here, live immediately — the organizer can override it if it's off-brand.
    var x = d.exhibitor;
    h += '<div class="card"><h2>' + esc(S['Your stand listing']) + '</h2>' +
         '<p class="sub">' + esc(S['Shown to attendees when they tap your booth on the floor plan.']) + '</p>' +
         '<div class="task"><div class="task-main">' +
           (x.logo_url ? '<img src="' + esc(x.logo_url) + '" style="max-width:96px;max-height:56px;object-fit:contain;display:block;margin-bottom:8px" />' : '') +
           '<div class="task-spec">' + (x.description ? esc(x.description) : esc(S['No description yet.'])) + '</div>' +
           '<div class="task-spec">' + (x.links.length ? x.links.length + ' ' + esc(S['link(s)']) : esc(S['No links'])) + ' · ' +
             (x.handouts.length ? x.handouts.length + ' ' + esc(S['handout(s)']) : esc(S['No handouts'])) + '</div>' +
         '</div><button class="ghost" id="editprofile">' + esc(S['Edit']) + '</button></div></div>';

    // These two cards used to be hidden outright until a package was confirmed,
    // which hid the deadlines from exactly the exhibitor who still had time to
    // meet them — and said nothing about why the page looked half empty. Show
    // them always; when the booking isn't through yet, say so.
    var confirmed = d.packages.some(function(p){ return p.status === 'confirmed'; });

    h += '<div class="card"><h2>' + esc(S['What we need from you']) + '</h2><p class="sub">' + esc(S['Deadlines are set by the organizer.']) + '</p>';
    if (!confirmed) {
      h += '<div class="empty">' + esc(S['Your deadlines appear here as soon as your booking is confirmed.']) + '</div></div>';
    } else {
      h += d.tasks.length ? d.tasks.map(function(t){
        var due = '';
        if (t.due_at) {
          var n = daysLeft(t.due_at);
          due = '<div class="task-due' + (n < 0 ? ' late' : '') + '">' + esc(n < 0 ? S['Overdue by'] + ' ' + Math.abs(n) + ' ' + S['days'] : S['Due in'] + ' ' + n + ' ' + S['days']) + '</div>';
        }
        var last = t.submissions && t.submissions[0];
        var note = last && last.status === 'rejected' && last.reviewer_note
          ? '<div class="task-due late">' + esc(last.reviewer_note) + '</div>' : '';
        return '<div class="task"><div class="task-main"><div class="task-name">' + esc(S[t.label] || t.label) + ' ' + taskChip(t) + '</div>' +
               (t.spec_summary ? '<div class="task-spec">' + esc(t.spec_summary) + '</div>' : '') + due + note +
               '</div><button class="ghost" data-task="' + esc(t.requirement_key) + '">' +
               esc(t.status === 'pending' ? S['Upload'] : S['Replace']) + '</button></div>';
      }).join('') : '<div class="empty">' + esc(S['Nothing outstanding.']) + '</div>';
      h += '</div>';
    }

    var b = d.badges;
    h += '<div class="card"><h2>' + esc(S['Stand staff']) + '</h2>';
    if (!confirmed) {
      h += '<div class="empty">' + esc(S['You can add stand staff once your booking is confirmed.']) + '</div></div>';
    } else {
      h += '<p class="sub">' + esc(S['{used} of {total} badges used'].replace('{used}', b.used).replace('{total}', b.allowance)) + '</p>' +
           '<div class="bar"><i style="width:' + (b.allowance ? Math.min(100, b.used/b.allowance*100) : 0) + '%"></i></div>' +
           (b.staff.length ? b.staff.map(function(s){
             return '<div class="task"><div class="task-main"><div class="task-name">' + esc(s.full_name) +
                    (s.photo_url ? '' : ' <span class="note" style="font-weight:400">' + esc(S['(no photo)']) + '</span>') + '</div>' +
                    '<div class="task-spec">' + esc(s.email) + '</div></div>' +
                    '<button class="ghost" data-editstaff="' + esc(s.id) + '">' + esc(S['Edit']) + '</button>' +
                    '<button class="ghost" data-rmstaff="' + esc(s.id) + '">' + esc(S['Remove']) + '</button></div>';
           }).join('') : '<div class="empty">' + esc(S['No staff added yet.']) + '</div>') +
           (b.used < b.allowance ? '<button class="btn" id="addstaff" style="margin-top:12px">' + esc(S['Add staff member']) + '</button>'
                                 : '<p class="note">' + esc(S["You've used all your badges. Ask the organizer if you need more."]) + '</p>') +
           '</div>';
    }
    qs('#app').innerHTML = h;
  }

  // 401 is the only status this used to look at. Anything else -- a 500, a 404 --
  // was parsed as JSON and handed to render(), which reads d.exhibitor.company_name
  // and threw on undefined: a blank portal, the real reason only in the console,
  // and an exhibitor who has just followed a sign-in link from their email with
  // nothing to tell the organizer. Every other fetch in this file already checks
  // r.ok; this was the one that did not, and it is the one that paints the page.
  function load(){
    return fetch('/api/exhibitor/me',{credentials:'include'})
      .then(function(r){
        if (r.status === 401) { location.href = '/exhibitor'; throw new Error('signed out'); }
        return r.json().catch(function(){ return {}; }).then(function(d){
          if (!r.ok) throw new Error(d.error || S['Something went wrong. Try again.']);
          return d;
        });
      })
      .then(function(d){ D = d; render(); return Promise.all([loadProducts(), loadPayments(), loadReport(), loadOrders(), loadPerks(), loadJobs()]); });
  }

  // The portal cannot render without /me, so a failure is the whole screen. Say
  // so where the vendor is looking rather than in a console they will never open.
  function loadFailed(err){
    if (err && err.message === 'signed out') return;
    qs('#app').innerHTML = '<div class="empty">' + esc(err && err.message
      ? err.message : S['Something went wrong. Try again.']) + '</div>';
  }

  // ── the catalogue ────────────────────────────────────────
  // Fetched separately from /exhibitor/me: it changes far more often than the
  // rest of the portal, and a vendor adding six products should not re-run the
  // requirement materialisation six times.
  var PRODUCTS = [];
  // A lead at a trade show is a candidate at a career fair: same rows, other word.
  function W(lead, candidate){ return S[D && D.career_fair ? candidate : lead]; }
  function jreq(url, opts){
    opts = opts || {};
    return fetch(url, {
      method: opts.method || 'GET', credentials: 'include',
      headers: opts.body ? { 'Content-Type': 'application/json' } : undefined,
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    }).then(function(r){
      return r.json().catch(function(){ return {}; }).then(function(d){
        if (!r.ok) throw new Error(d.error || S['Something went wrong. Try again.']);
        return d;
      });
    });
  }
  function loadProducts(){
    if (!qs('#prod-list')) return Promise.resolve();
    return jreq('/api/exhibitor/products').then(function(d){ PRODUCTS = d.products || []; renderProducts(); })
      .catch(function(){ /* the card simply stays empty */ });
  }
  // ---- the numbers ----------------------------------------
  function renderReport(r){
    var el = qs('#rep-tiles');
    if (!el) return;
    var t = r.totals;
    var tile = function(n, label, due){
      return '<div class="tile' + (due ? ' tile-due' : '') + '"><div class="tile-n">' + n +
             '</div><div class="tile-l">' + esc(label) + '</div></div>';
    };
    el.innerHTML =
      tile(t.enquiries, S['enquiries'], t.enquiries > 0) +
      tile(t.scans, S['badge scans']) +
      tile(t.leads, W('total leads', 'total candidates')) +
      tile(t.meetings_confirmed, S['confirmed meetings']) +
      // Only shown once there is something to divide. A stand that paid nothing
      // has no cost per lead, and one with no leads yet has not got one *yet* —
      // printing 0 would read as "free leads", which is the opposite.
      (r.cost_per_lead != null
        ? tile((r.currency || '') + ' ' + money(r.cost_per_lead), S['cost per lead'])
        : '') +
      (r.spend ? tile((r.currency || '') + ' ' + money(r.spend), S['you paid']) : '');
    var top = (r.products || []).filter(function(p){ return p.enquiries > 0; }).slice(0, 5);
    qs('#rep-products').innerHTML = top.length
      ? '<div class="task-spec" style="margin-top:14px">' + esc(S['Most asked about']) + '</div>' +
        top.map(function(p){
          return '<div class="task"><div class="task-main"><div class="task-name">' + esc(p.name) + '</div></div>' +
                 '<span class="chip chip-wait">' + p.enquiries + '</span></div>';
        }).join('')
      : '<div class="note">' + esc(S['Nothing yet, numbers appear as people find your stand.']) + '</div>';
  }

  // ---- the visit boost ------------------------------------
  // "Added" is the difference against attendees who were held out, times the
  // people shown — and only once both groups are big enough to say.
  function renderBoost(d){
    var b = (d.boosts || [])[0], card = qs('#boost-card');
    if (!b || !card) return;
    card.hidden = false;
    var tile = function(n, label){ return '<div class="tile"><div class="tile-n">' + n + '</div><div class="tile-l">' + esc(label) + '</div></div>'; };
    qs('#boost-tiles').innerHTML = tile(b.budget, S['visits budgeted']) + tile(b.shown, S['people shown your stand']) +
      (b.incremental != null ? tile(b.incremental, S['visits added so far']) : '');
    var mix = (b.audience && b.audience.by_type || []).map(function(x){ return esc(x.label) + ' ' + x.n; }).join(' · ');
    qs('#boost-more').innerHTML = (b.budget > b.reach ? '<div class="note">' + esc(S['Steering can bring about {n} extra visits to your stand at this event, so part of this budget may go unused.'].replace('{n}', b.reach)) + '</div>' : '') +
      (b.incremental == null ? '<div class="note">' + esc(S['Too early to say how many visits the boost added. The number appears once enough people have been shown your stand.']) + '</div>' : '') +
      (mix ? '<div class="task-spec" style="margin-top:12px">' + esc(S['Who came']) + '</div><div class="note">' + mix + '</div>' : '');
  }

  // ---- sales ----------------------------------------------
  // Two calls rather than one: the tiles come from the same salesReport() the
  // organizer reads, so a vendor and the organizer can never be shown different
  // totals, and the list is the vendor's own working view.
  var ORDERS = [];
  function loadOrders(){
    if (!qs('#order-list')) return Promise.resolve();
    return Promise.all([
      jreq('/api/exhibitor/orders').then(function(d){ ORDERS = d.orders || []; }),
      jreq('/api/exhibitor/sales-report').then(renderSales).catch(function(){}),
    ]).then(renderOrders).catch(function(){ qs('#order-list').innerHTML = ''; });
  }
  function renderSales(r){
    var el = qs('#sales-tiles');
    if (!el) return;
    var cur = r.currency || '';
    var tile = function(n, label, due){
      return '<div class="tile' + (due ? ' tile-due' : '') + '"><div class="tile-n">' + n +
             '</div><div class="tile-l">' + esc(label) + '</div></div>';
    };
    el.innerHTML =
      tile(r.paid_orders, S['orders paid']) +
      tile(cur + ' ' + money(r.revenue), S['taken']) +
      // Highlighted only when there is something to chase.
      tile(r.pending_orders, S['awaiting'], r.pending_orders > 0) +
      (r.average_order_value != null ? tile(cur + ' ' + money(r.average_order_value), S['average order']) : '');
  }
  function renderOrders(){
    var el = qs('#order-list');
    if (!el) return;
    if (!ORDERS.length) { el.innerHTML = '<div class="empty">' + esc(S['No orders yet.']) + '</div>'; return; }
    el.innerHTML = ORDERS.map(function(o){
      var chip = o.status === 'paid' ? 'chip-ok' : (o.status === 'pending' ? 'chip-wait' : 'chip-off');
      var lines = (o.items || []).map(function(i){
        return esc(i.quantity + ' × ' + i.product_name);
      }).join(', ');
      // Only a pending order can be marked paid, and only a paid one refunded —
      // the server enforces it, but offering a button that always 409s is worse
      // than not offering it.
      var actions = '';
      if (o.status === 'pending') {
        actions += '<button class="ghost" data-paid="' + esc(o.id) + '">' + esc(S['Mark as paid']) + '</button>';
      } else if (o.status === 'paid') {
        actions += '<button class="ghost" data-refund="' + esc(o.id) + '">' + esc(S['Record a refund']) + '</button>';
      }
      return '<div class="task"><div class="task-main">' +
        '<div class="task-name">' + esc(o.buyer_name || o.buyer_email || '') + ' · ' +
          esc(o.currency || '') + ' ' + money(o.total) + '</div>' +
        '<div class="task-spec">' + esc(S['Reference']) + ' ' + esc(o.reference) +
          (lines ? ' — ' + lines : '') +
          (o.settled_by === 'manual' ? ' · ' + esc(S['Paid by hand']) : '') +
          (o.settled_by === 'gateway' ? ' · ' + esc(S['Paid online']) : '') + '</div>' +
        '</div><span class="chip ' + chip + '">' + esc(S[o.status] || o.status) + '</span>' +
        actions + '</div>';
    }).join('');
  }
  // Delegated, because the list is redrawn after every action.
  document.addEventListener('click', function(ev){
    var paid = ev.target && ev.target.getAttribute && ev.target.getAttribute('data-paid');
    var ref  = ev.target && ev.target.getAttribute && ev.target.getAttribute('data-refund');
    if (paid) {
      if (!confirm(S['Mark this order paid? Do it once the money is actually in your account.'])) return;
      jreq('/api/exhibitor/orders/' + paid + '/mark-paid', { method: 'POST', body: {} })
        .then(loadOrders).catch(function(e){ alert(e.message); });
    } else if (ref) {
      var amount = prompt(S['How much did you refund? Leave it as it is to refund the whole order.'], '');
      if (amount === null) return;
      jreq('/api/exhibitor/orders/' + ref + '/record-refund',
        { method: 'POST', body: { amount: amount === '' ? null : amount } })
        .then(loadOrders).catch(function(e){ alert(e.message); });
    }
  });

  // ---- getting paid ---------------------------------------
  // The money never touches the organizer: these are the booth's own gateway
  // credentials, encrypted with the same key and read by the same adapters as
  // the organizer's, but owned by this row and nobody else's.
  var PAY = {};
  function renderPayments(d){
    var el = qs('#pay-list');
    if (!el) return;
    var connected = d.connected || [];
    var rows = connected.map(function(c){
      return '<div class="task"><div class="task-main">' +
        '<div class="task-name">' + esc(c.label || c.provider) +
          ' <span class="chip chip-ok">' + esc(S['Connected']) + '</span>' +
          (c.mode === 'test' ? ' <span class="chip chip-dim">' + esc(S['Test mode']) + '</span>' : '') + '</div>' +
        '<div class="task-spec">' + Object.keys(c.masked || {}).map(function(k){
          return esc(k) + ': ' + esc(c.masked[k]);
        }).join(' · ') + '</div></div>' +
        '<button class="ghost" data-pay-test="' + esc(c.id) + '">' + esc(S['Test']) + '</button>' +
        '<button class="ghost" data-pay-del="' + esc(c.id) + '">' + esc(S['Disconnect']) + '</button></div>';
    }).join('');

    var have = {};
    connected.forEach(function(c){ have[c.provider] = true; });
    var offers = (d.catalogue || []).filter(function(p){ return p.implemented && !have[p.provider]; });

    el.innerHTML = (rows || '<div class="empty">' + esc(S['Nothing is connected yet. Your products still show; there is just no way to pay for them.']) + '</div>') +
      (offers.length ? '<div class="st-pal" style="margin-top:12px">' + offers.map(function(p){
        return '<button class="ghost" data-pay-add="' + esc(p.provider) + '">' + esc(S['Connect']) + ' ' + esc(p.label) + '</button>';
      }).join('') + '</div>' : '');
  }

  function paymentModal(provider){
    var def = (PAY.catalogue || []).filter(function(p){ return p.provider === provider; })[0];
    if (!def) return;
    open('<h3>' + esc(S['Connect']) + ' ' + esc(def.label) + '</h3>' +
      '<p class="note" style="margin-top:0">' + esc(S['Connect your own payment account and money from your products goes straight to you, it never passes through the organizer.']) + '</p>' +
      def.fields.map(function(f){
        return '<label>' + esc(f.label) + (f.required ? ' *' : '') + '</label>' +
               '<input type="' + (f.secret ? 'password' : 'text') + '" id="pf_' + esc(f.key) + '" />' +
               (f.hint ? '<div class="note">' + esc(f.hint) + '</div>' : '');
      }).join('') +
      '<label>' + esc(S['Test mode']) + '</label>' +
      '<select id="pf-mode"><option value="live">' + esc(S['Live']) + '</option>' +
        '<option value="test">' + esc(S['Test mode']) + '</option></select>' +
      '<div class="err" id="pf-err"></div>' +
      '<div style="display:flex;gap:8px;margin-top:16px">' +
        '<button class="ghost" id="pf-cancel">' + esc(S['Cancel']) + '</button>' +
        '<button class="btn" id="pf-save">' + esc(S['Save']) + '</button></div>');
    qs('#pf-cancel').addEventListener('click', close);
    qs('#pf-save').addEventListener('click', function(){
      var creds = {};
      def.fields.forEach(function(f){ var n = qs('#pf_' + f.key); creds[f.key] = n ? n.value : ''; });
      var btn = qs('#pf-save'); btn.disabled = true;
      jreq('/api/exhibitor/payments', { method:'POST', body: {
        provider: provider, mode: qs('#pf-mode').value, credentials: creds,
      }}).then(function(){ close(); return loadPayments(); })
        .catch(function(e){
          btn.disabled = false;
          var box = qs('#pf-err'); box.textContent = e.message; box.style.display = 'block';
        });
    });
  }

  function loadPayments(){
    if (!qs('#pay-list')) return Promise.resolve();
    return jreq('/api/exhibitor/payments').then(function(d){ PAY = d; renderPayments(d); })
      .catch(function(){ /* the card stays quiet rather than shouting */ });
  }
  function loadReport(){
    if (!qs('#rep-tiles')) return Promise.resolve();
    jreq('/api/exhibitor/boost').then(renderBoost).catch(function(){});
    return jreq('/api/exhibitor/report').then(renderReport).catch(function(){});
  }

  function renderProducts(){
    var el = qs('#prod-list');
    if (!el) return;
    if (!PRODUCTS.length) { el.innerHTML = '<div class="empty">' + esc(S['No products yet.']) + '</div>'; return; }
    el.innerHTML = PRODUCTS.map(function(p){
      return '<div class="task">' +
        (p.image_url ? '<img src="' + esc(p.image_url) + '" style="width:44px;height:44px;border-radius:8px;object-fit:cover" />' : '') +
        '<div class="task-main"><div class="task-name">' + esc(p.name) +
          (p.active ? '' : ' <span class="chip chip-dim">' + esc(S['optional']) + '</span>') + '</div>' +
          '<div class="task-spec">' +
            [p.sku, p.price != null ? (p.currency || '') + ' ' + money(p.price) : null]
              .filter(Boolean).map(esc).join(' · ') + '</div></div>' +
        '<button class="ghost" data-prod-edit="' + esc(p.id) + '">' + esc(S['Edit']) + '</button>' +
        '<button class="ghost" data-prod-del="' + esc(p.id) + '">' + esc(S['Remove']) + '</button>' +
      '</div>';
    }).join('');
  }
  // -- jobs (career fair) -------------------------------------------------
  var JOBS = null;
  function loadJobs(){
    if (!qs('#job-list')) return Promise.resolve();
    return jreq('/api/exhibitor/vacancies').then(function(d){ JOBS = d; renderJobs(); })
      .catch(function(){ var el = qs('#job-list'); if (el) el.innerHTML = ''; });
  }
  function label(map, k){ return k && map[k] ? (S[map[k]] || map[k]) : ''; }
  function renderJobs(){
    var el = qs('#job-list');
    if (!el || !JOBS) return;
    var list = JOBS.vacancies || [];
    var cats = {}; (JOBS.interests || []).forEach(function(i){ cats[i.id] = i.label; });
    el.innerHTML = (list.length ? list.map(function(v){
      var bits = [cats[v.interest_id], label(JOBS.levels, v.level), label(JOBS.job_types, v.job_type),
                  [v.location, v.country].filter(Boolean).join(', ')].filter(Boolean);
      return '<div class="task"><div class="task-main"><div class="task-name">' + esc(v.title) +
          (v.active ? '' : ' <span class="chip chip-dim">' + esc(S['Hidden from the board']) + '</span>') +
          ' <span class="chip chip-ok">' + v.applications + ' ' + esc(S['applicants']) + '</span></div>' +
          '<div class="task-spec">' + esc(bits.join(' · ')) + '</div></div>' +
        '<button class="ghost" data-job-edit="' + esc(v.id) + '">' + esc(S['Edit']) + '</button>' +
        '<button class="ghost" data-job-del="' + esc(v.id) + '">' + esc(S['Remove']) + '</button></div>';
    }).join('') : '<div class="empty">' + esc(S['No jobs yet.']) + '</div>') +
    (JOBS.cv_drops ? '<p class="note">' + JOBS.cv_drops + ' ' + esc(S['CVs left without a job in mind']) + '</p>' : '');
  }
  function opts(map, cur, any){
    return (any ? '<option value="">' + esc(S['Any']) + '</option>' : '') +
      Object.keys(map).map(function(k){
        return '<option value="' + esc(k) + '"' + (k === cur ? ' selected' : '') + '>' + esc(S[map[k]] || map[k]) + '</option>';
      }).join('');
  }
  function jobModal(id){
    var v = (JOBS.vacancies || []).filter(function(x){ return x.id === id; })[0] || { active: true };
    var cats = {}; (JOBS.interests || []).forEach(function(i){ cats[i.id] = i.label; });
    open('<h3>' + esc(v.id ? S['Edit'] : S['Add a job']) + '</h3>' +
      '<label>' + esc(S['Job title']) + '</label><input type="text" id="jb-title" value="' + esc(v.title || '') + '" />' +
      '<div class="row">' +
        '<div><label>' + esc(S['Category']) + '</label><select id="jb-cat">' + opts(cats, v.interest_id, true) + '</select></div>' +
        '<div><label>' + esc(S['Level']) + '</label><select id="jb-level">' + opts(JOBS.levels, v.level, true) + '</select></div>' +
      '</div><div class="row">' +
        '<div><label>' + esc(S['Job type']) + '</label><select id="jb-type">' + opts(JOBS.job_types, v.job_type, true) + '</select></div>' +
        '<div><label>' + esc(S['Openings']) + '</label><input type="number" min="1" step="1" id="jb-open" value="' + (v.openings == null ? '' : esc(v.openings)) + '" /></div>' +
      '</div><div class="row">' +
        '<div><label>' + esc(S['City']) + '</label><input type="text" id="jb-loc" value="' + esc(v.location || '') + '" /></div>' +
        '<div><label>' + esc(S['Country code']) + '</label><input type="text" id="jb-country" maxlength="2" placeholder="EG" value="' + esc(v.country || '') + '" /></div>' +
      '</div>' +
      '<label>' + esc(S['Salary']) + ' ' + esc(S['(optional)']) + '</label><input type="text" id="jb-salary" value="' + esc(v.salary || '') + '" />' +
      '<label>' + esc(S['Description']) + '</label><textarea id="jb-desc" rows="5">' + esc(v.description || '') + '</textarea>' +
      '<label><input type="checkbox" id="jb-active"' + (v.active ? ' checked' : '') + ' /> ' + esc(S['Show on the board']) + '</label>' +
      '<div class="err" id="jb-err"></div>' +
      '<div style="display:flex;gap:8px;margin-top:16px">' +
        '<button class="ghost" id="jb-cancel">' + esc(S['Cancel']) + '</button>' +
        '<button class="btn" id="jb-save">' + esc(S['Save']) + '</button></div>');
    qs('#jb-cancel').addEventListener('click', close);
    qs('#jb-save').addEventListener('click', function(){
      var body = {
        title: qs('#jb-title').value, interest_id: qs('#jb-cat').value, level: qs('#jb-level').value,
        job_type: qs('#jb-type').value, openings: qs('#jb-open').value, location: qs('#jb-loc').value,
        country: qs('#jb-country').value, salary: qs('#jb-salary').value, description: qs('#jb-desc').value,
      };
      var btn = qs('#jb-save'); btn.disabled = true;
      var create = !v.id;
      jreq(create ? '/api/exhibitor/vacancies' : '/api/exhibitor/vacancies/' + v.id,
           { method: create ? 'POST' : 'PATCH', body: create ? body : Object.assign(body, { active: qs('#jb-active').checked }) })
        .then(function(saved){
          // A new job is created live; hiding it is the second step, so the
          // common case is one request.
          if (create && !qs('#jb-active').checked) {
            return jreq('/api/exhibitor/vacancies/' + saved.id, { method: 'PATCH', body: { active: false } });
          }
        })
        .then(function(){ close(); return loadJobs(); })
        .catch(function(e){
          btn.disabled = false;
          var box = qs('#jb-err'); box.textContent = e.message; box.style.display = 'block';
        });
    });
  }
  function careersModal(){
    var c = JOBS.careers || {};
    var lv = {}; (c.levels || []).forEach(function(l){ lv[l] = true; });
    open('<h3>' + esc(S['Your careers page']) + '</h3>' +
      '<p class="note">' + esc(S['Shown to candidates next to your jobs.']) + '</p>' +
      '<label>' + esc(S['Why join us']) + '</label><textarea id="cr-why" rows="4">' + esc(c.why_join || '') + '</textarea>' +
      '<label>' + esc(S['Benefits']) + ' (' + esc(S['one per line']) + ')</label><textarea id="cr-ben" rows="4">' + esc((c.benefits || []).join('\\n')) + '</textarea>' +
      '<label>' + esc(S['Levels you hire']) + '</label>' +
      Object.keys(JOBS.levels).map(function(k){
        return '<label style="font-weight:400"><input type="checkbox" data-cr-level="' + esc(k) + '"' + (lv[k] ? ' checked' : '') + ' /> ' + esc(S[JOBS.levels[k]] || JOBS.levels[k]) + '</label>';
      }).join('') +
      '<div class="err" id="cr-err"></div>' +
      '<div style="display:flex;gap:8px;margin-top:16px">' +
        '<button class="ghost" id="cr-cancel">' + esc(S['Cancel']) + '</button>' +
        '<button class="btn" id="cr-save">' + esc(S['Save']) + '</button></div>');
    qs('#cr-cancel').addEventListener('click', close);
    qs('#cr-save').addEventListener('click', function(){
      var levels = []; document.querySelectorAll('[data-cr-level]').forEach(function(b){ if (b.checked) levels.push(b.dataset.crLevel); });
      jreq('/api/exhibitor/careers', { method: 'PUT', body: {
        why_join: qs('#cr-why').value, benefits: qs('#cr-ben').value.split('\\n'), levels: levels } })
        .then(function(){ close(); return loadJobs(); })
        .catch(function(e){ var box = qs('#cr-err'); box.textContent = e.message; box.style.display = 'block'; });
    });
  }

  // -- rewards ------------------------------------------------------------
  //
  // The stand's door onto the organizer's points store. Two doors, one table:
  // an exhibitor knows what discount they are willing to give, the organizer
  // decides it belongs in the store, so an offer arrives as 'proposed' and
  // waits.
  //
  // ONCE IT IS LIVE THIS STAND CANNOT EDIT IT. People may already have spent
  // points on those terms, and small print that can be rewritten afterwards is
  // not small print. The server refuses it; this only hides the buttons, so the
  // rule is never left to the UI alone.
  var PERKS = [];
  function loadPerks(){
    return jreq('/api/exhibitor/perks').then(function(d){ PERKS = d.perks || []; renderPerks(); })
      .catch(function(){ var el = qs('#perk-list'); if (el) el.innerHTML = ''; });
  }

  function perkState(p){
    if (p.status === 'proposed') return S['Waiting for the organizer'];
    if (p.status === 'paused') return S['Paused'];
    return S['Live in the store'];
  }

  function renderPerks(){
    var el = qs('#perk-list');
    if (!el) return;
    if (!PERKS.length) { el.innerHTML = '<div class="empty">' + esc(S['Nothing offered yet.']) + '</div>'; return; }
    el.innerHTML = PERKS.map(function(p){
      // "no limit" and "none left" must not read the same way, so an absent
      // limit prints nothing rather than a zero.
      var bits = [p.cost + ' pts'];
      if (p.redeem_limit != null) bits.push(p.taken + '/' + p.redeem_limit + ' ' + S['taken']);
      else if (p.taken) bits.push(p.taken + ' ' + S['taken']);
      if (p.used) bits.push(p.used + ' ' + S['honoured']);
      return '<div class="task">' +
        (p.logo_url ? '<img src="' + esc(p.logo_url) + '" style="width:44px;height:44px;border-radius:8px;object-fit:contain" />' : '') +
        '<div class="task-main"><div class="task-name">' + esc(p.name) +
          ' <span class="chip chip-dim">' + esc(perkState(p)) + '</span></div>' +
          '<div class="task-spec">' + esc(bits.join(' \u00b7 ')) + '</div></div>' +
        (p.status === 'proposed'
          ? '<button class="ghost" data-perk-edit="' + esc(p.id) + '">' + esc(S['Edit']) + '</button>' +
            '<button class="ghost" data-perk-del="' + esc(p.id) + '">' + esc(S['Remove']) + '</button>'
          : '') +
      '</div>';
    }).join('');
  }

  function perkModal(id){
    var p = PERKS.filter(function(x){ return x.id === id; })[0] || {};
    open('<h3>' + esc(p.id ? S['Edit'] : S['Offer a reward']) + '</h3>' +
      '<label>' + esc(S['Name']) + '</label><input type="text" id="pk-name" value="' + esc(p.name || '') + '" />' +
      '<label>' + esc(S['Description']) + '</label><textarea id="pk-desc" rows="3">' + esc(p.description || '') + '</textarea>' +
      '<div class="row">' +
        '<div><label>' + esc(S['Cost in points']) + '</label><input type="number" min="0" step="1" id="pk-cost" value="' + (p.cost == null ? '0' : esc(p.cost)) + '" /></div>' +
        '<div><label>' + esc(S['Limit']) + '</label><input type="number" min="1" step="1" id="pk-limit" placeholder="' + esc(S['Leave empty for no limit']) + '" value="' + (p.redeem_limit == null ? '' : esc(p.redeem_limit)) + '" /></div>' +
      '</div>' +
      // datetime-local, and the server resolves it on the VENUE's clock through
      // tz.js. The browser's own offset is never used for an event time.
      '<label>' + esc(S['Expires']) + '</label><input type="datetime-local" id="pk-expires" value="' + esc(p.expires_at ? String(p.expires_at).slice(0, 16) : '') + '" />' +
      '<label>' + esc(S['Terms of use']) + '</label><textarea id="pk-terms" rows="3">' + esc(p.terms || '') + '</textarea>' +
      '<label>' + esc(S['Photo']) + '</label>' +
      '<div style="display:flex;gap:10px;align-items:center">' +
        '<img id="pk-img" src="' + esc(p.logo_url || '') + '" style="width:52px;height:52px;border-radius:9px;object-fit:contain;background:var(--card2)" />' +
        '<input type="file" id="pk-file" accept="image/*" />' +
      '</div>' +
      '<p class="note">' + esc(S['Once the organizer approves it you can no longer edit it - ask them.']) + '</p>' +
      '<div class="err" id="pk-err"></div>' +
      '<div style="display:flex;gap:8px;margin-top:16px">' +
        '<button class="ghost" id="pk-cancel">' + esc(S['Cancel']) + '</button>' +
        '<button class="btn" id="pk-save">' + esc(S['Save']) + '</button></div>');
    var url = p.logo_url || null;
    qs('#pk-cancel').addEventListener('click', close);
    // The image uploader the catalogue already uses. Not a second upload path.
    qs('#pk-file').addEventListener('change', function(){
      var f = qs('#pk-file').files[0];
      if (!f) return;
      var fd = new FormData(); fd.append('file', f);
      fetch('/api/exhibitor/products/image', { method:'POST', credentials:'include', body: fd })
        .then(function(r){ return r.json(); })
        .then(function(d){ if (d.url) { url = d.url; qs('#pk-img').src = d.url; } });
    });
    qs('#pk-save').addEventListener('click', function(){
      var lim = qs('#pk-limit').value;
      var body = {
        name: qs('#pk-name').value,
        description: qs('#pk-desc').value,
        terms: qs('#pk-terms').value,
        cost: qs('#pk-cost').value === '' ? 0 : Number(qs('#pk-cost').value),
        redeem_limit: lim === '' ? null : Number(lim),
        expires_at_local: qs('#pk-expires').value || null,
        logo_url: url || '',
      };
      var btn = qs('#pk-save'); btn.disabled = true;
      jreq(p.id ? '/api/exhibitor/perks/' + p.id : '/api/exhibitor/perks',
           { method: p.id ? 'PATCH' : 'POST', body: body })
        .then(function(){ close(); return loadPerks(); })
        .catch(function(e){
          btn.disabled = false;
          var box = qs('#pk-err'); box.textContent = e.message; box.style.display = 'block';
        });
    });
  }

  function productModal(id){
    var p = PRODUCTS.filter(function(x){ return x.id === id; })[0] || {};
    open('<h3>' + esc(p.id ? S['Edit'] : S['Add a product']) + '</h3>' +
      '<label>' + esc(S['Name']) + '</label><input type="text" id="pd-name" value="' + esc(p.name || '') + '" />' +
      '<div class="row">' +
        '<div><label>' + esc(S['SKU']) + '</label><input type="text" id="pd-sku" value="' + esc(p.sku || '') + '" /></div>' +
        '<div><label>' + esc(S['Price']) + '</label><input type="number" step="0.01" id="pd-price" value="' + (p.price == null ? '' : esc(p.price)) + '" /></div>' +
      '</div>' +
      '<label>' + esc(S['Description']) + '</label><textarea id="pd-desc" rows="3">' + esc(p.description || '') + '</textarea>' +
      '<label>' + esc(S['Photo']) + '</label>' +
      '<div style="display:flex;gap:10px;align-items:center">' +
        '<img id="pd-img" src="' + esc(p.image_url || '') + '" style="width:52px;height:52px;border-radius:9px;object-fit:cover;background:var(--card2)" />' +
        '<input type="file" id="pd-file" accept="image/*" />' +
      '</div>' +
      '<div class="err" id="pd-err"></div>' +
      '<div style="display:flex;gap:8px;margin-top:16px">' +
        '<button class="ghost" id="pd-cancel">' + esc(S['Cancel']) + '</button>' +
        '<button class="btn" id="pd-save">' + esc(S['Save']) + '</button></div>');
    var url = p.image_url || null;
    qs('#pd-cancel').addEventListener('click', close);
    qs('#pd-file').addEventListener('change', function(){
      var f = qs('#pd-file').files[0];
      if (!f) return;
      var fd = new FormData(); fd.append('file', f);
      fetch('/api/exhibitor/products/image', { method:'POST', credentials:'include', body: fd })
        .then(function(r){ return r.json(); })
        .then(function(d){ if (d.url) { url = d.url; qs('#pd-img').src = d.url; } });
    });
    qs('#pd-save').addEventListener('click', function(){
      var body = {
        name: qs('#pd-name').value, sku: qs('#pd-sku').value,
        price: qs('#pd-price').value, description: qs('#pd-desc').value, image_url: url || '',
      };
      var btn = qs('#pd-save'); btn.disabled = true;
      jreq(p.id ? '/api/exhibitor/products/' + p.id : '/api/exhibitor/products',
           { method: p.id ? 'PATCH' : 'POST', body: body })
        .then(function(){ close(); return loadProducts(); })
        .catch(function(e){
          btn.disabled = false;
          var box = qs('#pd-err'); box.textContent = e.message; box.style.display = 'block';
        });
    });
  }

  document.addEventListener('click', function(e){
    var t = e.target;
    if (t.id === 'job-add' && JOBS) return jobModal(null);
    if (t.id === 'careers-edit' && JOBS) return careersModal();
    if (t.dataset && t.dataset.jobEdit) return jobModal(t.dataset.jobEdit);
    if (t.dataset && t.dataset.jobDel) {
      if (!confirm(S['Remove this job?'])) return;
      return jreq('/api/exhibitor/vacancies/' + t.dataset.jobDel, { method:'DELETE' })
        .then(loadJobs).catch(function(e){ alert(e.message); });
    }
    if (t.id === 'perk-add') return perkModal(null);
    if (t.dataset && t.dataset.perkEdit) return perkModal(t.dataset.perkEdit);
    if (t.dataset && t.dataset.perkDel) {
      if (!confirm(S['Withdraw this offer?'])) return;
      return jreq('/api/exhibitor/perks/' + t.dataset.perkDel, { method:'DELETE' })
        .then(loadPerks).catch(function(e){ alert(e.message); });
    }
    if (t.dataset && t.dataset.payAdd) return paymentModal(t.dataset.payAdd);
    if (t.dataset && t.dataset.payDel) {
      if (!confirm(S['Disconnect'] + '?')) return;
      return jreq('/api/exhibitor/payments/' + t.dataset.payDel, { method:'DELETE' })
        .then(loadPayments).catch(function(e){ alert(e.message); });
    }
    if (t.dataset && t.dataset.payTest) {
      t.disabled = true;
      return jreq('/api/exhibitor/payments/' + t.dataset.payTest + '/test', { method:'POST' })
        .then(function(r){ t.disabled = false; t.textContent = r.ok ? S['Working'] : (r.error || S['Test']); })
        .catch(function(e){ t.disabled = false; t.textContent = e.message; });
    }
    if (t.id === 'prod-add') return productModal(null);
    if (t.dataset && t.dataset.prodEdit) return productModal(t.dataset.prodEdit);
    if (t.dataset && t.dataset.prodDel) {
      if (!confirm(S['Remove this product?'])) return;
      return jreq('/api/exhibitor/products/' + t.dataset.prodDel, { method:'DELETE' })
        .then(loadProducts).catch(function(e){ alert(e.message); });
    }
    if (t.dataset && t.dataset.task) return taskModal(t.dataset.task);
    if (t.dataset && t.dataset.proof) return proofModal(t.dataset.proof);
    if (t.dataset && t.dataset.stand) {
      var pk = (D.packages || []).filter(function(x){ return String(x.id) === t.dataset.stand; })[0];
      if (pk) return openStand(pk);
    }
    if (t.dataset && t.dataset.rmstaff) {
      if (!confirm(S['Remove this staff member?'])) return;
      fetch('/api/exhibitor/staff/' + t.dataset.rmstaff, { method:'DELETE', credentials:'include' }).then(load);
      return;
    }
    if (t.dataset && t.dataset.editstaff) return editStaffModal(t.dataset.editstaff);
    if (t.id === 'addstaff') return staffModal();
    // Toggling is local until Save: picking eight categories should be eight
    // taps and one write, not eight writes.
    if (t.dataset.int) {
      var on = t.classList.toggle('on');
      t.style.borderColor = on ? 'var(--p)' : '';
      t.style.color = on ? 'var(--p)' : '';
      return;
    }
    if (t.id === 'int-save') {
      var ids = [];
      [].forEach.call(document.querySelectorAll('#int-list .on'), function(b){ ids.push(b.dataset.int); });
      t.disabled = true;
      return fetch('/api/exhibitor/interests', {
        method: 'PATCH', credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ interests: ids }),
      }).then(function(r){
        if (!r.ok) throw new Error(S['Something went wrong. Try again.']);
        t.disabled = false; t.textContent = S['Saved'];
      }).catch(function(e){ t.disabled = false; alert(e.message); });
    }
    if (t.id === 'editprofile') return profileModal();
    if (t.hasAttribute && t.hasAttribute('data-close')) close();
  });

  function taskModal(key){
    var t = D.tasks.filter(function(x){ return x.requirement_key === key; })[0];
    if (!t) return;
    var isFile = ['graphic_print','graphic_digital','video','logo','document'].indexOf(t.kind) >= 0;
    open('<h3>' + esc(S[t.label] || t.label) + '</h3>' +
      (t.spec_summary ? '<p class="sub">' + esc(t.spec_summary) + '</p>' : '') +
      (t.helper_text ? '<p class="note">' + esc(t.helper_text) + '</p>' : '') +
      (t.kind === 'graphic_print'
        ? '<p class="note" style="margin-bottom:10px"><a href="/api/exhibitor/tasks/' + encodeURIComponent(key) + '/template.pdf" target="_blank" rel="noopener" style="color:var(--p);font-weight:700">' + esc(S['Download the template']) + '</a> — ' + esc(S['it has the trim, bleed and safe zone already marked. Design into it and your artwork will be the right size.']) + '</p>'
        : '') +
      (isFile
        ? '<label>' + esc(S['File']) + '</label><input type="file" id="f" />' +
          '<p class="note">' + esc(S['Up to {mb} MB. Larger print files have to go to the organizer directly — they can mark this done for you.'].replace('{mb}', MAX_UPLOAD_MB)) + '</p>'
        : '<label>' + esc(S['Your answer']) + '</label><textarea id="v" rows="4"></textarea>') +
      '<div class="err" id="e"></div>' +
      '<div style="display:flex;gap:8px;margin-top:16px"><button class="ghost" data-close>' + esc(S['Cancel']) + '</button>' +
      '<button class="btn" id="go" style="flex:1">' + esc(S['Submit']) + '</button></div>');
    qs('#go').addEventListener('click', function(){
      var opts = { method:'POST', credentials:'include' };
      if (isFile) {
        var f = qs('#f').files[0];
        if (!f) return fail(S['Choose a file first.']);
        // Caught here as well as server-side so a 40MB banner fails instantly
        // instead of after a long upload that was never going to be accepted.
        if (f.size > MAX_UPLOAD_MB * 1024 * 1024) {
          return fail(S['That file is over {mb} MB. Send it to the organizer directly.'].replace('{mb}', MAX_UPLOAD_MB));
        }
        // A real multipart upload. This used to post the STRING
        // 'pending://<name>' and nothing else — the task went green, the
        // organizer saw a submission, and the file existed nowhere.
        var fd = new FormData();
        fd.append('file', f);
        opts.body = fd;
      } else {
        var v = qs('#v').value;
        if (!v.trim()) return fail(S['Enter something first.']);
        opts.headers = { 'Content-Type':'application/json' };
        opts.body = JSON.stringify({ value: { text: v } });
      }
      qs('#go').disabled = true;
      fetch('/api/exhibitor/tasks/' + encodeURIComponent(key) + '/submit', opts)
        .then(function(r){ return r.json().catch(function(){ return {}; }).then(function(d){ if (!r.ok) throw new Error(d.error || S['Something went wrong. Try again.']); }); })
        .then(function(){ close(); return load(); })
        .catch(function(err){ fail(err.message); qs('#go').disabled = false; });
    });
  }

  function staffModal(){
    open('<h3>' + esc(S['Add staff member']) + '</h3><p class="sub">' + esc(S['They get a badge and can scan in at the door.']) + '</p>' +
      '<label>' + esc(S['Full name']) + ' *</label><input type="text" id="n" />' +
      '<label>' + esc(S['Email']) + ' *</label><input type="email" id="em" />' +
      '<div class="err" id="e"></div>' +
      '<div style="display:flex;gap:8px;margin-top:16px"><button class="ghost" data-close>' + esc(S['Cancel']) + '</button>' +
      '<button class="btn" id="go" style="flex:1">' + esc(S['Add']) + '</button></div>');
    qs('#go').addEventListener('click', function(){
      qs('#go').disabled = true;
      fetch('/api/exhibitor/staff', { method:'POST', headers:{'Content-Type':'application/json'}, credentials:'include',
        body: JSON.stringify({ full_name: qs('#n').value, email: qs('#em').value }) })
        .then(function(r){ return r.json().then(function(d){ if (!r.ok) throw new Error(d.error); }); })
        .then(function(){ close(); return load(); })
        .catch(function(err){ fail(err.message); qs('#go').disabled = false; });
    });
  }

  function editStaffModal(id){
    var s = D.badges.staff.filter(function(x){ return x.id === id; })[0];
    if (!s) return;
    open('<h3>' + esc(S['Edit staff badge']) + '</h3>' +
      '<label>' + esc(S['Full name']) + ' *</label><input type="text" id="n" value="' + esc(s.full_name) + '" />' +
      '<label>' + esc(S['Email']) + ' *</label><input type="email" id="em" value="' + esc(s.email) + '" />' +
      '<label>' + esc(S['Badge photo']) + ' <span class="note" style="font-weight:400">' + esc(S['(optional)']) + '</span></label>' +
      (s.photo_url ? '<img src="' + esc(s.photo_url) + '" style="width:64px;height:64px;object-fit:cover;border-radius:8px;margin-bottom:8px;display:block" />' : '') +
      '<input type="file" id="ph" accept="image/png,image/jpeg,image/webp" />' +
      '<div class="err" id="e"></div>' +
      '<div style="display:flex;gap:8px;margin-top:16px"><button class="ghost" data-close>' + esc(S['Cancel']) + '</button>' +
      '<button class="btn" id="go" style="flex:1">' + esc(S['Save']) + '</button></div>');
    qs('#go').addEventListener('click', function(){
      qs('#go').disabled = true;
      var fd = new FormData();
      fd.append('full_name', qs('#n').value);
      fd.append('email', qs('#em').value);
      var f = qs('#ph').files[0];
      if (f) fd.append('photo', f);
      fetch('/api/exhibitor/staff/' + id, { method:'PATCH', credentials:'include', body: fd })
        .then(function(r){ return r.json().then(function(d){ if (!r.ok) throw new Error(d.error); }); })
        .then(function(){ close(); return load(); })
        .catch(function(err){ fail(err.message); qs('#go').disabled = false; });
    });
  }

  // Links and handouts are edited as plain lines rather than a repeater widget —
  // "Label | https://…" per line is the whole UI, and a vendor filling this in
  // once a year doesn't need a drag-reorder list.
  function profileModal(){
    var x = D.exhibitor, pc = x.public_contact || {};
    var lines = function(arr, k){ return arr.map(function(i){ return (i[k]||'') + ' | ' + i.url; }).join('\\n'); };
    open('<h3>' + esc(S['Your stand listing']) + '</h3><p class="sub">' + esc(S['This is public — attendees see it on the floor plan.']) + '</p>' +
      '<label>' + esc(S['Logo']) + '</label>' +
      (x.logo_url ? '<img id="lg" src="' + esc(x.logo_url) + '" style="max-width:120px;max-height:64px;object-fit:contain;display:block;margin-bottom:8px" />' : '<img id="lg" style="display:none" />') +
      '<input type="file" id="logo" accept="image/png,image/jpeg,image/webp,image/svg+xml" />' +
      '<label>' + esc(S['About your company']) + '</label><textarea id="ds" rows="4">' + esc(x.description || '') + '</textarea>' +
      '<label>' + esc(S['Links']) + ' <span class="note" style="font-weight:400">' + esc(S['one per line: Label | https://…']) + '</span></label>' +
      '<textarea id="lk" rows="3">' + esc(lines(x.links, 'label')) + '</textarea>' +
      '<label>' + esc(S['Handouts']) + ' <span class="note" style="font-weight:400">' + esc(S['brochures attendees can download']) + '</span></label>' +
      (x.handouts.length ? '<div class="note">' + x.handouts.map(function(d){ return esc(d.name); }).join(', ') + '</div>' : '') +
      '<input type="file" id="doc" />' +
      ((x.offered_categories || []).length ? '<label>' + esc(S['Categories']) + '</label><div id="cats">' +
        x.offered_categories.map(function(c){ return '<label style="display:inline-flex;gap:6px;margin:0 12px 6px 0;font-weight:400">' +
          '<input type="checkbox" value="' + esc(c) + '"' + ((x.categories || []).indexOf(c) >= 0 ? ' checked' : '') + ' /> ' + esc(c) + '</label>'; }).join('') + '</div>' : '') +
      '<label>' + esc(S['Cover image']) + ' <span class="note" style="font-weight:400">' + esc(S['the wide photo at the top of your card on the map']) + '</span></label>' +
      (x.hero_url ? '<img src="' + esc(x.hero_url) + '" style="max-width:220px;max-height:90px;object-fit:cover;display:block;margin-bottom:8px;border-radius:6px" />' : '') +
      '<input type="file" id="hero" accept="image/png,image/jpeg,image/webp" />' +
      '<label>' + esc(S['Photos']) + ' <span class="note" style="font-weight:400">' + esc(S['up to 8']) + '</span></label>' +
      ((x.gallery || []).length ? '<div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px">' + x.gallery.map(function(u){
        return '<img src="' + esc(u) + '" style="width:56px;height:56px;object-fit:cover;border-radius:6px" />'; }).join('') + '</div>' +
        '<label style="font-weight:400"><input type="checkbox" id="galx" /> ' + esc(S['Remove all photos']) + '</label>' : '') +
      '<input type="file" id="gal" accept="image/png,image/jpeg,image/webp" multiple />' +
      '<label>' + esc(S['Video link']) + ' <span class="note" style="font-weight:400">' + esc(S['YouTube or Vimeo']) + '</span></label>' +
      '<input type="url" id="vid" value="' + esc(x.video_url || '') + '" placeholder="https://" />' +
      '<label>' + esc(S['How attendees reach you']) + ' <span class="note" style="font-weight:400">' + esc(S['Shown on your card on the map. Leave a field empty to hide it.']) + '</span></label>' +
      '<input type="email" id="pc-email" value="' + esc(pc.email || '') + '" placeholder="' + esc(S['Public email']) + '" aria-label="' + esc(S['Public email']) + '" style="margin-bottom:6px" />' +
      '<input type="tel" id="pc-phone" value="' + esc(pc.phone || '') + '" placeholder="' + esc(S['Public phone']) + '" aria-label="' + esc(S['Public phone']) + '" dir="ltr" style="margin-bottom:6px" />' +
      '<input type="url" id="pc-web" value="' + esc(pc.website || '') + '" placeholder="' + esc(S['Website']) + '" aria-label="' + esc(S['Website']) + '" dir="ltr" style="margin-bottom:6px" />' +
      '<textarea id="pc-addr" rows="2" placeholder="' + esc(S['Address']) + '" aria-label="' + esc(S['Address']) + '">' + esc(pc.address || '') + '</textarea>' +
      '<div class="err" id="e"></div>' +
      '<div style="display:flex;gap:8px;margin-top:16px"><button class="ghost" data-close>' + esc(S['Cancel']) + '</button>' +
      '<button class="btn" id="go" style="flex:1">' + esc(S['Save']) + '</button></div>');

    function upload(file, kind){
      var fd = new FormData(); fd.append('file', file);
      return fetch('/api/exhibitor/profile/upload?kind=' + kind, { method:'POST', credentials:'include', body: fd })
        .then(function(r){ return r.json().then(function(d){ if (!r.ok) throw new Error(d.error); return d; }); });
    }
    qs('#go').addEventListener('click', function(){
      qs('#go').disabled = true;
      var body = {
        description: qs('#ds').value,
        links: qs('#lk').value.split('\\n').map(function(l){
          var p = l.split('|'); var url = (p.length > 1 ? p.slice(1).join('|') : p[0]).trim();
          return url ? { label: p.length > 1 ? p[0].trim() : '', url: url } : null;
        }).filter(Boolean),
      };
      var logoFile = qs('#logo').files[0], docFile = qs('#doc').files[0];
      var heroFile = qs('#hero').files[0], galFiles = [].slice.call(qs('#gal').files);
      body.video_url = qs('#vid').value.trim();
      body.public_contact = { email: qs('#pc-email').value.trim(), phone: qs('#pc-phone').value.trim(),
        website: qs('#pc-web').value.trim(), address: qs('#pc-addr').value.trim() };
      if (qs('#cats')) body.categories = [].map.call(document.querySelectorAll('#cats input:checked'), function(i){ return i.value; });
      var kept = qs('#galx') && qs('#galx').checked ? [] : (x.gallery || []);
      if (kept.length !== (x.gallery || []).length) body.gallery = kept;
      Promise.resolve()
        .then(function(){ return heroFile ? upload(heroFile, 'logo').then(function(r){ body.hero_url = r.url; }) : null; })
        .then(function(){ return galFiles.slice(0, 8 - kept.length).reduce(function(p, f){
          return p.then(function(){ return upload(f, 'logo'); }).then(function(r){ body.gallery = (body.gallery || kept).concat([r.url]); });
        }, Promise.resolve()); })
        .then(function(){ return logoFile ? upload(logoFile, 'logo').then(function(r){ body.logo_url = r.url; }) : null; })
        .then(function(){ return docFile ? upload(docFile, 'handout').then(function(r){
          body.handouts = x.handouts.concat([{ name: r.name, url: r.url }]); }) : null; })
        .then(function(){
          return fetch('/api/exhibitor/profile', { method:'PATCH', headers:{'Content-Type':'application/json'},
            credentials:'include', body: JSON.stringify(body) })
            .then(function(r){ return r.json().then(function(d){ if (!r.ok) throw new Error(d.error); }); });
        })
        .then(function(){ close(); return load(); })
        .catch(function(err){ fail(err.message); qs('#go').disabled = false; });
    });
  }

  function proofModal(pkgId){
    var p = D.packages.filter(function(x){ return x.id === pkgId; })[0];
    open('<h3>' + esc(S['Send your transfer receipt']) + '</h3>' +
      '<p class="sub">' + esc(S['Reference']) + ' <b>' + esc(p.payment_reference || '') + '</b> · ' + esc(p.currency||'') + ' ' + money(p.total) + '</p>' +
      '<label>' + esc(S['Receipt']) + ' *</label><input type="file" id="f" />' +
      '<div class="row"><div><label>' + esc(S['Amount sent']) + '</label><input type="number" id="amt" value="' + (p.total||'') + '" /></div>' +
      '<div><label>' + esc(S['Transfer date']) + '</label><input type="date" id="dt" /></div></div>' +
      '<label>' + esc(S['Reference you quoted']) + '</label><input type="text" id="ref" value="' + esc(p.payment_reference||'') + '" />' +
      '<div class="err" id="e"></div>' +
      '<div style="display:flex;gap:8px;margin-top:16px"><button class="ghost" data-close>' + esc(S['Cancel']) + '</button>' +
      '<button class="btn" id="go" style="flex:1">' + esc(S['Send']) + '</button></div>' +
      '<p class="note">' + esc(S["We'll check it against our bank statement and confirm by email. Your space stays held meanwhile."]) + '</p>');
    qs('#go').addEventListener('click', function(){
      var f = qs('#f').files[0];
      if (!f) return fail(S['Attach the receipt.']);
      qs('#go').disabled = true;
      // multipart, not JSON: the route is upload.single('file') and a receipt is
      // a real bank document that has to reach the private bucket. Let the
      // browser set Content-Type so the multipart boundary is right.
      var fd = new FormData();
      fd.append('file', f);
      fd.append('amount_claimed', qs('#amt').value || '');
      fd.append('transfer_date', qs('#dt').value || '');
      fd.append('reference', qs('#ref').value || '');
      fetch('/api/exhibitor/orders/' + encodeURIComponent(p.order_id || '') + '/proof',
        { method:'POST', credentials:'include', body: fd })
        .then(function(r){ return r.json().then(function(d){ if (!r.ok) throw new Error(d.error); }); })
        .then(function(){ close(); return load(); })
        .catch(function(err){ fail(err.message); qs('#go').disabled = false; });
    });
  }

  function fail(msg){ var e = qs('#e'); if (e) { e.textContent = msg; e.style.display = 'block'; } }
  load().catch(loadFailed);
})();
</script></body></html>`;
}
