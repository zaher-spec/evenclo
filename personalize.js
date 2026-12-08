// personalize.js — visitor consent for an event's public site.
//
// Personalization is an event's own switch (events.personalization.enabled,
// off by default). Until it is on, nothing here does anything: no banner, no
// cookie, no record, because asking for consent to something the site does
// not do is noise. Once on, the banner asks one question with two equal
// buttons, and only a yes sets the visitor cookie (evc_vid) that the page
// events (Phase 4) and the registrant link hang off.
//
// The organizer is the controller and evenclo the processor, so the privacy
// link is the organizer's. Changing it bumps policy_version, which asks
// everyone again.

import crypto from 'node:crypto';
import { t } from './i18n.js';
import { channelOf } from './landing-variants.js';

export const CONSENT_COOKIE = 'evc_consent';
export const VID_COOKIE = 'evc_vid';
const YEAR_MS = 365 * 24 * 60 * 60 * 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function settingsOf(event) {
  const p = event && event.personalization;
  const s = (typeof p === 'string' ? JSON.parse(p) : p) || {};
  return {
    enabled: !!s.enabled,
    privacy_url: typeof s.privacy_url === 'string' ? s.privacy_url : '',
    policy_version: Number.isInteger(s.policy_version) && s.policy_version > 0 ? s.policy_version : 1,
    holdout_pct: Number.isFinite(Number(s.holdout_pct)) ? Math.max(0, Math.min(20, Number(s.holdout_pct))) : 5,
    recovery: !!s.recovery,
    // The organizer's own Microsoft Clarity project: they are its controller, not evenclo.
    clarity_id: typeof s.clarity_id === 'string' && CLARITY_RE.test(s.clarity_id) ? s.clarity_id : '',
  };
}

export const CLARITY_RE = /^[a-z0-9]{6,20}$/;

// What this visitor chose, as the cookies say. `asked` is false until they
// answered the banner for the current policy version.
export function consentOf(req, event) {
  const s = settingsOf(event);
  const raw = String((req.cookies && req.cookies[CONSENT_COOKIE]) || '');
  const [v, choice] = raw.split(':');
  const asked = s.enabled && Number(v) === s.policy_version && (choice === 'yes' || choice === 'no');
  const analytics = asked && choice === 'yes';
  const vid = String((req.cookies && req.cookies[VID_COOKIE]) || '');
  return { enabled: s.enabled, asked, analytics, vid: analytics && UUID_RE.test(vid) ? vid : null };
}

const cookieOpts = (maxAge) => ({ maxAge, sameSite: 'lax', httpOnly: true, secure: process.env.NODE_ENV === 'production', path: '/' });

// Record a choice and set (or clear) the cookies. A no, or a withdrawal,
// clears evc_vid and unlinks the registrant it was tied to, so nothing
// collected under the old yes can still reach them.
export async function recordConsent(pool, req, res, event, analytics) {
  const s = settingsOf(event);
  const prior = String((req.cookies && req.cookies[VID_COOKIE]) || '');
  let vid = null;
  if (analytics) {
    vid = UUID_RE.test(prior) ? prior : crypto.randomUUID();
    res.cookie(VID_COOKIE, vid, cookieOpts(YEAR_MS));
  } else {
    res.clearCookie(VID_COOKIE, { path: '/' });
    if (UUID_RE.test(prior)) await forgetVisitor(pool, event.id, prior);
  }
  res.cookie(CONSENT_COOKIE, `${s.policy_version}:${analytics ? 'yes' : 'no'}`, cookieOpts(YEAR_MS));
  await pool.query(
    `INSERT INTO consent_records (event_id, visitor_id, analytics, policy_version) VALUES ($1,$2,$3,$4)`,
    [event.id, vid, !!analytics, s.policy_version]);
  return { analytics: !!analytics };
}

// Everything tied to a visitor id on this event goes: the link to a
// registrant and the page events recorded under it.
export async function forgetVisitor(pool, eventId, vid) {
  await pool.query(`UPDATE registrants SET visitor_id = NULL WHERE event_id = $1 AND visitor_id = $2`, [eventId, vid]);
  await pool.query(`DELETE FROM visitor_events WHERE event_id = $1 AND visitor_id = $2`, [eventId, vid]);
}

