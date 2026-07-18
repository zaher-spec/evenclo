// The chain that was broken end to end: the form gathers a phone -> sends it ->
// the server stores it -> WhatsApp has an audience. Every link was severed.
import assert from 'assert';
import express from 'express'; import cookieParser from 'cookie-parser';
import pg from 'pg';
import { renderFormHtml } from '../form-renderer.js';
import { normalizePhone, qrImageUrl, waConfigured } from '../whatsapp.js';
import publicRoutes from '../routes/public.js';
import { resolveEvent } from '../auth.js';

const pool = new pg.Pool({ host:'/tmp', port:5433, user:'postgres', database:'evenclo' });
const app = express(); app.set('trust proxy', true); app.use(express.json()); app.use(cookieParser());
// server.js mounts resolveEvent before /api; without it req.event is undefined
// and every route 500s. The harness must mirror the real app.
app.use(resolveEvent(pool));
app.use('/api', publicRoutes(pool, 'x'));
const srv = app.listen(4732);
const { rows:[ev] } = await pool.query(`SELECT * FROM events WHERE slug='payment-test'`);
const RUN = Date.now().toString(36).slice(-5);
await pool.query(`DELETE FROM registrants WHERE event_id=$1 AND email LIKE '%@watest.local'`, [ev.id]);

let pass=0;
const t=async(n,f)=>{try{await f();console.log('  ok  '+n);pass++;}catch(e){console.error('  FAIL '+n+'\n       '+e.message);process.exitCode=1;}};
const eq=(a,b,m)=>{if(a!==b)throw new Error(`${m||''} expected ${JSON.stringify(b)} got ${JSON.stringify(a)}`);};
// After migration 006, full_name and email are real required DB fields, so the
// server validates them through `responses` -- exactly as the live form submits.
// Posting only top-level values 422s, correctly.
const { rows: FIELDS } = await pool.query(
  `SELECT id, field_key FROM event_registration_fields WHERE event_id=$1 AND field_key IS NOT NULL`, [ev.id]);
const fieldId = (key) => (FIELDS.find(f => f.field_key === key) || {}).id;
const post = async (b) => {
  const responses = [];
  if (b.full_name && fieldId('full_name')) responses.push({ field_id: fieldId('full_name'), value: b.full_name });
  if (b.email && fieldId('email')) responses.push({ field_id: fieldId('email'), value: b.email });
  const r = await fetch('http://localhost:4732/api/registrants', { method:'POST',
    headers:{'Content-Type':'application/json','x-forwarded-host':`${ev.slug}.evenclo.com`},
    body:JSON.stringify({ ...b, responses: b.responses || responses }) });
  return { status:r.status, data: await r.json().catch(()=>({})) };
};

console.log('\nnormalizePhone — Egypt');
await t('local mobile becomes E.164', () => {
  eq(normalizePhone('01001234567'), '+201001234567');
  eq(normalizePhone('0100 123 4567'), '+201001234567');
});
await t('already-international passes through', () => eq(normalizePhone('+201001234567'), '+201001234567'));
await t('nonsense returns null rather than a fake number', () => {
  eq(normalizePhone('hello'), null); eq(normalizePhone(''), null); eq(normalizePhone(null), null);
});

console.log('\nthe QR is served from OUR domain, not a third party');
await t('qrImageUrl points at the event subdomain', () => {
  const u = qrImageUrl({ qr_code:'abc-123' }, { slug:'demo' });
  eq(u, 'https://demo.evenclo.com/qr/abc-123.png');
});
await t('it never points at api.qrserver.com again', async () => {
  const src = (await import('fs')).readFileSync('whatsapp.js','utf8');
  assert.ok(!/api\.qrserver\.com/.test(src.replace(/\/\/.*$/gm, '')),
    'the third party that broke email campaigns is back in the send path');
});

console.log('\nthe form now SENDS the phone it always collected');
await t('doRegister posts phone + consent', async () => {
  const html = renderFormHtml({ event:{ ...ev, whatsapp_enabled:true }, types:[], steps:[],
    fields:[{ id:'f1', label:'Phone', field_type:'phone', field_key:'phone', required:false, sort_order:1 }], preview:false });
  const js = (html.match(/<script>([\s\S]*?)<\/script>/)||[])[1] || '';
  assert.ok(/phone: buyerCache\.phone/.test(js), 'phone still not sent');
  assert.ok(/whatsapp_opt_in/.test(js), 'consent still not sent');
});

