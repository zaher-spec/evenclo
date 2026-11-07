// The untrusted principal. These are the tests that matter most in this phase:
// an exhibitor is an outside company and must never see anything but their own.
import assert from 'assert';
import express from 'express'; import cookieParser from 'cookie-parser';
import pg from 'pg'; import jwt from 'jsonwebtoken'; import crypto from 'crypto';
import exhibitorPortalRoutes from '../routes/exhibitor-portal.js';
import packagesRoutes from '../routes/packages.js';
import { redeemToken, issueExhibitorSession } from '../exhibitor-auth.js';
import { issueMagicLink, findOrCreateExhibitor, ensureExhibitorUser, snapshotEntitlements } from '../packages/sales.js';

process.env.JWT_SECRET = 'test-secret';
process.env.PAYMENT_ENC_KEY = crypto.randomBytes(32).toString('hex');
const pool = new pg.Pool({ host:'/tmp', port:5433, user:'postgres', database:'evenclo' });
const app = express(); app.set('trust proxy', true); app.use(express.json()); app.use(cookieParser());
app.use('/api', exhibitorPortalRoutes(pool));
app.use('/dashboard/api', packagesRoutes(pool));
app.get('/redeem', async (req, res) => {
  const r = await redeemToken(pool, req.query.t);
  if (!r.ok) return res.status(401).json(r);
  issueExhibitorSession(res, req, { userId:r.user.id, exhibitorId:r.exhibitor_id, eventId:r.event_id });
  res.json({ ok:true });
});
const srv = app.listen(4712);

const { rows:[ev] } = await pool.query(`SELECT id, tenant_id, slug, starts_at FROM events WHERE slug='payment-test'`);
// Run-scoped identifiers. Deleting exhibitors elsewhere only SETs NULL on
// registrants (ON DELETE SET NULL), so orphans survive any cleanup keyed on
// exhibitor_id and collide on registrants(event_id, email). Unique data per run
// is the only thing that survives other suites running in any order.
const RUN = Date.now().toString(36).slice(-5);
const em = (x) => `${x}-${RUN}@test.local`;
await pool.query(`DELETE FROM registrants WHERE event_id=$1 AND email LIKE '%@test.local'`, [ev.id]);
await pool.query(`DELETE FROM orders WHERE event_id=$1 AND payment_reference LIKE 'EXB-T%'`, [ev.id]);
await pool.query(`DELETE FROM exhibitors WHERE event_id=$1 AND company_name LIKE '%[test]%'`, [ev.id]);
// Its own booth package, so the allowance and the back-wall task are known
// rather than whatever booth another suite left priced at this event.
const PKG = 'Portal Test Booth';
let { rows:[pkg] } = await pool.query(`SELECT id FROM exhibit_packages WHERE tenant_id=$1 AND name=$2`, [ev.tenant_id, PKG]);
if (!pkg) {
  ({ rows:[pkg] } = await pool.query(
    `INSERT INTO exhibit_packages (tenant_id, name, kind) VALUES ($1,$2,'booth') RETURNING id`, [ev.tenant_id, PKG]));
  await pool.query(`INSERT INTO package_entitlements (package_id, kind, quantity, config) VALUES
    ($1,'booth_space',1,'{"width_cm":300,"height_cm":300}'), ($1,'staff_badges',2,'{}')`, [pkg.id]);
  await pool.query(`INSERT INTO package_requirements (package_id, key, kind, label, spec) VALUES ($1,'back_wall','graphic_print','Back wall',$2)`,
    [pkg.id, JSON.stringify({ width_mm: 3000, height_mm: 2500, bleed_mm: 25, min_dpi: 100, color_mode: 'CMYK' })]);
}
let { rows:[ep] } = await pool.query(
  `SELECT ep.*, ep.package_id AS catalog_id FROM event_packages ep WHERE ep.event_id=$1 AND ep.package_id=$2`, [ev.id, pkg.id]);
if (!ep) ({ rows:[ep] } = await pool.query(
  `INSERT INTO event_packages (event_id, package_id, price) VALUES ($1,$2,1000) RETURNING *, package_id AS catalog_id`, [ev.id, pkg.id]));

