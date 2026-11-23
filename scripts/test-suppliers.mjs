// scripts/test-suppliers.mjs — Vendors (routes/suppliers.js, routes/suppliers-public.js)
// against the local Postgres. Two tenants, so isolation is checked against a
// real neighbour; vendor people sign in through the portal's own link and code
// flows. Files are not uploaded (no bucket here): the routes that need one are
// checked for refusing without it.
//   node scripts/test-suppliers.mjs
import express from 'express'; import pg from 'pg'; import jwt from 'jsonwebtoken'; import cookieParser from 'cookie-parser';
import { hashPassword } from '../auth.js';
import { supplierRoutes } from '../routes/suppliers.js';
import { supplierPublicRoutes } from '../routes/suppliers-public.js';
import { issueOtp } from '../supplier-auth.js';
import { runSupplierAlerts } from '../supplier-service.js';
process.env.JWT_SECRET = 'test-secret';
process.env.ALLOW_EVENT_ID_HEADER = '1';

const pool = new pg.Pool({ host: '/tmp', port: 5433, user: 'postgres', database: 'evenclo' });
await pool.query(`DELETE FROM tenants WHERE slug IN ('sup-test-a', 'sup-test-b')`);
await pool.query(`DELETE FROM rate_limit_counters WHERE bucket LIKE 'vendor-%'`);
const app = express(); app.use(express.json()); app.use(cookieParser());
app.use('/dashboard/api', supplierRoutes(pool));
app.use('/api', supplierPublicRoutes(pool));
app.use((err, req, res, next) => { console.error(err); res.status(500).json({ error: err.message }); });
const srv = app.listen(4837);
let ok = 0;
const t = (n, c, extra) => { if (c) { console.log('  ok  ' + n); ok++; } else { console.log('  FAIL ' + n, extra ?? ''); process.exitCode = 1; } };

