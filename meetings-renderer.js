// meetings-renderer.js
// The 1:1 meetings widget, at /meetings on an event subdomain.
//
// Same contract as agenda-renderer.js and seating-renderer.js: a pure function,
// branding read off the event row, client JS in a template literal, ?embed=1 for
// a section iframe. Everything it shows comes from routes/meetings.js — the same
// JSON both mobile apps use — so the web page is the first client of the app's
// API rather than a parallel implementation of it.
//
// It serves three audiences with one screen, because they want the same three
// things (my meetings / my availability / book someone):
//   /meetings?t=<qr>   an attendee, on their personal link
//   /meetings          an exhibitor, on their portal session cookie
//   /meetings?pick=1   the registration form's meetings card, in an iframe —
//                      nobody is signed in yet, so it only collects picks and
//                      postMessages them to the form, which books them on submit
//
// Phone-first for the same reason the agenda is: this gets used standing in a
// hall, one-handed.

import { scriptJson } from './script-json.js';
import { t, dirFor, fontFor, localeFor } from './i18n.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const CSS = `
:root {
  --mt-primary: PRIMARY; --mt-accent: ACCENT; --mt-bg: BG; --mt-surface: SURFACE;
  --mt-text: TEXT; --mt-muted: color-mix(in srgb, TEXT 55%, transparent);
  --mt-line: color-mix(in srgb, TEXT 14%, transparent);
}
* { box-sizing: border-box; }
html, body { margin:0; padding:0; background:var(--mt-bg); color:var(--mt-text); font-family:FONT;
  -webkit-text-size-adjust:100%; }
.mt-wrap { max-width:640px; margin:0 auto; padding:0 14px 44px; }
.mt-head { padding:22px 0 10px; }
.mt-head h1 { font-size:23px; font-weight:800; margin:0 0 4px; }
.mt-head p { color:var(--mt-muted); font-size:13.5px; margin:0; }

.mt-tabs { display:flex; gap:7px; position:sticky; top:0; z-index:5; background:var(--mt-bg);
  padding:10px 0; border-bottom:1px solid var(--mt-line); margin-bottom:14px; }
.mt-tabs button { flex:1; border:1px solid var(--mt-line); background:transparent; color:var(--mt-text);
  border-radius:10px; padding:10px; font-size:13px; font-weight:700; cursor:pointer; font-family:inherit; min-height:42px; }
.mt-tabs button.on { background:color-mix(in srgb,var(--mt-primary) 12%,transparent);
  border-color:var(--mt-primary); color:var(--mt-primary); }

.mt-card { background:var(--mt-surface); border:1px solid var(--mt-line); border-radius:14px;
  padding:13px 14px; margin-bottom:9px; }
.mt-card h3 { font-size:15.5px; font-weight:700; margin:0 0 4px; line-height:1.35; }
.mt-when { font-size:12.5px; font-weight:700; color:var(--mt-primary); }
.mt-meta { font-size:12.5px; color:var(--mt-muted); line-height:1.5; margin-top:3px; }
.mt-quote { font-size:12.5px; color:var(--mt-muted); margin-top:6px; font-style:italic; }
.mt-pill { display:inline-block; font-size:10.5px; font-weight:800; text-transform:uppercase;
  letter-spacing:.05em; padding:3px 9px; border-radius:999px; margin-inline-start:6px; }