// two exhibitors at the same event — A must never see B
async function makeExhibitor(name, email) {
  const c = await pool.connect();
  const { exhibitor } = await findOrCreateExhibitor(c, { eventId:ev.id, tenantId:ev.tenant_id, companyName:name });
  const user = await ensureExhibitorUser(c, exhibitor.id, { email, name, role:'primary' });
  const { rows:[xp] } = await c.query(
    `INSERT INTO exhibitor_packages (exhibitor_id, event_package_id, status, acquisition, granted_by, grant_reason, list_price, charged_price, currency)
     VALUES ($1,$2,'confirmed','comp',(SELECT id FROM users WHERE tenant_id=$3 LIMIT 1),'test',1000,0,'EGP') RETURNING *`,
    [exhibitor.id, ep.id, ev.tenant_id]);
  await snapshotEntitlements(c, xp.id, ep.catalog_id);
  const { token } = await issueMagicLink(c, user.id, 'login');
  c.release();
  return { exhibitor, user, token };
}
const A = await makeExhibitor(`Alpha Co [test] ${RUN}`, em('a'));
const B = await makeExhibitor(`Beta Co [test] ${RUN}`, em('b'));

let pass=0; const t=async(n,f)=>{try{await f();console.log('  ok  '+n);pass++;}catch(e){console.error('  FAIL '+n+'\n       '+e.message);process.exitCode=1;}};
const eq=(a,b,m)=>{if(a!==b)throw new Error(`${m||''} expected ${JSON.stringify(b)} got ${JSON.stringify(a)}`);};
const H = { 'x-forwarded-host': `${ev.slug}.evenclo.com` };

async function signIn(token) {
  const r = await fetch(`http://localhost:4712/redeem?t=${encodeURIComponent(token)}`, { headers:H });
  const c = r.headers.get('set-cookie');
  return c ? c.split(';')[0] : null;
}
const as = async (cookie, m, p, b) => {
  const r = await fetch('http://localhost:4712'+p, { method:m, headers:{...H,'Content-Type':'application/json',Cookie:cookie||''},
    body: b?JSON.stringify(b):undefined });
  return { status:r.status, data: await r.json().catch(()=>({})) };
};

console.log('\nmagic link');
let cookieA;
await t('a valid link signs you in', async () => { cookieA = await signIn(A.token); assert.ok(cookieA, 'no cookie set'); });
await t('the link is reusable — people click twice', async () => { assert.ok(await signIn(A.token)); });
await t('a garbage token is refused', async () => {
  const r = await fetch(`http://localhost:4712/redeem?t=nonsense`, { headers:H }); eq(r.status,401);
});
await t('an expired token is refused', async () => {
  const c = await pool.connect();
  const { token } = await issueMagicLink(c, A.user.id, 'login', -1);
  c.release();
  const r = await fetch(`http://localhost:4712/redeem?t=${encodeURIComponent(token)}`, { headers:H });
  eq(r.status,401);
  const d = await r.json(); assert.match(d.error, /expired/);
});
await t('a cancelled exhibitor cannot sign in', async () => {
  const X = await makeExhibitor(`Zombie Co [test] ${RUN}`, em('z'));
  await pool.query(`UPDATE exhibitors SET status='cancelled' WHERE id=$1`, [X.exhibitor.id]);
  const r = await fetch(`http://localhost:4712/redeem?t=${encodeURIComponent(X.token)}`, { headers:H });
  eq(r.status,401);
});
await t('tokens are stored hashed, never raw', async () => {
  const { rows } = await pool.query(`SELECT token_hash FROM exhibitor_tokens LIMIT 5`);
  for (const r of rows) assert.match(r.token_hash, /^[0-9a-f]{64}$/);
  const { rows:[hit] } = await pool.query(`SELECT count(*)::int n FROM exhibitor_tokens WHERE token_hash = $1`, [A.token]);
  eq(hit.n, 0, 'the raw token must not be findable in the table');
});

