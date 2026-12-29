// scripts/test-shell-search.mjs
// The settings search in shell.js (Ctrl+K). It finds settings, not records, and
// it lands on them: each entry names the words of a label on a page, and the
// shell scrolls to that label on arrival. Two ways that silently rots:
//
//   1. a page renames its label, so the search opens the page and finds nothing
//   2. an entry points at a surface that no longer exists, so it never shows
//
// Plus the ranking itself, which is what a person actually notices: "ai match"
// has to put AI ranking first, and "ai" must not drag in every "email".
// No database, no browser.
//
//   node scripts/test-shell-search.mjs
import assert from 'assert';
import fs from 'fs';

let pass = 0;
const t = (n, f) => { try { f(); console.log('  ok  ' + n); pass++; }
  catch (e) { console.error('  FAIL ' + n + '\n       ' + e.message); process.exitCode = 1; } };

const src = fs.readFileSync('shell.js', 'utf8').replace(/\r\n/g, '\n');
const between = (from, to) => {
  const a = src.indexOf(from); assert.ok(a > -1, `shell.js no longer has ${from}`);
  const b = src.indexOf(to, a); assert.ok(b > -1, `shell.js no longer has ${to}`);
  return src.slice(a, b);
};
// The real code, lifted out of the IIFE rather than re-typed here.
const code = [
  between('  const SURFACES = [', '  function currentKey()'),
  between('  const SETTINGS = [', '  function searchable()'),
  'return { SURFACES, SETTINGS, words, scoreEntry };',
].join('\n');
const { SURFACES, SETTINGS, words, scoreEntry } =
  new Function('adminUrl', code)(ev => `https://${ev.slug}.example.test/admin`);

const ev = { id: 'EV', slug: 'demo', title: 'Demo', career_fair: true };
const fileOf = (key) => {
  const s = SURFACES.find(x => x.key === key);
  return new URL(s.href(ev), 'https://dashboard.example.test').pathname.replace(/^\//, '') + '.html'; // /x is served from x.html
};
const decode = (s) => s.replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ').replace(/&#39;|&rsquo;/g, "'");

console.log('\nthe index');

t('every entry points at a real surface', () => {
  const keys = new Set(SURFACES.map(s => s.key));
  for (const e of SETTINGS) assert.ok(keys.has(e.s), `"${e.t}" names surface "${e.s}", which is not in SURFACES`);
});

t('every label it lands on is still on its page', () => {
  for (const e of SETTINGS) {
    const f = fileOf(e.s);
    const page = decode(fs.readFileSync(f, 'utf8'));
    assert.ok(page.includes(e.find), `"${e.t}" looks for "${e.find}" on ${f}, and it is not there any more`);
  }
});

t('no two entries share a name on one page', () => {
  const seen = new Set();
  for (const e of SETTINGS) { const k = e.s + '|' + e.t; assert.ok(!seen.has(k), `duplicate: ${k}`); seen.add(k); }
});

console.log('\nthe ranking');

// The same shape searchable() builds: the pages themselves plus the settings.
const where = (s) => (s.group ? s.group + ' / ' : '') + s.label;
const all = [
  ...SURFACES.map(s => ({ s: s.key, t: s.label, k: s.group || '', where: where(s), page: true })),
  ...SETTINGS.map(e => ({ ...e, where: where(SURFACES.find(s => s.key === e.s)) })),
];
const top = (q, n = 3) => {
  const toks = words(q);
  return all.map(e => scoreEntry(e, toks)).filter(Boolean)
    .sort((a, b) => (b.total - a.total) || (a.e.page - b.e.page) || (a.e.t.length - b.e.t.length))
    .slice(0, n).map(h => h.e.t);
};

t('"ai match" puts AI ranking first and tagging second', () => {
  assert.deepEqual(top('ai match', 2), ['AI ranking', 'AI interest tagging']);
});

t('"ai matchmaking" still lands on the AI settings, not the page', () => {
  assert.equal(top('ai matchmaking', 1)[0], 'AI ranking');
});

t('a two-letter word only matches the start of a word', () => {
  const hits = top('ai', 50);
  assert.ok(!hits.includes('Scheduled emails') && !hits.includes('Email templates'), '"ai" matched inside "email"');
});

t('what people call it finds our word for it', () => {
  assert.equal(top('coupon', 1)[0], 'Discount codes');
  assert.equal(top('zapier', 1)[0], 'API keys');
  assert.equal(top('linkedin', 1)[0], '“I’m attending” share card');
  assert.equal(top('delegation', 1)[0], 'Group registration');
});

t('every word typed has to land somewhere', () => {
  assert.deepEqual(top('discount zzzz'), []);
});

t('a page name finds the page', () => {
  assert.equal(top('tickets', 1)[0], 'Tickets');
});

console.log(`\n${pass} passed\n`);
