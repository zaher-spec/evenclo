// scripts/test-landing-variants.mjs — landing variants and the site's interest
// signal (landing-variants.js, personalize.js, migration 113).
//
//   node scripts/test-landing-variants.mjs      (DATABASE_URL, else /tmp:5433)
//
// The rules: a variant changes a section's own words and nothing else; it is
// matched on where the visit came from, never on who the visitor is; the
// editor, a preview, a crawler and the holdout get the base page; the site
// records what someone opened only after a yes, and only ids of this event;
// a registrant's first recommendations can then say "you looked at this".
import crypto from 'node:crypto';
import pg from 'pg';
import { channelOf, matchVariant, applyVariant, editableFields } from '../landing-variants.js';
import { SECTIONS } from '../section-registry.js';
import { renderPageHtml } from '../section-renderer.js';
import { cleanVariants } from '../routes/personalize.js';
import { visitorContext, recordSiteEvents, siteInterestOf, variantResults, bucketOf, recordExposure } from '../personalize.js';
import { scoreSession } from '../session-recommendations.js';

let ok = 0, fail = 0;
const t = (n, c, extra = '') => { if (c) { console.log('  ok   ' + n); ok++; } else { console.log('  FAIL ' + n + ' ' + extra); fail++; } };

console.log('\nwhere a visit came from');
t('LinkedIn', channelOf('www.linkedin.com') === 'linkedin' && channelOf('lnkd.in') === 'linkedin');
t('Google, any country', channelOf('www.google.com.eg') === 'google');
t('our own site is not a referrer', channelOf('demo.evenclo.com', 'evenclo.com') === '');
t('anything else is "other"', channelOf('news.example.org') === 'other');

console.log('\nwhich variant');
const vs = [
  { id: 'hr', when: { campaign: 'HR-Leaders' }, set: { title: 'Built for HR teams' } },
  { id: 'li', when: { channel: 'linkedin' }, set: { title: 'Seen on LinkedIn' } },
  { id: 'all', when: {}, set: { title: 'Everyone' } },
  { id: 'ar', when: { channel: 'facebook' }, lang: 'ar', set: { title: 'بالعربية' } },
];
t('a campaign match, case-insensitive', matchVariant(vs, { campaign: 'hr-leaders', channel: 'linkedin' })?.id === 'hr');
t('first match wins', matchVariant(vs, { campaign: 'other', channel: 'linkedin' })?.id === 'li');
t('a variant with no condition never matches', matchVariant([vs[2]], { campaign: '', channel: '' }) === null);
t('a language-bound variant waits for its language', matchVariant(vs, { channel: 'facebook' }, 'en') === null && matchVariant(vs, { channel: 'facebook' }, 'ar')?.id === 'ar');
const hero = editableFields(SECTIONS.hero);
t('the editable fields are the section\'s own text', hero.includes('title') && !hero.some(k => /url|image|list/.test(k)));
const applied = applyVariant({ heading: 'Base', cta_url: '/register' }, { set: { title: 'New', cta_url: 'https://evil' } }, hero);
t('only editable text is replaced', applied.title === 'New' && applied.cta_url === '/register');

console.log('\nwhat an organizer may save');
t('no condition is refused', !!cleanVariants([{ when: {}, set: { title: 'x' } }], hero).error);
t('no words is refused', !!cleanVariants([{ when: { source: 'x' }, set: {} }], hero).error);
t('an unknown channel is refused', !!cleanVariants([{ when: { channel: 'myspace' }, set: { title: 'x' } }], hero).error);
const cleaned = cleanVariants([{ when: { source: 'li', bogus: 'x' }, set: { title: 'H', price: '0' } }], hero);
t('unknown keys are dropped and an id is given', !cleaned.error && !('bogus' in cleaned.variants[0].when) && !('price' in cleaned.variants[0].set) && cleaned.variants[0].id);
t('seven variants are too many', !!cleanVariants([...Array(7)].map(() => ({ when: { source: 'a' }, set: { title: 'b' } })), hero).error);

