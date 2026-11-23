// supplier-modules.js
// The default vendor types and their modules (Claude doc "Vendor Management
// Module: Plan", "Vendor module templates" and "Default vendor types"). Data
// plus one normaliser, no imports.
//
// A module is { documents, fields, tasks, deliverables, milestones, readiness,
// checklist, request_types }. Task `offset` is days from the event start
// (negative = before). Applying a module to a supplier on an event snapshots it
// (event_suppliers.module_def), so editing a module never moves a running event.
//
// Left out of the plan's 44 on purpose (the code check in the plan): the People
// group (staffing, registration desk staff, volunteers) is Workforce; event tech
// is evenclo itself; speakers have the speaker portal; sponsors are exhibitors
// and packages. 38 types remain.

export const GROUPS = [
  ['venue', 'Venue and space', [['venue', 'Venue and hotel'], ['rentals', 'Rentals (furniture, tents, staging)'], ['power', 'Power and generators'],
    ['hvac', 'HVAC and cooling'], ['cleaning', 'Cleaning and waste']]],
  ['fnb', 'Food and beverage', [['catering', 'Catering'], ['beverage', 'Coffee and beverage stations'], ['bar', 'Bar services']]],
  ['production', 'Production', [['av', 'AV, sound and lighting'], ['stage', 'Stage and set design'], ['booth_builders', 'Booth and exhibition builders'],
    ['led', 'LED screens and projection'], ['streaming', 'Live streaming and hybrid'], ['wifi', 'Wi-Fi and networking']]],
  ['talent', 'Content and talent', [['entertainment', 'Entertainment, MC and DJ'], ['interpreters', 'Interpreters and translation'],
    ['photo_video', 'Photography and video'], ['media_partners', 'Content and media partners']]],
  ['branding', 'Branding and print', [['printing', 'Printing and signage'], ['branding', 'Branding and merchandise'], ['giveaways', 'Giveaways and gifts'],
    ['floral', 'Floral and decor']]],
  ['logistics', 'Logistics', [['transport', 'Transport and shuttles'], ['freight', 'Freight and customs'], ['storage', 'Storage and warehousing'],
    ['parking', 'Parking and valet'], ['accommodation', 'Accommodation blocks']]],
  ['safety', 'Safety and compliance', [['security', 'Security'], ['medical', 'Medical and first aid'], ['fire_safety', 'Fire safety and permits'],
    ['insurance', 'Insurance'], ['legal', 'Legal and licensing']]],
  ['marketing', 'Marketing and communication', [['pr', 'PR and media'], ['social_ads', 'Social media and ads'], ['design_agency', 'Design agency'],
    ['web_app_dev', 'Website and app developers']]],
  ['other', 'Other', [['accounting', 'Accounting and payment processing'], ['travel_visa', 'Travel agency and visa services']]],
];

export const TYPES = Object.fromEntries(GROUPS.flatMap(([g, gl, list]) => list.map(([k, l]) => [k, { key: k, label: l, group: g, groupLabel: gl }])));
export const GROUP_LABELS = Object.fromEntries(GROUPS.map(([g, gl]) => [g, gl]));

const doc = (key, label, extra = {}) => ({ key, label, required: true, expires: false, ...extra });
const task = (offset, key, title, owner, extra = {}) => ({ offset, key, title, owner, proof: 'none', ...extra });

