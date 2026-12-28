// agenda-renderer.js
// The attendee's agenda, at /agenda?t=<qr_code> on an event subdomain.
// Same contract as seating-renderer.js, survey-renderer.js and
// certificate-renderer.js: a pure function, branding read off the event row,
// client JS in a template literal, ?embed=1 for a section iframe.
//
// Built phone-first rather than "responsive down to phone": this is read
// standing up, one-handed, in a corridor. So — one column at every width, a
// sticky day/filter bar, tap targets at 44px, and the save control is the whole
// right edge of the card rather than a small star.
//
// All of it renders from the same JSON routes/agenda.js hands the mobile app.
// The save button PUTs to that same API, so the web page is already the first
// client of the app's endpoints — if a save works here it works there.

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const escAttr = esc;
import { scriptJson } from './script-json.js';
import { t, dirFor, fontFor, localeFor } from './i18n.js';

const AGENDA_CSS = `
:root {
  --ag-primary: PRIMARY;
  --ag-accent:  ACCENT;
  --ag-bg:      BG;
  --ag-surface: SURFACE;
  --ag-text:    TEXT;
  --ag-muted:   color-mix(in srgb, TEXT 55%, transparent);
  --ag-line:    color-mix(in srgb, TEXT 14%, transparent);
}
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: var(--ag-bg); color: var(--ag-text); font-family: FONT;
  -webkit-text-size-adjust: 100%; }
.ag-wrap { max-width: 620px; margin: 0 auto; padding: 0 14px 40px; }

.ag-head { padding: 22px 0 12px; }
.ag-head h1 { font-size: 23px; font-weight: 800; margin: 0 0 4px; }
.ag-head p { color: var(--ag-muted); font-size: 13.5px; margin: 0; }

/* Sticky because the list is long and the day you are looking at is the one
   thing you keep needing back. */
.ag-bar { position: sticky; top: 0; z-index: 5; background: var(--ag-bg);
  padding: 8px 0 10px; border-bottom: 1px solid var(--ag-line); margin-bottom: 14px; }
.ag-days { display: flex; gap: 7px; overflow-x: auto; scrollbar-width: none; padding-bottom: 2px; }
.ag-days::-webkit-scrollbar { display: none; }
.ag-day { flex: 0 0 auto; border: 1px solid var(--ag-line); background: transparent; color: var(--ag-text);
  border-radius: 999px; padding: 9px 15px; font-size: 13px; font-weight: 700; cursor: pointer;
  font-family: inherit; white-space: nowrap; min-height: 40px; }
.ag-day.on { background: var(--ag-primary); border-color: var(--ag-primary); color: #fff; }
.ag-filter { display: flex; gap: 7px; margin-top: 9px; align-items: center; }
.ag-filter button { flex: 1; border: 1px solid var(--ag-line); background: transparent; color: var(--ag-text);
  border-radius: 10px; padding: 10px; font-size: 13px; font-weight: 700; cursor: pointer;
  font-family: inherit; min-height: 42px; }
.ag-filter button.on { background: color-mix(in srgb, var(--ag-primary) 12%, transparent);
  border-color: var(--ag-primary); color: var(--ag-primary); }
.ag-cal { flex: 0 0 auto; text-decoration: none; display: inline-flex; align-items: center; justify-content: center;
  width: 42px; min-height: 42px; border: 1px solid var(--ag-line); border-radius: 10px; font-size: 17px; }

.ag-slot { font-size: 11.5px; font-weight: 800; text-transform: uppercase; letter-spacing: .06em;
  color: var(--ag-muted); margin: 18px 0 7px; }
.ag-card { display: flex; gap: 0; background: var(--ag-surface); border: 1px solid var(--ag-line);
  border-radius: 14px; margin-bottom: 9px; overflow: hidden; }
.ag-card.saved { border-color: var(--ag-primary); }
.ag-body { flex: 1; padding: 13px 14px; min-width: 0; }
.ag-time { font-size: 12.5px; font-weight: 700; color: var(--ag-primary); margin-bottom: 3px; }
.ag-card h3 { font-size: 15.5px; font-weight: 700; margin: 0 0 5px; line-height: 1.35; }
.ag-meta { font-size: 12.5px; color: var(--ag-muted); line-height: 1.5; }
.ag-meta span + span::before { content: '·'; margin: 0 6px; }
.ag-track { display: inline-block; font-size: 11px; font-weight: 800; border-radius: 999px;
  padding: 3px 9px; margin-bottom: 6px; background: color-mix(in srgb, var(--ag-primary) 14%, transparent);
  color: var(--ag-primary); }
.ag-full { color: var(--ag-accent); font-weight: 700; }
.ag-live { display: inline-block; margin-top: 8px; font-size: 12.5px; font-weight: 700; text-decoration: none;
  color: var(--ag-primary); border: 1px solid var(--ag-primary); border-radius: 999px; padding: 6px 12px; }

/* The whole right edge, not a 20px star: this gets tapped with a thumb while
   walking. */
.ag-save { flex: 0 0 58px; border: 0; border-inline-start: 1px solid var(--ag-line);
  background: transparent; color: var(--ag-muted); font-size: 21px; cursor: pointer;
  font-family: inherit; line-height: 1; }
.ag-save.on { background: color-mix(in srgb, var(--ag-primary) 12%, transparent); color: var(--ag-primary); }
.ag-save:disabled { opacity: .4; }

.ag-note { text-align: center; padding: 46px 18px; }
.ag-note .ag-mark { font-size: 34px; line-height: 1; margin-bottom: 12px; }
.ag-note h2 { font-size: 18px; font-weight: 800; margin: 0 0 7px; }
.ag-note p { color: var(--ag-muted); font-size: 13.5px; margin: 0; line-height: 1.55; }
.ag-tip { background: color-mix(in srgb, var(--ag-accent) 15%, transparent);
  border-radius: 12px; padding: 12px 14px; font-size: 13px; line-height: 1.5; margin-bottom: 14px; }
`;

