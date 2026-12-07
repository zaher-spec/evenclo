// kb-renderer.js
// The public evenclo knowledge base at knowledge.evenclo.com.
//
// Mirrors the other standalone renderers (form-renderer.js, exhibit-renderer.js)
// deliberately: pure functions, HTML built in template literals, a local esc
// one-liner, no DB. Unlike those, it is NOT event-scoped — this is a
// platform-level site, so it takes no event row and no branding overrides. It is
// always evenclo's own brand.
//
// Content lives in kb/en/*.md and kb/ar/*.md, parsed once at module load
// (KB_RELOAD=1 re-reads per request, which is the difference between pleasant
// and miserable while writing a hundred articles).
//
// Screenshots are NOT in the repo — .gitignore blocks *.png repo-wide, and every
// other image in this codebase lives in GCS. They resolve against KB_ASSET_BASE,
// so uploading a screenshot lights up an article with no deploy. An image that
// isn't there yet degrades to a labelled placeholder that still carries the alt
// text, so an un-photographed article reads correctly and never shows a broken
// image icon.
//
// Design comes from the evenclo Design System project on claude.ai/design via
// kb-tokens.css. Two things that file's header explains at length and are worth
// repeating because both are easy to "fix" wrongly:
//   - this is a LIGHT site (the dark tokens in CSS_CUSTOM_PROPERTIES.md are the
//     product UI, not the marketing surface)
//   - it does NOT call i18n.js#fontFor(), which would force Cairo and drop
//     IBM Plex Sans Arabic. dirFor() for direction, --ev-font-arabic for family.

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { t, dirFor, LANGS } from './i18n.js';
import { scriptJson } from './script-json.js';
import { baseDomain } from './lib/deployment.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const KB_DIR = join(dirname(fileURLToPath(import.meta.url)), 'kb');
const ASSET_BASE = (process.env.KB_ASSET_BASE || 'https://storage.googleapis.com/evenclo-event-assets/knowledge').replace(/\/$/, '');
const RELOAD = process.env.KB_RELOAD === '1';

// ── categories ─────────────────────────────────────────────────────────────
// The catalogue order on the home page. Grouped the way an organizer thinks
// about running an event, not the way the code is laid out. `audience: 'exhibitor'`
// fences off the one section that is not for organizers at all.
export const CATEGORIES = [
  { key: 'getting-started', en: 'Getting started',            ar: 'البداية',                    blurb: { en: 'Your account, your events, and how the dashboard is laid out.', ar: 'حسابك وفعالياتك وكيفية تنظيم لوحة التحكم.' } },
  { key: 'website',         en: 'Your event website',         ar: 'موقع فعاليتك',                blurb: { en: 'Build and publish the public pages attendees see.', ar: 'أنشئ وانشر الصفحات العامة التي يراها الزوار.' } },
  { key: 'registration',    en: 'Registration & ticketing',   ar: 'التسجيل والتذاكر',            blurb: { en: 'Registration forms, ticket types, payments and discounts.', ar: 'نماذج التسجيل وأنواع التذاكر والمدفوعات والخصومات.' } },
  { key: 'attendees',       en: 'Managing attendees',         ar: 'إدارة الزوار',                blurb: { en: 'Add, import, edit, export and clean up your attendee list.', ar: 'أضف واستورد وحرّر وصدّر قائمة الزوار.' } },
  { key: 'invitations',     en: 'Invitations',                ar: 'الدعوات',                     blurb: { en: 'Invite guests by email or WhatsApp and track who replied.', ar: 'ادعُ الضيوف بالبريد أو واتساب وتابع الردود.' } },
  { key: 'onsite',          en: 'On-site: check-in & badges', ar: 'في الموقع: الدخول والشارات',  blurb: { en: 'Badge design, printing, and moving the queue on event day.', ar: 'تصميم الشارات وطباعتها وإدارة الطابور يوم الفعالية.' } },
  { key: 'program',         en: 'Program: agenda & speakers', ar: 'البرنامج: الجدول والمتحدثون', blurb: { en: 'Tracks, sessions, speakers and per-session check-in.', ar: 'المسارات والجلسات والمتحدثون وتسجيل الحضور لكل جلسة.' } },
  { key: 'submissions',     en: 'Abstracts & submissions',    ar: 'الملخصات والمشاركات العلمية', blurb: { en: 'Calls for abstracts and cases, review, decisions, and the programme they become.', ar: 'دعوات تقديم الملخصات والحالات، والتحكيم، والقرارات، والبرنامج الذي تتحول إليه.' } },
  { key: 'exhibitors',      en: 'Exhibitors, sponsors & leads', ar: 'العارضون والرعاة والعملاء', blurb: { en: 'Packages, applications, the floor plan, and booth lead capture.', ar: 'الحزم والطلبات ومخطط القاعة وجمع بيانات العملاء.' } },
  { key: 'networking',      en: 'Networking & meetings',      ar: 'التواصل والاجتماعات',         blurb: { en: 'Matchmaking, 1:1 meetings, connections and chat between attendees and stands.', ar: 'المطابقة والاجتماعات الثنائية والتواصل والمحادثة بين الزوار والأجنحة.' } },
  { key: 'engagement',      en: 'Engagement & points',        ar: 'التفاعل والنقاط',             blurb: { en: 'The leaderboard, rewards, stand activities, trivia and the photo wall.', ar: 'لوحة الصدارة والمكافآت وأنشطة الأجنحة والمسابقات وجدار الصور.' } },
  { key: 'venue',           en: 'Venue: maps & seating',      ar: 'المكان: الخرائط والمقاعد',    blurb: { en: 'The venue map and directions, and who sits where.', ar: 'خريطة المكان والاتجاهات، ومن يجلس أين.' } },
  { key: 'app',             en: 'The evenclo app',            ar: 'تطبيق evenclo',               blurb: { en: 'Your branding in the attendee app, and announcements that reach phones.', ar: 'هويتك في تطبيق الزوار، والإعلانات التي تصل إلى الهواتف.' } },
  { key: 'marketing',       en: 'Marketing & communications', ar: 'التسويق والتواصل',            blurb: { en: 'Email templates, campaigns, scheduled sends and WhatsApp.', ar: 'قوالب البريد والحملات والإرسال المجدول وواتساب.' } },
  { key: 'reports',         en: 'Reports & your team',        ar: 'التقارير وفريقك',             blurb: { en: 'The 15 reports, CSV exports, and who on your team can do what.', ar: 'التقارير الخمسة عشر وتصدير CSV وصلاحيات فريقك.' } },
  { key: 'exhibitor-guide', en: 'Exhibitor guide',            ar: 'دليل العارض',                 audience: 'exhibitor', blurb: { en: 'For your exhibitors: signing in and capturing leads at the booth.', ar: 'لعارضيك: تسجيل الدخول وجمع بيانات العملاء في الجناح.' } },
  { key: 'developers',      en: 'Developers',                 ar: 'المطورون',                    blurb: { en: 'Send your event data to your own systems with webhooks.', ar: 'أرسل بيانات فعاليتك إلى أنظمتك الخاصة عبر الويب هوك.' } },
];

const CAT_BY_KEY = new Map(CATEGORIES.map(c => [c.key, c]));
export const catLabel = (cat, lang) => (lang === 'ar' && cat.ar) || cat.en;
const catBlurb = (cat, lang) => (cat.blurb && (cat.blurb[lang] || cat.blurb.en)) || '';