const CATERING = {
  fields: [
    { key: 'service_style', label: 'Service style', kind: 'select', options: ['Buffet', 'Plated', 'Stations', 'Boxed'] },
    { key: 'meals', label: 'Meals and times', kind: 'text' },
    { key: 'expected_headcount', label: 'Expected headcount', kind: 'number', required: true },
    { key: 'final_headcount', label: 'Final headcount', kind: 'number' },
    { key: 'headcount_lock_date', label: 'Headcount lock date', kind: 'date' },
    { key: 'vegetarian', label: 'Vegetarian meals', kind: 'number' },
    { key: 'vegan', label: 'Vegan meals', kind: 'number' },
    { key: 'halal', label: 'Halal meals', kind: 'number' },
    { key: 'allergens', label: 'Allergens to cover', kind: 'text' },
    { key: 'service_areas', label: 'Service areas', kind: 'text' },
    { key: 'kitchen', label: 'Kitchen and prep space', kind: 'text' },
    { key: 'power_water', label: 'Power and water needs', kind: 'text' },
    { key: 'staff_count', label: 'Staff count', kind: 'number' },
    { key: 'equipment', label: 'Equipment list', kind: 'text' },
  ],
  documents: [
    doc('license_tax', 'Commercial license and tax ID'),
    doc('health_cert', 'Food safety or health certificate', { expires: true }),
    doc('liability', 'Liability insurance', { expires: true }),
    doc('staff_health', 'Staff health cards', { expires: true }),
    doc('contract', 'Signed contract and quote'),
    doc('venue_approval', 'Venue catering approval', { required: false }),
  ],
  tasks: [
    task(-45, 'ack', 'Acknowledge scope and upload documents', 'admin'),
    task(-35, 'menu', 'Submit menu options and pricing', 'admin', { proof: 'file' }),
    task(-28, 'approve_menu', 'Approve menu', 'organizer', { depends: 'menu' }),
    task(-21, 'tasting', 'Hold tasting and log feedback', 'admin', { proof: 'photo', depends: 'approve_menu' }),
    task(-14, 'allergen_plan', 'Submit dietary and allergen plan', 'admin', { proof: 'file' }),
    task(-10, 'staffing', 'Confirm staffing plan and uniforms', 'supervisor'),
    task(-7, 'lock_headcount', 'Lock final headcount (later changes become change requests)', 'organizer'),
    task(-7, 'logistics', 'Submit equipment and logistics plan, including venue access', 'supervisor', { proof: 'file' }),
    task(-3, 'site_check', 'Site visit and kitchen check', 'supervisor', { proof: 'photo' }),
    task(-2, 'run_sheet', 'Submit final run sheet', 'admin', { proof: 'file' }),
    task(-1, 'ready', 'Confirm ingredients and equipment ready', 'admin'),
    task(0, 'service', 'Load-in, setup, service, breakdown', 'crew', { proof: 'photo' }),
    task(2, 'final_invoice', 'Submit final invoice and feedback', 'finance'),
  ],
  deliverables: [
    { label: 'Approved menu', proof: 'file', task: 'menu' },
    { label: 'Tasting report (organizer rating plus photos)', proof: 'photo', task: 'tasting' },
    { label: 'Allergen labels', proof: 'photo', task: 'allergen_plan' },
    { label: 'Run sheet', proof: 'file', task: 'run_sheet' },
    { label: 'Setup photos before service', proof: 'photo', task: 'service' },
    { label: 'Waste and leftovers report', proof: 'file', task: 'final_invoice' },
  ],
  milestones: [
    { key: 'deposit', label: 'On contract signature', pct: 30, after: null },
    { key: 'headcount', label: 'At headcount lock', pct: 40, after: 'lock_headcount' },
    { key: 'final', label: 'After service and sign-off, within 7 days', pct: 30, after: 'service' },
  ],
  readiness: [
    { kind: 'docs_valid', label: 'Documents valid on the event date' },
    { kind: 'task', key: 'approve_menu', label: 'Menu approved' },
    { kind: 'task', key: 'tasting', label: 'Tasting done' },
    { kind: 'task', key: 'lock_headcount', label: 'Headcount locked' },
    { kind: 'task', key: 'allergen_plan', label: 'Allergen plan received' },
    { kind: 'task', key: 'staffing', label: 'Staffing confirmed by name' },
    { kind: 'paid', key: 'deposit', label: 'Deposit paid' },
    { kind: 'task', key: 'site_check', label: 'Site check completed' },
  ],
  checklist: [
    { key: 'checked_in', label: 'Team checked in by name' },
    { key: 'load_in', label: 'Load-in on time' },
    { key: 'temperature', label: 'Food temperature log' },
    { key: 'setup', label: 'Setup complete 60 minutes before service' },
    { key: 'service', label: 'Service started and ended on time' },
    { key: 'breakdown', label: 'Breakdown and cleanup signed off by the organizer' },
  ],
  request_types: [
    { label: 'Headcount change', kind: 'change' }, { label: 'Menu substitution', kind: 'change' },
    { label: 'Extra service or time', kind: 'extra_cost' }, { label: 'Equipment shortage', kind: 'issue' },
    { label: 'Allergen incident', kind: 'issue' }, { label: 'Late delivery', kind: 'issue' },
  ],
};

