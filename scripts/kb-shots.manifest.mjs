// scripts/kb-shots.manifest.mjs
// One entry per knowledge-base screenshot: where to go, what to click, what to
// crop. Read by scripts/kb-shots.mjs. `{event}` is the demo event id.
//
//   url    path on the local server
//   do     async (page, h) => steps; h.click(text), h.wait(ms), h.url(p)
//   clip   CSS selector, or {x,y,width,height} in CSS px; omitted = viewport

import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');

// The top of a dashboard page: header buttons, tabs and filters, no sidebar
// noise below the fold.
const TOP = { x: 0, y: 0, width: 1440, height: 360 };
const firstRow = async (page, h) => { await page.click('#tbody tr td:nth-child(2), table tbody tr td:nth-child(2)'); await h.wait(900); };

const A = '/attendees.html?event={event}';
const attendees = {
  'attendees-add-01.png':       { url: A, clip: TOP },
  'attendees-add-02.png':       { url: A, do: (p, h) => h.click('+ Add attendee'), clip: '#drawer' },
  'attendees-approvals-01.png': { url: A, clip: TOP },
  'attendees-approvals-02.png': { url: A, do: (p, h) => h.click('Approvals'), clip: '#modal' },
  'attendees-audit-01.png':     { url: A, clip: TOP },
  'attendees-audit-02.png':     { url: A, do: (p, h) => h.click('Audit log'), clip: '#modal' },
  'attendees-bulk-01.png':      { url: A, do: async (page, h) => {
    const boxes = await page.$$('tbody input[type=checkbox]');
    for (const b of boxes.slice(0, 4)) await b.click();
    await h.wait(400);
  }, clip: { x: 206, y: 0, width: 1234, height: 520 } },
  'attendees-checkin-01.png':   { url: A, do: firstRow, clip: '#drawer' },
  'attendees-delete-01.png':    { url: A, do: firstRow, clip: '#drawer' },
  'attendees-dups-01.png':      { url: A, clip: TOP },
  'attendees-dups-02.png':      { url: A, do: (p, h) => h.click('Duplicates'), clip: '#modal' },
  'attendees-edit-01.png':      { url: A, do: firstRow },
  'attendees-export-01.png':    { url: A, clip: TOP },
  'attendees-find-01.png':      { url: A, do: async (page, h) => { await page.type('#f-q', 'naguib'); await h.wait(900); }, clip: { x: 206, y: 0, width: 1234, height: 520 } },
  'attendees-gdpr-01.png':      { url: A, do: firstRow, clip: '#drawer' },
  'attendees-history-01.png':   { url: A, do: firstRow, clip: '#drawer' },
  'attendees-import-01.png':    { url: A, clip: TOP },
  'attendees-import-02.png':    { url: A, do: async (page, h) => {
    await h.click('Import CSV');
    const input = await page.$('#i-file');
    await input.uploadFile(join(FIXTURES, 'kb-import.csv'));
    await h.wait(900);
  }, clip: '#modal' },
  'attendees-resend-01.png':    { url: A, do: firstRow, clip: '#drawer' },
};

const D = '/dashboard.html';
const MODAL = '.modal';
const dashboard = {
  'getting-started-signin-01.png':  { url: D, anon: true },
  'getting-started-signin-02.png':  { url: D },
  'getting-started-reset-01.png':   { url: D, anon: true, clip: '.login-card' },
  'getting-started-reset-02.png':   { url: D, anon: true, do: async (p, h) => { await p.click('#forgot-link'); await h.wait(500); }, clip: '.login-card' },
  'getting-started-account-01.png': { url: D, clip: { x: 0, y: 0, width: 1440, height: 120 } },
  'getting-started-account-02.png': { url: D, do: (p, h) => h.click('Account'), clip: MODAL },
  'getting-started-edit-01.png':    { url: D, clip: { x: 200, y: 60, width: 1040, height: 300 } },
  'getting-started-edit-02.png':    { url: D, do: (p, h) => h.click('Edit'), clip: MODAL },
  'getting-started-edit-03.png':    { url: '@/admin.html#overview', clip: { card: 'Event details' } },
  'getting-started-delete-01.png':  { url: D, do: (p, h) => h.click('Edit'), clip: MODAL },
  'getting-started-status-01.png':  { url: D, do: async (page, h) => {
    await h.click('Edit');
    // A native <select> never paints its open list in a screenshot, so the
    // options are shown as a listbox instead.
    await page.evaluate(() => { const s = document.querySelector('.modal select[id*=status], .modal select'); s.size = s.options.length; s.style.height = 'auto'; });
  }, clip: MODAL },
  'getting-started-nav-01.png':     { url: A, clip: { x: 0, y: 0, width: 206, height: 900 } },
};

