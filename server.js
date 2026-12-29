import { config } from 'dotenv';
config(); // must run before any local module that reads process.env at import time (auth.js, etc.)

console.log('=== Server starting ===');
console.log('Node version:', process.version);
console.log('ENVIRONMENT (non-secret keys):', Object.keys(process.env).filter(k => !['DATABASE_URL','JWT_SECRET','ADMIN_PASSWORD','MANDRILL_API_KEY'].includes(k)).join(', '));

import express from 'express';
import pg from 'pg';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import path from 'path';
import { fileURLToPath } from 'url';

import { resolveEvent, requireTenantUser, roleGate, readToken } from './auth.js';
import { baseDomain, isNoCrawlHost } from './lib/deployment.js';
import { clientHostMiddleware, redirectToClientDomain, recheckWhiteLabel } from './lib/white-label.js';
import { whiteLabelRoutes, whiteLabelAdminRoutes } from './routes/white-label.js';
import { isPublicPath } from './lib/public-files.js';
import { readdirSync } from 'fs';
import adminRoutes from './routes/admin.js';
import tenantRoutes from './routes/tenant.js';
import pagesRoutes from './routes/pages.js';
import formsRoutes from './routes/forms.js';
import registrantsRoutes from './routes/registrants.js';
import teamRoutes from './routes/team.js';
import programRoutes from './routes/program.js';
import { ticketsAdminRoutes, paymentsPublicRoutes, expireHolds, loadOffer, runAddonWaitlist } from './routes/tickets.js';
import { sendDueTourRecaps } from './demo-requests.js';
import { personalizeAdminRoutes, personalizePublicRoutes } from './routes/personalize.js';
import insightsAdminRoutes from './routes/insights.js';
import { settingsOf, withConsentBanner, withClarity, visitorContext, recordExposure, isCrawler, pruneVisitorEvents } from './personalize.js';
import { draftForResume, runRecovery } from './recovery.js';
import { verifyMandrill, recordMandrillEvents } from './mandrill-webhook.js';
import packagesRoutes from './routes/packages.js';
import exhibitRoutes from './routes/exhibit.js';
import exhibitAdminRoutes from './routes/exhibit-admin.js';
import realEstateRoutes, { loadRealEstateProjects } from './routes/real-estate.js';
import floorPlanRoutes, { boothShareMeta } from './routes/floorplan.js';
import realEstateAdminRoutes from './routes/real-estate-admin.js';
import seatingAdminRoutes from './routes/seating-admin.js';
import { auditTrail } from './audit.js';
import ssoRoutes, { ssoConfigured } from './routes/sso.js';
import seatingRoutes, { loadSeatingPlan } from './routes/seating.js';
import { renderSeatingPlanHtml } from './seating-renderer.js';
import venueAdminRoutes from './routes/venue-admin.js';
import venueRoutes, { loadVenueMap } from './routes/venue.js';
import { renderVenueMapHtml } from './venue-map-renderer.js';
import { renderVenueViewerHtml } from './venue-viewer-renderer.js';
import { appLink } from './app-links.js';
// Venue Maps 2.0. venue-studio.js is the authoring surface (docs/VENUE_MAPS_2_SPEC.md
// s4) — mounted here even before it lands, matching the venueAdminRoutes mount below.
import venueStudioRoutes from './routes/venue-studio.js';
import venueStaffRoutes from './routes/venue-staff.js';
import beaconFleetAdminRoutes from './routes/beacon-fleet-admin.js';
import venueRuntimeRoutes, { runVenueRetention } from './routes/venue-runtime.js';
import surveysAdminRoutes from './routes/surveys-admin.js';
import segmentsRoutes from './routes/segments.js';
import offersAdminRoutes from './routes/offers-admin.js';
import surveysRoutes, { loadSurvey } from './routes/surveys.js';
import { renderOfferHtml } from './offer-renderer.js';
import { renderSurveyHtml } from './survey-renderer.js';
import certificatesRoutes, { loadCertificates, certificateFor, attendanceFor, certificateValues } from './routes/certificates.js';
import { renderCertificatesHtml } from './certificate-renderer.js';
import agendaRoutes, { loadAgenda } from './routes/agenda.js';
import groupRoutes from './routes/group.js';
import { attendeeViewer } from './attendee-auth.js';
import { renderGroupHtml } from './group-renderer.js';
import { loadParty } from './group-registration.js';
import attendeeRoutes, { loadResponses } from './routes/attendee.js';
import { renderAgendaHtml } from './agenda-renderer.js';
import meetingsRoutes, { meetingsAdminRoutes } from './routes/meetings.js';
import matchmakingAdminRoutes from './routes/matchmaking.js';
import leaderboardAdminRoutes from './routes/leaderboard.js';
import steeringAdminRoutes from './routes/steering-admin.js';
import announcementsRoutes, { announcementsAdminRoutes } from './routes/announcements.js';
import triviaRoutes, { triviaAdminRoutes, dispatchDueTrivia } from './routes/trivia.js';
import competitionRoutes, { competitionsAdminRoutes } from './routes/competitions.js';
import { workforceRoutes, runWorkforceRetention } from './routes/workforce.js';
import { workforcePublicRoutes } from './routes/workforce-public.js';
import { renderStaffApplyHtml, renderStaffAppHtml, renderAgencyHtml, staffManifest, STAFF_SW } from './workforce-renderer.js';
import { workforceOpsRoutes, runWorkforceDocAlerts } from './routes/workforce-ops.js';
import { runWorkforceAlerts } from './workforce-live.js';
import { supplierRoutes } from './routes/suppliers.js';
import { supplierPublicRoutes } from './routes/suppliers-public.js';
import { renderVendorHtml } from './supplier-renderer.js';
import { runSupplierAlerts, runSupplierDigest } from './supplier-service.js';
import photoHubRoutes from './routes/photo-hub.js';
import activityRoutes from './routes/activities.js';
import activitiesAdminRoutes from './routes/activities-admin.js';
import storeRoutes from './routes/store.js';
import storeAdminRoutes from './routes/store-admin.js';
import photoHubAdminRoutes from './routes/photo-hub-admin.js';
import sponsorsRoutes, { sponsorsAdminRoutes } from './routes/sponsors.js';
import webhooksAdminRoutes from './routes/webhooks.js';
import { retryWebhooks } from './webhooks.js';
import { renderMeetingsHtml } from './meetings-renderer.js';
import { meetingSettings } from './meetings.js';
import liveRoutes, { loadLive } from './routes/live.js';
import liveAdminRoutes from './routes/live-admin.js';
import { renderLiveHtml } from './live-renderer.js';
import { renderBadge, loadResponsesByKey } from './badges.js';
import { renderRealEstateHtml } from './real-estate-renderer.js';
import exhibitorPortalRoutes from './routes/exhibitor-portal.js';
import exhibitorLeadsRoutes from './routes/exhibitor-leads.js';
import exhibitorMobileAuthRoutes from './routes/exhibitor-mobile.js';
import speakerPortalRoutes from './routes/speaker-portal.js';
import networkingRoutes from './routes/networking.js';
import steeringRoutes from './routes/steering.js';
import { runSteeringSweep } from './steering-pace.js';
import huntRoutes, { huntAdminRoutes } from './routes/hunts.js';
import exhibitorProductsRoutes from './routes/exhibitor-products.js';
import vacanciesRoutes, { loadJobBoard, loadInterests, appliedKeys } from './routes/vacancies.js';
import { renderJobsHtml } from './jobs-renderer.js';
import { LEVELS, JOB_TYPES, applicationsOpen } from './vacancies.js';
import integrationRoutes from './routes/integrations.js';
import attendeeMobileAuthRoutes from './routes/attendee-mobile.js';
import unifiedAuthRoutes from './routes/auth-unified.js';
import submissionsAdminRoutes from './routes/submissions-admin.js';
import reviewAdminRoutes from './routes/review-admin.js';
import submissionsProgramRoutes from './routes/submissions-program.js';
import judgingRoutes from './routes/judging.js';
import submissionsMobileAuthRoutes from './routes/submissions-mobile.js';
import submitRoutes from './routes/submit.js';
import reviewRoutes from './routes/review.js';
import { renderSubmitPortalHtml, renderSubmitGateHtml } from './submit-portal-renderer.js';
import { renderPublicSubmitHtml } from './submit-public-renderer.js';
import { renderReviewPortalHtml, renderReviewGateHtml } from './review-portal-renderer.js';
import {
  redeemLink, issueSubmissionSession, readSubmissionToken, clearSubmissionSession,
} from './submission-auth.js';
import appLinksRoutes from './routes/applinks.js';
import marketingRoutes from './routes/marketing.js';
import chatRoutes from './routes/chat.js';
import { redeemToken, issueExhibitorSession, readExhibitorToken, clearExhibitorSession } from './exhibitor-auth.js';
import { renderExhibitorPortalHtml, renderExhibitorGateHtml } from './exhibitor-portal-renderer.js';
import { redeemSpeakerToken, issueSpeakerSession, readSpeakerToken, clearSpeakerSession } from './speaker-auth.js';
import { renderSpeakerPortalHtml, renderSpeakerGateHtml } from './speaker-portal-renderer.js';
import { renderExhibitHtml, renderTransferHtml } from './exhibit-renderer.js';
import { generateQrCodePng } from './email.js';
import { listExhibitPackages } from './routes/exhibit.js';
import { decryptJson } from './crypto-util.js';
import { accountFor } from './payments/manual-transfer.js';
import { processScheduledEmails, sendRawEmail } from './email-templates.js';
import { sendDueRequirementReminders } from './exhibitor-emails.js';
import { handleWebhook as waHandleWebhook, dispatchDueCampaigns, sendWhatsAppTicket } from './whatsapp.js';
import { verifyWebhookSignature as waVerifyWebhookSignature } from './lib/whatsapp/onboarding.js';
import { allowedOrigin, parseExtraOrigins } from './lib/cors-origin.js';
import whatsappCampaignsRoutes from './routes/whatsapp-campaigns.js';
import invitationsRoutes from './routes/invitations.js';
import leadsRoutes from './routes/leads.js';
import careerReportRoutes from './routes/career-report.js';
import badgeRoutes from './routes/badges.js';
import reportsRoutes from './routes/reports.js';
import whatsappConnectRoutes from './routes/whatsapp-connect.js';
import knowledgeRoutes from './routes/knowledge.js';
import { siteCopyPublicRoutes, siteCopyAdminRoutes } from './routes/site-copy.js';
import { outreachAdminRoutes, outreachPublicRoutes } from './routes/outreach.js';
import { eventhubRoutes } from './routes/eventhub.js';
import { hubAdminRoutes, runHubSweep } from './routes/hub-admin.js';
import { runOutreach } from './outreach.js';
import { createMetaRouter } from './routes/meta.js';
import { createMetaReadRouter } from './routes/meta-read.js';
import { createMetaWriteRouter } from './routes/meta-write.js';
import { makeRequireMetaEnabled } from './lib/meta/require-meta-enabled.js';
import { acceptInvitation, declineInvitation, sendInvitedConfirmation, inviteForPrefill, renderInviteResultPage } from './invitations.js';
import publicRoutes, { typeSeatsTaken } from './routes/public.js';
import assistantRoutes from './routes/assistant.js';
import { renderLandingPage } from './landing-template.js';
import { renderPageHtml, hasSectionPages, loadPage, loadProgramData, loadExhibitData } from './section-renderer.js';
import { renderFormHtml, renderPaymentReturnHtml } from './form-renderer.js';
import shareRoutes, { shareAdminRoutes, shareOffer } from './routes/share.js';
import { reportError } from './error-reporting.js';
import postersRoutes, { posterGalleryPage } from './routes/posters.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const app = express();
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

