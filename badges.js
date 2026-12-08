// badges.js — badge rendering library used by routes/badges.js.
//
// Turns a saved (or draft) badge template + a registrant into print-ready HTML,
// sized to the real millimetre dimensions of the card (plus bleed). The visual
// designer (badge-designer.html) produces a design_json of absolutely-positioned
// elements in mm; this renders the exact same element model server-side so the
// preview, the browser-print sheet and the PDF all match the canvas. The
// element model is documented in badge-render.js.

import QRCode from 'qrcode';
import { DEFAULT_DESIGN, valueMap, renderBadgeFromValues, renderBadgeBatchFromValues, packQrMatrix } from './badge-render.js';

// The rendering itself lives in badge-render.js, import-free, so the kiosk can
// print the same badge with no connection. This file adds what only the server
// has: the qrcode package, the database and Puppeteer.
export { DEFAULT_DESIGN };

async function qrDataUri(text) {
  return QRCode.toDataURL(String(text || ' '), { margin: 0, errorCorrectionLevel: 'M', width: 600 });
}

// The module matrix for one payload, packed for the kiosk's offline pack
// (badge-render.js#qrMatrixSvg draws it). Same encoder settings as qrDataUri.
export function qrMatrix(text) {
  const { modules } = QRCode.create(String(text || ' '), { errorCorrectionLevel: 'M' });
  return packQrMatrix(modules.size, modules.data);
}

export async function renderBadge(template, reg, ev, opts = {}) {
  return renderBadgeFromValues(template, valueMap(reg, ev, opts.responses || {}), qrDataUri, { guides: opts.guides });
}

export async function renderBadgeBatch(template, regs, ev, opts = {}) {
  const byId = opts.responsesById || {};
  return renderBadgeBatchFromValues(template, regs.map(reg => valueMap(reg, ev, byId[reg.id] || {})), qrDataUri);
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