// The wizard. Steps are clicked through with the real buttons; the last shot
// creates a throwaway event, deleted by slug first so a re-run never collides.
const NEW_SLUG = 'demo-delta-nursing-summit';
const wizard1 = async (page, h) => {
  await page.type('#f-title', 'Delta Nursing Summit 2027');
  await h.wait(500);
};
const create = {
  'getting-started-create-01.png': { url: D, clip: { x: 200, y: 60, width: 1040, height: 220 } },
  'getting-started-create-02.png': { url: '/create-event.html', do: wizard1 },
  'getting-started-create-03.png': { url: '/create-event.html', do: async (page, h) => { await wizard1(page, h); await h.click('Continue →'); } },
  'getting-started-create-04.png': { url: '/create-event.html', do: async (page, h) => {
    await wizard1(page, h); await h.click('Continue →'); await h.click('Continue →');
    const rows = await page.$$('input[placeholder*="First" i], input[placeholder*="name" i]');
    if (rows[0]) await rows[0].type('Heba');
    const mails = await page.$$('#step3 input[type=email], input[type=email]');
    if (mails[0]) await mails[0].type('heba.nasr@example.com');
  } },
  'getting-started-create-05.png': { url: '/create-event.html', do: async (page, h) => {
    await h.pool.query(`DELETE FROM events WHERE slug = $1`, [NEW_SLUG]);
    await wizard1(page, h);
    await page.evaluate((s) => { const el = document.querySelector('#f-slug, input[id*=slug]'); if (el) { el.value = s; el.dispatchEvent(new Event('input', { bubbles: true })); } }, NEW_SLUG);
    await h.click('Continue →'); await h.click('Continue →'); await h.click('Create event');
    await h.wait(2500);
  } },
};

const ADMIN = '@/admin.html';
const admin = {
  'getting-started-checklist-01.png': { url: ADMIN + '#overview', clip: { card: 'Setup checklist' } },
  'email-templates-01.png': { url: ADMIN + '#email', do: async (page, h) => { await h.click('Confirmation / QR ticket'); await h.wait(1500); } },
  'email-custom-01.png':    { url: ADMIN + '#email', do: async (page, h) => {
    await h.click('+ New template'); await h.wait(1200);
    const name = await page.$('#em-editor input');
    if (name) await name.type('Speaker briefing');
  } },
  'email-campaign-01.png':  { url: ADMIN + '#email', do: async (page, h) => {
    await page.evaluate(() => { const s = document.getElementById('cp-template'); s.selectedIndex = [...s.options].findIndex(o => /workshop/i.test(o.text)); });
    await page.select('#cp-status', 'confirmed').catch(() => {});
    await h.click('Estimate recipients'); await h.wait(800);
  }, clip: { card: 'Send a campaign' } },
  'email-schedule-01.png':  { url: ADMIN + '#email', clip: { card: 'Scheduled emails' } },
};

