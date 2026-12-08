// scripts/landing-shots.manifest.mjs
// The screenshots in the evenclo.com solution articles (../evenclo-landing,
// content/*.js 'shot' blocks). Same machinery and demo event as the knowledge
// base; most entries borrow a KB recipe and give it a wider crop.
//
//   JWT_SECRET=test-secret DATABASE_URL=... node scripts/kb-shots.mjs \
//     --manifest scripts/landing-shots.manifest.mjs --out kb/landing-shots [--only workforce-]
//
// Then, in ../evenclo-landing: node scripts/shots.mjs (PNG → article-img/shots/*.webp).

import { SHOTS as KB } from './kb-shots.manifest.mjs';
import { runTool } from '../assistant-tools.js';

// The dashboard's content column, sidebar left out.
const W = (height = 820, y = 0) => ({ x: 208, y, width: 1232, height });
const at = (p) => p + '?event={event}';
const kb = (name, over = {}) => ({ ...KB[name], ...over });
const tab = (t) => async (page, h) => { await h.click(t, 'button, a, [role=tab], .tab'); await h.wait(1500); };
const phone = { width: 390, height: 844 };
// The event's own site asks about a cookie on first visit; a shot answers it.
const noBanner = async (page, h) => { await h.click("Don't allow").catch(() => {}); await h.wait(400); };
// An attendee's own page, opened the way their email link opens it.
const qr = async (h) => (await h.pool.query(
  `SELECT qr_code FROM registrants WHERE event_id = $1 AND status = 'confirmed' AND qr_code IS NOT NULL AND email LIKE '%@example.com' ORDER BY registered_at LIMIT 1`, [h.ev.id])).rows[0].qr_code;
const mine = (path) => async (page, h) => {
  await page.goto(h.url('@' + path + (path.includes('?') ? '&' : '?') + 't=' + encodeURIComponent(await qr(h))), { waitUntil: 'networkidle2' });
  await h.wait(1800); await noBanner(page, h);
};
const site = (path, size = {}) => ({ url: '@' + path, anon: true, settle: 2500, do: noBanner, ...size });

// The assistant panel with a reply streamed in. No model runs locally, so the
// words are scripted; the proposal card is the real tool's output against the
// demo event, which is what the panel would show.
const assistant = (question, words, propose) => async (page, h) => {
  let proposal = null;
  if (propose) proposal = (await runTool(h.pool, { ...h.ev, timezone: 'Africa/Cairo' }, propose.tool, await propose.input(h))).proposal;
  await page.evaluate((words, proposal) => {
    const real = window.fetch;
    window.fetch = (url, opts) => {
      if (!/\/assistant$/.test(String(url))) return real(url, opts);
      const enc = new TextEncoder();
      const parts = [{ chat_id: 'demo' }, ...words.map(d => ({ delta: d })), ...(proposal ? [{ proposal }] : []), { done: true }];
      const body = new ReadableStream({ start(c) { for (const p of parts) c.enqueue(enc.encode('data: ' + JSON.stringify(p) + '\n\n')); c.close(); } });
      return Promise.resolve(new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }));
    };
  }, words, proposal);
  await page.click('#eva-btn'); await h.wait(700);
  await page.type('#eva-in', question);
  await page.click('#eva-send'); await h.wait(1500);
};
const panel = '#eva-panel';

const firstSession = async (h, title) => (await h.pool.query(
  `SELECT id FROM sessions WHERE event_id = $1 AND title ILIKE $2 ORDER BY starts_at LIMIT 1`, [h.ev.id, title])).rows[0]?.id;
const firstCampaign = async (h) => (await h.pool.query(
  `SELECT id FROM email_templates WHERE event_id = $1 AND key IS NULL ORDER BY name LIMIT 1`, [h.ev.id])).rows[0]?.id;

