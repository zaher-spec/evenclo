// scripts/test-consent.mjs — the consent banner and what a yes or a no does
// (personalize.js, migration 110).
//
//   node scripts/test-consent.mjs      (DATABASE_URL, else /tmp:5433)
//
// The rules: nothing is asked, set or stored on an event that has not
// switched personalization on; the visitor cookie exists only after a yes and
// only personalize.js#recordConsent sets it; a no clears it and unlinks the
// registrant; a registration made after a yes carries the visitor id.
import fs from 'node:fs';
import crypto from 'node:crypto';
import express from 'express';
import cookieParser from 'cookie-parser';
import pg from 'pg';
import { consentOf, consentBannerHtml, withConsentBanner, withClarity, settingsOf, VID_COOKIE } from '../personalize.js';

let ok = 0, fail = 0;
const t = (n, c, extra = '') => { if (c) { console.log('  ok   ' + n); ok++; } else { console.log('  FAIL ' + n + ' ' + extra); fail++; } };
const req = (cookies = {}, ua = 'Mozilla/5.0') => ({ cookies, lang: 'en', get: (h) => (h === 'user-agent' ? ua : '') });

console.log('\noff means off');
const off = { id: 'e', personalization: null };
const on = { id: 'e', personalization: { enabled: true, privacy_url: 'https://org.example/privacy', policy_version: 2 } };
t('no settings: personalization is off', settingsOf(off).enabled === false);
t('an event that is off gets no banner', consentBannerHtml(off, 'en', consentOf(req(), off)) === '');
t('and its pages are untouched', withConsentBanner(req(), off, '<html><body>x</body></html>') === '<html><body>x</body></html>');

console.log('\nthe banner');
const html = withConsentBanner(req(), on, '<html><body>x</body></html>');
t('appended before </body>', /x\s*<div id="evc-consent"[\s\S]*<\/script><\/body><\/html>$/.test(html));
t('open for someone who has not answered', !/id="evc-consent"[^>]*hidden/.test(html));
const buttons = html.match(/<button type="button" data-evc-consent="(yes|no)">/g) || [];
t('two answers, the same element and class: equal weight', buttons.length === 2);
t('links the organizer\'s privacy policy', html.includes('href="https://org.example/privacy"'));
t('in Arabic for an Arabic page', consentBannerHtml(on, 'ar', consentOf(req(), on)).includes('لا أسمح'));
t('a crawler gets the page without it', withConsentBanner(req({}, 'Googlebot/2.1'), on, '<body>x</body>') === '<body>x</body>');

console.log('\nthe cookies say what was chosen');
t('an answer for this policy version counts', consentOf(req({ evc_consent: '2:yes', evc_vid: crypto.randomUUID() }), on).analytics === true);
t('an answer for an older policy asks again', consentOf(req({ evc_consent: '1:yes' }), on).asked === false);
t('a no is asked but not granted', (() => { const c = consentOf(req({ evc_consent: '2:no' }), on); return c.asked && !c.analytics; })());
t('a forged visitor id is ignored', consentOf(req({ evc_consent: '2:yes', evc_vid: 'not-a-uuid' }), on).vid === null);
t('a visitor id without a yes is ignored', consentOf(req({ evc_consent: '2:no', evc_vid: crypto.randomUUID() }), on).vid === null);
t('the banner stays closed once answered', /id="evc-consent"[^>]*hidden/.test(consentBannerHtml(on, 'en', consentOf(req({ evc_consent: '2:no' }), on))));

console.log('\nthe organizer\'s Clarity');
const page = '<!DOCTYPE html><html><head><title>x</title></head><body>x</body></html>';
const cl = (p) => ({ id: 'e', personalization: { ...p, clarity_id: 'abcd1234ef' } });
t('no project id: the page is untouched', withClarity(req(), on, page) === page);
t('a malformed id is dropped', settingsOf({ personalization: { clarity_id: 'x"};alert(1)//' } }).clarity_id === '');
const bare = withClarity(req(), cl({ enabled: false }), page);
t('banner off: the tag loads at once, before </head>', /clarity\.ms\/tag\/[\s\S]*"abcd1234ef"[\s\S]*go\(\);\s*\}\)\(\);<\/script><\/head>/.test(bare));
const waiting = withClarity(req(), cl({ enabled: true, policy_version: 2 }), page);
t('banner on, not answered: waits for the yes click', waiting.includes('data-evc-consent="yes"') && !/\n\s*go\(\);/.test(waiting));
t('banner on, said no: still waits', withClarity(req({ evc_consent: '2:no' }), cl({ enabled: true, policy_version: 2 }), page).includes('removeEventListener'));
t('banner on, said yes: loads at once', !withClarity(req({ evc_consent: '2:yes' }), cl({ enabled: true, policy_version: 2 }), page).includes('removeEventListener'));
t('a crawler is not recorded', withClarity(req({}, 'Googlebot/2.1'), cl({}), page) === page);
t('the banner names Clarity when it is on', consentBannerHtml(cl({ enabled: true }), 'en', consentOf(req(), cl({ enabled: true }))).includes('Microsoft Clarity'));
t('and in Arabic', consentBannerHtml(cl({ enabled: true }), 'ar', consentOf(req(), cl({ enabled: true }))).includes('Microsoft Clarity'));

