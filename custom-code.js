// custom-code.js
// Rules for a section whose markup is pasted code (event_sections.override_html),
// usually lifted whole from Lovable or Claude Design. One file, so the server
// that renders the editor canvas and the editor that writes the edits back count
// the same elements in the same order.
//
// Three jobs:
//   - slots: the leaf text elements and <img> tags of the pasted markup, numbered
//     in source order. The canvas tags slot N, the editor rewrites slot N in the
//     stored code. Edits only ever change what is inside a slot, so the numbering
//     holds for the whole editing session.
//   - tokens: the CSS custom properties declared on the code's top-level :root,
//     which is where these tools put the palette and the faces.
//   - containment: pasted code is a whole page, so its <html>/<head>/<body> are
//     dropped and every rule in its stylesheets is scoped to the section.
//
// Loaded by page-editor.html over express.static and imported by
// section-renderer.js. Pure string work: no imports, no DOM.

// ── protected ranges: never look for tags inside these ──
function protectedRanges(html) {
  const out = [];
  const re = /<!--[\s\S]*?-->|<(script|style|textarea|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;
  let m;
  while ((m = re.exec(html))) out.push([m.index, m.index + m[0].length]);
  return out;
}
const inRanges = (ranges, i) => ranges.some(([a, b]) => i >= a && i < b);

const ATTRS = `((?:[^>"']|"[^"]*"|'[^']*')*)`;
const TEXT_TAGS = 'h[1-6]|p|a|button|span|li|label|strong|em|b|i|u|s|small|mark|q|cite|time|sup|sub|abbr|code|figcaption|blockquote|caption|legend|summary|td|th|dt|dd|div';

// Elements whose whole content is plain text: <h1 class="x">Hello</h1>.
// An element holding other tags is not a slot; its leaf children are.
export function textSlots(html) {
  const src = String(html || '');
  const ranges = protectedRanges(src);
  const re = new RegExp(`<(${TEXT_TAGS})\\b${ATTRS}>([^<]*)<\\/\\1\\s*>`, 'gi');
  const out = [];
  let m;
  while ((m = re.exec(src))) {
    if (!/\S/.test(m[3]) || inRanges(ranges, m.index)) continue;
    const innerStart = m.index + 1 + m[1].length + m[2].length + 1;
    out.push({ tagEnd: m.index + 1 + m[1].length, start: innerStart, end: innerStart + m[3].length, text: m[3] });
  }
  return out;
}

const SRC_ATTR = /(\ssrc\s*=\s*)("[^"]*"|'[^']*'|[^\s>]+)/i;

export function imageSlots(html) {
  const src = String(html || '');
  const ranges = protectedRanges(src);
  const re = new RegExp(`<img\\b${ATTRS}>`, 'gi');
  const out = [];
  let m;
  while ((m = re.exec(src))) {
    if (inRanges(ranges, m.index)) continue;
    const s = m[1].match(SRC_ATTR);
    out.push({ start: m.index, end: m.index + m[0].length, tagEnd: m.index + 4, src: s ? s[2].replace(/^["']|["']$/g, '') : '' });
  }
  return out;
}

// Tag every slot for the editor canvas. Never used on the public page.
export function annotate(html) {
  const src = String(html || '');
  const marks = [
    ...textSlots(src).map((s, n) => [s.tagEnd, ` data-evc-ctext="${n}"`]),
    ...imageSlots(src).map((s, n) => [s.tagEnd, ` data-evc-cimg="${n}"`]),
  ].sort((a, b) => b[0] - a[0]);
  let out = src;
  for (const [at, attr] of marks) out = out.slice(0, at) + attr + out.slice(at);
  return out;
}

const escText = t => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escAttr = t => escText(t).replace(/"/g, '&quot;');

// Returns the new code, or null when slot n does not exist.
export function setText(html, n, text) {
  const s = textSlots(html)[n];
  if (!s) return null;
  return html.slice(0, s.start) + escText(text) + html.slice(s.end);
}

export function setImage(html, n, url) {
  const s = imageSlots(html)[n];
  if (!s) return null;
  // A srcset would keep showing the old picture, so it goes with the old src.
  let tag = html.slice(s.start, s.end).replace(/\ssrcset\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/i, '');
  const val = `"${escAttr(url)}"`;
  tag = SRC_ATTR.test(tag) ? tag.replace(SRC_ATTR, (_, pre) => pre + val) : tag.replace(/^<img\b/i, `<img src=${val}`);
  return html.slice(0, s.start) + tag + html.slice(s.end);
}

// ── tokens ──

// Index of the "}" closing the block whose "{" is at `open`; skips comments and strings.
function closeBrace(css, open) {
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    const c = css[i];
    if (c === '/' && css[i + 1] === '*') { const e = css.indexOf('*/', i + 2); i = e < 0 ? css.length : e + 1; }
    else if (c === '"' || c === "'") { const e = css.indexOf(c, i + 1); i = e < 0 ? css.length : e; }
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return i;
  }
  return css.length;
}

// Body ranges of the top-level `:root { … }` blocks. Not the ones inside
// @media: a dark-mode :root must not be overwritten by the light value.
function rootBlocks(css, offset = 0) {
  const out = [];
  let i = 0, start = 0;
  while (i < css.length) {
    const c = css[i];
    if (c === '/' && css[i + 1] === '*') { const e = css.indexOf('*/', i + 2); i = e < 0 ? css.length : e + 2; start = i; continue; }
    if (c === ';') { start = i + 1; i++; continue; }
    if (c === '{') {
      const end = closeBrace(css, i);
      if (css.slice(start, i).split(',').some(sel => sel.trim() === ':root')) out.push([offset + i + 1, offset + end]);
      i = end + 1; start = i; continue;
    }
    i++;
  }
  return out;
}

function stylesheets(src, isHtml) {
  if (!isHtml) return [[0, src.length]];
  const out = [], re = /(<style\b[^>]*>)([\s\S]*?)<\/style\s*>/gi;
  let m;
  while ((m = re.exec(src))) out.push([m.index + m[1].length, m.index + m[1].length + m[2].length]);
  return out;
}

const DECL = /(--[\w-]+)\s*:\s*([^;}]+)/g;

export function tokenKind(value) {
  const v = String(value).trim();
  if (/^#[0-9a-f]{3,8}$/i.test(v) || /^(rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(.*\)$/i.test(v)) return 'color';
  if (/["']/.test(v) || /\b(sans-serif|serif|monospace|cursive|fantasy|system-ui)\s*$/i.test(v)) return 'font';
  if (/^-?\d*\.?\d+(px|rem|em|vw|vh|ch|%)$/.test(v)) return 'size';
  return 'other';
}

// [{ name, value, kind }] in declaration order; a later declaration wins, as in CSS.
export function readTokens(src, isHtml) {
  const s = String(src || '');
  const found = new Map();
  for (const [a, b] of stylesheets(s, isHtml)) {
    for (const [x, y] of rootBlocks(s.slice(a, b), a)) {
      let m;
      DECL.lastIndex = 0;
      const body = s.slice(x, y);
      while ((m = DECL.exec(body))) found.set(m[1], m[2].trim());
    }
  }
  return [...found].map(([name, value]) => ({ name, value, kind: tokenKind(value) }));
}

export function setToken(src, isHtml, name, value) {
  const s = String(src || '');
  const blocks = stylesheets(s, isHtml).flatMap(([a, b]) => rootBlocks(s.slice(a, b), a));
  let out = s;
  for (const [x, y] of blocks.reverse()) {
    const body = out.slice(x, y).replace(DECL, (all, n, v) => n === name ? `${n}: ${value}` : all);
    out = out.slice(0, x) + body + out.slice(y);
  }
  return out;
}

export function googleFontHref(family, weights) {
  return `https://fonts.googleapis.com/css2?family=${String(family).trim().replace(/ /g, '+')}:wght@${(weights && weights.length ? weights : [400, 700]).join(';')}&display=swap`;
}

// ── containment ──

// A pasted file is a whole page. Its doctype, <html>/<head>/<body> tags, metas
// and title mean nothing inside a section; its <link>, <style> and <script> stay.
export function cleanDocument(html) {
  const src = String(html || '');
  const ranges = protectedRanges(src);
  return src.replace(/<!doctype[^>]*>|<\/?(?:html|head|body)\b[^>]*>|<meta\b[^>]*>|<base\b[^>]*>|<title\b[^>]*>[^<]*<\/title\s*>/gi,
    (m, at) => inRanges(ranges, at) ? m : '').trim();
}

function splitSelectors(sel) {
  const out = [];
  let depth = 0, cur = '';
  for (const c of sel) {
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    if (c === ',' && depth === 0) { out.push(cur); cur = ''; } else cur += c;
  }
  out.push(cur);
  return out;
}

// shortcut: a page-level qualifier like html[dir=rtl] .x lands on the section
// wrapper, where it never matches; scope those by hand if a paste needs them.
function scopeSelector(sel, scope) {
  const s = sel.trim();
  if (!s) return '';
  const lead = s.match(/^(?:(?::root|html|body)(?=$|[\s.#[:>+~])\s*)+/i);
  if (!lead) return `${scope} ${s}`;
  const rest = s.slice(lead[0].length);
  if (!rest) return scope;
  return /\s$/.test(lead[0]) ? `${scope} ${rest}` : `${scope}${rest}`;
}

const NESTING_AT = /^@(media|supports|container|layer|document)\b/i;

// Prefix every rule with `scope`. Rules inside @media/@supports are scoped too;
// @keyframes, @font-face and the like are copied as they are.
export function scopeCss(css, scope) {
  const src = String(css || '');
  let out = '', i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) { out += c; i++; continue; }
    if (c === '/' && src[i + 1] === '*') { const e = src.indexOf('*/', i + 2); const j = e < 0 ? src.length : e + 2; out += src.slice(i, j); i = j; continue; }
    const brace = src.indexOf('{', i), semi = src.indexOf(';', i);
    if (brace < 0) { out += src.slice(i); break; }
    if (c === '@' && semi >= 0 && semi < brace) { out += src.slice(i, semi + 1); i = semi + 1; continue; }
    const head = src.slice(i, brace), end = closeBrace(src, brace), body = src.slice(brace + 1, end);
    if (c === '@') out += head + '{' + (NESTING_AT.test(head.trim()) ? scopeCss(body, scope) : body) + '}';
    else out += splitSelectors(head).map(x => scopeSelector(x, scope)).filter(Boolean).join(', ') + ' {' + body + '}';
    i = end + 1;
  }
  return out;
}

export function scopeStyles(html, scope) {
  return String(html || '').replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style\s*>)/gi, (_, a, css, b) => a + scopeCss(css, scope) + b);
}
