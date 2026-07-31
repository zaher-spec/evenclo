// certificate-renderer.js
// The attendee's certificate list, at /certificate?t=<qr_code> on an event
// subdomain. Same contract as survey-renderer.js and seating-renderer.js: a
// pure function, branding read off the event row, ?embed=1 for a section iframe.
//
// This page does NOT render the certificate itself — that is badges.js#
// renderBadge, opened in a new tab and printed. This is only the list of what
// the holder of the link has earned and, where they have not, what is missing.

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const escAttr = esc;
import { t, dirFor, fontFor } from './i18n.js';

const CERT_CSS = `
:root {
  --ct-primary: PRIMARY;
  --ct-accent:  ACCENT;
  --ct-bg:      BG;
  --ct-surface: SURFACE;
  --ct-text:    TEXT;
  --ct-muted:   color-mix(in srgb, TEXT 55%, transparent);
  --ct-line:    color-mix(in srgb, TEXT 16%, transparent);
}
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: var(--ct-bg); color: var(--ct-text); font-family: FONT; }
.ct-wrap { max-width: 620px; margin: 0 auto; padding: 30px 18px 48px; }
.ct-head h1 { font-size: 25px; font-weight: 800; margin: 0 0 6px; }
.ct-head p { color: var(--ct-muted); font-size: 14px; margin: 0 0 22px; }

.ct-item { background: var(--ct-surface); border: 1px solid var(--ct-line); border-radius: 14px;
  padding: 18px 20px; margin-bottom: 12px; display: flex; gap: 14px; align-items: center; flex-wrap: wrap; }
.ct-item h2 { font-size: 16px; font-weight: 700; margin: 0; flex: 1; min-width: 160px; }
.ct-get { background: var(--ct-primary); color: #fff; text-decoration: none; border-radius: 10px;
  padding: 11px 20px; font-size: 14px; font-weight: 700; display: inline-block; }
.ct-locked { border-style: dashed; }
.ct-why { flex-basis: 100%; font-size: 13.5px; color: var(--ct-muted); line-height: 1.5; margin: 0; }
.ct-why a { color: var(--ct-primary); font-weight: 700; }
.ct-lock { font-size: 19px; opacity: .55; }

.ct-note { text-align: center; padding: 56px 20px; }
.ct-note .ct-mark { font-size: 38px; line-height: 1; margin-bottom: 14px; }
.ct-note h2 { font-size: 20px; font-weight: 800; margin: 0 0 8px; }
.ct-note p { color: var(--ct-muted); font-size: 14px; margin: 0; line-height: 1.55; }
`;

export function renderCertificatesHtml({
  event, viewer = null, certificates = [], needsLink = false, token = null,
  embed = false, lang = 'en',
}) {
  const L = lang === 'ar' && event.arabic_enabled !== false ? 'ar' : 'en';
  const T = (s) => t(L, s);
  const font = fontFor(L, event.font_family || 'Inter');
  const gfUrl = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(font)}:wght@400;600;700;800&display=swap`;

  const css = CERT_CSS
    .replace(/PRIMARY/g, event.primary_color || '#624185')
    .replace(/ACCENT/g, event.accent_color || '#FFA345')
    .replace(/BG/g, event.bg_color || '#ffffff')
    .replace(/SURFACE/g, event.surface_color || '#f7f7fa')
    .replace(/TEXT/g, event.text_color || '#1a1a1a')
    .replace('FONT', `'${font}', sans-serif`);

  const note = (mark, heading, body) => `
  <div class="ct-note">
    <div class="ct-mark" aria-hidden="true">${mark}</div>
    <h2>${esc(heading)}</h2>
    ${body ? `<p>${esc(body)}</p>` : ''}
  </div>`;

  let body;
  if (needsLink) {
    body = note('&#128273;', T('Open the personal link from your email'),
      T('Your certificate is issued to you by name, so it needs the link we emailed you.'));
  } else if (!certificates.length) {
    body = note('&#128196;', T('No certificates for this event yet'),
      T('If one is issued later, this page is where you will find it.'));
  } else {
    body = `
  <div class="ct-head">
    <h1>${esc(T('Your certificates'))}</h1>
    <p>${esc(event.title || '')}${viewer ? ` — ${esc(viewer.name)}` : ''}</p>
  </div>
  ${certificates.map(c => c.blocked ? `
  <div class="ct-item ct-locked">
    <span class="ct-lock" aria-hidden="true">&#128274;</span>
    <h2>${esc(c.name)}</h2>
    <p class="ct-why">${esc(T(c.blocked))}${c.blocked_survey ? ` <a href="/survey/${escAttr(c.blocked_survey.id)}${token ? `?t=${encodeURIComponent(token)}` : ''}">${esc(T('Answer it now'))} &rarr;</a>` : ''}</p>
  </div>` : `
  <div class="ct-item">
    <h2>${esc(c.name)}</h2>
    <a class="ct-get" href="/certificate/${escAttr(c.id)}?t=${encodeURIComponent(token || '')}&amp;print=1" target="_blank" rel="noopener">${esc(T('Download'))}</a>
  </div>`).join('')}`;
  }

  return `<!DOCTYPE html>
<html lang="${escAttr(L)}" dir="${dirFor(L)}">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<meta name="robots" content="noindex" />
<title>${esc(T('Your certificates'))} — ${esc(event.title || '')}</title>
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link href="${escAttr(gfUrl)}" rel="stylesheet" />
<style>${css}</style>
${embed ? `<style>html, body { background: transparent !important; } .ct-wrap { padding: 0 0 8px; }</style>` : ''}
</head>
<body><div class="ct-wrap">${body}</div></body>
</html>`;
}