export function renderAgendaHtml({
  event, viewer = null, sessions = [], timezone = 'UTC', token = null,
  embed = false, lang = 'en',
}) {
  // dir does not inherit across an iframe boundary, so an embedded agenda has to
  // be told the language explicitly — the host page appends &lang= to its src.
  const L = lang === 'ar' && event.arabic_enabled !== false ? 'ar' : 'en';
  const T = (s) => t(L, s);
  // The tenant's translation where there is one, the original where not.
  sessions = sessions.map(({ i18n_ar, track_name_ar, speaker_names_ar, ...s }) => L !== 'ar' ? s : {
    ...s,
    title: i18n_ar?.title || s.title,
    description: i18n_ar?.description || s.description,
    room: i18n_ar?.room || s.room,
    track_name: track_name_ar || s.track_name,
    speaker_names: speaker_names_ar || s.speaker_names,
  });
  const font = fontFor(L, event.font_family || 'Inter');
  const gfUrl = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(font)}:wght@400;600;700;800&display=swap`;

  const css = AGENDA_CSS
    .replace(/PRIMARY/g, event.primary_color || '#624185')
    .replace(/ACCENT/g, event.accent_color || '#FFA345')
    .replace(/BG/g, event.bg_color || '#ffffff')
    .replace(/SURFACE/g, event.surface_color || '#f7f7fa')
    .replace(/TEXT/g, event.text_color || '#1a1a1a')
    .replace('FONT', `'${font}', sans-serif`);

  // Only resolved strings cross to the browser, never the dictionary.
  const STR = {
    all: T('Everything'), mine: T('My agenda'),
    save: T('Save'), saved: T('Saved'),
    noSessions: T('The programme has not been published yet.'),
    noSaved: T('Nothing saved yet'),
    noSavedBody: T('Tap the star on a session and it lands here, ready to add to your calendar.'),
    unscheduled: T('Time to be announced'),
    full: T('Full'), calendar: T('Add to calendar'), live: T('Poll & Q&A'),
    failed: T('That did not save. Check your connection and try again.'),
    signIn: T('Open the personal link from your email to save sessions to your own agenda.'),
  };

  if (!sessions.length) {
    return page(`
  <div class="ag-note">
    <div class="ag-mark" aria-hidden="true">&#128197;</div>
    <h2>${esc(STR.noSessions)}</h2>
    <p>${esc(T('When the organizer publishes the programme, this is where it appears.'))}</p>
  </div>`, '');
  }

  return page(`<div id="ag-root"></div>`, `