const tab = (name) => async (page, h) => { await page.click(`.tab[data-tab="${name}"]`); await h.wait(1000); };
const T = '/tickets.html?event={event}';
const tickets = {
  'tickets-settings-01.png':  { url: T, clip: { card: 'Payment settings' } },
  'tickets-pay-01.png':       { url: T, do: async (page, h) => { await h.click('+ Add method'); await h.wait(600); }, clip: '#modal-inner' },
  'tickets-edit-01.png':      { url: T, do: tab('tickets'), clip: { x: 206, y: 0, width: 1234, height: 620 } },
  'tickets-create-01.png':    { url: T, do: async (page, h) => {
    await tab('tickets')(page, h); await h.click('+ Add ticket');
    await page.type('#tk-name', 'Gala Dinner'); await h.wait(300);
  }, clip: '#modal-inner' },
  'tickets-create-02.png':    { url: T, do: async (page, h) => {
    await tab('tickets')(page, h); await h.click('+ Add ticket');
    await page.type('#tk-name', 'Gala Dinner'); await h.click('Next →'); await page.type('#tk-price', '1500'); await h.click('Next →');
  }, clip: '#modal-inner' },
  'tickets-phases-01.png':    { url: T, do: async (page, h) => {
    await tab('tickets')(page, h);
    await page.evaluate(() => { const r = [...document.querySelectorAll('.tk')].find(x => /Standard Delegate/.test(x.textContent)); r.querySelector('[data-e]').click(); });
    await h.wait(800); await h.click('Next →');
  }, clip: '#modal-inner' },
  'discounts-01.png':         { url: T, do: async (page, h) => { await tab('discounts')(page, h); await h.click('+ New code'); }, clip: '#modal-inner' },
  'reconciliation-01.png':    { url: T, do: tab('recon') },
  'refunds-01.png':           { url: T, do: async (page, h) => { await tab('recon')(page, h); await page.click('[data-refund]'); await h.wait(600); }, clip: '#modal-inner' },
};

const TEAM = '/team.html?event={event}';
const team = {
  'getting-started-invite-01.png': { url: TEAM, do: async (page) => {
    await page.type('#inv-name', 'Rana'); await page.type('#inv-email', 'rana.ezz@example.com');
  }, clip: { card: 'Invite a team member' } },
  'getting-started-roles-01.png':  { url: TEAM, do: async (page) => {
    await page.evaluate(() => { const s = [...document.querySelectorAll('select')].find(x => x.closest('.row, tr, li, div') && x.value === 'admin') || document.querySelectorAll('select')[1]; s.size = s.options.length; s.style.height = 'auto'; });
  }, clip: { card: 'Team' } },
};

const INV = '/invitations.html?event={event}';
const invitations = {
  'invitations-setup-01.png':     { url: INV, clip: { card: 'What happens when someone accepts' } },
  'invitations-add-01.png':       { url: INV, clip: { card: 'Add people' } },
  'invitations-add-02.png':       { url: INV, do: async (page) => {
    const ta = await page.$('textarea'); await ta.type('Hossam Bakr, hossam.bakr@example.com\nFarida Ezzat, farida.ezzat@example.com');
  }, clip: { card: 'Add people' } },
  'invitations-track-01.png':     { url: INV, clip: { card: 'Invitations' } },
  'invitations-send-01.png':      { url: INV, do: async (page, h) => {
    const boxes = await page.$$('tbody input[type=checkbox], .people input[type=checkbox]'); for (const b of boxes.slice(1, 4)) await b.click();
  }, clip: { card: 'People' } },
  'invitations-wa-01.png':        { url: INV, do: async (page, h) => {
    await page.evaluate(() => { document.getElementById('send-wa').style.display = ''; });
    const boxes = await page.$$('tbody input[type=checkbox], .people input[type=checkbox]'); for (const b of boxes.slice(1, 4)) await b.click();
  }, clip: { card: 'People' } },
  'invitations-templates-01.png': { url: INV, do: (p, h) => h.click('Edit templates'), clip: '#modal' },
};

const LEADS = '/leads.html?event={event}';
const leads = {
  'leads-setup-01.png':      { url: LEADS, clip: '#c-settings' },
  'leads-fields-01.png':     { url: LEADS, clip: '#c-settings' },
  'leads-distribute-01.png': { url: LEADS, clip: { heading: 'Share with exhibitors', height: 480 } },
  'leads-review-01.png':     { url: LEADS, do: async (page, h) => { await page.evaluate(() => document.querySelector('#filter').closest('.card').previousElementSibling.scrollIntoView()); await h.wait(500); } },
};

const reports = {
  'reports-export-01.png': { url: '/reports.html?event={event}', do: async (page, h) => { await h.click('Orders & revenue'); await h.wait(1500); } },
  // The analytics guide now points at the Site traffic report.
  'analytics-01.png':      { url: '/reports.html?event={event}', do: async (page, h) => { await h.click('Site traffic'); await h.wait(1500); } },
};

