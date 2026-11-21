// Everything Meta rejects, caught before we submit. Meta reviews on their own
// schedule and often returns only "INVALID_FORMAT", so a rejection is hours lost.
import assert from 'assert';
import express from 'express'; import cookieParser from 'cookie-parser';
import pg from 'pg'; import jwt from 'jsonwebtoken';
import { validateTemplate, buildMetaPayload, previewBody, normalizeTemplateName,
         extractPlaceholders, TEMPLATE_TAGS } from '../whatsapp-template.js';
import { buildVariables } from '../whatsapp.js';
import registrantsRoutes from '../routes/registrants.js';

process.env.JWT_SECRET = 'test-secret';
const pool = new pg.Pool({ host:'/tmp', port:5433, user:'postgres', database:'evenclo' });
const app = express(); app.use(express.json()); app.use(cookieParser());
app.use('/dashboard/api', registrantsRoutes(pool));
const srv = app.listen(4760);
const { rows:[ev] } = await pool.query(`SELECT id, tenant_id FROM events WHERE slug='payment-test'`);
const { rows:[u] } = await pool.query(`SELECT id, tenant_id FROM users WHERE tenant_id=$1 AND role IN ('owner','admin') LIMIT 1`, [ev.tenant_id]);
const tok = jwt.sign({ id:u.id, tenant_id:u.tenant_id, type:'tenant_user' }, 'test-secret');
const RUN = Date.now().toString(36).slice(-5);
await pool.query(`DELETE FROM whatsapp_templates WHERE meta_template_name LIKE 'test_%'`);

const api = async (m,p,b) => { const r = await fetch('http://localhost:4760/dashboard/api'+p, { method:m,
  headers:{'Content-Type':'application/json',Authorization:`Bearer ${tok}`}, body:b?JSON.stringify(b):undefined });
  return { status:r.status, data: await r.json().catch(()=>({})) }; };
let pass=0;
const t=async(n,f)=>{try{await f();console.log('  ok  '+n);pass++;}catch(e){console.error('  FAIL '+n+'\n       '+e.message);process.exitCode=1;}};
const eq=(a,b,m)=>{if(a!==b)throw new Error(`${m||''} expected ${JSON.stringify(b)} got ${JSON.stringify(a)}`);};

const GOOD = {
  name: 'Ticket confirmation', meta_template_name: `test_conf_${RUN}`, language_code: 'en',
  category: 'UTILITY', header_type: 'none',
  body_text: 'Hi {{1}}, your ticket for {{2}} on {{3}} is confirmed. See you there!',
  variable_map: [{ pos:1, tag:'first_name' }, { pos:2, tag:'event_title' }, { pos:3, tag:'event_date' }],
};

