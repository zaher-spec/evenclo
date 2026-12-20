// scripts/test-hub-rules.mjs — EventHub's pure rules (hub-rules.js) and the
// work-email check agencies sign up with. No database, no network.
//   node scripts/test-hub-rules.mjs
import {
  SERVICES, GROUPS, UNITS, DETAIL_FIELDS, cleanProfile, cleanDetails, cleanServices, completeness, licenceValid,
  needsLicence, needsReReview, domainMatches, hostOf, worksInGulf, detailFieldsFor, cleanWaitlist, csvSafe, availabilityFresh,
} from '../hub-rules.js';
import { isWorkEmail } from '../payments/pricing.js';
import { renderHubPage, HUB_TEXT } from '../hub-renderer.js';

let pass = 0;
const t = (n, f) => { try { f(); console.log('  ok  ' + n); pass++; } catch (e) { console.error('  FAIL ' + n + '\n       ' + e.message); process.exitCode = 1; } };
const eq = (a, b, m) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m || ''} expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); };
const ok = (v, m) => { if (!v) throw new Error(m || 'expected truthy'); };

t('every service has a known group, both languages, a unique key', () => {
  const g = new Set(GROUPS.map((x) => x.key)), keys = new Set();
  for (const s of SERVICES) { ok(g.has(s.group), s.key); ok(s.en && s.ar, s.key); ok(!keys.has(s.key), 'dup ' + s.key); keys.add(s.key); }
});
t('ushers, hosts and security are in the list; every security service needs a licence', () => {
  for (const k of ['ushers', 'hosts', 'registration', 'crowd_marshals', 'event_security', 'gate_staff', 'close_protection']) ok(SERVICES.some((s) => s.key === k), k);
  for (const s of SERVICES.filter((x) => x.group === 'security')) ok(needsLicence(s.key), s.key);
  ok(!needsLicence('ushers'));
});
t('every page string exists in both languages', () => {
  const en = Object.keys(HUB_TEXT.en), ar = new Set(Object.keys(HUB_TEXT.ar));
  eq(en.filter((k) => !ar.has(k)), [], 'missing in ar');
  for (const f of DETAIL_FIELDS) ok(HUB_TEXT.en['d_' + f.key], 'label for ' + f.key);
  for (const u of UNITS) ok(u.ar, u.key);
});
t('agencies need a work email: gmail, hotmail, yahoo.com.eg are refused', () => {
  ok(isWorkEmail('mona@novastage-events.com'));
  for (const e of ['a@gmail.com', 'a@hotmail.com', 'a@yahoo.com.eg', 'a@outlook.sa', 'a@icloud.com']) ok(!isWorkEmail(e), e);
});
t('website must sit on the email domain for the badge', () => {
  ok(domainMatches('https://www.novastage-events.com/about', 'novastage-events.com'));
  ok(domainMatches('events.nova.com', 'nova.com'));
  ok(!domainMatches('https://evil-nova.com', 'nova.com'));
  ok(!domainMatches('', 'nova.com'));
  eq(hostOf('HTTPS://WWW.Nova.com/x?y'), 'nova.com');
});
t('profile cleaning refuses bad numbers and drops unknown languages', () => {
  eq(cleanProfile({ years_experience: 'many' }, 'freelancer').error, 'Years of experience is a whole number from 0 to 60');
  eq(cleanProfile({ phone: 'call me' }, 'freelancer').error, 'That phone number does not look right');
  const { p } = cleanProfile({ name: ' Layla ', languages: ['ar', 'xx', 'en', 'ar'], years_experience: '4', team_size: '10-24' }, 'freelancer');
  eq([p.name, p.languages, p.years_experience, p.team_size], ['Layla', ['ar', 'en'], 4, undefined]);
  eq(cleanProfile({ founded_year: '1700' }, 'agency').error, 'The year founded does not look right');
});
t('role fields are asked only for the roles picked; Gulf fields only for Gulf work', () => {
  const hosts = [{ service_key: 'hosts' }], guards = [{ service_key: 'event_security' }], photo = [{ service_key: 'photography' }];
  const keys = (p, s) => detailFieldsFor(p, s).map((f) => f.key);
  ok(keys({}, hosts).includes('height_cm') && keys({}, hosts).includes('gender'));
  ok(!keys({}, photo).includes('gender') && !keys({}, photo).includes('height_cm'));
  ok(keys({}, guards).includes('security_years'));
  ok(!keys({ country: 'EG', cities: ['Cairo'] }, hosts).includes('work_status'));
  ok(worksInGulf({ country: 'EG', cities: ['Cairo', 'riyadh'] }));
  ok(keys({ country: 'EG', cities: ['Riyadh'] }, hosts).includes('work_status'));
  const d = cleanDetails({ gender: 'female', height_cm: '172', security_years: 9, shifts: ['night', 'x'], nationality: 'Egyptian' }, { country: 'EG', cities: [] }, hosts);
  eq(d, { gender: 'female', height_cm: 172, shifts: ['night'] }, 'security_years and nationality dropped');
});
t('services: at most 8, a known unit, top price not below start, headcount only for agency people roles', () => {
  ok(cleanServices(Array.from({ length: 9 }, (_, i) => ({ service_key: SERVICES[i].key, unit: 'day' })), 'freelancer').error);
  eq(cleanServices([{ service_key: 'nope', unit: 'day' }], 'freelancer').error, 'Unknown service');
  ok(cleanServices([{ service_key: 'hosts', unit: 'weekly' }], 'freelancer').error);
  ok(cleanServices([{ service_key: 'hosts', unit: 'day', price_from: 500, price_to: 100 }], 'freelancer').error);
  const a = cleanServices([{ service_key: 'hosts', unit: 'person_day', price_from: '520', currency: 'SAR', headcount: '40' }, { service_key: 'av', unit: 'event', headcount: 3 }], 'agency').services;
  eq([a[0].headcount, a[0].price_from, a[0].currency, a[1].headcount], [40, 520, 'SAR', null]);
  eq(cleanServices([{ service_key: 'hosts', unit: 'day', headcount: 40 }], 'freelancer').services[0].headcount, null);
});
t('a host qualifies with a photo and two past events; a photographer needs portfolio', () => {
  const base = { kind: 'freelancer', name: 'N', headline: 'h', phone: '+20 100', city: 'Cairo', cities: ['Cairo'], languages: ['ar'], years_experience: 2 };
  const hosts = [{ service_key: 'hosts', price_from: 500 }];
  ok(!completeness({ ...base, details: { past_events: ['A'] } }, hosts, [{ kind: 'photo' }]).ready);
  ok(completeness({ ...base, details: { past_events: ['A', 'B'] } }, hosts, [{ kind: 'photo' }]).ready);
  const ph = [{ service_key: 'photography', price_from: 5000 }];
  eq(completeness(base, ph, [{ kind: 'photo' }]).missing, ['portfolio']);
  ok(completeness(base, ph, [{ kind: 'portfolio' }, { kind: 'link' }]).ready);
  eq(completeness(base, [{ service_key: 'hosts', price_from: null }], []).missing.includes('prices'), true);
});
t('a guard needs a licence with an expiry before review, and a checked one to be found', () => {
  const base = { kind: 'freelancer', name: 'N', headline: 'h', phone: '+20 100', city: 'Cairo', cities: ['Cairo'], languages: ['ar'], years_experience: 2, details: { past_events: ['A', 'B'] } };
  const g = [{ service_key: 'event_security', price_from: 400 }];
  eq(completeness(base, g, [{ kind: 'photo' }]).missing, ['licence:event_security']);
  ok(completeness(base, g, [{ kind: 'photo' }, { kind: 'licence', service_key: 'event_security', expires_on: '2027-05-01' }]).ready);
  const lic = (o) => [{ kind: 'licence', service_key: 'event_security', expires_on: '2027-05-01', ...o }];
  ok(!licenceValid(lic({}), 'event_security', '2026-12-20'), 'unchecked');
  ok(licenceValid(lic({ checked_at: 'x' }), 'event_security', '2026-12-20'));
  ok(!licenceValid(lic({ checked_at: 'x' }), 'event_security', '2027-05-02'), 'expired');
  ok(!licenceValid(lic({ checked_at: 'x' }), 'gate_staff', '2026-12-20'), 'another service');
});
t('an approved agency goes back to review when its name, website or registration changes', () => {
  const before = { kind: 'agency', status: 'approved', name: 'Nova', website: 'nova.com', registration_no: null, bio: 'a' };
  ok(!needsReReview(before, { name: 'Nova', website: 'nova.com', registration_no: null, bio: 'b' }));
  ok(needsReReview(before, { name: 'Nova Events', website: 'nova.com' }));
  ok(needsReReview(before, { name: 'Nova', website: null }));
  ok(!needsReReview({ ...before, kind: 'freelancer' }, { name: 'X' }));
  ok(!needsReReview({ ...before, status: 'draft' }, { name: 'X' }));
});
t('waitlist: name and email needed, services kept only if known, language defaults to English', () => {
  eq(cleanWaitlist({ email: 'a@b.co' }).error, 'Add your name');
  eq(cleanWaitlist({ name: 'A', email: 'nope' }).error, 'Add a valid email address');
  const { w } = cleanWaitlist({ name: 'A', email: ' Mona@Nova.COM ', services: ['security', 'hosts', 'zzz'], events_per_year: '6-20', lang: 'fr' });
  eq([w.email, w.services, w.events_per_year, w.lang], ['mona@nova.com', ['security', 'hosts'], '6-20', 'en']);
});
t('CSV cells that Excel would run as formulas are made text', () => {
  eq(csvSafe('=HYPERLINK("x")'), `'=HYPERLINK("x")`); eq(csvSafe('+201001234567'), `'+201001234567`); eq(csvSafe('Nova'), 'Nova'); eq(csvSafe(5), 5);
});
t('availability is fresh for 14 days', () => {
  const now = new Date('2026-12-20T10:00:00Z');
  ok(availabilityFresh('2026-12-10T10:00:00Z', now)); ok(!availabilityFresh('2026-12-01T10:00:00Z', now)); ok(!availabilityFresh(null, now));
});
t('every page renders in both languages, Arabic right to left', () => {
  for (const p of ['home', 'join', 'signin', 'me', 'answer', 'nope']) for (const l of ['en', 'ar']) {
    const h = renderHubPage(p, l, { kind: 'agency' });
    ok(h.startsWith('<!DOCTYPE html>') && h.includes(`dir="${l === 'ar' ? 'rtl' : 'ltr'}"`), `${p} ${l}`);
  }
  ok(renderHubPage('home', 'en').includes('id="wl"'), 'the waitlist form is on the home page');
  ok(!renderHubPage('home', 'en').includes('noindex') && renderHubPage('me', 'en').includes('noindex'));
});

console.log(`\n${pass} passed`);
