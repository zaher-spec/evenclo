// jobs-renderer.js
// The career fair's job board, at /jobs on an event subdomain, and the widget
// the page editor's `job_board` section iframes (/jobs?embed=1).
//
// Same contract as group-renderer.js: a pure function, branding off the event
// row, client JS in a template literal, no build step. Phone-first: this is
// opened in the queue outside the hall, to decide which stands are worth it.
//
// The board is public — who is hiring IS the fair's advertising. Applying needs
// the person's own ?t= link (or the app session), because applying hands a
// company their CV; without it the buttons say where to find the link rather
// than disappearing, so nobody wonders why there is nothing to press.
//
// Everything filters in the browser: an event has a few hundred jobs at most,
// and a filter that round-trips is a filter that stalls on hall wifi.

import { scriptJson } from './script-json.js';
import { t, dirFor, fontFor } from './i18n.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const JOBS_CSS = `
:root {
  --jb-primary: PRIMARY; --jb-accent: ACCENT; --jb-bg: BG; --jb-surface: SURFACE; --jb-text: TEXT;
  --jb-muted: color-mix(in srgb, TEXT 58%, transparent);
  --jb-line:  color-mix(in srgb, TEXT 14%, transparent);
}
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: var(--jb-bg); color: var(--jb-text); font-family: FONT;
  -webkit-text-size-adjust: 100%; }
.jb-wrap { max-width: 860px; margin: 0 auto; padding: 0 16px 44px; }
.jb-head { padding: 22px 0 12px; }
.jb-head h1 { font-size: 24px; font-weight: 800; margin: 0 0 4px; }
.jb-head p { color: var(--jb-muted); font-size: 13.5px; margin: 0; }
.jb-filters { display: grid; grid-template-columns: 1fr; gap: 8px; margin: 6px 0 16px; }
@media (min-width: 640px) { .jb-filters { grid-template-columns: 2fr 1fr 1fr 1fr; } }
.jb-filters input, .jb-filters select { width: 100%; font: inherit; font-size: 14px; color: var(--jb-text);
  background: var(--jb-surface); border: 1px solid var(--jb-line); border-radius: 10px; padding: 10px 12px; min-height: 44px; }
.jb-count { color: var(--jb-muted); font-size: 12.5px; margin: 0 0 10px; }
.jb-emp { background: var(--jb-surface); border: 1px solid var(--jb-line); border-radius: 14px; padding: 14px; margin-bottom: 12px; }
.jb-emp-top { display: flex; gap: 12px; align-items: center; }
.jb-logo { width: 46px; height: 46px; border-radius: 10px; object-fit: contain; background: var(--jb-bg); flex: 0 0 auto; }
.jb-co { font-size: 16px; font-weight: 800; overflow-wrap: anywhere; }
.jb-booth { font-size: 12px; color: var(--jb-muted); }
.jb-why { font-size: 13px; line-height: 1.55; margin: 10px 0 0; color: var(--jb-muted); }
.jb-bens { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
.jb-chip { font-size: 11.5px; font-weight: 700; border-radius: 999px; padding: 4px 10px;
  background: color-mix(in srgb, var(--jb-primary) 22%, transparent); color: var(--jb-text); }
.jb-job { border-top: 1px solid var(--jb-line); margin-top: 12px; padding-top: 12px; }
.jb-title { font-size: 15px; font-weight: 700; }
.jb-meta { font-size: 12.5px; color: var(--jb-muted); margin-top: 3px; }
.jb-desc { font-size: 13px; line-height: 1.55; margin-top: 8px; white-space: pre-line; }
.jb-desc[hidden] { display: none; }
.jb-row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin-top: 10px; }
.jb-btn { border: 0; background: var(--jb-primary); color: #fff; font: inherit; font-size: 13.5px; font-weight: 700;
  border-radius: 10px; padding: 10px 16px; min-height: 44px; cursor: pointer; }
.jb-btn.ghost { background: transparent; color: var(--jb-text); border: 1px solid var(--jb-primary); }
.jb-btn:disabled { opacity: .5; cursor: default; }
.jb-done { font-size: 13px; font-weight: 700; color: var(--jb-text); }
.jb-msg { font-size: 12.5px; color: var(--jb-accent); }
.jb-tip { background: color-mix(in srgb, var(--jb-accent) 15%, transparent); border-radius: 12px;
  padding: 12px 14px; font-size: 13px; line-height: 1.5; margin-bottom: 14px; }