<script>
(function(){
  var SESSIONS = ${scriptJson(sessions)};
  var S    = ${scriptJson(STR)};
  var TZ   = ${scriptJson(timezone)};
  var TOK  = ${scriptJson(token)};
  var LOC  = ${scriptJson(localeFor(L))};
  var mine = false;

  // Days come from the server's day field (the venue's timezone, not the
  // reader's), so someone reading this on a plane still sees the event's Tuesday.
  var days = [];
  SESSIONS.forEach(function(s){ if (s.day && days.indexOf(s.day) < 0) days.push(s.day); });
  days.sort();
  var day = days[0] || null;

  function esc(s){ return String(s==null?'':s).replace(/[&<>"]/g, function(c){ return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]; }); }
  function fmt(iso, opts){ try { return new Date(iso).toLocaleString(LOC, Object.assign({ timeZone: TZ }, opts)); } catch (e) { return ''; } }
  // The day field is already a calendar date in the venue's timezone, so it is
  // rendered as a bare date in UTC. Running it back through TZ would shift the
  // label a day for anywhere past UTC+12.
  function dayLabel(d){
    var p = String(d).split('-');
    return new Date(Date.UTC(+p[0], +p[1] - 1, +p[2]))
      .toLocaleDateString(LOC, { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
  }
  function timeLabel(s){
    if (!s.starts_at) return S.unscheduled;
    var a = fmt(s.starts_at, { hour: '2-digit', minute: '2-digit' });
    return s.ends_at ? a + ' – ' + fmt(s.ends_at, { hour: '2-digit', minute: '2-digit' }) : a;
  }

  function visible(){
    return SESSIONS.filter(function(s){
      if (mine && !s.saved) return false;
      // An unscheduled session has no day to file it under, so it rides along
      // with whichever day is open rather than becoming invisible.
      return !s.day || s.day === day;
    });
  }

  function card(s){
    var full = s.capacity && s.saved_count >= s.capacity;
    var meta = [];
    if (s.speaker_names) meta.push(esc(s.speaker_names));
    if (s.room) meta.push(esc(s.room));
    if (full) meta.push('<span class="ag-full">' + esc(S.full) + '</span>');
    return '<div class="ag-card' + (s.saved ? ' saved' : '') + '" data-card="' + esc(s.id) + '">' +
      '<div class="ag-body">' +
        '<div class="ag-time">' + esc(timeLabel(s)) + '</div>' +
        (s.track_name ? '<div class="ag-track">' + esc(s.track_name) + '</div>' : '') +
        '<h3>' + esc(s.title) + '</h3>' +
        (meta.length ? '<div class="ag-meta"><span>' + meta.join('</span><span>') + '</span></div>' : '') +
        // The agenda is how most people find the room's poll and Q&A — nobody
        // scans a QR they have already walked past.
        (s.live ? '<a class="ag-live" href="/live/' + encodeURIComponent(s.id) +
          (TOK ? '?t=' + encodeURIComponent(TOK) : '') + '">' + esc(S.live) + ' \\u2192</a>' : '') +
      '</div>' +
      (TOK ? '<button class="ag-save' + (s.saved ? ' on' : '') + '" data-save="' + esc(s.id) + '"' +
        ' aria-pressed="' + (s.saved ? 'true' : 'false') + '"' +
        ' aria-label="' + esc(s.saved ? S.saved : S.save) + '">' + (s.saved ? '\\u2605' : '\\u2606') + '</button>' : '') +
    '</div>';
  }

  function render(){
    var list = visible();
    var body;
    if (!list.length) {
      body = '<div class="ag-note"><div class="ag-mark">\\u2606</div><h2>' + esc(S.noSaved) +
             '</h2><p>' + esc(S.noSavedBody) + '</p></div>';
    } else {
      // One heading per start time rather than per session: a phone screen of
      // "09:00 / 09:00 / 09:00" is noise, and parallel tracks are the norm.
      var last = null;
      body = list.map(function(s){
        var lab = timeLabel(s), head = '';
        if (lab !== last) { head = '<div class="ag-slot">' + esc(lab) + '</div>'; last = lab; }
        return head + card(s);
      }).join('');
    }

    document.getElementById('ag-root').innerHTML =
      (TOK ? '' : '<div class="ag-tip">' + esc(S.signIn) + '</div>') +
      '<div class="ag-bar">' +
        (days.length > 1 ? '<div class="ag-days">' + days.map(function(d){
          return '<button class="ag-day' + (d === day ? ' on' : '') + '" data-day="' + esc(d) + '">' +
                 esc(dayLabel(d)) + '</button>';
        }).join('') + '</div>' : '') +
        (TOK ? '<div class="ag-filter">' +
          '<button data-mine="0"' + (mine ? '' : ' class="on"') + '>' + esc(S.all) + '</button>' +
          '<button data-mine="1"' + (mine ? ' class="on"' : '') + '>' + esc(S.mine) + '</button>' +
          '<a class="ag-cal" href="/api/agenda.ics?t=' + encodeURIComponent(TOK) + '"' +
            ' title="' + esc(S.calendar) + '" aria-label="' + esc(S.calendar) + '">\\u{1F4C5}</a>' +
        '</div>' : '') +
      '</div>' + body;
  }

  // Optimistic: the star flips on tap and only rolls back if the write fails.
  // On a venue wifi that is the difference between usable and infuriating.
  function toggle(id, btn){
    var s = SESSIONS.filter(function(x){ return x.id === id; })[0];
    if (!s) return;
    var want = !s.saved;
    s.saved = want; s.saved_count += want ? 1 : -1;
    btn.disabled = true; render();
    fetch('/api/agenda/' + encodeURIComponent(id) + '?t=' + encodeURIComponent(TOK),
          { method: want ? 'POST' : 'DELETE' })
      .then(function(r){ if (!r.ok) throw new Error(r.status); })
      .catch(function(){
        s.saved = !want; s.saved_count += want ? -1 : 1;
        render(); alert(S.failed);
      });
  }

  document.getElementById('ag-root').addEventListener('click', function(e){
    var el = e.target.closest ? e.target.closest('[data-day],[data-mine],[data-save]') : null;
    if (!el) return;
    if (el.dataset.day)  { day = el.dataset.day; return render(); }
    if (el.dataset.mine) { mine = el.dataset.mine === '1'; return render(); }
    if (el.dataset.save) return toggle(el.dataset.save, el);
  });

  render();
})();
</script>`);

  function page(body, script) {
    return `<!DOCTYPE html>
<html lang="${escAttr(L)}" dir="${dirFor(L)}">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
<meta name="robots" content="noindex" />
<title>${esc(T('My agenda'))} — ${esc(event.title || '')}</title>
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link href="${escAttr(gfUrl)}" rel="stylesheet" />
<style>${css}</style>
${embed ? `<style>html, body { background: transparent !important; } .ag-wrap { padding: 0 0 8px; } .ag-bar { position: static; }</style>` : ''}
</head>
<body><div class="ag-wrap">${embed ? '' : `
  <div class="ag-head">
    <h1>${esc(T('My agenda'))}</h1>
    <p>${esc(event.title || '')}${viewer ? ` — ${esc(viewer.name)}` : ''}</p>
  </div>`}${body}</div>${script}
</body>
</html>`;
  }
}
