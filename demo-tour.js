// demo-tour.js — the evenclo.com interactive tour's step list and its two emails.
//
// Pure: no pool, no imports. The tour itself lives in the landing repo
// (../evenclo-landing/landing/tour.js) and its step keys must match TRACKS here,
// or a step is dropped on the way in. demo-requests.js does the database half:
// the welcome email at sign-up and the recap ~30 minutes after the last step.
//
// The marketing site exists only in production, so its links are literal.

const SITE = 'https://evenclo.com';

export const TRACKS = [
  { key: 'org', steps: ['org-template', 'org-section', 'org-field', 'org-ticket', 'org-publish'],
    name: { en: 'Setting up an event', ar: 'إعداد الفعالية' },
    links: [['event-pages', 'Event pages', 'صفحات الفعالية'], ['registration-forms', 'Registration forms', 'نماذج التسجيل']] },
  { key: 'att', steps: ['att-register', 'att-ticket', 'att-agenda', 'att-meet'],
    name: { en: 'The attendee side', ar: 'تجربة الزائر' },
    links: [['networking', 'Networking and matchmaking', 'التواصل والمطابقة'], ['meetings', '1:1 meetings', 'اجتماعات ثنائية']] },
  { key: 'day', steps: ['day-scan', 'day-badge', 'day-live', 'day-room'],
    name: { en: 'Event day', ar: 'يوم الفعالية' },
    links: [['check-in', 'Check-in', 'تسجيل الحضور'], ['badges-print-kiosk', 'Badges and the print kiosk', 'الشارات وكشك الطباعة']] },
  { key: 'exh', steps: ['exh-book', 'exh-portal', 'exh-scan', 'exh-leads'],
    name: { en: 'Exhibitors and the floor plan', ar: 'العارضون والمخطط الأرضي' },
    links: [['floor-plan', 'Floor plan', 'المخطط الأرضي'], ['lead-capture', 'Lead capture', 'التقاط العملاء']] },
];

const ALL_STEPS = new Set(TRACKS.flatMap(t => t.steps));
export const isTourStep = s => typeof s === 'string' && ALL_STEPS.has(s);

const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const firstName = name => String(name || '').trim().split(/\s+/)[0] || '';
const home = lang => lang === 'ar' ? `${SITE}/ar/` : `${SITE}/`;

// Plain, single-column, the same weight as the sales notification. dir carries
// the Arabic; nothing in here depends on a client rendering CSS.
const shell = (lang, body) => `<div dir="${lang === 'ar' ? 'rtl' : 'ltr'}" style="font-family:system-ui,-apple-system,'Segoe UI',Tahoma,sans-serif;font-size:15px;line-height:1.6;color:#1A1523;max-width:560px">${body}</div>`;
const p = s => `<p style="margin:0 0 14px">${s}</p>`;
const a = (href, label) => `<a href="${esc(href)}" style="color:#6B3FA0">${esc(label)}</a>`;

export function welcomeEmail({ name, lang }) {
  const n = esc(firstName(name));
  if (lang === 'ar') return {
    subject: 'جولتك في evenclo',
    html: shell('ar',
      p(`مرحبًا ${n}،`) +
      p('شكرًا لتجربة الجولة. يمكنك الرجوع إليها في أي وقت من الرابط التالي، وستفتح من حيث توقفت:') +
      p(a(`${home('ar')}#tour`, 'افتح الجولة')) +
      p(`إذا أردت أن ترى evenclo على فعاليتك أنت، احجز معنا ثلاثين دقيقة: ${a(`${home('ar')}#demo`, 'احجز عرضًا توضيحيًا')}`) +
      p('زاهر عساكر<br>evenclo')),
  };
  return {
    subject: 'Your evenclo tour',
    html: shell('en',
      p(`Hi ${n},`) +
      p('Thanks for trying the tour. You can go back to it any time, and it opens where you left off:') +
      p(a(`${home('en')}#tour`, 'Open the tour')) +
      p(`When you want to see evenclo on your own event, book thirty minutes with us: ${a(`${home('en')}#demo`, 'book a demo')}.`) +
      p('Zaher Asaker<br>evenclo')),
  };
}

// What the visitor did, per track: finished, partway (done of total), or not opened.
export function tourSummary(steps) {
  const done = new Set((Array.isArray(steps) ? steps : []).filter(isTourStep));
  return TRACKS.map(t => {
    const n = t.steps.filter(s => done.has(s)).length;
    return { track: t, done: n, total: t.steps.length };
  });
}

export function recapEmail({ name, lang, steps }) {
  const ar = lang === 'ar';
  const L = ar ? 'ar' : 'en';
  const rows = tourSummary(steps);
  const seen = rows.filter(r => r.done > 0);
  const unseen = rows.filter(r => r.done === 0);
  const sol = slug => `${home(L)}solutions/${slug}/`;
  const item = r => {
    const state = r.done === r.total
      ? (ar ? 'أكملته' : 'finished')
      : (ar ? `${r.done} من ${r.total} خطوات` : `${r.done} of ${r.total} steps`);
    const more = r.track.links.map(([slug, en, arName]) => a(sol(slug), ar ? arName : en)).join(ar ? '، ' : ', ');
    return `<li style="margin:0 0 10px"><b>${esc(r.track.name[L])}</b> (${state})<br>${ar ? 'للمزيد' : 'Read more'}: ${more}</li>`;
  };
  const list = `<ul style="margin:0 0 14px;padding-inline-start:20px">${seen.map(item).join('')}</ul>`;
  const n = esc(firstName(name));

  if (ar) return {
    subject: 'ما رأيته في جولة evenclo',
    html: shell('ar',
      p(`مرحبًا ${n}،`) +
      p('هذا ملخص ما مررت به في الجولة:') + list +
      (unseen.length ? p(`لم تفتح بعد: ${unseen.map(r => esc(r.track.name.ar)).join('، ')}. ${a(`${home('ar')}#tour`, 'تابع الجولة')}`) : '') +
      p(`إذا أردت أن نمر على فعاليتك أنت خطوة بخطوة، احجز ثلاثين دقيقة: ${a(`${home('ar')}#demo`, 'احجز عرضًا توضيحيًا')}`) +
      p('زاهر عساكر<br>evenclo')),
  };
  return {
    subject: 'What you saw in the evenclo tour',
    html: shell('en',
      p(`Hi ${n},`) +
      p('Here is what you went through in the tour:') + list +
      (unseen.length ? p(`Not opened yet: ${unseen.map(r => esc(r.track.name.en)).join(', ')}. ${a(`${home('en')}#tour`, 'Pick up the tour')}`) : '') +
      p(`If you want to walk through your own event, book thirty minutes: ${a(`${home('en')}#demo`, 'book a demo')}.`) +
      p('Zaher Asaker<br>evenclo')),
  };
}