// ── links to the marketing site ────────────────────────────────────────────
// Each article links to the one evenclo.com page that sells what it explains.
// Labels match that page's own nav label in evenclo-landing/content.
const SITE_PAGES = {
  'overview':               { en: 'What evenclo does', ar: 'ماذا يقدّم evenclo' },
  'event-pages':            { en: 'Event pages', ar: 'صفحات الفعالية' },
  'registration-forms':     { en: 'Registration forms', ar: 'نماذج التسجيل' },
  'tickets-payments':       { en: 'Tickets & payments', ar: 'التذاكر والمدفوعات' },
  'invitations':            { en: 'Invitations', ar: 'الدعوات' },
  'exhibitor-applications': { en: 'Exhibitor applications', ar: 'طلبات العارضين' },
  'floor-plan':             { en: 'Floor plan', ar: 'المخطط الأرضي' },
  'share-cards':            { en: 'Share cards', ar: 'بطاقات المشاركة' },
  'abstracts-submissions':  { en: 'Abstracts & reviews', ar: 'الملخصات والتحكيم' },
  'group-registration':     { en: 'Group registration', ar: 'التسجيل الجماعي' },
  'check-in':               { en: 'Check-in', ar: 'تسجيل الدخول' },
  'badges-print-kiosk':     { en: 'Badges & print kiosk', ar: 'الشارات وكشك الطباعة' },
  'lead-capture':           { en: 'Lead capture', ar: 'التقاط العملاء' },
  'meetings':               { en: '1:1 meetings', ar: 'اجتماعات ثنائية' },
  'whatsapp-campaigns':     { en: 'WhatsApp campaigns', ar: 'حملات واتساب' },
  'seating':                { en: 'Seating', ar: 'الجلوس' },
  'engagement':             { en: 'Engagement & points', ar: 'التفاعل والنقاط' },
  'venue-maps':             { en: 'Venue maps', ar: 'خرائط المكان' },
  'door-sales':             { en: 'Sale at the door', ar: 'البيع عند الباب' },
  'networking':             { en: 'Networking & matchmaking', ar: 'التواصل والمطابقة' },
  'programme-sessions':     { en: 'Programme & sessions', ar: 'البرنامج والجلسات' },
  'surveys':                { en: 'Surveys', ar: 'الاستبيانات' },
  'certificates':           { en: 'Certificates', ar: 'الشهادات' },
  'reports':                { en: 'Reports', ar: 'التقارير' },
  'data-export':            { en: 'Data export', ar: 'تصدير البيانات' },
  'webhooks-api':           { en: 'Webhooks & API', ar: 'الويب هوك وواجهة البرمجة' },
  'speaker-portal':         { en: 'Speaker portal', ar: 'بوابة المتحدثين' },
  'security-access':        { en: 'Security & access', ar: 'الأمان والصلاحيات' },
};

const SITE_PAGE_BY_CATEGORY = {
  'getting-started': 'overview', website: 'event-pages', registration: 'registration-forms',
  attendees: 'registration-forms', invitations: 'invitations', onsite: 'check-in',
  program: 'programme-sessions', submissions: 'abstracts-submissions', exhibitors: 'exhibitor-applications',
  networking: 'networking', engagement: 'engagement', venue: 'venue-maps', app: 'engagement',
  marketing: 'whatsapp-campaigns', reports: 'reports', 'exhibitor-guide': 'lead-capture', developers: 'webhooks-api',
};

// Where an article's slug says more than its category. First match wins.
const SITE_PAGE_BY_SLUG = [
  [/^(sign-in|single-sign-on|two-step-sign-in|roles-permissions|invite-team|attendees-(audit|gdpr))$/, 'security-access'],
  [/^(tickets-|discounts-|refunds|reconciliation)/, 'tickets-payments'],
  [/^(attendees|reports)-export$/, 'data-export'],
  [/^attendees-checkin-/, 'check-in'],
  [/^badges-/, 'badges-print-kiosk'],
  [/^floorplan-/, 'floor-plan'],
  [/^leads-/, 'lead-capture'],
  [/^surveys-/, 'surveys'],
  [/^analytics$/, 'reports'],
  [/^email-/, 'invitations'],
  [/^live-polls-qa$/, 'engagement'],
  [/^share-card$/, 'share-cards'],
  [/^(group-registration|door-sales|certificates|speaker-portal|seating|meetings)$/, null], // same slug there
];

export function sitePageFor(a) {
  const hit = SITE_PAGE_BY_SLUG.find(([re]) => re.test(a.slug));
  return hit ? hit[1] || a.slug : SITE_PAGE_BY_CATEGORY[a.category];
}

function siteLinks(lang, a) {
  const page = sitePageFor(a);
  const root = `https://${baseDomain()}${lang === 'ar' ? '/ar' : ''}`;
  const path = page === 'overview' ? '/overview/' : `/solutions/${page}/`;
  return `<p class="kb-site"><a class="kb-link" href="${esc(root + path)}">${esc(SITE_PAGES[page][lang] || SITE_PAGES[page].en)}</a>`
    + `<a href="${esc(root)}/#talk">${lang === 'ar' ? 'تحدّث معنا عن فعاليتك' : 'Talk about your event'}</a></p>`;
}

// ── meta descriptions ──────────────────────────────────────────────────────
// Search consoles flag descriptions under ~120 chars as too short, and a one-line
// summary is usually 50-90. Fill to <=160 from the page's own content: the
// summary first, then whole sentences of the body (articles) or the titles of the
// guides inside (categories). Cut at a word boundary with an ellipsis only when a
// sentence would overflow, so no description ever stops mid-word.
export const META_MAX = 160;
const META_MIN_FILL = 150;

function fitDescription(parts) {
  let out = '';
  for (const part of parts) {
    const next = out ? `${out} ${part}` : part;
    if (next.length <= META_MAX) { out = next; continue; }
    if (out.length >= META_MIN_FILL) break;
    const room = META_MAX - (out ? out.length + 1 : 0) - 1;
    const cut = next.slice(out ? out.length + 1 : 0, (out ? out.length + 1 : 0) + room + 1).replace(/\s+\S*$/, '').replace(/[\s,;:.،؛-]+$/, '');
    out = (out ? `${out} ` : '') + cut + '…';
    break;
  }
  return out;
}

