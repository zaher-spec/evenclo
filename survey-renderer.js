// survey-renderer.js
// The public survey widget, at /survey/:id on an event subdomain.
// Same contract as floorplan-renderer.js and seating-renderer.js: a pure
// function, branding read off the event row, client JS inlined, ?embed=1 for
// the section iframe. There is ONE survey renderer — never fork it.
//
// Every question is a native form control (radio, checkbox, textarea) styled
// into pills, so required-ness, keyboard access and screen-reader semantics are
// the browser's job rather than ours. The only thing the script does is
// serialize the form and POST it; the server re-validates everything anyway
// (routes/surveys.js -> survey-model.js#validateAnswers).

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const escAttr = esc;
import { scriptJson } from './script-json.js';
import { t, dirFor, fontFor } from './i18n.js';
import { RATING_MAX, NPS_MAX } from './survey-model.js';

const SURVEY_CSS = `
:root {
  --sv-primary: PRIMARY;
  --sv-accent:  ACCENT;
  --sv-bg:      BG;
  --sv-surface: SURFACE;
  --sv-text:    TEXT;
  --sv-muted:   color-mix(in srgb, TEXT 55%, transparent);
  --sv-line:    color-mix(in srgb, TEXT 16%, transparent);
}
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: var(--sv-bg); color: var(--sv-text); font-family: FONT; }
.sv-wrap { max-width: 680px; margin: 0 auto; padding: 28px 18px 48px; }
.sv-session { font-size: 12px; font-weight: 700; text-transform: uppercase; letter-spacing: .06em; color: var(--sv-primary); margin: 0 0 4px; }
.sv-head h1 { font-size: 26px; font-weight: 800; margin: 0 0 6px; line-height: 1.25; }
.sv-head p { color: var(--sv-muted); font-size: 14.5px; margin: 0 0 4px; line-height: 1.55; }
.sv-hi { font-size: 13px; color: var(--sv-muted); margin-bottom: 18px; }
.sv-hi b { color: var(--sv-text); font-weight: 700; }

.sv-q { background: var(--sv-surface); border: 1px solid var(--sv-line); border-radius: 14px; padding: 18px 20px; margin-bottom: 14px; }
.sv-q legend, .sv-q .sv-label { font-size: 15px; font-weight: 700; padding: 0; margin: 0 0 12px; display: block; }
.sv-req { color: var(--sv-accent); margin-inline-start: 3px; }
.sv-q fieldset { border: 0; padding: 0; margin: 0; }

.sv-opts { display: flex; flex-wrap: wrap; gap: 8px; }
.sv-opts.stack { flex-direction: column; align-items: stretch; }
.sv-opt { position: relative; }
.sv-opt input { position: absolute; inset: 0; opacity: 0; width: 100%; height: 100%; margin: 0; cursor: pointer; }
.sv-opt span { display: block; border: 1px solid var(--sv-line); background: var(--sv-bg); border-radius: 10px;
  padding: 10px 15px; font-size: 14px; font-weight: 600; cursor: pointer; transition: background .12s, border-color .12s; }
.sv-opt input:checked + span { background: var(--sv-primary); border-color: var(--sv-primary); color: #fff; }
.sv-opt input:focus-visible + span { outline: 2px solid var(--sv-accent); outline-offset: 2px; }

/* Rating and NPS are the same control at two widths — a row of numbered pills. */
.sv-scale { display: flex; flex-wrap: wrap; gap: 6px; }
.sv-scale .sv-opt span { min-width: 44px; text-align: center; padding: 10px 6px; font-variant-numeric: tabular-nums; }
.sv-ends { display: flex; justify-content: space-between; font-size: 11.5px; color: var(--sv-muted); margin-top: 8px; }

.sv-q textarea { width: 100%; border: 1px solid var(--sv-line); background: var(--sv-bg); color: var(--sv-text);
  border-radius: 10px; padding: 11px 13px; font-size: 14px; font-family: inherit; resize: vertical; min-height: 92px; }
.sv-q textarea:focus-visible { outline: 2px solid var(--sv-accent); outline-offset: 1px; }

.sv-submit { background: var(--sv-primary); color: #fff; border: 0; border-radius: 11px; padding: 14px 30px;
  font-size: 15px; font-weight: 700; cursor: pointer; font-family: inherit; width: 100%; margin-top: 6px; }
.sv-submit[disabled] { opacity: .55; cursor: default; }
.sv-err { color: #b3261e; font-size: 13px; margin-top: 10px; font-weight: 600; }
.sv-q.bad { border-color: #b3261e; }

.sv-note { text-align: center; padding: 56px 20px; }
.sv-note .sv-mark { font-size: 40px; line-height: 1; margin-bottom: 14px; }
.sv-note h2 { font-size: 21px; font-weight: 800; margin: 0 0 8px; }
.sv-note p { color: var(--sv-muted); font-size: 14.5px; margin: 0; line-height: 1.55; }
.sv-anon { font-size: 12.5px; color: var(--sv-muted); margin-top: 16px; text-align: center; }
`;

