// hub-rules.js — EventHub's rules, pure: no pool, no DOM, no imports.
// (docs/ARCHITECTURE.md "EventHub")
//
// One service list for agencies, freelancers and search, the role fields each
// service asks for, and the checks a profile passes before it can be reviewed
// and before it can be found. routes/eventhub.js (providers), routes/hub-admin.js
// (evenclo staff) and the pages (through /hub/api/taxonomy) all read this file.

export const GROUPS = [
  { key: 'staff',       en: 'On-site staff',      ar: 'الطاقم الميداني' },
  { key: 'security',    en: 'Security',           ar: 'الأمن' },
  { key: 'crew',        en: 'Crew and build',     ar: 'طاقم التركيب' },
  { key: 'technical',   en: 'Technical',          ar: 'الخدمات التقنية' },
  { key: 'creative',    en: 'Creative',           ar: 'الخدمات الإبداعية' },
  { key: 'hospitality', en: 'Hospitality',        ar: 'الضيافة' },
  { key: 'logistics',   en: 'Logistics',          ar: 'الخدمات اللوجستية' },
  { key: 'management',  en: 'Management',         ar: 'الإدارة والإنتاج' },
];

// `licence`: the service is never found in a search until staff have checked a
// licence for it that has not expired.
export const SERVICES = [
  { key: 'ushers',           group: 'staff', en: 'Ushers', ar: 'منظمو الدخول والإرشاد' },
  { key: 'hosts',            group: 'staff', en: 'Hosts and hostesses', ar: 'المضيفون والمضيفات' },
  { key: 'registration',     group: 'staff', en: 'Registration desk', ar: 'مكتب التسجيل' },
  { key: 'crowd_marshals',   group: 'staff', en: 'Crowd marshals', ar: 'منظمو الحشود' },
  { key: 'runners',          group: 'staff', en: 'Runners', ar: 'المساعدون الميدانيون' },
  { key: 'promoters',        group: 'staff', en: 'Brand ambassadors', ar: 'سفراء العلامات التجارية' },
  { key: 'interpretation',   group: 'staff', en: 'Interpretation', ar: 'الترجمة الفورية' },
  { key: 'event_security',   group: 'security', licence: true, en: 'Event security guards', ar: 'حراس أمن الفعاليات' },
  { key: 'gate_staff',       group: 'security', licence: true, en: 'Door and gate staff', ar: 'أمن البوابات والمداخل' },
  { key: 'crowd_control',    group: 'security', licence: true, en: 'Crowd control', ar: 'التحكم في الحشود' },
  { key: 'close_protection', group: 'security', licence: true, en: 'VIP close protection', ar: 'الحماية الشخصية لكبار الشخصيات' },
  { key: 'stage_hands',      group: 'crew', en: 'Stage hands', ar: 'عمال المسرح' },
  { key: 'riggers',          group: 'crew', en: 'Rigging', ar: 'التعليق والتثبيت' },
  { key: 'build_crew',       group: 'crew', en: 'Build and dismantle', ar: 'التركيب والفك' },
  { key: 'stand_build',      group: 'crew', en: 'Exhibition stand build', ar: 'بناء أجنحة المعارض' },
  { key: 'loaders',          group: 'crew', en: 'Loaders', ar: 'عمال التحميل' },
  { key: 'av',               group: 'technical', en: 'AV and staging', ar: 'الصوت والإضاءة والمسرح' },
  { key: 'led',              group: 'technical', en: 'LED screens', ar: 'الشاشات' },
  { key: 'live_stream',      group: 'technical', en: 'Live streaming', ar: 'البث المباشر' },
  { key: 'it_wifi',          group: 'technical', en: 'IT and Wi-Fi', ar: 'الشبكات والإنترنت' },
  { key: 'photography',      group: 'creative', en: 'Photography', ar: 'التصوير الفوتوغرافي' },
  { key: 'video',            group: 'creative', en: 'Video', ar: 'التصوير بالفيديو' },
  { key: 'design',           group: 'creative', en: 'Design and branding', ar: 'التصميم والهوية' },
  { key: 'printing',         group: 'creative', en: 'Printing', ar: 'الطباعة' },
  { key: 'decor',            group: 'creative', en: 'Décor and florals', ar: 'الديكور والزهور' },
  { key: 'entertainment',    group: 'creative', en: 'Entertainment', ar: 'الفقرات الترفيهية' },
  { key: 'mc',               group: 'creative', en: 'MC and presenters', ar: 'تقديم الفعاليات' },
  { key: 'catering',         group: 'hospitality', en: 'Catering', ar: 'التموين والضيافة' },
  { key: 'coffee',           group: 'hospitality', en: 'Coffee and beverages', ar: 'ركن القهوة والمشروبات' },
  { key: 'cleaning',         group: 'hospitality', en: 'Cleaning', ar: 'النظافة' },
  { key: 'medical',          group: 'hospitality', en: 'First aid and medical', ar: 'الإسعافات الأولية والخدمات الطبية' },
  { key: 'transport',        group: 'logistics', en: 'Transport', ar: 'النقل' },
  { key: 'accommodation',    group: 'logistics', en: 'Accommodation', ar: 'الإقامة' },
  { key: 'venue_sourcing',   group: 'logistics', en: 'Venue sourcing', ar: 'البحث عن القاعات' },
  { key: 'rentals',          group: 'logistics', en: 'Furniture and rentals', ar: 'تأجير الأثاث والمعدات' },
  { key: 'freight',          group: 'logistics', en: 'Freight and customs', ar: 'الشحن والتخليص الجمركي' },
  { key: 'full_event',       group: 'management', en: 'Full event management', ar: 'إدارة الفعاليات المتكاملة' },
  { key: 'production',       group: 'management', en: 'Event production', ar: 'إنتاج الفعاليات' },
  { key: 'project_manager',  group: 'management', en: 'Event project manager', ar: 'إدارة مشروع الفعالية' },
  { key: 'coordinator',      group: 'management', en: 'Event coordinator', ar: 'تنسيق الفعاليات' },
  { key: 'pr',               group: 'management', en: 'PR and media', ar: 'العلاقات العامة والإعلام' },
  { key: 'sponsorship',      group: 'management', en: 'Sponsorship sales', ar: 'مبيعات الرعاية' },
];
const SERVICE = Object.fromEntries(SERVICES.map((s) => [s.key, s]));
export const serviceOf = (key) => SERVICE[key] || null;
export const needsLicence = (key) => !!SERVICE[key]?.licence;
// People-on-the-floor groups: a photo and named past events stand in for a portfolio,
// and an agency gives a headcount.
export const PEOPLE_GROUPS = ['staff', 'security', 'crew'];