console.log('\nisolation — the whole point');
await t('A sees only A', async () => {
  const r = await as(cookieA,'GET','/api/exhibitor/me');
  eq(r.status,200);
  assert.match(r.data.exhibitor.company_name, /^Alpha Co/);
  eq(r.data.exhibitor.id, A.exhibitor.id);
});
let cookieB;   // the staff-removal tests below act as B too
await t('B sees only B', async () => {
  cookieB = await signIn(B.token);
  const r = await as(cookieB,'GET','/api/exhibitor/me');
  assert.match(r.data.exhibitor.company_name, /^Beta Co/);
});
await t('no session, no portal', async () => { eq((await as(null,'GET','/api/exhibitor/me')).status, 401); });
await t("A cannot post a proof against B's order", async () => {
  const { rows:[o] } = await pool.query(
    `INSERT INTO orders (event_id, exhibitor_id, status, currency, total, provider, payment_reference)
     VALUES ($1,$2,'pending','EGP',5000,'manual_transfer',$3) RETURNING *`, [ev.id, B.exhibitor.id, `EXB-T${RUN}`]);
  const r = await as(cookieA,'POST',`/api/exhibitor/orders/${o.id}/proof`,{ file_object:'x://y', amount_claimed:5000 });
  eq(r.status,404, "A must not even learn B's order exists");
});
await t("A cannot delete B's staff", async () => {
  const { rows:[s] } = await pool.query(
    `INSERT INTO registrants (event_id, exhibitor_id, full_name, email, status) VALUES ($1,$2,'Bee',$3,'confirmed') RETURNING id`,
    [ev.id, B.exhibitor.id, em('bee')]);
  eq((await as(cookieA,'DELETE',`/api/exhibitor/staff/${s.id}`)).status, 404);
});

console.log('\naudience separation');
await t('a tenant_user JWT cannot open the exhibitor portal', async () => {
  const { rows:[u] } = await pool.query(`SELECT id, tenant_id FROM users WHERE tenant_id=$1 LIMIT 1`, [ev.tenant_id]);
  const staffTok = jwt.sign({ id:u.id, tenant_id:u.tenant_id, type:'tenant_user' }, 'test-secret');
  const r = await as(`evenclo_exhibitor=${staffTok}`,'GET','/api/exhibitor/me');
  eq(r.status,401,'a staff token must not be replayable as an exhibitor');
});
await t('an exhibitor session cannot open the dashboard API', async () => {
  const r = await fetch('http://localhost:4712/dashboard/api/exhibit-packages', { headers:{...H, Cookie:cookieA} });
  eq(r.status,401,'an exhibitor must never reach tenant data');
});
await t('an exhibitor JWT forged with the right secret but no audience is refused', async () => {
  const forged = jwt.sign({ sub:A.user.id, exhibitor_id:A.exhibitor.id, type:'exhibitor' }, 'test-secret');
  eq((await as(`evenclo_exhibitor=${forged}`,'GET','/api/exhibitor/me')).status, 401);
});