// One question -> its markup. Values are always the stored English option
// string; options_display carries what the reader sees.
function renderQuestion(q, T) {
  const name = `q_${q.id}`;
  const req = q.required ? ` <span class="sv-req" aria-hidden="true">*</span>` : '';
  const label = `${esc(q.label)}${req}`;
  const opts = (q.options || []).map(String);
  const shown = q.options_display && q.options_display.length === opts.length ? q.options_display : opts;

  const pill = (value, text, i, extra = '') => `
        <label class="sv-opt"><input type="${extra}" name="${escAttr(name)}" value="${escAttr(value)}"${q.required && extra === 'radio' ? ' required' : ''} />
          <span>${esc(text)}</span></label>`;

  switch (q.kind) {
    case 'text':
      return `<div class="sv-q" data-q="${escAttr(q.id)}">
        <label class="sv-label" for="${escAttr(name)}">${label}</label>
        <textarea id="${escAttr(name)}" name="${escAttr(name)}"${q.required ? ' required' : ''}></textarea>
      </div>`;

    case 'boolean':
      return `<div class="sv-q" data-q="${escAttr(q.id)}"><fieldset>
        <legend>${label}</legend>
        <div class="sv-opts">${pill('yes', T('Yes'), 0, 'radio')}${pill('no', T('No'), 1, 'radio')}</div>
      </fieldset></div>`;

    case 'rating':
    case 'nps': {
      const from = q.kind === 'nps' ? 0 : 1;
      const to   = q.kind === 'nps' ? NPS_MAX : RATING_MAX;
      const nums = [];
      for (let n = from; n <= to; n++) nums.push(n);
      return `<div class="sv-q" data-q="${escAttr(q.id)}"><fieldset>
        <legend>${label}</legend>
        <div class="sv-opts sv-scale">${nums.map(n => pill(String(n), String(n), n, 'radio')).join('')}</div>
        <div class="sv-ends"><span>${esc(q.kind === 'nps' ? T('Not at all likely') : T('Poor'))}</span><span>${esc(q.kind === 'nps' ? T('Extremely likely') : T('Excellent'))}</span></div>
      </fieldset></div>`;
    }

    case 'multiselect':
      return `<div class="sv-q" data-q="${escAttr(q.id)}"><fieldset>
        <legend>${label}</legend>
        <div class="sv-opts stack">${opts.map((o, i) => pill(o, shown[i], i, 'checkbox')).join('')}</div>
      </fieldset></div>`;

    default: // select
      return `<div class="sv-q" data-q="${escAttr(q.id)}"><fieldset>
        <legend>${label}</legend>
        <div class="sv-opts stack">${opts.map((o, i) => pill(o, shown[i], i, 'radio')).join('')}</div>
      </fieldset></div>`;
  }
}

export function renderSurveyHtml({
  event, survey, questions = [], viewer = null, answered = false, closed = null,
  token = null, embed = false, lang = 'en', preview = false,
}) {
  // dir does not inherit across an iframe boundary, so an embedded survey has to
  // be told the language explicitly — the host page appends &lang= to its src.
  const L = lang === 'ar' && event.arabic_enabled !== false ? 'ar' : 'en';
  const T = (s) => t(L, s);
  const primary = event.primary_color || '#624185';
  const accent  = event.accent_color  || '#FFA345';
  const bg      = event.bg_color      || '#ffffff';
  const surface = event.surface_color || '#f7f7fa';
  const text    = event.text_color    || '#1a1a1a';
  const font    = fontFor(L, event.font_family || 'Inter');
  const gfUrl   = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(font)}:wght@400;600;700;800&display=swap`;

  const css = SURVEY_CSS
    .replace(/PRIMARY/g, primary).replace(/ACCENT/g, accent)
    .replace(/BG/g, bg).replace(/SURFACE/g, surface)
    .replace(/TEXT/g, text).replace('FONT', `'${font}', sans-serif`);

  const note = (mark, heading, body) => `
  <div class="sv-note">
    <div class="sv-mark" aria-hidden="true">${mark}</div>
    <h2>${esc(heading)}</h2>
    ${body ? `<p>${esc(body)}</p>` : ''}
  </div>`;

  let bodyHtml;
  if (closed) {
    bodyHtml = note('&#128274;', closed, event.title || '');
  } else if (answered) {
    bodyHtml = note('&#10003;', T('You have already answered this survey.'), survey.thank_you || T('Thank you for your feedback.'));
  } else if (!questions.length) {
    bodyHtml = note('&#128221;', T('This survey has no questions yet.'), '');
  } else {
    bodyHtml = `
  <div class="sv-head">
    ${survey.session_title ? `<p class="sv-session">${esc(survey.session_title)}</p>` : ''}
    <h1>${esc(survey.title || T('Survey'))}</h1>
    ${survey.description ? `<p>${esc(survey.description)}</p>` : ''}
  </div>
  ${viewer ? `<div class="sv-hi">${esc(T('Answering as'))} <b>${esc(viewer.name)}</b></div>` : ''}
  <form id="sv-form" novalidate>
    ${questions.map(q => renderQuestion(q, T)).join('')}
    <button type="submit" class="sv-submit" id="sv-submit">${esc(T('Submit'))}</button>
    <div class="sv-err" id="sv-err" hidden></div>
  </form>
  ${survey.anonymous ? `<p class="sv-anon">${esc(T('Your answers are anonymous.'))}</p>` : ''}`;
  }

  const canSubmit = !closed && !answered && questions.length > 0;

  return `<!DOCTYPE html>
