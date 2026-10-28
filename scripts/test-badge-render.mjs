// Badge rendering library: merge tags, QR embedding, mm sizing, html mode,
// batch, responses-by-key, and graceful PDF degradation.
import assert from 'assert';
import pg from 'pg';
import { renderBadge, renderBadgeBatch, loadResponsesByKey, htmlToPdf, DEFAULT_DESIGN } from '../badges.js';

const pool = new pg.Pool({ host: '/tmp', port: 5433, user: 'postgres', database: 'evenclo' });
let pass = 0;
const t = async (n, f) => { try { await f(); console.log('  ok  ' + n); pass++; }
  catch (e) { console.error('  FAIL ' + n + '\n       ' + e.message); process.exitCode = 1; } };

const ev = { title: 'Cairo Summit', slug: 'cairo' };
const reg = { id: 'r1', full_name: 'Dina Fahmy', email: 'dina@x.com', phone: '+2010', attendee_type_name: 'VIP', qr_code: 'QR-TOKEN-1' };

const template = {
  name: 'Standard', width_mm: 90, height_mm: 55, bleed_mm: 3, safe_margin_mm: 4,
  mode: 'visual', background: '#ffffff',
  design_json: { elements: [
    { id: 'n', type: 'text', x_mm: 6, y_mm: 10, w_mm: 70, h_mm: 12, z: 2, content: '{{full_name}}', style: { font_size_pt: 18, font_weight: 'bold' } },
    { id: 'c', type: 'text', x_mm: 6, y_mm: 24, w_mm: 70, h_mm: 8, z: 2, content: '{{company}} — {{attendee_type_name}}', style: { font_size_pt: 10, uppercase: true } },
    { id: 'q', type: 'qr', x_mm: 68, y_mm: 30, w_mm: 18, h_mm: 18, z: 3, source: 'qr_code' },
  ] },
};

console.log('\nvisual rendering');
await t('merges the attendee name into the badge', async () => {
  const html = await renderBadge(template, reg, ev, { responses: { company: 'NileCorp' } });
  assert.ok(html.includes('Dina Fahmy'), 'name present');
  assert.ok(html.includes('NileCorp'), 'response merged');
  assert.ok(html.includes('VIP'), 'type merged');
});
await t('renders a real QR image (data URI), not a placeholder', async () => {
  const html = await renderBadge(template, reg, ev, {});
  assert.ok(/<img src="data:image\/png;base64,/.test(html), 'QR embedded as data URI');
});
await t('page is sized to trim + bleed on both axes', async () => {
  const html = await renderBadge(template, reg, ev, {});
  assert.ok(html.includes('size:96mm 61mm'), '90+6 x 55+6 page: ' + (html.match(/size:[^;]+/) || [])[0]);
});
await t('escapes HTML in merged values (no injection)', async () => {
  const html = await renderBadge(template, { ...reg, full_name: '<script>x</script>' }, ev, {});
  assert.ok(!html.includes('<script>x</script>'), 'raw script must be escaped');
  assert.ok(html.includes('&lt;script&gt;'), 'escaped form present');
});
await t('unknown merge tags render empty, not literally', async () => {
  const tpl = { ...template, design_json: { elements: [{ id: 'x', type: 'text', x_mm: 1, y_mm: 1, w_mm: 10, h_mm: 5, content: '{{does_not_exist}}' }] } };
  const html = await renderBadge(tpl, reg, ev, {});
  assert.ok(!html.includes('{{does_not_exist}}'), 'tag consumed');
});
await t('guides appear only when requested', async () => {
  assert.ok((await renderBadge(template, reg, ev, { guides: true })).includes('dashed'));
  assert.ok(!(await renderBadge(template, reg, ev, { guides: false })).includes('dashed'));
});

console.log('\nhtml mode');
await t('html-mode template substitutes merge tags in raw html', async () => {
  const tpl = { ...template, mode: 'html', html: '<h1>{{full_name}}</h1><p>{{email}}</p>' };
  const html = await renderBadge(tpl, reg, ev, {});
  assert.ok(html.includes('<h1>Dina Fahmy</h1>') && html.includes('dina@x.com'));
});

console.log('\nbatch');
await t('batch renders one page per attendee', async () => {
  const regs = [reg, { ...reg, id: 'r2', full_name: 'Omar Zaki', qr_code: 'QR-2' }];
  const html = await renderBadgeBatch(template, regs, ev, { responsesById: { r1: { company: 'NileCorp' }, r2: { company: 'DeltaLtd' } } });
  assert.ok(html.includes('Dina Fahmy') && html.includes('Omar Zaki'));
  assert.strictEqual((html.match(/<div class="badge-page">/g) || []).length, 2, 'one page div per attendee');
});

console.log('\nresponses + pdf');
await t('loadResponsesByKey maps field_key → value', async () => {
  const { rows: [e] } = await pool.query(`SELECT id FROM events WHERE slug='payment-test'`);
  // field_key is limited to full_name/email/phone (CHECK constraint), so map
  // the event's keyed phone field, creating it only if the event has none.
  let { rows: [f] } = await pool.query(
    `SELECT id FROM event_registration_fields WHERE event_id=$1 AND field_key='phone'`, [e.id]);
  const made = !f;
  if (made) ({ rows: [f] } = await pool.query(
    `INSERT INTO event_registration_fields (event_id, field_key, label, field_type, sort_order)
     VALUES ($1,'phone','Phone','phone',1) RETURNING id`, [e.id]));
  await pool.query(`DELETE FROM registrants WHERE event_id=$1 AND email='x@y.com'`, [e.id]);
  const { rows: [r] } = await pool.query(
    `INSERT INTO registrants (event_id, email, full_name, status, qr_code) VALUES ($1,'x@y.com','X',$2,'QRX') RETURNING id`,
    [e.id, 'confirmed']);
  await pool.query(`INSERT INTO registration_responses (registrant_id, field_id, value) VALUES ($1,$2,'+201001112223')`, [r.id, f.id]);
  const map = await loadResponsesByKey(pool, r.id);
  assert.strictEqual(map.phone, '+201001112223');
  await pool.query(`DELETE FROM registrants WHERE id=$1`, [r.id]);
  if (made) await pool.query(`DELETE FROM event_registration_fields WHERE id=$1`, [f.id]);
});
await t('htmlToPdf makes a PDF, or degrades cleanly (NO_PDF) when Puppeteer is absent', async () => {
  // Puppeteer is a real dependency now, but stays a soft one (badges.js).
  const has = await import('puppeteer').then(() => true, () => false);
  if (has) {
    const pdf = await htmlToPdf('<html><body>Badge</body></html>', { width_mm: 90, height_mm: 55 });
    assert.strictEqual(Buffer.from(pdf).subarray(0, 4).toString(), '%PDF');
  } else {
    try { await htmlToPdf('<html></html>', { width_mm: 90, height_mm: 55 }); throw new Error('should have thrown'); }
    catch (e) { assert.strictEqual(e.code, 'NO_PDF'); }
  }
});
await t('DEFAULT_DESIGN is a usable element set', async () => {
  assert.ok(Array.isArray(DEFAULT_DESIGN.elements) && DEFAULT_DESIGN.elements.length >= 1);
  const html = await renderBadge({ ...template, design_json: DEFAULT_DESIGN }, reg, ev, {});
  assert.ok(html.includes('Dina Fahmy'), 'default design shows the name');
});

await pool.end();
console.log(`\n${pass} passed`);