export const UNITS = [
  { key: 'hour',       en: 'per hour', ar: 'بالساعة' },
  { key: 'shift',      en: 'per shift', ar: 'للوردية' },
  { key: 'day',        en: 'per day', ar: 'باليوم' },
  { key: 'person_day', en: 'per person per day', ar: 'للفرد في اليوم' },
  { key: 'event',      en: 'per event', ar: 'للفعالية' },
  { key: 'sqm',        en: 'per m²', ar: 'للمتر المربع' },
  { key: 'package',    en: 'per package', ar: 'للباقة' },
  { key: 'project',    en: 'per project', ar: 'للمشروع' },
];
export const CURRENCIES = ['EGP', 'SAR', 'AED', 'USD'];

export const COUNTRIES = [
  { key: 'EG', en: 'Egypt', ar: 'مصر' },
  { key: 'SA', en: 'Saudi Arabia', ar: 'السعودية' },
  { key: 'AE', en: 'United Arab Emirates', ar: 'الإمارات' },
];
export const CITIES = [
  ['EG', 'Cairo', 'القاهرة'], ['EG', 'Giza', 'الجيزة'], ['EG', 'New Administrative Capital', 'العاصمة الإدارية الجديدة'],
  ['EG', 'Alexandria', 'الإسكندرية'], ['EG', 'El Alamein', 'العلمين'], ['EG', 'Sharm El Sheikh', 'شرم الشيخ'],
  ['EG', 'Hurghada', 'الغردقة'], ['EG', 'Luxor', 'الأقصر'], ['EG', 'Aswan', 'أسوان'], ['EG', 'Mansoura', 'المنصورة'],
  ['EG', 'Port Said', 'بورسعيد'],
  ['SA', 'Riyadh', 'الرياض'], ['SA', 'Jeddah', 'جدة'], ['SA', 'Dammam', 'الدمام'], ['SA', 'Khobar', 'الخبر'],
  ['SA', 'Mecca', 'مكة المكرمة'], ['SA', 'Medina', 'المدينة المنورة'], ['SA', 'AlUla', 'العلا'], ['SA', 'Abha', 'أبها'],
  ['SA', 'Tabuk', 'تبوك'],
  ['AE', 'Dubai', 'دبي'], ['AE', 'Abu Dhabi', 'أبوظبي'], ['AE', 'Sharjah', 'الشارقة'], ['AE', 'Ajman', 'عجمان'],
  ['AE', 'Ras Al Khaimah', 'رأس الخيمة'], ['AE', 'Al Ain', 'العين'],
].map(([country, en, ar]) => ({ country, en, ar }));
const CITY_COUNTRY = Object.fromEntries(CITIES.map((c) => [c.en.toLowerCase(), c.country]));
export const GULF = ['SA', 'AE'];

