// live-renderer.js
// The in-room page, at /live/:sessionId?t=<qr_code> on an event subdomain.
// Same contract as agenda-renderer.js, survey-renderer.js and
// seating-renderer.js: a pure function, branding off the event row, client JS
// in a template literal.
//
// Phone-first for the same reason the agenda is, only more so — this is read
// with one hand, in a dark room, while somebody is talking. So: big tap
// targets, no horizontal anything, and the ask box pinned to the bottom where
// a thumb already is.
//
// The poll is an IFRAME onto /survey/:id?embed=1 — the same widget the survey
// page, the page-editor preview and the mobile app sit on. This page never
// renders a question or accepts a vote; it listens for the widget's
// 'evc-survey-done' postMessage and swaps in the results. One widget, no fork.

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const escAttr = esc;
import { scriptJson } from './script-json.js';
import { t, dirFor, fontFor } from './i18n.js';

const LIVE_CSS = `
:root {
  --lv-primary: PRIMARY;
  --lv-accent:  ACCENT;
  --lv-bg:      BG;
  --lv-surface: SURFACE;
  --lv-text:    TEXT;
  --lv-muted:   color-mix(in srgb, TEXT 55%, transparent);
  --lv-line:    color-mix(in srgb, TEXT 14%, transparent);
}
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: var(--lv-bg); color: var(--lv-text); font-family: FONT;
  -webkit-text-size-adjust: 100%; }
/* The ask box is fixed to the bottom, so the list needs room to scroll past it. */
.lv-wrap { max-width: 620px; margin: 0 auto; padding: 20px 14px 120px; }

.lv-head { margin-bottom: 16px; }
.lv-head .lv-kicker { font-size: 11.5px; font-weight: 800; text-transform: uppercase; letter-spacing: .07em;
  color: var(--lv-primary); margin: 0 0 4px; }
.lv-head h1 { font-size: 21px; font-weight: 800; margin: 0 0 4px; line-height: 1.3; }
.lv-head p { color: var(--lv-muted); font-size: 13px; margin: 0; }

.lv-poll { border: 2px solid var(--lv-primary); border-radius: 16px; overflow: hidden; margin-bottom: 18px; }
.lv-poll-head { background: var(--lv-primary); color: #fff; padding: 10px 15px; font-size: 12.5px; font-weight: 800;
  text-transform: uppercase; letter-spacing: .06em; display: flex; justify-content: space-between; align-items: center; gap: 10px; }
.lv-poll iframe { width: 100%; border: 0; display: block; background: var(--lv-bg); }
.lv-res { padding: 16px 18px; background: var(--lv-surface); }
.lv-res h3 { font-size: 15px; font-weight: 700; margin: 0 0 12px; }
.lv-bar { margin-bottom: 11px; }
.lv-bar-top { display: flex; justify-content: space-between; font-size: 13px; font-weight: 600; margin-bottom: 4px; gap: 10px; }
.lv-bar-top span:last-child { color: var(--lv-muted); font-variant-numeric: tabular-nums; flex: 0 0 auto; }
.lv-bar-track { height: 9px; border-radius: 999px; background: color-mix(in srgb, var(--lv-text) 10%, transparent); overflow: hidden; }
.lv-bar-fill { height: 100%; background: var(--lv-primary); border-radius: 999px; transition: width .4s ease; }
.lv-res-foot { font-size: 12px; color: var(--lv-muted); margin: 12px 0 0; }

.lv-tabs { display: flex; gap: 7px; margin-bottom: 12px; }
.lv-tabs button { flex: 1; border: 1px solid var(--lv-line); background: transparent; color: var(--lv-text);
  border-radius: 10px; padding: 10px; font-size: 13px; font-weight: 700; cursor: pointer; font-family: inherit; min-height: 42px; }
.lv-tabs button.on { background: color-mix(in srgb, var(--lv-primary) 12%, transparent);
  border-color: var(--lv-primary); color: var(--lv-primary); }

.lv-q { display: flex; gap: 0; background: var(--lv-surface); border: 1px solid var(--lv-line);
  border-radius: 14px; margin-bottom: 9px; overflow: hidden; }
.lv-q-body { flex: 1; padding: 13px 14px; min-width: 0; }
.lv-q-body p { margin: 0 0 6px; font-size: 14.5px; line-height: 1.45; overflow-wrap: anywhere; }
.lv-q-meta { font-size: 12px; color: var(--lv-muted); }
.lv-answered { display: inline-block; font-size: 10.5px; font-weight: 800; text-transform: uppercase;
  letter-spacing: .05em; border-radius: 999px; padding: 3px 8px; margin-inline-end: 7px;
  background: color-mix(in srgb, var(--lv-accent) 22%, transparent); color: var(--lv-text); }
/* The whole right edge again, same reasoning as the agenda's save button. */
.lv-vote { flex: 0 0 62px; border: 0; border-inline-start: 1px solid var(--lv-line); background: transparent;
  color: var(--lv-muted); cursor: pointer; font-family: inherit; display: flex; flex-direction: column;
  align-items: center; justify-content: center; gap: 1px; font-size: 15px; line-height: 1; }
.lv-vote b { font-size: 14px; font-weight: 800; font-variant-numeric: tabular-nums; }
.lv-vote.on { background: color-mix(in srgb, var(--lv-primary) 12%, transparent); color: var(--lv-primary); }
.lv-vote:disabled { opacity: .4; }

.lv-ask { position: fixed; inset-block-end: 0; inset-inline: 0; background: var(--lv-bg);
  border-top: 1px solid var(--lv-line); padding: 10px 14px calc(10px + env(safe-area-inset-bottom)); }
.lv-ask-inner { max-width: 620px; margin: 0 auto; }
.lv-ask-row { display: flex; gap: 8px; align-items: flex-end; }
.lv-ask textarea { flex: 1; border: 1px solid var(--lv-line); background: var(--lv-surface); color: var(--lv-text);
  border-radius: 12px; padding: 11px 13px; font-size: 15px; font-family: inherit; resize: none; height: 46px;
  max-height: 120px; line-height: 1.4; }
.lv-ask textarea:focus { outline: 2px solid var(--lv-primary); outline-offset: -1px; height: 84px; }
.lv-ask button { flex: 0 0 auto; background: var(--lv-primary); color: #fff; border: 0; border-radius: 12px;
  padding: 0 18px; height: 46px; font-size: 14px; font-weight: 700; cursor: pointer; font-family: inherit; }
.lv-ask button[disabled] { opacity: .5; }
.lv-ask-opt { display: flex; align-items: center; gap: 7px; font-size: 12.5px; color: var(--lv-muted); margin-top: 8px; }
.lv-ask-opt input { width: 16px; height: 16px; }
.lv-ask-note { font-size: 12.5px; color: var(--lv-muted); text-align: center; line-height: 1.5; }
.lv-err { color: #b3261e; font-size: 12.5px; font-weight: 600; margin-top: 7px; }

.lv-note { text-align: center; padding: 40px 18px; }
.lv-note .lv-mark { font-size: 32px; line-height: 1; margin-bottom: 11px; }
.lv-note h2 { font-size: 17px; font-weight: 800; margin: 0 0 6px; }
.lv-note p { color: var(--lv-muted); font-size: 13.5px; margin: 0; line-height: 1.55; }
`;