// At registration: a visitor who said yes becomes that registrant's visitor,
// and the yes goes on their consent_log beside the WhatsApp one.
export async function linkVisitor(db, req, event, registrantId) {
  const c = consentOf(req, event);
  if (!c.analytics || !c.vid) return;
  await db.query(
    `UPDATE registrants SET visitor_id = $1,
       consent_log = COALESCE(consent_log, '[]'::jsonb) || $2::jsonb
     WHERE id = $3 AND event_id = $4`,
    [c.vid, JSON.stringify([{ type: 'analytics', granted: true, at: new Date().toISOString() }]), registrantId, event.id]);
}

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// The banner, appended to a public page. Shown open until the visitor
// answers; afterwards only the "Privacy choices" link at the foot remains,
// which reopens it. Both buttons are the same size, weight and colour.
export function consentBannerHtml(event, lang, consent) {
  const s = settingsOf(event);
  if (!s.enabled) return '';
  const L = lang === 'ar' ? 'ar' : 'en';
  const msg = s.clarity_id
    ? t(L, 'Can we remember which parts of this site you look at? It is used to suggest the sessions and stands that suit you at this event, and to see how visitors use the site through Microsoft Clarity. It needs cookies.')
    : t(L, 'Can we remember which parts of this site you look at? It is used only to suggest the sessions and stands that suit you at this event, and needs one cookie.');
  const privacy = s.privacy_url && /^https?:\/\//.test(s.privacy_url)
    ? ` <a href="${esc(s.privacy_url)}" target="_blank" rel="noopener">${esc(t(L, 'Privacy'))}</a>` : '';
  return `
<div id="evc-consent" role="dialog" aria-live="polite" aria-label="${esc(t(L, 'Privacy choices'))}"${consent.asked ? ' hidden' : ''}>
  <p>${esc(msg)}${privacy}</p>
  <div class="evc-consent-btns">
    <button type="button" data-evc-consent="yes">${esc(t(L, 'Allow'))}</button>
    <button type="button" data-evc-consent="no">${esc(t(L, "Don't allow"))}</button>
  </div>
</div>
<p class="evc-consent-foot"><button type="button" data-evc-consent-open>${esc(t(L, 'Privacy choices'))}</button></p>
<style>
#evc-consent{position:fixed;inset-inline:16px;bottom:16px;z-index:9999;max-width:560px;margin-inline:auto;background:#fff;color:#1d1d1f;border:1px solid rgba(0,0,0,.12);border-radius:12px;padding:16px;box-shadow:0 8px 30px rgba(0,0,0,.18);font:14px/1.5 system-ui,sans-serif}
#evc-consent[hidden]{display:none}
#evc-consent p,#evc-consent a{color:#1d1d1f;font:14px/1.5 system-ui,sans-serif;text-align:start}
#evc-consent p{margin:0 0 12px}
.evc-consent-btns{display:flex;gap:8px}
.evc-consent-btns button{flex:1;padding:10px 12px;border-radius:8px;border:1px solid #1d1d1f;background:#fff;color:#1d1d1f;font:600 14px system-ui,sans-serif;cursor:pointer}
.evc-consent-foot{text-align:center;margin:0;padding:12px 16px}
.evc-consent-foot button{background:none;border:0;color:inherit;opacity:.7;text-decoration:underline;font:12px system-ui,sans-serif;cursor:pointer}
@media (prefers-color-scheme:dark){#evc-consent{background:#1d1d1f;color:#f5f5f7;border-color:rgba(255,255,255,.15)}#evc-consent p,#evc-consent a{color:#f5f5f7}.evc-consent-btns button{background:#1d1d1f;color:#f5f5f7;border-color:#f5f5f7}}
</style>
<script>
(function(){
  var b = document.getElementById('evc-consent');
  window.evcConsent = ${consent.analytics ? 'true' : 'false'};
  document.querySelectorAll('[data-evc-consent]').forEach(function(btn){
    btn.addEventListener('click', function(){
      var yes = btn.getAttribute('data-evc-consent') === 'yes';
      window.evcConsent = yes; b.hidden = true;
      fetch('/api/consent', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ analytics: yes }) }).catch(function(){});
    });
  });
  document.querySelectorAll('[data-evc-consent-open]').forEach(function(btn){
    btn.addEventListener('click', function(){ b.hidden = false; });
  });
  // Opening a session's or a speaker's details, recorded only after a yes.
  document.addEventListener('click', function(e){
    if (!window.evcConsent || !e.target.closest) return;
    var el = e.target.closest('[data-evc-ref]');
    if (!el) return;
    try { navigator.sendBeacon('/api/site-events', new Blob([JSON.stringify({ refs: [el.getAttribute('data-evc-ref')] })], { type: 'application/json' })); } catch (x) {}
  });
})();
</script>`;
}