<html lang="${escAttr(L)}" dir="${dirFor(L)}">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<meta name="robots" content="noindex" />
<title>${esc(survey.title || T('Survey'))} — ${esc(event.title || '')}</title>
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link href="${escAttr(gfUrl)}" rel="stylesheet" />
<style>${css}</style>
${embed ? `<style>html, body { background: transparent !important; } .sv-wrap { padding: 0 0 8px; }</style>` : ''}
</head>
<body>
<div class="sv-wrap" id="sv-wrap">${bodyHtml}</div>
${canSubmit ? `
<script>
(function(){
  var QS      = ${scriptJson(questions.map(q => ({ id: q.id, kind: q.kind, required: !!q.required })))};
  var URL_    = ${scriptJson(`/api/surveys/${survey.id}/responses`)};
  var TOKEN   = ${scriptJson(token)};
  var PREVIEW = ${scriptJson(!!preview)};
  var S       = ${scriptJson({
    required: T('This question is required'),
    thanks: survey.thank_you || T('Thank you for your feedback.'),
    thanksHead: T('Answer received'),
    failed: T('Could not send your answers. Please try again.'),
    sending: T('Sending…'),
    submit: T('Submit'),
    previewOff: T('Submitting is disabled in preview.'),
  })};

  var form = document.getElementById('sv-form');
  var btn  = document.getElementById('sv-submit');
  var err  = document.getElementById('sv-err');

  function fail(msg){ err.textContent = msg; err.hidden = false; }

  // Radios and textareas carry native \`required\`; a checkbox group cannot, so
  // that one case is checked here rather than reimplementing the rest.
  function firstMissing(fd){
    for (var i = 0; i < QS.length; i++) {
      var q = QS[i];
      if (!q.required) continue;
      var has = q.kind === 'multiselect'
        ? fd.getAll('q_' + q.id).length > 0
        : !!(fd.get('q_' + q.id) && String(fd.get('q_' + q.id)).trim());
      if (!has) return q;
    }
    return null;
  }

  form.addEventListener('submit', function(e){
    e.preventDefault();
    err.hidden = true;
    document.querySelectorAll('.sv-q.bad').forEach(function(n){ n.classList.remove('bad'); });

    var fd = new FormData(form);
    var missing = firstMissing(fd);
    if (missing) {
      var box = document.querySelector('[data-q="' + missing.id + '"]');
      if (box) { box.classList.add('bad'); box.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
      return fail(S.required);
    }
    if (PREVIEW) return fail(S.previewOff);

    var answers = {};
    QS.forEach(function(q){
      if (q.kind === 'multiselect') {
        var many = fd.getAll('q_' + q.id);
        if (many.length) answers[q.id] = many;
      } else {
        var v = fd.get('q_' + q.id);
        if (v !== null && String(v).trim() !== '') answers[q.id] = v;
      }
    });

    btn.disabled = true; btn.textContent = S.sending;
    fetch(URL_, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ t: TOKEN, answers: answers })
    }).then(function(r){
      return r.json().then(function(d){ return { ok: r.ok, d: d }; });
    }).then(function(res){
      if (!res.ok) throw new Error(res.d && res.d.error ? res.d.error : S.failed);
      document.getElementById('sv-wrap').innerHTML =
        '<div class="sv-note"><div class="sv-mark">&#10003;</div><h2></h2><p></p></div>';
      document.querySelector('.sv-note h2').textContent = S.thanksHead;
      document.querySelector('.sv-note p').textContent  = (res.d && res.d.thank_you) || S.thanks;
      try { parent.postMessage({ type: 'evc-survey-done' }, '*'); } catch (e2) {}
    }).catch(function(e3){
      btn.disabled = false; btn.textContent = S.submit;
      fail(e3.message || S.failed);
    });
  });
})();
</script>` : ''}
</body>
</html>`;
}