const WH = '/webhooks.html?event={event}';
const webhooks = {
  'webhooks-01.png': { url: WH, do: async (page) => {
    await page.type('input[type=url], input[placeholder^="https"]', 'https://hooks.example.com/evenclo/registrations');
    await page.evaluate(() => document.querySelectorAll('input[type=checkbox]').forEach((c, i) => { if (i < 4) c.checked = true; }));
  }, clip: { card: 'Send events to your own system' } },
  'webhooks-02.png': { url: WH, clip: { card: 'Your webhooks' } },
};

const WA = '/whatsapp.html?event={event}';
const whatsapp = {
  'whatsapp-connect-01.png':   { url: WA, clip: { card: 'Your WhatsApp number' } },
  'whatsapp-prereq-01.png':    { url: WA, clip: { card: 'Before anything can be sent' } },
  'whatsapp-templates-01.png': { url: WA, do: (p, h) => h.click('New template'), clip: '#modal' },
  'whatsapp-campaign-01.png':  { url: WA, do: (p, h) => h.click('New campaign'), clip: '#modal' },
  'whatsapp-test-01.png':      { url: WA, clip: { card: 'Send a test' } },
};

const FE = '/form-editor.html?event={event}';
const stage = (s) => async (page, h) => { await page.click(`.wstep[data-stage="${s}"]`); await h.wait(1200); };
const pickField = (label) => async (page, h) => { await stage('fields')(page, h); await h.click(label); await h.wait(900); };
const formEditor = {
  'form-types-01.png':    { url: FE },
  'form-steps-01.png':    { url: FE, do: stage('steps') },
  'form-field-01.png':    { url: FE, do: async (page, h) => {
    await stage('fields')(page, h);
    await page.evaluate(() => { const s = document.getElementById('add-field-type'); s.size = 12; s.style.height = 'auto'; s.style.position = 'relative'; });
  }, clip: '#fields-col' },
  'form-field-02.png':    { url: FE, do: pickField('Hospital or organisation'), clip: { around: '#settings-col', within: '#settings-col', above: 0, below: 0 } },
  'form-edit-01.png':     { url: FE, do: pickField('Hospital or organisation'), clip: { around: '#settings-col', within: '#settings-col', above: 0, below: 0 } },
  'form-edit-02.png':     { url: FE, do: pickField('Dietary requirements'), clip: { around: '#options-list', within: '#settings-col', above: 50, below: 50 } },
  'form-logic-01.png':    { url: FE, do: async (page, h) => { await pickField('Dietary requirements')(page, h); await h.click('+ Add rule'); }, clip: { around: '.logic-section', within: '#settings-col', above: 10, below: 20 } },
  'form-arabic-01.png':   { url: FE, do: pickField('Hospital or organisation'), clip: { around: '#settings-col [dir=rtl]', within: '#settings-col', above: 110, below: 170 } },
  'form-publish-01.png':  { url: FE, do: async (page, h) => { await stage('fields')(page, h); await page.click('.mode-btn[data-mode=preview]'); await h.wait(2000); } },
  'form-publish-02.png':  { url: FE, do: stage('publish') },
  'form-settings-01.png': { url: FE, do: stage('publish'), clip: '#publish-panel .steps-wrap', maxH: 470 },
  'exhibitors-questions-01.png': { url: FE, do: async (page, h) => { await h.click('Exhibitor application'); await h.wait(1500); } },
  'leads-questions-01.png':      { url: FE, do: async (page, h) => { await h.click('Lead capture questions'); await h.wait(1500); } },
};

