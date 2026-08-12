// abstract-book.js
// The book of abstracts: what a congress hands out, prints, and posts on its
// own site afterwards.
//
// STREAMED, not built. A large congress is 3,000–8,000 abstracts of up to five
// 2,000-character sections, which is tens of megabytes of string — assembling
// that in memory to hand to a PDF renderer is how this endpoint falls over on
// the one day of the year it is used. So the route writes `bookHead()`, then one
// `bookEntry()` per row as it reads them, then `bookFoot()`, and never holds
// more than one abstract at a time.
//
// HTML, and that is the deliberate choice. The same file is:
//   • the print-ready book — @media print rules, page breaks between entries,
//     running heads, so Ctrl-P produces the PDF a committee wanted
//   • the web gallery an organiser posts afterwards, which is an SEO asset and
//     the thing that makes next year's call findable
// A server-rendered PDF is one Puppeteer call on top of this, which the route
// offers with a row cap — but it is the same document either way, and there is
// no second template to drift.
//
// Pure and import-free of anything but the escaper: the entries it is given are
// already ordered and already fetched.

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function css(theme = {}) {
  const brand = theme.primary_color || '#624185';
  return `
:root { --brand:${brand}; --ink:#1a1526; --muted:#6f6591; --rule:#e0d9ec; }
* { box-sizing:border-box; margin:0; padding:0; }
body { font-family:Georgia,'Times New Roman',serif; color:var(--ink); line-height:1.6;
  background:#f7f6fa; padding:0 0 60px; }
.cover { background:#fff; padding:70px 40px 50px; text-align:center; border-bottom:3px solid var(--brand); }
.cover h1 { font-size:34px; letter-spacing:-.01em; margin-bottom:8px; }
.cover h2 { font-size:17px; font-weight:400; color:var(--muted); }
.cover .meta { font-size:13px; color:var(--muted); margin-top:18px; }
.wrap { max-width:820px; margin:0 auto; padding:0 22px; }
.toc { background:#fff; border:1px solid var(--rule); border-radius:10px; padding:24px; margin:26px 0; }
.toc h3 { font-size:14px; text-transform:uppercase; letter-spacing:.08em; color:var(--muted); margin-bottom:12px; }
.toc a { display:block; color:var(--ink); text-decoration:none; font-size:13.5px; padding:4px 0;
  border-bottom:1px solid var(--rule); }
.toc a:last-child { border-bottom:none; }
.toc .ref { font-family:ui-monospace,Menlo,monospace; font-size:11.5px; color:var(--muted); margin-inline-end:8px; }
.entry { background:#fff; border:1px solid var(--rule); border-radius:10px; padding:28px; margin-bottom:18px; }
.entry .ref { font-family:ui-monospace,Menlo,monospace; font-size:11.5px; color:var(--muted); letter-spacing:.04em; }
.entry h3 { font-size:19px; line-height:1.35; margin:6px 0 10px; }
.entry .authors { font-size:13.5px; margin-bottom:3px; }
.entry .authors sup { color:var(--brand); font-size:10px; }
.entry .affil { font-size:12px; color:var(--muted); margin-bottom:14px; }
.entry .affil div { margin-bottom:2px; }
.entry .affil sup { color:var(--brand); }
.entry .sec { margin-top:12px; }
.entry .sec h4 { font-size:11.5px; text-transform:uppercase; letter-spacing:.07em; color:var(--brand); margin-bottom:3px; }
.entry .sec p { font-size:14px; white-space:pre-wrap; }
.entry .kw { font-size:12px; color:var(--muted); margin-top:14px; font-style:italic; }
.entry .badge { display:inline-block; font-family:system-ui,sans-serif; font-size:10.5px;
  border:1px solid var(--rule); border-radius:20px; padding:2px 9px; color:var(--muted); margin-inline-start:8px; }
.section-head { font-family:system-ui,sans-serif; font-size:12px; text-transform:uppercase; letter-spacing:.1em;
  color:var(--muted); margin:30px 0 12px; padding-bottom:6px; border-bottom:2px solid var(--brand); }
.foot { text-align:center; color:var(--muted); font-size:12px; padding:30px 0; }

@media print {
  body { background:#fff; padding:0; }
  .cover { border-bottom:none; page-break-after:always; padding-top:200px; }
  .toc { page-break-after:always; border:none; padding:0; }
  .entry { border:none; border-radius:0; padding:0 0 26px; margin:0 0 26px;
           border-bottom:1px solid var(--rule); page-break-inside:avoid; }
  /* One track per page opening, which is how a committee reads a printed book */
  .section-head { page-break-before:always; }
  .no-print { display:none; }
  @page { margin:18mm 16mm; }
}
`;
}

