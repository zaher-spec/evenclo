// The invitation workflow: add (one/bulk), send (Accept/Decline links), the two
// accept flows (auto-confirm vs redirect-to-form), decline, and the form prefill
// + invite-linked registration. Email sending is stubbed.
import express from 'express'; import pg from 'pg'; import jwt from 'jsonwebtoken';
import invitationsRoutes from '../routes/invitations.js';
import publicRoutes from '../routes/public.js';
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