// Appended just before </body> of any public page an event serves. A crawler
// gets the page without it: it cannot answer, and the base page is the one
// that should be indexed.
export function withConsentBanner(req, event, html) {
  if (!settingsOf(event).enabled || isCrawler(req)) return html;
  const banner = consentBannerHtml(event, req.lang, consentOf(req, event));
  const i = html.lastIndexOf('</body>');
  return i < 0 ? html + banner : html.slice(0, i) + banner + html.slice(i);
}

// The organizer's Clarity tag, put before </head>. With the consent banner on
// it waits for a yes: at once if the cookie already says yes, else on the
// click. With the banner off, consent is the organizer's to collect.
export function withClarity(req, event, html) {
  const s = settingsOf(event);
  if (!s.clarity_id || isCrawler(req)) return html;
  const wait = s.enabled && !consentOf(req, event).analytics;
  const tag = `<script>(function(){
  function go(){ if (window.clarity) return;
    (function(c,l,a,r,i,t,y){c[a]=c[a]||function(){(c[a].q=c[a].q||[]).push(arguments)};t=l.createElement(r);t.async=1;t.src="https://www.clarity.ms/tag/"+i;y=l.getElementsByTagName(r)[0];y.parentNode.insertBefore(t,y);})(window,document,"clarity","script",${JSON.stringify(s.clarity_id)});
  }
  ${wait ? `document.addEventListener('click', function f(e){
    if (e.target.closest && e.target.closest('[data-evc-consent="yes"]')) { document.removeEventListener('click', f); go(); }
  });` : 'go();'}
})();</script>`;
  const i = html.indexOf('</head>');
  return i < 0 ? html + tag : html.slice(0, i) + tag + html.slice(i);
}

// ── landing variants (landing-variants.js) ──────────────────────────────

const CTX_COOKIE = 'evc_ctx';

// The context a variant is matched on: where this visit came from. Taken
// from the URL and the referring site only. With a yes it is kept for the
// browser session (evc_ctx), so a LinkedIn visitor still gets the LinkedIn
// words on the second page; without one it lasts exactly one request.
export function visitorContext(req, res, event, ownSuffix = '') {
  const c = consentOf(req, event);
  const q = req.query || {};
  let ref = '';
  try { ref = new URL(String(req.get('referer') || '')).hostname; } catch (e) {}
  let ctx = {
    source: String(q.utm_source || '').slice(0, 80),
    campaign: String(q.utm_campaign || '').slice(0, 80),
    channel: channelOf(ref, ownSuffix),
  };
  const fromUrl = ctx.source || ctx.campaign || ctx.channel;
  if (c.analytics) {
    if (fromUrl) res.cookie(CTX_COOKIE, JSON.stringify(ctx), { sameSite: 'lax', httpOnly: true, secure: process.env.NODE_ENV === 'production', path: '/' });
    else { try { const k = JSON.parse(req.cookies[CTX_COOKIE] || 'null'); if (k) ctx = { source: String(k.source || ''), campaign: String(k.campaign || ''), channel: String(k.channel || '') }; } catch (e) {} }
  }
  // The holdout is drawn only among visitors who said yes: they are the
  // only ones whose registration can be traced back to what they saw, so
  // they are the only ones a comparison can be made on.
  const pct = settingsOf(event).holdout_pct;
  const holdout = !!(c.vid && pct && bucketOf(event.id, c.vid) < pct);
  return { ...ctx, holdout, vid: c.vid, applied: [] };
}