// Test database connection on startup (non-failing, non-blocking)
console.log('Testing database connection...');
pool.query('SELECT NOW()', (err, res) => {
  if (err) {
    console.error('Database connection failed on startup:', err);
  } else {
    console.log('Database connected successfully');
  }
});

// Fallback event for requests with no matching subdomain (bare domain,
// the *.run.app URL, localhost) - keeps the existing live event working
// without interruption while the multi-tenant layer is built on top.
const FALLBACK_EVENT_ID = process.env.EVENT_ID;
// ADMIN_PASSWORD is deliberately gone. It was a single platform-wide secret
// that bypassed tenant scoping on the public router, and it defaulted to the
// literal string 'evenclo-demo' whenever the env var was absent. The
// `admin-password` entry in Secret Manager and cloudbuild.yaml can be retired.

// Cloud Run sits behind a load balancer that terminates TLS. Without this,
// req.protocol is always 'http' and req.ip is the LB's address rather than the
// visitor's — which was silently writing the wrong IP onto every registrant.
//
// 2 hops, not `true`: the global LB writes X-Forwarded-For as
// `<whatever the client sent>, <client ip>, <LB ip>`, and `true` took the
// LEFTMOST entry — the one the client types — so a forged header gave every
// request a fresh rate-limit bucket. Trusting the socket and the LB's own entry
// lands on the address the LB actually saw. The run.app URL is not reachable
// (ingress is LB-only), so there is no second path with a different hop count.
app.set('trust proxy', 2);

// CORS was `origin: true`, which reflects whatever Origin the caller sends and,
// with credentials:true, lets ANY website read authenticated responses from our
// API. Now an allowlist: our own domains, the Cloud Run URL, and localhost for
// development. Requests with no Origin (server-to-server, curl, native mobile
// apps using the Bearer scheme) are unaffected — CORS is a browser control.
//
// NOTE: this does NOT stop a tenant's own subdomain, which is deliberately
// allowed here and is same-site with the dashboard. See SECURITY-NOTES.md —
// closing that needs the public pages moved to a separate domain.
const CORS_EXTRA = parseExtraOrigins(process.env.CORS_ALLOWED_ORIGINS);
app.use(cors((req, cb) => cb(null, {
  credentials: true,
  // Reject by omitting the header, not by erroring — an error here turns every
  // blocked cross-origin call into a 500 in our logs.
  origin: allowedOrigin(req.get('origin'), CORS_EXTRA, req.hostname),
})));
// A client's own domain (white label): sets req.clientHost, which auth.js reads
// on every surface, so it comes before all of them.
app.use(clientHostMiddleware(pool));
// Dashboard saves carry whole pages and code overrides; the 100kb default 413s
// them. Public endpoints keep the default. The first parser to run marks the body
// as read, so the global one below skips these requests.
// The audit trail is mounted first (test-audit-coverage holds this); it never
// reads the body, so it does not care that the parser comes after it.
app.use('/dashboard/api', auditTrail(pool));
app.use('/dashboard/api', express.json({ limit: '2mb' }));
// Keep the raw body for the Meta webhook only — its X-Hub-Signature-256 is an
// HMAC over the exact bytes, so a re-serialized req.body would never match.
app.use(express.json({
  verify: (req, res, buf) => {
    if (req.originalUrl && req.originalUrl.startsWith('/internal/webhooks/whatsapp')) req.rawBody = buf;
  },
}));
app.use(cookieParser());

// ---------- www -> bare domain redirect ----------
app.use((req, res, next) => {
  const host = (req.hostname || '').toLowerCase();
  if (host === `www.${baseDomain()}`) {
    return res.redirect(301, `https://${baseDomain()}${req.originalUrl}`);
  }
  next();
});

// ---------- robots.txt for the app, API and staging hosts ----------
// Above everything host-specific so no later mount can answer first. Event
// subdomains and production's other hosts fall through (next) untouched.
app.get('/robots.txt', (req, res, next) => {
  if (!isNoCrawlHost(req.hostname) && req.clientHost?.kind !== 'dashboard') return next();
  res.type('text/plain').send('User-agent: *\nDisallow: /\n');
});

// ---------- dashboard subdomain root redirect ----------
app.get('/', (req, res, next) => {
  const host = (req.hostname || '').toLowerCase();
  if (host === `dashboard.${baseDomain()}` || req.clientHost?.kind === 'dashboard') {
    return res.redirect('/dashboard');
  }
  // app.* exists only for App Links (/.well-known/*, /o). Its root used to serve
  // the initial commit's demo page; a person who lands there wants the site.
  if (host === `app.${baseDomain()}`) {
    return res.redirect(301, `https://${baseDomain()}/`);
  }
  next();
});

// ---------- public knowledge base (knowledge.evenclo.com) ----------
// Mounted here on purpose: above resolveEvent, so the help center never depends
// on event resolution or EVENT_ID, and above /:pageSlug and express.static('.'),
// so '/' on that host serves the help center rather than a static file. The router
// host-gates itself and next()s on every other host.
app.use(knowledgeRoutes());

// ---------- EventHub (eventhub.evenclo.com) ----------
// evenclo's directory of event agencies and freelancers. Above resolveEvent and
// the static handler for the knowledge base's reasons; host-gated, and it 404s
// anything it does not answer on its own host.
app.use(eventhubRoutes(pool));

// ---------- evenclo.com's own copy ----------
// The public half of the copy desk. Above resolveEvent for the same reason the
// help centre is: evenclo.com is not an event subdomain, and the marketing site
// must not depend on one resolving. Read cross-origin by the landing page,
// which lib/cors-origin.js already allows and which sends no credentials.
app.use(siteCopyPublicRoutes(pool));

// ---------- "I'm attending" posts ----------
// On the dashboard host, above resolveEvent: LinkedIn and X return a sign-in
// only to a pre-registered URL, so every event's popup comes back here.
app.use(shareRoutes(pool));

// ---------- internal admin (employee-only) ----------
// auditTrail BEFORE the routers, on both admin surfaces: coverage of the audit
// trail is a property of this mounting order, not of ~370 route handlers each
// remembering to call a helper. scripts/test-audit-coverage.mjs holds the
// order. The middleware writes one row per successful mutating request; the
// explicit auditLog() calls inside routers are the richer entries on top.
app.use('/admin/api', auditTrail(pool));
app.use('/admin/api', adminRoutes(pool));
app.use('/admin/api', siteCopyAdminRoutes(pool));
app.use('/admin/api', outreachAdminRoutes(pool));
app.use('/admin/api', whiteLabelAdminRoutes(pool));   // client domains, email and app, per tenant
app.use('/admin/api', hubAdminRoutes(pool));          // EventHub: review, search, shortlists, requests, client waitlist
app.use('/admin/api', beaconFleetAdminRoutes(pool));