// What some types need on top of the common module.
const EXTRA = {
  security: { documents: [doc('security_license', 'Security company license', { expires: true }), doc('staff_list', 'Guard list with IDs')],
    tasks: [task(-10, 'deployment', 'Submit staff list and deployment plan', 'admin', { proof: 'file' }), task(-5, 'permits', 'Confirm permits with the authorities', 'admin', { proof: 'file' })],
    readiness: [{ kind: 'task', key: 'deployment', label: 'Staff list received' }, { kind: 'task', key: 'permits', label: 'Permits in hand' }] },
  medical: { documents: [doc('medical_license', 'Medical services license', { expires: true }), doc('staff_certs', 'Paramedic and nurse certificates', { expires: true })] },
  fire_safety: { documents: [doc('civil_defense', 'Civil defense approval', { expires: true })],
    readiness: [{ kind: 'docs_valid', label: 'Civil defense approval valid on the event date' }] },
  transport: { documents: [doc('vehicle_licenses', 'Vehicle licenses', { expires: true }), doc('driver_licenses', 'Driver licenses', { expires: true })],
    tasks: [task(-7, 'routes', 'Submit routes, pick-up times and vehicle list', 'admin', { proof: 'file' })] },
  av: { tasks: [task(-21, 'rider', 'Agree the technical rider', 'admin', { proof: 'file' }), task(-1, 'rehearsal', 'Technical rehearsal', 'supervisor')] },
  stage: { tasks: [task(-21, 'drawings', 'Submit stage drawings', 'admin', { proof: 'file' }), task(-1, 'handover', 'Stage handover inspection', 'organizer')] },
  booth_builders: { tasks: [task(-21, 'drawings', 'Submit booth drawings for approval', 'admin', { proof: 'file' })] },
  power: { documents: [doc('electrical_cert', 'Electrical safety certificate', { expires: true })] },
  accommodation: { tasks: [task(-14, 'rooming', 'Confirm the rooming list', 'admin', { proof: 'file' })] },
  interpreters: { tasks: [task(-7, 'glossary', 'Receive briefing pack and glossary', 'admin')] },
  printing: { tasks: [task(-14, 'proofs', 'Send print proofs for approval', 'admin', { proof: 'file' })] },
  insurance: { documents: [doc('policy', 'Policy document', { expires: true })] },
};

function common() {
  return {
    fields: [{ key: 'scope', label: 'Scope of work', kind: 'text', required: true }, { key: 'staff_count', label: 'Staff on site', kind: 'number' }],
    documents: [doc('license_tax', 'Commercial license and tax ID'), doc('insurance', 'Liability insurance', { expires: true }), doc('contract', 'Signed contract and quote')],
    tasks: [
      task(-30, 'ack', 'Acknowledge scope and upload documents', 'admin'),
      task(-14, 'plan', 'Submit the delivery plan', 'admin', { proof: 'file' }),
      task(-7, 'approve_plan', 'Approve the delivery plan', 'organizer', { depends: 'plan' }),
      task(-3, 'logistics', 'Confirm team and logistics, including venue access', 'supervisor'),
      task(0, 'delivery', 'Load-in, setup and delivery', 'crew', { proof: 'photo' }),
      task(2, 'final_invoice', 'Submit final invoice and feedback', 'finance'),
    ],
    deliverables: [{ label: 'Delivery plan', proof: 'file', task: 'plan' }, { label: 'Setup photos', proof: 'photo', task: 'delivery' }],
    milestones: [
      { key: 'deposit', label: 'On contract signature', pct: 50, after: null },
      { key: 'final', label: 'After delivery and sign-off', pct: 50, after: 'delivery' },
    ],
    readiness: [
      { kind: 'docs_valid', label: 'Documents valid on the event date' },
      { kind: 'task', key: 'approve_plan', label: 'Delivery plan approved' },
      { kind: 'task', key: 'logistics', label: 'Team and logistics confirmed' },
      { kind: 'paid', key: 'deposit', label: 'Deposit paid' },
    ],
    checklist: [
      { key: 'checked_in', label: 'Team checked in by name' }, { key: 'load_in', label: 'Load-in on time' },
      { key: 'setup', label: 'Setup complete before doors open' }, { key: 'breakdown', label: 'Breakdown and cleanup signed off' },
    ],
    request_types: [
      { label: 'Change of scope', kind: 'change' }, { label: 'Extra cost', kind: 'extra_cost' }, { label: 'Extension', kind: 'extension' },
      { label: 'Information', kind: 'information' }, { label: 'Late delivery', kind: 'issue' }, { label: 'Equipment shortage', kind: 'issue' },
    ],
  };
}

