// scripts/test-supplier-rules.mjs
// supplier-rules.js and supplier-modules.js: task and payment flows, approval
// limits, milestones, readiness, the default modules. No database.
//   node scripts/test-supplier-rules.mjs
import assert from 'node:assert/strict';
import { vendorTaskMove, organizerTaskMove, paymentMove, mayApprove, withVat, milestoneOpen, milestoneAmount,
  requestEffects, dueFrom, readiness, visibleTask, taskComplete } from '../supplier-rules.js';
import { TYPES, GROUPS, builtinModule, normalizeModule } from '../supplier-modules.js';

let n = 0;
const t = (name, fn) => { fn(); n++; };

t('a vendor accepts, works and completes; proof is required when asked', () => {
  const tk = { status: 'assigned', owner: 'admin', proof: 'file' };
  assert.equal(vendorTaskMove(tk, 'accepted'), null);
  assert.match(vendorTaskMove(tk, 'done'), /cannot become done/);
  assert.match(vendorTaskMove({ ...tk, status: 'working' }, 'done'), /Attach a file/);
  assert.equal(vendorTaskMove({ ...tk, status: 'working' }, 'done', { proofCount: 1 }), null);
  assert.match(vendorTaskMove({ ...tk, owner: 'organizer' }, 'accepted'), /organizer completes/);
  assert.match(vendorTaskMove({ ...tk, status: 'done', signed_off_at: 'x' }, 'working'), /signed off/);
});
t('a dependency blocks work until it is complete', () => {
  const tk = { status: 'accepted', owner: 'admin', proof: 'none' };
  assert.match(vendorTaskMove(tk, 'working', { dependency: { title: 'Approve menu', owner: 'organizer', status: 'assigned' } }), /Waiting on "Approve menu"/);
  assert.equal(vendorTaskMove(tk, 'working', { dependency: { owner: 'organizer', status: 'done' } }), null);
  assert.equal(vendorTaskMove(tk, 'working', { dependency: { owner: 'admin', status: 'done', signed_off_at: 'x' } }), null);
});
t('the organizer signs off done work, completes their own, sends back', () => {
  assert.match(organizerTaskMove({ status: 'working', owner: 'admin' }, 'sign_off'), /not marked this done/);
  assert.equal(organizerTaskMove({ status: 'done', owner: 'admin' }, 'sign_off'), null);
  assert.equal(organizerTaskMove({ status: 'assigned', owner: 'organizer' }, 'sign_off'), null);
  assert.equal(organizerTaskMove({ status: 'done', owner: 'admin' }, 'return'), null);
  assert.ok(taskComplete({ owner: 'organizer', status: 'done' }) && !taskComplete({ owner: 'admin', status: 'done' }));
});
t('payment states move only the way each side may move them', () => {
  assert.equal(paymentMove({ status: 'requested' }, 'approved', 'organizer'), null);
  assert.ok(paymentMove({ status: 'requested' }, 'confirmed', 'vendor'));
  assert.equal(paymentMove({ status: 'paid' }, 'confirmed', 'vendor'), null);
  assert.equal(paymentMove({ status: 'paid' }, 'disputed', 'vendor'), null);
  assert.ok(paymentMove({ status: 'paid' }, 'approved', 'organizer'));
});
t('finance approves up to the limit; owner and admin above it; nobody else', () => {
  assert.ok(mayApprove('finance', 5000, 10000) && !mayApprove('finance', 10001, 10000) && mayApprove('finance', 1e9, null));
  assert.ok(mayApprove('admin', 1e9, 10) && !mayApprove('viewer', 1, null));
  assert.equal(withVat(1000, 14), 1140);
});
t('milestones open after their task; amounts from the contract', () => {
  const tasks = { lock_headcount: { owner: 'organizer', status: 'assigned' } };
  assert.ok(milestoneOpen({ after: null }, tasks) && !milestoneOpen({ after: 'lock_headcount' }, tasks));
  assert.ok(milestoneOpen({ after: 'lock_headcount' }, { lock_headcount: { owner: 'organizer', status: 'done' } }));
  assert.equal(milestoneAmount({ pct: 30 }, 100000), 30000);
  assert.equal(milestoneAmount({ pct: 30 }, null), null);
});
t('an approved change moves the contract; an extension moves the task', () => {
  assert.deepEqual(requestEffects({ kind: 'extra_cost', amount: '2500' }), { contractDelta: 2500, dueAt: null });
  assert.deepEqual(requestEffects({ kind: 'extension', task_id: 'x', new_due_at: '2026-12-01' }), { contractDelta: 0, dueAt: '2026-12-01' });
  assert.deepEqual(requestEffects({ kind: 'information' }), { contractDelta: 0, dueAt: null });
});
t('due dates are offsets from the event start', () => {
  assert.equal(dueFrom('2026-12-10T09:00:00Z', -7), '2026-12-03T09:00:00.000Z');
  assert.equal(dueFrom(null, -7), null);
});
t('each role sees its own slice of the tasks', () => {
  const me = { id: 'p1' }, mine = { assignee_id: 'p1' }, sup = { owner: 'supervisor' }, other = { assignee_id: 'p2' };
  assert.ok(visibleTask(other, { ...me, role: 'admin' }));
  assert.ok(visibleTask(sup, { ...me, role: 'supervisor' }) && !visibleTask(other, { ...me, role: 'supervisor' }));
  assert.ok(visibleTask(mine, { ...me, role: 'crew' }) && !visibleTask(sup, { ...me, role: 'crew' }));
  assert.ok(!visibleTask(mine, { ...me, role: 'finance' }));
});
t('readiness: green only when every rule passes and nothing is flagged', () => {
  const now = '2026-12-01T00:00:00Z', eventStart = '2026-12-10T00:00:00Z';
  const base = {
    now, eventStart,
    tasks: [{ task_key: 'ack', owner: 'admin', status: 'done', signed_off_at: 'x', created_at: now }],
    documents: [{ required: true, status: 'approved', expires: true, expires_at: '2027-01-01' }],
    payments: [{ milestone_key: 'deposit', status: 'confirmed' }],
    people: [{ role: 'admin' }, { role: 'crew' }],
    milestones: [{ key: 'deposit', after: null }],
    rules: [{ kind: 'docs_valid', label: 'Docs' }, { kind: 'task', key: 'ack', label: 'Ack' }, { kind: 'paid', key: 'deposit', label: 'Deposit' }, { kind: 'team', label: 'Team' }],
  };
  const g = readiness(base);
  assert.equal(g.color, 'green'); assert.equal(g.score, 100); assert.deepEqual(g.flags, []);
  const expired = readiness({ ...base, documents: [{ required: true, status: 'approved', expires: true, expires_at: '2026-12-05' }] });
  assert.equal(expired.color, 'red'); assert.ok(expired.flags.some((f) => f.key === 'expired_doc'));
  const late = readiness({ ...base, tasks: [...base.tasks, { owner: 'admin', status: 'working', due_at: '2026-11-20', created_at: now }] });
  assert.equal(late.color, 'red'); assert.ok(late.flags.some((f) => f.key === 'late'));
  const unpaid = readiness({ ...base, payments: [] });
  assert.equal(unpaid.color, 'amber'); assert.ok(unpaid.flags.some((f) => f.key === 'unpaid_deposit'));
  const alone = readiness({ ...base, people: [{ role: 'admin' }] });
  assert.ok(alone.flags.some((f) => f.key === 'single_contact') && !alone.rules.find((r) => r.label === 'Team').ok);
  const issue = readiness({ ...base, requests: [{ kind: 'issue', severity: 'high', status: 'open' }] });
  assert.equal(issue.color, 'red');
  const revoked = readiness({ ...base, people: [{ role: 'admin' }, { role: 'crew', revoked_at: 'x' }] });
  assert.ok(revoked.flags.some((f) => f.key === 'single_contact'));
});
t('38 default types, each with a module whose references resolve', () => {
  assert.equal(Object.keys(TYPES).length, 38);
  assert.equal(GROUPS.length, 9);
  for (const k of ['staffing', 'event_tech', 'speakers', 'sponsors']) assert.ok(!TYPES[k], k + ' is covered elsewhere');
  for (const k of Object.keys(TYPES)) {
    const m = builtinModule(k), keys = new Set(m.tasks.map((x) => x.key));
    assert.equal(keys.size, m.tasks.length, k + ' task keys are unique');
    for (const x of m.tasks) if (x.depends) assert.ok(keys.has(x.depends), `${k}: ${x.key} depends on ${x.depends}`);
    for (const ms of m.milestones) if (ms.after) assert.ok(keys.has(ms.after), `${k}: milestone after ${ms.after}`);
    for (const r of m.readiness) if (r.kind === 'task') assert.ok(keys.has(r.key), `${k}: readiness ${r.key}`);
    assert.equal(m.milestones.reduce((s, x) => s + x.pct, 0), 100, k + ' milestones add to 100%');
  }
  const c = builtinModule('catering');
  assert.equal(c.tasks.length, 13); assert.ok(c.fields.find((f) => f.key === 'final_headcount'));
  assert.deepEqual(c.milestones.map((x) => x.pct), [30, 40, 30]);
  assert.equal(builtinModule('nope'), null);
});
t('a stored custom module is cleaned, never refused', () => {
  const m = normalizeModule({ tasks: [{ title: 'Deliver chairs', offset: '-3', owner: 'boss', proof: 'video' }],
    milestones: [{ label: 'All', pct: 140 }], readiness: [{ kind: 'magic' }, { kind: 'task', key: 'deliver_chairs', label: 'Chairs' }], junk: 1 });
  assert.deepEqual(m.tasks[0], { key: 'deliver_chairs', title: 'Deliver chairs', offset: -3, owner: 'admin', proof: 'none', depends: null });
  assert.equal(m.milestones[0].pct, 100);
  assert.equal(m.readiness.length, 1);
  assert.equal(m.junk, undefined);
  assert.deepEqual(normalizeModule(null || {}).tasks, []);
});

console.log(`supplier rules: ${n} passed`);