const plainText = (md) => md
  .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
  .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
  .replace(/[*`]/g, '');

// Sentences of the first prose paragraphs; headings, lists, callouts and images skipped.
function bodySentences(body) {
  const sentences = [];
  for (const block of body.split(/\r?\n\s*\r?\n/)) {
    const text = plainText(block.trim()).replace(/\s+/g, ' ');
    if (!text || /^(#|>|-{3}|[-*]\s|\d+\.\s|!)/.test(block.trim())) continue;
    sentences.push(...(text.match(/[^.!?؟]+[.!?؟]+(?=\s|$)|[^.!?؟]+$/g) || []).map(x => x.trim()));
    if (sentences.length >= 6) break;
  }
  return sentences;
}

export function articleDescription(a) {
  const summary = a.summary.trim();
  return fitDescription([summary, ...bodySentences(a.body)]);
}

export function categoryDescription(g, lang) {
  const titles = g.articles.filter(a => !a.untranslated).map(a => a.title);
  const lead = lang === 'ar' ? 'تشمل الأدلة:' : 'Guides include:';
  const list = titles.length ? `${lead} ${titles.join(lang === 'ar' ? '، ' : ', ')}.` : '';
  return fitDescription([catBlurb(g.cat, lang), list, ...g.articles.map(x => x.summary)].filter(Boolean));
}

// ── frontmatter + loading ──────────────────────────────────────────────────
// Deliberately not YAML: `key: value` lines between --- fences. Everything we
// need is a string or a comma list, and a YAML dependency for that would be
// silly. Unknown keys are kept, so adding one is a content change not a code one.
function parseFrontmatter(raw, file) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(raw);
  if (!m) throw new Error(`kb: ${file} has no frontmatter block`);
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    if (!line.trim()) continue;
    const kv = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(line);
    if (!kv) throw new Error(`kb: ${file} bad frontmatter line: ${line}`);
    meta[kv[1]] = kv[2].trim();
  }
  for (const req of ['title', 'category', 'summary']) {
    if (!meta[req]) throw new Error(`kb: ${file} is missing required frontmatter "${req}"`);
  }
  if (!CAT_BY_KEY.has(meta.category)) {
    throw new Error(`kb: ${file} has unknown category "${meta.category}"`);
  }
  meta.order = Number(meta.order || 999);
  meta.keywords = (meta.keywords || '').split(',').map(s => s.trim()).filter(Boolean);
  meta.roles = (meta.roles || '').split(',').map(s => s.trim()).filter(Boolean);
  return { meta, body: m[2] };
}

let CACHE = null;
let ERRORS = [];

// A malformed article must not take the server down — this module is imported by
// server.js, so throwing here would mean one bad frontmatter line 500s the whole
// platform. Bad files are skipped and recorded; scripts/test-kb.mjs asserts the
// list is empty, which is where a content mistake should actually surface.
function loadAll() {
  const byLang = {};
  const errors = [];
  for (const lang of LANGS) {
    byLang[lang] = new Map();
    const dir = join(KB_DIR, lang);
    if (!existsSync(dir)) continue;
    for (const file of readdirSync(dir).filter(f => f.endsWith('.md'))) {
      const slug = file.replace(/\.md$/, '');
      try {
        const { meta, body } = parseFrontmatter(readFileSync(join(dir, file), 'utf8'), `${lang}/${file}`);
        byLang[lang].set(slug, { slug, lang, ...meta, body });
      } catch (e) {
        errors.push(e.message);
        console.error(e.message);
      }
    }
  }
  ERRORS = errors;
  return byLang;
}

function store() {
  if (!CACHE || RELOAD) CACHE = loadAll();
  return CACHE;
}

export function loadErrors() { store(); return ERRORS; }

// An Arabic article that hasn't been written yet falls back to the English one
// with a notice. Never a 404 in Arabic for something that exists in English —
// a half-translated KB is normal and should still be navigable.
export function getArticle(lang, slug) {
  const s = store();
  const hit = s[lang] && s[lang].get(slug);
  if (hit) return hit;
  const en = s.en && s.en.get(slug);
  if (en && lang !== 'en') return { ...en, untranslated: true };
  return null;
}

export function allArticles(lang) {
  const s = store();
  const slugs = new Set(s.en ? s.en.keys() : []);
  if (s[lang]) for (const k of s[lang].keys()) slugs.add(k);
  return [...slugs].map(sl => getArticle(lang, sl)).filter(Boolean);
}

export function byCategory(lang) {
  const all = allArticles(lang);
  return CATEGORIES.map(cat => ({
    cat,
    articles: all.filter(a => a.category === cat.key)
      .sort((a, b) => a.order - b.order || a.title.localeCompare(b.title)),
  })).filter(g => g.articles.length);
}

export function searchIndex(lang) {
  return allArticles(lang).map(a => ({
    s: a.slug, t: a.title, d: a.summary, c: a.category,
    k: a.keywords.join(' '), g: catLabel(CAT_BY_KEY.get(a.category), lang),
  }));
}

// ── markdown subset ────────────────────────────────────────────────────────
// Hand-written, because nothing in this repo parses markdown and a dependency
// for a hundred help pages isn't worth it.
//
// The source is escaped FIRST, then block/inline rules run over the escaped
// text. That ordering is the whole XSS story: no author-supplied HTML can
// survive, because by the time we start emitting tags there are no raw < or >
// left in the content. It does mean block rules must match &gt; rather than >.
//
// Supported: ## ### headings, ordered + unordered lists (with indented
// continuation lines so a step can carry a screenshot), **bold**, `code`,
// [text](url), ![alt](image.png), > callout, ---, paragraphs. Anything else
// degrades to a paragraph. No tables, no nested lists, no inline HTML.

const slugifyAnchor = (s) => String(s)
  .replace(/<[^>]*>/g, '')
  .replace(/&[a-z]+;|&#\d+;/gi, '')
  .toLowerCase().trim()
  .replace(/[^\p{L}\p{N}]+/gu, '-')
  .replace(/^-|-$/g, '') || 'section';

function image(alt, src, lang) {
  const url = /^https?:\/\//.test(src) ? src : `${ASSET_BASE}/${src.replace(/^\/+/, '')}`;
  // The alt text is also the capture instruction and the visible caption, so a
  // screenshot that hasn't been taken yet still tells the reader what to look
  // for. onerror hides the img and reveals the placeholder — no server-side
  // existence check, which would mean an HTTP round trip per image per render.
  return '<figure class="kb-shot">'
    + `<img src="${esc(url)}" alt="${alt}" loading="lazy" `
    + `onerror="this.closest('.kb-shot').classList.add('kb-shot-missing');this.remove()">`
    + `<span class="kb-shot-ph" aria-hidden="true" data-label="${esc(t(lang, 'Screenshot coming soon'))}"></span>`
    + `<figcaption>${alt}</figcaption></figure>`;
}

// Private-use code points as the code-span placeholder. An index wrapped in
// spaces would collide with ordinary numbers in the prose ("under 10 % of the
// surface" would try to restore span 10); these cannot occur in article text.
const HOLD_A = String.fromCharCode(0xE000);
const HOLD_B = String.fromCharCode(0xE001);
const HOLD_RE = new RegExp(HOLD_A + '(\\d+)' + HOLD_B, 'g');

function inline(text, lang) {
  // `code` is pulled out first so ** and [ inside a code span are left alone.
  const spans = [];
  let s = String(text).replace(/`([^`]+)`/g, (_, c) => {
    spans.push(`<code class="kb-code">${c}</code>`);
    return HOLD_A + (spans.length - 1) + HOLD_B;
  });
  s = s
    .replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_, alt, src) => image(alt, src, lang))
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, href) => {
      // A bare token is an article slug, so cross-links read [Add an attendee](attendees-add).
      const url = /^(https?:\/\/|\/|mailto:|#)/.test(href) ? href : `/a/${href}`;
      const ext = /^https?:\/\//.test(url);
      return `<a class="kb-link" href="${esc(url)}"${ext ? ' target="_blank" rel="noopener"' : ''}>${label}</a>`;
    })
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  return s.replace(HOLD_RE, (_, i) => spans[Number(i)]);
}

const CALLOUT_KINDS = { note: 'note', tip: 'tip', warning: 'warning', important: 'warning' };
const BLOCK_START = /^(#{2,3}\s|&gt;\s?|---+\s*$|\s*\d+[.)]\s|\s*[-*]\s|\||```)/;

// A pipe table, header row + separator + body. Present because several reference
// guides are genuinely tabular — the permissions matrix, the 21 field types, the
// 15 reports — and rendering those as prose would be worse for the reader than
// the ~20 lines it costs to support them. Header cells only; no alignment specs,
// no nested blocks.
const isTableSep = (l) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l);
const cells = (l) => l.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim());