export function renderLiveHtml({
  event, session, polls = [], questions = [], viewer = null, token = null, lang = 'en',
}) {
  const L = lang === 'ar' && event.arabic_enabled !== false ? 'ar' : 'en';
  const T = (s) => t(L, s);
  const font = fontFor(L, event.font_family || 'Inter');
  const gfUrl = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(font)}:wght@400;600;700;800&display=swap`;

  const css = LIVE_CSS
    .replace(/PRIMARY/g, event.primary_color || '#624185')
    .replace(/ACCENT/g, event.accent_color || '#FFA345')
    .replace(/BG/g, event.bg_color || '#ffffff')
    .replace(/SURFACE/g, event.surface_color || '#f7f7fa')
    .replace(/TEXT/g, event.text_color || '#1a1a1a')
    .replace('FONT', `'${font}', sans-serif`);

  const STR = {
    live: T('Live now'), poll: T('Poll'), results: T('Results'),
    votes: T('votes'), responses: T('responses'),
    top: T('Top questions'), recent: T('Most recent'),
    none: T('No questions yet — ask the first one.'),
    qaOff: T('Questions are closed for this session.'),
    ask: T('Ask'), placeholder: T('Ask a question…'),
    hideName: T('Do not show my name on screen'),
    hideNote: T('The organizer can still see who asked.'),
    sending: T('Sending…'),
    pending: T('Sent. A moderator will let it through before the room sees it.'),
    thanks: T('Your question is on the wall.'),
    needLink: T('Open the personal link from your email to ask a question or vote.'),
    failed: T('That did not go through. Check your connection and try again.'),
    answered: T('Answered'),
    resultsLocked: T('Answer the poll to see how the room voted.'),
  };

  return `<!DOCTYPE html>
