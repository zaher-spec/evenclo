// badges.js — badge rendering library used by routes/badges.js.
//
// Turns a saved (or draft) badge template + a registrant into print-ready HTML,
// sized to the real millimetre dimensions of the card (plus bleed). The visual
// designer (badge-designer.html) produces a design_json of absolutely-positioned
// elements in mm; this renders the exact same element model server-side so the
// preview, the browser-print sheet and the PDF all match the canvas.
//
// design_json = { elements: [ { id, type, x_mm, y_mm, w_mm, h_mm, z, ...type } ] }
//   text        : content (with {{merge_tags}}), style{ font_family, font_size_pt,
//                 font_weight, italic, color, align, valign, line_height, uppercase }
//   qr          : source ('qr_code' | 'url'), url (template when source==='url')
//   image       : src, fit ('cover'|'contain'), opacity
//   field_image : field_key (registration field holding an image URL), radius_mm
//   shape       : shape ('rect'|'ellipse'|'line'), fill, stroke, stroke_width_mm, radius_mm

import QRCode from 'qrcode';

// 1mm = 2.834645669pt, so a font_size_pt converts to mm by dividing by this.
const PT_PER_MM = 2.834645669;

export const DEFAULT_DESIGN = {
  elements: [
    { id: 'e-name', type: 'text', x_mm: 6, y_mm: 12, w_mm: 74, h_mm: 14, z: 2,
      content: '{{full_name}}',
      style: { font_size_pt: 18, font_weight: 'bold', align: 'left', color: '#1a1a1a' } },
    { id: 'e-type', type: 'text', x_mm: 6, y_mm: 28, w_mm: 52, h_mm: 8, z: 2,
      content: '{{attendee_type_name}}',
      style: { font_size_pt: 11, align: 'left', color: '#624185', uppercase: true } },
    { id: 'e-qr', type: 'qr', x_mm: 63, y_mm: 34, w_mm: 17, h_mm: 17, z: 3, source: 'qr_code' },
  ],
};

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g,
    c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// {{key}} → escaped value from the map. Unknown tags render empty.
function fillTags(str, values) {
  return String(str == null ? '' : str).replace(/\{\{\s*([\w.]+)\s*\}\}/g,
    (_, k) => { const v = values[k]; return v == null ? '' : esc(v); });
}

function valueMap(reg, ev, responses) {
  const m = {
    full_name: reg.full_name || '',
    name: reg.full_name || '',
    email: reg.email || '',
    phone: reg.phone || '',
    attendee_type_name: reg.attendee_type_name || '',
    event_title: ev && ev.title ? ev.title : '',
    qr_code: reg.qr_code || '',
    // Table/row + seat number, e.g. "A3" or "Table 7-2". Empty when unseated.
    // Supplied by SEAT_LABEL_SQL in the caller's query (routes/badges.js).
    seat: reg.seat_label || '',
    company_name: reg.company_name || '',
    photo_url: reg.photo_url || '',
  };
  // Registration answers, keyed by field_key, override/extend the built-ins.
  for (const [k, v] of Object.entries(responses || {})) if (k) m[k] = v;
  return m;
}

async function qrDataUri(text) {
  return QRCode.toDataURL(String(text || ' '), { margin: 0, errorCorrectionLevel: 'M', width: 600 });
}

