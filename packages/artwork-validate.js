// packages/artwork-validate.js
//
// Measures what an exhibitor actually sent and compares it to the spec.
//
// Honesty about the limits, because they are the whole design:
//   * PDF/AI  — page size is exact. DPI is MEANINGLESS for vector art; we can
//               only report the raster DPI if the page is a placed image, which
//               we do not attempt. So: check size, never claim to check DPI.
//   * PNG/JPEG/TIFF — pixels are exact; DPI is a metadata tag the exporter may
//               have lied about or omitted.
//   * PSD     — header only (dims + colour mode). Layers are not read.
//   * EPS     — %%BoundingBox, when present.
//
// So this HARD-BLOCKS on format and file size, and MEASURES-AND-WARNS on
// everything else. It never silently passes a file as "valid" — the organizer
// sees what was measured and decides. Pretending to verify print-readiness would
// be worse than not checking at all.

import { PDFDocument } from 'pdf-lib';

const MM_PER_PT = 25.4 / 72;
const MM_PER_INCH = 25.4;

export const SNIFFERS = ['pdf', 'png', 'jpeg', 'tiff', 'psd', 'eps'];

export function sniffFormat(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf.slice(0, 5).toString('latin1') === '%PDF-') return 'pdf';           // .ai is usually PDF-compatible
  if (buf[0] === 0x89 && buf.slice(1, 4).toString('latin1') === 'PNG') return 'png';
  if (buf[0] === 0xFF && buf[1] === 0xD8) return 'jpeg';
  if ((buf[0] === 0x49 && buf[1] === 0x49) || (buf[0] === 0x4D && buf[1] === 0x4D)) {
    const le = buf[0] === 0x49;
    const magic = le ? buf.readUInt16LE(2) : buf.readUInt16BE(2);
    if (magic === 42) return 'tiff';
  }
  if (buf.slice(0, 4).toString('latin1') === '8BPS') return 'psd';
  if (buf.slice(0, 4).toString('latin1') === '%!PS' || (buf[0] === 0xC5 && buf[1] === 0xD0)) return 'eps';
  return null;
}

async function readPdf(buf) {
  const doc = await PDFDocument.load(buf, { updateMetadata: false, ignoreEncryption: true });
  const page = doc.getPage(0);
  const { width, height } = page.getSize();
  return {
    format: 'pdf', pages: doc.getPageCount(),
    width_mm: +(width * MM_PER_PT).toFixed(2),
    height_mm: +(height * MM_PER_PT).toFixed(2),
    // Vector: DPI is not a property of the file.
    dpi: null, color_mode: null, vector: true,
  };
}

function readPng(buf) {
  if (buf.slice(12, 16).toString('latin1') !== 'IHDR') throw new Error('Corrupt PNG');
  const width = buf.readUInt32BE(16), height = buf.readUInt32BE(20);
  const colorType = buf[25];
  let dpi = null;
  // pHYs chunk: pixels per metre. Walk the chunks rather than guessing offsets.
  let off = 8;
  while (off + 8 < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.slice(off + 4, off + 8).toString('latin1');
    if (type === 'pHYs') {
      const ppuX = buf.readUInt32BE(off + 8);
      if (buf[off + 16] === 1) dpi = Math.round(ppuX * 0.0254);
      break;
    }
    if (type === 'IDAT' || type === 'IEND') break;
    off += 12 + len;
  }
  return {
    format: 'png', width_px: width, height_px: height, dpi,
    // PNG cannot be CMYK. Worth saying plainly rather than reporting "unknown".
    color_mode: colorType === 0 || colorType === 4 ? 'GRAY' : 'RGB',
    vector: false,
  };
}

function readJpeg(buf) {
  let off = 2, dpi = null, width = null, height = null, components = null;
  while (off < buf.length - 1) {
    if (buf[off] !== 0xFF) { off++; continue; }
    const marker = buf[off + 1];
    const len = buf.readUInt16BE(off + 2);
    if (marker === 0xE0 && buf.slice(off + 4, off + 8).toString('latin1') === 'JFIF') {
      const units = buf[off + 11];
      const xd = buf.readUInt16BE(off + 12);
      if (units === 1) dpi = xd;                       // dots per inch
      else if (units === 2) dpi = Math.round(xd * 2.54); // dots per cm
    }
    // SOF0..SOF15 except the non-frame markers
    if (marker >= 0xC0 && marker <= 0xCF && ![0xC4, 0xC8, 0xCC].includes(marker)) {
      height = buf.readUInt16BE(off + 5);
      width = buf.readUInt16BE(off + 7);
      components = buf[off + 9];
      break;
    }
    off += 2 + len;
  }
  if (!width) throw new Error('Corrupt JPEG');
  return {
    format: 'jpeg', width_px: width, height_px: height, dpi,
    color_mode: components === 4 ? 'CMYK' : components === 1 ? 'GRAY' : 'RGB',
    vector: false,
  };
}

