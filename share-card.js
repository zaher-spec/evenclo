// share-card.js — what an "I'm attending" card IS, and the caption that goes
// with it. Import-free and pure: the organizer's editor (share-card.html) loads
// it over express.static and draws its live preview from cardHtml(), and the
// server screenshots the very same cardHtml() with Puppeteer before posting. So
// the preview cannot drift from the post — the rule seat-layout.js keeps.
//
// Geometry is the floor plan's contract: PERCENTAGES of the canvas, measured
// from the element's CENTRE, so a design survives a change of format.

export const FORMATS = {
  square:    { w: 1200, h: 1200 },
  landscape: { w: 1200, h: 675 },
};

// The platforms' own marks (Simple Icons paths, CC0), drawn in currentColor so
// a button's text colour is the logo's colour. One copy: the thank-you page,
// the email landing page and the composer all take them from here.
export const PROVIDER_ICONS = {
  linkedin: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false" fill="currentColor"><path d="M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433a2.062 2.062 0 1 1 0-4.125 2.062 2.062 0 0 1 0 4.125zM7.119 20.452H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z"/></svg>',
  x: '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false" fill="currentColor"><path d="M18.901 1.153h3.68l-8.04 9.19L24 22.846h-7.406l-5.8-7.584-6.638 7.584H.474l8.6-9.83L0 1.154h7.594l5.243 6.932ZM17.61 20.644h2.039L6.486 3.24H4.298Z"/></svg>',
};

export const CAPTION_VARS = ['event_title', 'event_date', 'event_link', 'venue'];

export const DEFAULT_CAPTION = {
  en: "I'm attending {{event_title}} on {{event_date}}! Join me: {{event_link}}",
  ar: 'يسعدني أن أشارك في {{event_title}} بتاريخ {{event_date}}. للتسجيل: {{event_link}}',
};

const clamp = (v, lo, hi, d) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d;
};
const colour = (v, d) => (/^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(String(v || '')) ? String(v) : d);
const text = (v, max) => String(v == null ? '' : v).slice(0, max);

// The only reader of events.share_card. Anything missing or out of range falls
// back to a sane default rather than failing, so a half-saved design still
// renders.
export function normalizeCard(raw) {
  const c = raw && typeof raw === 'object' ? raw : {};
  const p = c.photo || {}, n = c.name || {}, cap = c.caption || {};
  return {
    enabled: c.enabled === true,
    format: FORMATS[c.format] ? c.format : 'square',
    background_url: typeof c.background_url === 'string' && c.background_url ? c.background_url : null,
    background_color: colour(c.background_color, '#624185'),
    photo: {
      x: clamp(p.x, 0, 100, 50), y: clamp(p.y, 0, 100, 40),
      size: clamp(p.size, 5, 90, 30),                 // diameter, % of width
      ring_color: colour(p.ring_color, '#ffffff'),
      ring_width: clamp(p.ring_width, 0, 40, 8),      // px on the full-size card
    },
    name: {
      x: clamp(n.x, 0, 100, 50), y: clamp(n.y, 0, 100, 72),
      w: clamp(n.w, 10, 100, 80), h: clamp(n.h, 3, 60, 12),
      size: clamp(n.size, 1, 20, 6),                  // font size, % of width
      color: colour(n.color, '#ffffff'),
      align: ['left', 'center', 'right'].includes(n.align) ? n.align : 'center',
      weight: [400, 600, 700, 800].includes(Number(n.weight)) ? Number(n.weight) : 800,
    },
    caption: {
      en: text(cap.en, 1000) || DEFAULT_CAPTION.en,
      ar: text(cap.ar, 1000) || DEFAULT_CAPTION.ar,
    },
  };
}

