// The invitation workflow: add (one/bulk), send (Accept/Decline links), the two
// accept flows (auto-confirm vs redirect-to-form), decline, and the form prefill
// + invite-linked registration. Email sending is stubbed.
import express from 'express'; import pg from 'pg'; import jwt from 'jsonwebtoken';
import invitationsRoutes from '../routes/invitations.js';
import publicRoutes from '../routes/public.js';
import formsRoutes from '../routes/forms.js';
import registrantsRoutes from '../routes/registrants.js';
import { typeHasOwnCopy } from '../invitations.js';
import { attachAnswers, renderMergeTags, fieldTagKey } from '../email-templates.js';
import { acceptInvitation, declineInvitation, sendInvitedConfirmation, inviteForPrefill } from '../invitations.js';
import { renderFormHtml } from '../form-renderer.js';

process.env.JWT_SECRET = 'test-secret';
// Mail goes to Mandrill through fetch; catch only that call into __sent and let
// the requests to the local server through untouched.
process.env.MANDRILL_API_KEY = 'test-key';
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opts) => {
  if (!String(url).includes('mandrillapp.com')) return realFetch(url, opts);
  (globalThis.__sent ||= []).push(JSON.parse(opts.body).message);
  return { ok: true, json: async () => [{ status: 'sent', _id: 'test' }] };
};
const pool = new pg.Pool({ host: '/tmp', port: 5433, user: 'postgres', database: 'evenclo' });

const app = express(); app.use(express.json());
app.use('/dashboard/api', invitationsRoutes(pool));
app.use('/dashboard/api', formsRoutes(pool));
app.use('/dashboard/api', registrantsRoutes(pool));
const { rows: [ev] } = await pool.query(`SELECT * FROM events WHERE slug='payment-test'`);
// public router mounted with a fixed req.event for the register-with-invite test
app.use('/api', (req, _res, next) => { req.event = ev; req.isEventSubdomain = true; next(); }, publicRoutes(pool, 'admin'));
const srv = app.listen(4802);