export function mdToHtml(src, lang = 'en') {
  const lines = esc(String(src ?? '')).split(/\r?\n/);
  const out = [];
  const headings = [];
  let i = 0;

  const listBlock = (ordered) => {
    const re = ordered ? /^\s*\d+[.)]\s+(.*)$/ : /^\s*[-*]\s+(.*)$/;
    const items = [];
    while (i < lines.length) {
      const m = re.exec(lines[i]);
      if (!m) break;
      let item = m[1];
      i++;
      // Indented continuation: lets a numbered step carry its screenshot without
      // breaking the list in two and restarting the numbering.
      while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !re.test(lines[i])) {
        item += '\n' + lines[i].trim();
        i++;
      }
      items.push(`<li>${item.split('\n').map(part => inline(part, lang)).join('')}</li>`);
    }
    const tag = ordered ? 'ol' : 'ul';
    out.push(`<${tag} class="kb-${tag}">${items.join('')}</${tag}>`);
  };

  while (i < lines.length) {
    const line = lines[i];

    if (!line.trim()) { i++; continue; }

    if (/^---+\s*$/.test(line)) { out.push('<hr class="kb-hr">'); i++; continue; }

    const h = /^(#{2,3})\s+(.*)$/.exec(line);
    if (h) {
      const lvl = h[1].length;
      const html = inline(h[2], lang);
      const id = slugifyAnchor(h[2]);
      if (lvl === 2) headings.push({ id, text: html });
      out.push(`<h${lvl} id="${id}" class="kb-h${lvl}">${html}</h${lvl}>`);
      i++; continue;
    }

    // Callout. `> warning: text` picks the tone; a bare `>` is a note.
    if (/^&gt;\s?/.test(line)) {
      const buf = [];
      while (i < lines.length && /^&gt;\s?/.test(lines[i])) {
        buf.push(lines[i].replace(/^&gt;\s?/, ''));
        i++;
      }
      let kind = 'note';
      let text = buf.join(' ').trim();
      const km = /^(\w+):\s*(.*)$/.exec(text);
      if (km && CALLOUT_KINDS[km[1].toLowerCase()]) {
        kind = CALLOUT_KINDS[km[1].toLowerCase()];
        text = km[2];
      }
      out.push(`<div class="kb-callout kb-callout-${kind}"><span class="kb-dot" aria-hidden="true"></span><p>${inline(text, lang)}</p></div>`);
      continue;
    }

    // Fenced code block. Here for the same reason tables are: the webhook
    // reference has to show a JSON body and an HMAC check, and prose cannot.
    // Everything between the fences is already escaped and goes out verbatim —
    // no highlighting, no inline parsing, so a ** or a [link] in someone's
    // sample stays exactly as typed. The language tag is kept as a class for
    // styling and otherwise ignored.
    const fence = /^```(\w*)\s*$/.exec(line);
    if (fence) {
      const buf = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) { buf.push(lines[i]); i++; }
      i++;   // the closing fence, or the end of the article if it was never closed
      while (buf.length && !buf[buf.length - 1].trim()) buf.pop();   // no trailing blank line
      const cls = fence[1] ? ` kb-lang-${fence[1].toLowerCase()}` : '';
      out.push(`<pre class="kb-pre${cls}"><code>${buf.join('\n')}</code></pre>`);
      continue;
    }

    if (/^\s*\|/.test(line) && i + 1 < lines.length && isTableSep(lines[i + 1])) {
      const head = cells(line);
      i += 2;
      const rows = [];
      while (i < lines.length && /^\s*\|/.test(lines[i])) { rows.push(cells(lines[i])); i++; }
      out.push('<div class="kb-table-wrap"><table class="kb-table"><thead><tr>'
        + head.map(c => `<th>${inline(c, lang)}</th>`).join('')
        + '</tr></thead><tbody>'
        + rows.map(r => `<tr>${r.map(c => `<td>${inline(c, lang)}</td>`).join('')}</tr>`).join('')
        + '</tbody></table></div>');
      continue;
    }

    if (/^\s*\d+[.)]\s+/.test(line)) { listBlock(true); continue; }
    if (/^\s*[-*]\s+/.test(line)) { listBlock(false); continue; }

    // Paragraph, to the next blank line. A paragraph that is nothing but an
    // image becomes a bare figure rather than a <p> wrapping a block element.
    const para = [];
    while (i < lines.length && lines[i].trim() && !BLOCK_START.test(lines[i])) {
      para.push(lines[i].trim());
      i++;
    }
    const rendered = inline(para.join(' '), lang);
    if (/^<figure/.test(rendered) && /<\/figure>$/.test(rendered)) out.push(rendered);
    else out.push(`<p class="kb-p">${rendered}</p>`);
  }

  return { html: out.join('\n'), headings };
}

// ── every image reference, for the capture checklist ───────────────────────
// The alt text doubles as the instruction for whoever takes the screenshot.
export function captureList() {
  const shots = [];
  for (const a of allArticles('en')) {
    for (const m of a.body.matchAll(/!\[([^\]]*)\]\(([^)\s]+)\)/g)) {
      if (/^https?:\/\//.test(m[2])) continue;
      shots.push({ file: m[2], instruction: m[1], slug: a.slug, page: a.page || '', category: a.category });
    }
  }
  return shots;
}

// ── page chrome ────────────────────────────────────────────────────────────

const CSS = `
*, *::before, *::after { box-sizing: border-box; }
body, h1, h2, h3, p, ul, ol, li, figure, figcaption { margin: 0; padding: 0; }
html { scroll-behavior: smooth; scroll-padding-top: 90px; }
body {
  background: var(--ev-tint-paper); color: var(--ev-text);
  font-family: var(--ev-font-sans); font-weight: var(--ev-w-light);
  line-height: var(--ev-leading-normal); -webkit-font-smoothing: antialiased;
}
body[dir="rtl"] { font-family: var(--ev-font-arabic); line-height: var(--ev-leading-arabic); }
a { color: inherit; text-decoration: none; }
:focus-visible { outline: none; box-shadow: var(--ev-shadow-focus); border-radius: var(--ev-radius-sm); }

/* ---- the dot: evenclo's one glyph. bullet, live light, brand atom. ---- */
.kb-dot { display: inline-block; width: 7px; height: 7px; border-radius: var(--ev-radius-full);
  background: var(--ev-ember); flex: 0 0 auto; }

.kb-eyebrow { font-family: var(--ev-font-mono); font-size: var(--ev-text-xs);
  letter-spacing: var(--ev-track-eyebrow); text-transform: uppercase; color: var(--ev-text-muted); }

/* ---- header ---- */
.kb-top { position: sticky; top: 0; z-index: 1020;
  background: color-mix(in srgb, var(--ev-tint-paper) 82%, transparent);
  backdrop-filter: blur(14px); border-bottom: 1px solid var(--ev-border); }
.kb-top-in { max-width: 1120px; margin: 0 auto; padding: var(--ev-space-4) var(--ev-space-6);
  display: flex; align-items: center; gap: var(--ev-space-6); }
.kb-mark { font-size: var(--ev-text-lg); font-weight: var(--ev-w-medium);
  letter-spacing: var(--ev-track-wordmark); display: inline-flex; align-items: baseline; gap: 3px; }
.kb-mark .kb-dot { width: 6px; height: 6px; }
.kb-mark small { font-family: var(--ev-font-mono); font-size: var(--ev-text-xs); font-weight: 400;
  letter-spacing: var(--ev-track-caption); text-transform: uppercase; color: var(--ev-text-muted);
  margin-inline-start: var(--ev-space-3); }
.kb-top nav { margin-inline-start: auto; display: flex; align-items: center; gap: var(--ev-space-4); }
.kb-lang { font-family: var(--ev-font-mono); font-size: var(--ev-text-xs);
  letter-spacing: var(--ev-track-caption); text-transform: uppercase; color: var(--ev-text-secondary);
  padding: 6px 10px; border: 1px solid var(--ev-border); border-radius: var(--ev-radius-full);
  transition: color var(--ev-dur-fast) var(--ev-ease-out), border-color var(--ev-dur-fast) var(--ev-ease-out); }
.kb-lang:hover { color: var(--ev-purple); border-color: var(--ev-purple-lift); }

/* ---- search ---- */
.kb-search { position: relative; flex: 1 1 auto; max-width: 420px; }
.kb-search input { width: 100%; font: inherit; font-size: var(--ev-text-sm); color: var(--ev-text);
  background: var(--ev-surface); border: 1px solid var(--ev-border); border-radius: var(--ev-radius-full);
  padding: 10px var(--ev-space-5);
  transition: border-color var(--ev-dur-fast) var(--ev-ease-out), box-shadow var(--ev-dur-fast) var(--ev-ease-out); }
.kb-search input::placeholder { color: var(--ev-text-muted); }
.kb-search input:focus { border-color: var(--ev-purple-lift); box-shadow: var(--ev-shadow-focus); outline: none; }
.kb-hero .kb-search { max-width: 560px; margin: var(--ev-space-8) auto 0; }
.kb-hero .kb-search input { font-size: var(--ev-text-base); padding: 15px var(--ev-space-6);
  box-shadow: var(--ev-shadow-md); }
.kb-results { position: absolute; inset-inline: 0; top: calc(100% + 8px); background: var(--ev-surface);
  border: 1px solid var(--ev-border); border-radius: var(--ev-radius-xl); box-shadow: var(--ev-shadow-xl);
  overflow: hidden; display: none; text-align: start; max-height: 60vh; overflow-y: auto; z-index: 1060; }
.kb-results.on { display: block; }
.kb-results a { display: block; padding: var(--ev-space-3) var(--ev-space-5);
  border-bottom: 1px solid var(--ev-border-subtle); }
.kb-results a:last-child { border-bottom: 0; }
.kb-results a:hover, .kb-results a.sel { background: var(--ev-overlay); }
.kb-results strong { display: block; font-weight: var(--ev-w-medium); font-size: var(--ev-text-sm); }
.kb-results span { font-size: var(--ev-text-xs); color: var(--ev-text-muted); }
.kb-results .kb-none { padding: var(--ev-space-5); font-size: var(--ev-text-sm); color: var(--ev-text-muted); }

/* ---- hero ---- */
.kb-hero { max-width: 820px; margin: 0 auto;
  padding: var(--ev-space-24) var(--ev-space-6) var(--ev-space-16); text-align: center; }
.kb-hero h1 { font-size: var(--ev-text-display); font-weight: var(--ev-w-thin);
  letter-spacing: var(--ev-track-display); line-height: var(--ev-leading-tight); text-transform: lowercase; }
.kb-hero h1 .kb-dot { width: 12px; height: 12px; margin-inline-start: 2px; }
.kb-hero p { margin-top: var(--ev-space-5); font-size: var(--ev-text-lg); color: var(--ev-text-secondary);
  max-width: 60ch; margin-inline: auto; }
.kb-hero .kb-hint { margin-top: var(--ev-space-5); font-size: var(--ev-text-sm); color: var(--ev-text-muted); }

/* ---- catalogue ---- */
.kb-wrap { max-width: 1120px; margin: 0 auto; padding: 0 var(--ev-space-6) var(--ev-space-24); }
.kb-cats { display: grid; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); gap: var(--ev-space-5); }
.kb-cat { background: var(--ev-card); border: 1px solid var(--ev-border); border-radius: var(--ev-radius-xl);
  padding: var(--ev-space-6); display: flex; flex-direction: column;
  transition: transform var(--ev-dur-normal) var(--ev-ease-out),
    box-shadow var(--ev-dur-normal) var(--ev-ease-out), border-color var(--ev-dur-normal) var(--ev-ease-out); }
.kb-cat:hover { transform: translateY(-6px); box-shadow: var(--ev-shadow-lg); border-color: var(--ev-purple-lift); }
.kb-cat h3 { font-size: var(--ev-text-xl); font-weight: var(--ev-w-medium);
  letter-spacing: var(--ev-track-title); display: flex; align-items: center; gap: var(--ev-space-3); }
.kb-cat p { margin-top: var(--ev-space-2); font-size: var(--ev-text-sm); color: var(--ev-text-secondary); }
.kb-cat ul { margin-top: var(--ev-space-4); list-style: none; }
.kb-cat li { font-size: var(--ev-text-sm); padding: 5px 0; }
.kb-cat li a:hover { color: var(--ev-purple); }
.kb-cat .kb-more { margin-top: var(--ev-space-3); font-family: var(--ev-font-mono);
  font-size: var(--ev-text-xs); letter-spacing: var(--ev-track-caption); color: var(--ev-purple); }
.kb-sec-head { margin: var(--ev-space-16) 0 var(--ev-space-6); }
.kb-sec-head h2 { font-size: var(--ev-text-2xl); font-weight: var(--ev-w-thin);
  letter-spacing: var(--ev-track-display); text-transform: lowercase; margin-top: var(--ev-space-2); }

/* ---- article ---- */
.kb-article { max-width: var(--ev-container-prose); margin: 0 auto;
  padding: var(--ev-space-12) var(--ev-space-6) var(--ev-space-24); }
.kb-crumb { font-family: var(--ev-font-mono); font-size: var(--ev-text-xs);
  letter-spacing: var(--ev-track-caption); text-transform: uppercase; color: var(--ev-text-muted); }
.kb-crumb a:hover { color: var(--ev-purple); }
.kb-article h1 { margin-top: var(--ev-space-4); font-size: var(--ev-text-4xl); font-weight: var(--ev-w-thin);
  letter-spacing: var(--ev-track-display); line-height: var(--ev-leading-tight); }
.kb-lede { margin-top: var(--ev-space-4); font-size: var(--ev-text-lg); color: var(--ev-text-secondary); }
.kb-roles { margin-top: var(--ev-space-6); display: flex; flex-wrap: wrap; align-items: center;
  gap: var(--ev-space-2); padding-top: var(--ev-space-5); border-top: 1px solid var(--ev-border); }
.kb-role { font-family: var(--ev-font-mono); font-size: var(--ev-text-xs);
  letter-spacing: var(--ev-track-caption); text-transform: uppercase; background: var(--ev-surface-sunken);
  color: var(--ev-text-secondary); border-radius: var(--ev-radius-full); padding: 4px 11px; }
.kb-toc { margin-top: var(--ev-space-8); background: var(--ev-card-soft);
  border: 1px solid var(--ev-border-subtle); border-radius: var(--ev-radius-lg);
  padding: var(--ev-space-5) var(--ev-space-6); }
.kb-toc ol { margin-top: var(--ev-space-2); padding-inline-start: var(--ev-space-5); font-size: var(--ev-text-sm); }
.kb-toc li { padding: 3px 0; }
.kb-toc a:hover { color: var(--ev-purple); }

.kb-body { margin-top: var(--ev-space-10); }
.kb-h2 { margin: var(--ev-space-12) 0 var(--ev-space-4); font-size: var(--ev-text-2xl);
  font-weight: var(--ev-w-medium); letter-spacing: var(--ev-track-title); line-height: var(--ev-leading-snug); }
.kb-h3 { margin: var(--ev-space-8) 0 var(--ev-space-3); font-size: var(--ev-text-lg);
  font-weight: var(--ev-w-medium); }
.kb-p { margin: var(--ev-space-4) 0; }
.kb-body strong { font-weight: var(--ev-w-medium); color: var(--ev-text); }
.kb-link { color: var(--ev-purple);
  border-bottom: 1px solid color-mix(in srgb, var(--ev-purple) 28%, transparent);
  transition: color var(--ev-dur-fast) var(--ev-ease-out), border-color var(--ev-dur-fast) var(--ev-ease-out); }
.kb-link:hover { color: var(--ev-purple-dark); border-bottom-color: var(--ev-purple-dark); }
.kb-code { font-family: var(--ev-font-mono); font-size: 0.88em; background: var(--ev-surface-sunken);
  border-radius: var(--ev-radius-sm); padding: 2px 6px; }
/* Code block. Always ltr, even on the Arabic side: a JSON body and a shell
   command do not mirror, and reading one right-to-left is unusable. */
.kb-pre { direction: ltr; text-align: left; margin: var(--ev-space-6) 0; padding: var(--ev-space-5);
  overflow-x: auto; background: var(--ev-surface-sunken); border: 1px solid var(--ev-border);
  border-radius: var(--ev-radius-lg); }
.kb-pre code { font-family: var(--ev-font-mono); font-size: var(--ev-text-sm);
  line-height: var(--ev-leading-snug); white-space: pre; }
.kb-hr { border: 0; border-top: 1px solid var(--ev-border); margin: var(--ev-space-12) 0; }
.kb-ul { margin: var(--ev-space-5) 0; padding-inline-start: var(--ev-space-6);
  display: flex; flex-direction: column; gap: var(--ev-space-2); }
.kb-ul > li::marker { color: var(--ev-ember); }
/* Numbered steps: the number sits in its own chip so a step that carries a
   screenshot still reads as one step. */
.kb-ol { margin: var(--ev-space-6) 0; counter-reset: kb; list-style: none; padding-inline-start: 0;
  display: flex; flex-direction: column; gap: var(--ev-space-5); }
.kb-ol > li { counter-increment: kb; position: relative; padding-inline-start: var(--ev-space-10); }
.kb-ol > li::before { content: counter(kb); position: absolute; inset-inline-start: 0; top: -1px;
  width: 26px; height: 26px; border-radius: var(--ev-radius-full); background: var(--ev-surface);
  border: 1px solid var(--ev-border); font-family: var(--ev-font-mono); font-size: var(--ev-text-xs);
  color: var(--ev-text-secondary); display: grid; place-items: center; }

/* ---- tables: scroll inside their own box so the page never scrolls sideways ---- */
.kb-table-wrap { margin: var(--ev-space-6) 0; overflow-x: auto; border: 1px solid var(--ev-border);
  border-radius: var(--ev-radius-lg); background: var(--ev-surface); }
.kb-table { border-collapse: collapse; width: 100%; font-size: var(--ev-text-sm); }
.kb-table th, .kb-table td { padding: var(--ev-space-3) var(--ev-space-4); text-align: start;
  border-bottom: 1px solid var(--ev-border-subtle); }
.kb-table thead th { font-family: var(--ev-font-mono); font-size: var(--ev-text-xs);
  letter-spacing: var(--ev-track-caption); text-transform: uppercase; color: var(--ev-text-muted);
  font-weight: 400; background: var(--ev-surface-raised); white-space: nowrap; }
.kb-table tbody tr:last-child td { border-bottom: 0; }
.kb-table tbody th:first-child, .kb-table tbody td:first-child { font-weight: var(--ev-w-medium); }

/* ---- callouts ---- */
.kb-callout { display: flex; gap: var(--ev-space-3); margin: var(--ev-space-6) 0;
  padding: var(--ev-space-4) var(--ev-space-5); border-radius: var(--ev-radius-lg);
  border: 1px solid var(--ev-border); background: var(--ev-surface); font-size: var(--ev-text-sm); }
.kb-callout .kb-dot { margin-top: 8px; }
.kb-callout-note    { background: var(--ev-info-bg);    border-color: color-mix(in srgb, var(--ev-info) 22%, transparent); }
.kb-callout-note .kb-dot { background: var(--ev-info); }
.kb-callout-tip     { background: var(--ev-success-bg); border-color: color-mix(in srgb, var(--ev-success) 22%, transparent); }
.kb-callout-tip .kb-dot { background: var(--ev-success); }
.kb-callout-warning { background: var(--ev-warning-bg); border-color: color-mix(in srgb, var(--ev-warning) 26%, transparent); }
.kb-callout-warning .kb-dot { background: var(--ev-warning); }

/* ---- screenshots ---- */
.kb-shot { margin: var(--ev-space-4) 0; }
.kb-shot img { display: block; width: 100%; height: auto; border: 1px solid var(--ev-border);
  border-radius: var(--ev-radius-lg); box-shadow: var(--ev-shadow-md); background: var(--ev-surface); }
.kb-shot figcaption { margin-top: var(--ev-space-2); font-size: var(--ev-text-xs);
  color: var(--ev-text-muted); font-family: var(--ev-font-mono); letter-spacing: 0.02em; }
.kb-shot-ph { display: none; }
/* Screenshot not uploaded yet: a calm labelled slot, never a broken image icon.
   The caption still carries what the reader should be looking at. */
.kb-shot-missing .kb-shot-ph { display: grid; place-items: center; min-height: 150px;
  border: 1px dashed var(--ev-border); border-radius: var(--ev-radius-lg);
  background: var(--ev-surface-raised); color: var(--ev-text-muted);
  font-family: var(--ev-font-mono); font-size: var(--ev-text-xs);
  letter-spacing: var(--ev-track-caption); text-transform: uppercase; }
.kb-shot-missing .kb-shot-ph::after { content: attr(data-label); }

/* ---- untranslated notice ---- */
.kb-untranslated { margin-top: var(--ev-space-6); display: flex; gap: var(--ev-space-3);
  align-items: flex-start; padding: var(--ev-space-4) var(--ev-space-5);
  background: var(--ev-tint-lilac); border: 1px solid var(--ev-border-subtle);
  border-radius: var(--ev-radius-lg); font-size: var(--ev-text-sm); color: var(--ev-text-secondary); }
.kb-untranslated .kb-dot { margin-top: 8px; }

/* ---- article list (category page + article footer) ---- */
.kb-list { list-style: none; display: flex; flex-direction: column; gap: var(--ev-space-3); }
.kb-list li a { display: block; background: var(--ev-card); border: 1px solid var(--ev-border);
  border-radius: var(--ev-radius-lg); padding: var(--ev-space-4) var(--ev-space-5);
  transition: transform var(--ev-dur-normal) var(--ev-ease-out),
    box-shadow var(--ev-dur-normal) var(--ev-ease-out), border-color var(--ev-dur-normal) var(--ev-ease-out); }
.kb-list li a:hover { transform: translateY(-3px); box-shadow: var(--ev-shadow-md); border-color: var(--ev-purple-lift); }
.kb-list strong { display: block; font-weight: var(--ev-w-medium); }
.kb-list span { font-size: var(--ev-text-sm); color: var(--ev-text-secondary); }
.kb-site { margin-top: var(--ev-space-8); display: flex; flex-wrap: wrap; gap: var(--ev-space-3) var(--ev-space-6); font-size: var(--ev-text-sm); }
.kb-next { margin-top: var(--ev-space-16); padding-top: var(--ev-space-8); border-top: 1px solid var(--ev-border); }
.kb-next h2 { font-size: var(--ev-text-xl); font-weight: var(--ev-w-thin);
  letter-spacing: var(--ev-track-display); text-transform: lowercase; margin-bottom: var(--ev-space-5); }

/* ---- footer: the one dark stage on the site ---- */
.kb-foot { background: var(--ev-ink); color: var(--ev-text-inverse); margin-top: var(--ev-space-24); }
.kb-foot-in { max-width: 1120px; margin: 0 auto; padding: var(--ev-space-16) var(--ev-space-6);
  display: flex; flex-wrap: wrap; gap: var(--ev-space-8); align-items: baseline; }
.kb-foot .kb-mark { color: var(--ev-bone); }
.kb-foot p { margin-top: var(--ev-space-3); font-size: var(--ev-text-sm); color: var(--ev-dim); max-width: 44ch; }
.kb-foot nav { margin-inline-start: auto; display: flex; gap: var(--ev-space-6); font-size: var(--ev-text-sm); }
.kb-foot nav a { color: var(--ev-dim); transition: color var(--ev-dur-fast) var(--ev-ease-out); }
.kb-foot nav a:hover { color: var(--ev-ember-lift); }

@media (max-width: 720px) {
  .kb-top-in { flex-wrap: wrap; gap: var(--ev-space-3); }
  .kb-top .kb-search { order: 3; flex-basis: 100%; max-width: none; }
  .kb-hero { padding-top: var(--ev-space-16); }
  .kb-article h1 { font-size: var(--ev-text-3xl); }
}
@media (prefers-reduced-motion: reduce) {
  html { scroll-behavior: auto; }
  * { transition-duration: 0ms !important; animation-duration: 0ms !important; }
}
`;

// Search is a linear scan over the index in the browser. Title matches outrank
// summary/keyword matches, and every token must appear somewhere, so "import
// attendees" finds the bulk-import guide instead of everything saying "attendee".
// Wires every .kb-search on the page, because the home page has two (header and
// hero) and a single getElementById would leave the hero one dead.
// ponytail: linear scan over ~120 entries; add a real index past ~1000 articles.
const JS = `
(function () {
  var boxes = document.querySelectorAll('.kb-search');
  if (!boxes.length) return;
  var idx = null, pending = null;

  function load() {
    if (idx) return Promise.resolve(idx);
    if (pending) return pending;
    pending = fetch('/search-index.json?lang=' + (document.documentElement.lang || 'en'))
      .then(function (r) { return r.json(); })
      .then(function (j) { idx = j; return j; })
      .catch(function () { idx = []; return idx; });
    return pending;
  }

  function score(row, toks) {
    var title = row.t.toLowerCase();
    var rest = (row.d + ' ' + row.k + ' ' + row.g).toLowerCase();
    var s = 0;
    for (var i = 0; i < toks.length; i++) {
      var tk = toks[i];
      if (title.indexOf(tk) >= 0) s += title.indexOf(tk) === 0 ? 12 : 8;
      else if (rest.indexOf(tk) >= 0) s += 2;
      else return 0;
    }
    return s;
  }

  function wire(wrapper) {
    var box = wrapper.querySelector('input');
    var panel = wrapper.querySelector('.kb-results');
    if (!box || !panel) return;
    var sel = -1;

    function draw(rows, q) {
      sel = -1;
      panel.textContent = '';
      if (!q) { panel.className = 'kb-results'; return; }
      panel.className = 'kb-results on';
      if (!rows.length) {
        var none = document.createElement('div');
        none.className = 'kb-none';
        none.textContent = __KB_NO_RESULTS__.replace('%s', q);
        panel.appendChild(none);
        return;
      }
      rows.slice(0, 8).forEach(function (r) {
        var a = document.createElement('a');
        a.href = '/a/' + encodeURIComponent(r.s);
        var st = document.createElement('strong'); st.textContent = r.t;
        var sp = document.createElement('span');   sp.textContent = r.g;
        a.appendChild(st); a.appendChild(sp);
        panel.appendChild(a);
      });
    }

    function run() {
      var q = box.value.trim();
      if (!q) return draw([], '');
      load().then(function (rows) {
        var toks = q.toLowerCase().split(/\\s+/).filter(Boolean);
        var hits = rows.map(function (r) { return { r: r, s: score(r, toks) }; })
          .filter(function (x) { return x.s > 0; })
          .sort(function (a, b) { return b.s - a.s; })
          .map(function (x) { return x.r; });
        draw(hits, q);
      });
    }

    box.addEventListener('input', run);
    box.addEventListener('focus', load);
    box.addEventListener('keydown', function (e) {
      var links = panel.querySelectorAll('a');
      if (e.key === 'Escape') { panel.className = 'kb-results'; box.blur(); return; }
      if (!links.length) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (sel >= 0) links[sel].classList.remove('sel');
        sel = e.key === 'ArrowDown' ? (sel + 1) % links.length : (sel <= 0 ? links.length - 1 : sel - 1);
        links[sel].classList.add('sel');
        links[sel].scrollIntoView({ block: 'nearest' });
      } else if (e.key === 'Enter' && sel >= 0) {
        e.preventDefault(); links[sel].click();
      }
    });
    document.addEventListener('click', function (e) {
      if (!wrapper.contains(e.target)) panel.className = 'kb-results';
    });
  }

  Array.prototype.forEach.call(boxes, wire);
})();
`;

function searchBox(lang) {
  const label = esc(t(lang, 'Search the guides'));
  return `<div class="kb-search">
    <input type="search" autocomplete="off" spellcheck="false" aria-label="${label}" placeholder="${label}">
    <div class="kb-results" role="listbox"></div>
  </div>`;
}

const KB_ORIGIN = 'https://knowledge.evenclo.com';

function shell(lang, { title, description, body, canonical, jsonLd }) {
  const dir = dirFor(lang);
  const other = lang === 'ar' ? 'en' : 'ar';
  const otherLabel = lang === 'ar' ? 'English' : 'العربية';
  // hreflang has to be fully qualified — a relative href is ignored, which is
  // what `href="?lang=ar"` was doing here — and every URL in a cluster has to
  // point at every other one INCLUDING itself, or Google drops the cluster.
  // The query string is a legitimate URL for this: unlike the marketing home
  // page, ?lang=ar really does return a different document, rendered per
  // language on the server.
  const alt = canonical
    ? ['en', 'ar'].map(l => `<link rel="alternate" hreflang="${l}" href="${esc(canonical)}${l === 'en' ? '' : '?lang=ar'}">`).join('\n')
      + `\n<link rel="alternate" hreflang="x-default" href="${esc(canonical)}">`
    : `<link rel="alternate" hreflang="${other}" href="?lang=${other}">`;
  return `<!DOCTYPE html>