export function builtinModule(typeKey) {
  if (!TYPES[typeKey]) return null;
  if (typeKey === 'catering') return structuredClone(CATERING);
  const m = common(), x = EXTRA[typeKey] || {};
  for (const k of ['documents', 'tasks', 'readiness']) if (x[k]) m[k] = [...m[k], ...structuredClone(x[k])];
  m.tasks.sort((a, b) => a.offset - b.offset);
  return m;
}

// A module as stored by the builder, cleaned to the shape above. Unknown keys
// and bad values are dropped rather than refused, so an old row always loads.
const s = (v, max = 300) => String(v ?? '').trim().slice(0, max);
const keyOf = (v, i, p) => (s(v, 60).toLowerCase().replace(/[^a-z0-9_]+/g, '_') || `${p}${i + 1}`);
const OWNERS = ['organizer', 'admin', 'finance', 'supervisor', 'crew'];
const RULE_KINDS = ['docs_valid', 'task', 'paid', 'field', 'team'];
const REQ_KINDS = ['change', 'extra_cost', 'extension', 'information', 'issue'];
export function normalizeModule(def = {}) {
  const arr = (v) => (Array.isArray(v) ? v.slice(0, 100) : []);
  return {
    fields: [],                 // a custom module's fields are supplier_fields rows (the Form Builder)
    documents: arr(def.documents).map((d, i) => ({ key: keyOf(d.key || d.label, i, 'doc'), label: s(d.label) || `Document ${i + 1}`, required: d.required !== false, expires: !!d.expires })),
    tasks: arr(def.tasks).map((t, i) => ({ key: keyOf(t.key || t.title, i, 'task'), title: s(t.title) || `Task ${i + 1}`,
      offset: Number.isFinite(Number(t.offset)) ? Math.round(Number(t.offset)) : null,
      owner: OWNERS.includes(t.owner) ? t.owner : 'admin', proof: ['file', 'photo'].includes(t.proof) ? t.proof : 'none',
      depends: t.depends ? s(t.depends, 60) : null })),
    deliverables: arr(def.deliverables).map((d) => ({ label: s(d.label), proof: ['file', 'photo'].includes(d.proof) ? d.proof : 'file', task: d.task ? s(d.task, 60) : null })).filter((d) => d.label),
    milestones: arr(def.milestones).map((m, i) => ({ key: keyOf(m.key || m.label, i, 'm'), label: s(m.label) || `Payment ${i + 1}`,
      pct: Math.max(0, Math.min(100, Number(m.pct) || 0)), after: m.after ? s(m.after, 60) : null })),
    readiness: arr(def.readiness).filter((r) => RULE_KINDS.includes(r.kind)).map((r) => ({ kind: r.kind, key: r.key ? s(r.key, 60) : undefined, label: s(r.label) || r.kind })),
    checklist: arr(def.checklist).map((c, i) => ({ key: keyOf(c.key || c.label, i, 'c'), label: s(c.label) })).filter((c) => c.label),
    request_types: arr(def.request_types).map((r) => ({ label: s(r.label, 120), kind: REQ_KINDS.includes(r.kind) ? r.kind : 'information' })).filter((r) => r.label),
  };
}

export const EMPTY_MODULE = normalizeModule({});