<html lang="${escAttr(L)}" dir="${dirFor(L)}">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
<meta name="robots" content="noindex" />
<title>${esc(session.title || T('Live'))} — ${esc(event.title || '')}</title>
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link href="${escAttr(gfUrl)}" rel="stylesheet" />
<style>${css}</style>
</head>
<body>
<div class="lv-wrap">
  <div class="lv-head">
    <p class="lv-kicker">${esc(T('Live now'))}</p>
    <h1>${esc(session.title || '')}</h1>
    <p>${esc([session.room, event.title].filter(Boolean).join(' · '))}</p>
  </div>
  <div id="lv-polls"></div>
  <div id="lv-qa"></div>
</div>
<div class="lv-ask" id="lv-ask"></div>

<script>
(function(){
  var SESSION = ${scriptJson(session)};
  var POLLS   = ${scriptJson(polls)};
  var QS      = ${scriptJson(questions)};
  var TOK     = ${scriptJson(token)};
  var S       = ${scriptJson(STR)};
  var LANG    = ${scriptJson(L)};
  var tab = 'top';
  var busy = false;

  function esc(s){ return String(s==null?'':s).replace(/[&<>"]/g, function(c){ return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]; }); }
  function el(id){ return document.getElementById(id); }
  function tq(p){ return TOK ? (p.indexOf('?') < 0 ? '?' : '&') + 't=' + encodeURIComponent(TOK) : ''; }

  // ── polls ──────────────────────────────────────────────────
  // Each poll is either the widget (not answered yet) or its numbers. The
  // widget is an iframe onto the real survey page, so there is nothing to keep
  // in sync with it beyond listening for the message it already sends.
  function renderPolls(){
    el('lv-polls').innerHTML = POLLS.map(function(p){
      return '<div class="lv-poll" data-poll="' + esc(p.id) + '">' +
        '<div class="lv-poll-head"><span>' + esc(S.poll) + '</span><span>' + esc(p.title || '') + '</span></div>' +
        (p.answered
          ? '<div class="lv-res" data-res="' + esc(p.id) + '">' + esc(S.results) + '…</div>'
          : '<iframe src="/survey/' + encodeURIComponent(p.id) + '?embed=1&lang=' + encodeURIComponent(LANG) +
            (TOK ? '&t=' + encodeURIComponent(TOK) : '') + '" title="' + esc(p.title || S.poll) +
            '" style="height:420px;"></iframe>') +
      '</div>';
    }).join('');
    POLLS.forEach(function(p){ if (p.answered) loadResults(p.id); });
  }

  function loadResults(id){
    fetch('/api/live/polls/' + encodeURIComponent(id) + '/results' + tq(''))
      .then(function(r){ return r.json().then(function(d){ return { ok: r.ok, d: d }; }); })
      .then(function(res){
        var box = document.querySelector('[data-res="' + id + '"]');
        if (!box) return;
        if (!res.ok) { box.textContent = S.resultsLocked; return; }
        box.innerHTML = res.d.questions.map(function(q){
          var pts = (q.chart && q.chart.points) || [];
          var max = pts.reduce(function(a, p){ return Math.max(a, p.n); }, 0) || 1;
          return '<h3>' + esc(q.label) + '</h3>' + pts.map(function(p){
            return '<div class="lv-bar">' +
              '<div class="lv-bar-top"><span>' + esc(p.k) + '</span><span>' + p.n + '</span></div>' +
              '<div class="lv-bar-track"><div class="lv-bar-fill" style="width:' +
                Math.round((p.n / max) * 100) + '%"></div></div>' +
            '</div>';
          }).join('');
        }).join('') +
        '<p class="lv-res-foot">' + res.d.responses + ' ' + esc(S.responses) + '</p>';
      })
      .catch(function(){});
  }

  // The survey widget posts this the moment it submits, so the poll flips to
  // results without the attendee doing anything.
  window.addEventListener('message', function(e){
    if (!e.data || e.data.type !== 'evc-survey-done') return;
    POLLS.forEach(function(p){ p.answered = true; });
    renderPolls();
  });

  // ── Q&A ────────────────────────────────────────────────────
  function sorted(){
    var list = QS.slice();
    // Newest-first is not decoration: without it a question posted late has no
    // votes, sits at the bottom of the top list, and never gets any.
    return tab === 'top'
      ? list.sort(function(a, b){ return (b.vote_count - a.vote_count) || (new Date(a.created_at) - new Date(b.created_at)); })
      : list.sort(function(a, b){ return new Date(b.created_at) - new Date(a.created_at); });
  }

  function renderQa(){
    if (!SESSION.qa_enabled) {
      el('lv-qa').innerHTML = '<div class="lv-note"><div class="lv-mark">\\u{1F507}</div><h2>' + esc(S.qaOff) + '</h2></div>';
      return;
    }
    var list = sorted();
    el('lv-qa').innerHTML =
      '<div class="lv-tabs">' +
        '<button data-tab="top"' + (tab === 'top' ? ' class="on"' : '') + '>' + esc(S.top) + '</button>' +
        '<button data-tab="recent"' + (tab === 'recent' ? ' class="on"' : '') + '>' + esc(S.recent) + '</button>' +
      '</div>' +
      (list.length ? list.map(function(q){
        return '<div class="lv-q">' +
          '<div class="lv-q-body">' +
            '<p>' + esc(q.body) + '</p>' +
            '<div class="lv-q-meta">' +
              (q.status === 'answered' ? '<span class="lv-answered">' + esc(S.answered) + '</span>' : '') +
              esc(q.asker_name || '') +
            '</div>' +
          '</div>' +
          (TOK ? '<button class="lv-vote' + (q.voted ? ' on' : '') + '" data-vote="' + esc(q.id) + '"' +
            ' aria-pressed="' + (q.voted ? 'true' : 'false') + '">\\u25B2<b>' + q.vote_count + '</b></button>'
                : '<div class="lv-vote">\\u25B2<b>' + q.vote_count + '</b></div>') +
        '</div>';
      }).join('')
      : '<div class="lv-note"><div class="lv-mark">\\u{1F4AC}</div><h2>' + esc(S.none) + '</h2></div>');
  }

  function renderAsk(){
    if (!SESSION.qa_enabled) { el('lv-ask').innerHTML = ''; return; }
    el('lv-ask').innerHTML = '<div class="lv-ask-inner">' + (TOK
      ? '<div class="lv-ask-row">' +
          '<textarea id="lv-body" maxlength="400" placeholder="' + esc(S.placeholder) + '"></textarea>' +
          '<button id="lv-send">' + esc(S.ask) + '</button>' +
        '</div>' +
        '<label class="lv-ask-opt"><input type="checkbox" id="lv-hide" />' +
          esc(S.hideName) + ' <span>· ' + esc(S.hideNote) + '</span></label>' +
        '<div class="lv-err" id="lv-err" hidden></div>'
      : '<p class="lv-ask-note">' + esc(S.needLink) + '</p>') + '</div>';
    var b = el('lv-send');
    if (b) b.addEventListener('click', ask);
  }

  function ask(){
    if (busy) return;
    var body = el('lv-body').value.trim();
    if (!body) return;
    var err = el('lv-err'), btn = el('lv-send');
    err.hidden = true; busy = true; btn.disabled = true; btn.textContent = S.sending;

    fetch('/api/live/' + encodeURIComponent(SESSION.id) + '/questions', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ t: TOK, body: body, hide_name: el('lv-hide').checked })
    }).then(function(r){ return r.json().then(function(d){ return { ok: r.ok, d: d }; }); })
      .then(function(res){
        if (!res.ok) throw new Error((res.d && res.d.error) || S.failed);
        // A moderated question is not on the wall yet, so it is not added to
        // the list — showing it only to its author would be a lie about what
        // the room can see.
        if (!res.d.pending) { QS.push(res.d.question); tab = 'recent'; renderQa(); }
        el('lv-body').value = '';
        err.textContent = res.d.pending ? S.pending : S.thanks;
        err.style.color = 'inherit'; err.hidden = false;
      })
      .catch(function(e){
        err.textContent = e.message || S.failed; err.style.color = '#b3261e'; err.hidden = false;
      })
      .finally(function(){ busy = false; btn.disabled = false; btn.textContent = S.ask; });
  }

  // Optimistic, same as the agenda's save: the arrow flips on tap and rolls
  // back only if the write fails.
  function vote(id, btn){
    var q = QS.filter(function(x){ return x.id === id; })[0];
    if (!q) return;
    var want = !q.voted;
    q.voted = want; q.vote_count += want ? 1 : -1;
    btn.disabled = true; renderQa();
    fetch('/api/live/questions/' + encodeURIComponent(id) + '/vote' + tq(''),
          { method: want ? 'POST' : 'DELETE' })
      .then(function(r){ return r.json().then(function(d){ return { ok: r.ok, d: d }; }); })
      .then(function(res){
        if (!res.ok) throw new Error('');
        // Trust the server's count over the optimistic one: other people have
        // been voting on this question while we were tapping.
        q.vote_count = res.d.vote_count; q.voted = res.d.voted; renderQa();
      })
      .catch(function(){ q.voted = !want; q.vote_count += want ? -1 : 1; renderQa(); });
  }

  document.body.addEventListener('click', function(e){
    var t2 = e.target.closest ? e.target.closest('[data-tab],[data-vote]') : null;
    if (!t2) return;
    if (t2.dataset.tab) { tab = t2.dataset.tab; return renderQa(); }
    if (t2.dataset.vote) return vote(t2.dataset.vote, t2);
  });

  // ── refresh ────────────────────────────────────────────────
  // Polling, not websockets: this runs on Cloud Run behind a load balancer with
  // no sticky sessions or pub/sub, and a room of 300 phones asking every 5
  // seconds is a rounding error next to standing up a socket tier.
  // ponytail: 5s poll, move to SSE if a room ever makes this hurt.
  function refresh(){
    if (document.hidden) return;
    fetch('/api/live/' + encodeURIComponent(SESSION.id) + tq(''))
      .then(function(r){ return r.ok ? r.json() : null; })
      .then(function(d){
        if (!d) return;
        var wasOpen = SESSION.qa_enabled;
        SESSION = d.session;
        QS = d.questions;
        // Keep a poll we have already answered marked as answered even if the
        // server has not caught up, so the widget never reappears under someone.
        var was = {}; POLLS.forEach(function(p){ if (p.answered) was[p.id] = true; });
        var same = d.polls.length === POLLS.length &&
                   d.polls.every(function(p, i){ return POLLS[i] && p.id === POLLS[i].id && p.answered === POLLS[i].answered; });
        POLLS = d.polls.map(function(p){ return was[p.id] ? Object.assign({}, p, { answered: true }) : p; });
        if (!same) renderPolls(); else POLLS.forEach(function(p){ if (p.answered) loadResults(p.id); });
        renderQa();
        // The ask box is rebuilt only when Q&A is actually switched on or off.
        // Redrawing it on every tick would blow away what somebody is mid-way
        // through typing, which is the fastest way to make a live tool hated.
        if (wasOpen !== SESSION.qa_enabled) renderAsk();
      })
      .catch(function(){});
  }

  renderPolls(); renderQa(); renderAsk();
  setInterval(refresh, 5000);
  document.addEventListener('visibilitychange', function(){ if (!document.hidden) refresh(); });
})();
</script>
</body>
</html>`;
}