<html lang="${lang}" dir="${dir}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description || '')}">
${canonical ? `<link rel="canonical" href="${esc(canonical)}${lang === 'ar' ? '?lang=ar' : ''}">` : ''}
${alt}
<!-- The mark, and the card. 144 URLs here were showing Google's generic globe
     and unfurling as a bare link, because the head had neither. Both point at
     evenclo.com rather than being copied in: the icon has one source, and a
     help centre that drew a different mark from the product's own site would
     be the drift this avoids. -->
<link rel="icon" href="https://evenclo.com/icon.svg" type="image/svg+xml">
<link rel="icon" href="https://evenclo.com/icon-512.png" type="image/png" sizes="512x512">
<link rel="apple-touch-icon" href="https://evenclo.com/apple-touch-icon.png">
<meta name="theme-color" content="#14101B">
<meta property="og:site_name" content="${esc(t(lang, 'evenclo help center'))}">
<meta property="og:locale" content="${lang === 'ar' ? 'ar_EG' : 'en_US'}">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description || '')}">
${canonical ? `<meta property="og:url" content="${esc(canonical)}${lang === 'ar' ? '?lang=ar' : ''}">\n` : ''}<meta property="og:image" content="https://evenclo.com/img/og-home.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
${jsonLd ? `<script type="application/ld+json">${JSON.stringify(jsonLd).replace(/</g, '\\u003c')}</script>` : ''}
<link rel="stylesheet" href="/kb-tokens.css">
<style>${CSS}</style>
</head>
<body dir="${dir}">
<header class="kb-top">
  <div class="kb-top-in">
    <a class="kb-mark" href="/">evenclo<span class="kb-dot"></span><small>${esc(t(lang, 'Help center'))}</small></a>
    ${searchBox(lang)}
    <nav><a class="kb-lang" href="?lang=${other}" hreflang="${other}">${otherLabel}</a></nav>
  </div>