function readTiff(buf) {
  const le = buf[0] === 0x49;
  const u16 = (o) => le ? buf.readUInt16LE(o) : buf.readUInt16BE(o);
  const u32 = (o) => le ? buf.readUInt32LE(o) : buf.readUInt32BE(o);
  const ifd = u32(4);
  const n = u16(ifd);
  const tags = {};
  for (let i = 0; i < n; i++) {
    const e = ifd + 2 + i * 12;
    const tag = u16(e), type = u16(e + 2), valOff = e + 8;
    if (type === 3) tags[tag] = u16(valOff);
    else if (type === 4) tags[tag] = u32(valOff);
    else if (type === 5) { const p = u32(valOff); tags[tag] = u32(p) / (u32(p + 4) || 1); }
  }
  const unit = tags[296] || 2; // 2 = inch, 3 = cm
  let dpi = tags[282] || null;
  if (dpi && unit === 3) dpi = Math.round(dpi * 2.54);
  // PhotometricInterpretation is the reliable signal and is effectively always
  // present. SamplesPerPixel is frequently OMITTED -- the TIFF spec defaults it
  // to 1, not 3, and assuming 3 reads every greyscale scan as RGB.
  const spp = tags[277] != null ? tags[277] : 1;
  const PHOTO = { 0: 'GRAY', 1: 'GRAY', 2: 'RGB', 3: 'INDEXED', 5: 'CMYK', 6: 'YCBCR', 8: 'LAB' };
  const photometric = tags[262];
  let color = PHOTO[photometric];
  if (!color) color = spp === 4 ? 'CMYK' : spp === 1 ? 'GRAY' : 'RGB';
  return {
    format: 'tiff', width_px: tags[256], height_px: tags[257],
    dpi: dpi ? Math.round(dpi) : null,
    color_mode: color,
    vector: false,
  };
}

function readPsd(buf) {
  // Fixed header: 4 magic, 2 version, 6 reserved, 2 channels, 4 height, 4 width
  const height = buf.readUInt32BE(14), width = buf.readUInt32BE(18);
  const mode = buf.readUInt16BE(24);
  const MODES = { 0: 'BITMAP', 1: 'GRAY', 2: 'INDEXED', 3: 'RGB', 4: 'CMYK', 7: 'MULTICHANNEL', 8: 'DUOTONE', 9: 'LAB' };
  return { format: 'psd', width_px: width, height_px: height, dpi: null, color_mode: MODES[mode] || null, vector: false };
}

function readEps(buf) {
  const head = buf.slice(0, Math.min(buf.length, 4096)).toString('latin1');
  const m = /%%BoundingBox:\s*(-?\d+)\s+(-?\d+)\s+(-?\d+)\s+(-?\d+)/.exec(head);
  if (!m) return { format: 'eps', width_mm: null, height_mm: null, dpi: null, color_mode: null, vector: true };
  const w = (+m[3] - +m[1]) * MM_PER_PT, h = (+m[4] - +m[2]) * MM_PER_PT;
  return { format: 'eps', width_mm: +w.toFixed(2), height_mm: +h.toFixed(2), dpi: null, color_mode: null, vector: true };
}

export async function measure(buf) {
  const fmt = sniffFormat(buf);
  if (!fmt) return { ok: false, error: "We can't read that file type." };
  try {
    switch (fmt) {
      case 'pdf':  return { ok: true, ...(await readPdf(buf)) };
      case 'png':  return { ok: true, ...readPng(buf) };
      case 'jpeg': return { ok: true, ...readJpeg(buf) };
      case 'tiff': return { ok: true, ...readTiff(buf) };
      case 'psd':  return { ok: true, ...readPsd(buf) };
      case 'eps':  return { ok: true, ...readEps(buf) };
    }
  } catch (e) {
    return { ok: false, error: `That file looks damaged (${e.message}).` };
  }
}