console.log('\nconsent is only asked when it can be honoured');
const phoneField = { id:'f1', label:'Phone', field_type:'phone', field_key:'phone', required:false, sort_order:1 };
await t('shown when WhatsApp is on AND a phone is collected', () => {
  const h = renderFormHtml({ event:{ ...ev, whatsapp_enabled:true }, types:[], steps:[], fields:[phoneField] });
  assert.ok(h.includes('name="whatsapp_opt_in"'), 'no consent checkbox');
  assert.ok(/WhatsApp/.test(h));
});
await t('NOT shown when WhatsApp is off', () => {
  const h = renderFormHtml({ event:{ ...ev, whatsapp_enabled:false }, types:[], steps:[], fields:[phoneField] });
  assert.ok(!h.includes('name="whatsapp_opt_in"'), 'asking for consent the event cannot act on');
});
await t('NOT shown when no phone is collected — asking is theatre', () => {
  const h = renderFormHtml({ event:{ ...ev, whatsapp_enabled:true }, types:[], steps:[],
    fields:[{ id:'f2', label:'Email', field_type:'email', field_key:'email', required:true }] });
  assert.ok(!h.includes('name="whatsapp_opt_in"'));
});

console.log('\nthe server now STORES it');
await t('a registration with a phone actually persists the phone', async () => {
  const r = await post({ full_name:'Wa Tester', email:`wa1-${RUN}@watest.local`, phone:'01001234567' });
  eq(r.status, 201, JSON.stringify(r.data));
  const { rows:[reg] } = await pool.query(`SELECT phone, whatsapp_opt_in FROM registrants WHERE id=$1`, [r.data.id]);
  eq(reg.phone, '+201001234567', 'phone normalised and stored');
});
await t('consent is refused when the event has WhatsApp OFF', async () => {
  await pool.query(`UPDATE events SET whatsapp_enabled=false WHERE id=$1`, [ev.id]);
  const r = await post({ full_name:'Liar', email:`wa2-${RUN}@watest.local`, phone:'01001234567', whatsapp_opt_in:true });
  const { rows:[reg] } = await pool.query(`SELECT whatsapp_opt_in, consent_log FROM registrants WHERE id=$1`, [r.data.id]);
  eq(reg.whatsapp_opt_in, false, 'a client claimed consent on an event that never asked');
  eq(reg.consent_log.length, 0);
});
await t('consent is recorded, with a timestamp, when the event asked', async () => {
  await pool.query(`UPDATE events SET whatsapp_enabled=true WHERE id=$1`, [ev.id]);
  const r = await post({ full_name:'Consenter', email:`wa3-${RUN}@watest.local`, phone:'01009998888', whatsapp_opt_in:true });
  const { rows:[reg] } = await pool.query(`SELECT whatsapp_opt_in, consent_log FROM registrants WHERE id=$1`, [r.data.id]);
  eq(reg.whatsapp_opt_in, true);
  eq(reg.consent_log[0].type, 'whatsapp');
  assert.ok(reg.consent_log[0].at, 'consent with no timestamp is not evidence');
  await pool.query(`UPDATE events SET whatsapp_enabled=false WHERE id=$1`, [ev.id]);
});
await t('no phone is still fine — it is optional', async () => {
  const r = await post({ full_name:'No Phone', email:`wa4-${RUN}@watest.local` });
  eq(r.status, 201);
});
await t('an unparseable phone is kept raw rather than dropped', async () => {
  const r = await post({ full_name:'Odd', email:`wa5-${RUN}@watest.local`, phone:'weird-123' });
  const { rows:[reg] } = await pool.query(`SELECT phone FROM registrants WHERE id=$1`, [r.data.id]);
  eq(reg.phone, 'weird-123', 'better to keep what they typed than silently discard it');
});

console.log('\nconfig');
await t('waConfigured is honest about missing env', () => {
  const old = process.env.WHATSAPP_TOKEN; delete process.env.WHATSAPP_TOKEN;
  eq(waConfigured(), false);
  if (old) process.env.WHATSAPP_TOKEN = old;
});
await t('cloudbuild now passes the WhatsApp vars', async () => {
  const y = (await import('fs')).readFileSync('cloudbuild.yaml','utf8');
  for (const v of ['WHATSAPP_TOKEN','WHATSAPP_VERIFY_TOKEN','WHATSAPP_PHONE_NUMBER_ID','WHATSAPP_WABA_ID'])
    assert.ok(y.includes(v), v + ' still not deployed');
});
console.log(`\n${pass} passed\n`);
srv.close(); await pool.end();