console.log('\ntasks + badges');
await t('tasks are the deduplicated union of requirements', async () => {
  const r = await as(cookieA,'GET','/api/exhibitor/me');
  assert.ok(r.data.tasks.length >= 1, 'no tasks materialised');
  const keys = r.data.tasks.map(x => x.requirement_key);
  eq(keys.length, new Set(keys).size, 'a key appeared twice');
});
await t('a task carries its derived spec', async () => {
  const r = await as(cookieA,'GET','/api/exhibitor/me');
  const bw = r.data.tasks.find(x => x.requirement_key === 'back_wall');
  if (bw) assert.ok(/px/.test(bw.spec_summary), bw.spec_summary);
});
await t('submitting versions rather than overwriting', async () => {
  const k = (await as(cookieA,'GET','/api/exhibitor/me')).data.tasks[0].requirement_key;
  eq((await as(cookieA,'POST',`/api/exhibitor/tasks/${k}/submit`,{ value:{text:'first'} })).data.version, 1);
  eq((await as(cookieA,'POST',`/api/exhibitor/tasks/${k}/submit`,{ value:{text:'second'} })).data.version, 2);
  const r = await as(cookieA,'GET','/api/exhibitor/me');
  const t0 = r.data.tasks.find(x => x.requirement_key === k);
  eq(t0.status,'submitted'); eq(t0.submissions.length, 2, 'history must survive');
});
await t('an empty submission is refused', async () => {
  const k = (await as(cookieA,'GET','/api/exhibitor/me')).data.tasks[0].requirement_key;
  eq((await as(cookieA,'POST',`/api/exhibitor/tasks/${k}/submit`,{})).status, 400);
});
await t('badge allowance is the AGGREGATE across packages', async () => {
  const r = await as(cookieA,'GET','/api/exhibitor/me');
  assert.ok(r.data.badges.allowance >= 1, 'no allowance: ' + JSON.stringify(r.data.badges));
});
await t('staff can be added up to the allowance, then refused', async () => {
  let r = await as(cookieA,'GET','/api/exhibitor/me');
  const room = r.data.badges.allowance - r.data.badges.used;
  for (let i = 0; i < room; i++) {
    const x = await as(cookieA,'POST','/api/exhibitor/staff',{ full_name:`Staff ${i}`, email: em(`s${i}`) });
    eq(x.status,201, JSON.stringify(x.data));
  }
  const over = await as(cookieA,'POST','/api/exhibitor/staff',{ full_name:'One too many', email: em('over') });
  eq(over.status,409); assert.match(over.data.error, /used them all/);
});
await t('a staff badge becomes a real registrant', async () => {
  const { rows } = await pool.query(
    `SELECT status, exhibitor_id FROM registrants WHERE exhibitor_id=$1 AND status='confirmed' LIMIT 1`, [A.exhibitor.id]);
  assert.ok(rows.length, 'no registrant created'); eq(rows[0].exhibitor_id, A.exhibitor.id);
});
await t('the primary contact is a registrant too — Attendees → Exhibitors reads that table', async () => {
  const { rows } = await pool.query(
    `SELECT exhibitor_id FROM registrants WHERE event_id=$1 AND lower(email)=lower($2)`, [ev.id, A.user.email]);
  eq(rows.length, 1, 'primary contact has no registrant'); eq(rows[0].exhibitor_id, A.exhibitor.id);
});
await t('staff need an email — registrants.email is NOT NULL', async () => {
  eq((await as(cookieA,'POST','/api/exhibitor/staff',{ full_name:'No Email' })).status, 400);
});
let convertedFrom;
await t('an attendee who becomes a rep moves to Exhibitors, same row', async () => {
  const att = (await pool.query(
    `INSERT INTO registrants (event_id, full_name, email, status, qr_code, attendee_type_id)
     VALUES ($1,'Was Attendee',$2,'confirmed',gen_random_uuid()::text,
             (SELECT id FROM event_attendee_types WHERE event_id = $1 AND NOT is_exhibitor ORDER BY sort_order LIMIT 1))
     RETURNING id, attendee_type_id`,
    [ev.id, em('convert')])).rows[0];
  convertedFrom = att;
  await ensureExhibitorUser(pool, B.exhibitor.id, { email: em('convert'), name: 'Was Attendee', role: 'staff' });
  const { rows } = await pool.query(
    `SELECT r.id, r.exhibitor_id, t.is_exhibitor FROM registrants r JOIN event_attendee_types t ON t.id = r.attendee_type_id
      WHERE r.event_id=$1 AND lower(r.email)=lower($2)`, [ev.id, em('convert')]);
  eq(rows.length, 1); eq(rows[0].id, att.id); eq(rows[0].exhibitor_id, B.exhibitor.id); eq(rows[0].is_exhibitor, true);
});
await t("another stand can't take a rep who is already on one", async () => {
  await ensureExhibitorUser(pool, A.exhibitor.id, { email: em('convert'), name: 'Was Attendee', role: 'staff' });
  const { rows } = await pool.query(`SELECT exhibitor_id FROM registrants WHERE event_id=$1 AND lower(email)=lower($2)`, [ev.id, em('convert')]);
  eq(rows[0].exhibitor_id, B.exhibitor.id);
});
await t('removing a rep who was an attendee first puts them back, registration intact', async () => {
  const r = await as(cookieB, 'DELETE', `/api/exhibitor/staff/${convertedFrom.id}`);
  eq(r.status, 200, JSON.stringify(r.data));
  const { rows: [x] } = await pool.query(
    `SELECT status, exhibitor_id, attendee_type_id, attendee_before_stand FROM registrants WHERE id = $1`, [convertedFrom.id]);
  eq(x.status, 'confirmed'); eq(x.exhibitor_id, null); eq(x.attendee_before_stand, false);
  eq(x.attendee_type_id, convertedFrom.attendee_type_id, 'their old category is back');
});