async function renderElement(el, values) {
  const x = Number(el.x_mm) || 0, y = Number(el.y_mm) || 0;
  const w = Number(el.w_mm) || 10, h = Number(el.h_mm) || 10;
  const box = `position:absolute;left:${x}mm;top:${y}mm;width:${w}mm;height:${h}mm;z-index:${el.z || 0};`;

  if (el.type === 'text') {
    const s = el.style || {};
    const sizeMm = ((Number(s.font_size_pt) || 12) / PT_PER_MM).toFixed(3);
    const justify = s.valign === 'middle' ? 'center' : s.valign === 'bottom' ? 'flex-end' : 'flex-start';
    // Arabic-capable fallbacks are appended to whatever the tenant picked, so a
    // Latin face plus an Arabic attendee name still renders real glyphs instead
    // of tofu — the browser falls through per-character.
    const family = esc(s.font_family || 'Arial, Helvetica, sans-serif')
      + ", 'Noto Naskh Arabic', 'Segoe UI', Tahoma, sans-serif";
    const style = box
      + 'overflow:hidden;display:flex;flex-direction:column;justify-content:' + justify + ';'
      + 'font-family:' + family + ';'
      + 'font-size:' + sizeMm + 'mm;'
      + 'font-weight:' + (s.font_weight === 'bold' ? 'bold' : (s.font_weight || 'normal')) + ';'
      + (s.italic ? 'font-style:italic;' : '')
      + 'color:' + esc(s.color || '#000') + ';'
      + 'text-align:' + esc(s.align || 'left') + ';'
      + 'line-height:' + (Number(s.line_height) || 1.2) + ';'
      + (s.uppercase ? 'text-transform:uppercase;' : '');
    // dir="auto" is the whole of Arabic support here: the browser picks the
    // element's direction from its first strong character, so an Arabic name
    // right-aligns, a Latin one left-aligns, and a mixed "أحمد / Ahmed" string
    // shapes correctly — per element, with no template setting and no change to
    // valueMap/fillTags. An explicit style.align still overrides it.
    return '<div dir="auto" style="' + style + '"><div>' + fillTags(el.content || '', values) + '</div></div>';
  }

  if (el.type === 'qr') {
    const payload = el.source === 'url' ? fillTags(el.url || el.content || '', values) : (values.qr_code || '');
    const uri = await qrDataUri(payload);
    return '<img src="' + uri + '" style="' + box + 'object-fit:contain;" />';
  }

  if (el.type === 'image') {
    if (!el.src) return '<div style="' + box + '"></div>';
    return '<img src="' + esc(el.src) + '" style="' + box
      + 'object-fit:' + (el.fit === 'cover' ? 'cover' : 'contain') + ';opacity:' + (el.opacity == null ? 1 : Number(el.opacity)) + ';" />';
  }

  if (el.type === 'field_image') {
    const url = values[el.field_key];
    const radius = Number(el.radius_mm) || 0;
    if (!url) return '<div style="' + box + '"></div>';
    return '<img src="' + esc(url) + '" style="' + box + 'object-fit:cover;border-radius:' + radius + 'mm;" />';
  }

  if (el.type === 'shape') {
    const stroke = el.stroke ? 'border:' + (Number(el.stroke_width_mm) || 0.3) + 'mm solid ' + esc(el.stroke) + ';' : '';
    if (el.shape === 'ellipse')
      return '<div style="' + box + 'background:' + esc(el.fill || 'transparent') + ';' + stroke + 'border-radius:50%;"></div>';
    if (el.shape === 'line')
      return '<div style="' + box + 'background:' + esc(el.stroke || el.fill || '#000') + ';"></div>';
    return '<div style="' + box + 'background:' + esc(el.fill || 'transparent') + ';' + stroke
      + 'border-radius:' + (Number(el.radius_mm) || 0) + 'mm;"></div>';
  }

  return '';
}

// The card itself (one badge face), at trim size. Bleed is added by the page.
async function renderCard(template, reg, ev, responses, { guides = false } = {}) {
  const W = Number(template.width_mm) || 86, H = Number(template.height_mm) || 54;
  const safe = Number(template.safe_margin_mm) || 0;
  const values = valueMap(reg, ev, responses);

  let inner;
  if (template.mode === 'html') {
    inner = fillTags(template.html || '', values);
  } else {
    const design = typeof template.design_json === 'string'
      ? JSON.parse(template.design_json || '{}') : (template.design_json || {});
    const els = (design.elements || []).slice().sort((a, b) => (a.z || 0) - (b.z || 0));
    const parts = [];
    for (const el of els) parts.push(await renderElement(el, values));
    inner = parts.join('');
  }

  const guideHtml = guides
    ? '<div style="position:absolute;left:0;top:0;width:' + W + 'mm;height:' + H + 'mm;outline:0.2mm dashed rgba(214,51,90,.6);pointer-events:none;"></div>'
      + (safe ? '<div style="position:absolute;left:' + safe + 'mm;top:' + safe + 'mm;width:' + (W - 2 * safe) + 'mm;height:' + (H - 2 * safe) + 'mm;outline:0.2mm dashed rgba(63,124,196,.6);pointer-events:none;"></div>' : '')
    : '';

  return '<div class="badge-card" style="position:relative;width:' + W + 'mm;height:' + H + 'mm;background:'
    + esc(template.background || '#ffffff') + ';overflow:hidden;box-sizing:border-box;">' + inner + guideHtml + '</div>';
}

// Google Fonts families this shell may need to load. Only web fonts belong here;
// a generic stack like "Arial, Helvetica, sans-serif" resolves locally.
const LOCAL_FONT_STACKS = /^(arial|helvetica|times|courier|georgia|verdana|tahoma|impact|serif|sans-serif|monospace|system-ui|-apple-system)/i;

