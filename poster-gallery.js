// poster-gallery.js
// The poster hall as a web page. Streamed head → cards → foot, the same shape
// abstract-book.js uses and for the same reason: a large congress is thousands
// of posters, and assembling that in memory to hand to a renderer is how the
// endpoint falls over on the one day of the year anybody opens it.
//
// It is NOT the abstract book with pictures. The book is a document you print
// and cite; this is a wall you browse, so it is a grid, it lazy-loads its
// thumbnails, and it has a search box that filters what is already on the page
// rather than going back to the server. There is no @media print here on
// purpose — a printed grid of poster thumbnails is neither the book nor the
// posters.
//
// Import-free apart from i18n, and the render helpers are pure, so
// scripts/test-poster-gallery.mjs asserts the visibility rule and the escaping
// with no database.

// ── the rule ────────────────────────────────────────────────────────────
// A poster is public only when ALL of these hold. It is a function rather than
// a WHERE clause so it can be asserted directly, and the SQL in
// routes/posters.js mirrors it — the test checks they agree on the cases that
// matter.
//
// `notified` is the one people forget. Publishing an acceptance the author has
// not yet been told about puts their work in a public gallery before they know
// it was accepted, which is the same rule publish-program follows.
export function posterVisible(row, { viewerIsAttendee = false } = {}) {
  if (!row) return false;
  if (!row.gallery_on) return false;
  if (row.decision !== 'accept') return false;
  if (!row.notified_at) return false;
  if (row.withdrawn_at) return false;
  if (!row.file_id) return false;
  if (row.audience === 'public') return true;
  return viewerIsAttendee;
}

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// "Ahmed Saleh, Mona Fahmy and R. Iskander" — the presenting author first if
// the committee marked one, because the presenter is who you look for in a
// poster hall.
export function byLine(authors = []) {
  const names = [...authors]
    .sort((a, b) => (b.is_presenting ? 1 : 0) - (a.is_presenting ? 1 : 0) || a.order_index - b.order_index)
    .map(a => a.full_name)
    .filter(Boolean);
  if (!names.length) return '';
  if (names.length === 1) return names[0];
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

// Affiliations as a deduplicated list rather than a superscript scheme. The
// book needs numbered affiliations because it is typeset; a card has room for
// two lines and a reader wants "which hospital", not a footnote index.
export function affiliationLine(authors = []) {
  const seen = [];
  for (const a of authors) {
    const v = [a.affiliation, a.city].filter(Boolean).join(', ');
    if (v && !seen.includes(v)) seen.push(v);
  }
  return seen.join(' · ');
}

export function galleryHead({ event, call, count, theme = {} }) {
  const title = `${call?.title || 'Posters'} — ${event?.title || ''}`.trim();
  const dir = event?.default_lang === 'ar' ? 'rtl' : 'ltr';
  return `<!doctype html><html lang="${esc(event?.default_lang || 'en')}" dir="${dir}"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<style>
  :root{--bg:${esc(theme.bg || '#f6f7f9')};--card:#fff;--ink:#16181d;--muted:#5d6470;
        --line:#e4e7ec;--brand:${esc(theme.primary || '#624185')};--radius:14px}
  @media (prefers-color-scheme:dark){:root{--bg:#111318;--card:#181b21;--ink:#eef0f4;--muted:#9aa2b1;--line:#272b33}}
  *{box-sizing:border-box}
  body{margin:0;background:var(--bg);color:var(--ink);
       font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,"Noto Sans Arabic",sans-serif}
  header{padding:32px 20px 16px;max-width:1200px;margin:0 auto}
  h1{margin:0 0 4px;font-size:1.6rem}
  .sub{color:var(--muted);font-size:.95rem}
  .tools{max-width:1200px;margin:0 auto;padding:0 20px 20px}
  input[type=search]{width:100%;max-width:420px;padding:10px 12px;border:1px solid var(--line);
       border-radius:10px;background:var(--card);color:var(--ink);font-size:1rem}
  .grid{max-width:1200px;margin:0 auto;padding:0 20px 60px;display:grid;gap:18px;
        grid-template-columns:repeat(auto-fill,minmax(260px,1fr))}
  .card{background:var(--card);border:1px solid var(--line);border-radius:var(--radius);
        overflow:hidden;display:flex;flex-direction:column}
  .card a.thumb{display:block;aspect-ratio:3/4;background:var(--bg);overflow:hidden}
  .card img{width:100%;height:100%;object-fit:cover;display:block}
  .card .pdf{width:100%;height:100%;display:flex;align-items:center;justify-content:center;
        color:var(--muted);font-size:.85rem;letter-spacing:.08em;text-transform:uppercase}
  .card .body{padding:12px 14px 16px;display:flex;flex-direction:column;gap:6px}
  .card h2{margin:0;font-size:1rem;line-height:1.35}
  .card h2 a{color:inherit;text-decoration:none}
  .card h2 a:hover{color:var(--brand);text-decoration:underline}
  .by{font-size:.85rem;color:var(--muted)}
  .aff{font-size:.78rem;color:var(--muted)}
  .tag{align-self:flex-start;font-size:.72rem;padding:2px 8px;border-radius:999px;
       background:color-mix(in srgb,var(--brand) 12%,transparent);color:var(--brand)}
  .empty{max-width:1200px;margin:0 auto;padding:40px 20px;color:var(--muted)}
  mark{background:color-mix(in srgb,var(--brand) 25%,transparent);color:inherit}
</style></head><body>
<header>
  <h1>${esc(call?.title || 'Posters')}</h1>
  <div class="sub">${esc(event?.title || '')}${count != null ? ` · ${count} poster${count === 1 ? '' : 's'}` : ''}</div>
</header>
<div class="tools"><input type="search" id="q" placeholder="Search title, author or affiliation" autocomplete="off"></div>
<main class="grid" id="grid">
`;
}

// One card. `href` is the stream endpoint, never a GCS path — the bucket is
// private and stays that way.
export function galleryCard(entry) {
  const isImage = /^image\//.test(entry.mime || '');
  const thumb = isImage
    ? `<img loading="lazy" src="${esc(entry.href)}" alt="">`
    : `<div class="pdf">PDF</div>`;
  const by = byLine(entry.authors);
  const aff = affiliationLine(entry.authors);
  // data-s carries what the client-side filter searches, so filtering never
  // goes back to the server and never re-reads the DOM text.
  const searchable = esc([entry.title, by, aff, entry.category].filter(Boolean).join(' ').toLowerCase());
  return `<article class="card" data-s="${searchable}">
  <a class="thumb" href="${esc(entry.href)}" target="_blank" rel="noopener">${thumb}</a>
  <div class="body">
    ${entry.category ? `<span class="tag">${esc(entry.category)}</span>` : ''}
    <h2><a href="${esc(entry.href)}" target="_blank" rel="noopener">${esc(entry.title)}</a></h2>
    ${by ? `<div class="by">${esc(by)}</div>` : ''}
    ${aff ? `<div class="aff">${esc(aff)}</div>` : ''}
  </div>
</article>
`;
}

export function galleryFoot({ count = 0 } = {}) {
  return `</main>
${count === 0 ? '<p class="empty">No posters have been published yet.</p>' : ''}
<script>
(function(){
  var q = document.getElementById('q'), grid = document.getElementById('grid');
  if (!q || !grid) return;
  var cards = [].slice.call(grid.children);
  var timer;
  q.addEventListener('input', function(){
    clearTimeout(timer);
    // Debounced: a congress gallery is thousands of nodes and toggling display
    // on every keystroke janks the scroll on a phone in a hall.
    timer = setTimeout(function(){
      var v = q.value.trim().toLowerCase();
      for (var i = 0; i < cards.length; i++) {
        cards[i].style.display = (!v || cards[i].dataset.s.indexOf(v) !== -1) ? '' : 'none';
      }
    }, 120);
  });
})();
</script>
</body></html>`;
}