const PE = '/page-editor.html?event={event}';
// The preview is an iframe that re-renders after every open; give it time.
const section = (n) => async (page, h) => { await h.wait(1500); await page.click(`#rail-list .sec-row:nth-child(${n})`); await h.wait(1800); };
const drawerTab = (t) => async (page, h) => { await page.click(`.drawer-tab[data-tab="${t}"]`); await h.wait(900); };
const pageEditor = {
  'pages-overview-01.png':  { url: PE, do: section(2) },
  'pages-add-01.png':       { url: PE, do: async (page, h) => { await h.wait(1200); await h.click('+ Add section'); }, clip: '.palette' },
  'pages-add-02.png':       { url: PE, do: section(3), clip: '#drawer' },
  'pages-images-01.png':    { url: PE, do: section(2), clip: '#drawer' },
  'pages-style-01.png':     { url: PE, do: async (page, h) => { await section(2)(page, h); await drawerTab('style')(page, h); }, clip: '#drawer' },
  'pages-advanced-01.png':  { url: PE, do: async (page, h) => { await section(2)(page, h); await drawerTab('advanced')(page, h); }, clip: '#drawer' },
  'pages-revisions-01.png': { url: PE, do: async (page, h) => {
    await section(2)(page, h); await drawerTab('advanced')(page, h);
    await page.evaluate(() => { const r = [...document.querySelectorAll('#drawer h4')].find(x => /Revisions/.test(x.textContent)); r && r.scrollIntoView(); });
    await h.wait(600);
  }, clip: '#drawer' },
  'pages-theme-01.png':     { url: PE, do: async (page, h) => { await h.wait(1200); await page.click('#theme-btn'); await h.wait(900); }, clip: '#drawer' },
  'pages-seo-01.png':       { url: PE, do: async (page, h) => { await h.wait(1200); await page.click('#page-settings-btn'); await h.wait(900); }, clip: '#drawer' },
  'pages-create-01.png':    { url: PE, do: async (page, h) => { await h.wait(1200); await page.click('#add-page-tab'); await h.wait(900); }, clip: '#drawer' },
  'pages-arabic-01.png':    { url: PE, do: async (page, h) => { await h.wait(1200); await page.click('#lang-toggle [data-lang=ar]'); await h.wait(2500); } },
  'pages-publish-01.png':   { url: PE, do: async (page, h) => { await h.wait(1200); await page.click('#device-toggle [data-dev=mobile]'); await h.wait(2500); } },
  'pages-reorder-01.png':   { url: PE, do: async (page, h) => {
    await h.wait(1500);
    const row = await page.$('#rail-list .sec-row:nth-child(4)');
    const b = await row.boundingBox();
    await page.mouse.move(b.x + 20, b.y + b.height / 2);
    await page.mouse.down();
    for (let i = 1; i <= 8; i++) { await page.mouse.move(b.x + 24, b.y + b.height / 2 + i * 14); await h.wait(40); }
  }, clip: { x: 206, y: 0, width: 560, height: 700 } },
};

const BD = '/badge-designer.html?event={event}';
// Preview with a real attendee rather than raw {{tags}}.
const sample = async (page, h) => {
  await h.wait(1200);
  await page.evaluate(() => { const s = document.getElementById('tb-sample'); if (s.options.length > 1) { s.selectedIndex = 1; s.dispatchEvent(new Event('change')); } });
  await h.wait(1200);
};
const pickEl = async (page, h) => { await sample(page, h); const el = await page.$('#stage [data-id], #stage .el, #stage > * > *'); if (el) await el.click(); await h.wait(600); };
const leftPanel = (sel, above = 40, below = 30) => ({ around: sel, within: '.layout > .panel:first-child', above, below });
const badges = {
  'badges-design-01.png':   { url: BD, do: pickEl },
  'badges-elements-01.png': { url: BD, do: pickEl, clip: '.layout > .panel:last-child', maxH: 620 },
  'badges-media-01.png':    { url: BD, do: sample, clip: leftPanel('#p-bg', 330, 40) },
  'badges-merge-01.png':    { url: BD, do: sample, clip: leftPanel('#mtags', 40, 20) },
  'badges-assign-01.png':   { url: BD, do: sample, clip: leftPanel('#cat-assign', 40, 20) },
  'badges-html-01.png':     { url: BD, do: sample, clip: { x: 0, y: 0, width: 1440, height: 520 } },
  'badges-test-01.png':     { url: BD, do: sample, clip: { x: 0, y: 0, width: 1440, height: 520 } },
  'badges-print-01.png':    { url: BD, do: sample, clip: { x: 0, y: 0, width: 1440, height: 520 } },
  'badges-kiosk-01.png':    { url: '/badge-kiosk.html?event={event}' },
};

const CI = '/checkin.html?event={event}';
const checkin = {
  'checkin-01.png':       { url: CI, do: async (page, h) => { await page.type('input[type=search], #q, input[placeholder*="Search"]', 'naguib'); await h.wait(1200); } },
  'checkin-stats-01.png': { url: CI, clip: { x: 206, y: 0, width: 1234, height: 150 } },
  'checkin-scan-01.png':  { url: CI, do: async (page, h) => { await h.fakeCamera(); await h.click('Scan'); await h.wait(1800); } },
};