</header>
${body}
<footer class="kb-foot">
  <div class="kb-foot-in">
    <div>
      <a class="kb-mark" href="/">evenclo<span class="kb-dot"></span></a>
      <p>${esc(t(lang, 'every event, handled. Registration, ticketing, badging and check-in in one place.'))}</p>
    </div>
    <nav>
      <a href="/">${esc(t(lang, 'All guides'))}</a>
      <a href="https://dashboard.evenclo.com">${esc(t(lang, 'Sign in'))}</a>
      <a href="mailto:support@evenclo.com">${esc(t(lang, 'Contact support'))}</a>
    </nav>
  </div>
</footer>
<script>${JS.replace('__KB_NO_RESULTS__', scriptJson(t(lang, 'No guides match "%s". Try a different word.')))}</script>
</body>
</html>`;
}

// ── pages ──────────────────────────────────────────────────────────────────

export function renderKbHome(lang) {
  const groups = byCategory(lang);
  const organizer = groups.filter(g => g.cat.audience !== 'exhibitor');
  const exhibitor = groups.filter(g => g.cat.audience === 'exhibitor');

  const card = (g) => {
    const top = g.articles.slice(0, 5);
    const more = g.articles.length - top.length;
    return `<article class="kb-cat">
      <h3><span class="kb-dot"></span>${esc(catLabel(g.cat, lang))}</h3>
      <p>${esc(catBlurb(g.cat, lang))}</p>
      <ul>${top.map(a => `<li><a href="/a/${esc(a.slug)}">${esc(a.title)}</a></li>`).join('')}</ul>
      ${more > 0 ? `<a class="kb-more" href="/c/${esc(g.cat.key)}">${esc(t(lang, 'All guides'))} (${g.articles.length}) &rarr;</a>` : ''}
    </article>`;
  };

  const body = `
