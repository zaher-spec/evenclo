// test-email-template-keys.mjs — every keyed transactional email is (a) really
// overridable from the DB, (b) still safe when the organizer's override is
// empty, (c) registered in both places a key has to appear: email-defaults.js
// (which the save route and the editor read) and admin.html's BUILTIN_TEMPLATES,
// and (d) shipped with Arabic. Fake pool, stubbed fetch — no Postgres, no Mandrill.
// Run: node scripts/test-email-template-keys.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const sent = [];
globalThis.fetch = async (url, opts) => {
  sent.push(JSON.parse(opts.body).message);
  return { ok: true, json: async () => [{ status: 'sent' }] };
};
process.env.MANDRILL_API_KEY = 'test-key';

const X = await import('../exhibitor-emails.js');
const event = { id: 'ev1', title: 'Cairo Tech Summit', slug: 'cts', primary_color: '#624185' };
const to = { email: 'booth@acme.com', name: 'Sam' };

// A pool that hands back whatever override we're testing for this key.
const poolWith = (overrides) => ({
  query: async (sql, vals) => ({ rows: overrides[vals[1]] ? [overrides[vals[1]]] : [] }),
});
const last = () => sent[sent.length - 1];

// key → the call that sends it
const senders = {
  exhibitor_signin_code: (pool) => X.sendExhibitorOtp({ pool, event, to, code: '481902', minutes: 10 }),
  exhibitor_booth_confirmed: (pool) => X.sendBoothConfirmed({ pool, event, to, companyName: 'Acme', packageName: 'Gold', portalUrl: 'https://p' }),
  exhibitor_transfer_received: (pool) => X.sendTransferReceived({ pool, event, to, companyName: 'Acme', reference: 'REF-7' }),
  exhibitor_lead_capture: (pool) => X.sendLeadCaptureLink({ pool, event, to, companyName: 'Acme', captureUrl: 'https://c' }),
  exhibitor_password_link: (pool) => X.sendExhibitorPasswordLink({ pool, event, to, token: 'tok' }),
  exhibitor_login_link: (pool) => X.sendExhibitorLoginLink({ pool, event, to, token: 'tok' }),
  exhibitor_application_pending: (pool) => X.sendApplicationReceived({ pool, event, to, companyName: 'Acme', packageName: 'Gold' }),
  exhibitor_application_approved: (pool) => X.sendApplicationApproved({ pool, event, to, companyName: 'Acme', packageName: 'Gold', portalUrl: 'https://p' }),
  exhibitor_application_rejected: (pool) => X.sendApplicationRejected({ pool, event, to, companyName: 'Acme', packageName: 'Gold' }),
  exhibitor_staff_badge_ready: (pool) => X.sendStaffBadgeReady({ pool, event, to, companyName: 'Acme', qrCode: 'qr-1', token: 'tok' }),
};

for (const [key, send] of Object.entries(senders)) {
  // 1. the DB row wins over the built-in default
  await send(poolWith({ [key]: { subject: `SUBJ-${key}`, body_html: `<p>BODY-${key}</p>` } }));
  assert.equal(last().subject, `SUBJ-${key}`, `${key}: subject override ignored`);
  assert.ok(last().html.includes(`BODY-${key}`), `${key}: body override ignored`);

  // 2. no row → still sends, using the default
  await send(poolWith({}));
  assert.ok(last().subject.length, `${key}: no subject without an override`);
}

// The credential an email exists to deliver is rendered outside the editable
// body, so emptying the override can never ship a sign-in email with no code
// or a badge email with no QR.
await senders.exhibitor_signin_code(poolWith({ exhibitor_signin_code: { subject: 'x', body_html: '' } }));
assert.ok(last().html.includes('481902'), 'OTP code lost when the body override is empty');

await senders.exhibitor_password_link(poolWith({ exhibitor_password_link: { subject: 'x', body_html: '' } }));
assert.ok(last().html.includes('/exhibitor?t=tok'), 'password portal link lost when the body override is empty');

await senders.exhibitor_staff_badge_ready(poolWith({}));
assert.ok(last().images && last().images.length === 1, 'staff badge QR not attached');

// ── every key is registered everywhere it has to be ──
const M = await import('../meetings.js');
const declared = Object.values(X).filter(v => v && v.key && v.body_html !== undefined).map(v => v.key);
declared.push(...M.MEETING_TEMPLATE_DEFAULTS.map(t => t.key));
declared.push('attendee_signin_code'); // lives in routes/attendee-mobile.js
declared.push('confirmation', 'invitation', 'invited_confirmation');
declared.push('registration_pending', 'registration_waitlisted', 'registration_rejected');
declared.push('connection_request', 'speaker_portal_link');
declared.push('submission_author_link', 'submission_login_code', 'submission_receipt', 'reviewer_invite', 'reviewer_reminder');

const { BUILTIN_EMAIL_DEFAULTS } = await import('../email-defaults.js');
const editor = readFileSync(new URL('../admin.html', import.meta.url), 'utf8');
for (const key of declared) {
  const d = BUILTIN_EMAIL_DEFAULTS[key];
  assert.ok(d, `${key} missing from email-defaults.js`);
  assert.ok(editor.includes(`key: '${key}'`), `${key} missing from BUILTIN_TEMPLATES (admin.html)`);
  // Someone who registered in Arabic gets this; English in their inbox is the bug.
  assert.ok(d.ar && d.ar.subject && d.ar.body_html !== undefined, `${key} has no Arabic default`);
  assert.ok(/[\u0600-\u06FF]/.test(d.ar.subject + d.ar.body_html), `${key}: the Arabic default is not Arabic`);
}
for (const key of Object.keys(BUILTIN_EMAIL_DEFAULTS)) {
  assert.ok(editor.includes(`key: '${key}'`), `${key} is editable but has no row in BUILTIN_TEMPLATES (admin.html)`);
}

// ── the Merge tags button documents every tag the defaults actually use ──
// The panel is only useful if it is exhaustive: a tag in a default body with no
// TAG_DOCS entry shows up in the editor as a blank description.
const panel = editor.slice(editor.indexOf('const TAG_DOCS'), editor.indexOf('const builtinByKey'));
const bodies = Object.values(BUILTIN_EMAIL_DEFAULTS).flatMap(d => [d.en, d.ar]).map(v => v.subject + v.body_html).join('');
for (const [, tag] of bodies.matchAll(/\{\{(\w+)\}\}/g)) {
  assert.ok(new RegExp(`^\\s{4}${tag}:`, 'm').test(panel), `{{${tag}}} used by a default body but missing from TAG_DOCS`);
}
// Both languages of a default use the same tags: a tag dropped from the Arabic
// copy silently drops a booth number or a sign-in code.
for (const [key, d] of Object.entries(BUILTIN_EMAIL_DEFAULTS)) {
  const tags = v => [...(v.subject + v.body_html).matchAll(/\{\{(\w+)\}\}/g)].map(m => m[1]).sort().join(',');
  assert.equal(tags(d.ar), tags(d.en), `${key}: the Arabic default uses different merge tags from the English one`);
}

console.log(`ok — ${Object.keys(senders).length} senders honour their override, ${declared.length} keys registered in both lists`);