const EX = '/exhibits.html?event={event}';
const exTab = (t) => async (page, h) => { await page.click(`.tab[data-tab="${t}"]`); await h.wait(1500); };
const flat2d = async (page, h) => { await exTab('floor')(page, h); await page.click('#fp-view [data-view="2d"], #fp-view button:last-child'); await h.wait(1200); };
const exhibits = {
  'exhibitors-event-pkg-01.png': { url: EX, clip: { card: 'What you' } },
  'exhibitors-catalog-01.png':   { url: EX, do: exTab('catalog'), clip: { card: 'Packages' } },
  'exhibitors-venues-01.png':    { url: EX, do: exTab('catalog'), clip: { card: 'Venues & halls' } },
  'exhibitors-entitle-01.png':   { url: EX, do: async (page, h) => { await exTab('catalog')(page, h); await page.evaluate(() => [...document.querySelectorAll('button')].filter(b => b.textContent.trim() === 'Open')[1].click()); await h.wait(1200); }, clip: '#modal' },
  'exhibitors-approve-01.png':   { url: EX, do: async (page, h) => { await exTab('operations')(page, h); await h.click('Nile Valve Technologies'); await h.wait(1200); } },
  'exhibitors-comp-01.png':      { url: EX, do: async (page, h) => { await exTab('exhibitors')(page, h); await page.click('#comp-btn'); await h.wait(900); }, clip: '#modal' },
  'exhibitors-listing-01.png':   { url: EX, do: async (page, h) => { await exTab('exhibitors')(page, h); await h.click('Harrow Devices'); await h.wait(2000);
    await page.evaluate(() => { const x = [...document.querySelectorAll('#modal h4')].find(e => /Public listing/.test(e.textContent)); x.id = 'kb-listing'; }); await h.wait(400); }, clip: { around: '#kb-listing', within: '#modal', above: 16, below: 300 } },
  'exhibitors-payments-01.png':  { url: EX, do: exTab('payments'), clip: { card: 'Bank transfers to check' } },
  'floorplan-setup-01.png':      { url: EX, do: exTab('floor'), clip: '.fp-switches' },
  'floorplan-halls-01.png':      { url: EX, do: exTab('floor'), clip: '.fp-bar' },
  'floorplan-booths-01.png':     { url: EX, do: async (page, h) => { await exTab('floor')(page, h); await page.click('#bulk-btn'); await h.wait(900); }, clip: '#modal' },
  'floorplan-booths-02.png':     { url: EX, do: async (page, h) => { await flat2d(page, h); await page.evaluate(() => document.querySelector('.fp-canvas').scrollIntoView({ block: 'center' })); await h.wait(500); } },
  'floorplan-booth-01.png':      { url: EX, do: async (page, h) => { await flat2d(page, h); const b = await page.$('.fp-canvas > *:nth-child(3)'); await b.click(); await h.wait(1200); }, clip: '#modal' },
};

const PG = '/program.html?event={event}';
const firstSession = async (page, h) => { await h.wait(1200); await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find(x => x.textContent.trim() === 'Edit'); b.click(); }); await h.wait(1000); };
const program = {
  'program-tracks-01.png':   { url: PG, clip: { x: 206, y: 0, width: 1234, height: 520 } },
  'program-import-01.png':   { url: PG, clip: { x: 206, y: 0, width: 1234, height: 260 } },
  'program-sessions-01.png': { url: PG, do: firstSession, clip: '#modal-inner' },
  'program-handouts-01.png': { url: PG, do: async (page, h) => {
    await firstSession(page, h);
    await page.evaluate(() => { const x = document.querySelector('#modal-inner .handout'); x && x.scrollIntoView({ block: 'center' }); }); await h.wait(400);
  }, clip: '#modal-inner' },
  'program-checkin-01.png':  { url: PG, do: async (page, h) => { await h.wait(1200); await h.click('Check-in', 'button'); await h.wait(1500); }, clip: '#ci-drawer', maxH: 640 },
  'program-bulk-01.png':     { url: PG, do: async (page, h) => {
    await h.wait(1200);
    const boxes = await page.$$('.sess input[type=checkbox], input.sel, .sess-check');
    for (const b of boxes.slice(0, 3)) await b.click();
    await h.wait(500);
  }, clip: { x: 206, y: 0, width: 1234, height: 560 } },
  'program-speakers-01.png': { url: PG, do: async (page, h) => {
    await page.click('.tab[data-tab="speakers"]'); await h.wait(1200);
    await page.click('button[onclick^="openSpeaker"]');
    await h.wait(1000);
  }, clip: '#modal-inner' },
};