// Compare a measurement against a requirement spec.
// Returns hard `errors` (block) and soft `warnings` (show, don't block).
export function checkAgainstSpec(m, kind, spec = {}) {
  const errors = [], warnings = [], notes = [];
  const allowed = (spec.formats || spec.container || []).map(x => String(x).toLowerCase());
  const asked = m.format === 'pdf' && allowed.includes('ai') ? 'ai/pdf' : m.format;
  if (allowed.length) {
    const ok = allowed.includes(m.format) || (m.format === 'pdf' && allowed.includes('ai'));
    if (!ok) errors.push(`They sent a ${m.format.toUpperCase()} file, but this needs ${allowed.join(', ').toUpperCase()}.`);
  }
  if (spec.max_file_mb && m.size_bytes && m.size_bytes > spec.max_file_mb * 1048576) {
    errors.push(`File is ${(m.size_bytes / 1048576).toFixed(1)}MB, over the ${spec.max_file_mb}MB limit.`);
  }

  if (kind === 'graphic_print') {
    const bleed = Number(spec.bleed_mm) || 0;
    const scale = Number(spec.scale) || 1;
    const wantW = (Number(spec.width_mm) + bleed * 2) * scale;
    const wantH = (Number(spec.height_mm) + bleed * 2) * scale;

    if (m.vector && m.width_mm) {
      const tol = 1; // 1mm — printers cut with more slop than this
      const swapped = Math.abs(m.width_mm - wantH) <= tol && Math.abs(m.height_mm - wantW) <= tol;
      if (swapped) errors.push(`The artwork is rotated: ${m.width_mm}×${m.height_mm}mm where ${wantW}×${wantH}mm was asked for.`);
      else if (Math.abs(m.width_mm - wantW) > tol || Math.abs(m.height_mm - wantH) > tol) {
        errors.push(`Wrong size: ${m.width_mm}×${m.height_mm}mm, needs ${wantW}×${wantH}mm${bleed ? ' (including bleed)' : ''}.`);
      }
      notes.push('Vector artwork — resolution is not a property of the file, so DPI cannot be checked.');
    } else if (!m.vector && m.width_px) {
      const dpi = Number(spec.min_dpi) || 0;
      const needW = Math.ceil((wantW / MM_PER_INCH) * dpi);
      const needH = Math.ceil((wantH / MM_PER_INCH) * dpi);
      if (m.width_px < needW || m.height_px < needH) {
        // The single most useful number: what it ACTUALLY prints at.
        const effective = Math.round((m.width_px / (wantW / MM_PER_INCH)));
        errors.push(`Too small: ${m.width_px}×${m.height_px}px prints at about ${effective} DPI at ${wantW}×${wantH}mm. Needs at least ${needW}×${needH}px for ${dpi} DPI.`);
      }
      if (m.dpi && spec.min_dpi && m.dpi < spec.min_dpi) {
        warnings.push(`The file says ${m.dpi} DPI. That tag is often wrong — the pixel count above is what actually matters.`);
      }
    } else {
      warnings.push("We couldn't measure this file's dimensions. Check it by eye.");
    }

    if (spec.color_mode && m.color_mode && m.color_mode !== spec.color_mode) {
      if (spec.color_mode === 'CMYK' && m.color_mode === 'RGB') {
        // The most common cause of colour complaints, per the trade.
        warnings.push('Supplied in RGB but the spec asks for CMYK — colours will shift when printed. Ask them to convert.');
      } else {
        warnings.push(`Colour mode is ${m.color_mode}, spec asks for ${spec.color_mode}.`);
      }
    }
    if (m.format === 'png' && spec.color_mode === 'CMYK') {
      warnings.push('PNG cannot hold CMYK at all — this will be converted, and colours will shift.');
    }
  }

  if (kind === 'graphic_digital') {
    if (m.width_px && spec.width_px && (m.width_px !== Number(spec.width_px) || m.height_px !== Number(spec.height_px))) {
      errors.push(`Screen graphics must be exactly ${spec.width_px}×${spec.height_px}px. This is ${m.width_px}×${m.height_px}px.`);
    }
  }

  if (kind === 'logo') {
    if (!m.vector && m.width_px && spec.min_px && m.width_px < Number(spec.min_px)) {
      errors.push(`Logo is ${m.width_px}px wide, needs at least ${spec.min_px}px. A vector file (SVG/EPS/AI) would be better than any pixel size.`);
    }
    if (spec.transparent_bg && m.format === 'jpeg') {
      errors.push('JPEG cannot have a transparent background. Send PNG, SVG or EPS.');
    }
  }

  return { ok: errors.length === 0, errors, warnings, notes };
}

export async function validateArtwork(buf, kind, spec, sizeBytes) {
  const m = await measure(buf);
  if (!m.ok) return { ok: false, errors: [m.error], warnings: [], notes: [], measured: null };
  m.size_bytes = sizeBytes ?? buf.length;
  const r = checkAgainstSpec(m, kind, spec);
  return { ...r, measured: m };
}