console.log("\nMeta's rules, enforced locally");
await t('a well-formed template passes', () => eq(validateTemplate(GOOD).ok, true, JSON.stringify(validateTemplate(GOOD).errors)));
await t('name must be lowercase/numbers/underscores, and suggests a fix', () => {
  const v = validateTemplate({ ...GOOD, meta_template_name: 'Ticket Confirmation!' });
  eq(v.ok, false); assert.match(v.errors[0], /ticket_confirmation/, 'should suggest the fixed name');
});
await t('variables must be sequential — {{1}},{{2}},{{4}} is refused', () => {
  const v = validateTemplate({ ...GOOD, body_text: 'Hi {{1}}, for {{2}} at {{4}}. Bye.',
    variable_map: [{pos:1,tag:'first_name'},{pos:2,tag:'event_title'},{pos:4,tag:'event_venue'}] });
  eq(v.ok, false); assert.ok(v.errors.some(e => /sequential/.test(e)), JSON.stringify(v.errors));
});
await t('variables must start at {{1}}', () => {
  const v = validateTemplate({ ...GOOD, body_text: 'Hi {{2}}, welcome.', variable_map:[{pos:2,tag:'first_name'}] });
  eq(v.ok, false); assert.ok(v.errors.some(e => /start at \{\{1\}\}/.test(e)));
});
await t('a body cannot START with a variable (dangling parameter)', () => {
  const v = validateTemplate({ ...GOOD, body_text: '{{1}}, your ticket is confirmed.', variable_map:[{pos:1,tag:'first_name'}] });
  eq(v.ok, false); assert.ok(v.errors.some(e => /cannot start with a variable/.test(e)));
});
await t('a body cannot END with a variable', () => {
  const v = validateTemplate({ ...GOOD, body_text: 'Your ticket code is {{1}}', variable_map:[{pos:1,tag:'qr_code'}] });
  eq(v.ok, false); assert.ok(v.errors.some(e => /cannot end with a variable/.test(e)));
});
await t('an unmapped placeholder is refused', () => {
  const v = validateTemplate({ ...GOOD, variable_map: [{pos:1,tag:'first_name'}] });
  eq(v.ok, false); assert.ok(v.errors.some(e => /\{\{2\}\}.*mapped/.test(e)));
});
await t('a placeholder mapped to a made-up field is refused', () => {
  const v = validateTemplate({ ...GOOD, body_text:'Hi {{1}}, welcome.', variable_map:[{pos:1,tag:'shoe_size'}] });
  eq(v.ok, false); assert.ok(v.errors.some(e => /shoe_size.*isn't a known field/.test(e)));
});
await t('a mapping with no placeholder only warns', () => {
  const v = validateTemplate({ ...GOOD, variable_map:[...GOOD.variable_map, {pos:9,tag:'email'}] });
  eq(v.ok, true); assert.ok(v.warnings.some(w => /doesn't appear/.test(w)));
});
await t('body over 1024 chars is refused', () => {
  eq(validateTemplate({ ...GOOD, body_text: 'Hi {{1}}, ' + 'x'.repeat(1100) + '.' }).ok, false);
});
await t('marketing language in a UTILITY template warns about recategorisation', () => {
  const v = validateTemplate({ ...GOOD, body_text: 'Hi {{1}}, get 50% discount — book now for {{2}} on {{3}}!' });
  assert.ok(v.warnings.some(w => /recategorises|recategorise/.test(w)), JSON.stringify(v.warnings));
});

console.log('\nthe bug that would have failed EVERY submission');
await t('buildMetaPayload includes example.body_text', () => {
  const p = buildMetaPayload(GOOD);
  const body = p.components.find(c => c.type === 'BODY');
  assert.ok(body.example, 'no examples — Meta rejects any template with variables and no examples');
  assert.deepStrictEqual(body.example.body_text, [['Ahmed', 'Cairo Summit 2026', 'November 12, 2026']]);
});
await t('examples are in placeholder order, not map order', () => {
  const scrambled = { ...GOOD, variable_map: [{pos:3,tag:'event_date'},{pos:1,tag:'first_name'},{pos:2,tag:'event_title'}] };
  const body = buildMetaPayload(scrambled).components.find(c => c.type === 'BODY');
  assert.deepStrictEqual(body.example.body_text, [['Ahmed', 'Cairo Summit 2026', 'November 12, 2026']]);
});
await t('a template with no variables sends no example block', () => {
  const p = buildMetaPayload({ ...GOOD, body_text: 'Your ticket is confirmed.', variable_map: [] });
  assert.ok(!p.components.find(c => c.type === 'BODY').example);
});
await t('image header adds a HEADER component', () => {
  const p = buildMetaPayload({ ...GOOD, header_type: 'image' });
  assert.ok(p.components.some(c => c.type === 'HEADER' && c.format === 'IMAGE'));
});
await t('allow_category_change is set so Meta moves rather than rejects', () => {
  eq(buildMetaPayload(GOOD).allow_category_change, true);
});

console.log('\nthe tags must match what actually gets sent');
await t('the staff inbox link is refused outside a Workforce broadcast template', () => {
  const tpl = { name: 'Staff', meta_template_name: 'staff_msg', language_code: 'en', category: 'UTILITY', header_type: 'none',
    body_text: 'Hello {{1}}, there is a new message for you: {{2}} .', variable_map: [{ pos: 1, tag: 'full_name' }, { pos: 2, tag: 'staff_link' }] };
  assert.ok(!validateTemplate({ ...tpl, key: 'confirmation' }).ok, 'a confirmation template would send "-" for the link');
  assert.ok(validateTemplate({ ...tpl, key: 'staff_broadcast' }).ok, validateTemplate({ ...tpl, key: 'staff_broadcast' }).errors.join(' '));
});

await t('every TEMPLATE_TAG is a real tag buildVariables can fill', () => {
  const reg = { full_name:'Ahmed Hassan', email:'a@b.c', qr_code:'X1', attendee_type_name:'VIP' };
  const evx = { title:'Summit', starts_at:'2026-11-12', venue_name:'ICC', venue_city:'Cairo' };
  for (const tag of Object.keys(TEMPLATE_TAGS)) {
    // A tag kept to one template key is filled by that key's sender alone.
    const out = buildVariables([{ pos:1, tag }], TEMPLATE_TAGS[tag].only ? { ...reg, staff_link: 'https://x.test/staff?t=1' } : reg, evx);
    eq(out.length, 1, tag + ' produced nothing');
    assert.ok(out[0].text && out[0].text !== '-', `tag "${tag}" is offered in the composer but buildVariables fills it with nothing`);
  }
});

console.log('\ncomposer preview');
await t('preview substitutes example values', () => {
  eq(previewBody(GOOD.body_text, GOOD.variable_map),
     'Hi Ahmed, your ticket for Cairo Summit 2026 on November 12, 2026 is confirmed. See you there!');
});
await t('normalizeTemplateName does what the error message promises', () => {
  eq(normalizeTemplateName('Ticket Confirmation!'), 'ticket_confirmation');
  eq(normalizeTemplateName('  --Order Update-- '), 'order_update');
});
await t('extractPlaceholders tolerates whitespace', () => {
  assert.deepStrictEqual(extractPlaceholders('a {{1}} b {{ 2 }} c'), [1, 2]);
});

console.log('\nthe API');
let tplId;
await t('creating a draft returns a preview and warnings', async () => {
  const r = await api('POST', `/events/${ev.id}/whatsapp/templates`, { ...GOOD, key:'confirmation' });
  eq(r.status, 201, JSON.stringify(r.data));
  eq(r.data.status, 'draft');
  assert.ok(r.data.preview.includes('Ahmed'));
  tplId = r.data.id;
});
await t('an invalid draft is refused with the reason, not a 500', async () => {
  const r = await api('POST', `/events/${ev.id}/whatsapp/templates`, { ...GOOD, meta_template_name:`test_x_${RUN}`, body_text:'{{1}} hello' });
  eq(r.status, 400); assert.match(r.data.error, /cannot start with a variable/);
});
await t('the meta name is normalised on the way in', async () => {
  const r = await api('POST', `/events/${ev.id}/whatsapp/templates`, { ...GOOD, meta_template_name:`Test Name ${RUN}` });
  eq(r.status, 201); eq(r.data.meta_template_name, normalizeTemplateName(`Test Name ${RUN}`));
});
await t('a draft can be edited', async () => {
  const r = await api('PATCH', `/whatsapp/templates/${tplId}`, { body_text:'Hello {{1}}, see you at {{2}} soon.', variable_map:[{pos:1,tag:'first_name'},{pos:2,tag:'event_title'}] });
  eq(r.status, 200, JSON.stringify(r.data));
});
await t('submitting without WhatsApp configured says so plainly', async () => {
  const r = await api('POST', `/whatsapp/templates/${tplId}/submit`);
  eq(r.status, 400); assert.match(r.data.error, /not configured/);
});
await t('an APPROVED template cannot be edited — Meta owns it', async () => {
  await pool.query(`UPDATE whatsapp_templates SET status='approved' WHERE id=$1`, [tplId]);
  const r = await api('PATCH', `/whatsapp/templates/${tplId}`, { body_text:'Sneaky {{1}} change here.' });
  eq(r.status, 409); assert.match(r.data.error, /Duplicate it instead/);
});
await t('an approved template cannot be deleted from here either', async () => {
  const r = await api('DELETE', `/whatsapp/templates/${tplId}`);
  eq(r.status, 400); assert.match(r.data.error, /WhatsApp Manager/);
});
await t('a draft can be deleted', async () => {
  await pool.query(`UPDATE whatsapp_templates SET status='draft' WHERE id=$1`, [tplId]);
  eq((await api('DELETE', `/whatsapp/templates/${tplId}`)).status, 200);
});
await t('another tenant cannot touch my templates', async () => {
  // An active admin of ANOTHER tenant, so only tenant isolation can refuse it
  // (a random user from the table may be a viewer or deactivated: a 403 that
  // proves nothing).
  const tag = 'iso-' + Date.now().toString(36);
  const { rows:[ot] } = await pool.query(`INSERT INTO tenants (name, slug, country) VALUES ($1,$1,'EG') RETURNING id`, [tag]);
  const { rows:[o] } = await pool.query(
    `INSERT INTO users (tenant_id, email, role, password_hash, is_active, first_name, last_name)
     VALUES ($1,$2,'admin','x',true,'Other','Admin') RETURNING id, tenant_id`, [ot.id, `${tag}@test.local`]);
  const otok = jwt.sign({ id:o.id, tenant_id:o.tenant_id, type:'tenant_user' }, 'test-secret');
  const dropOther = () => pool.query(`DELETE FROM users WHERE id=$1`, [o.id]).then(() => pool.query(`DELETE FROM tenants WHERE id=$1`, [ot.id]));
  const { rows:[t2] } = await pool.query(
    `INSERT INTO whatsapp_templates (event_id, name, meta_template_name, body_text, status)
     VALUES ($1,'X',$2,'Hi {{1}}, ok.','draft') RETURNING id`, [ev.id, `test_iso_${RUN}`]);
  const r = await fetch(`http://localhost:4760/dashboard/api/whatsapp/templates/${t2.id}`,
    { method:'DELETE', headers:{Authorization:`Bearer ${otok}`} });
  await dropOther();
  assert.ok(r.status === 400 || r.status === 404, 'another tenant deleted my template: ' + r.status);
});

await pool.query(`DELETE FROM whatsapp_templates WHERE meta_template_name LIKE 'test_%'`);
console.log(`\n${pass} passed\n`);
srv.close(); await pool.end();