// The exhibitor's lead scanner, on a phone, signed in as one stand.
const LC = '@/lead-capture.html';
const PHONE = { width: 390, height: 844, as: 'exhibitor' };
// A real attendee this stand has NOT already captured, found by badge code.
const findAttendee = async (page, h) => {
  const { rows: [r] } = await h.pool.query(
    `SELECT r.qr_code FROM registrants r WHERE r.event_id = $1 AND r.status = 'confirmed' AND r.lead_opt_out IS NOT TRUE
        AND NOT EXISTS (SELECT 1 FROM leads l WHERE l.registrant_id = r.id) ORDER BY r.registered_at LIMIT 1`, [h.ev.id]);
  await h.wait(1200);
  await page.type('#code', r.qr_code); await page.click('#code-go'); await h.wait(1800);
};
const leadCapture = {
  'exhibitor-signin-01.png':  { url: LC, ...PHONE, do: async (page, h) => { await h.wait(1500); } },
  'exhibitor-capture-01.png': { url: LC, ...PHONE, do: async (page, h) => { await h.fakeCamera('Omar Halim'); await h.wait(1000); await page.click('#scan'); await h.wait(2000); } },
  'exhibitor-qualify-01.png': { url: LC, ...PHONE, do: async (page, h) => {
    await findAttendee(page, h);
    const stars = await page.$$('#stars > *'); if (stars[3]) await stars[3].click();
    await page.type('#notes', 'Wants pricing for the cath lab refurbishment in Q1.');
    await page.evaluate(() => document.getElementById('form').scrollIntoView());
  } },
  'exhibitor-offline-01.png': { url: LC, ...PHONE, do: async (page, h) => {
    await findAttendee(page, h);
    await page.setOfflineMode(true);
    await page.click('#save'); await h.wait(1500);
    await page.evaluate(() => window.scrollTo(0, 0)); await h.wait(300);
  } },
  'exhibitor-leads-01.png':   { url: LC, ...PHONE, do: async (page, h) => { await h.wait(1200); await page.click('#tab-list'); await h.wait(1500); } },
  'exhibitor-leads-webhook-01.png': { url: LC, ...PHONE, do: async (page, h) => {
    await h.wait(1200);
    await page.evaluate(() => { const d = document.getElementById('hook-card'); d.open = true; d.scrollIntoView(); });
    await page.click('#hook-url', { clickCount: 3 }); await page.type('#hook-url', 'https://hooks.zapier.com/hooks/catch/1234567/abcdef/');
  }, clip: '#hook-card' },
};

