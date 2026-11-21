// Granular roles: the capability matrix, per-router enforcement for
// finance / viewer / checkin, and the owner-only team management API.
import express from 'express'; import pg from 'pg'; import jwt from 'jsonwebtoken';
import { can, TENANT_ROLES, hashPassword } from '../auth.js';
import { ticketsAdminRoutes } from '../routes/tickets.js';
import formsRoutes from '../routes/forms.js';
import teamRoutes from '../routes/team.js';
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
// Invitees from an earlier run would be refused as duplicates.
await pool.query(`DELETE FROM users WHERE email IN ('fin2@roles.test', 'o2@roles.test', 'new@roles.test')`);
const app = express(); app.use(express.json());
app.use('/dashboard/api', ticketsAdminRoutes(pool));
app.use('/dashboard/api', formsRoutes(pool));
app.use('/dashboard/api', teamRoutes(pool));
const srv = app.listen(4835);
let ok = 0, fail = 0;
const t = (n, c) => { if (c) { console.log('  ok  ' + n); ok++; } else { console.log('  FAIL ' + n); fail++; process.exitCode = 1; } };

const { rows: [ev] } = await pool.query(`SELECT * FROM events WHERE slug='payment-test'`);
const mkUser = async (role) => {
  const email = `${role}@roles.test`;
  await pool.query(`DELETE FROM users WHERE email=$1`, [email]);
  const { rows: [u] } = await pool.query(
    `INSERT INTO users (tenant_id,email,first_name,last_name,role,password_hash,is_active) VALUES ($1,$2,$3,$3,$4,$5,true) RETURNING id`,
    [ev.tenant_id, email, 'Role ' + role, role, await hashPassword('x')]);
  return jwt.sign({ id: u.id, tenant_id: ev.tenant_id, type: 'tenant_user' }, 'test-secret');
};
const call = async (tok, m, p, b) => (await fetch('http://localhost:4835/dashboard/api' + p, {
  method: m, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` }, body: b ? JSON.stringify(b) : undefined })).status;

console.log('\ncapability matrix');
t('roles list', TENANT_ROLES.join(',') === 'owner,admin,finance,checkin,viewer,scientific,staff_manager,supervisor');
t('workforce roles reach nothing else', ['staff_manager', 'supervisor'].every((r) => !can.read(r) && !can.admin(r) && !can.checkin(r) && !can.scientific(r)));
t('only owner/admin/staff_manager change the workforce', can.workforce('staff_manager') && !can.workforce('supervisor') && !can.workforce('viewer') && can.workforceRead('supervisor'));
t('finance reads, cannot admin', can.read('finance') && !can.admin('finance'));
t('viewer can read only', can.read('viewer') && !can.admin('viewer'));
t('only owner manages team', can.manageTeam('owner') && !can.manageTeam('admin'));

console.log('\nrouter enforcement');
const fin = await mkUser('finance'), view = await mkUser('viewer'), chk = await mkUser('checkin'), adm = await mkUser('admin'), own = await mkUser('owner');
// tickets (money surface)
t('finance can read tickets admin', (await call(fin, 'GET', `/events/${ev.id}/discount-codes`)) === 200);
// Finance READS the tickets area; every write there, discount codes and refunds
// included, is owner/admin, as it has been since routes/tickets.js was written.
// Giving finance money WRITES is a product decision, not something to drift into.
t('finance cannot create a discount code', (await call(fin, 'POST', `/events/${ev.id}/discount-codes`, { code: 'FINX', kind: 'percent', value: 5 })) === 403);
t('viewer can read tickets admin', (await call(view, 'GET', `/events/${ev.id}/discount-codes`)) === 200);
t('viewer cannot create a discount code', (await call(view, 'POST', `/events/${ev.id}/discount-codes`, { code: 'VX', kind: 'percent', value: 5 })) === 403);
t('checkin cannot see the money surface', (await call(chk, 'GET', `/events/${ev.id}/discount-codes`)) === 403);
// forms (content surface)
t('viewer can read the form', (await call(view, 'GET', `/events/${ev.id}/fields`)) === 200);
t('viewer cannot edit the form', (await call(view, 'POST', `/events/${ev.id}/fields`, { label: 'X', field_type: 'text' })) === 403);
t('finance can read the form (context)', (await call(fin, 'GET', `/events/${ev.id}/fields`)) === 200);
t('finance cannot edit the form', (await call(fin, 'POST', `/events/${ev.id}/fields`, { label: 'X', field_type: 'text' })) === 403);
t('admin can still edit the form', (await call(adm, 'POST', `/events/${ev.id}/fields`, { label: 'Note', field_type: 'text' })) === 201);

console.log('\nteam management');
t('admin can view the team', (await call(adm, 'GET', '/team')) === 200);
t('admin cannot invite', (await call(adm, 'POST', '/team/invite', { email: 'new@roles.test', role: 'viewer' })) === 403);
t('viewer cannot view the team', (await call(view, 'GET', '/team')) === 403);
globalThis.__sent = [];
t('owner invites a finance member', (await call(own, 'POST', '/team/invite', { email: 'fin2@roles.test', role: 'finance', first_name: 'F', last_name: 'Inance' })) === 201);
t('invite email sent with set-password link', globalThis.__sent.length === 1 && /reset-password\.html\?token=/.test(globalThis.__sent[0].html));
t('duplicate email refused', (await call(own, 'POST', '/team/invite', { email: 'fin2@roles.test', role: 'viewer' })) === 409);
t('second owner refused', (await call(own, 'POST', '/team/invite', { email: 'o2@roles.test', role: 'owner' })) === 400);
const { rows: [nm] } = await pool.query(`SELECT id FROM users WHERE email='fin2@roles.test'`);
t('owner changes a role', (await call(own, 'PATCH', `/team/${nm.id}`, { role: 'viewer' })) === 200);
t('owner deactivates a member', (await call(own, 'PATCH', `/team/${nm.id}`, { is_active: false })) === 200);
// deactivated member is locked out (roleGate re-checks is_active)
const deTok = jwt.sign({ id: nm.id, tenant_id: ev.tenant_id, type: 'tenant_user' }, 'test-secret');
t('deactivated member locked out everywhere (401)', (await call(deTok, 'GET', `/events/${ev.id}/fields`)) === 401);

await pool.query(`DELETE FROM discount_codes WHERE event_id=$1`, [ev.id]);
await pool.query(`DELETE FROM event_registration_fields WHERE event_id=$1 AND label='Note'`, [ev.id]);
await pool.query(`DELETE FROM users WHERE email LIKE '%@roles.test'`);
console.log(`\n${ok} passed${fail ? ', ' + fail + ' failed' : ''}`);
srv.close(); await pool.end();