export const LANGUAGES = [
  { key: 'ar', en: 'Arabic', ar: 'العربية' }, { key: 'en', en: 'English', ar: 'الإنجليزية' },
  { key: 'fr', en: 'French', ar: 'الفرنسية' }, { key: 'de', en: 'German', ar: 'الألمانية' },
  { key: 'it', en: 'Italian', ar: 'الإيطالية' }, { key: 'es', en: 'Spanish', ar: 'الإسبانية' },
  { key: 'ru', en: 'Russian', ar: 'الروسية' }, { key: 'zh', en: 'Chinese', ar: 'الصينية' },
  { key: 'tr', en: 'Turkish', ar: 'التركية' },
];
const LANG_KEYS = LANGUAGES.map((l) => l.key);

export const TEAM_SIZES = ['1-9', '10-24', '25-49', '50-99', '100-249', '250+'];

// Fields a freelancer is asked only when a service of that group is picked
// (or, for `gulf`, when they work in Saudi Arabia or the UAE). National ID
// numbers are deliberately not here: Workforce stores those, encrypted.
export const DETAIL_FIELDS = [
  { key: 'gender',        when: ['staff', 'security'], type: 'choice', options: ['female', 'male'] },
  { key: 'height_cm',     when: ['staff'], type: 'int', min: 120, max: 230 },
  { key: 'uniform_size',  when: ['staff'], type: 'choice', options: ['XS', 'S', 'M', 'L', 'XL', 'XXL'] },
  { key: 'shifts',        when: ['staff', 'security', 'crew'], type: 'multi', options: ['day', 'night', 'split'] },
  { key: 'security_years', when: ['security'], type: 'int', min: 0, max: 60 },
  { key: 'first_aid',     when: ['security', 'staff', 'crew'], type: 'bool' },
  { key: 'height_work',   when: ['crew'], type: 'bool' },
  { key: 'rigging_cert',  when: ['crew'], type: 'bool' },
  { key: 'own_ppe',       when: ['crew'], type: 'bool' },
  { key: 'nationality',   when: ['gulf'], type: 'text', max: 60 },
  { key: 'work_status',   when: ['gulf'], type: 'choice', options: ['citizen', 'resident', 'visit', 'needs_permit'] },
  { key: 'past_events',   when: ['any'], type: 'list', max: 10 },
  { key: 'notice_days',   when: ['any'], type: 'int', min: 0, max: 365 },
];

const str = (v, max = 200) => { const s = String(v ?? '').trim(); return s ? s.slice(0, max) : null; };
const int = (v, min, max) => {
  if (v === '' || v == null) return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= min && n <= max ? n : undefined;
};
const money = (v) => {
  if (v === '' || v == null) return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 && n < 1e12 ? Math.round(n * 100) / 100 : undefined;
};
const list = (v, max, each = 80) => [...new Set((Array.isArray(v) ? v : []).map((x) => str(x, each)).filter(Boolean))].slice(0, max);

export const countryOfCity = (city) => CITY_COUNTRY[String(city || '').toLowerCase()] || null;
// Gulf work questions apply when they live or will work in Saudi Arabia or the UAE.
export const worksInGulf = (p) => GULF.includes(p.country) || (p.cities || []).some((c) => GULF.includes(countryOfCity(c)));

export const groupsOf = (services) => [...new Set((services || []).map((s) => SERVICE[s.service_key]?.group).filter(Boolean))];
export function detailFieldsFor(p, services) {
  const g = new Set(groupsOf(services));
  if (worksInGulf(p)) g.add('gulf');
  g.add('any');
  return DETAIL_FIELDS.filter((f) => f.when.some((w) => g.has(w)));
}

// A website's bare host, or null. Used to compare against the email domain.
export function hostOf(url) {
  const s = String(url || '').trim().toLowerCase();
  if (!s) return null;
  const m = s.replace(/^https?:\/\//, '').split(/[/?#]/)[0].replace(/^www\./, '');
  return /^[a-z0-9.-]+\.[a-z]{2,}$/.test(m) ? m : null;
}
export const emailDomain = (email) => String(email || '').trim().toLowerCase().split('@')[1] || '';
export const validEmail = (email) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(email || '').trim());
// The agency's website is on its email domain (or a subdomain of it, or the reverse).
export function domainMatches(website, domain) {
  const h = hostOf(website), d = String(domain || '').toLowerCase();
  return !!h && !!d && (h === d || h.endsWith('.' + d) || d.endsWith('.' + h));
}