export function bookHead({ event, call, theme, count }) {
  const year = event?.starts_at ? new Date(event.starts_at).getFullYear() : new Date().getFullYear();
  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${esc(call?.name || 'Book of abstracts')} — ${esc(event?.title || '')}</title>
<style>${css(theme || event || {})}</style></head><body>
<div class="cover">
  ${event?.logo_url ? `<img src="${esc(event.logo_url)}" alt="" style="max-height:60px;margin-bottom:22px" />` : ''}
  <h1>${esc(call?.name || 'Book of abstracts')}</h1>
  <h2>${esc(event?.title || '')}</h2>
  <div class="meta">${esc(count)} accepted ${count === 1 ? 'abstract' : 'abstracts'} · ${esc(year)}</div>
</div>
<div class="wrap">`;
}

// One entry. `entry` is a row plus its authors and the call's schema — nothing
// is looked up here, because this function is called once per row inside a
// stream and a query per abstract is how 4,000 of them take an hour.
export function bookEntry(entry, schema) {
  const authors = entry.authors || [];
  // Affiliations are numbered the way a journal does it: each distinct one gets
  // an index and the by-line carries superscripts. A congress reads this shape
  // without being told what it is.
  const affils = [];
  const indexOf = (a) => {
    const key = String(a.affiliation || '').trim();
    if (!key) return null;
    let i = affils.indexOf(key);
    if (i === -1) { affils.push(key); i = affils.length - 1; }
    return i + 1;
  };
  const byline = authors.map(a => {
    const n = indexOf(a);
    return `${esc(a.full_name)}${n ? `<sup>${n}</sup>` : ''}${a.is_presenting ? '<sup>*</sup>' : ''}`;
  }).join(', ');

  const sections = (Array.isArray(schema) ? schema : [])
    .filter(f => f && f.key && f.kind !== 'boolean')
    .map(f => {
      let v = (entry.form_data || {})[f.key];
      if (v == null || v === '') return '';
      if (Array.isArray(v)) v = v.join(', ');
      if (f.kind === 'keywords') {
        return `<div class="kw">Keywords: ${esc(v)}</div>`;
      }
      return `<div class="sec"><h4>${esc(f.label || f.key)}</h4><p>${esc(v)}</p></div>`;
    }).join('');

  const format = entry.presentation_format
    ? `<span class="badge">${esc({ oral: 'Oral', poster: 'Poster', eposter: 'E-poster', publication_only: 'Publication only' }[entry.presentation_format] || entry.presentation_format)}</span>`
    : '';

  return `<div class="entry" id="${esc(entry.reference_code || entry.id)}">
  <div class="ref">${esc(entry.reference_code || '')}${format}</div>
  <h3>${esc(entry.title || '')}</h3>
  <div class="authors">${byline}</div>
  ${affils.length ? `<div class="affil">${affils.map((a, i) => `<div><sup>${i + 1}</sup> ${esc(a)}</div>`).join('')}</div>` : ''}
  ${sections}
</div>`;
}

// Emitted between tracks. A congress's book is read by track, not by reference
// number, and in print each one starts a new page.
export function bookSectionHead(name) {
  return `<div class="section-head">${esc(name || 'Other')}</div>`;
}

export function bookFoot({ event }) {
  return `</div>
<div class="foot">${esc(event?.title || '')} · * presenting author</div>
</body></html>`;
}