// ---------- tenant dashboard (tenant-user-only) ----------
// (auditTrail is mounted on /dashboard/api above the body parser.)
// SSO mounts only when the WorkOS keys exist -- the assertMetaConfig pattern.
// Without them the login page simply never shows the SSO path, and this deploy
// is inert.
if (ssoConfigured()) app.use('/dashboard/api', ssoRoutes(pool));
app.use('/dashboard/api', tenantRoutes(pool));
app.use('/dashboard/api', shareAdminRoutes(pool));
app.use('/dashboard/api', pagesRoutes(pool));
app.use('/dashboard/api', formsRoutes(pool));
app.use('/dashboard/api', registrantsRoutes(pool));
app.use('/dashboard/api', teamRoutes(pool));
app.use('/dashboard/api', whiteLabelRoutes(pool));       // client domains, email and app (per tenant switch)
app.use('/dashboard/api', programRoutes(pool));
app.use('/dashboard/api', ticketsAdminRoutes(pool));
app.use('/dashboard/api', personalizeAdminRoutes(pool));  // consent, landing variants, recovery
app.use('/dashboard/api', insightsAdminRoutes(pool));     // forecasts and suggested actions
app.use('/dashboard/api', packagesRoutes(pool));
app.use('/dashboard/api', exhibitAdminRoutes(pool));
app.use('/dashboard/api', realEstateAdminRoutes(pool));
app.use('/dashboard/api', seatingAdminRoutes(pool));
app.use('/dashboard/api', venueAdminRoutes(pool));
app.use('/dashboard/api', venueStudioRoutes(pool));
app.use('/dashboard/api', venueStaffRoutes(pool));
app.use('/dashboard/api', surveysAdminRoutes(pool));
app.use('/dashboard/api', segmentsRoutes(pool));
app.use('/dashboard/api', offersAdminRoutes(pool));
app.use('/dashboard/api', liveAdminRoutes(pool));
app.use('/dashboard/api', whatsappCampaignsRoutes(pool));
app.use('/dashboard/api', invitationsRoutes(pool));
app.use('/dashboard/api', leadsRoutes(pool));
app.use('/dashboard/api', careerReportRoutes(pool));   // career fairs: the outcome report
app.use('/dashboard/api', badgeRoutes(pool));
app.use('/dashboard/api', reportsRoutes(pool));
app.use('/dashboard/api', whatsappConnectRoutes(pool));
app.use('/dashboard/api', meetingsAdminRoutes(pool));
app.use('/dashboard/api', matchmakingAdminRoutes(pool));
app.use('/dashboard/api', leaderboardAdminRoutes(pool));
app.use('/dashboard/api', steeringAdminRoutes(pool));   // attendee steering: forecast, goals, report
app.use('/dashboard/api', huntAdminRoutes(pool));       // treasure hunts (steering v2)
app.use('/dashboard/api', announcementsAdminRoutes(pool));
app.use('/dashboard/api', triviaAdminRoutes(pool));
app.use('/dashboard/api', competitionsAdminRoutes(pool));
app.use('/dashboard/api', workforceRoutes(pool));
app.use('/dashboard/api', supplierRoutes(pool));          // vendors: suppliers, modules, tasks, payments (per tenant switch)
app.use('/dashboard/api', workforceOpsRoutes(pool));       // live board, payroll, agencies, training, documents          // staff pool, shifts (per tenant switch)
app.use('/dashboard/api', photoHubAdminRoutes(pool));
app.use('/dashboard/api', storeAdminRoutes(pool));
app.use('/dashboard/api', activitiesAdminRoutes(pool));
app.use('/dashboard/api', sponsorsAdminRoutes(pool));
app.use('/dashboard/api', webhooksAdminRoutes(pool));
app.use('/dashboard/api', submissionsAdminRoutes(pool));
app.use('/dashboard/api', reviewAdminRoutes(pool));
app.use('/dashboard/api', submissionsProgramRoutes(pool));
app.use('/dashboard/api', assistantRoutes(pool));        // the dashboard assistant: reads, and proposes changes the user confirms

// Meta (Facebook/Instagram) ads integration — only mounts if the Meta app
// secrets are configured (lib/meta/config.js#assertMetaConfig); missing
// config disables the feature instead of crashing the server on boot.
try {
  const metaDeps = {
    db: pool,
    requireAuth: (req, res, next) => requireTenantUser(req, res, () => { req.tenantId = req.user.tenant_id; next(); }),
    requireRole: (...roles) => roleGate(pool, (req, role) => roles.includes(role) || role === 'owner'),
    requireMetaEnabled: makeRequireMetaEnabled(pool),
  };
  app.use('/dashboard/api/meta', createMetaRouter(metaDeps));
  app.use('/dashboard/api/meta', createMetaReadRouter(metaDeps));
  app.use('/dashboard/api/meta', createMetaWriteRouter(metaDeps));
  console.log('Meta ads integration mounted at /dashboard/api/meta');
} catch (err) {
  console.warn('Meta ads integration disabled:', err.message);
}

// ── Health check ──
// The target for a GCP uptime check. Above resolveEvent and answering on any
// host, because the monitor hits the bare Cloud Run URL where no event
// resolves. It touches the database on purpose: a health check that stays
// green while Postgres is unreachable reports that the process is running,
// which is not the question anyone is asking. Cheap enough to poll every
// minute, and it is the one probe that would have told you before the room did.
// NOT `/healthz`: Google's edge intercepts that exact path and answers its own
// branded HTML 404 before the request reaches the container — no `server`
// header, no request-log entry, on production and staging alike. The uptime
// check aimed at it was therefore measuring Google's error page. Every other
// candidate probed (`/health`, `/_health`, `/livez`, `/readyz`, `/status`,
// `/ping`) passes through; the underscore is what keeps this one from ever
// colliding with a tenant's page slug, since `/:pageSlug` is a catch-all and
// slugs are [a-z0-9-].
app.get('/_healthz', async (req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ ok: true });
  } catch (err) {
    reportError(err, { req, kind: 'healthz' });
    res.status(503).json({ ok: false, error: 'database unreachable' });
  }
});

// ── WhatsApp Cloud API webhook ──
// GET = Meta's one-time verification handshake; POST = delivery/read receipts
// and template approval updates. Configure this URL + WHATSAPP_VERIFY_TOKEN
// in the Meta App dashboard (Webhooks -> whatsapp_business_account).
app.get('/internal/webhooks/whatsapp', (req, res) => {
  if (req.query['hub.mode'] === 'subscribe' &&
      req.query['hub.verify_token'] === process.env.WHATSAPP_VERIFY_TOKEN) {
    return res.send(req.query['hub.challenge']);
  }
  res.status(403).end();
});
app.post('/internal/webhooks/whatsapp', (req, res) => {
  res.status(200).end();                       // ack fast; Meta retries otherwise
  // This endpoint is public and unauthenticated. Now that a payload can mark
  // ANY tenant's templates approved or rejected, an unsigned body must not be
  // trusted — verify Meta's HMAC before applying anything. If the app secret
  // isn't configured we can't verify, so we don't apply.
  if (!waVerifyWebhookSignature(req.rawBody, req.get('x-hub-signature-256'))) {
    console.warn(process.env.META_APP_SECRET
      ? 'wa webhook: rejected payload with a bad X-Hub-Signature-256'
      : 'wa webhook: META_APP_SECRET is not set, so no payload can be verified — every receipt and template update is being dropped. Set it to enable the webhook.');
    return;
  }
  waHandleWebhook(pool, req.body || {});
});

// Mandrill opens and clicks (mandrill-webhook.js), for subject-line tests.
// Dormant until MANDRILL_WEBHOOK_KEY and MANDRILL_WEBHOOK_URL are set; Mandrill
// checks the URL with a HEAD before it will save the webhook.
app.head('/internal/webhooks/mandrill', (req, res) => res.status(200).end());
app.post('/internal/webhooks/mandrill', express.urlencoded({ extended: false, limit: '5mb' }), async (req, res) => {
  const key = process.env.MANDRILL_WEBHOOK_KEY, url = process.env.MANDRILL_WEBHOOK_URL;
  // Mandrill test-POSTs the URL before it shows the key, so with no key yet
  // this must answer 200, and records nothing: nothing it cannot verify is kept.
  if (!key || !url) return res.status(200).json({ recorded: 0 });
  if (!verifyMandrill(key, url, req.body || {}, req.get('X-Mandrill-Signature'))) return res.status(401).end();
  try {
    let events = [];
    try { events = JSON.parse(req.body.mandrill_events || '[]'); } catch (e) {}
    res.json({ recorded: await recordMandrillEvents(pool, events) });
  } catch (err) { reportError(err, { kind: 'mandrill-webhook' }); res.status(500).end(); }
});

// Every scheduled job, once. Each gets an /internal/cron/<path> endpoint for
// Cloud Scheduler (X-Cron-Key = CRON_KEY) and a slot in the opportunistic
// fallback below. Every job is safe to overlap with itself — each claims its
// work with a conditional UPDATE or FOR UPDATE SKIP LOCKED — so a Scheduler run
// racing the fallback, or two instances' fallbacks, still does the work once.
//   - drafts-recover also prunes visitor_events older than 180 days.
//   - steering-pace also brings every open treasure hunt up to date.
//   - venue-retention drops samples 30 days after their event, never mid-show.
//   - expire-holds frees lapsed ticket, booth and product holds; a booth stays
//     'held' until it runs.
const CRON_JOBS = [
  { path: 'process-scheduled-emails',      run: async () => ({ processed: await processScheduledEmails(pool) }) },
  { path: 'dispatch-whatsapp-campaigns',   run: async () => ({ dispatched: await dispatchDueCampaigns(pool) }) },
  { path: 'dispatch-trivia',               run: async () => ({ sent: await dispatchDueTrivia(pool) }) },
  { path: 'steering-pace',                 run: () => runSteeringSweep(pool) },
  { path: 'remind-exhibitor-requirements', run: async () => ({ reminded: await sendDueRequirementReminders(pool) }) },
  { path: 'drafts-recover',                run: async () => { await pruneVisitorEvents(pool); return runRecovery(pool); } },
  { path: 'venue-retention',               run: () => runVenueRetention(pool) },
  { path: 'expire-holds',                  run: () => expireHolds(pool) },
  { path: 'addon-waitlist',                run: () => runAddonWaitlist(pool) },
  { path: 'webhook-retries',               run: () => retryWebhooks(pool) },
  { path: 'tour-recaps',                   run: async () => ({ sent: await sendDueTourRecaps(pool) }) },
  { path: 'workforce-retention',           run: () => runWorkforceRetention(pool) },
  { path: 'workforce-alerts',              run: () => runWorkforceAlerts(pool) },
  { path: 'workforce-documents',           run: () => runWorkforceDocAlerts(pool, sendRawEmail) },
  { path: 'supplier-alerts',               run: () => runSupplierAlerts(pool) },
  { path: 'supplier-digest',               run: () => runSupplierDigest(pool) },
  { path: 'outreach',                      run: () => runOutreach(pool) },
  { path: 'eventhub',                      run: () => runHubSweep(pool) },
  { path: 'white-label',                   run: () => recheckWhiteLabel(pool) },
];