// An active owner/admin: any user of the tenant may be a viewer or deactivated.
const { rows: [u] } = await pool.query(`SELECT id, tenant_id FROM users WHERE tenant_id=$1 AND role IN ('owner','admin') AND is_active LIMIT 1`, [ev.tenant_id]);
const tok = jwt.sign({ id: u.id, tenant_id: u.tenant_id, type: 'tenant_user' }, 'test-secret');
const api = async (m, p, b) => {
  const r = await fetch('http://localhost:4802/dashboard/api' + p, { method: m,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` }, body: b ? JSON.stringify(b) : undefined });
  return { status: r.status, data: await r.json().catch(() => ({})) };
};
const reset = async () => {
  await pool.query(`DELETE FROM event_invitations WHERE event_id=$1`, [ev.id]);
  await pool.query(`DELETE FROM registrants WHERE event_id=$1`, [ev.id]);
  await pool.query(`UPDATE events SET invitation_mode='auto_confirm' WHERE id=$1`, [ev.id]);
  // a keyed email + full_name so the register-with-invite test can submit
  await pool.query(`DELETE FROM event_registration_fields WHERE event_id=$1`, [ev.id]);
  await pool.query(`INSERT INTO event_registration_fields (id,event_id,field_key,label,field_type,required,is_built_in,sort_order)
    VALUES ('11111111-1111-1111-1111-111111111111',$1,'full_name','Full name','text',true,true,0),
           ('22222222-2222-2222-2222-222222222222',$1,'email','Email','email',true,true,1)`, [ev.id]);
};
const FN_ID = '11111111-1111-1111-1111-111111111111', EM_ID = '22222222-2222-2222-2222-222222222222';
await reset();

let ok = 0, fail = 0;
const t = (n, c) => { if (c) { console.log('  ok  ' + n); ok++; } else { console.log('  FAIL ' + n); fail++; process.exitCode = 1; } };

console.log('\nadd + list');
let r = await api('POST', `/events/${ev.id}/invitations`, { bulk: "Ahmed Hassan, ahmed@x.com, 01001112222\nsara@x.com\nnot-an-email\nAhmed Hassan, ahmed@x.com" });
t('bulk: 2 added, dup/invalid skipped', r.data.added === 2 && r.data.skipped.length >= 1);
r = await api('POST', `/events/${ev.id}/invitations`, { full_name: 'Mona Ali', email: 'mona@x.com' });
t('single add', r.data.added === 1);
r = await api('GET', `/events/${ev.id}/invitations`);
t('3 pending, mode auto_confirm', r.data.counts.pending === 3 && r.data.invitation_mode === 'auto_confirm');
const invs = r.data.invitations;
const byEmail = e => invs.find(i => i.email === e);

console.log('\nsend');
globalThis.__sent = [];
r = await api('POST', `/events/${ev.id}/invitations/send`, { channel: 'email' });
t('sent to all 3', r.data.sent === 3 && r.data.failed === 0);
t('email carries Accept + Decline links', globalThis.__sent[0].html.includes('/accept') && globalThis.__sent[0].html.includes('/decline'));

console.log('\naccept — auto_confirm');
const evA = { ...ev, invitation_mode: 'auto_confirm' };
globalThis.__sent = [];
const a = await acceptInvitation(pool, evA, byEmail('ahmed@x.com').token, { sendConfirmation: reg => sendInvitedConfirmation(pool, evA, reg) });
t('accept confirms immediately', a.status === 'confirmed' && !!a.reg);
const { rows: [reg1] } = await pool.query(`SELECT * FROM registrants WHERE email='ahmed@x.com'`);
t('registrant is confirmed with a QR', reg1 && reg1.status === 'confirmed' && !!reg1.qr_code);
// The send is fire-and-forget (it builds a QR and reads the template), so wait for it.
for (let i = 0; i < 60 && !globalThis.__sent.length; i++) await new Promise(z => setTimeout(z, 50));
// What reaches Mandrill: one message to them with the ticket QR attached inline.
t('QR confirmation email sent', globalThis.__sent.length === 1 && globalThis.__sent[0].to[0].email === reg1.email
  && (globalThis.__sent[0].images || []).some(i => i.name === 'qrcode'));
const { rows: [inv1] } = await pool.query(`SELECT * FROM event_invitations WHERE token=$1`, [byEmail('ahmed@x.com').token]);
t('invite linked to registrant', inv1.status === 'accepted' && inv1.registrant_id === reg1.id);
t('re-accept is idempotent', (await acceptInvitation(pool, evA, byEmail('ahmed@x.com').token, {})).already === true);

console.log('\naccept — redirect_form');
await pool.query(`UPDATE events SET invitation_mode='redirect_form' WHERE id=$1`, [ev.id]);
const evR = { ...ev, invitation_mode: 'redirect_form' };
const monaTok = byEmail('mona@x.com').token;
const rr = await acceptInvitation(pool, evR, monaTok, {});
t('redirect to the form with the token', rr.status === 'redirect' && rr.url.includes('invite=' + encodeURIComponent(monaTok)));
const { rows: [inv2] } = await pool.query(`SELECT * FROM event_invitations WHERE token=$1`, [monaTok]);
t('accepted but not yet registered', inv2.status === 'accepted' && inv2.registrant_id === null);

console.log('\nform prefill + invite-linked registration');
const pf = await inviteForPrefill(pool, ev.id, monaTok);
const html = renderFormHtml({ event: ev, types: [], steps: [], fields: [
  { id: '11111111-1111-1111-1111-111111111111', field_key: 'full_name', label: 'Full name', field_type: 'text', required: true },
  { id: '22222222-2222-2222-2222-222222222222', field_key: 'email', label: 'Email', field_type: 'email', required: true },
], invite: { token: pf.token, full_name: pf.full_name, email: pf.email } });
t('form injects the invite token', html.includes('__INVITE_TOKEN') && html.includes(monaTok));
t('form prefills + locks name/email', html.includes('Mona Ali') && html.includes('mona@x.com') && html.includes('readOnly'));
// submit with the token but a TAMPERED email — server must override from the invite
const reg = await fetch('http://localhost:4802/api/registrants', { method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ full_name: 'Hacker', email: 'attacker@evil.com', invite_token: monaTok,
    responses: [{ field_id: FN_ID, value: 'Mona Ali' }, { field_id: EM_ID, value: 'mona@x.com' }] }) });
const regBody = await reg.json();
t('register accepted (201)', reg.status === 201);
const { rows: [made] } = await pool.query(`SELECT * FROM registrants WHERE id=$1`, [regBody.id]);
t('server ignored tampered email, used the invite email', made.email === 'mona@x.com' && made.full_name === 'Mona Ali');
const { rows: [inv3] } = await pool.query(`SELECT * FROM event_invitations WHERE token=$1`, [monaTok]);
t('invitation now linked to the completed registration', inv3.registrant_id === made.id && inv3.status === 'accepted');

console.log('\ndecline');
t('decline marks declined', (await declineInvitation(pool, ev, byEmail('sara@x.com').token)).status === 'declined');
t('unknown token → notfound', (await acceptInvitation(pool, ev, 'nope', {})).status === 'notfound');

console.log('\nby attendee type: CSV, per-type email + accept flow');
await reset();
await pool.query(`DELETE FROM email_templates WHERE event_id=$1 AND key LIKE 'invitation:%'`, [ev.id]);
const { rows: [vip] } = await pool.query(
  `INSERT INTO event_attendee_types (event_id, name, invitation_mode) VALUES ($1,'TestVIP','auto_confirm') RETURNING *`, [ev.id]);
const { rows: [regT] } = await pool.query(
  `INSERT INTO event_attendee_types (event_id, name, invitation_mode) VALUES ($1,'TestRegular','redirect_form') RETURNING *`, [ev.id]);
r = await api('POST', `/events/${ev.id}/invitations`, { csv:
  '﻿full_name,email,phone,attendee_type\r\n"Vee, Ip",vip@x.com,,testvip\r\nReg Ular,reg@x.com,,TestRegular\r\nNo Type,none@x.com,,\r\nBad,bad@x.com,,Nope\r\n' });
t('csv: 3 added, unknown type skipped', r.data.added === 3 && r.data.skipped.some(s => s.email === 'bad@x.com' && /unknown attendee type/.test(s.reason)));
r = await api('GET', `/events/${ev.id}/invitations`);
const typedInvs = r.data.invitations;
const tv = e => typedInvs.find(i => i.email === e);
t('csv: quoted name kept, type matched by name', tv('vip@x.com').full_name === 'Vee, Ip' && tv('vip@x.com').attendee_type_id === vip.id
  && tv('reg@x.com').attendee_type_id === regT.id && tv('none@x.com').attendee_type_id === null);
t('list returns the event types', r.data.types.some(x => x.id === vip.id && x.invitation_mode === 'auto_confirm'));
r = await api('POST', `/events/${ev.id}/invitations`, { email: 'x@x.com', attendee_type_id: '00000000-0000-0000-0000-000000000000' });
t('single add with a foreign type id is refused', r.data.added === 0 && r.data.skipped.length === 1);
r = await api('PUT', `/events/${ev.id}/invitations/templates/invitation?type=${vip.id}`, { subject: 'VIP only {{event_title}}', body_html: '<p>VIP body</p>' });
t('type template saved', r.status === 200);
globalThis.__sent = [];
await api('POST', `/events/${ev.id}/invitations/send`, { channel: 'email' });
const mailTo = e => globalThis.__sent.find(m => m.to[0].email === e);
t('VIP gets the VIP email', mailTo('vip@x.com').subject.startsWith('VIP only') && mailTo('vip@x.com').html.includes('VIP body'));
t("Regular gets the event's email", !mailTo('reg@x.com').subject.startsWith('VIP only'));
r = await api('PUT', `/events/${ev.id}/invitations/templates/invited_confirmation?type=${vip.id}`, { subject: 'VIP confirmed', body_html: '<p>VIP lane</p>' });
t('type confirmation saved', r.status === 200);
r = await api('GET', `/events/${ev.id}/invitations/templates?type=${regT.id}`);
t("a type with no copies reads the event's", r.data.invitation.subject !== 'VIP only {{event_title}}' && r.data.invited_confirmation.subject !== 'VIP confirmed');
{ // An Arabic event edits and sends its Arabic copy (the editor used to write 'en', which an Arabic send never reads).
  const { rows: [was] } = await pool.query(`SELECT locale, arabic_enabled FROM events WHERE id=$1`, [ev.id]);
  await pool.query(`UPDATE events SET locale='ar', arabic_enabled=true WHERE id=$1`, [ev.id]);
  r = await api('GET', `/events/${ev.id}/invitations/templates?type=${vip.id}`);
  t('Arabic event: the editor opens the Arabic copy', r.data.lang === 'ar' && /[\u0600-\u06FF]/.test(r.data.invited_confirmation.subject));
  r = await api('PUT', `/events/${ev.id}/invitations/templates/invitation?type=${vip.id}`, { subject: 'دعوة خاصة {{event_title}}', body_html: '<p>نص خاص</p>' });
  const { rows: ar } = await pool.query(`SELECT lang FROM email_templates WHERE event_id=$1 AND key=$2`, [ev.id, `invitation:${vip.id}`]);
  t('Arabic event: the edit is saved as the Arabic row', r.status === 200 && ar.some(x => x.lang === 'ar'));
  globalThis.__sent = [];
  const { rows: [evAr] } = await pool.query(`SELECT * FROM events WHERE id=$1`, [ev.id]);
  const { sendInvitationEmail } = await import('../invitations.js');
  await sendInvitationEmail(pool, evAr, tv('vip@x.com'));
  t('Arabic event: the invitation goes out with the edit', globalThis.__sent[0] && globalThis.__sent[0].subject.startsWith('دعوة خاصة'));
  await pool.query(`DELETE FROM email_templates WHERE event_id=$1 AND key=$2 AND lang='ar'`, [ev.id, `invitation:${vip.id}`]);
  await pool.query(`UPDATE events SET locale=$2, arabic_enabled=$3 WHERE id=$1`, [ev.id, was.locale, was.arabic_enabled]);
}
const evD = { ...ev, invitation_mode: 'redirect_form' }; // event default says form; VIP type overrides
globalThis.__sent = [];
const av = await acceptInvitation(pool, evD, tv('vip@x.com').token, { sendConfirmation: reg => sendInvitedConfirmation(pool, evD, reg) });
t('VIP confirmed immediately, as a VIP', av.status === 'confirmed' && av.reg.attendee_type_id === vip.id);
for (let i = 0; i < 60 && !globalThis.__sent.length; i++) await new Promise(z => setTimeout(z, 50));
t('VIP gets the VIP confirmation', globalThis.__sent[0] && globalThis.__sent[0].subject === 'VIP confirmed' && globalThis.__sent[0].html.includes('VIP lane'));
const { rows: [waT] } = await pool.query(
  `INSERT INTO whatsapp_templates (event_id, key, name, meta_template_name, body_text) VALUES ($1,NULL,'TestVIPInvite','test_vip_invite_'||floor(random()*1e9)::text,'Hi {{1}}') RETURNING id`, [ev.id]);
r = await api('PATCH', `/events/${ev.id}/invitations/types/${vip.id}`, { invitation_wa_template_id: waT.id });
t('type WhatsApp template picked', r.status === 200 && r.data.invitation_wa_template_id === waT.id && r.data.invitation_mode === 'auto_confirm');
r = await api('PATCH', `/events/${ev.id}/invitations/types/${vip.id}`, { invitation_wa_template_id: '00000000-0000-0000-0000-000000000000' });
t('a foreign WhatsApp template is refused', r.status === 400);
const ar = await acceptInvitation(pool, { ...ev, invitation_mode: 'auto_confirm' }, tv('reg@x.com').token, {});
t('Regular sent to the form despite event default', ar.status === 'redirect');
await api('PUT', `/events/${ev.id}/invitations/templates/invited_confirmation?type=${regT.id}`, { subject: 'Regular confirmed', body_html: '<p>Regular lane</p>' });
globalThis.__sent = [];
const regPost = await fetch('http://localhost:4802/api/registrants', { method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ invite_token: tv('reg@x.com').token, attendee_type_id: vip.id,
    responses: [{ field_id: FN_ID, value: 'Reg Ular' }, { field_id: EM_ID, value: 'reg@x.com' }] }) });
const regMade = await regPost.json();
const { rows: [rr2] } = await pool.query(`SELECT attendee_type_id FROM registrants WHERE id=$1`, [regMade.id]);
t('form registration keeps the invite type, not the posted one', regPost.status === 201 && rr2.attendee_type_id === regT.id);
for (let i = 0; i < 60 && !globalThis.__sent.length; i++) await new Promise(z => setTimeout(z, 50));
t('form sends the type confirmation, with the QR', globalThis.__sent.length === 1 && globalThis.__sent[0].subject === 'Regular confirmed'
  && (globalThis.__sent[0].images || []).some(i => i.name === 'qrcode'));
// Registrant tags and form answers in the type confirmation.
const CO_ID = '33333333-3333-3333-3333-333333333333';
await pool.query(`INSERT INTO event_registration_fields (id,event_id,label,field_type,required,sort_order) VALUES ($1,$2,'Company name','text',false,2)`, [CO_ID, ev.id]);
await api('PUT', `/events/${ev.id}/invitations/templates/invited_confirmation?type=${regT.id}`, { subject: 'Regular confirmed',
  body_html: '<p>{{first_name}} / {{email}} / {{ticket_type}} / {{field:company_name}} / {{field:Company Name}} / [{{field:nope}}]</p>' });
r = await api('GET', `/events/${ev.id}/merge-tags`);
t('merge-tags lists the form field', r.data.fields.some(f => f.tag === '{{field:company_name}}' && f.label === 'Company name'));
globalThis.__sent = [];
const plainPost = await fetch('http://localhost:4802/api/registrants', { method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ attendee_type_id: regT.id, full_name: 'Walk In', email: 'walkin@x.com',
    responses: [{ field_id: FN_ID, value: 'Walk In' }, { field_id: EM_ID, value: 'walkin@x.com' }, { field_id: CO_ID, value: 'Nile <b>Labs</b>' }] }) });
for (let i = 0; i < 60 && !globalThis.__sent.length; i++) await new Promise(z => setTimeout(z, 50));
t('an uninvited registration of that type gets the type confirmation too', plainPost.status === 201
  && globalThis.__sent.length === 1 && globalThis.__sent[0].subject === 'Regular confirmed');
const walkHtml = (globalThis.__sent[0] || {}).html || '';
t('type confirmation fills registrant tags', walkHtml.includes('Walk / walkin@x.com / TestRegular /'));
t('…and form answers, either spelling, markup stripped, unknown blank',
  walkHtml.includes('/ Nile bLabs/b / Nile bLabs/b / []'));
// The batch path (campaigns, scheduled emails) loads answers in one query.
const { rows: walkRegs } = await pool.query(`SELECT * FROM registrants WHERE email='walkin@x.com'`);
await attachAnswers(pool, ev.id, walkRegs, 'Hi {{field:company_name}}');
t('attachAnswers + renderMergeTags for a campaign row', renderMergeTags('Hi {{field:company_name}}', walkRegs[0], ev) === 'Hi Nile bLabs/b');
t('fieldTagKey: labels to keys', fieldTagKey(' Company  name? ') === 'company_name' && fieldTagKey('اسم الشركة') === 'اسم_الشركة');

console.log('\npermanent merge keys');
r = await api('GET', `/events/${ev.id}/fields`);
t('every field the builder loads has a merge key', r.data.length > 0 && r.data.every(f => f.merge_key) && r.data.find(f => f.id === CO_ID).merge_key === 'company_name');
r = await api('PATCH', `/events/${ev.id}/fields/${CO_ID}`, { label: 'Organisation', merge_key: 'hijack' });
t('renaming keeps the key, and the key cannot be set', r.status === 200 && r.data.merge_key === 'company_name');
r = await api('POST', `/events/${ev.id}/fields`, { label: 'Company name', field_type: 'text' });
t('a new field with a taken label gets a suffixed key', r.status === 201 && r.data.merge_key === 'company_name_2');
const dupField = r.data.id;
walkRegs[0].answers = undefined;
await attachAnswers(pool, ev.id, walkRegs, '{{field:company_name}}');
t('the renamed field still answers to its key', renderMergeTags('{{field:company_name}}', walkRegs[0], ev) === 'Nile bLabs/b');
await pool.query(`DELETE FROM event_registration_fields WHERE id=$1`, [dupField]);

console.log('\nemail editor: per-type keys');
r = await api('POST', `/events/${ev.id}/email-templates`, { key: `invited_confirmation:${regT.id}`, name: 'Confirmation: TestRegular', subject: 'ع', body_html: '<p>ع</p>', lang: 'ar' });
t('editor saves a per-type Arabic confirmation', r.status === 201 && r.data.key === `invited_confirmation:${regT.id}` && r.data.lang === 'ar');
r = await api('POST', `/events/${ev.id}/email-templates`, { key: 'invitation:00000000-0000-0000-0000-000000000000', name: 'x', subject: 'x', body_html: 'x' });
t("a type key for a type that isn't this event's is refused", r.status === 400);
await pool.query(`DELETE FROM email_templates WHERE event_id=$1 AND key=$2 AND lang='ar'`, [ev.id, `invited_confirmation:${regT.id}`]);
t('own copy is per language', await typeHasOwnCopy(pool, ev.id, 'invited_confirmation', regT.id, 'en')
  && !(await typeHasOwnCopy(pool, ev.id, 'invited_confirmation', regT.id, 'ar')));
globalThis.__sent = [];
await fetch('http://localhost:4802/api/registrants', { method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ full_name: 'No Type', email: 'notype@x.com',
    responses: [{ field_id: FN_ID, value: 'No Type' }, { field_id: EM_ID, value: 'notype@x.com' }] }) });
for (let i = 0; i < 60 && !globalThis.__sent.length; i++) await new Promise(z => setTimeout(z, 50));
t('a type without its own copy still gets the usual ticket', globalThis.__sent.length === 1 && globalThis.__sent[0].subject !== 'Regular confirmed');
r = await api('PATCH', `/events/${ev.id}/invitations/types/${regT.id}`, { invitation_mode: null });
t('type flow can go back to the event default', r.status === 200 && r.data.invitation_mode === null);

globalThis.__sent = [];
const linked = await sendInvitedConfirmation(pool, ev, { ...rr2, email: 'reg@x.com', full_name: 'Reg Ular', qr_code: 'q-1', lang: 'en', attendee_type_id: regT.id },
  { groupLink: 'https://example.com/group/q-1', groupSize: 3, shareLink: 'https://example.com/share/q-1' });
t('type confirmation carries the group + share links', linked.ok && globalThis.__sent[0].html.includes('https://example.com/group/q-1')
  && globalThis.__sent[0].html.includes('3 people') && globalThis.__sent[0].html.includes('https://example.com/share/q-1'));

console.log('\nattendee type names are unique per event');
r = await api('POST', `/events/${ev.id}/attendee-types`, { name: '  testvip ' });
t('creating a second "TestVIP" (any case/spacing) is refused', r.status === 409 && /already an attendee type/.test(r.data.error));
r = await api('PATCH', `/events/${ev.id}/attendee-types/${regT.id}`, { name: 'TESTVIP' });
t('renaming onto another type\'s name is refused', r.status === 409);
r = await api('PATCH', `/events/${ev.id}/attendee-types/${regT.id}`, { name: 'testregular' });
t('a type may change the case of its own name', r.status === 200 && r.data.name === 'testregular');
// A duplicate from before the rule: the CSV refuses to guess between them.
const { rows: [dupe] } = await pool.query(`INSERT INTO event_attendee_types (event_id, name) VALUES ($1,'TestVIP') RETURNING id`, [ev.id]);
r = await api('POST', `/events/${ev.id}/invitations`, { csv: 'email,attendee_type\r\ndupe@x.com,TestVIP\r\n' });
t('csv row naming a shared type is skipped', r.data.added === 0 && /two attendee types/.test(r.data.skipped[0].reason));
await pool.query(`DELETE FROM event_attendee_types WHERE id=$1`, [dupe.id]);
await reset();
await pool.query(`DELETE FROM email_templates WHERE event_id=$1 AND key LIKE 'invitation:%'`, [ev.id]);
await pool.query(`DELETE FROM event_attendee_types WHERE id = ANY($1::uuid[])`, [[vip.id, regT.id]]);
await pool.query(`DELETE FROM whatsapp_templates WHERE id=$1`, [waT.id]);

console.log('\ntenant isolation');
const { rows: [o] } = await pool.query(`SELECT id, tenant_id FROM users WHERE tenant_id <> $1 LIMIT 1`, [ev.tenant_id]);
const otok = jwt.sign({ id: o.id, tenant_id: o.tenant_id, type: 'tenant_user' }, 'test-secret');
const cross = await fetch(`http://localhost:4802/dashboard/api/events/${ev.id}/invitations`, { headers: { Authorization: `Bearer ${otok}` } });
t("another tenant can't read this event's invitations", cross.status === 404);

await reset();
await pool.query(`DELETE FROM event_invitations WHERE event_id=$1`, [ev.id]);
await pool.query(`DELETE FROM registrants WHERE event_id=$1`, [ev.id]);
console.log(`\n${ok} passed${fail ? ', ' + fail + ' failed' : ''}\n`);
srv.close(); await pool.end();
