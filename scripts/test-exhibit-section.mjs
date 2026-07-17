// The landing-page section, rendered from the real booth tables.
import assert from 'assert';
import pg from 'pg';
import { renderPageHtml, loadExhibitData } from '../section-renderer.js';

const pool = new pg.Pool({ host:'/tmp', port:5433, user:'postgres', database:'evenclo' });
let pass=0;
const t=async(n,f)=>{try{await f();console.log('  ok  '+n);pass++;}catch(e){console.error('  FAIL '+n+'\n       '+e.message);process.exitCode=1;}};
const eq=(a,b,m)=>{if(a!==b)throw new Error(`${m||''} expected ${JSON.stringify(b)} got ${JSON.stringify(a)}`);};

const { rows:[ev] } = await pool.query(`SELECT * FROM events WHERE slug='payment-test'`);
await pool.query(`UPDATE event_packages ep SET visible=true, disabled=false WHERE ep.event_id=$1`, [ev.id]);

const page = { id:'p1', slug:'', title:'Home' };
const sec = (content) => [{ id:'s1', type:'exhibit_packages', content, settings:{}, sort_order:1, visible:true }];

console.log('\nloadExhibitData');
let data;
await t('reads packages from the real tables', async () => {
  data = await loadExhibitData(pool, ev.id);
  assert.ok(data.packages.length >= 1, 'no packages: ' + JSON.stringify(data));
});
await t('entitlements become human labels, not raw kinds', async () => {
  const withEnts = data.packages.find(p => p.includes.length);
  assert.ok(withEnts, 'no package had entitlements');
  const labels = withEnts.includes.map(i => i.label).join(' | ');
  assert.ok(!/booth_space|staff_badges/.test(labels), 'raw kind leaked: ' + labels);
});
await t('floor space reads in metres, not centimetres', async () => {
  const booth = data.packages.find(p => p.includes.some(i => /floor space/.test(i.label)));
  if (booth) {
    const l = booth.includes.find(i => /floor space/.test(i.label)).label;
    assert.ok(/\dm of floor space|Floor space/.test(l), l);
    assert.ok(!/\d{3}/.test(l), 'looks like cm not m: ' + l);
  }
});
await t('a booth package with no free units is SOLD OUT', async () => {
  const booth = (await pool.query(
    `SELECT ep.id FROM event_packages ep JOIN exhibit_packages p ON p.id=ep.package_id
     WHERE ep.event_id=$1 AND p.kind='booth'
       AND NOT EXISTS (SELECT 1 FROM event_booth_units u WHERE u.event_package_id=ep.id AND u.status='available')
     LIMIT 1`, [ev.id])).rows[0];
  if (!booth) return;
  const d = await loadExhibitData(pool, ev.id);
  const p = d.packages.find(x => x.id === booth.id);
  if (p) eq(p.sold_out, true, 'advertising floor space that does not exist');
});
await t('a broken table never darkens the page', async () => {
  const bad = { query: () => Promise.reject(new Error('boom')) };
  const d = await loadExhibitData(bad, ev.id);
  assert.deepStrictEqual(d, { packages: [] });
});

console.log('\nrendering');
await t('live section renders the real package names', async () => {
  const html = renderPageHtml(page, { ...ev, exhibit: data }, sec({ source:'live', heading:'Exhibit with us' }), {});
  assert.ok(html.includes('Exhibit with us'));
  const first = data.packages.find(p => !p.sold_out);
  if (first) assert.ok(html.includes(first.name), 'missing ' + first.name);
});
await t('the button points at /exhibit', async () => {
  const html = renderPageHtml(page, { ...ev, exhibit: data }, sec({ source:'live' }), {});
  assert.ok(/href="\/exhibit"/.test(html), 'no link to the purchase page');
});
await t('sold-out packages show as sold out, not as a buy button', async () => {
  const fake = { packages:[{ name:'Platinum', kind:'sponsorship', price:150000, currency:'EGP', sold_out:true, includes:[] }] };
  const html = renderPageHtml(page, { ...ev, exhibit: fake }, sec({ source:'live' }), {});
  assert.ok(html.includes('Sold out'));
  assert.ok(!/href="\/exhibit"/.test(html), 'sold-out package must not link to checkout');
});
await t('"only N left" appears only when it is nearly gone', async () => {
  const few = { packages:[{ name:'Gold', price:1, currency:'EGP', remaining:2, includes:[] }] };
  const many = { packages:[{ name:'Gold', price:1, currency:'EGP', remaining:40, includes:[] }] };
  assert.ok(renderPageHtml(page, { ...ev, exhibit: few }, sec({ source:'live' }), {}).includes('Only 2 left'));
  assert.ok(!renderPageHtml(page, { ...ev, exhibit: many }, sec({ source:'live' }), {}).includes('Only 40 left'));
});
await t('nothing on sale renders NOTHING, not an empty shell', async () => {
  const html = renderPageHtml(page, { ...ev, exhibit:{ packages:[] } }, sec({ source:'live', heading:'Exhibit with us' }), {});
  assert.ok(!html.includes('Exhibit with us'), 'empty section leaked a heading onto the page');
});
await t('manual mode still works for hand-typed tiers', async () => {
  const html = renderPageHtml(page, ev, sec({ source:'manual', heading:'Sponsor us',
    packages:[{ name:'Hand typed', price:500, currency:'USD' }] }), {});
  assert.ok(html.includes('Hand typed') && html.includes('Sponsor us'));
});
await t('a missing event.exhibit does not throw', async () => {
  const html = renderPageHtml(page, ev, sec({ source:'live' }), {});
  eq(typeof html, 'string');
});
await t('package names are escaped', async () => {
  const nasty = { packages:[{ name:'<script>alert(1)</script>', price:1, currency:'EGP', includes:[] }] };
  const html = renderPageHtml(page, { ...ev, exhibit: nasty }, sec({ source:'live' }), {});
  assert.ok(!html.includes('<script>alert(1)</script>'), 'XSS through package name');
  assert.ok(html.includes('&lt;script&gt;'));
});
console.log('\nthe two lists that must never drift');
await t('every renderable section type is also SAVEABLE', async () => {
  // section-renderer.js decides what renders; routes/pages.js decides what the
  // editor may save. They are separate lists, and a type in one but not the
  // other is a section that renders in preview and 400s on save.
  const fs = await import('fs');
  const sr = fs.readFileSync('section-renderer.js','utf8');
  const pgs = fs.readFileSync('routes/pages.js','utf8');
  const block = sr.slice(sr.indexOf('const SECTION_RENDERERS'), sr.indexOf('const BASE_CSS'));
  const renderers = [...block.matchAll(/^\s{2}([a-z_]+):/gm)].map(m => m[1]);
  const vblock = pgs.slice(pgs.indexOf('VALID_SECTION_TYPES'), pgs.indexOf(']);', pgs.indexOf('VALID_SECTION_TYPES')));
  const valid = new Set([...vblock.matchAll(/'([a-z_]+)'/g)].map(m => m[1]));
  const orphans = renderers.filter(r => !valid.has(r));
  assert.deepStrictEqual(orphans, [], 'renderable but not saveable: ' + orphans.join(', '));
});

console.log(`\n${pass} passed\n`);
await pool.end();