// When each job last ran, per job. One shared stamp let Scheduler calling two
// jobs every five minutes switch the fallback off for all the others, which then
// never ran at all.
const cronLastRun = new Map();

for (const job of CRON_JOBS) {
  app.post(`/internal/cron/${job.path}`, async (req, res) => {
    const secret = process.env.CRON_KEY;
    if (!secret || req.get('X-Cron-Key') !== secret) return res.status(401).json({ error: 'unauthorized' });
    cronLastRun.set(job.path, Date.now());
    try { res.json(await job.run()); }
    catch (err) { reportError(err, { req, kind: `cron:${job.path}` }); res.status(500).json({ error: err.message }); }
  });
}

// Fallback: request traffic runs any job that has not run in 5 minutes, so due
// work still happens for jobs Scheduler does not call. A job Scheduler does
// call keeps its own stamp fresh and stays off the serving path — which matters
// on check-in day, when it would otherwise compete with the door for the
// instance's CPU and pool connections.
app.use((req, res, next) => {
  const now = Date.now();
  for (const job of CRON_JOBS) {
    if (now - (cronLastRun.get(job.path) || 0) <= 5 * 60 * 1000) continue;
    cronLastRun.set(job.path, now);
    job.run().catch(err => reportError(err, { kind: `cron:${job.path}` }));
  }
  next();
});

// Exhibitor app sign-in is NOT event-scoped — the account says which event it
// belongs to — so it mounts above resolveEvent and answers on any host,
// including dashboard.evenclo.com where no event resolves.
// The machine API. Mounted here, above resolveEvent, for the same reason the
// mobile auth routes are: an automation tool authenticates as the tenant and
// names the event by id, never by subdomain.
app.use('/api/v1', integrationRoutes(pool));
app.use('/api', exhibitorMobileAuthRoutes(pool));   // mobile exhibitor sign-in (Bearer)
app.use('/api', attendeeMobileAuthRoutes(pool));    // mobile attendee sign-in (Bearer)
app.use('/api', unifiedAuthRoutes(pool));           // one sign-in for every role, both apps (email first)
app.use('/api', submissionsMobileAuthRoutes(pool)); // mobile reviewer/judge/author sign-in (Bearer)
// The "get a demo" form on evenclo.com. Same reason: whoever fills it in has no
// event and no tenant yet, and it posts to the bare domain.
app.use('/api', marketingRoutes(pool));             // public demo requests
// The opt-out link in evenclo's own sales emails (outreach.js); it answers on
// the dashboard host, which no event resolves.
app.use(outreachPublicRoutes(pool));
// The sales assistant on the same site, filing leads through the same table.
app.use('/api', chatRoutes(pool));                  // public site chatbot (SSE)
// App Links / Universal Links: the two well-known files and the /o opener.
// Above resolveEvent on purpose — they must answer on every host, including
// app.evenclo.com where no event resolves.
app.use(appLinksRoutes());

// ---------- everything below this line is subdomain-aware ----------
app.use(resolveEvent(pool, FALLBACK_EVENT_ID));
app.use(redirectToClientDomain);

// Public-flow language. An explicit ?lang= wins and is remembered in a cookie —
// that cookie is what carries the language through the registration POST, the
// payment gateway redirect and /register/complete, none of which come back with
// our query string attached. Falls back to the event's own locale.
app.use((req, res, next) => {
  const q = normalizeLangParam(req.query.lang);
  if (q) {
    req.lang = q;
    res.cookie('evc_lang', q, { maxAge: 365 * 24 * 60 * 60 * 1000, sameSite: 'lax', httpOnly: false });
  } else {
    const cookie = normalizeLangParam(req.cookies && req.cookies.evc_lang);
    const eventDefault = req.event && req.event.locale === 'ar' ? 'ar' : 'en';
    req.lang = cookie || eventDefault;
  }
  // An event that opted out of Arabic never renders Arabic, whatever is asked.
  if (req.lang === 'ar' && req.event && req.event.arabic_enabled === false) req.lang = 'en';
  next();
});
function normalizeLangParam(v) { return v === 'ar' || v === 'en' ? v : null; }

// Every public page an event serves carries the consent banner once the event
// has switched personalization on (personalize.js): one wrapper here rather
// than a line in each of twenty renderers. An ?embed=1 frame is inside a page
// that already has it.
app.use((req, res, next) => {
  if (!req.isEventSubdomain || req.method !== 'GET' || req.query.embed === '1'
    || req.path.startsWith('/api/') || !settingsOf(req.event).enabled) return next();
  // The visitor context the page's landing variants match on
  // (landing-variants.js). renderPageHtml reads it off the event and notes
  // which variants it applied; a crawler and a ?preview=1 load get the base page.
  if (!isCrawler(req) && req.query.preview !== '1') {
    req.event = { ...req.event, visitor_ctx: visitorContext(req, res, req.event, baseDomain()) };
  }
  const send = res.send.bind(res);
  res.send = (body) => {
    const page = typeof body === 'string' && /^\s*<!DOCTYPE html/i.test(body);
    if (page && req.event.visitor_ctx) recordExposure(pool, req.event, req.event.visitor_ctx)
      .catch(err => reportError(err, { req, kind: 'variant-exposure' }));
    return send(page ? withConsentBanner(req, req.event, body) : body);
  };
  next();
});

// The organizer's own Microsoft Clarity project (Personalization screen), on
// every public page including ?embed=1 frames, where registration happens.
// Not on kiosks: a recording there is every passer-by at a shared screen.
app.use((req, res, next) => {
  if (!req.isEventSubdomain || req.method !== 'GET' || req.query.kiosk === '1'
    || req.path.startsWith('/api/') || !settingsOf(req.event).clarity_id) return next();
  const send = res.send.bind(res);
  res.send = (body) => send(typeof body === 'string' && /^\s*<!DOCTYPE html/i.test(body) ? withClarity(req, req.event, body) : body);
  next();
});

app.use('/api', publicRoutes(pool));
app.use('/api', personalizePublicRoutes(pool));
app.use('/api', paymentsPublicRoutes(pool));
// The author and reviewer portals. After resolveEvent: an author arrives at
// their congress's own address, and the reviewer session is pinned to it.
app.use('/api', submitRoutes(pool));
app.use('/api', reviewRoutes(pool));
// The judge's phone. Its own router, not part of reviewRoutes: a judge watches
// someone present on a stage, so there is nothing to blind, and an exception
// inside the blinded router is how a fence stops meaning anything.
app.use('/api', judgingRoutes(pool));
// The e-poster hall. Public-facing, so it sits with the other /api readers
// rather than in the blinded review router — by the time a poster is published
// there is nothing left to blind, and the visibility rule it does enforce
// (accepted, notified, gallery on) lives in its own queries.
app.use('/api', postersRoutes(pool));
app.use('/api', exhibitRoutes(pool));
app.use('/api', supplierPublicRoutes(pool));       // the vendor portal (/vendor)
app.use('/api', workforcePublicRoutes(pool));       // staff application form + staff inbox
app.use('/api', realEstateRoutes(pool));
app.use('/api', floorPlanRoutes(pool));
app.use('/api', seatingRoutes(pool));
app.use('/api', venueRoutes(pool));
app.use('/api', venueRuntimeRoutes(pool));
app.use('/api', surveysRoutes(pool));
app.use('/api', certificatesRoutes(pool));
app.use('/api', agendaRoutes(pool));
app.use('/api', groupRoutes(pool));
app.use('/api', attendeeRoutes(pool));
app.use('/api', meetingsRoutes(pool));
app.use('/api', announcementsRoutes(pool));
app.use('/api', triviaRoutes(pool));
app.use('/api', competitionRoutes(pool));
app.use('/api', photoHubRoutes(pool));
app.use('/api', storeRoutes(pool));
app.use('/api', activityRoutes(pool));
app.use('/api', sponsorsRoutes(pool));
app.use('/api', liveRoutes(pool));
app.use('/api', exhibitorPortalRoutes(pool));
app.use('/api', exhibitorLeadsRoutes(pool));
app.use('/api', speakerPortalRoutes(pool));
app.use('/api', networkingRoutes(pool));
app.use('/api', steeringRoutes(pool));       // attendee steering: For You feed, Your day
app.use('/api', huntRoutes(pool));           // treasure hunts: only the next task is ever sent
app.use('/api', exhibitorProductsRoutes(pool));
app.use('/api', vacanciesRoutes(pool));   // career fairs: jobs, the board, applying