async function tenant(slug, on) {
  const { rows: [tn] } = await pool.query(`INSERT INTO tenants (name, slug, country, suppliers_enabled) VALUES ($1,$1,'EG',$2) RETURNING id`, [slug, on]);
  const ev = async (s) => (await pool.query(`INSERT INTO events (tenant_id, title, slug, timezone, starts_at, ends_at) VALUES ($1,$2,$2,'Africa/Cairo',now() + interval '20 days', now() + interval '22 days') RETURNING id`,
    [tn.id, s])).rows[0].id;
  const user = async (role) => {
    const { rows: [u] } = await pool.query(`INSERT INTO users (tenant_id,email,first_name,last_name,role,password_hash,is_active) VALUES ($1,$2,'T','U',$3,$4,true) RETURNING id`,
      [tn.id, `${role}@${slug}.test`, role, await hashPassword('x')]);
    return jwt.sign({ id: u.id, tenant_id: tn.id, type: 'tenant_user' }, 'test-secret');
  };
  return { tid: tn.id, ev: await ev(slug + '-ev'), ev2: await ev(slug + '-ev2'), user };
}
const call = async (tok, m, p, b) => {
  const r = await fetch('http://localhost:4837/dashboard/api' + p, { method: m,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` }, body: b ? JSON.stringify(b) : undefined });
  const text = await r.text();
  let body; try { body = JSON.parse(text); } catch { body = text; }
  return { status: r.status, body };
};
// The vendor portal API as the event subdomain reaches it; `who` carries a cookie or a preview token.
const pub = async (ev, who, m, p, b) => {
  const h = { 'Content-Type': 'application/json', 'X-Event-ID': ev };
  if (who?.cookie) h.Cookie = who.cookie;
  if (who?.preview) h['x-supplier-preview'] = who.preview;
  const r = await fetch('http://localhost:4837/api' + p, { method: m, headers: h, body: b ? JSON.stringify(b) : undefined });
  const set = r.headers.get('set-cookie');
  return { status: r.status, body: await r.json().catch(() => ({})), cookie: set ? set.split(';')[0] : null };
};
const linkOf = (url) => new URL(url).searchParams.get('t');

try {
  const A = await tenant('sup-test-a', true), B = await tenant('sup-test-b', false);
  const owner = await A.user('owner'), fin = await A.user('finance'), viewer = await A.user('viewer'), door = await A.user('checkin');
  const bOwner = await B.user('owner');

  console.log('\ngates');
  t('a tenant without the module is refused', (await call(bOwner, 'GET', '/suppliers')).status === 403);
  await pool.query(`UPDATE tenants SET suppliers_enabled = true WHERE id = $1`, [B.tid]);
  t('viewer reads', (await call(viewer, 'GET', `/events/${A.ev}/suppliers`)).status === 200);
  t('viewer cannot add a vendor', (await call(viewer, 'POST', `/events/${A.ev}/suppliers`, { name: 'X' })).status === 403);
  t('finance cannot add a vendor', (await call(fin, 'POST', `/events/${A.ev}/suppliers`, { name: 'X' })).status === 403);

  console.log('\nadding a vendor with the catering module');
  const add = await call(owner, 'POST', `/events/${A.ev}/suppliers`, { name: 'Nile Table Catering', type_key: 'catering', module: 'builtin:catering', contracted: 100000 });
  t('added', add.status === 201, add.body);
  const es = add.body.supplier.id, D0 = add.body;
  t('13 tasks with due dates from the event start', D0.tasks.length === 13 && D0.tasks.every((x) => x.due_at));
  t('6 documents, 14 details', D0.documents.length === 6 && D0.fields.length === 14);
  t('a dependency is wired', !!D0.tasks.find((x) => x.task_key === 'tasting').depends_on);
  t('starts not green', D0.readiness.color !== 'green' && D0.readiness.rules.length === 8);
  const tk = (key, d = D0) => d.tasks.find((x) => x.task_key === key);
  t('the other tenant cannot see it', (await call(bOwner, 'GET', `/events/${A.ev}/suppliers/${es}`)).status === 404);
  t('…nor reach its tasks', (await call(bOwner, 'POST', `/supplier-tasks/${tk('ack').id}/sign-off`, {})).status === 404);
  t('…nor via its own event id', (await call(bOwner, 'GET', `/events/${B.ev}/suppliers/${es}`)).status === 404);

  console.log('\npeople and sign-in');
  const inv = await call(owner, 'POST', `/events/${A.ev}/suppliers/${es}/people`, { name: 'Mona', email: 'mona@niletable.test', phone: '+20 100 000 0001', role: 'admin', send: false });
  t('admin invited with a link and a WhatsApp share', inv.status === 201 && inv.body.invite.url.includes('/vendor?t=') && inv.body.invite.whatsapp.startsWith('https://wa.me/201000000001'));
  const li = await pub(A.ev, null, 'POST', '/vendor/link', { t: linkOf(inv.body.invite.url) });
  t('the link signs in', li.status === 200 && li.cookie);
  const mona = { cookie: li.cookie };
  t('a link is refused on another event', (await pub(A.ev2, null, 'POST', '/vendor/link', { t: linkOf(inv.body.invite.url) })).status === 401);
  t('the session is refused on another event', (await pub(A.ev2, mona, 'GET', '/vendor/me')).status === 403);
  const me = await pub(A.ev, mona, 'GET', '/vendor/me');
  t('admin sees tasks, documents, payments and team', me.status === 200 && me.body.tasks.length === 13 && me.body.documents.length === 6 && me.body.payments && me.body.team);
  t('the vendor never sees the approval limit or budgets', !JSON.stringify(me.body).includes('approval_limit') && !('budgets' in me.body));
  const addCrew = await pub(A.ev, mona, 'POST', '/vendor/team', { name: 'Omar', email: 'omar@niletable.test', role: 'crew' });
  t('vendor admin adds crew', addCrew.status === 201);
  t('vendor admin cannot add another admin', (await pub(A.ev, mona, 'POST', '/vendor/team', { email: 'x@niletable.test', role: 'admin' })).body.ok
    && (await pool.query(`SELECT role FROM event_supplier_people p JOIN supplier_contacts c ON c.id = p.contact_id WHERE c.email = 'x@niletable.test'`)).rows[0].role === 'crew');
  t('"email me a code" answers the same for a stranger', (await pub(A.ev, null, 'POST', '/vendor/code', { email: 'nobody@nowhere.test' })).status === 200);
  const omarId = (await pool.query(`SELECT p.id FROM event_supplier_people p JOIN supplier_contacts c ON c.id = p.contact_id WHERE c.email = 'omar@niletable.test'`)).rows[0].id;
  const code = await issueOtp(pool, [omarId]);
  t('a wrong code is refused', (await pub(A.ev, null, 'POST', '/vendor/code/verify', { email: 'omar@niletable.test', code: '000000' === code ? '111111' : '000000' })).status === 401);
  const vc = await pub(A.ev, null, 'POST', '/vendor/code/verify', { email: 'omar@niletable.test', code });
  t('the code signs in', vc.status === 200 && vc.cookie);
  t('the code works once', (await pub(A.ev, null, 'POST', '/vendor/code/verify', { email: 'omar@niletable.test', code })).status === 401);
  const omar = { cookie: vc.cookie };
  let om = await pub(A.ev, omar, 'GET', '/vendor/me');
  t('crew sees no tasks yet, no payments, no team', om.body.tasks.length === 0 && !om.body.payments && !om.body.team);
  t('crew cannot add people', (await pub(A.ev, omar, 'POST', '/vendor/team', { email: 'y@x.test' })).status === 403);

  console.log('\ntasks');
  t('admin assigns the service task to crew', (await pub(A.ev, mona, 'POST', `/vendor/tasks/${tk('service').id}/assign`, { person_id: omarId })).status === 200);
  om = await pub(A.ev, omar, 'GET', '/vendor/me');
  t('crew now sees exactly that task', om.body.tasks.length === 1 && om.body.tasks[0].task_key === 'service');
  t('crew cannot touch a task not theirs', (await pub(A.ev, omar, 'POST', `/vendor/tasks/${tk('ack').id}/move`, { to: 'accepted' })).status === 404);
  await pub(A.ev, omar, 'POST', `/vendor/tasks/${tk('service').id}/move`, { to: 'accepted' });
  await pub(A.ev, omar, 'POST', `/vendor/tasks/${tk('service').id}/move`, { to: 'working' });
  const nodone = await pub(A.ev, omar, 'POST', `/vendor/tasks/${tk('service').id}/move`, { to: 'done' });
  t('done needs a photo first', nodone.status === 409 && /photo/.test(nodone.body.error));
  t('blocked needs a reason', (await pub(A.ev, omar, 'POST', `/vendor/tasks/${tk('service').id}/move`, { to: 'blocked' })).status === 400);
  await pub(A.ev, mona, 'POST', `/vendor/tasks/${tk('ack').id}/move`, { to: 'accepted' });
  t('admin completes a task without proof', (await pub(A.ev, mona, 'POST', `/vendor/tasks/${tk('ack').id}/move`, { to: 'done' })).body.status === 'done');
  t('the organizer signs it off', !!(await call(owner, 'POST', `/supplier-tasks/${tk('ack').id}/sign-off`, {})).body.signed_off_at);
  t('…and the vendor cannot reopen it', (await pub(A.ev, mona, 'POST', `/vendor/tasks/${tk('ack').id}/move`, { to: 'working' })).status === 409);
  await pub(A.ev, mona, 'POST', `/vendor/tasks/${tk('tasting').id}/move`, { to: 'accepted' });
  const wait = await pub(A.ev, mona, 'POST', `/vendor/tasks/${tk('tasting').id}/move`, { to: 'working' });
  t('a task waits on its dependency', wait.status === 409 && /Approve menu/.test(wait.body.error));
  t('the vendor cannot complete the organizer\'s own task', (await pub(A.ev, mona, 'POST', `/vendor/tasks/${tk('approve_menu').id}/move`, { to: 'accepted' })).status === 409);
  await call(owner, 'POST', `/supplier-tasks/${tk('approve_menu').id}/sign-off`, {});
  t('…then it can start', (await pub(A.ev, mona, 'POST', `/vendor/tasks/${tk('tasting').id}/move`, { to: 'working' })).status === 200);
  const back = await call(owner, 'POST', `/supplier-tasks/${tk('ack').id}/return`, { note: 'Insurance copy is unreadable' });
  t('sending back reopens it with the note', back.body.status === 'working' && !back.body.signed_off_at && back.body.return_note);
  await pub(A.ev, mona, 'POST', `/vendor/tasks/${tk('ack').id}/move`, { to: 'done' });
  await call(owner, 'POST', `/supplier-tasks/${tk('ack').id}/sign-off`, {});
  const th = await call(owner, 'GET', `/supplier-threads/task/${tk('ack').id}`);
  t('the decision log records each step', th.body.messages.length >= 4 && th.body.messages.some((m) => /Sent back/.test(m.body)));

  console.log('\nrequests');
  t('crew cannot raise an extra cost', (await pub(A.ev, omar, 'POST', '/vendor/requests', { kind: 'extra_cost', title: 'More', amount: 10 })).status === 403);
  const xc = await pub(A.ev, mona, 'POST', '/vendor/requests', { kind: 'extra_cost', type_label: 'Extra service or time', title: 'Late-night coffee', amount: 2500 });
  t('admin raises an extra cost', xc.status === 201);
  t('finance cannot decide a request', (await call(fin, 'POST', `/supplier-requests/${xc.body.id}/decide`, { status: 'approved' })).status === 403);
  await call(owner, 'POST', `/supplier-requests/${xc.body.id}/decide`, { status: 'approved' });
  let D1 = (await call(owner, 'GET', `/events/${A.ev}/suppliers/${es}`)).body;
  t('approving it adds a change order', Number(D1.supplier.change_orders) === 2500);
  t('…and milestones follow the new contract', D1.milestones[0].amount === 30750);
  const newDue = new Date(Date.now() + 25 * 86400000).toISOString().slice(0, 16);
  const ext = await pub(A.ev, mona, 'POST', '/vendor/requests', { kind: 'extension', title: 'Need more time', task_id: tk('menu').id, new_due_at_local: newDue });
  await call(owner, 'POST', `/supplier-requests/${ext.body.id}/decide`, { status: 'approved' });
  D1 = (await call(owner, 'GET', `/events/${A.ev}/suppliers/${es}`)).body;
  t('an approved extension moves the task', new Date(tk('menu', D1).due_at) > new Date(tk('menu').due_at));
  t('rejecting needs a reason', (await call(owner, 'POST', `/supplier-requests/${ext.body.id}/decide`, { status: 'rejected' })).status === 409);
  const iss = await pub(A.ev, omar, 'POST', '/vendor/requests', { kind: 'issue', severity: 'high', title: 'Chiller broke', task_id: tk('service').id });
  t('crew reports an issue on their task', iss.status === 201);
  D1 = (await call(owner, 'GET', `/events/${A.ev}/suppliers/${es}`)).body;
  t('…which blocks the task and turns the vendor red', tk('service', D1).status === 'blocked' && D1.readiness.color === 'red' && D1.readiness.flags.some((f) => f.key === 'open_issue'));
  om = await pub(A.ev, omar, 'GET', '/vendor/me');
  t('crew sees only the requests they raised', om.body.requests.length === 1);

  console.log('\npayments');
  const early = await pub(A.ev, mona, 'POST', '/vendor/payments', { milestone_key: 'final', amount: 1000 });
  t('a milestone opens only after its task', early.status === 409);
  t('a payment request needs the invoice', (await pub(A.ev, mona, 'POST', '/vendor/payments', { milestone_key: 'deposit', amount: 30750 })).status === 400);
  t('crew cannot ask for payment', (await pub(A.ev, omar, 'POST', '/vendor/payments', { milestone_key: 'deposit', amount: 1 })).status === 403);
  const pay = await call(fin, 'POST', `/events/${A.ev}/suppliers/${es}/payments`, { milestone_key: 'deposit', amount: 30750, vat_rate: 14 });
  t('finance records the deposit', pay.status === 201 && pay.body.currency === 'EGP');
  t('finance cannot set the approval limit', (await call(fin, 'PATCH', `/events/${A.ev}/suppliers/settings`, { approval_limit: 1 })).status === 403);
  await call(owner, 'PATCH', `/events/${A.ev}/suppliers/settings`, { approval_limit: 10000 });
  const big = await call(fin, 'POST', `/supplier-payments/${pay.body.id}/move`, { status: 'approved' });
  t('finance cannot approve above the limit', big.status === 403 && /limit/.test(big.body.error));
  t('owner approves', (await call(owner, 'POST', `/supplier-payments/${pay.body.id}/move`, { status: 'approved' })).body.status === 'approved');
  t('paid needs method and reference', (await call(fin, 'POST', `/supplier-payments/${pay.body.id}/move`, { status: 'paid' })).status === 400);
  t('finance marks it paid', (await call(fin, 'POST', `/supplier-payments/${pay.body.id}/move`, { status: 'paid', method: 'Bank transfer', reference: 'TRX-1' })).body.status === 'paid');
  t('crew cannot confirm', (await pub(A.ev, omar, 'POST', `/vendor/payments/${pay.body.id}/confirm`, { received: true })).status === 403);
  t('disputing needs a reason', (await pub(A.ev, mona, 'POST', `/vendor/payments/${pay.body.id}/confirm`, { received: false })).status === 400);
  t('the vendor confirms receipt', (await pub(A.ev, mona, 'POST', `/vendor/payments/${pay.body.id}/confirm`, { received: true })).status === 200);
  D1 = (await call(owner, 'GET', `/events/${A.ev}/suppliers/${es}`)).body;
  t('the deposit rule passes', D1.readiness.rules.find((r) => r.label === 'Deposit paid').ok);
  t('no organizer table carries vendor money', (await pool.query(`SELECT count(*)::int n FROM orders WHERE event_id = $1`, [A.ev])).rows[0].n === 0);

  console.log('\ndetails, documents, Form Builder');
  const sets = await call(owner, 'GET', `/events/${A.ev}/supplier-field-sets`);
  t('the Form Builder lists the vendor as a set', sets.body.sets.some((s) => s.id === `v:${es}`));
  const nf = await call(owner, 'POST', `/supplier-field-sets/v:${es}/fields`, { label: 'Generator kVA', kind: 'number' });
  t('a field is added to that vendor', nf.status === 201);
  t('…but not to another tenant\'s', (await call(bOwner, 'POST', `/supplier-field-sets/v:${es}/fields`, { label: 'X' })).status === 404);
  t('a number field refuses words', (await pub(A.ev, mona, 'PATCH', '/vendor/details', { values: { [nf.body.id]: 'lots' } })).status === 400);
  t('…and keeps a number', (await pub(A.ev, mona, 'PATCH', '/vendor/details', { values: { [nf.body.id]: '250' } })).status === 200);
  t('crew cannot edit details', (await pub(A.ev, omar, 'PATCH', '/vendor/details', { values: {} })).status === 403);
  t('nothing to review before an upload', (await call(owner, 'POST', `/supplier-documents/${D0.documents[0].id}/review`, { status: 'approved' })).status === 409);
  t('an upload needs a file', (await pub(A.ev, mona, 'POST', `/vendor/documents/${D0.documents[0].id}`, {})).status === 400);

  console.log('\npreview, seats, revoke');
  const pv = await call(owner, 'GET', `/events/${A.ev}/suppliers/${es}/people/${omarId}/preview`);
  const ptok = new URL(pv.body.url).searchParams.get('p');
  const pme = await pub(A.ev, { preview: ptok }, 'GET', '/vendor/me');
  t('preview shows exactly the crew view', pme.status === 200 && pme.body.preview && pme.body.tasks.length === 1 && !pme.body.payments);
  t('preview writes nothing', (await pub(A.ev, { preview: ptok }, 'POST', '/vendor/checkin', {})).status === 403);
  t('a preview token cannot pose as a session', (await pub(A.ev, { cookie: 'evenclo_supplier=' + ptok }, 'GET', '/vendor/me')).status === 401);
  await call(owner, 'PATCH', `/events/${A.ev}/suppliers/${es}`, { seat_cap: 3 });
  t('the seat cap holds', (await pub(A.ev, mona, 'POST', '/vendor/team', { email: 'z@niletable.test', role: 'crew' })).status === 409);
  await call(owner, 'PATCH', `/events/${A.ev}/suppliers/${es}/people/${omarId}`, { revoked: true });
  t('revoking ends the session at once', (await pub(A.ev, omar, 'GET', '/vendor/me')).status === 401);

  console.log('\nday of');
  t('check-in role checks people in', (await call(door, 'POST', `/events/${A.ev}/suppliers/${es}/people/${inv.body.person_id}/checkin`, {})).status === 200);
  t('check-in role ticks the checklist', (await call(door, 'POST', `/events/${A.ev}/suppliers/${es}/checklist`, { key: 'load_in' })).status === 200);
  t('…but cannot add tasks', (await call(door, 'POST', `/events/${A.ev}/suppliers/${es}/tasks`, { title: 'x' })).status === 403);
  t('a checklist key must exist', (await call(owner, 'POST', `/events/${A.ev}/suppliers/${es}/checklist`, { key: 'nope' })).status === 400);

  console.log('\nmodules');
  const mod = await call(owner, 'POST', '/supplier-modules', { name: 'Our security', from: 'builtin:security' });
  t('a module is cloned from a default', mod.status === 201 && mod.body.def.tasks.some((x) => x.key === 'permits'));
  const modFields = (await call(owner, 'GET', `/supplier-modules/${mod.body.id}`)).body.fields;
  t('…with its fields as Form Builder rows', modFields.length === 2);
  const def = { ...mod.body.def, tasks: [...mod.body.def.tasks, { title: 'Radio check', offset: -1, owner: 'supervisor' }] };
  const saved = await call(owner, 'PATCH', `/supplier-modules/${mod.body.id}`, { def });
  t('saving bumps the version', saved.body.version === 2);
  t('the other tenant cannot see it', (await call(bOwner, 'GET', `/supplier-modules/${mod.body.id}`)).status === 404);
  const sec = await call(owner, 'POST', `/events/${A.ev}/suppliers`, { name: 'Guard One', type_key: 'security', module: `custom:${mod.body.id}` });
  t('applying it creates its tasks and fields', sec.status === 201 && sec.body.tasks.some((x) => x.title === 'Radio check') && sec.body.fields.length === 2);
  t('…and pins the version', (await pool.query(`SELECT module_ref FROM event_suppliers WHERE id = $1`, [sec.body.supplier.id])).rows[0].module_ref.endsWith('@2'));
  await call(owner, 'PATCH', `/supplier-modules/${mod.body.id}`, { def: { ...def, tasks: [] } });
  t('editing the module later leaves the event alone',
    (await call(owner, 'GET', `/events/${A.ev}/suppliers/${sec.body.supplier.id}`)).body.tasks.some((x) => x.title === 'Radio check'));
  const re = await call(owner, 'POST', `/events/${A.ev}/suppliers/${es}/module`, { module: 'builtin:catering' });
  t('re-applying adds nothing twice', re.body.tasks.length === 13 && re.body.documents.length === 6);

  console.log('\nboard, search, report, cron');
  const board = await call(owner, 'GET', `/events/${A.ev}/suppliers`);
  t('the board lists both vendors with readiness', board.body.suppliers.length === 2 && board.body.suppliers.every((s) => s.readiness));
  t('…flags the vendor at risk', board.body.at_risk.some((s) => s.id === es));
  t('search finds a thread line', (await call(owner, 'GET', `/events/${A.ev}/supplier-search?q=unreadable`)).body.results.length >= 1);
  const csv = await call(owner, 'GET', `/events/${A.ev}/supplier-report.csv`);
  t('the CSV carries the vendors and the category rows', typeof csv.body === 'string' && csv.body.includes('Nile Table Catering') && csv.body.includes('Food and beverage'));
  await pool.query(`UPDATE supplier_tasks SET due_at = now() - interval '2 days' WHERE id = $1`, [tk('run_sheet').id]);
  const c1 = await runSupplierAlerts(pool), c2 = await runSupplierAlerts(pool);
  t('the alert sweep reminds once', c1.overdue >= 1 && c2.overdue === 0, [c1, c2]);
  const audits = (await pool.query(`SELECT count(*)::int n FROM audit_log WHERE event_id = $1 AND action LIKE 'supplier.%'`, [A.ev])).rows[0].n;
  t('vendor-side changes are audited', audits >= 10, audits);
  await pool.query(`UPDATE tenants SET suppliers_enabled = false WHERE id = $1`, [A.tid]);
  t('switching the module off ends vendor sessions', (await pub(A.ev, mona, 'GET', '/vendor/me')).status === 401);
} finally {
  srv.close();
  await pool.query(`DELETE FROM tenants WHERE slug IN ('sup-test-a', 'sup-test-b')`);
  await pool.end();
  console.log(`\n${ok} passed${process.exitCode ? ', some FAILED' : ''}`);
}