const escHtml = s => String(s == null ? '' : s).replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// The whole card as one HTML document of exactly the format's pixel size.
// `photoSrc` / `backgroundSrc` are URLs in the editor and data: URLs on the
// server (which runs Chromium with the network shut; see routes/share.js).
// The inline script shrinks a long name until it fits its box — the same code
// runs in the editor's iframe and in the screenshot.
export function cardHtml(card, { name = '', photoSrc = '', backgroundSrc = '', font = 'Inter' } = {}) {
  const c = normalizeCard(card);
  const { w, h } = FORMATS[c.format];
  const f = String(font || 'Inter').replace(/[^\w \-]/g, '');
  const bg = backgroundSrc || c.background_url;
  const d = c.photo.size * w / 100;
  return `<!DOCTYPE html><html><head><meta charset="utf-8">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=${encodeURIComponent(f)}:wght@400;600;700;800&display=block">
<style>
html,body{margin:0;width:${w}px;height:${h}px;overflow:hidden;background:${c.background_color}}
.bg{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.ph{position:absolute;left:${c.photo.x}%;top:${c.photo.y}%;width:${d}px;height:${d}px;transform:translate(-50%,-50%);
  border-radius:50%;object-fit:cover;box-sizing:border-box;border:${c.photo.ring_width}px solid ${c.photo.ring_color};background:#ddd}
.nm{position:absolute;left:${c.name.x}%;top:${c.name.y}%;width:${c.name.w}%;height:${c.name.h}%;transform:translate(-50%,-50%);
  display:flex;align-items:center;justify-content:${c.name.align === 'left' ? 'flex-start' : c.name.align === 'right' ? 'flex-end' : 'center'};
  text-align:${c.name.align};overflow:hidden}
.nm span{font-family:'${f}','Noto Sans','Noto Sans Arabic',sans-serif;font-weight:${c.name.weight};color:${c.name.color};
  font-size:${(c.name.size * w / 100).toFixed(1)}px;line-height:1.15;overflow-wrap:anywhere}
</style></head><body>
${bg ? `<img class="bg" src="${escHtml(bg)}" alt="">` : ''}
${photoSrc ? `<img class="ph" src="${escHtml(photoSrc)}" alt="">` : '<div class="ph"></div>'}
<div class="nm"><span dir="auto">${escHtml(name)}</span></div>
<script>(function(){var b=document.querySelector('.nm'),s=b.firstChild,z=parseFloat(getComputedStyle(s).fontSize);
function fit(){while((s.scrollHeight>b.clientHeight||s.scrollWidth>b.clientWidth)&&z>8){z-=2;s.style.fontSize=z+'px';}}
fit();if(document.fonts)document.fonts.ready.then(fit);})();</script>
</body></html>`;
}

// The caption with its {{vars}} filled. Unknown vars are left as typed so the
// organizer sees their own typo in the preview.
export function fillCaption(template, vars) {
  return String(template || '').replace(/\{\{\s*(\w+)\s*\}\}/g, (m, k) =>
    (CAPTION_VARS.includes(k) && vars && vars[k] != null ? String(vars[k]) : m));
}

// X's own weighting (twitter-text v3): most scripts — Latin, Arabic, Cyrillic —
// count 1 per code point, everything else (CJK, emoji) 2, and every URL 23
// whatever its length. The composer's counter and the server's refusal both
// call this, so a caption the counter accepts is one the server sends.
export const X_MAX = 280;
export function xLength(s) {
  let n = 0;
  const str = String(s || '').replace(/https?:\/\/\S+/g, () => { n += 23; return ''; });
  for (const ch of str) {
    const cp = ch.codePointAt(0);
    const light = cp <= 4351 || (cp >= 8192 && cp <= 8205) || (cp >= 8208 && cp <= 8223) || (cp >= 8242 && cp <= 8247);
    n += light ? 1 : 2;
  }
  return n;
}

// LinkedIn's Posts API reads `commentary` as "little text": these characters
// are markup and must be backslash-escaped or the post is cut or rejected.
// A #word becomes a real hashtag rather than an escaped "#".
export const LINKEDIN_MAX = 3000;
export function linkedinText(s) {
  const esc = t => t.replace(/[\\|{}@\[\]()<>#*_~]/g, c => '\\' + c);
  return String(s || '').split(/(#[\p{L}\p{N}_]+)/u).map(part =>
    /^#[\p{L}\p{N}_]+$/u.test(part) ? `{hashtag|\\#|${part.slice(1)}}` : esc(part)).join('');
}