// ── Features documented since the August pass ───────────────────────────────
const at = (p) => p + '?event={event}';
const SUB = at('/submissions.html');
const subTab = (t) => async (page, h) => { await h.wait(1000); await page.click(`.tab[data-tab="${t}"]`); await h.wait(1500); };
const added = {
  'leaderboard-01.png':   { url: at('/leaderboard.html') },
  'leaderboard-02.png':   { url: at('/leaderboard.html'), clip: { heading: 'Sessions worth more', height: 560 } },
  'store-01.png':         { url: at('/store.html') },
  'store-02.png':         { url: at('/store.html'), clip: { heading: 'Who has swapped', height: 460 } },
  'activities-01.png':    { url: at('/activities.html') },
  'trivia-01.png':        { url: at('/trivia.html'), do: async (page, h) => {
    const box = await page.$('textarea, input[type=text]');
    await box.type('Which valve is replaced in a TAVI procedure?');
    const ins = await page.$$('.ans input[type=text], input[placeholder^="Answer"], .answer input[type=text]');
    const answers = ['Mitral', 'Aortic', 'Tricuspid'];
    for (let i = 0; i < Math.min(3, ins.length); i++) await ins[i].type(answers[i]);
    const radios = await page.$$('input[type=radio]'); if (radios[1]) await radios[1].click();
  }, clip: { card: 'Ask a trivia question' } },
  'trivia-02.png':        { url: at('/trivia.html'), clip: { card: 'Questions' } },
  'photo-hub-01.png':     { url: at('/photo-hub.html') },
  'meetings-01.png':      { url: at('/meetings.html') },
  'matchmaking-01.png':   { url: at('/matchmaking.html') },
  'chat-01.png':          { url: at('/chat.html'), clip: { card: 'Networking' } },
  'venue-01.png':         { url: at('/venue.html'), settle: 2500 },
  'seating-01.png':       { url: at('/seating.html'), do: async (page, h) => {
    await page.click('[data-edit-room], .room-name, .item .it-name').catch(() => {});
    await h.wait(1800);
    await page.evaluate(() => document.querySelector('.sp-stage').scrollIntoView({ block: 'center' }));
    await h.wait(500);
  } },
  'app-settings-01.png':  { url: at('/app-settings.html') },
  'announcements-01.png': { url: at('/announcements.html') },
  'sponsors-01.png':      { url: at('/sponsors.html') },
  'speaker-portal-01.png': { url: at('/program.html'), do: async (page, h) => { await h.wait(1000); await page.click('.tab[data-tab="speakers"]'); await h.wait(1200); } },
  'share-card-01.png':    { url: at('/share-card.html'), settle: 2000 },
  'group-registration-01.png': { url: T, do: async (page, h) => {
    await tab('tickets')(page, h);
    await page.evaluate(() => { const r = [...document.querySelectorAll('.tk')].find(x => /Standard Delegate/.test(x.textContent)); r.querySelector('[data-e]').click(); });
    await h.wait(800); await h.click('Next →'); await h.click('Next →');
    await page.evaluate(() => { const g = document.getElementById('tk-group'); if (!g.checked) g.click(); document.getElementById('tk-max').value = 20; });
    await h.wait(300);
  }, clip: '#modal-inner' },
  'two-step-01.png':      { url: D, anon: true, do: async (page, h) => {
    const QR = (await import('qrcode')).default;
    const src = await QR.toDataURL('otpauth://totp/evenclo:mona.saleh%40example.com?secret=JBSWY3DPEHPK3PXP&issuer=evenclo', { margin: 1, width: 240 });
    await page.evaluate((src) => {
      document.getElementById('login-form').classList.add('hidden');
      document.getElementById('mfa-box').classList.remove('hidden');
      document.getElementById('mfa-qr-wrap').classList.remove('hidden');
      document.getElementById('mfa-qr').src = src;
    }, src);
    await h.wait(400);
  }, clip: '.login-card' },
  'single-sign-on-01.png': { url: D, anon: true, do: async (page, h) => { await page.click('#sso-link'); await page.type('#sso-email', 'mona.saleh@example.com'); await h.wait(300); }, clip: '.login-card' },
  'api-keys-01.png':      { url: WH, do: async (page) => { await page.type('#k-label, input[placeholder*="Zapier"]', 'Zapier — CRM sync'); }, clip: { card: 'Connect Zapier' } },
  'real-estate-01.png':   { url: at('/real-estate.html'), settle: 1500, do: async (page, h) => { await h.click('Palm Heights'); await h.wait(4000); } },
  'submissions-calls-01.png':       { url: SUB, do: async (page, h) => { await h.wait(1200); await h.click('Edit'); await h.wait(1200); } },
  'submissions-review-01.png':      { url: SUB, do: subTab('panel') },
  'submissions-review-02.png':      { url: SUB, do: subTab('list') },
  'submissions-decisions-01.png':   { url: SUB, do: subTab('decisions') },
  'submissions-program-01.png':     { url: SUB, do: subTab('program') },
  'submissions-competition-01.png': { url: SUB, do: subTab('competition') },
};

export const SHOTS = {
  ...added,
  ...leadCapture,
  ...program,
  ...exhibits,
  ...badges,
  ...checkin,
  ...pageEditor,
  ...formEditor,
  ...attendees,
  ...tickets,
  ...team,
  ...invitations,
  ...leads,
  ...reports,
  ...webhooks,
  ...whatsapp,
  ...dashboard,
  ...create,
  ...admin,
};