export const SHOTS = {
  // ── plan ──
  'event-pages-1.png': kb('pages-overview-01.png', { clip: undefined }),
  'event-pages-2.png': { url: at('/page-editor.html'), settle: 2500, do: async (p, h) => { await h.click('Mobile'); await h.wait(1500); } },
  'event-pages-3.png': site('/', { clip: { x: 0, y: 0, width: 1440, height: 860 } }),

  'registration-forms-1.png': kb('form-edit-01.png', { clip: undefined }),
  'registration-forms-2.png': kb('form-logic-01.png'),
  'registration-forms-3.png': site('/register', { width: 1100, height: 820 }),

  'tickets-payments-1.png': { url: at('/tickets.html'), do: tab('Tickets'), clip: W() },
  'tickets-payments-2.png': kb('tickets-phases-01.png'),
  'tickets-payments-3.png': kb('reconciliation-01.png', { clip: W() }),

  'invitations-1.png': { url: at('/invitations.html'), settle: 1500, clip: W(820, 480) },
  'invitations-2.png': { url: at('/invitations.html'), settle: 1500, clip: W() },
  'invitations-3.png': kb('invitations-templates-01.png', { maxH: 900 }),

  'exhibitor-applications-1.png': { url: at('/exhibits.html'), settle: 1500, clip: W() },
  'exhibitor-applications-2.png': kb('exhibitors-listing-01.png', { clip: W() }),
  'exhibitor-applications-3.png': kb('exhibitors-entitle-01.png'),

  'floor-plan-1.png': kb('floorplan-booths-02.png', { clip: W() }),
  'floor-plan-2.png': kb('floorplan-booth-01.png'),
  'floor-plan-3.png': site('/floorplan', { settle: 4000, clip: { x: 0, y: 0, width: 1440, height: 860 } }),

  'share-cards-1.png': kb('share-card-01.png', { clip: W() }),
  'share-cards-2.png': kb('share-card-01.png', { clip: W(700, 440) }),
  'share-cards-3.png': kb('share-card-01.png', { clip: W(560, 1100) }),

  'abstracts-submissions-1.png': { url: at('/submissions.html'), settle: 1500, do: tab('Submissions'), clip: W() },
  'abstracts-submissions-2.png': kb('submissions-calls-01.png', { clip: W() }),
  'abstracts-submissions-3.png': kb('submissions-decisions-01.png', { clip: W() }),

  'group-registration-1.png': kb('group-registration-01.png'),
  'group-registration-2.png': site('/register', phone),
  'group-registration-3.png': { url: at('/attendees.html'), clip: W() },

  // ── run ──
  'check-in-1.png': { url: at('/checkin.html'), do: async (page, h) => { await h.fakeCamera(); await h.click('Scan'); await h.wait(4500); }, clip: W() },
  'check-in-2.png': { url: at('/checkin.html'), do: async (page, h) => { await page.type('#q', 'Reem'); await h.wait(1800); }, clip: W() },
  'check-in-3.png': kb('program-checkin-01.png', { clip: W() }),

  'badges-print-kiosk-1.png': kb('badges-design-01.png', { clip: undefined }),
  'badges-print-kiosk-2.png': kb('badges-kiosk-01.png'),
  'badges-print-kiosk-3.png': kb('badges-assign-01.png', { maxH: 640 }),

  'lead-capture-1.png': kb('exhibitor-capture-01.png'),
  'lead-capture-2.png': kb('exhibitor-leads-01.png'),
  'lead-capture-3.png': kb('leads-review-01.png', { clip: W() }),

  'meetings-1.png': kb('meetings-01.png', { clip: W() }),
  'meetings-2.png': { url: at('/meetings.html'), settle: 1500, clip: W(820, 500) },
  'meetings-3.png': { url: '@/', anon: true, ...phone, do: mine('/meetings') },

  'whatsapp-campaigns-1.png': kb('whatsapp-templates-01.png'),
  'whatsapp-campaigns-2.png': kb('email-campaign-01.png'),
  'whatsapp-campaigns-3.png': kb('email-templates-01.png', { clip: undefined }),

  'seating-1.png': kb('seating-01.png', { clip: undefined }),
  'seating-2.png': { url: at('/seating.html'), settle: 1800, clip: W() },
  'seating-3.png': { url: '@/', anon: true, ...phone, do: mine('/seating') },

  'engagement-1.png': kb('leaderboard-01.png', { clip: W() }),
  'engagement-2.png': kb('trivia-01.png', { clip: W() }),
  'engagement-3.png': kb('store-01.png', { clip: W() }),

  'venue-maps-1.png': kb('venue-01.png', { clip: undefined }),
  'venue-maps-2.png': site('/floorplan', { settle: 4000, ...phone }),
  'venue-maps-3.png': { url: at('/venue.html'), settle: 2500, do: async (p, h) => { await h.click('Street map'); await h.wait(4000); } },

  'door-sales-1.png': { url: at('/reports.html'), do: async (p, h) => { await h.click('Orders & revenue'); await h.wait(1500); }, clip: W() },
  'door-sales-2.png': { url: at('/tickets.html'), clip: W() },
  'door-sales-3.png': { url: at('/reports.html'), do: async (p, h) => { await h.click('Orders & revenue'); await h.wait(1500); }, clip: W(820, 560) },

  'networking-1.png': kb('matchmaking-01.png', { clip: W() }),
  'networking-2.png': { url: '@/', anon: true, ...phone, do: async (page, h) => { await mine('/meetings')(page, h); await h.click('People'); await h.wait(1500); } },
  'networking-3.png': kb('chat-01.png', { clip: W() }),

  'workforce-1.png': { url: at('/workforce.html'), settle: 1500, clip: W() },
  'workforce-2.png': { url: at('/workforce.html'), do: tab('Live'), clip: W() },
  'workforce-3.png': { url: at('/workforce.html'), do: tab('Payroll'), clip: W() },
  // Vendors: data from scripts/fixtures/seed-demo-vendors.mjs, with the event moved
  // a few weeks ahead so due dates read as the run-up rather than all late.
  'vendors-1.png': { url: at('/vendors.html'), settle: 1500, clip: W() },
  'vendors-2.png': { url: at('/vendors.html'), do: async (page, h) => { await h.click('Nile Table Catering', 'tr, b'); await h.wait(1500); }, clip: W() },
  'vendors-3.png': { url: at('/vendors.html'), do: tab('Payments'), clip: W() },

  'competitions-1.png': { url: at('/competitions.html'), do: (p, h) => h.click('Open'), clip: W() },
  'competitions-2.png': { url: at('/competitions.html'), do: (p, h) => h.click('Open'), clip: '.round[data-round] ~ .round[data-round]', maxH: 900 },
  'competitions-3.png': { url: at('/competitions.html'), do: (p, h) => h.click('Open'), clip: '.round[data-round]', maxH: 900 },

  // ── repeat ──
  'programme-sessions-1.png': kb('program-sessions-01.png', { clip: W() }),
  'programme-sessions-2.png': { url: at('/program.html'), settle: 1500, clip: W() },
  'programme-sessions-3.png': { url: '@/', anon: true, ...phone, do: mine('/agenda') },

  'surveys-1.png': { url: at('/surveys.html'), clip: W() },
  'surveys-2.png': { url: at('/surveys.html'), settle: 1500, clip: W(820, 560) },
  'surveys-3.png': { url: '@/', anon: true, ...phone, do: async (page, h) => {
    const { rows: [sv] } = await h.pool.query(`SELECT id FROM surveys WHERE event_id = $1 LIMIT 1`, [h.ev.id]);
    await mine('/survey/' + sv.id)(page, h);
  } },

  'certificates-1.png': { url: at('/badge-designer.html'), do: async (p, h) => { await h.click('Certificate of attendance'); await h.wait(1200); } },
  'certificates-2.png': { url: at('/badge-designer.html'), do: async (p, h) => { await h.click('Certificate of attendance'); await h.wait(1200); }, clip: W(820, 300) },
  'certificates-3.png': { url: '@/', anon: true, ...phone, do: mine('/certificate') },

  'reports-1.png': kb('analytics-01.png', { clip: W() }),
  'reports-2.png': kb('reports-export-01.png', { clip: W() }),
  'reports-3.png': { url: at('/insights.html'), settle: 2000, clip: W() },

  'data-export-1.png': kb('attendees-export-01.png', { clip: W() }),
  'data-export-2.png': kb('attendees-gdpr-01.png'),
  'data-export-3.png': kb('reports-export-01.png', { clip: W(820, 300) }),

  'attendee-history-1.png': { url: at('/segments.html'), settle: 1500, clip: W(520) },
  'attendee-history-2.png': { url: at('/segments.html'), settle: 1500, do: async (p, h) => { await h.click('Edit'); await h.wait(1200); }, clip: W() },
  'attendee-history-3.png': kb('attendees-edit-01.png'),

  'webhooks-api-1.png': { url: at('/webhooks.html'), settle: 1500, clip: W() },
  'webhooks-api-2.png': { url: at('/webhooks.html'), settle: 1500, clip: W(820, 560) },
  'webhooks-api-3.png': kb('api-keys-01.png'),

  'speaker-portal-1.png': kb('speaker-portal-01.png', { clip: W() }),
  'speaker-portal-2.png': kb('program-speakers-01.png', { clip: W() }),
  'speaker-portal-3.png': kb('program-handouts-01.png'),

  'security-access-1.png': kb('getting-started-roles-01.png', { clip: W() }),
  'security-access-2.png': kb('single-sign-on-01.png'),
  'security-access-3.png': kb('attendees-audit-02.png'),

  // ── the dashboard assistant ──
  'dashboard-assistant-1.png': { url: at('/program.html'), settle: 1500, do: assistant(
    'Move the acute coronary syndrome talk to 11:30 in Hall A',
    ['That is **State of the art: managing acute coronary syndrome in 2026** on day one. Here is the change; nothing moves until you apply it.'],
    { tool: 'propose_session_change', input: async (h) => ({ session_id: await firstSession(h, 'State of the art%'), starts_at_local: '2026-10-21T11:30', ends_at_local: '2026-10-21T12:15', room: 'Hall A' }) }),
    keepAssistant: true, clip: panel },
  'dashboard-assistant-2.png': { url: at('/attendees.html'), settle: 1500, do: assistant(
    'Send the day-two reminder to everyone confirmed',
    ['That is every confirmed attendee. Check the count before you send; nothing goes out until you press the button.'],
    { tool: 'propose_send_campaign', input: async (h) => ({ template_id: await firstCampaign(h), audience: { status: 'confirmed' } }) }),
    keepAssistant: true, clip: panel },
  'dashboard-assistant-3.png': { url: at('/badge-designer.html'), settle: 1500, do: assistant(
    'How do I give speakers a different badge?',
    ['Badges are designed per attendee type. In the **Badge designer**, make a speaker template, then pick it on the Speaker type under Registration → Attendee types. Anyone registered as a speaker prints with it from then on, at the kiosk too.']),
    keepAssistant: true, clip: panel },
};