// The profile columns a provider may set, cleaned. { p } or { error }.
export function cleanProfile(b, kind) {
  b = b || {};
  const p = {
    name: str(b.name, 120), name_ar: str(b.name_ar, 120), headline: str(b.headline, 140), bio: str(b.bio, 3000),
    country: COUNTRIES.some((c) => c.key === b.country) ? b.country : null,
    city: str(b.city, 80), cities: list(b.cities, 30), languages: list(b.languages, 10).filter((l) => LANG_KEYS.includes(l)),
    website: str(b.website, 200), phone: str(b.phone, 40), whatsapp: str(b.whatsapp, 40),
    years_experience: int(b.years_experience, 0, 60),
  };
  if (p.website && !hostOf(p.website)) return { error: 'That website address does not look right' };
  if (p.phone && !/^[+\d][\d\s()-]{6,}$/.test(p.phone)) return { error: 'That phone number does not look right' };
  if (p.whatsapp && !/^[+\d][\d\s()-]{6,}$/.test(p.whatsapp)) return { error: 'That WhatsApp number does not look right' };
  if (p.years_experience === undefined) return { error: 'Years of experience is a whole number from 0 to 60' };
  if (kind === 'agency') {
    p.team_size = TEAM_SIZES.includes(b.team_size) ? b.team_size : null;
    p.founded_year = int(b.founded_year, 1900, 2100);
    p.min_project = money(b.min_project);
    p.min_project_currency = CURRENCIES.includes(b.min_project_currency) ? b.min_project_currency : null;
    p.registration_no = str(b.registration_no, 60);
    if (p.founded_year === undefined) return { error: 'The year founded does not look right' };
    if (p.min_project === undefined) return { error: 'The minimum project size is a number' };
  }
  return { p };
}

// The role fields, kept only for fields that apply to this provider.
export function cleanDetails(input, p, services) {
  const out = {};
  for (const f of detailFieldsFor(p, services)) {
    const v = input?.[f.key];
    if (v == null || v === '') continue;
    if (f.type === 'choice' && f.options.includes(v)) out[f.key] = v;
    else if (f.type === 'multi') { const m = list(v, f.options.length).filter((x) => f.options.includes(x)); if (m.length) out[f.key] = m; }
    else if (f.type === 'int') { const n = int(v, f.min, f.max); if (n != null) out[f.key] = n; }
    else if (f.type === 'bool') out[f.key] = v === true || v === 'true';
    else if (f.type === 'text') { const s = str(v, f.max); if (s) out[f.key] = s; }
    else if (f.type === 'list') { const l = list(v, f.max, 160); if (l.length) out[f.key] = l; }
  }
  return out;
}

export const MAX_SERVICES = 8;
// { services } or { error }.
export function cleanServices(input, kind) {
  const rows = Array.isArray(input) ? input : [];
  if (rows.length > MAX_SERVICES) return { error: `Pick up to ${MAX_SERVICES} services` };
  const out = [], seen = new Set();
  for (const r of rows) {
    const s = SERVICE[r?.service_key];
    if (!s) return { error: 'Unknown service' };
    if (seen.has(s.key)) continue;
    seen.add(s.key);
    if (!UNITS.some((u) => u.key === r.unit)) return { error: `Pick how you price ${s.en}` };
    const from = money(r.price_from), to = money(r.price_to);
    if (from === undefined || to === undefined) return { error: `The price for ${s.en} is a number` };
    if (from != null && to != null && to < from) return { error: `The top price for ${s.en} is below the starting price` };
    const currency = CURRENCIES.includes(r.currency) ? r.currency : 'EGP';
    const headcount = kind === 'agency' && PEOPLE_GROUPS.includes(s.group) ? int(r.headcount, 1, 100000) : null;
    if (headcount === undefined) return { error: `How many people for ${s.en} is a whole number` };
    out.push({ service_key: s.key, unit: r.unit, price_from: from, price_to: to, currency, headcount, note: str(r.note, 200) });
  }
  return { services: out };
}