<main>
  <section class="kb-hero">
    <p class="kb-eyebrow">${esc(t(lang, 'evenclo help center'))}</p>
    <h1>${esc(t(lang, 'every event, handled'))}<span class="kb-dot"></span></h1>
    <p>${esc(t(lang, 'evenclo is how teams run events on the ground — registration, ticketing, badging and check-in, floor plans and live analytics, in one place. These guides walk through every part of it, step by step.'))}</p>
    ${searchBox(lang)}
    <p class="kb-hint">${esc(t(lang, 'Search above, or browse the categories below.'))}</p>
  </section>
  <div class="kb-wrap">
    <div class="kb-sec-head">
      <p class="kb-eyebrow">${esc(t(lang, 'For organizers'))}</p>
      <h2>${esc(t(lang, 'browse by category'))}</h2>
    </div>
    <div class="kb-cats">${organizer.map(card).join('')}</div>
    ${exhibitor.length ? `
    <div class="kb-sec-head">
      <p class="kb-eyebrow">${esc(t(lang, 'For your exhibitors'))}</p>
      <h2>${esc(t(lang, 'share these with your booth teams'))}</h2>
    </div>
    <div class="kb-cats">${exhibitor.map(card).join('')}</div>` : ''}
  </div>
</main>`;

  return shell(lang, {
    title: t(lang, 'evenclo help center'),
    description: t(lang, 'Step-by-step guides for running your event on evenclo: registration and tickets, attendees, badges, check-in, exhibitors, reports and team permissions.'),
    canonical: 'https://knowledge.evenclo.com/',
    body,
  });
}

export function renderKbArticle(lang, a) {
  const cat = CAT_BY_KEY.get(a.category);
  const { html, headings } = mdToHtml(a.body, lang);
  const siblings = (byCategory(lang).find(g => g.cat.key === a.category) || { articles: [] })
    .articles.filter(x => x.slug !== a.slug).slice(0, 4);

  const body = `