.mt-pending  { background:color-mix(in srgb,var(--mt-accent) 22%,transparent); color:var(--mt-accent); }
.mt-confirmed{ background:color-mix(in srgb,#2e7d5b 32%,transparent); color:#2e7d5b; }
.mt-proposed { background:color-mix(in srgb,var(--mt-primary) 16%,transparent); color:var(--mt-primary); }
.mt-declined, .mt-cancelled { background:color-mix(in srgb,var(--mt-text) 10%,transparent); color:var(--mt-muted); }

.mt-acts { display:flex; gap:7px; flex-wrap:wrap; margin-top:11px; }
.mt-acts button { border:1px solid var(--mt-line); background:transparent; color:var(--mt-text);
  border-radius:9px; padding:9px 13px; font-size:12.5px; font-weight:700; cursor:pointer;
  font-family:inherit; min-height:40px; }
.mt-acts button.primary { background:var(--mt-primary); border-color:var(--mt-primary); color:#fff; }
.mt-acts button.danger { color:#c0392b; border-color:color-mix(in srgb,#c0392b 40%,transparent); }
.mt-acts button:disabled { opacity:.5; cursor:default; }

.mt-row { display:flex; gap:10px; align-items:center; }
.mt-row > * { min-width:0; }
.mt-logo { width:38px; height:38px; border-radius:9px; object-fit:contain; background:#fff; flex:0 0 38px; }
.mt-grow { flex:1; }

input[type=text], input[type=search], input[type=date], input[type=time], input[type=number],
select, textarea {
  width:100%; background:var(--mt-bg); border:1px solid var(--mt-line); color:var(--mt-text);
  border-radius:9px; padding:10px 11px; font:inherit; font-size:13.5px; font-family:inherit; }
label { display:block; font-size:11.5px; font-weight:700; color:var(--mt-muted); margin:12px 0 4px; }

.mt-slots { display:flex; flex-wrap:wrap; gap:6px; margin-top:9px; }
.mt-slot { border:1px solid var(--mt-line); background:transparent; color:var(--mt-text);
  border-radius:999px; padding:8px 13px; font-size:12.5px; font-weight:700; cursor:pointer;
  font-family:inherit; min-height:38px; }
.mt-slot.on { background:var(--mt-primary); border-color:var(--mt-primary); color:#fff; }
.mt-day { font-size:11.5px; font-weight:800; text-transform:uppercase; letter-spacing:.06em;
  color:var(--mt-muted); margin:14px 0 2px; }

/* A company's diary is up to four days of quarter-hours. Open, three results
   fill the screen and nothing is scannable — so the times live behind a
   <details>, which is the whole accordion: no JS opens or closes this. */
.mt-acc { margin-top:11px; border-top:1px solid var(--mt-line); }
.mt-acc > summary { list-style:none; cursor:pointer; display:flex; align-items:center; gap:6px;
  min-height:42px; font-size:12.5px; font-weight:700; color:var(--mt-primary); }
.mt-acc > summary::-webkit-details-marker { display:none; }
.mt-acc > summary::after { content:'\\25BE'; margin-inline-start:auto; font-size:11px;
  transition:transform .15s ease; }
.mt-acc[open] > summary::after { transform:rotate(180deg); }
.mt-acc > .mt-day:first-of-type { margin-top:2px; }

.mt-win { display:flex; gap:6px; align-items:center; margin-bottom:8px; flex-wrap:wrap; }
.mt-win input { flex:1 1 120px; width:auto; }
.mt-win button { border:1px solid var(--mt-line); background:transparent; color:var(--mt-muted);
  border-radius:9px; min-height:40px; padding:0 12px; font-size:16px; cursor:pointer; font-family:inherit; }

.mt-why { display:flex; flex-wrap:wrap; gap:5px; margin-top:7px; }
/* The model's sentence, kept visually apart from the rule chips above it:
   'Both interested in Cold chain' is a fact about two saved answers, and
   this is a judgement. Reading as the same thing would be a lie of
   typography. */
.mt-ai { margin-top:7px; font-size:12px; line-height:1.5; color:var(--mt-muted);
  border-inline-start:2px solid var(--mt-primary); padding-inline-start:9px; }
.mt-why span { font-size:11px; padding:2px 8px; border-radius:999px;
  background:color-mix(in srgb,var(--mt-primary) 10%,transparent); color:var(--mt-primary); }
.mt-person { display:flex; gap:10px; align-items:center; }
.mt-av { width:38px; height:38px; border-radius:999px; object-fit:cover; flex:0 0 38px;
  background:color-mix(in srgb,var(--mt-text) 8%,transparent); }
.mt-dot { display:inline-block; width:6px; height:6px; border-radius:999px;
  background:var(--mt-accent); margin-inline-start:6px; vertical-align:middle; }
.mt-thread { display:flex; flex-direction:column; gap:8px; margin:12px 0; }
.mt-bub { max-width:78%; padding:9px 12px; border-radius:14px; font-size:13.5px; line-height:1.45;
  background:var(--mt-surface); border:1px solid var(--mt-line); align-self:flex-start; }
.mt-bub.me { align-self:flex-end; background:var(--mt-primary); color:#fff; border-color:transparent; }
.mt-bub time { display:block; font-size:10.5px; opacity:.7; margin-top:3px; }
.mt-send { display:flex; gap:7px; align-items:flex-end; }
.mt-send textarea { flex:1; min-height:44px; }
.mt-note { text-align:center; padding:40px 18px; }
.mt-note .mt-mark { font-size:34px; line-height:1; margin-bottom:12px; }
.mt-note h2 { font-size:18px; font-weight:800; margin:0 0 7px; }
.mt-note p { color:var(--mt-muted); font-size:13.5px; margin:0; line-height:1.55; }
.mt-tip { background:color-mix(in srgb,var(--mt-accent) 15%,transparent); border-radius:12px;
  padding:12px 14px; font-size:13px; line-height:1.5; margin-bottom:14px; }
.mt-err { background:color-mix(in srgb,#c0392b 14%,transparent); color:#c0392b; border-radius:10px;
  padding:10px 12px; font-size:12.5px; margin-bottom:12px; display:none; }
.mt-modal-bg { position:fixed; inset:0; background:rgba(0,0,0,.6); display:none;
  align-items:flex-start; justify-content:center; padding:26px 14px; overflow-y:auto; z-index:40; }
.mt-modal-bg.on { display:flex; }
.mt-modal { background:var(--mt-surface); border:1px solid var(--mt-line); border-radius:15px;
  padding:20px; width:100%; max-width:480px; }
.mt-modal h3 { font-size:17px; font-weight:800; margin:0 0 4px; }
`;

export function renderMeetingsHtml({ event, token = null, pick = false, embed = false, lang = 'en', focusId = null }) {
  const L = lang === 'ar' && event.arabic_enabled !== false ? 'ar' : 'en';
  const T = (s) => t(L, s);
  const font = fontFor(L, event.font_family || 'Inter');
  const gfUrl = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(font)}:wght@400;600;700;800&display=swap`;

  const css = CSS
    .replace(/PRIMARY/g, event.primary_color || '#624185')
    .replace(/ACCENT/g, event.accent_color || '#FFA345')
    .replace(/BG/g, event.bg_color || '#ffffff')
    .replace(/SURFACE/g, event.surface_color || '#f7f7fa')
    .replace(/TEXT/g, event.text_color || '#1a1a1a')
    .replace('FONT', `'${font}', sans-serif`);

  // Resolved server-side; the dictionary never ships to the browser.
  const STR = {
    mine: T('My meetings'), book: T('Book a meeting'), diary: T('My availability'),
    none: T('Nothing booked yet'),
    noneBody: T('Book a meeting from the second tab and it lands here.'),
    noOne: T('Nobody is taking meetings yet'),
    noOneBody: T('When exhibitors and attendees set their availability, they appear here.'),
    noSlots: T('No open slots'),
    slotsAvail: T('{n} times available'),
    search: T('Search by name'),
    searchFirst: T('Who do you want to meet?'),
    searchFirstBody: T('Search for a company or a name to see when they are free.'),
    accept: T('Accept'), decline: T('Decline'), suggest: T('Suggest another time'),
    cancel: T('Cancel'), close: T('Close'), save: T('Save'), confirm: T('Confirm'),
    pending: T('Awaiting reply'), confirmed: T('Confirmed'), proposed: T('New time suggested'),
    declined: T('Declined'), cancelled: T('Cancelled'),
    incoming: T('They asked you'), outgoing: T('You asked them'),
    where: T('Where'), note: T('Message (optional)'), whenSuggest: T('Your suggested time'),
    withWhom: T('Meeting with'), pickSlot: T('Pick a time'), booked: T('Requested'),
    signIn: T('Open the personal link from your email to manage your meetings.'),
    failed: T('That did not work. Check your connection and try again.'),
    length: T('My preferred meeting length'), minutes: T('minutes'),
    forced: T('The organizer has fixed the meeting length for this event.'),
    optOut: T('I am not taking meetings'),
    tables: T('Meetings at the same time'),
    tablesNote: T('How many tables your stand runs. At a career fair, set it to your interview tables: each slot stays open until every table is booked.'),
    defaultDiary: T('These are the event\u2019s default hours. Edit them and they become yours.'),
    // Named explicitly because the whole page is in the venue's clock, not the
    // reader's \u2014 someone setting their hours from another country has to know.
    tzNote: `${T('All times are the venue\u2019s local time')} (${event.timezone || 'UTC'}).`,
    addWindow: T('Add a time window'), saved: T('Saved'),
    picked: T('{n} meeting(s) selected'), pickHint: T('Pick a slot with any exhibitor — your meetings are requested when you finish registering.'),
    autoConfirm: T('The organizer has meetings set to be accepted automatically.'),
    // networking (migration 061)
    people: T('People'), suggested: T('Who you should meet'),
    suggestedBody: T('Ranked from what you and they picked, and what you have both done here. Search above to find someone specific.'),
    noSuggestions: T('Nothing to suggest yet'),
    noSuggestionsBody: T('Pick a few interests on your profile and this fills up. Until then, search by name above.'),
    connect: T('Connect'), requested: T('Requested'), accept2: T('Accept'), ignore: T('Ignore'),
    message: T('Message'), send: T('Send'), typeHere: T('Write a message'),
    myConnections: T('My connections'), waitingOnYou: T('Waiting on you'),
    findPeople: T('Search people by name'), nobodyYet: T('Nobody here yet.'),
    connSent: T('Request sent'), back: T('Back'),
    leaderboard: T('Leaderboard'), points: T('points'), yourPlace: T('You are'),
    stands: T('stands'), sessionsAttended: T('sessions'), connections: T('connections'),
    notPlayingYet: T('Visit a stand, sit in a session or connect with someone to get on the board.'),
    hiddenNote: T('You are hidden from other attendees. Turn that off in the app or your profile to appear here.'),
  };

  const body = `<div class="mt-err" id="mt-err"></div><div id="mt-root"></div>
<div class="mt-modal-bg" id="mt-modal-bg"><div class="mt-modal" id="mt-modal"></div></div>`;

  const script = `
<script>
(function(){
  var S     = ${scriptJson(STR)};
  var TOK   = ${scriptJson(token)};
  var NET   = ${event.networking_enabled && token && !pick ? 'true' : 'false'};
  var PICK  = ${pick ? 'true' : 'false'};
  var TZ    = ${scriptJson(event.timezone || 'UTC')};
  var LOC   = ${scriptJson(localeFor(L))};
  var FOCUS = ${scriptJson(focusId)};
  var qs    = TOK ? ('?t=' + encodeURIComponent(TOK)) : '';
  // ?tab=people is where the connection-request email lands. Whitelisted, so
  // the param can only ever choose a tab that exists.
  var wanted = (location.search.match(/[?&]tab=(mine|book|people|diary)/) || [])[1];
  var tab   = PICK ? 'book' : (wanted && (wanted !== 'people' || NET) ? wanted : 'mine');
  var state = { me:null, settings:{}, prefs:{}, availability:{windows:[]}, meetings:[], parties:null, locations:null,
                suggestions:null, people:null, connections:[], thread:null, msgs:[], board:null };
  var poll = null;   // only ticks while a chat thread is open
  var picks = [];              // pick mode only: [{exhibitor_id, starts_at, name, label}]
  var accOpen = {};            // which slot accordions are expanded, by party key
  var q     = '';              // the booking search — no query, no directory call
  // Asked once per page load. The re-rank is over the whole approved shortlist,
  // so a second identical call would spend money to redraw the same order.
  var aiAsked = false;
  var pq    = '';              // the people search, kept apart so the two tabs don't fight
  var root  = document.getElementById('mt-root');
  var errEl = document.getElementById('mt-err');

  function esc(s){ return String(s==null?'':s).replace(/[&<>"]/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c];}); }
  function showErr(m){ errEl.textContent = m; errEl.style.display = m ? 'block' : 'none'; if (m) window.scrollTo(0,0); }
  function fmt(iso,o){ try { return new Date(iso).toLocaleString(LOC, Object.assign({timeZone:TZ},o)); } catch(e){ return ''; } }
  function dayOf(iso){ return fmt(iso,{weekday:'short',day:'numeric',month:'short'}); }
  function timeOf(iso){ return fmt(iso,{hour:'2-digit',minute:'2-digit'}); }
  function span(m){ return dayOf(m.starts_at) + ' \\u00B7 ' + timeOf(m.starts_at) + ' \\u2013 ' + timeOf(m.ends_at); }

  function api(path, opts){
    opts = opts || {};
    var sep = path.indexOf('?') > -1 ? '&' : '?';
    var url = '/api' + path + (TOK ? sep + 't=' + encodeURIComponent(TOK) : '');
    return fetch(url, {
      method: opts.method || 'GET',
      headers: opts.body ? {'content-type':'application/json'} : undefined,
      body: opts.body ? JSON.stringify(opts.body) : undefined,
      credentials: 'same-origin',
    }).then(function(r){
      return r.json().catch(function(){ return {}; }).then(function(j){
        if (!r.ok) throw new Error(j.error || S.failed);
        return j;
      });
    });
  }

  // ---- loading -----------------------------------------------------------
  function loadMine(){
    if (PICK) return Promise.resolve();
    return api('/meetings').then(function(d){
      state.me = d.me; state.settings = d.settings; state.prefs = d.prefs;
      state.availability = d.availability; state.meetings = d.meetings;
    });
  }
  function loadDirectory(q){
    return api('/meetings/directory' + (q ? '?q=' + encodeURIComponent(q) : ''))
      .then(function(d){ state.parties = d.parties; });
  }
  function loadSuggestions(){
    return api('/networking/suggestions').then(function(d){
      state.suggestions = d.suggestions || [];
      // The rule order is on screen at this point. ai=false means the event has
      // AI re-ranking on and this response was the fast pass, so ask again for
      // the better order and redraw when it lands. ai=null means the switch is
      // off and there is no second call to make.
      if (d.ai === false && state.suggestions.length > 1) reorderWithAi();
    }).catch(function(){ state.suggestions = []; });   // networking off is not an error to shout about
  }

  // The second pass. Deliberately fire-and-forget: it repaints if it works and
  // is silent if it does not, because the list already on screen is a correct
  // answer and telling somebody their suggestions failed to improve is worse
  // than not improving them.
  function reorderWithAi(){
    if (aiAsked) return; aiAsked = true;
    api('/networking/suggestions?ai=1').then(function(d){
      if (!d || !d.suggestions || !d.suggestions.length) return;
      // Only if the reader is still looking at the tab this was for. Reordering
      // a list under a thumb that is already reaching for a card is how someone
      // books the wrong meeting.
      if (tab !== 'book' || q) return;
      state.suggestions = d.suggestions;
      render();
    }).catch(function(){});
  }
  function loadPeople(q){
    return Promise.all([
      api('/networking/people' + (q ? '?q=' + encodeURIComponent(q) : '')),
      api('/networking/connections'),
      // 404 when the organizer has not switched the leaderboard on, which is a
      // configuration, not an error — the section simply does not appear.
      api('/leaderboard').catch(function(){ return null; }),
    ]).then(function(r){
      state.people = r[0].people || [];
      state.connections = r[1].connections || [];
      state.board = r[2];
    });
  }
  function loadThread(id){
    return api('/networking/connections/' + encodeURIComponent(id) + '/messages')
      .then(function(d){ state.msgs = d.messages || []; });
  }
  function loadLocations(){
    if (state.locations) return Promise.resolve();
    return api('/meetings/locations').then(function(l){ state.locations = l; })
      .catch(function(){ state.locations = []; });
  }

  // ---- my meetings -------------------------------------------------------
  function meetingCard(m){
    var other = m.direction === 'outgoing' ? m.to : m.from;
    var acts = [];
    if (m.status === 'pending' && m.direction === 'incoming') {
      acts.push(['accept','primary',S.accept]);
      if (state.settings.exhibitor_approval || state.me.kind !== 'exhibitor') {
        acts.push(['decline','danger',S.decline]);
        acts.push(['propose','',S.suggest]);
      }
    }
    if (m.status === 'proposed' && m.direction === 'outgoing') {
      acts.push(['accept','primary',S.accept]); acts.push(['decline','danger',S.decline]);
    }
    if (m.status === 'pending' || m.status === 'confirmed' || m.status === 'proposed') {
      acts.push(['cancel','danger',S.cancel]);
    }
    return '<div class="mt-card" id="m-' + esc(m.id) + '">' +
      '<div class="mt-when">' + esc(span(m)) +
        '<span class="mt-pill mt-' + esc(m.status) + '">' + esc(S[m.status] || m.status) + '</span></div>' +
      '<h3>' + esc(other.name || '') + '</h3>' +
      '<div class="mt-meta">' + esc(m.direction === 'incoming' ? S.incoming : S.outgoing) +
        (m.location ? ' \\u00B7 ' + esc(m.location) : '') + '</div>' +
      (m.note ? '<div class="mt-quote">\\u201C' + esc(m.note) + '\\u201D</div>' : '') +
      (m.response_note ? '<div class="mt-quote">\\u201C' + esc(m.response_note) + '\\u201D</div>' : '') +
      (m.status === 'proposed' && m.proposed_starts_at
        ? '<div class="mt-meta"><strong>' + esc(S.proposed) + ':</strong> ' +
          esc(dayOf(m.proposed_starts_at) + ' \\u00B7 ' + timeOf(m.proposed_starts_at)) + '</div>' : '') +
      (acts.length ? '<div class="mt-acts">' + acts.map(function(a){
        return '<button class="' + a[1] + '" data-act="' + a[0] + '" data-id="' + esc(m.id) + '">' + esc(a[2]) + '</button>';
      }).join('') + '</div>' : '') +
    '</div>';
  }

  function renderMine(){
    if (!state.meetings.length) {
      return '<div class="mt-note"><div class="mt-mark">\\u{1F91D}</div><h2>' + esc(S.none) +
             '</h2><p>' + esc(S.noneBody) + '</p></div>';
    }
    return state.meetings.map(meetingCard).join('');
  }

  // ---- booking -----------------------------------------------------------
  function partyCard(p){
    var key = p.kind + ':' + p.id;
    var slots = p.slots || [];
    var chosen = picks.filter(function(x){ return x.exhibitor_id === p.id; }).map(function(x){ return x.starts_at; });
    var byDay = {}, order = [];
    slots.forEach(function(s){ var d = dayOf(s.starts_at); if (!byDay[d]) { byDay[d] = []; order.push(d); } byDay[d].push(s); });
    return '<div class="mt-card" data-party="' + esc(key) + '">' +
      '<div class="mt-row">' +
        (p.logo_url ? '<img class="mt-logo" src="' + esc(p.logo_url) + '" alt="" />' : '') +
        '<div class="mt-grow"><h3>' + esc(p.name) + '</h3>' +
          '<div class="mt-meta">' + esc(p.attendee_type || p.description || '') + '</div></div>' +
      '</div>' +
      // Why this person, in their words not a percentage. A score nobody can
      // read is a score nobody trusts.
      ((p.reasons || []).length
        ? '<div class="mt-why">' + p.reasons.map(function(r){ return '<span>' + esc(r) + '</span>'; }).join('') + '</div>'
        : '') +
      (p.ai_note ? '<div class="mt-ai">' + esc(p.ai_note) + '</div>' : '') +
      (!slots.length ? '<div class="mt-meta" style="margin-top:8px">' + esc(S.noSlots) + '</div>' :
        // Closed by default: the search returns a list of companies, and a list
        // you have to scroll past a hundred quarter-hours to read is not a list.
        // Anything already picked forces its own card open, or the pick would be
        // invisible behind a shut accordion.
        '<details class="mt-acc"' + (accOpen[key] || chosen.length ? ' open' : '') + '>' +
        '<summary data-acc="' + esc(key) + '">' + esc(S.slotsAvail.replace('{n}', slots.length)) +
          (order.length ? ' \\u00B7 ' + esc(order[0]) : '') + '</summary>' +
        order.slice(0,4).map(function(d){
          return '<div class="mt-day">' + esc(d) + '</div><div class="mt-slots">' +
            byDay[d].slice(0,24).map(function(s){
              var on = PICK && chosen.indexOf(s.starts_at) > -1;
              return '<button class="mt-slot' + (on ? ' on' : '') + '" data-slot="' + esc(s.starts_at) +
                '" data-kind="' + esc(p.kind) + '" data-id="' + esc(p.id) + '" data-name="' + esc(p.name) + '">' +
                esc(timeOf(s.starts_at)) + '</button>';
            }).join('') + '</div>';
        }).join('') + '</details>') +
    '</div>';
  }

  function renderBook(){
    var head = (PICK ? '<div class="mt-tip">' + esc(S.pickHint) +
                 (picks.length ? ' <strong>' + esc(S.picked.replace('{n}', picks.length)) + '</strong>' : '') + '</div>' : '') +
      '<input type="search" id="mt-q" placeholder="' + esc(S.search) + '" value="' + esc(q) + '" />';
    // Nothing loads until a name is typed. Every party's diary at once is a page
    // nobody reads, and the slots for a whole floor are the payload this widget
    // exists to avoid shipping.
    if (!q) {
      return head + '<div class="mt-note"><div class="mt-mark">\\u{1F50D}</div><h2>' + esc(S.searchFirst) +
             '</h2><p>' + esc(S.searchFirstBody) + '</p></div>';
    }
    if (!state.parties) return head + '<div class="mt-note"><p>\\u2026</p></div>';
    if (!state.parties.length) {
      return head + '<div class="mt-note"><div class="mt-mark">\\u{1F50D}</div><h2>' + esc(S.noOne) +
             '</h2><p>' + esc(S.noOneBody) + '</p></div>';
    }
    return head + state.parties.map(partyCard).join('');
  }

  // ---- people ------------------------------------------------------------
  // One tab, one job: the humans. Connections first because a pending request
  // is the only thing here that is waiting on you.
  function connRow(c){
    var pending = c.status === 'pending';
    var mine = c.outgoing;
    return '<div class="mt-card"><div class="mt-person">' +
      (c.other_photo ? '<img class="mt-av" src="' + esc(c.other_photo) + '" alt="" />' : '<div class="mt-av"></div>') +
      '<div class="mt-grow"><h3>' + esc(c.other_name) +
        (c.last_message_at ? '<span class="mt-dot"></span>' : '') + '</h3>' +
        '<div class="mt-meta">' + esc(c.other_headline || '') + '</div></div>' +
      '</div>' +
      '<div class="mt-acts">' +
        (pending && !mine
          ? '<button class="primary" data-conn="' + esc(c.id) + '" data-do="accept">' + esc(S.accept2) + '</button>' +
            '<button data-conn="' + esc(c.id) + '" data-do="decline">' + esc(S.ignore) + '</button>'
          : pending
            ? '<button disabled>' + esc(S.requested) + '</button>'
            : '<button class="primary" data-thread="' + esc(c.id) + '">' + esc(S.message) +
              (c.messages ? ' (' + c.messages + ')' : '') + '</button>') +
      '</div></div>';
  }

  function personRow(p, connectedIds){
    var known = connectedIds[String(p.id)];
    return '<div class="mt-card"><div class="mt-person">' +
      (p.photo_url ? '<img class="mt-av" src="' + esc(p.photo_url) + '" alt="" />' : '<div class="mt-av"></div>') +
      '<div class="mt-grow"><h3>' + esc(p.name) + '</h3>' +
        '<div class="mt-meta">' + esc([p.headline, p.attendee_type].filter(Boolean).join(' · ')) + '</div>' +
        ((p.interests || []).length
          ? '<div class="mt-why">' + p.interests.slice(0, 4).map(function(i){ return '<span>' + esc(i) + '</span>'; }).join('') + '</div>'
          : '') +
      '</div></div>' +
      '<div class="mt-acts">' +
        (known
          ? '<button disabled>' + esc(known === 'pending' ? S.requested : S.connect) + '</button>'
          : '<button class="primary" data-connect="' + esc(p.id) + '">' + esc(S.connect) + '</button>') +
      '</div></div>';
  }

  // ---- the leaderboard -----------------------------------
  // Loaded with the People tab because that is where someone already is when
  // they wonder how they are doing. Absent entirely when the organizer has not
  // switched it on: the endpoint 404s and this stays null.
  function boardHtml(){
    if (!state.board) return '';
    var b = state.board;
    var me = b.me;
    return '<div class="mt-day">' + esc(S.leaderboard) + '</div>' +
      (me
        ? '<div class="mt-card"><div class="mt-row">' +
            '<div class="mt-grow"><h3>' + esc(S.yourPlace) + ' ' + me.place + '</h3>' +
            '<div class="mt-meta">' + me.score + ' ' + esc(S.points) + ' · ' +
              [me.counts.booth_visit ? me.counts.booth_visit + ' ' + S.stands : null,
               me.counts.session_checkin ? me.counts.session_checkin + ' ' + S.sessionsAttended : null,
               me.counts.connection ? me.counts.connection + ' ' + S.connections : null]
                .filter(Boolean).join(' · ') + '</div></div></div></div>'
        : '<div class="mt-card"><div class="mt-meta">' + esc(S.notPlayingYet) + '</div></div>') +
      b.board.map(function(r){
        var mine = me && r.place === me.place && r.score === me.score;
        return '<div class="mt-card"' + (mine ? ' style="border-color:var(--mt-primary)"' : '') + '>' +
          '<div class="mt-person">' +
            '<div class="mt-av" style="display:flex;align-items:center;justify-content:center;font-weight:800">' + r.place + '</div>' +
            '<div class="mt-grow"><h3>' + esc(r.name) + '</h3>' +
            '<div class="mt-meta">' + r.score + ' ' + esc(S.points) + '</div></div>' +
          '</div></div>';
      }).join('');
  }

  function renderPeople(){
    if (state.thread) return renderThread();
    var head = '<input type="search" id="mt-pq" placeholder="' + esc(S.findPeople) + '" value="' + esc(pq) + '" />';
    if (!state.people) return head + '<div class="mt-note"><p>\u2026</p></div>';

    // A connection in ANY state means "do not offer Connect again" — the pair
    // index would refuse it anyway, and a button that always errors is worse
    // than no button.
    var byId = {};
    state.connections.forEach(function(c){ byId[String(c.other_id)] = c.status; });

    var waiting = state.connections.filter(function(c){ return c.status === 'pending' && !c.outgoing; });
    var rest    = state.connections.filter(function(c){ return !(c.status === 'pending' && !c.outgoing); });

    return head +
      (waiting.length ? '<div class="mt-day">' + esc(S.waitingOnYou) + '</div>' + waiting.map(connRow).join('') : '') +
      (rest.length ? '<div class="mt-day">' + esc(S.myConnections) + '</div>' + rest.map(connRow).join('') : '') +
      '<div class="mt-day">' + esc(S.people) + '</div>' +
      (state.people.length
        ? state.people.map(function(p){ return personRow(p, byId); }).join('')
        : '<div class="mt-note"><p>' + esc(S.nobodyYet) + '</p></div>') +
      boardHtml();
  }

  function renderThread(){
    var c = state.connections.filter(function(x){ return String(x.id) === String(state.thread); })[0] || {};
    return '<div class="mt-acts" style="margin:0 0 10px"><button data-back="1">' + esc(S.back) + '</button></div>' +
      '<h3 style="margin:0 0 2px">' + esc(c.other_name || '') + '</h3>' +
      '<div class="mt-meta">' + esc(c.other_headline || '') + '</div>' +
      '<div class="mt-thread">' + state.msgs.map(function(m){
        return '<div class="mt-bub' + (m.mine ? ' me' : '') + '">' + esc(m.body) +
          '<time>' + esc(fmt(m.created_at, {hour:'2-digit', minute:'2-digit'})) + '</time></div>';
      }).join('') + '</div>' +
      '<div class="mt-send"><textarea id="mt-msg" rows="1" placeholder="' + esc(S.typeHere) + '"></textarea>' +
      '<button class="mt-slot" data-send="1">' + esc(S.send) + '</button></div>';
  }

  // ---- availability ------------------------------------------------------
  // Windows are edited as date + start time + end time, which is how people
  // actually describe them ("Tuesday 10 to 1"), and reassembled into
  // timestamps on save.
  function parts(iso){
    var d = new Date(iso);
    if (isNaN(d)) return { date:'', time:'' };
    // Rendered in the EVENT's timezone, so an exhibitor editing from another
    // country sets hall hours, not their own.
    var f = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year:'numeric', month:'2-digit', day:'2-digit' });
    var g = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour:'2-digit', minute:'2-digit', hour12:false });
    return { date: f.format(d), time: g.format(d) };
  }
  function renderDiary(){
    var w = state.availability.windows || [];
    var rows = w.map(function(x, i){
      var a = parts(x.starts_at), b = parts(x.ends_at);
      return '<div class="mt-win" data-win="' + i + '">' +
        '<input type="date" data-f="date" value="' + esc(a.date) + '" />' +
        '<input type="time" data-f="from" value="' + esc(a.time) + '" />' +
        '<input type="time" data-f="to" value="' + esc(b.time) + '" />' +
        '<button data-del="' + i + '" aria-label="' + esc(S.cancel) + '">\\u00D7</button></div>';
    }).join('');
    return '<div class="mt-card">' +
      (state.availability.is_default ? '<div class="mt-tip">' + esc(S.defaultDiary) + '</div>' : '') +
      '<div class="mt-meta" style="margin-bottom:10px">' + esc(S.tzNote) + '</div>' +
      rows +
      '<div class="mt-acts"><button data-add="1">' + esc(S.addWindow) + '</button>' +
      '<button class="primary" data-save-diary="1">' + esc(S.save) + '</button></div></div>' +
    '<div class="mt-card">' +
      '<label>' + esc(S.length) + '</label>' +
      '<input type="number" id="mt-len" min="5" max="480" step="5" value="' +
        esc(state.prefs.slot_minutes || state.settings.slot_minutes || 30) + '"' +
        (state.settings.force_slot_minutes ? ' disabled' : '') + ' />' +
      (state.settings.force_slot_minutes ? '<div class="mt-meta">' + esc(S.forced) + '</div>' : '') +
      (state.prefs.capacity != null
        ? '<label style="margin-top:14px">' + esc(S.tables) + '</label>' +
          '<input type="number" id="mt-cap" min="1" max="50" step="1" value="' + esc(state.prefs.capacity) + '" />' +
          '<div class="mt-meta">' + esc(S.tablesNote) + '</div>'
        : '') +
      '<label style="margin-top:14px"><input type="checkbox" id="mt-opt" style="width:auto"' +
        (state.prefs.opt_out ? ' checked' : '') + '/> ' + esc(S.optOut) + '</label>' +
      '<div class="mt-acts"><button class="primary" data-save-prefs="1">' + esc(S.save) + '</button></div></div>';
  }

  // ---- shell -------------------------------------------------------------
  function render(){
    var strip = [['mine',S.mine],['book',S.book]];
    if (NET) strip.push(['people', S.people]);
    strip.push(['diary', S.diary]);
    var tabs = PICK ? '' : '<div class="mt-tabs">' +
      strip.map(function(x){
        return '<button data-tab="' + x[0] + '"' + (tab === x[0] ? ' class="on"' : '') + '>' + esc(x[1]) + '</button>';
      }).join('') + '</div>';
    var body = tab === 'mine' ? renderMine()
             : tab === 'book' ? renderBook()
             : tab === 'people' ? renderPeople()
             : renderDiary();
    root.innerHTML = tabs + body;
    if (FOCUS) { var el = document.getElementById('m-' + FOCUS); if (el) el.scrollIntoView({block:'center'}); FOCUS = null; }
  }

  // ---- actions -----------------------------------------------------------
  function respond(id, action){
    if (action === 'propose') return openPropose(id);
    api('/meetings/' + encodeURIComponent(id) + '/respond', { method:'POST', body:{ action: action } })
      .then(function(){ showErr(''); return loadMine(); }).then(render)
      .catch(function(e){ showErr(e.message); });
  }

  function modal(html){
    var bg = document.getElementById('mt-modal-bg');
    document.getElementById('mt-modal').innerHTML = html;
    bg.classList.add('on');
    bg.onclick = function(e){ if (e.target === bg) bg.classList.remove('on'); };
  }
  function closeModal(){ document.getElementById('mt-modal-bg').classList.remove('on'); }

  function openPropose(id){
    var m = state.meetings.filter(function(x){ return x.id === id; })[0];
    if (!m) return;
    var p = parts(m.starts_at);
    modal('<h3>' + esc(S.suggest) + '</h3>' +
      '<label>' + esc(S.whenSuggest) + '</label>' +
      '<div class="mt-win"><input type="date" id="pp-date" value="' + esc(p.date) + '" />' +
      '<input type="time" id="pp-time" value="' + esc(p.time) + '" /></div>' +
      '<label>' + esc(S.note) + '</label><textarea id="pp-note" rows="3"></textarea>' +
      '<div class="mt-acts"><button data-close="1">' + esc(S.close) + '</button>' +
      '<button class="primary" id="pp-go">' + esc(S.confirm) + '</button></div>');
    document.getElementById('pp-go').onclick = function(){
      var at = wall(document.getElementById('pp-date').value, document.getElementById('pp-time').value);
      if (!at) return showErr(S.failed);
      api('/meetings/' + encodeURIComponent(id) + '/respond', { method:'POST', body:{
        action:'propose', proposed_starts_at_local: at, response_note: document.getElementById('pp-note').value || null,
      }}).then(function(){ closeModal(); showErr(''); return loadMine(); }).then(render)
        .catch(function(e){ showErr(e.message); });
    };
  }

  // A date and a time as typed, joined into 'YYYY-MM-DDTHH:MM'. Everything the
  // page sends is wall clock on the VENUE's clock, and the server resolves it
  // with Postgres' AT TIME ZONE — the browser deliberately does no timezone
  // maths at all, because the offset trick it would have to use is an hour out
  // across a DST changeover and would be a second copy of a rule the server
  // already owns.
  function wall(date, time){ return (date && time) ? date + 'T' + time : null; }

  function openBook(kind, id, name, startsAt){
    loadLocations().then(function(){
      var opts = (state.locations || []).map(function(l){
        return '<option value="' + esc(l.kind + ':' + l.id) + '">' + esc(l.label) + '</option>';
      }).join('');
      modal('<h3>' + esc(S.withWhom) + ' ' + esc(name) + '</h3>' +
        '<div class="mt-meta">' + esc(dayOf(startsAt) + ' \\u00B7 ' + timeOf(startsAt)) + '</div>' +
        '<label>' + esc(S.where) + '</label>' +
        '<select id="bk-loc"><option value="">\\u2014</option>' + opts + '</select>' +
        '<input type="text" id="bk-locfree" placeholder="' + esc(S.where) + '" style="margin-top:6px" />' +
        '<label>' + esc(S.note) + '</label><textarea id="bk-note" rows="3"></textarea>' +
        (!state.settings.exhibitor_approval && kind === 'exhibitor'
          ? '<div class="mt-meta" style="margin-top:8px">' + esc(S.autoConfirm) + '</div>' : '') +
        '<div class="mt-acts"><button data-close="1">' + esc(S.close) + '</button>' +
        '<button class="primary" id="bk-go">' + esc(S.confirm) + '</button></div>');
      // Choosing a place fills the free-text box, so the label the other side
      // reads always matches the ref that was stored.
      var sel = document.getElementById('bk-loc'), free = document.getElementById('bk-locfree');
      sel.onchange = function(){ free.value = sel.options[sel.selectedIndex].text === '\\u2014' ? '' : sel.options[sel.selectedIndex].text; };
      document.getElementById('bk-go').onclick = function(){
        var ref = null;
        if (sel.value) { var p2 = sel.value.split(':'); ref = { kind: p2[0], id: p2.slice(1).join(':') }; }
        api('/meetings', { method:'POST', body:{
          with_kind: kind, with_id: id, starts_at: startsAt,
          location: free.value || null, location_ref: ref, note: document.getElementById('bk-note').value || null,
        }}).then(function(){
          closeModal(); showErr(''); tab = 'mine';
          return Promise.all([loadMine(), loadDirectory(currentQuery())]);
        }).then(render).catch(function(e){ showErr(e.message); });
      };
    });
  }

  function currentQuery(){ var q = document.getElementById('mt-q'); return q ? q.value : ''; }

  // ---- pick mode: report picks to the registration form ------------------
  function reportPicks(){
    try {
      window.parent.postMessage({ type:'evenclo:meetings', picks: picks.map(function(p){
        return { exhibitor_id: p.exhibitor_id, starts_at: p.starts_at, name: p.name };
      }) }, '*');
    } catch (e) {}
  }

  // ---- events ------------------------------------------------------------
  document.addEventListener('click', function(e){
    var el = e.target.closest ? e.target.closest('[data-tab],[data-act],[data-slot],[data-acc],[data-add],[data-del],[data-save-diary],[data-save-prefs],[data-close]') : null;
    if (!el) return;
    if (el.dataset.close !== undefined) return closeModal();
    if (el.dataset.acc !== undefined) {
      // <details> opens itself — all this does is remember which ones are open,
      // because picking a slot re-renders the whole list and an accordion that
      // snapped shut on every tap would be unusable. The default action runs
      // after this handler, so .open is still the OLD value here.
      accOpen[el.dataset.acc] = !el.parentNode.open;
      return;
    }
    if (el.dataset.tab) {
      tab = el.dataset.tab;
      state.thread = null; stopPoll();
      // Each tab fetches what it needs the first time it is opened, not on load
      // — the suggestions call ranks the whole directory and nobody who came
      // here to answer one request should pay for it.
      if (tab === 'book' && NET && !q && !state.suggestions) {
        return loadSuggestions().then(render).catch(function(x){ showErr(x.message); });
      }
      if (tab === 'people' && !state.people) {
        return loadPeople('').then(render).catch(function(x){ showErr(x.message); });
      }
      // Saving a diary or a preference drops the cached directory, because both
      // change what the slots are. Only refetch if a search is actually open.
      if (tab === 'book' && q && !state.parties) return loadDirectory(q).then(render).catch(function(x){ showErr(x.message); });
      return render();
    }
    if (el.dataset.act) return respond(el.dataset.id, el.dataset.act);
    if (el.dataset.slot) {
      var kind = el.dataset.kind, id = el.dataset.id, name = el.dataset.name, at = el.dataset.slot;
      if (!PICK) return openBook(kind, id, name, at);
      // Pick mode: toggle, one slot per exhibitor — a second slot with the same
      // company is almost always a misclick, and the form has no way to explain
      // two of them.
      var had = picks.filter(function(p){ return p.exhibitor_id === id && p.starts_at === at; }).length;
      picks = picks.filter(function(p){ return p.exhibitor_id !== id; });
      if (!had) picks.push({ exhibitor_id: id, starts_at: at, name: name });
      reportPicks(); return render();
    }
    if (el.dataset.connect) {
      el.disabled = true; showErr('');
      return api('/networking/connections', { method:'POST', body:{ registrant_id: el.dataset.connect } })
        .then(function(){ return loadPeople(pq); }).then(render)
        .catch(function(x){ showErr(x.message); el.disabled = false; });
    }
    if (el.dataset.conn) {
      el.disabled = true; showErr('');
      return api('/networking/connections/' + encodeURIComponent(el.dataset.conn),
                 { method:'PATCH', body:{ action: el.dataset.do } })
        .then(function(){ return loadPeople(pq); }).then(render)
        .catch(function(x){ showErr(x.message); el.disabled = false; });
    }
    if (el.dataset.thread) {
      state.thread = el.dataset.thread; state.msgs = [];
      return loadThread(state.thread).then(function(){ render(); startPoll(); })
        .catch(function(x){ showErr(x.message); });
    }
    if (el.dataset.back) { state.thread = null; stopPoll(); return render(); }
    if (el.dataset.send) {
      var box = document.getElementById('mt-msg');
      var body = box ? box.value.trim() : '';
      if (!body) return;
      el.disabled = true;
      return api('/networking/connections/' + encodeURIComponent(state.thread) + '/messages',
                 { method:'POST', body:{ body: body } })
        .then(function(m){ if (box) box.value = ''; state.msgs.push(m); render(); startPoll(); })
        .catch(function(x){ showErr(x.message); el.disabled = false; });
    }
    if (el.dataset.add !== undefined) {
      var base = new Date(); base.setMinutes(0,0,0); base.setHours(base.getHours()+1);
      state.availability.windows = (state.availability.windows || []).concat([{
        id:null, starts_at: base.toISOString(), ends_at: new Date(base.getTime()+3*3600e3).toISOString(),
      }]);
      state.availability.is_default = false;
      return render();
    }
    if (el.dataset.del !== undefined) {
      state.availability.windows.splice(Number(el.dataset.del), 1);
      state.availability.is_default = false;
      return render();
    }
    if (el.dataset.saveDiary !== undefined) {
      var out = [];
      [].forEach.call(document.querySelectorAll('.mt-win[data-win]'), function(row){
        var d = row.querySelector('[data-f=date]').value;
        var f = row.querySelector('[data-f=from]').value;
        var t2 = row.querySelector('[data-f=to]').value;
        // Sent as the date and the two times the person typed. The venue's
        // clock is the only clock; the server turns it into an instant.
        if (d && f && t2) out.push({ date: d, from: f, to: t2 });
      });
      return api('/meetings/availability', { method:'PUT', body:{ windows: out } })
        .then(function(r){ state.availability = r; state.parties = null; showErr(''); render(); })
        .catch(function(x){ showErr(x.message); });
    }
    if (el.dataset.savePrefs !== undefined) {
      var len = document.getElementById('mt-len');
      return api('/meetings/prefs', { method:'PATCH', body:{
        slot_minutes: len && len.value ? Number(len.value) : null,
        opt_out: document.getElementById('mt-opt').checked,
        capacity: document.getElementById('mt-cap') ? Number(document.getElementById('mt-cap').value) : undefined,
      }}).then(function(r){ state.prefs = r; state.parties = null; showErr(''); render(); })
        .catch(function(x){ showErr(x.message); });
    }
  });

  // Search is debounced against the directory rather than filtered in the
  // browser: the list carries every party's slots, and shipping all of them to
  // filter client-side is the payload we are trying to avoid.
  var qTimer = null;
  // render() rebuilds the input, so the caret has to be put back after it.
  // No websockets anywhere in this product, and a chat that only updates when
  // you reopen it is not a chat. Five seconds, and ONLY while a thread is on
  // screen — closing it stops the timer rather than leaving one per open.
  function startPoll(){
    stopPoll();
    poll = setInterval(function(){
      if (!state.thread) return stopPoll();
      var before = state.msgs.length;
      loadThread(state.thread).then(function(){
        // Redraw ONLY when something arrived: render() rebuilds the body, and
        // rebuilding it under someone's fingers empties the box they are
        // typing in.
        if (state.thread && state.msgs.length !== before) render();
      }).catch(function(){});
    }, 5000);
  }
  function stopPoll(){ if (poll) { clearInterval(poll); poll = null; } }

  function renderKeepingCaret(){
    render();
    var el = document.getElementById('mt-q');
    if (el) { el.focus(); el.setSelectionRange(q.length, q.length); }
  }
  document.addEventListener('input', function(e){
    if (e.target.id === 'mt-pq') {
      clearTimeout(qTimer);
      pq = e.target.value;
      qTimer = setTimeout(function(){
        loadPeople(pq).then(function(){
          render();
          var el = document.getElementById('mt-pq');
          if (el) { el.focus(); el.setSelectionRange(pq.length, pq.length); }
        }).catch(function(x){ showErr(x.message); });
      }, 300);
      return;
    }
    if (e.target.id !== 'mt-q') return;
    clearTimeout(qTimer);
    q = e.target.value;
    // Cleared search goes straight back to the prompt — no request, no wait.
    if (!q) { state.parties = null; return renderKeepingCaret(); }
    qTimer = setTimeout(function(){
      loadDirectory(q).then(renderKeepingCaret).catch(function(x){ showErr(x.message); });
    }, 300);
  });

  // ---- boot --------------------------------------------------------------
  // Whether an exhibitor session exists can only be answered by the server —
  // the cookie is httpOnly — so there is one path: ask, and show the sign-in
  // note if the answer is no.
  if (PICK) {
    render();
  } else {
    loadMine().then(function(){
      // Whatever tab we are opening on has to have its data before the first
      // paint, or the deep link lands on a spinner that never resolves.
      if (tab === 'people') return loadPeople('');
      if (tab === 'book' && NET) return loadSuggestions();
    }).then(render).catch(function(e){
      root.innerHTML = '<div class="mt-tip">' + esc(e.message || S.signIn) + '</div>';
    });
  }
})();
</script>`;

  // portal-skin.css only for the exhibitor's own view (no ?t=, no pick): they
  // arrive here from the portal and the two must not be two themes. An
  // attendee's link and the card iframed into the registration form stay on the
  // event's branding.
  return `<!DOCTYPE html>
<html lang="${esc(L)}" dir="${dirFor(L)}">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
<meta name="robots" content="noindex" />
<title>${esc(T('Meetings'))} — ${esc(event.title || '')}</title>
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link href="${esc(gfUrl)}" rel="stylesheet" />
<style>${css}</style>
${!token && !pick ? `<link rel="stylesheet" href="/portal-skin.css" />` : ''}
${embed ? `<style>html, body { background: transparent !important; } .mt-wrap { padding: 0 0 8px; } .mt-tabs { position: static; }</style>` : ''}
</head>
<body><div class="mt-wrap">${embed ? '' : `
  <div class="mt-head">
    <h1>${esc(T('Meetings'))}</h1>
    <p>${esc(event.title || '')}</p>
  </div>`}${body}</div>${script}
</body>
</html>`;
}