export function bucketOf(eventId, vid) {
  return crypto.createHash('sha1').update(`${eventId}:${vid}`).digest().readUInt32BE(0) % 100;
}

// After a page is sent: which variants (or the holdout) this consenting
// visitor saw. One row per page view and variant; nothing for a no.
export async function recordExposure(pool, event, ctx) {
  if (!ctx || !ctx.vid) return;
  const ids = ctx.holdout ? ['holdout'] : [...new Set(ctx.applied || [])];
  for (const v of ids) await pool.query(
    `INSERT INTO visitor_events (event_id, visitor_id, kind, variant) VALUES ($1,$2,'exposure',$3)`, [event.id, ctx.vid, v]);
}

// A consenting visitor opened a session's or a speaker's details. Ids are
// checked against this event, so the table holds nothing it cannot explain.
export async function recordSiteEvents(pool, req, event, refs) {
  const c = consentOf(req, event);
  if (!c.analytics || !c.vid) return 0;
  let n = 0;
  for (const r of (Array.isArray(refs) ? refs : []).slice(0, 20)) {
    const m = /^(s|p):([0-9a-f-]{36})$/i.exec(String(r || ''));
    if (!m) continue;
    const kind = m[1] === 's' ? 'session' : 'speaker';
    const table = kind === 'session' ? 'sessions' : 'speakers';
    const ins = await pool.query(
      `INSERT INTO visitor_events (event_id, visitor_id, kind, ref)
       SELECT $1, $2, $3, id FROM ${table} WHERE id = $4 AND event_id = $1`, [event.id, c.vid, kind, m[2]]);
    n += ins.rowCount;
  }
  return n;
}

// What a registrant looked at on the site before registering, for their
// first For You feed (session-recommendations.js#scoreSession, siteLook).
// Empty unless they said yes and registered under that visitor.
export async function siteInterestOf(db, eventId, registrantId) {
  const { rows } = await db.query(
    `SELECT ve.kind, ve.ref FROM visitor_events ve
       JOIN registrants r ON r.visitor_id = ve.visitor_id AND r.event_id = ve.event_id
      WHERE r.id = $1 AND ve.event_id = $2 AND ve.kind IN ('session','speaker')`, [registrantId, eventId]);
  return {
    sessionIds: new Set(rows.filter(r => r.kind === 'session').map(r => r.ref)),
    speakerIds: new Set(rows.filter(r => r.kind === 'speaker').map(r => r.ref)),
  };
}

// Per variant: consenting visitors who saw it and how many registered,
// against the holdout. An arm under 30 people is "too few to tell", the
// steering report's rule.
export async function variantResults(pool, eventId) {
  const { rows } = await pool.query(
    `SELECT ve.variant, count(DISTINCT ve.visitor_id)::int AS visitors,
            count(DISTINCT r.visitor_id)::int AS registered
       FROM visitor_events ve
       LEFT JOIN registrants r ON r.event_id = ve.event_id AND r.visitor_id = ve.visitor_id
      WHERE ve.event_id = $1 AND ve.kind = 'exposure'
      GROUP BY ve.variant`, [eventId]);
  return rows.map(r => ({ ...r, too_few: r.visitors < 30,
    rate: r.visitors >= 30 ? Math.round(1000 * r.registered / r.visitors) / 10 : null }));
}

export async function pruneVisitorEvents(pool) {
  await pool.query(`DELETE FROM visitor_events WHERE created_at < now() - interval '180 days'`);
}

export function isCrawler(req) {
  return /bot|crawl|spider|slurp|facebookexternalhit|embedly|preview|whatsapp|telegram/i.test(String(req.get && req.get('user-agent') || ''));
}