// Which web fonts a design actually uses. The shell used to load NONE, so any
// element set to a Google font (Latin or Arabic) silently printed in the
// browser's default face — and Arabic text printed as tofu boxes wherever the
// printing machine had no Arabic font at all.
function webFontsUsed(design) {
  const out = new Set();
  for (const el of (design.elements || [])) {
    const fam = String((el.style && el.style.font_family) || '').split(',')[0].trim().replace(/['"]/g, '');
    if (fam && !LOCAL_FONT_STACKS.test(fam)) out.add(fam);
  }
  return [...out];
}

function pageShell(bodyHtml, pageW, pageH, fonts = []) {
  // One request for every family in the design. Puppeteer's setContent waits for
  // networkidle0, so the PDF path blocks on this too rather than racing it.
  const link = fonts.length
    ? '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?'
      + fonts.map(f => 'family=' + encodeURIComponent(f).replace(/%20/g, '+') + ':wght@400;700').join('&')
      + '&display=swap">'
    : '';
  return '<!DOCTYPE html><html><head><meta charset="utf-8">'
    + link
    + '<style>'
    + '@page{size:' + pageW + 'mm ' + pageH + 'mm;margin:0;}'
    + '*{box-sizing:border-box;}html,body{margin:0;padding:0;}'
    + '.badge-page{width:' + pageW + 'mm;height:' + pageH + 'mm;page-break-after:always;display:flex;align-items:center;justify-content:center;overflow:hidden;}'
    + '.badge-page:last-child{page-break-after:auto;}'
    + 'img{display:block;}'
    + '</style></head><body>' + bodyHtml + '</body></html>';
}

function pageSize(template) {
  const bleed = Number(template.bleed_mm) || 0;
  return {
    W: (Number(template.width_mm) || 86) + 2 * bleed,
    H: (Number(template.height_mm) || 54) + 2 * bleed,
  };
}

// A template's web fonts, for pageShell to load. Empty in raw-HTML mode, where
// the tenant owns the whole document and their own <link> tags.
function templateFonts(template) {
  if (template.mode === 'html') return [];
  const design = typeof template.design_json === 'string'
    ? JSON.parse(template.design_json || '{}') : (template.design_json || {});
  return webFontsUsed(design);
}

export async function renderBadge(template, reg, ev, opts = {}) {
  const { W, H } = pageSize(template);
  const card = await renderCard(template, reg, ev, opts.responses || {}, { guides: opts.guides });
  return pageShell('<div class="badge-page">' + card + '</div>', W, H, templateFonts(template));
}

export async function renderBadgeBatch(template, regs, ev, opts = {}) {
  const { W, H } = pageSize(template);
  const byId = opts.responsesById || {};
  const pages = [];
  for (const reg of regs) {
    const card = await renderCard(template, reg, ev, byId[reg.id] || {}, { guides: false });
    pages.push('<div class="badge-page">' + card + '</div>');
  }
  return pageShell(pages.join(''), W, H, templateFonts(template));
}

// { field_key: value } for a registrant's saved registration answers.
export async function loadResponsesByKey(pool, registrantId) {
  const { rows } = await pool.query(
    `SELECT f.field_key AS key, rr.value AS value
       FROM registration_responses rr
       JOIN event_registration_fields f ON f.id = rr.field_id
      WHERE rr.registrant_id = $1`, [registrantId]);
  const map = {};
  for (const r of rows) if (r.key) map[r.key] = r.value;
  return map;
}

// HTML → PDF buffer. Uses Puppeteer when present; otherwise throws NO_PDF so the
// router can steer the user to browser printing (the phase-1 path). Chromium is
// heavy and optional, so this stays a soft dependency.
export async function htmlToPdf(html, { width_mm, height_mm } = {}) {
  let puppeteer;
  try { puppeteer = (await import('puppeteer')).default; }
  catch {
    const e = new Error('PDF generation needs Puppeteer, which isn’t installed.');
    e.code = 'NO_PDF';
    throw e;
  }
  // Fonts come from the Google Fonts <link> in pageShell, and networkidle0
  // below is what makes that safe. The Dockerfile also installs fonts-noto-core
  // now that Puppeteer is a real dependency: node:20-slim ships no fonts, so
  // without it the local fallback stack in renderElement resolves to nothing
  // and Arabic prints as tofu on any design that doesn't pick a Google Arabic
  // family. The browser itself is Debian's chromium at
  // PUPPETEER_EXECUTABLE_PATH, not a second copy downloaded by npm.
  const browser = await puppeteer.launch({ args: ['--no-sandbox', '--disable-setuid-sandbox'] });
  try {
    const page = await browser.newPage();
    await page.setContent(html, { waitUntil: 'networkidle0' });
    return await page.pdf({
      width: width_mm + 'mm', height: height_mm + 'mm',
      printBackground: true, margin: { top: 0, right: 0, bottom: 0, left: 0 },
    });
  } finally { await browser.close(); }
}