console.log('\nthe page');
const ev = { id: crypto.randomUUID(), title: 'Expo', slug: 'expo', personalization: { enabled: true } };
const page = { title: 'Home', slug: '' };
const sec = { id: crypto.randomUUID(), type: 'hero', visible: true, content: { title: 'Base heading', variants: [vs[0]] } };
const html = (event, opts = {}) => renderPageHtml(page, event, [sec], { lang: 'en', ...opts });
const ctx = { campaign: 'hr-leaders', applied: [] };
const seen = html({ ...ev, visitor_ctx: ctx });
t('a matching visitor sees the variant', seen.includes('Built for HR teams') && !seen.includes('Base heading'));
t('and the server is told which', ctx.applied.join() === 'hr');
t('no context: the base page', html(ev).includes('Base heading'));
t('the holdout gets the base page', html({ ...ev, visitor_ctx: { campaign: 'hr-leaders', holdout: true } }).includes('Base heading'));
t('the editor gets the base page', html({ ...ev, visitor_ctx: { campaign: 'hr-leaders' } }, { editorMode: true }).includes('Base heading'));
t('a preview gets the base page', html({ ...ev, visitor_ctx: { campaign: 'hr-leaders' } }, { preview: true }).includes('Base heading'));
t('the variants never reach the markup', !seen.includes('HR-Leaders') && !html(ev).includes('Built for HR teams'));

console.log('\nthe holdout and the context');
const fakeRes = { cookie() {} };
const reqOf = (cookies, query = {}, referer = '') => ({ cookies, query, get: (h) => (h === 'referer' ? referer : '') });
const vid = crypto.randomUUID();
const evOn = { ...ev, personalization: { enabled: true, holdout_pct: 20 } };
const c1 = visitorContext(reqOf({}, { utm_campaign: 'x' }, 'https://www.linkedin.com/feed'), fakeRes, evOn);
t('without a yes: context from the request, no holdout, no id', c1.campaign === 'x' && c1.channel === 'linkedin' && !c1.holdout && !c1.vid);
const inHold = [...Array(400)].map(() => crypto.randomUUID()).filter(id => bucketOf(ev.id, id) < 20).length;
t('the holdout is about the share set (20% of 400)', inHold > 50 && inHold < 110, String(inHold));
const c2 = visitorContext(reqOf({ evc_consent: '1:yes', evc_vid: vid, evc_ctx: JSON.stringify({ source: 'li', campaign: 'c', channel: 'linkedin' }) }), fakeRes, evOn);
t('with a yes, the campaign is kept across pages', c2.source === 'li' && c2.channel === 'linkedin' && c2.vid === vid);
const c3 = visitorContext(reqOf({ evc_ctx: JSON.stringify({ source: 'li' }) }), fakeRes, evOn);
t('without a yes, a stored context is ignored', c3.source === '');

// ── the database half ──
const pool = process.env.DATABASE_URL
  ? new pg.Pool({ connectionString: process.env.DATABASE_URL })
  : new pg.Pool({ host: '/tmp', port: 5433, user: 'postgres', database: 'evenclo' });
const tag = 'lv-' + crypto.randomBytes(3).toString('hex');
const { rows: [tenant] } = await pool.query(`SELECT tenant_id AS id FROM events WHERE slug = 'payment-test'`);
const { rows: [dbEv] } = await pool.query(
  `INSERT INTO events (tenant_id, title, slug, personalization) VALUES ($1,$2,$2,$3) RETURNING *`, [tenant.id, tag, { enabled: true }]);