console.log('\nonly recordConsent sets the visitor cookie');
const offenders = [];
for (const f of fs.readdirSync('.').filter(f => f.endsWith('.js')).concat(fs.readdirSync('routes').map(f => 'routes/' + f))) {
  const src = fs.readFileSync(f, 'utf8');
  if (/res\.cookie\(\s*(VID_COOKIE|['"]evc_vid['"])/.test(src) && f !== 'personalize.js') offenders.push(f);
}
t('no other file sets evc_vid', !offenders.length, offenders.join(', '));
t('and there it is only under a yes', /if \(analytics\) \{[^}]*res\.cookie\(VID_COOKIE/.test(fs.readFileSync('personalize.js', 'utf8')));

// ── the routes ──
process.env.JWT_SECRET = 'test-secret';
process.env.ALLOW_EVENT_ID_HEADER = '1';
const { personalizePublicRoutes } = await import('../routes/personalize.js');
const { default: publicRoutes } = await import('../routes/public.js');
const pool = process.env.DATABASE_URL
  ? new pg.Pool({ connectionString: process.env.DATABASE_URL })
  : new pg.Pool({ host: '/tmp', port: 5433, user: 'postgres', database: 'evenclo' });
const tag = 'consent-' + crypto.randomBytes(3).toString('hex');
const { rows: [tenant] } = await pool.query(`SELECT tenant_id AS id FROM events WHERE slug = 'payment-test'`);
const { rows: [ev] } = await pool.query(
  `INSERT INTO events (tenant_id, title, slug, personalization) VALUES ($1,$2,$2,$3) RETURNING id`,
  [tenant.id, tag, { enabled: true, policy_version: 1 }]);
const app = express(); app.set('trust proxy', true); app.use(express.json()); app.use(cookieParser());
const { resolveEvent } = await import('../auth.js');
app.use(resolveEvent(pool));
app.use((q, _r, n) => { q.lang = 'en'; n(); });
app.use('/api', publicRoutes(pool));
app.use('/api', personalizePublicRoutes(pool));
const srv = app.listen(0);
const port = srv.address().port;
const call = (path, body, cookie = '') => fetch(`http://127.0.0.1:${port}/api${path}`, {
  method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Event-ID': ev.id, 'X-Forwarded-For': '10.79.1.1', Cookie: cookie },
  body: JSON.stringify(body) });
const cookiesOf = (r) => (r.headers.getSetCookie ? r.headers.getSetCookie() : []).map(c => c.split(';')[0]);

try {
  await pool.query(`DELETE FROM rate_limit_counters WHERE bucket LIKE '%10.79.1.1%'`);
  console.log('\nyes, registration, then no');
  const y = await call('/consent', { analytics: true });
  const yc = cookiesOf(y);
  const vid = (yc.find(c => c.startsWith(VID_COOKIE + '=')) || '').split('=')[1];
  t('a yes sets the visitor cookie and the answer', y.status === 200 && /^[0-9a-f-]{36}$/.test(vid || '') && yc.some(c => decodeURIComponent(c) === 'evc_consent=1:yes'), yc.join(' '));
  const { rows: [rec] } = await pool.query(`SELECT * FROM consent_records WHERE event_id = $1`, [ev.id]);
  t('the answer is recorded, with no IP', rec && rec.analytics === true && rec.visitor_id === vid && !('ip' in rec) && !('ip_address' in rec));
  const reg = await call('/registrants', { full_name: 'Visitor One', email: `${tag}@x.test` }, yc.join('; '));
  const { rows: [r] } = await pool.query(`SELECT visitor_id, consent_log FROM registrants WHERE event_id = $1`, [ev.id]);
  t('registering after a yes links the visitor', reg.status < 300 && r && r.visitor_id === vid, `${reg.status}`);
  t('and logs the yes beside any other consent', (r.consent_log || []).some(x => x.type === 'analytics' && x.granted));
  const n = await call('/consent', { analytics: false }, yc.join('; '));
  t('a no clears the visitor cookie', cookiesOf(n).some(c => c.startsWith(VID_COOKIE + '=') && c.endsWith('=')), cookiesOf(n).join(' '));
  const { rows: [r2] } = await pool.query(`SELECT visitor_id FROM registrants WHERE event_id = $1`, [ev.id]);
  t('and unlinks the registrant', r2.visitor_id === null);
  const fresh = await call('/consent', { analytics: false });
  t('a first answer of no sets no visitor cookie', !cookiesOf(fresh).some(c => c.startsWith(VID_COOKIE + '=') && !c.endsWith('=')));
  await pool.query(`UPDATE events SET personalization = NULL WHERE id = $1`, [ev.id]);
  t('an event that is off records nothing', (await call('/consent', { analytics: true })).status === 404);
} finally {
  srv.close();
  await pool.query(`DELETE FROM registration_responses WHERE registrant_id IN (SELECT id FROM registrants WHERE event_id = $1)`, [ev.id]).catch(() => {});
  await pool.query(`DELETE FROM registrants WHERE event_id = $1`, [ev.id]);
  await pool.query(`DELETE FROM consent_records WHERE event_id = $1`, [ev.id]);
  await pool.query(`DELETE FROM events WHERE id = $1`, [ev.id]);
  await pool.end();
}
console.log(`\n${ok} passed${fail ? `, ${fail} failed` : ''}`);
if (fail) process.exitCode = 1;
