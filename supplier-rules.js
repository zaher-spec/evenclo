// supplier-rules.js
// Vendor management's rules (docs/ARCHITECTURE.md "Vendors"), pure: no pool,
// no DOM, no imports. The routes and the tests both call these, so the portal,
// the dashboard and the cron cannot disagree about what a state means.

export const PERSON_ROLES = ['admin', 'finance', 'supervisor', 'crew'];
export const TASK_OWNERS = ['organizer', ...PERSON_ROLES];
export const TASK_STATUSES = ['assigned', 'accepted', 'working', 'blocked', 'done', 'rejected'];
export const PROOFS = ['none', 'file', 'photo'];
export const REQUEST_KINDS = ['change', 'extra_cost', 'extension', 'information', 'issue'];
export const REQUEST_STATUSES = ['open', 'approved', 'rejected', 'needs_info'];
export const PAY_STATUSES = ['requested', 'approved', 'scheduled', 'paid', 'confirmed', 'disputed', 'rejected'];
export const SETTLED = ['paid', 'confirmed'];
export const DEFAULT_SEAT_CAP = 10;          // shortcut: plan's open decision, change per vendor on the dashboard
export const ACCEPT_WINDOW_H = 48;           // an assigned task not accepted after this alerts the organizer

// What each vendor role may see in the portal.
export const ROLE_SEES = {
  admin:      { tasks: 'all', payments: true, team: true },
  finance:    { tasks: 'none', payments: true, team: false },
  supervisor: { tasks: 'assigned', payments: false, team: false },
  crew:       { tasks: 'own', payments: false, team: false },
};

// The tasks a person sees: admin all; supervisor theirs plus unassigned work
// owned by supervisors; crew only theirs; finance none.
export function visibleTask(task, person) {
  const sees = ROLE_SEES[person.role]?.tasks;
  if (sees === 'all') return true;
  if (sees === 'assigned') return task.assignee_id === person.id || (!task.assignee_id && task.owner === 'supervisor');
  if (sees === 'own') return task.assignee_id === person.id;
  return false;
}

const VENDOR_MOVES = {
  assigned: ['accepted', 'rejected'],
  accepted: ['working', 'blocked', 'done'],
  working:  ['blocked', 'done'],
  blocked:  ['working', 'done'],
  rejected: ['accepted'],
  done:     [],
};

// A vendor's move on a task, or the reason it is refused.
export function vendorTaskMove(task, to, { dependency = null, proofCount = 0 } = {}) {
  if (task.owner === 'organizer') return 'The organizer completes this one';
  if (task.signed_off_at) return 'This task is already signed off';
  if (!(VENDOR_MOVES[task.status] || []).includes(to)) return `A task that is ${task.status} cannot become ${to}`;
  if ((to === 'working' || to === 'done') && dependency && !taskComplete(dependency)) return `Waiting on "${dependency.title}"`;
  if (to === 'done' && task.proof !== 'none' && proofCount < 1) return task.proof === 'photo' ? 'Add a photo as proof first' : 'Attach a file as proof first';
  return null;
}

export const taskComplete = (t) => !!t.signed_off_at || (t.owner === 'organizer' && t.status === 'done');

// Organizer actions: sign off a done task (or complete their own), or send it back.
export function organizerTaskMove(task, action) {
  if (action === 'sign_off') {
    if (task.signed_off_at) return 'Already signed off';
    if (task.owner !== 'organizer' && task.status !== 'done') return 'The vendor has not marked this done yet';
    return null;
  }
  if (action === 'return') {
    if (task.owner === 'organizer') return 'Nothing to send back on your own task';
    if (task.status !== 'done' && !task.signed_off_at) return 'Only a done task can be sent back';
    return null;
  }
  return 'Unknown action';
}

const PAY_MOVES = {
  organizer: { requested: ['approved', 'rejected', 'disputed'], approved: ['scheduled', 'paid'], scheduled: ['paid'],
               disputed: ['approved', 'rejected', 'paid'] },
  vendor:    { paid: ['confirmed', 'disputed'] },
};
export function paymentMove(p, to, actor) {
  if (!(PAY_MOVES[actor]?.[p.status] || []).includes(to)) return `A payment that is ${p.status} cannot become ${to}`;
  return null;
}

// Above the event's limit, only owner/admin approves; finance approves up to it.
export function mayApprove(role, amount, limit) {
  if (role === 'owner' || role === 'admin') return true;
  if (role !== 'finance') return false;
  return limit == null || Number(amount) <= Number(limit);
}

export const withVat = (amount, vat) => Math.round(Number(amount) * (1 + Number(vat || 0) / 100) * 100) / 100;

// A milestone is open for a payment request once the task it follows is complete.
export function milestoneOpen(m, tasksByKey) {
  if (!m.after) return true;
  const t = tasksByKey[m.after];
  return !t || taskComplete(t);
}

export function milestoneAmount(m, contracted) {
  return contracted ? Math.round(Number(contracted) * Number(m.pct || 0)) / 100 : null;
}

