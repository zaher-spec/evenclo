// csv-util.js
// The CSV reader and writer, once. Lifted out of routes/program.js when the
// real-estate console needed to import a price sheet — a second parser is a
// second set of quoting bugs, and the first one already handles Excel's BOM
// and doubled quotes.

export function csvEscape(v) {
  if (v == null) return '';
  const s = String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(headers, rows) {
  const out = [headers.map(csvEscape).join(',')];
  for (const r of rows) out.push(headers.map(h => csvEscape(r[h])).join(','));
  return out.join('\r\n');
}

/**
 * Rows as objects keyed by lower-cased header. Blank lines are dropped, so a
 * trailing newline out of Excel does not become an empty record.
 */
export function parseCsv(text) {
  text = String(text).replace(/^﻿/, ''); // Excel's BOM would hide the first header
  const rows = []; let row = [], field = '', inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else inQ = false; }
      else field += c;
    } else if (c === '"') inQ = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else if (c === '\r') { /* skip */ }
    else field += c;
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  if (!rows.length) return [];
  const headers = rows[0].map(h => h.trim().toLowerCase());
  return rows.slice(1)
    .map((r, i) => ({ r, line: i + 2 }))          // +2: 1-based, and past the header
    .filter(({ r }) => r.some(c => c !== ''))
    // `_line` is the line number in the file the user uploaded, so an error can
    // point at it. Importers that don't care simply ignore the key.
    .map(({ r, line }) => {
      const o = { _line: line };
      headers.forEach((h, i) => { o[h] = (r[i] || '').trim(); });
      return o;
    });
}