.jb-empty { text-align: center; color: var(--jb-muted); padding: 40px 10px; font-size: 14px; }
`;

export function renderJobsHtml({ event, board, token = null, embed = false, lang = 'en' }) {
  const L = lang === 'ar' && event.arabic_enabled !== false ? 'ar' : 'en';
  const T = (s) => t(L, s);
  const font = fontFor(L, event.font_family || 'Inter');
  const gfUrl = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(font)}:wght@400;600;700;800&display=swap`;
  const css = JOBS_CSS
    .replace(/PRIMARY/g, event.primary_color || '#624185')
    .replace(/ACCENT/g, event.accent_color || '#FFA345')
    .replace(/BG/g, event.bg_color || '#ffffff')
    .replace(/SURFACE/g, event.surface_color || '#f7f7fa')
    .replace(/TEXT/g, event.text_color || '#1a1a1a')
    .replace('FONT', `'${font}', sans-serif`);

  // Labels translated server-side, so the dictionary never ships to the page.
  const tr = (map) => Object.fromEntries(Object.entries(map || {}).map(([k, v]) => [k, T(v)]));
  const DATA = {
    employers: board.employers, interests: board.interests,
    levels: tr(board.levels), job_types: tr(board.job_types),
    applied: board.applied, open: board.open, signed_in: board.signed_in,
  };
  const STR = {
    search: T('Search jobs or companies'), anyCat: T('All categories'), anyLevel: T('All levels'),
    anyType: T('All job types'), apply: T('Apply'), applied: T('Applied'),
    drop: T('Leave my CV'), dropped: T('CV left'), more: T('Details'),
    booth: T('Booth'), jobs: T('jobs'), none: T('No jobs match these filters.'),
    noteAsk: T('Anything you want them to know? (optional)'), failed: T('That did not go through. Try again.'),
    openings: T('openings'),
  };
  const tip = !board.open
    ? `<div class="jb-tip">${esc(T('Applications for this fair are closed.'))}</div>`
    : !board.signed_in
      ? `<div class="jb-tip">${esc(T('To apply, open the personal link from your registration email. Your profile and CV go with every application.'))}</div>`
      : '';

  return `<!DOCTYPE html>
<html lang="${esc(L)}" dir="${dirFor(L)}">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
<title>${esc(T('Jobs'))} — ${esc(event.title || '')}</title>
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link href="${esc(gfUrl)}" rel="stylesheet" />
<style>${css}</style>
</head>
<body><div class="jb-wrap">
  ${embed ? '' : `<div class="jb-head"><h1>${esc(T('Who is hiring'))}</h1><p>${esc(event.title || '')}</p></div>`}
  ${tip}
  <div class="jb-filters">
    <input id="jb-q" type="search" placeholder="${esc(STR.search)}" />
    <select id="jb-cat"></select><select id="jb-level"></select><select id="jb-type"></select>
  </div>
  <p class="jb-count" id="jb-count"></p>
  <div id="jb-list"></div>
</div>
<script>
(function(){
  var D = ${scriptJson(DATA)};
  var S = ${scriptJson(STR)};
  var TOK = ${scriptJson(token)};
  var applied = {}; (D.applied || []).forEach(function(k){ applied[k] = true; });
  var cats = {}; (D.interests || []).forEach(function(i){ cats[i.id] = i.label; });

  function esc(s){ return String(s==null?'':s).replace(/[&<>"']/g, function(c){ return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]; }); }
  function $(id){ return document.getElementById(id); }
  function fill(sel, any, map){
    sel.innerHTML = '<option value="">' + esc(any) + '</option>' + Object.keys(map).map(function(k){
      return '<option value="' + esc(k) + '">' + esc(map[k]) + '</option>'; }).join('');
  }
  fill($('jb-cat'), S.anyCat, cats);
  fill($('jb-level'), S.anyLevel, D.levels);
  fill($('jb-type'), S.anyType, D.job_types);

  var canApply = D.open && D.signed_in;
  function button(kind, key, empId, vacId){
    if (applied[key]) return '<span class="jb-done">✓ ' + esc(kind === 'drop' ? S.dropped : S.applied) + '</span>';
    if (!canApply) return '';
    return '<button class="jb-btn' + (kind === 'drop' ? ' ghost' : '') + '" data-emp="' + esc(empId) + '"' +
      (vacId ? ' data-vac="' + esc(vacId) + '"' : '') + ' data-key="' + esc(key) + '">' +
      esc(kind === 'drop' ? S.drop : S.apply) + '</button>';
  }
  function jobHtml(e, v){
    var meta = [cats[v.interest_id], D.levels[v.level], D.job_types[v.job_type],
                [v.location, v.country].filter(Boolean).join(', '), v.salary,
                v.openings ? v.openings + ' ' + S.openings : null].filter(Boolean);
    return '<div class="jb-job"><div class="jb-title">' + esc(v.title) + '</div>' +
      '<div class="jb-meta">' + esc(meta.join(' · ')) + '</div>' +
      (v.description ? '<div class="jb-desc" hidden>' + esc(v.description) + '</div>' : '') +
      '<div class="jb-row">' + button('apply', v.id, e.id, v.id) +
      (v.description ? '<button class="jb-btn ghost" data-more="1">' + esc(S.more) + '</button>' : '') +
      '<span class="jb-msg"></span></div></div>';
  }
  function matches(e, v, q, f){
    if (f.cat && v.interest_id !== f.cat) return false;
    if (f.level && v.level !== f.level) return false;
    if (f.type && v.job_type !== f.type) return false;
    if (!q) return true;
    return (v.title + ' ' + e.company_name + ' ' + (v.location || '')).toLowerCase().indexOf(q) > -1;
  }
  function render(){
    var q = $('jb-q').value.trim().toLowerCase();
    var f = { cat: $('jb-cat').value, level: $('jb-level').value, type: $('jb-type').value };
    var filtering = q || f.cat || f.level || f.type;
    var total = 0;
    var html = D.employers.map(function(e){
      var jobs = e.vacancies.filter(function(v){ return matches(e, v, q, f); });
      // With no filter an employer with no jobs still shows: leaving a CV is
      // the reason to visit them. With a filter, only matches count.
      if (filtering && !jobs.length) return '';
      total += jobs.length;
      var c = e.careers || {};
      return '<div class="jb-emp"><div class="jb-emp-top">' +
        (e.logo_url ? '<img class="jb-logo" src="' + esc(e.logo_url) + '" alt="" />' : '') +
        '<div><div class="jb-co">' + esc(e.company_name) + '</div>' +
        (e.booths.length ? '<div class="jb-booth">' + esc(S.booth) + ' ' + esc(e.booths.join(', ')) + '</div>' : '') +
        '</div></div>' +
        (c.why_join ? '<p class="jb-why">' + esc(c.why_join) + '</p>' : '') +
        ((c.benefits || []).length ? '<div class="jb-bens">' + c.benefits.map(function(b){ return '<span class="jb-chip">' + esc(b) + '</span>'; }).join('') + '</div>' : '') +
        jobs.map(function(v){ return jobHtml(e, v); }).join('') +
        '<div class="jb-row">' + button('drop', 'drop:' + e.id, e.id, null) + '<span class="jb-msg"></span></div>' +
      '</div>';
    }).join('');
    $('jb-list').innerHTML = html || '<div class="jb-empty">' + esc(S.none) + '</div>';
    $('jb-count').textContent = total + ' ' + S.jobs;
  }
  ['jb-q', 'jb-cat', 'jb-level', 'jb-type'].forEach(function(id){
    $(id).addEventListener(id === 'jb-q' ? 'input' : 'change', render);
  });

  $('jb-list').addEventListener('click', function(ev){
    var more = ev.target.closest('[data-more]');
    if (more) { var d = more.closest('.jb-job').querySelector('.jb-desc'); if (d) d.hidden = !d.hidden; return; }
    var b = ev.target.closest('[data-emp]'); if (!b) return;
    var note = window.prompt(S.noteAsk, '');
    if (note === null) return;
    var msg = b.parentNode.querySelector('.jb-msg');
    b.disabled = true; msg.textContent = '';
    fetch('/api/exhibitors/' + encodeURIComponent(b.dataset.emp) + '/apply' + (TOK ? '?t=' + encodeURIComponent(TOK) : ''), {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
      body: JSON.stringify({ vacancy_id: b.dataset.vac || null, note: note }),
    }).then(function(r){ return r.json().then(function(d){ return { ok: r.ok, d: d }; }); })
      .then(function(res){
        if (!res.ok) throw new Error((res.d && res.d.error) || S.failed);
        applied[b.dataset.key] = true; render();
      })
      .catch(function(err){ b.disabled = false; msg.textContent = err.message || S.failed; });
  });
  render();
})();
</script>
</body>
</html>`;
}