// What an approved request changes: contract value, and a task's due date.
export function requestEffects(r) {
  const out = { contractDelta: 0, dueAt: null };
  if ((r.kind === 'change' || r.kind === 'extra_cost') && r.amount) out.contractDelta = Number(r.amount);
  if (r.kind === 'extension' && r.new_due_at && r.task_id) out.dueAt = r.new_due_at;
  return out;
}

export function dueFrom(eventStart, offsetDays) {
  if (!eventStart || offsetDays == null || !Number.isFinite(Number(offsetDays))) return null;
  return new Date(new Date(eventStart).getTime() + Number(offsetDays) * 86400000).toISOString();
}

const DAY = 86400000;

// Readiness of one vendor on one event: a 0-100 score, the module's rules with
// a pass each, risk flags, and red/amber/green.
//   input: { tasks, documents, payments, people, requests, fields, values, rules, milestones, eventStart, now }
export function readiness({ tasks = [], documents = [], payments = [], people = [], requests = [], fields = [], values = {},
  rules = [], milestones = [], eventStart = null, now = new Date() }) {
  const t = +new Date(now), start = eventStart ? +new Date(eventStart) : null;
  const byKey = Object.fromEntries(tasks.filter((x) => x.task_key).map((x) => [x.task_key, x]));
  const reqDocs = documents.filter((d) => d.required);
  const docValid = (d) => d.status === 'approved' && (!d.expires || !d.expires_at || !start || +new Date(d.expires_at) >= start);
  const settled = (key) => payments.some((p) => p.milestone_key === key && SETTLED.includes(p.status));
  const fieldByKey = Object.fromEntries(fields.filter((f) => f.field_key).map((f) => [f.field_key, f]));
  const hasValue = (f) => f && values[f.id] != null && String(values[f.id]).trim() !== '';
  const activePeople = people.filter((p) => !p.revoked_at);

  const ratio = (a, b) => (b ? a / b : null);
  const parts = [
    [40, ratio(tasks.filter(taskComplete).length, tasks.length)],
    [25, ratio(reqDocs.filter(docValid).length, reqDocs.length)],
    [20, ratio(tasks.filter((x) => x.owner === 'organizer' || !['assigned', 'rejected'].includes(x.status)).length, tasks.length)],
  ];
  const openMs = milestones.filter((m) => milestoneOpen(m, byKey));
  parts.push([15, ratio(openMs.filter((m) => settled(m.key)).length, openMs.length)]);
  const live = parts.filter(([, v]) => v != null);
  const w = live.reduce((s, [k]) => s + k, 0);
  const score = w ? Math.round(live.reduce((s, [k, v]) => s + k * v, 0) / w * 100) : 0;

  const checked = rules.map((r) => {
    let ok = false;
    if (r.kind === 'docs_valid') ok = reqDocs.every(docValid);
    else if (r.kind === 'task') ok = !!byKey[r.key] && taskComplete(byKey[r.key]);
    else if (r.kind === 'paid') ok = settled(r.key);
    else if (r.kind === 'field') ok = hasValue(fieldByKey[r.key]);
    else if (r.kind === 'team') ok = activePeople.filter((p) => p.role === 'crew' || p.role === 'supervisor').length > 0;
    return { label: r.label, ok };
  });

  const flags = [];
  const late = tasks.filter((x) => x.due_at && +new Date(x.due_at) < t && !taskComplete(x) && x.status !== 'done');
  if (late.length) flags.push({ key: 'late', label: `${late.length} late task${late.length > 1 ? 's' : ''}`, severe: true });
  const notAccepted = tasks.filter((x) => x.owner !== 'organizer' && x.status === 'assigned' && t - +new Date(x.created_at) > ACCEPT_WINDOW_H * 3600000);
  if (notAccepted.length) flags.push({ key: 'not_accepted', label: `${notAccepted.length} not accepted` });
  const missing = reqDocs.filter((d) => d.status !== 'approved');
  if (missing.length) flags.push({ key: 'missing_docs', label: `${missing.length} document${missing.length > 1 ? 's' : ''} missing` });
  const expired = reqDocs.filter((d) => d.status === 'approved' && !docValid(d));
  if (expired.length) flags.push({ key: 'expired_doc', label: 'A document expires before the event', severe: true });
  const deposit = milestones.find((m) => !m.after);
  if (deposit && !settled(deposit.key) && start && start - t < 30 * DAY) flags.push({ key: 'unpaid_deposit', label: 'Deposit unpaid' });
  if (requests.some((r) => r.kind === 'issue' && r.severity === 'high' && (r.status === 'open' || r.status === 'needs_info'))) {
    flags.push({ key: 'open_issue', label: 'Open high-severity issue', severe: true });
  }
  if (activePeople.length <= 1) flags.push({ key: 'single_contact', label: activePeople.length ? 'One contact only' : 'No contact yet' });

  const severe = flags.some((f) => f.severe);
  const color = severe || score < 50 ? 'red' : (checked.every((r) => r.ok) && !flags.length && score >= 85 ? 'green' : 'amber');
  return { score, color, rules: checked, flags };
}