const { rows: [other] } = await pool.query(`INSERT INTO events (tenant_id, title, slug) VALUES ($1,$2,$2) RETURNING *`, [tenant.id, tag + '-o']);
const { rows: [sess] } = await pool.query(`INSERT INTO sessions (event_id, title) VALUES ($1,'Hiring in 2027') RETURNING id`, [dbEv.id]);
const { rows: [foreign] } = await pool.query(`INSERT INTO sessions (event_id, title) VALUES ($1,'Elsewhere') RETURNING id`, [other.id]);
const { rows: [spk] } = await pool.query(`INSERT INTO speakers (event_id, full_name) VALUES ($1,'Dina Farouk') RETURNING id`, [dbEv.id]);

try {
  console.log('\nwhat the site records');
  const yes = reqOf({ evc_consent: '1:yes', evc_vid: vid });
  t('nothing without a yes', await recordSiteEvents(pool, reqOf({ evc_vid: vid }), dbEv, [`s:${sess.id}`]) === 0);
  t('a session and a speaker after a yes', await recordSiteEvents(pool, yes, dbEv, [`s:${sess.id}`, `p:${spk.id}`]) === 2);
  t('never another event\'s session', await recordSiteEvents(pool, yes, dbEv, [`s:${foreign.id}`, 'junk', 's:not-a-uuid']) === 0);

  console.log('\nthe first feed');
  const { rows: [reg] } = await pool.query(
    `INSERT INTO registrants (event_id, email, full_name, status, qr_code, visitor_id) VALUES ($1,$2,'R','confirmed',$3,$4) RETURNING id`,
    [dbEv.id, `${tag}@x.test`, crypto.randomUUID(), vid]);
  const site = await siteInterestOf(pool, dbEv.id, reg.id);
  t('their visitor\'s opens become theirs', site.sessionIds.has(sess.id) && site.speakerIds.has(spk.id));
  const r1 = scoreSession({ siteSessionIds: site.sessionIds }, { id: sess.id, speakers: [] });
  t('a session they opened is recommended, saying why', r1 && r1.reasons.includes('You looked at this on the event site'));
  const r2 = scoreSession({ siteSpeakerIds: site.speakerIds }, { id: crypto.randomUUID(), speakers: [{ id: spk.id, name: 'Dina Farouk' }] });
  t('so is another session by a speaker they read about', r2 && r2.reasons[0] === 'You read about Dina Farouk on the event site');
  t('nothing for someone with no site history', scoreSession({}, { id: sess.id, speakers: [] }) === null);
  const { rows: [stranger] } = await pool.query(
    `INSERT INTO registrants (event_id, email, full_name, status, qr_code) VALUES ($1,$2,'S','confirmed',$3) RETURNING id`,
    [dbEv.id, `${tag}-s@x.test`, crypto.randomUUID()]);
  t('a registrant without a linked visitor has none', (await siteInterestOf(pool, dbEv.id, stranger.id)).sessionIds.size === 0);

  console.log('\nresults');
  await recordExposure(pool, dbEv, { vid, applied: ['hr', 'hr'] });
  await recordExposure(pool, dbEv, { vid: null, applied: ['hr'] });
  const res = await variantResults(pool, dbEv.id);
  t('one visitor, one registration, too few to tell', res.length === 1 && res[0].visitors === 1 && res[0].registered === 1 && res[0].too_few && res[0].rate === null, JSON.stringify(res));
} finally {
  await pool.query(`DELETE FROM visitor_events WHERE event_id = ANY($1)`, [[dbEv.id, other.id]]);
  await pool.query(`DELETE FROM registrants WHERE event_id = $1`, [dbEv.id]);
  await pool.query(`DELETE FROM sessions WHERE event_id = ANY($1)`, [[dbEv.id, other.id]]);
  await pool.query(`DELETE FROM speakers WHERE event_id = $1`, [dbEv.id]);
  await pool.query(`DELETE FROM events WHERE id = ANY($1)`, [[dbEv.id, other.id]]);
  await pool.end();
}
console.log(`\n${ok} passed${fail ? `, ${fail} failed` : ''}`);
if (fail) process.exitCode = 1;
