// packages/artwork-template.js
//
// Generates the template an exhibitor designs into: trim line, bleed area, safe
// zone, all pre-marked at the exact size.
//
// This is the half that actually prevents bad artwork. Validation only tells
// someone they got it wrong three weeks before the show; a template stops them
// getting it wrong at all. The trade's own guidance is that exhibitors working
// with experienced producers get a marked-up template for every panel.

import { PDFDocument, rgb, StandardFonts } from 'pdf-lib';

const PT_PER_MM = 72 / 25.4;
const mm = (v) => v * PT_PER_MM;

// Exported so it can be tested. A fixed stroke is invisible on a large panel:
// 1.4pt on a 5m wall is 0.007% of the width, which renders as nothing at
// fit-to-screen -- the designer opens what looks like a blank page. Only
// rendering the PDF to an image caught this; no assertion I had would have.
export function templateStrokeWeight(pageWmm, pageHmm) {
  return Math.max(0.75, Math.min(mm(pageWmm), mm(pageHmm)) * 0.0018);
}
export function templateDashLength(pageWmm, pageHmm) {
  return Math.max(mm(3), Math.min(mm(pageWmm), mm(pageHmm)) * 0.012);
}

export async function buildArtworkTemplate({ spec, label, eventTitle, packageName }) {
  const w = Number(spec.width_mm), h = Number(spec.height_mm);
  if (!(w > 0 && h > 0)) throw new Error('Template needs width_mm and height_mm');
  const bleed = Number(spec.bleed_mm) || 0;
  const safe = Number(spec.safe_zone_mm) || 0;
  const scale = Number(spec.scale) || 1;

  // The page IS the bleed size, at the spec's scale. Designers place art to the
  // page edge; the trim line is drawn inside it.
  const pageW = (w + bleed * 2) * scale;
  const pageH = (h + bleed * 2) * scale;

  const doc = await PDFDocument.create();
  const page = doc.addPage([mm(pageW), mm(pageH)]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);

  const magenta = rgb(0.92, 0.1, 0.55);
  const cyan = rgb(0.1, 0.6, 0.9);
  const grey = rgb(0.62, 0.62, 0.62);

  page.drawRectangle({ x: 0, y: 0, width: mm(pageW), height: mm(pageH), color: rgb(1, 1, 1) });

  // Stroke weight MUST scale with the panel. A 1.4pt line on a 5m wall is
  // 0.007% of the width -- it renders as nothing at fit-to-screen, so the
  // designer opens a template that looks blank. Tie it to the short edge.
  const stroke = templateStrokeWeight(pageW, pageH);
  const dash = templateDashLength(pageW, pageH);

  // Bleed area — everything outside the trim gets cut off.
  if (bleed > 0) {
    page.drawRectangle({
      x: stroke / 2, y: stroke / 2,
      width: mm(pageW) - stroke, height: mm(pageH) - stroke,
      borderColor: cyan, borderWidth: stroke, opacity: 0, borderOpacity: 1,
    });
  }
  // Trim: where the guillotine actually falls.
  page.drawRectangle({
    x: mm(bleed * scale), y: mm(bleed * scale),
    width: mm(w * scale), height: mm(h * scale),
    borderColor: magenta, borderWidth: stroke * 1.6, opacity: 0, borderOpacity: 1,
  });
  // Safe zone: keep logos and text inside this or they get trimmed off.
  if (safe > 0) {
    page.drawRectangle({
      x: mm((bleed + safe) * scale), y: mm((bleed + safe) * scale),
      width: mm((w - safe * 2) * scale), height: mm((h - safe * 2) * scale),
      borderColor: grey, borderWidth: stroke, dashArray: [dash, dash], opacity: 0, borderOpacity: 1,
    });
  }

  // Labels sized relative to the panel — a 12pt caption is invisible on a 5m wall.
  const fs = Math.max(8, Math.min(mm(pageH) * 0.018, 48));
  const pad = mm(Math.max(4, bleed * scale + 3));
  const lines = [
    `${eventTitle || ''}${packageName ? ' — ' + packageName : ''}`,
    label || 'Artwork',
    `Trim ${w} × ${h} mm${scale !== 1 ? `  ·  template at ${scale}× scale` : ''}`,
    bleed ? `Bleed ${bleed} mm — extend artwork to the page edge` : 'No bleed',
    safe ? `Safe zone ${safe} mm — keep text and logos inside the dashed line` : null,
    spec.min_dpi ? `Supply at ${spec.min_dpi} DPI or better${scale !== 1 ? ` at final size (so ${Math.round(spec.min_dpi / scale)} DPI on this template)` : ''}` : null,
    spec.color_mode ? `Colour: ${spec.color_mode}` : null,
  ].filter(Boolean);

  let y = mm(pageH) - pad - fs;
  for (const [i, line] of lines.entries()) {
    page.drawText(line, { x: pad, y, size: i < 2 ? fs * 1.15 : fs, font: i < 2 ? bold : font, color: rgb(0.15, 0.13, 0.25) });
    y -= fs * 1.5;
  }
  page.drawText('Delete this layer before sending your artwork.', {
    x: pad, y: pad, size: fs * 0.9, font, color: magenta,
  });

  doc.setTitle(`${label || 'Artwork'} template`);
  doc.setSubject(`Trim ${w}x${h}mm, bleed ${bleed}mm, safe ${safe}mm`);
  return Buffer.from(await doc.save());
}