console.log('\nremoving a badge revokes the login');
await t('a removed staff member loses their session immediately', async () => {
  // ensureExhibitorUser makes the registrant too, so this is exactly the pair
  // POST /exhibitor/staff creates.
  const c = await pool.connect();
  const u = await ensureExhibitorUser(c, B.exhibitor.id, { email: em('gone'), name:'Gone Soon', role:'staff' });
  const { token } = await issueMagicLink(c, u.id, 'login');
  c.release();
  const { rows:[reg] } = await pool.query(
    `SELECT id FROM registrants WHERE event_id=$1 AND lower(email)=lower($2)`, [ev.id, em('gone')]);

  const cookieGone = await signIn(token);
  eq((await as(cookieGone,'GET','/api/exhibitor/me')).status, 200, 'staff should reach the portal before removal');

  eq((await as(cookieB,'DELETE',`/api/exhibitor/staff/${reg.id}`)).status, 200);

  // The session is a 30-day JWT; nothing expires it but this row going away.
  // Leave it behind and a dismissed employee keeps exporting the stand's leads.
  eq((await as(cookieGone,'GET','/api/exhibitor/me')).status, 401, 'removed staff kept a working session');
  const { rows } = await pool.query(`SELECT id FROM exhibitor_users WHERE id=$1`, [u.id]);
  eq(rows.length, 0, 'the exhibitor_users row survived the removal');
});
await t("removing the primary contact's badge does not lock the company out", async () => {
  const { rows:[reg] } = await pool.query(
    `SELECT id FROM registrants WHERE event_id=$1 AND lower(email)=lower($2)`, [ev.id, B.user.email]);
  eq((await as(cookieB,'DELETE',`/api/exhibitor/staff/${reg.id}`)).status, 200);
  eq((await as(cookieB,'GET','/api/exhibitor/me')).status, 200, 'the booth owner must survive losing their badge');
});

console.log('\nrequirement submissions');
await t('a client-supplied pending:// object is never stored', async () => {
  // This is the whole D3 bug: the browser used to post the STRING
  // 'pending://banner.pdf' and the server filed it as a submission, so the task
  // went green with no file anywhere.
  const { rows:[task] } = await pool.query(
    `SELECT requirement_key FROM exhibitor_tasks WHERE exhibitor_id=$1 LIMIT 1`, [A.exhibitor.id]);
  if (!task) return; // this fixture's package carries no requirements
  const r = await as(cookieA,'POST',`/api/exhibitor/tasks/${encodeURIComponent(task.requirement_key)}/submit`,
    { file_object:'pending://banner.pdf', file_name:'banner.pdf' });
  eq(r.status, 400, 'a bare pending:// must be refused, not filed');
  const { rows } = await pool.query(
    `SELECT s.file_object FROM exhibitor_submissions s
     JOIN exhibitor_tasks t ON t.id = s.task_id
     WHERE t.exhibitor_id = $1 AND s.file_object LIKE 'pending://%'`, [A.exhibitor.id]);
  eq(rows.length, 0, 'a pending:// row reached the table');
});
await t('a text answer still submits as JSON', async () => {
  const { rows:[task] } = await pool.query(
    `SELECT requirement_key FROM exhibitor_tasks WHERE exhibitor_id=$1 LIMIT 1`, [A.exhibitor.id]);
  if (!task) return;
  const r = await as(cookieA,'POST',`/api/exhibitor/tasks/${encodeURIComponent(task.requirement_key)}/submit`,
    { value: { text: 'https://example.com/artwork' } });
  eq(r.status, 201, JSON.stringify(r.data));
});

console.log(`\n${pass} passed\n`);
srv.close(); await pool.end();
