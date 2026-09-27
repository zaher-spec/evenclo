// venue-viewer-renderer.js
// The attendee's venue viewer for Venue Maps 2.0, at /venue on an event
// subdomain when the event has a built package (event_venues.package). Events
// without one keep venue-map-renderer.js -- two systems coexist, the way
// hasSectionPages() lets an unmigrated site keep its old renderer.
//
// This is also the iOS product: there is no iOS app (docs/VENUE_MAPS_2.md
// section 1), so a phone browser gets the same care as the Android app.
//
// Split in two on purpose. This file is the pure server half -- branding,
// strings, the shell and a skeleton, no data. The behaviour is
// venue-viewer.js, a plain browser module served over express.static, the same
// way wayfind.js and georef.js are, which it imports rather than copies. A
// 700-line client inside a template literal is exactly the hazard
// scripts/test-inline-js.mjs exists to catch; a real file is parsed by
// `node --check` like any other.
//
// The package is NOT inlined: the page fetches /api/venue/package itself, so
// its ETag, the sessionStorage copy and the offline fallback all live in one
// place, and the HTML stays cacheable per event rather than per package build.
//
// URLs: nothing here names the domain. The "send to phone" link comes from the
// appLink builder the route hands in (app-links.js decides whether it opens
// the app; lib/deployment.js supplies the host), and without one the browser
// builds it from its own location.origin.
import { scriptJson } from './script-json.js';
import { dirFor, fontFor } from './i18n.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// A colour from the event row lands inside a CSS rule and a WebGL paint
// property; anything that is not plainly a colour falls back to the default.
const colour = (v, dflt) => (/^#[0-9a-f]{3,8}$/i.test(String(v || '').trim()) ? String(v).trim() : dflt);

// Pinned, like three@0.161.0 elsewhere: a map library changing under a live
// show is the support ticket VENUE_MAPS_2.md section 3.2 pins versions to avoid.
const MAPLIBRE = 'https://cdn.jsdelivr.net/npm/maplibre-gl@5.24.0/dist/maplibre-gl';
const RTL_PLUGIN = 'https://cdn.jsdelivr.net/npm/@mapbox/mapbox-gl-rtl-text@0.3.0/dist/mapbox-gl-rtl-text.js';
const QR_LIB = 'https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.js';
// ponytail: MapLibre's public demo glyphs (Noto Sans, Arabic included). Phase 0
// moves glyph PBFs into the asset bucket; swap this for assetUrl('glyphs/...').
const GLYPHS = 'https://demotiles.maplibre.org/font/{fontstack}/{range}.pbf';

const STRINGS = {
  en: {
    title: 'Venue map',
    search: 'Search the venue',
    whereTo: 'Where to?',
    pickSearch: 'Search for a sign or place near you',
    cats: { food: 'Food', wc: 'WC', prayer: 'Prayer', info: 'Info', rooms: 'Halls & rooms' },
    kinds: { booth: 'Booth', room: 'Hall or room', amenity: 'Facility', anchor: 'Sign', seat: 'Seating', place: 'Place' },
    places: 'Places',
    signs: 'Signs',
    noMatch: 'No places match “{q}”.',
    here: 'You are here',
    scanned: 'scanned {t}',
    startingFrom: 'Starting from',
    choose: 'Choose where you are',
    chooseWhy: 'This map can’t see where you are. Choose the sign or place nearest to you.',
    directions: 'Directions',
    back: 'Back',
    to: 'To',
    from: 'From',
    stepFree: 'Step-free route',
    stepFreeHint: 'Avoids stairs and escalators',
    noRoute: 'No walking route connects these two places yet.',
    noStepFree: 'There is no step-free route between these two places.',
    changeStart: 'Change start',
    end: 'End route',
    send: 'Send to phone',
    sendHint: 'Scan with your phone’s camera to take this route with you.',
    close: 'Close',
    showLevel: 'Show {level}',
    levels: 'Levels',
    zoomIn: 'Zoom in',
    zoomOut: 'Zoom out',
    resize: 'Resize panel',
    walk: 'about {n} min',
    under: 'under a minute',
    metres: '{n} m',
    missing: 'The venue map isn’t published yet.',
    missingSub: 'Check back closer to the event.',
    failed: 'Couldn’t load the venue map.',
    retry: 'Try again',
    offline: 'Offline · showing the last saved map',
    noMap: 'This browser can’t draw the map, but search and directions still work.',
    loading: 'Loading the venue map…',
  },
  ar: {
    title: 'مخطط المكان',
    search: 'ابحث في المكان',
    whereTo: 'إلى أين؟',
    pickSearch: 'ابحث عن لافتة أو مكان قريب منك',
    cats: { food: 'الطعام', wc: 'دورات المياه', prayer: 'المصلى', info: 'الاستعلامات', rooms: 'القاعات والغرف' },
    kinds: { booth: 'جناح', room: 'قاعة أو غرفة', amenity: 'مرفق', anchor: 'لافتة', seat: 'مقاعد', place: 'مكان' },
    places: 'الأماكن',
    signs: 'اللافتات',
    noMatch: 'لا توجد أماكن مطابقة لـ «{q}».',
    here: 'أنت هنا',
    scanned: 'تم مسح الرمز {t}',
    startingFrom: 'نقطة الانطلاق',
    choose: 'اختر موقعك الحالي',
    chooseWhy: 'لا تحدد هذه الخريطة موقعك تلقائيًا. اختر أقرب لافتة أو مكان إليك.',
    directions: 'الاتجاهات',
    back: 'رجوع',
    to: 'إلى',
    from: 'من',
    stepFree: 'مسار خالٍ من الدرج',
    stepFreeHint: 'يتجنب الدرج والسلالم الكهربائية',
    noRoute: 'لا يوجد مسار مشي بين هذين المكانين حتى الآن.',
    noStepFree: 'لا يوجد مسار خالٍ من الدرج بين هذين المكانين.',
    changeStart: 'تغيير نقطة الانطلاق',
    end: 'إنهاء المسار',
    send: 'أرسل إلى هاتفك',
    sendHint: 'امسح الرمز بكاميرا هاتفك لتأخذ هذا المسار معك.',
    close: 'إغلاق',
    showLevel: 'عرض {level}',
    levels: 'الطوابق',
    zoomIn: 'تكبير',
    zoomOut: 'تصغير',
    resize: 'تغيير حجم اللوحة',
    walk: 'نحو {n}',
    under: 'أقل من دقيقة',
    metres: '{n} م',
    missing: 'لم يُنشر مخطط المكان بعد.',
    missingSub: 'يرجى العودة في موعد أقرب إلى الفعالية.',
    failed: 'تعذر تحميل مخطط المكان.',
    retry: 'إعادة المحاولة',
    offline: 'غير متصل · تُعرض آخر نسخة محفوظة من المخطط',
    noMap: 'لا يستطيع هذا المتصفح عرض الخريطة، لكن البحث والاتجاهات ما زالت متاحة.',
    loading: 'جارٍ تحميل مخطط المكان…',
  },
};

const CSS = `
* { box-sizing: border-box; }
html, body { height: 100%; margin: 0; }
body { background: var(--vv-bg); color: var(--vv-text); font-family: var(--vv-font); font-size: 15px; line-height: 1.45;
  -webkit-font-smoothing: antialiased; overflow: hidden; -webkit-tap-highlight-color: transparent; }
:lang(ar) body, body:lang(ar) { font-size: 16px; line-height: 1.8; }
button, input { font: inherit; color: inherit; }
button { cursor: pointer; }
:focus-visible { outline: 2px solid var(--vv-primary); outline-offset: 2px; }
bdi { unicode-bidi: isolate; }

.vv { position: fixed; inset: 0; display: grid; grid-template-columns: 380px minmax(0, 1fr); }
.vv-panel { position: relative; display: flex; flex-direction: column; min-height: 0; background: var(--vv-surface);
  border-inline-end: 1px solid var(--vv-line); z-index: 3; }
.vv-map-wrap { position: relative; min-width: 0; background: var(--vv-bg); }
/* The plan is a building: its north door is where it is, so the map never
   mirrors. Only the chrome does (VENUE_MAPS_2.md section 5). */
#vv-map { position: absolute; inset: 0; direction: ltr; }

.vv-handle { display: none; }
.vv-head { padding: 20px 20px 4px; }
.vv-head h1 { font-size: 18px; font-weight: 700; margin: 0; line-height: 1.3; }
.vv-head p { margin: 2px 0 0; font-size: 13px; color: var(--vv-muted); }
.vv-top { padding: 12px 20px 12px; display: flex; flex-direction: column; gap: 10px; }
.vv-search { position: relative; }
.vv-search input { width: 100%; height: 48px; border-radius: 12px; border: 1px solid var(--vv-line); background: var(--vv-bg);
  padding-block: 0; padding-inline: 42px 14px; font-size: 16px; outline: none; transition: border-color 150ms ease, box-shadow 150ms ease; }
.vv-search input:focus { border-color: var(--vv-primary); box-shadow: 0 0 0 3px color-mix(in srgb, var(--vv-primary) 18%, transparent); }
.vv-search svg { position: absolute; inset-inline-start: 14px; top: 50%; transform: translateY(-50%); color: var(--vv-muted); pointer-events: none; }
.vv-chip { display: flex; align-items: center; gap: 10px; width: 100%; min-height: 44px; padding: 8px 12px; border-radius: 12px;
  border: 1px solid var(--vv-line); background: var(--vv-overlay); text-align: start; font-size: 14px; transition: background 150ms ease; }
.vv-chip:hover { background: color-mix(in srgb, var(--vv-primary) 12%, var(--vv-surface)); }
.vv-chip b { font-weight: 600; }
.vv-chip .vv-meta { color: var(--vv-muted); font-size: 12px; }
.vv-chip .vv-go { margin-inline-start: auto; color: var(--vv-primary); font-weight: 600; font-size: 13px; white-space: nowrap; }
.vv-dot { flex: none; width: 12px; height: 12px; border-radius: 50%; background: var(--vv-primary); box-shadow: 0 0 0 4px color-mix(in srgb, var(--vv-primary) 22%, transparent); }
.vv-dot.off { background: transparent; border: 2px solid var(--vv-muted); box-shadow: none; }

.vv-body { flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding: 4px 20px 16px; }
.vv-foot { display: flex; gap: 8px; padding: 12px 20px; border-top: 1px solid var(--vv-line); background: var(--vv-surface); }
.vv-foot:empty { display: none; }
.vv-btn { flex: 1; min-height: 44px; padding: 10px 20px; border-radius: 8px; font-weight: 500; font-size: 15px;
  border: 1px solid var(--vv-primary); background: transparent; color: var(--vv-primary); transition: background 150ms ease, opacity 150ms ease; }
.vv-btn:hover { background: color-mix(in srgb, var(--vv-primary) 8%, transparent); }
.vv-btn.pri { background: var(--vv-primary); color: #fff; }
.vv-btn.pri:hover { background: color-mix(in srgb, var(--vv-primary) 86%, #000); }
.vv-btn.ghost { border-color: transparent; color: var(--vv-muted); flex: 0 0 auto; }
.vv-btn:disabled { opacity: .45; cursor: not-allowed; }

.vv-cats { display: flex; gap: 8px; overflow-x: auto; padding: 4px 0 12px; scrollbar-width: none; }
.vv-cats::-webkit-scrollbar { display: none; }
.vv-cat { flex: none; min-height: 36px; padding: 6px 14px; border-radius: 9999px; border: 1px solid var(--vv-line); background: var(--vv-surface);
  font-size: 13px; font-weight: 500; transition: background 150ms ease, border-color 150ms ease; }
.vv-cat[aria-pressed="true"] { background: var(--vv-primary); border-color: var(--vv-primary); color: #fff; }
.vv-h { font-size: 12px; font-weight: 600; letter-spacing: .04em; text-transform: uppercase; color: var(--vv-muted); margin: 14px 0 6px; }
:lang(ar) .vv-h { letter-spacing: 0; text-transform: none; }
.vv-list { list-style: none; margin: 0; padding: 0; }
.vv-item { display: flex; align-items: center; gap: 12px; width: 100%; min-height: 52px; padding: 8px 10px; margin: 0 -10px; width: calc(100% + 20px);
  border: 0; border-radius: 8px; background: transparent; text-align: start; transition: background 150ms ease; }
.vv-item:hover, .vv-item:focus-visible { background: var(--vv-overlay); }
.vv-ico { flex: none; width: 32px; height: 32px; border-radius: 50%; display: grid; place-items: center; font-size: 12px; font-weight: 700;
  background: color-mix(in srgb, var(--vv-primary) 12%, var(--vv-surface)); color: var(--vv-primary); }
.vv-item .vv-t { display: block; font-weight: 500; }
.vv-item .vv-s { display: block; font-size: 13px; color: var(--vv-muted); }
.vv-empty { color: var(--vv-muted); font-size: 14px; padding: 16px 0; }

.vv-card h2 { font-size: 22px; font-weight: 700; margin: 4px 0 2px; line-height: 1.3; }
.vv-card .vv-kind { font-size: 13px; color: var(--vv-muted); }
.vv-card p { margin: 6px 0 0; color: var(--vv-muted); }
.vv-note { font-size: 14px; color: var(--vv-muted); background: var(--vv-overlay); border-radius: 8px; padding: 10px 12px; margin: 8px 0 12px; }
.vv-warn { font-size: 14px; background: color-mix(in srgb, #f59e0b 14%, var(--vv-surface)); border-radius: 8px; padding: 10px 12px; margin: 8px 0; }

.vv-sum { padding: 4px 0 8px; }
.vv-sum .vv-dist { font-size: 26px; font-weight: 700; line-height: 1.2; }
.vv-sum .vv-dist small { font-size: 15px; font-weight: 500; color: var(--vv-muted); }
.vv-ends { margin: 8px 0; font-size: 14px; }
.vv-ends div { display: flex; gap: 8px; align-items: baseline; }
.vv-ends span { color: var(--vv-muted); min-width: 40px; }
.vv-toggle { display: flex; align-items: center; gap: 12px; min-height: 44px; margin: 4px 0 8px; cursor: pointer; }
.vv-toggle input { appearance: none; -webkit-appearance: none; flex: none; width: 40px; height: 24px; border-radius: 9999px; background: var(--vv-line);
  position: relative; margin: 0; cursor: pointer; transition: background 150ms ease; }
.vv-toggle input::after { content: ''; position: absolute; top: 3px; inset-inline-start: 3px; width: 18px; height: 18px; border-radius: 50%; background: #fff;
  box-shadow: 0 1px 2px rgba(0,0,0,.2); transition: inset-inline-start 150ms ease; }
.vv-toggle input:checked { background: var(--vv-primary); }
.vv-toggle input:checked::after { inset-inline-start: 19px; }
.vv-toggle small { display: block; color: var(--vv-muted); font-size: 12px; }
.vv-steps { list-style: none; margin: 8px 0 0; padding: 0; counter-reset: st; }
.vv-steps li { counter-increment: st; display: flex; gap: 12px; padding: 10px 0; border-top: 1px solid var(--vv-line); font-size: 15px; }
.vv-steps li::before { content: counter(st); flex: none; width: 26px; height: 26px; border-radius: 50%; display: grid; place-items: center;
  font-size: 12px; font-weight: 600; background: var(--vv-overlay); color: var(--vv-text); }
.vv-steps li.lv::before { background: var(--vv-primary); color: #fff; }
.vv-steps li.here::before { background: var(--vv-accent); color: #1a1523; }
.vv-steps button { display: block; width: 100%; min-height: 44px; margin: -6px 0; padding: 6px 0; text-align: start; border: 0; background: none; }
.vv-steps button span { display: block; color: var(--vv-primary); font-size: 13px; font-weight: 600; }

/* The map's own chrome: levels and zoom on the trailing edge, 44px targets. */
.vv-ctrl { position: absolute; top: calc(env(safe-area-inset-top, 0px) + 12px); inset-inline-end: 12px; display: flex; flex-direction: column; gap: 8px; z-index: 2; }
.vv-stack { display: flex; flex-direction: column; background: var(--vv-surface); border-radius: 12px; box-shadow: 0 4px 12px rgba(26,21,35,.14); overflow: hidden; }
.vv-stack button { min-width: 44px; min-height: 44px; max-width: 132px; padding: 4px 10px; border: 0; background: transparent; font-size: 13px; font-weight: 600;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis; position: relative; transition: background 150ms ease; }
.vv-stack button + button { border-top: 1px solid var(--vv-line); }
.vv-stack button:hover { background: var(--vv-overlay); }
.vv-stack button[aria-pressed="true"] { background: var(--vv-primary); color: #fff; }
.vv-stack button.on-route::after { content: ''; position: absolute; top: 6px; inset-inline-end: 6px; width: 7px; height: 7px; border-radius: 50%; background: var(--vv-accent); }
.vv-stack .vv-z { font-size: 20px; font-weight: 500; line-height: 1; }
.vv-banner { position: absolute; top: calc(env(safe-area-inset-top, 0px) + 12px); inset-inline-start: 12px; z-index: 2; max-width: calc(100% - 180px);
  padding: 6px 12px; border-radius: 9999px; background: var(--vv-text); color: var(--vv-bg); font-size: 12px; font-weight: 500; }
.vv-banner:empty { display: none; }
.vv-mapmsg { position: absolute; inset: 0; display: grid; place-items: center; padding: 24px; text-align: center; color: var(--vv-muted); }

/* Markers live inside the map container (direction:ltr). */
.vv-me { width: 18px; height: 18px; border-radius: 50%; background: var(--vv-primary); border: 3px solid #fff; box-shadow: 0 0 0 6px color-mix(in srgb, var(--vv-primary) 25%, transparent), 0 2px 6px rgba(0,0,0,.25); }
.vv-pin { width: 26px; height: 26px; border-radius: 50% 50% 50% 0; transform: rotate(-45deg) translate(4px, -4px); background: var(--vv-accent); border: 3px solid #fff; box-shadow: 0 2px 6px rgba(0,0,0,.3); }
@media (prefers-reduced-motion: no-preference) {
  .vv-me { animation: vv-pulse 2s ease-out infinite; }
  @keyframes vv-pulse { 0% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--vv-primary) 45%, transparent), 0 2px 6px rgba(0,0,0,.25); }
                         100% { box-shadow: 0 0 0 14px transparent, 0 2px 6px rgba(0,0,0,.25); } }
}

/* Skeleton: what paints before the package arrives. */
.vv-sk { display: block; height: 14px; border-radius: 6px; margin: 12px 0; background: linear-gradient(90deg, var(--vv-overlay) 25%, color-mix(in srgb, var(--vv-text) 6%, var(--vv-surface)) 50%, var(--vv-overlay) 75%);
  background-size: 200% 100%; }
@media (prefers-reduced-motion: no-preference) { .vv-sk { animation: vv-sh 1.2s linear infinite; } @keyframes vv-sh { to { background-position: -200% 0; } } }

dialog.vv-qr { border: 0; border-radius: 16px; padding: 28px; max-width: min(480px, calc(100vw - 32px)); text-align: center; background: var(--vv-surface); color: var(--vv-text);
  box-shadow: 0 16px 40px rgba(26,21,35,.3); }
dialog.vv-qr::backdrop { background: rgba(26,21,35,.55); }
dialog.vv-qr h2 { margin: 0 0 6px; font-size: 22px; }
dialog.vv-qr p { margin: 0 0 16px; color: var(--vv-muted); }
dialog.vv-qr .vv-code { width: 280px; height: 280px; margin: 0 auto 12px; background: #fff; border-radius: 8px; padding: 8px; }
dialog.vv-qr .vv-code svg { width: 100%; height: 100%; display: block; }
dialog.vv-qr .vv-url { font-size: 12px; color: var(--vv-muted); word-break: break-all; direction: ltr; margin-bottom: 16px; }

/* < 900px: full-bleed map and a persistent bottom sheet (peek / half / full).
   The panel IS the sheet -- one DOM, two layouts -- so nothing is rendered twice. */
@media (max-width: 899.98px) {
  .vv { display: block; }
  .vv-map-wrap { position: fixed; inset: 0; }
  .vv-panel { position: fixed; inset-inline: 0; bottom: 0; height: 168px; max-height: calc(100% - env(safe-area-inset-top, 0px) - 40px);
    border: 0; border-radius: 16px 16px 0 0; box-shadow: 0 -8px 24px rgba(26,21,35,.16); padding-bottom: env(safe-area-inset-bottom, 0px);
    transition: height 200ms ease-out; }
  .vv-panel.drag { transition: none; }
  .vv-handle { display: flex; justify-content: center; align-items: center; width: 100%; height: 28px; border: 0; background: none; touch-action: none; flex: none; cursor: grab; }
  .vv-handle span { width: 40px; height: 5px; border-radius: 9999px; background: var(--vv-line); }
  .vv-head { display: none; }
  .vv-top { padding: 0 16px 12px; }
  .vv-body { padding: 0 16px 12px; }
  .vv-foot { padding: 10px 16px; }
  .vv-panel[data-snap="peek"] .vv-body, .vv-panel[data-snap="peek"] .vv-foot { display: none; }
  .vv-ctrl { inset-inline-end: 10px; }
  .vv-banner { inset-inline-start: 10px; }
}

/* Kiosk: a portrait screen read from a step back. No browser chrome is ours to
   hide, so "kiosk" means bigger type, no selection and no stray menus. */
.kiosk { font-size: 18px; user-select: none; -webkit-user-select: none; }
.kiosk .vv { grid-template-columns: 460px minmax(0, 1fr); }
.kiosk .vv-head h1 { font-size: 24px; }
.kiosk .vv-item { min-height: 64px; }
.kiosk .vv-btn { min-height: 56px; font-size: 18px; }
.kiosk .vv-stack button { min-width: 56px; min-height: 56px; font-size: 15px; }
`;

export function renderVenueViewerHtml({ event, page = null, lang = 'en', from = null, to = null, kiosk = false, embed = false, appLink = null }) {
  const L = lang === 'ar' && event.arabic_enabled !== false ? 'ar' : 'en';
  const S = STRINGS[L];
  const primary = colour(event.primary_color, '#624185');
  const accent  = colour(event.accent_color,  '#FFA345');
  const bg      = colour(event.bg_color,      '#f8f7fa');
  const surface = colour(event.surface_color, '#ffffff');
  const text    = colour(event.text_color,    '#1a1523');
  const font    = fontFor(L, event.font_family || 'Inter');
  const gfUrl   = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(font)}:wght@400;500;600;700&display=swap`;
  const title   = (page && (page.seo_title || page.title)) || event.title || '';

  // The share link is built here from a template, because only the server
  // knows whether the app can open it; the browser fills in from/to. Without a
  // builder the browser uses its own origin, which is already the event's.
  const langQ = L === 'ar' ? '&lang=ar' : '';
  const shareTpl = typeof appLink === 'function' ? appLink(event, `/venue?from=__F__&to=__T__${langQ}`) : null;

  const config = {
    lang: L, from: from || null, to: to || null, kiosk: !!kiosk, embed: !!embed,
    eventId: event.id ?? null, shareTpl, langQ,
    colors: { primary, accent, bg, surface, text },
    glyphs: GLYPHS, rtlPlugin: RTL_PLUGIN, qrLib: QR_LIB,
    S,
  };

  const vars = `:root { --vv-primary: ${primary}; --vv-accent: ${accent}; --vv-bg: ${bg}; --vv-surface: ${surface}; --vv-text: ${text};
  --vv-muted: color-mix(in srgb, ${text} 60%, ${surface}); --vv-line: color-mix(in srgb, ${text} 13%, ${surface});
  --vv-overlay: color-mix(in srgb, ${primary} 6%, ${surface}); --vv-font: '${font.replace(/'/g, '')}', system-ui, sans-serif; }`;

  const skeleton = '<span class="vv-sk" style="width:40%"></span><span class="vv-sk" style="width:85%"></span><span class="vv-sk" style="width:70%"></span><span class="vv-sk" style="width:78%"></span>';

  return `<!DOCTYPE html>
<html lang="${L}" dir="${dirFor(L)}"${kiosk ? ' class="kiosk"' : ''}>
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
<meta name="theme-color" content="${surface}" />
<title>${esc(S.title)}${title ? ' · ' + esc(title) : ''}</title>
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link rel="preconnect" href="https://cdn.jsdelivr.net" crossorigin />
<link href="${esc(gfUrl)}" rel="stylesheet" />
<link href="${MAPLIBRE}.css" rel="stylesheet" />
<style>${vars}${CSS}</style>
<script defer src="${MAPLIBRE}.js"></script>
</head>
<body${kiosk ? ' oncontextmenu="return false"' : ''}>
<div class="vv" id="vv">
  <section class="vv-panel" id="vv-panel" data-snap="peek" aria-label="${esc(S.title)}">
    <button class="vv-handle" id="vv-handle" type="button" aria-label="${esc(S.resize)}"><span></span></button>
    <header class="vv-head"><h1>${esc(title || S.title)}</h1><p id="vv-venue">${esc(S.title)}</p></header>
    <div class="vv-top">
      <label class="vv-search">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
        <input id="vv-q" type="search" autocomplete="off" enterkeyhint="search" placeholder="${esc(from ? S.whereTo : S.search)}" aria-label="${esc(S.search)}" disabled />
      </label>
      <div id="vv-chip"></div>
    </div>
    <div class="vv-body" id="vv-body" aria-live="polite"><p class="vv-empty">${esc(S.loading)}</p>${skeleton}</div>
    <div class="vv-foot" id="vv-foot"></div>
  </section>
  <div class="vv-map-wrap">
    <div id="vv-map" role="region" aria-label="${esc(S.title)}"></div>
    <div class="vv-banner" id="vv-banner" role="status"></div>
    <div class="vv-ctrl" id="vv-ctrl"></div>
  </div>
</div>
<dialog class="vv-qr" id="vv-qr"></dialog>
<script type="module">
import { boot } from '/venue-viewer.js';
boot(${scriptJson(config)});
</script>
</body>
</html>`;
}