// Serve the event's public page(s). Two systems coexist:
//   - NEW: event_pages/event_sections (structured, multi-page) - used if
//        the event has at least one row in event_pages.
//   - LEGACY: the events.landing_page JSONB blob - used as a fallback for
//        any event not yet migrated to the new system. No event is force-
//        migrated; this check happens on every request.
// Both only apply on a real event subdomain (req.isEventSubdomain) - same
// guard as before, for the same reason (prevents dashboard.evenclo.com/
// or other non-event hosts from falling through to event-rendering logic).
// Fire-and-forget page-view tracking for the public site (analytics).
function trackView(req, pageSlug) {
  try {
    let ref = String(req.get('referer') || '').slice(0, 300);
    try { if (ref) ref = new URL(ref).hostname; } catch (e) {}
    // don't count the event's own internal navigation as a referrer
    if (ref && (ref.endsWith(baseDomain()) || ref === req.hostname)) ref = '';
    pool.query(
      `INSERT INTO page_views (event_id, page_slug, referrer, utm_source, utm_medium, utm_campaign)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [req.event.id, pageSlug || '', ref || null,
       String(req.query.utm_source || '').slice(0, 100) || null,
       String(req.query.utm_medium || '').slice(0, 100) || null,
       String(req.query.utm_campaign || '').slice(0, 100) || null]
    ).catch(err => console.error('page_views:', err.message));
  } catch (e) {}
}

// The CMS page a public path serves before its bare widget. /register,
// /exhibit, /seating and the rest each look up their slug and, if a page was
// built for it, serve that instead of the hand-rolled fallback. Returns true
// when it sent a response — the caller returns — and false to fall through to
// the bare widget. The page renderers read program/exhibit data off req.event,
// so it is loaded here. A ?preview=1 load does not count as a visit.
async function serveCmsPage(req, res, slug, { preview = false } = {}) {
  const result = await loadPage(pool, req.event.id, slug);
  if (!result) return false;
  if (!preview) trackView(req, slug);
  [req.event.program, req.event.exhibit] = await Promise.all([
    loadProgramData(pool, req.event.id), loadExhibitData(pool, req.event.id)]);
  res.send(renderPageHtml(result.page, req.event, result.sections, { lang: req.lang, preview }));
  return true;
}

app.get('/', async (req, res, next) => {
  if (!req.isEventSubdomain) return next();
  try {
    if (await hasSectionPages(pool, req.event.id)) {
      if (await serveCmsPage(req, res, '')) return; // '' = homepage slug
      // Event has pages, but none marked as the homepage slug - treat as a real
      // 404 rather than silently falling back to the legacy renderer, which
      // would show stale/wrong content.
      return res.status(404).send('Page not found');
    }
    // No rows in event_pages at all - this event hasn't been migrated,
    // use the legacy single-blob renderer.
    res.send(renderLandingPage(req.event.landing_page, req.event));
  } catch (err) { next(err); }
});

// Invitation Accept / Decline — the buttons in the invitation email/WhatsApp.
app.get('/invite/:token/accept', async (req, res, next) => {
  if (!req.isEventSubdomain) return next();
  try {
    const result = await acceptInvitation(pool, req.event, req.params.token, {
      // The QR by email, and on WhatsApp too when the invitation went out there.
      sendConfirmation: async (reg, invite) => {
        await sendInvitedConfirmation(pool, req.event, reg);
        await sendWhatsAppTicket(pool, req.event, reg, { invitedOnWhatsApp: !!invite && invite.channel === 'whatsapp' });
      },
    });
    if (result.status === 'redirect') return res.redirect(result.url);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    if (result.status === 'confirmed') return res.send(renderInviteResultPage(req.event, 'confirmed'));
    if (result.status === 'notfound')  return res.status(404).send(renderInviteResultPage(req.event, 'notfound'));
    return res.status(500).send(renderInviteResultPage(req.event, 'error', { message: result.error }));
  } catch (err) { next(err); }
});

// The poster hall. Its own route rather than a page-builder section for the
// same reason the abstract book has one: it is a streamed document of
// unbounded length, and a section renderer builds a string. An organizer who
// wants it inside a built page embeds it as an iframe section pointed here,
// exactly how registration_form embeds /register.
app.get('/posters', (req, res, next) => {
  if (!req.isEventSubdomain) return next();
  return posterGalleryPage(pool)(req, res, next);
});

app.get('/invite/:token/decline', async (req, res, next) => {
  if (!req.isEventSubdomain) return next();
  try {
    const result = await declineInvitation(pool, req.event, req.params.token);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.status(result.status === 'notfound' ? 404 : 200)
       .send(renderInviteResultPage(req.event, result.status === 'notfound' ? 'notfound' : 'declined'));
  } catch (err) { next(err); }
});

// /register serves the CMS "register" page (built in the page builder) when one
// exists — so its sections, content and styles actually go live. If there's no
// such page, it falls back to the bare form. ?embed=1 is ALWAYS the bare form:
// it's what the registration_form section iframes, and rendering the CMS page
// there would recurse (page -> section -> page).
app.get('/register', async (req, res, next) => {
  if (!req.isEventSubdomain) return next();
  try {
    // An invited link renders the bare form directly with name + email prefilled
    // and locked. We bypass the CMS register page here on purpose: the invitee is
    // completing their registration, and the prefill must reach the actual form
    // (not an iframed copy inside a page).
    const invite = req.query.invite ? await inviteForPrefill(pool, req.event.id, req.query.invite) : null;
    // A recovery link (recovery.js): the bare form, filled with what they had typed.
    const draft = req.query.resume && settingsOf(req.event).recovery
      ? await draftForResume(pool, req.event.id, String(req.query.resume)) : null;

    // ?preview=1 renders the real page read-only: the form fills in and steps
    // through, but doRegister/doCheckout short-circuit instead of POSTing, so
    // nothing reaches the event. Used to show a live event off somewhere else
    // (the marketing site's services strip) without registering anyone. It also
    // stays out of page_views — a demo load is not a visit to their event.
    const preview = req.query.preview === '1';

    if (req.query.embed !== '1' && !invite && !draft) {
      if (await serveCmsPage(req, res, 'register', { preview })) return;
      // No CMS 'register' page — fall through to the bare form below.
    }
    const [types, steps, fields] = await Promise.all([
      pool.query(`SELECT * FROM event_attendee_types WHERE event_id=$1 ORDER BY sort_order`, [req.event.id]),
      pool.query(`SELECT * FROM event_form_steps WHERE event_id=$1 ORDER BY sort_order`, [req.event.id]),
      pool.query(`SELECT * FROM event_registration_fields WHERE event_id=$1 ORDER BY sort_order`, [req.event.id]),
    ]);
    const pay = (await pool.query(`SELECT currency FROM event_payment_settings WHERE event_id=$1`, [req.event.id])).rows[0];
    // Only counted when a type is capped: the picker says "Full" or "3 left"
    // before anyone fills the form, rather than refusing them at the end.
    const typeTaken = types.rows.some(t => t.capacity != null) ? await typeSeatsTaken(pool, req.event.id) : null;
    if (!preview) trackView(req, 'register');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    // An invite with a type offers only that type; the POST enforces it anyway.
    const formTypes = invite && invite.attendee_type_id
      ? types.rows.filter(ty => ty.id === invite.attendee_type_id) : types.rows;
    res.send(renderFormHtml({ event: req.event, types: formTypes, steps: steps.rows, fields: fields.rows, typeTaken,
      preview, embed: req.query.embed === '1', query: req.query, lang: req.lang, share: shareOffer(req.event),
      invite: invite ? { token: invite.token, full_name: invite.full_name, email: invite.email } : null,
      resume: draft ? { email: draft.email, ...draft.data } : null, currency: (pay && pay.currency) || 'EGP' }));
  } catch (err) { next(err); }
});

// Public vendor-facing exhibit page. Same subdomain rule and CMS-page-first
// pattern as /register: a CMS 'exhibit' page (built in the page builder) wins
// when one exists, so its sections/content/styles go live; otherwise this
// falls back to the bare widget. ?embed=1 is ALWAYS the bare widget — it's
// what the exhibit_apply section iframes, and rendering the CMS page there
// would recurse (page -> section -> page).
app.get('/exhibit', async (req, res, next) => {
  if (!req.isEventSubdomain) return next();
  try {
    // Same read-only mode as /register — an exhibit page shown as a demo must
    // not be able to file a real package application.
    const preview = req.query.preview === '1';

    if (req.query.embed !== '1') {
      if (await serveCmsPage(req, res, 'exhibit', { preview })) return;
      // No CMS 'exhibit' page — fall through to the bare widget below.
    }
    // Call the same function the API uses, so the page and /api/exhibit/packages
    // can never disagree about what's on sale or what's still available.
    const packages = await listExhibitPackages(pool, req.event);
    if (!preview) trackView(req, 'exhibit');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(renderExhibitHtml({ event: req.event, packages, preview, embed: req.query.embed === '1', lang: req.lang }));
  } catch (err) { next(err); }
});

// Workforce: the staff application form (CMS 'staff-apply' page first, like
// /exhibit; ?embed=1 is always the bare widget the staff_apply section iframes)
// and a person's own inbox at /staff?t=. Both fetch from
// routes/workforce-public.js, which holds the module and token fences.
app.get('/staff-apply', async (req, res, next) => {
  if (!req.isEventSubdomain) return next();
  try {
    const preview = req.query.preview === '1';
    if (req.query.embed !== '1' && await serveCmsPage(req, res, 'staff-apply', { preview })) return;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(renderStaffApplyHtml({ event: req.event, embed: req.query.embed === '1', preview, lang: req.lang }));
  } catch (err) { next(err); }
});
// The staff app, and the page a zone QR opens (/staff/clock?z=&c=), which is
// the same app clocking in on arrival. Token checks live in the API.
app.get(['/staff', '/staff/clock'], (req, res, next) => {
  if (!req.isEventSubdomain) return next();
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Referrer-Policy', 'no-referrer');
  const clock = req.path === '/staff/clock' && req.query.z && req.query.c ? { z: String(req.query.z), c: String(req.query.c) } : null;
  res.send(renderStaffAppHtml({ event: req.event, token: req.query.t, lang: req.lang, clock }));
});
// The vendor portal. Sign-in, role and event fences live in routes/suppliers-public.js.
app.get('/vendor', (req, res, next) => {
  if (!req.isEventSubdomain) return next();
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cache-Control', 'no-store');
  res.send(renderVendorHtml({ event: req.event, lang: req.lang }));
});
app.get('/staff.webmanifest', (req, res, next) => {
  if (!req.isEventSubdomain) return next();
  res.type('application/manifest+json').send(staffManifest(req.event));
});
app.get('/staff-sw.js', (req, res, next) => {
  if (!req.isEventSubdomain) return next();
  res.type('application/javascript').set('Service-Worker-Allowed', '/staff').set('Cache-Control', 'no-cache').send(STAFF_SW);
});
app.get('/agency', (req, res, next) => {
  if (!req.isEventSubdomain) return next();
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.send(renderAgencyHtml({ event: req.event, token: req.query.t, lang: req.lang }));
});

// Public 3D compound/unit explorer. Same subdomain rule and CMS-page-first
// pattern as /register and /exhibit — a CMS 'explore' page wins if one
// exists, otherwise this falls back to the bare widget. ?embed=1 is ALWAYS
// the bare widget, what the real_estate_explorer section iframes.
app.get('/explore', async (req, res, next) => {
  if (!req.isEventSubdomain) return next();
  try {
    if (req.query.embed !== '1') {
      if (await serveCmsPage(req, res, 'explore')) return;
      // No CMS 'explore' page — fall through to the bare widget below.
    }
    const projects = await loadRealEstateProjects(pool, req.event);
    trackView(req, 'explore');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    // ?s=<slug> deep-links one scene, so a sales rep can send "Tower 3" rather
    // than "open the explorer and click the third building".
    res.send(renderRealEstateHtml({
      event: req.event, projects, embed: req.query.embed === '1',
      lang: req.lang, scene: req.query.s || null,
    }));
  } catch (err) { next(err); }
});

// Public interactive floor plan. Same subdomain rule and CMS-page-first pattern
// as /exhibit and /explore. ?pick=any (or =<event_package_id>) is the vendor-facing
// variant the apply widget iframes — it selects a booth and postMessages it
// back, it never sells anything itself.
app.get('/floorplan', async (req, res, next) => {
  if (!req.isEventSubdomain) return next();
  try {
    const pick = req.query.pick || null;
    // ?booth=<id> is the single-stand preview: the same renderer aimed at one
    // booth, iframed above the exhibitor's application form. It sells nothing
    // and picks nothing, so it rides whichever switch its host is already
    // gated on rather than earning a third.
    const focus = req.query.booth || null;
    // The two switches are independent: showing attendees the plan is not the
    // same decision as letting vendors reserve off it.
    if (pick ? !req.event.floorplan_in_apply : !req.event.floorplan_public) {
      return res.status(404).send('No floor plan is published for this event.');
    }
    // A shared stand link lands on the map itself: the CMS wrapper iframes
    // ?embed=1 and would drop ?to (same reason /venue skips it).
    if (!pick && !focus && !req.query.to && req.query.embed !== '1') {
      if (await serveCmsPage(req, res, 'floorplan')) return;
      // No CMS 'floorplan' page — fall through to the bare plan below.
    }
    // The floor plan IS the venue viewer: browsing, picking a stand (the URL
    // the apply widget iframes), the single-stand preview (?booth=) and the
    // 3D hall (floorplan_3d) are all its modes (docs/FLOORPLAN_PARITY_PLAN.md).
    // /api/floorplan/package draws the whole venue when one is pinned, else
    // the halls on their own, behind this route's own switch either way.
    // A stand preview is not someone visiting the floor plan.
    if (!pick && !focus) trackView(req, 'floorplan');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(renderVenueViewerHtml({ event: req.event, lang: req.lang,
      embed: req.query.embed === '1' || !!pick || !!focus,
      pick: pick ? String(pick) : null, focus: focus ? String(focus) : null, to: req.query.to || null, appLink,
      share: req.query.to ? await boothShareMeta(pool, req.event, req.query.to) : null,
      pkgUrl: '/api/floorplan/package' + (pick ? '?pick=1' : '') }));
  } catch (err) { next(err); }
});

// Public seating plan. Same subdomain rule and CMS-page-first pattern as
// /floorplan. ?t=<qr_code> is an attendee's personal link: it highlights their
// own seat and is the only way a name crosses the wire in 'lookup' mode.
app.get('/seating', async (req, res, next) => {
  if (!req.isEventSubdomain) return next();
  try {
    if (!req.event.seating_public) {
      return res.status(404).send('No seating plan is published for this event.');
    }
    const token = req.query.t || null;
    // A personal link must land on the plan itself, not on whatever CMS page
    // wraps it — the wrapper's iframe would drop the token.
    if (!token && req.query.embed !== '1') {
      if (await serveCmsPage(req, res, 'seating')) return;
      // No CMS 'seating' page — fall through to the bare plan below.
    }
    const plan = await loadSeatingPlan(pool, req.event, { req });
    if (req.query.embed !== '1') trackView(req, 'seating');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(renderSeatingPlanHtml({ event: req.event, ...plan, embed: req.query.embed === '1', lang: req.lang }));
  } catch (err) { next(err); }
});

// The venue's own plan, with the doors, the stairs and the way to them. Same
// subdomain rule and CMS-page-first pattern as /seating.
//
// ?from=<pin id> is the "you are here" link: a QR taped by a door, or the URL a
// kiosk is frozen on. It is not a credential and reveals nothing — it only
// pre-fills the starting point, which is the difference between a visitor
// answering one question and two.
app.get('/venue', async (req, res, next) => {
  if (!req.isEventSubdomain) return next();
  try {
    if (!req.event.venue_map_public) {
      return res.status(404).send('No venue map is published for this event.');
    }
    // Venue Maps 2.0 (091): a built package gets the new viewer; anything else
    // keeps the 081 renderer below. Two systems coexist, as hasSectionPages does.
    const { rows: [v2] } = await pool.query(
      'SELECT 1 FROM event_venues WHERE event_id = $1 AND package IS NOT NULL', [req.event.id]);
    // A sign, a kiosk or a shared route must land on the viewer itself: the CMS
    // wrapper iframes ?embed=1 and would drop ?from/?to/?kiosk. Same reason a
    // personal /meetings link skips it. v2 only, so 081 behaviour is unchanged.
    const direct = !!v2 && !!(req.query.from || req.query.to || req.query.kiosk === '1');
    if (req.query.embed !== '1' && !direct) {
      if (await serveCmsPage(req, res, 'venue')) return;
      // No CMS 'venue' page — fall through to the bare map below.
    }
    if (req.query.embed !== '1') trackView(req, 'venue');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    if (v2) {
      return res.send(renderVenueViewerHtml({
        event: req.event, page: null, lang: req.lang,
        from: req.query.from || null, to: req.query.to || null,
        kiosk: req.query.kiosk === '1', embed: req.query.embed === '1', appLink,
        share: req.query.to ? await boothShareMeta(pool, req.event, req.query.to) : null,
      }));
    }
    const data = await loadVenueMap(pool, req.event);
    res.send(renderVenueMapHtml({
      event: req.event, ...data,
      embed: req.query.embed === '1', lang: req.lang,
      from: req.query.from || null, mapId: req.query.map || null,
    }));
  } catch (err) { next(err); }
});

// The attendee's agenda. Same subdomain rule and CMS-page-first pattern as
// /seating, including the same reason a personal link skips the CMS page: the
// wrapper's iframe would drop the ?t= token and with it every save button.
// 1:1 meetings. Same subdomain rule and CMS-page-first pattern as /agenda.
// ?pick=1 is the variant the registration form's meetings card iframes: nobody
// is signed in yet, so it only collects slot picks and postMessages them back
// to the form, exactly as /floorplan?pick= does for booths.
app.get('/meetings', async (req, res, next) => {
  if (!req.isEventSubdomain) return next();
  try {
    if (!meetingSettings(req.event).enabled) {
      return res.status(404).send('Meetings are not enabled for this event.');
    }
    const token = req.query.t || null;
    const pick = req.query.pick === '1';
    // A personal link (or the pick widget) must land on the widget itself, not
    // on whatever CMS page wraps it — the wrapper's iframe would drop the token.
    if (!token && !pick && req.query.embed !== '1') {
      if (await serveCmsPage(req, res, 'meetings')) return;
      // No CMS 'meetings' page — fall through to the bare widget below.
    }
    if (!pick && req.query.embed !== '1') trackView(req, 'meetings');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(renderMeetingsHtml({
      event: req.event, token, pick,
      embed: req.query.embed === '1' || pick, lang: req.lang,
      focusId: req.query.m || null,
    }));
  } catch (err) { next(err); }
});

// The coordinator's group. Addressed by the personal link like /certificate and
// unlike /agenda, so there is no CMS page to look up first: a delegation's
// booking is not a page an event publishes.
app.get('/group', async (req, res, next) => {
  if (!req.isEventSubdomain) return next();
  try {
    const viewer = await attendeeViewer(pool, req.event, req);
    // An unknown code renders the "open this from your email" panel rather than
    // an error, the same call /agenda makes: a different message would confirm
    // which codes are real.
    const members = viewer ? await loadParty(pool, req.event, viewer.id) : [];
    // The viewer's own questions and WhatsApp choice, never a colleague's.
    const questions = viewer ? (await loadResponses(pool, req.event, viewer.id)).filter(q => q.editable) : [];
    const me = viewer ? (await pool.query(`SELECT whatsapp_opt_in, group_leader_id, order_id FROM registrants WHERE id = $1`, [viewer.id])).rows[0] : null;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(renderGroupHtml({
      event: req.event, members, is_leader: members.length > 1, questions,
      whatsapp_opt_in: me ? !!me.whatsapp_opt_in : null,
      // A free booking's coordinator can add a colleague; the server re-checks.
      can_add: !!me && !me.group_leader_id && !me.order_id,
      token: viewer ? (req.query.t || null) : null, lang: req.lang,
    }));
  } catch (err) { next(err); }
});

// The career fair's job board (routes/vacancies.js has the data and the apply
// endpoint). Only a career fair has one; anything else falls through to the
// page router like any unknown path.
app.get('/jobs', async (req, res, next) => {
  if (!req.isEventSubdomain || !req.event.career_fair) return next();
  try {
    const [employers, interests, viewer] = await Promise.all([
      loadJobBoard(pool, req.event), loadInterests(pool, req.event.id), attendeeViewer(pool, req.event, req)]);
    const applied = await appliedKeys(pool, viewer && viewer.id);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(renderJobsHtml({
      event: req.event, embed: req.query.embed === '1', lang: req.lang,
      token: viewer ? (req.query.t || null) : null,
      board: { employers, interests, levels: LEVELS, job_types: JOB_TYPES, applied,
               open: applicationsOpen(req.event), signed_in: !!viewer },
    }));
  } catch (err) { next(err); }
});

app.get('/agenda', async (req, res, next) => {
  if (!req.isEventSubdomain) return next();
  try {
    const token = req.query.t || null;
    if (!token && req.query.embed !== '1') {
      if (await serveCmsPage(req, res, 'agenda')) return;
      // No CMS 'agenda' page — fall through to the bare agenda below.
    }
    const data = await loadAgenda(pool, req.event, { req });
    if (req.query.embed !== '1') trackView(req, 'agenda');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(renderAgendaHtml({
      event: req.event, ...data,
      // An unknown code shows the programme without save buttons rather than an
      // error — a different message would confirm which codes are real.
      token: data.viewer ? token : null,
      embed: req.query.embed === '1', lang: req.lang,
    }));
  } catch (err) { next(err); }
});

// The live session page: the poll and the Q&A for one session. Addressed by
// session id, so like /survey/:id and unlike /agenda there is no CMS page to
// look up first — this is reached from a QR on the screen or from the agenda,
// never from a menu. ?t=<qr_code> is what makes asking and voting possible;
// without it the page is readable but read-only.
app.get('/live/:sessionId', async (req, res, next) => {
  if (!req.isEventSubdomain) return next();
  try {
    const token = req.query.t || null;
    const data = await loadLive(pool, req.event, { sessionId: req.params.sessionId, req });
    if (!data) return res.status(404).send('Session not found.');
    trackView(req, 'live');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(renderLiveHtml({
      event: req.event, ...data,
      // An unknown code is treated as no code at all, so a wrong link cannot be
      // told apart from a missing one.
      token: data.viewer ? token : null,
      lang: req.lang,
    }));
  } catch (err) { next(err); }
});

// Public survey. Addressed by id, so unlike /seating there is no CMS page to
// look up first — a survey section (P2) will iframe this with ?embed=1.
// ?t=<qr_code> is the attendee's personal link and is what a named survey needs
// to know who answered; an anonymous survey accepts the bare URL.
app.get('/survey/:id', async (req, res, next) => {
  if (!req.isEventSubdomain) return next();
  try {
    const token = req.query.t || null;
    const data = await loadSurvey(pool, req.event, { id: req.params.id, req, lang: req.lang });
    if (!data) return res.status(404).send('Survey not found.');

    // A draft is visible only to the tenant that owns it, and only in preview —
    // otherwise anyone holding the id could read questions before they ship.
    const preview = req.query.preview === '1';
    if (data.survey.status === 'draft') {
      const payload = readToken(req);
      const mayPreview = payload && (payload.type === 'employee'
        || (payload.type === 'tenant_user' && payload.tenant_id === req.event.tenant_id));
      if (!preview || !mayPreview) return res.status(404).send('Survey not found.');
    }

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(renderSurveyHtml({
      event: req.event, ...data, token,
      // A preview shows the questions whatever the status says — that is the
      // point of previewing a draft — and the widget refuses to submit instead.
      ...(preview ? { closed: null, answered: false } : {}),
      embed: req.query.embed === '1', lang: req.lang, preview,
    }));
  } catch (err) { next(err); }
});

// An offer: what a registered attendee can buy after registering
// (docs/FOLLOW_UPS.md P3). ?t=<qr_code> says who is buying; without it the
// page asks for the personal link. ?embed=1 for an iframe or the app.
app.get('/offer/:id', async (req, res, next) => {
  if (!req.isEventSubdomain) return next();
  try {
    const data = await loadOffer(pool, req.event, { id: req.params.id, req, lang: req.lang });
    if (!data) return res.status(404).send('Offer not found.');
    const { buyer, ...view } = data;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(renderOfferHtml({ event: req.event, ...view, token: req.query.t || null,
      embed: req.query.embed === '1', lang: req.lang }));
  } catch (err) { next(err); }
});

// An attendee's certificates. ?t=<qr_code> is the personal link: a certificate
// names the person it is issued to, so there is nothing to show without it.
app.get('/certificate', async (req, res, next) => {
  if (!req.isEventSubdomain) return next();
  try {
    const token = req.query.t || null;
    const data = await loadCertificates(pool, req.event, { req });
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    // An unknown token gets the same "open your personal link" page as no token
    // at all — a different message would confirm which codes are real.
    res.send(renderCertificatesHtml({
      event: req.event,
      ...(data && data.viewer ? data : { needsLink: true, certificates: [] }),
      needsLink: !data || !data.viewer,
      token, embed: req.query.embed === '1', lang: req.lang,
    }));
  } catch (err) { next(err); }
});

// The certificate itself: the same renderBadge output a badge goes through, at
// A4. Printed from the browser like the badge sheet, so this needs no Chromium.
app.get('/certificate/:templateId', async (req, res, next) => {
  if (!req.isEventSubdomain) return next();
  try {
    const token = req.query.t || null;
    const r = await certificateFor(pool, req.event, req.params.templateId, req);
    if (r.error) return res.status(403).send(r.error);

    const attendance = await attendanceFor(pool, r.registrant.id);
    const html = await renderBadge(r.template, r.registrant, req.event, {
      // Registration answers first, then the certificate's own tags — the
      // attendance figures are derived and must not be overridable by something
      // an attendee typed into the registration form.
      responses: {
        ...(await loadResponsesByKey(pool, r.registrant.id)),
        ...certificateValues(req.event, attendance, req.lang),
      },
    });
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(req.query.print === '1'
      ? html.replace('</body>', '<script>window.addEventListener("load",function(){setTimeout(window.print,350);});</script></body>')
      : html);
  } catch (err) { next(err); }
});

// Bank transfer has no gateway to redirect to — this page IS the handoff.
app.get('/pay/transfer/:orderId', async (req, res, next) => {
  if (!req.isEventSubdomain) return next();
  try {
    const order = (await pool.query(
      `SELECT * FROM orders WHERE id = $1 AND event_id = $2`, [req.params.orderId, req.event.id])).rows[0];
    if (!order) return res.status(404).send('Order not found');
    const prov = (await pool.query(
      `SELECT * FROM tenant_payment_providers WHERE id = $1`, [order.provider_id])).rows[0];
    if (!prov || prov.provider !== 'manual_transfer') return res.status(404).send('Not a bank transfer order');
    const creds = decryptJson(prov.credentials_enc);
    const account = accountFor(creds, order.currency);
    if (!account) return res.status(500).send('No bank account is configured for this currency.');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(renderTransferHtml({ event: req.event, order, account, note: creds.instructions, lang: req.lang }));
  } catch (err) { next(err); }
});

// Public QR image. WhatsApp's Graph API fetches header images over HTTP, so this
// has to be reachable without a session -- but the qr_code IS the credential, so
// possessing it is already the authorisation. We only ever serve a code that
// exists on a registrant of THIS event, so it can't be used to probe.
app.get('/qr/:code.png', async (req, res, next) => {
  try {
    const code = String(req.params.code || '').replace(/\.png$/i, '');
    const { rows } = await pool.query(
      `SELECT r.qr_code FROM registrants r WHERE r.qr_code = $1${req.event ? ' AND r.event_id = $2' : ''} LIMIT 1`,
      req.event ? [code, req.event.id] : [code]);
    if (!rows.length) return res.status(404).end();
    const png = await generateQrCodePng(rows[0].qr_code);
    res.setHeader('Content-Type', 'image/png');
    // Meta caches header images; let it, but not forever and not on our proxy.
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.send(png);
  } catch (err) { next(err); }
});

// Exhibitor portal. ?t=<magic link token> redeems into a session cookie and
// redirects, so the bearer token never lingers in the address bar or in Referer
// headers to third-party assets.
app.get('/exhibitor', async (req, res, next) => {
  if (!req.isEventSubdomain) return next();
  try {
    const raw = req.query.t;
    if (raw) {
      const r = await redeemToken(pool, raw);
      if (!r.ok) {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        return res.status(401).send(renderExhibitorGateHtml({ event: req.event, error: r.error, lang: req.lang }));
      }
      if (String(r.event_id) !== String(req.event.id)) {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        return res.status(403).send(renderExhibitorGateHtml({ event: req.event, error: 'That link belongs to a different event.', lang: req.lang }));
      }
      issueExhibitorSession(res, req, { userId: r.user.id, exhibitorId: r.exhibitor_id, eventId: r.event_id });
      // Deep-link support: ?to=leads lands the exhibitor straight on the badge
      // scanner. Whitelist destinations so the param can't be used as an open
      // redirect.
      const dest = req.query.to === 'leads' ? '/lead-capture.html' : '/exhibitor';
      return res.redirect(dest);
    }
    const session = readExhibitorToken(req);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    if (!session) return res.status(401).send(renderExhibitorGateHtml({ event: req.event, lang: req.lang }));
    res.send(renderExhibitorPortalHtml({ event: req.event, lang: req.lang }));
  } catch (err) { next(err); }
});

app.post('/exhibitor/logout', (req, res) => {
  clearExhibitorSession(res);
  res.json({ ok: true });
});

// Speaker portal. Same shape as /exhibitor above: ?t=<token> redeems into a
// session cookie and redirects, so the bearer token never lingers in the
// address bar or leaks through Referer to third-party assets.
app.get('/speaker', async (req, res, next) => {
  if (!req.isEventSubdomain) return next();
  try {
    const raw = req.query.t;
    if (raw) {
      const r = await redeemSpeakerToken(pool, raw);
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      if (!r.ok) return res.status(401).send(renderSpeakerGateHtml({ event: req.event, error: r.error, lang: req.lang }));
      if (String(r.event_id) !== String(req.event.id)) {
        return res.status(403).send(renderSpeakerGateHtml({ event: req.event, error: 'That link belongs to a different event.', lang: req.lang }));
      }
      issueSpeakerSession(res, { speakerId: r.speaker_id, eventId: r.event_id });
      return res.redirect('/speaker');
    }
    const session = readSpeakerToken(req);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    if (!session) return res.status(401).send(renderSpeakerGateHtml({ event: req.event, lang: req.lang }));
    res.send(renderSpeakerPortalHtml({ event: req.event, lang: req.lang }));
  } catch (err) { next(err); }
});

app.post('/speaker/logout', (req, res) => {
  clearSpeakerSession(res);
  res.json({ ok: true });
});

// The author and reviewer portals. Same shape as /speaker: an emailed link
// arrives as ?t=, is exchanged for a session cookie and then redirected away so
// the token never sits in the address bar, in history, or in a referrer header.
//
// The two doors differ in one way that matters: an author's account is
// TENANT-scoped and a reviewer's is EVENT-scoped, so the link check below asks
// the corresponding question of each.
app.get('/submit', async (req, res, next) => {
  if (!req.isEventSubdomain) return next();
  try {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    if (req.query.t) {
      const r = await redeemLink(pool, 'submitter', req.query.t);
      if (!r.ok) return res.status(401).send(renderSubmitGateHtml({ event: req.event, error: r.error, lang: req.lang }));
      if (String(r.row.tenant_id) !== String(req.tenant.id)) {
        return res.status(403).send(renderSubmitGateHtml({
          event: req.event, error: 'That link belongs to a different organiser.', lang: req.lang }));
      }
      issueSubmissionSession(res, 'submitter', { id: r.row.id, tenantId: r.row.tenant_id });
      return res.redirect('/submit');
    }
    if (!readSubmissionToken(req, 'submitter')) {
      return res.status(401).send(renderSubmitGateHtml({ event: req.event, lang: req.lang }));
    }
    res.send(renderSubmitPortalHtml({ event: req.event, lang: req.lang }));
  } catch (err) { next(err); }
});

// The public "submit your abstract" form for one call. Below /submit and above
// /:pageSlug, so the portal keeps the bare path and a call slug can never be
// eaten by the CMS page lookup.
//
// It is the same page whether it is visited directly or iframed by the
// abstract_submission section — ?embed=1 only drops the page chrome, exactly as
// /register does. No session: the door this page opens is the one-shot POST in
// routes/submit.js, which decides for itself who may come through it.
app.get('/submit/:slug', async (req, res, next) => {
  if (!req.isEventSubdomain) return next();
  try {
    const { rows } = await pool.query(
      `SELECT * FROM submission_calls
        WHERE event_id = $1 AND lower(slug) = lower($2) AND status <> 'draft'`,
      [req.event.id, req.params.slug]);
    if (!rows.length) return next();
    const tracks = await pool.query(
      `SELECT id, name FROM submission_tracks WHERE call_id = $1 ORDER BY sort_order, name`,
      [rows[0].id]);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(renderPublicSubmitHtml({
      event: req.event, call: rows[0], tracks: tracks.rows,
      lang: req.lang, embed: req.query.embed === '1',
    }));
  } catch (err) { next(err); }
});

app.get('/review', async (req, res, next) => {
  if (!req.isEventSubdomain) return next();
  try {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    if (req.query.t) {
      const r = await redeemLink(pool, 'reviewer', req.query.t);
      if (!r.ok) return res.status(401).send(renderReviewGateHtml({ event: req.event, error: r.error, lang: req.lang }));
      if (String(r.row.event_id) !== String(req.event.id)) {
        return res.status(403).send(renderReviewGateHtml({
          event: req.event, error: 'That link belongs to a different event.', lang: req.lang }));
      }
      await pool.query(`UPDATE reviewers SET status = 'active' WHERE id = $1 AND status = 'invited'`, [r.row.id]);
      issueSubmissionSession(res, 'reviewer', { id: r.row.id, eventId: r.row.event_id });
      return res.redirect('/review');
    }
    if (!readSubmissionToken(req, 'reviewer')) {
      return res.status(401).send(renderReviewGateHtml({ event: req.event, lang: req.lang }));
    }
    res.send(renderReviewPortalHtml({ event: req.event, lang: req.lang }));
  } catch (err) { next(err); }
});

// Where the payment gateway redirects the buyer back to (Paymob appends
// merchant_order_id). The page polls order status; the webhook is the truth.
app.get('/register/complete', (req, res, next) => {
  if (!req.isEventSubdomain) return next();
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(renderPaymentReturnHtml({ event: req.event, lang: req.lang, share: shareOffer(req.event) }));
});

// Clean URLs for the app's own pages: /attendees serves attendees.html and
// /attendees.html redirects there (302, so it can be undone without browsers
// remembering it). Ahead of /:pageSlug so a site page named "admin" cannot
// shadow the organizer's admin. On an event's own site every other path is the
// organizer's (their pages, /venue, /seating), so only /admin is claimed there.
const ROOT_HTML = new Set(readdirSync('.')
  .filter(f => /^[\w-]+\.html$/.test(f) && f !== 'index.html' && isPublicPath(f))
  .map(f => f.slice(0, -5)));
const STAFF_PAGES = new Set(['admin-dashboard', 'copy-desk', 'eventhub-admin', 'outreach', 'STATUS']);
app.use((req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return next();
  const m = /^\/([\w-]+)(\.html)?$/.exec(req.path);
  if (!m || !ROOT_HTML.has(m[1])) return next();
  if (req.isEventSubdomain && m[1] !== 'admin') return next();
  // evenclo's own staff screens are not part of a client's dashboard.
  if (req.clientHost && STAFF_PAGES.has(m[1])) return res.status(404).end();
  const query = req.url.slice(req.path.length);
  if (m[2]) return res.redirect(302, '/' + m[1] + query);
  req.url = '/' + m[1] + '.html' + query;
  serveRoot(req, res, next);
});

app.get('/:pageSlug', async (req, res, next) => {
  if (!req.isEventSubdomain) return next();
  // Avoid swallowing static asset requests (e.g. /favicon.ico,
  // /some-script.js) - only treat this as a CMS page lookup if there's no
  // file extension in the path, since real CMS page slugs won't have one.
  if (req.params.pageSlug.includes('.')) return next();
  try {
    if (!await serveCmsPage(req, res, req.params.pageSlug)) return next(); // fall through to express.static / 404
  } catch (err) { next(err); }
});

// The built-in stand models. A few MB each, immutable once built (a changed
// stand is a new filename), and refetching one on every plan view would undo
// the whole point of getting them down to a few MB. Mounted ahead of the
// general static handler, which must keep its no-cache default for the HTML.
app.use('/booths', express.static('booths', { maxAge: '365d', immutable: true }));
// The venue map's label glyphs (glyphs/README.md). Two font stacks, ranges as
// MapLibre names them. A range we do not ship gets an empty, valid PBF rather
// than a 404: MapLibre fails a label tile on a missing range, and one street
// name in a script we left out would take every label on it with it.
const GLYPH_STACKS = new Set(['Noto Sans Regular', 'Noto Sans Bold']);
app.get('/glyphs/:stack/:range.pbf', (req, res) => {
  const { stack, range } = req.params;
  if (!GLYPH_STACKS.has(stack) || !/^\d{1,5}-\d{1,5}$/.test(range)) return res.status(404).end();
  res.set('Cache-Control', 'public, max-age=2592000');
  res.type('application/x-protobuf');
  const file = path.join(__dirname, 'glyphs', stack, range + '.pbf');
  res.sendFile(file, (err) => { if (err && !res.headersSent) res.status(200).end(); });
});

// Every dashboard page is a plain .html file at the root, and this mount
// serves them on any host that reaches us — so Google was free to index
// dashboard.evenclo.com/attendees.html, /badge-designer.html and /admin.html
// as empty shells titled "Attendees — evenclo.", competing with the marketing
// site on our own brand query. Auth lives on the API, not on the markup, so
// the page really does return 200 to a crawler.
//
// noindex rather than a robots.txt Disallow: a disallowed URL is one Google
// cannot fetch, so it never reads the instruction and keeps whatever it has
// already indexed. This drops them.
//
// The header is safe to apply to every .html here because no tenant-facing
// public page is one — the event site, the form, the agenda, the portals and
// the help centre are all rendered by a route. The static .html files are the
// app's own UI and the kiosks, and none of those belong in an index.
//
// It is behind an allowlist (lib/public-files.js) because the working
// directory is the whole repo: without it this served auth.js, the routes,
// the migrations and the schema to anyone. A path that is not listed falls
// through to a plain 404.
const serveRoot = express.static('.', {
  setHeaders: (res, path) => {
    if (path.endsWith('.html')) res.set('X-Robots-Tag', 'noindex');
  },
});
app.use((req, res, next) => (isPublicPath(req.path) ? serveRoot(req, res, next) : next()));

app.use((err, req, res, next) => {
  // One identity per email (migration 140): the database refuses an organizer's
  // email in any other role, and the reverse. Whatever route tried it, say why.
  if (err && err.code === 'EVORG') {
    return res.status(409).json({ error: err.message === 'organizer_has_role'
      ? 'This email already has another role (exhibitor, speaker, reviewer, author, attendee or vendor). An organizer account needs its own email.'
      : 'This email belongs to an event organizer account, which cannot hold another role. Use a different email.' });
  }
  // body-parser errors (413 too large, 400 bad JSON) are the client's fault; say so.
  if (err.status >= 400 && err.status < 500 && err.expose) {
    return res.status(err.status).json({ error: err.message });
  }
  reportError(err, { req, kind: 'request' });
  res.status(500).json({ error: 'Something went wrong' });
});

// Process-level error handlers to prevent silent crashes
process.on('unhandledRejection', (reason) => {
  // The promise itself is deliberately not logged: it serialises to
  // "Promise { <rejected> }" and costs a line without saying anything. The
  // reason carries the stack, and the stack is the whole report.
  reportError(reason, { kind: 'unhandledRejection' });
});
process.on('uncaughtException', (err) => {
  reportError(err, { kind: 'uncaughtException' });
  process.exit(1);
});

const PORT = process.env.PORT || 3000;
console.log('Starting server...' + new Date().toISOString());
console.log('Configured PORT:', PORT);

const server = app.listen(PORT, '0.0.0.0', () => {
  console.log(`evenclo. running on http://0.0.0.0:${PORT}`);
});

server.on('error', (err) => {
  console.error('Server failed to start:', err);
  process.exit(1);
});