// What is still missing before a profile can be sent for review, and how far along it is.
// `media` is the provider's hub_media rows.
export function completeness(p, services, media = []) {
  const has = (k) => (media || []).some((m) => m.kind === k);
  const count = (...k) => (media || []).filter((m) => k.includes(m.kind)).length;
  const groups = groupsOf(services);
  const peopleOnly = groups.length > 0 && groups.every((g) => PEOPLE_GROUPS.includes(g));
  const checks = p.kind === 'agency'
    ? [['name', !!p.name], ['website', !!p.website], ['city', !!p.city], ['cities', (p.cities || []).length > 0],
       ['team_size', !!p.team_size], ['founded_year', !!p.founded_year], ['services', services.length > 0],
       ['prices', services.length > 0 && services.every((s) => s.price_from != null)],
       ['portfolio', count('portfolio', 'link', 'photo') >= 2]]
    : [['name', !!p.name], ['headline', !!p.headline], ['phone', !!p.phone], ['city', !!p.city],
       ['cities', (p.cities || []).length > 0], ['languages', (p.languages || []).length > 0],
       ['years_experience', p.years_experience != null], ['services', services.length > 0],
       ['prices', services.length > 0 && services.every((s) => s.price_from != null)],
       // Hosts, guards and crew rarely have a portfolio: a photo and two named
       // past events stand in for one.
       peopleOnly ? ['past_events', has('photo') && (p.details?.past_events || []).length >= 2]
                  : ['portfolio', count('portfolio', 'link') >= 2]];
  for (const s of services) {
    if (needsLicence(s.service_key)) {
      checks.push([`licence:${s.service_key}`, (media || []).some((m) => m.kind === 'licence' && m.service_key === s.service_key && m.expires_on)]);
    }
  }
  const missing = checks.filter(([, ok]) => !ok).map(([k]) => k);
  return { pct: Math.round(100 * (checks.length - missing.length) / checks.length), missing, ready: missing.length === 0 };
}

// A licence counts once staff have looked at it and while it has not expired.
// `today` is a YYYY-MM-DD string in Cairo time (dates compare as strings).
export function licenceValid(media, serviceKey, today) {
  return (media || []).some((m) => m.kind === 'licence' && m.service_key === serviceKey && m.checked_at
    && m.expires_on && String(m.expires_on).slice(0, 10) >= today);
}

export const FRESH_DAYS = 14;
export function availabilityFresh(confirmedAt, now = new Date()) {
  return !!confirmedAt && (now - new Date(confirmedAt)) < FRESH_DAYS * 86400000;
}

// Which edits send an approved agency back to the queue: the identity a client
// would rely on. Freelancers edit freely; their name is checked at first review.
export function needsReReview(before, after) {
  if (before.kind !== 'agency' || before.status !== 'approved') return false;
  return ['name', 'website', 'registration_no'].some((k) => (before[k] || null) !== (after[k] || null));
}

// The staff decisions on a profile and the status each leaves it in.
export const DECISIONS = { approve: 'approved', changes: 'changes_requested', reject: 'rejected', hide: 'hidden' };
// A provider may send for review from these; approved and hidden are staff's call.
export const SUBMITTABLE = ['draft', 'changes_requested', 'rejected'];

export const AVAILABILITY = ['available', 'busy', 'not_taking'];

// The client waitlist form. { w } or { error }.
export function cleanWaitlist(b) {
  b = b || {};
  const w = {
    name: str(b.name, 120), email: str(b.email, 200)?.toLowerCase() || null, company: str(b.company, 160),
    job_title: str(b.job_title, 120), phone: str(b.phone, 40),
    country: COUNTRIES.some((c) => c.key === b.country) ? b.country : str(b.country, 60),
    services: list(b.services, 20).filter((k) => SERVICE[k] || GROUPS.some((g) => g.key === k)),
    events_per_year: ['1', '2-5', '6-20', '20+'].includes(b.events_per_year) ? b.events_per_year : null,
    note: str(b.note, 1000), lang: b.lang === 'ar' ? 'ar' : 'en',
  };
  if (!w.name) return { error: 'Add your name' };
  if (!validEmail(w.email)) return { error: 'Add a valid email address' };
  if (w.phone && !/^[+\d][\d\s()-]{6,}$/.test(w.phone)) return { error: 'That phone number does not look right' };
  return { w };
}

// A spreadsheet cell that starts with = + - @ is a formula to Excel; one quote
// in front keeps it text (CSV exports of what strangers typed).
export const csvSafe = (v) => (typeof v === 'string' && /^[=+\-@\t\r]/.test(v) ? `'${v}` : v);

// Everything a page needs to draw the forms, in one object.
export const TAXONOMY = { GROUPS, SERVICES, UNITS, CURRENCIES, COUNTRIES, CITIES, LANGUAGES, TEAM_SIZES, DETAIL_FIELDS, AVAILABILITY, MAX_SERVICES, FRESH_DAYS };