<main class="kb-article">
  <p class="kb-crumb"><a href="/">${esc(t(lang, 'Help center'))}</a> / <a href="/c/${esc(cat.key)}">${esc(catLabel(cat, lang))}</a></p>
  <h1>${esc(a.title)}</h1>
  <p class="kb-lede">${esc(a.summary)}</p>
  ${a.untranslated ? `<div class="kb-untranslated"><span class="kb-dot" aria-hidden="true"></span><p>${esc(t(lang, 'This guide has not been translated yet, so it is shown in English.'))}</p></div>` : ''}
  ${a.roles.length ? `<div class="kb-roles"><span class="kb-eyebrow">${esc(t(lang, 'Who can do this'))}</span>${a.roles.map(r => `<span class="kb-role">${esc(r)}</span>`).join('')}</div>` : ''}
  ${headings.length > 2 ? `<nav class="kb-toc"><span class="kb-eyebrow">${esc(t(lang, 'In this guide'))}</span>
    <ol>${headings.map(h => `<li><a href="#${esc(h.id)}">${h.text}</a></li>`).join('')}</ol></nav>` : ''}
  <div class="kb-body">${html}</div>
  ${siteLinks(lang, a)}
  ${siblings.length ? `<section class="kb-next">
    <h2>${esc(t(lang, 'more in'))} ${esc(catLabel(cat, lang).toLowerCase())}</h2>
    <ul class="kb-list">${siblings.map(s => `<li><a href="/a/${esc(s.slug)}"><strong>${esc(s.title)}</strong><span>${esc(s.summary)}</span></a></li>`).join('')}</ul>
  </section>` : ''}
</main>`;

  const url = `${KB_ORIGIN}/a/${a.slug}`;
  return shell(lang, {
    title: `${a.title} — ${t(lang, 'evenclo help center')}`,
    description: articleDescription(a),
    canonical: url,
    // 128 guides is the largest indexable surface either property has, and it
    // was carrying no structured data at all. TechArticle rather than Article:
    // these are step-by-step instructions for operating software, which is what
    // the type is for, and it is what a retrieval pass wants to distinguish
    // from marketing copy on the main site.
    jsonLd: {
      '@context': 'https://schema.org',
      '@graph': [
        {
          '@type': 'TechArticle',
          '@id': `${url}#article`,
          headline: a.title,
          description: articleDescription(a),
          inLanguage: lang,
          articleSection: catLabel(cat, lang),
          keywords: a.keywords || undefined,
          mainEntityOfPage: url,
          isPartOf: { '@type': 'WebSite', name: t(lang, 'evenclo help center'), url: KB_ORIGIN + '/' },
          author: { '@type': 'Organization', name: 'evenclo', url: 'https://evenclo.com/' },
          publisher: { '@type': 'Organization', name: 'evenclo', url: 'https://evenclo.com/' },
          about: { '@type': 'SoftwareApplication', name: 'evenclo', applicationCategory: 'BusinessApplication', operatingSystem: 'Web, Android' },
        },
        {
          '@type': 'BreadcrumbList',
          '@id': `${url}#breadcrumb`,
          itemListElement: [
            { '@type': 'ListItem', position: 1, name: t(lang, 'Help center'), item: KB_ORIGIN + '/' },
            { '@type': 'ListItem', position: 2, name: catLabel(cat, lang), item: `${KB_ORIGIN}/c/${cat.key}` },
            { '@type': 'ListItem', position: 3, name: a.title, item: url },
          ],
        },
      ],
    },
    body,
  });
}

export function renderKbCategory(lang, catKey) {
  const g = byCategory(lang).find(x => x.cat.key === catKey);
  if (!g) return null;
  const body = `
<main class="kb-article">
  <p class="kb-crumb"><a href="/">${esc(t(lang, 'Help center'))}</a></p>
  <h1>${esc(catLabel(g.cat, lang))}</h1>
  <p class="kb-lede">${esc(catBlurb(g.cat, lang))}</p>
  <ul class="kb-list" style="margin-top:var(--ev-space-10)">
    ${g.articles.map(a => `<li><a href="/a/${esc(a.slug)}"><strong>${esc(a.title)}</strong><span>${esc(a.summary)}</span></a></li>`).join('')}
  </ul>
</main>`;
  const url = `${KB_ORIGIN}/c/${g.cat.key}`;
  return shell(lang, {
    title: `${catLabel(g.cat, lang)} — ${t(lang, 'evenclo help center')}`,
    description: categoryDescription(g, lang),
    canonical: url,
    jsonLd: {
      '@context': 'https://schema.org',
      '@graph': [
        {
          '@type': 'CollectionPage',
          '@id': `${url}#page`,
          name: catLabel(g.cat, lang),
          description: categoryDescription(g, lang),
          url,
          inLanguage: lang,
        },
        {
          '@type': 'ItemList',
          '@id': `${url}#list`,
          itemListElement: g.articles.map((a, i) => ({
            '@type': 'ListItem', position: i + 1, name: a.title, url: `${KB_ORIGIN}/a/${a.slug}`,
          })),
        },
        {
          '@type': 'BreadcrumbList',
          '@id': `${url}#breadcrumb`,
          itemListElement: [
            { '@type': 'ListItem', position: 1, name: t(lang, 'Help center'), item: KB_ORIGIN + '/' },
            { '@type': 'ListItem', position: 2, name: catLabel(g.cat, lang), item: url },
          ],
        },
      ],
    },
    body,
  });
}

// A missing page on a help site should offer the search bar, not a JSON error.
export function renderKbNotFound(lang) {
  const body = `
<main class="kb-article">
  <p class="kb-crumb"><a href="/">${esc(t(lang, 'Help center'))}</a></p>
  <h1>${esc(t(lang, 'We could not find that guide'))}</h1>
  <p class="kb-lede">${esc(t(lang, 'It may have been renamed. Search for it above, or browse all the categories.'))}</p>
  <p style="margin-top:var(--ev-space-8)"><a class="kb-link" href="/">${esc(t(lang, 'Browse all guides'))} &rarr;</a></p>
</main>`;
  return shell(lang, { title: t(lang, 'Guide not found'), body });
}

// Every URL is listed once per language, each entry carrying xhtml:link
// alternates for the whole pair (itself included) to match the page's own
// hreflang. Arabic is the same path with ?lang=ar, escaped for XML by esc().
export function renderSitemap(base = 'https://knowledge.evenclo.com') {
  const paths = ['/', ...byCategory('en').map(g => `/c/${g.cat.key}`), ...allArticles('en').map(a => `/a/${a.slug}`)];
  const entry = (loc, p) => `  <url><loc>${esc(loc)}</loc>`
    + `<xhtml:link rel="alternate" hreflang="en" href="${esc(base + p)}"/>`
    + `<xhtml:link rel="alternate" hreflang="ar" href="${esc(`${base}${p}?lang=ar`)}"/>`
    + `<xhtml:link rel="alternate" hreflang="x-default" href="${esc(base + p)}"/></url>`;
  return '<?xml version="1.0" encoding="UTF-8"?>\n'
    + '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n'
    + paths.flatMap(p => [entry(base + p, p), entry(`${base}${p}?lang=ar`, p)]).join('\n')
    + '\n</urlset>\n';
}
