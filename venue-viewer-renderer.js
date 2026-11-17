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
// Our own copy of the label glyphs (glyphs/README.md, the /glyphs route in
// server.js). A path, not a URL: the browser puts its own origin in front, so
// a staging page never asks production for its fonts.
const GLYPHS = '/glyphs/{fontstack}/{range}.pbf';

const STRINGS = {
  en: {
    title: 'Venue map',
    search: 'Search exhibitors, booths, products',
    whereTo: 'Where to?',
    pickSearch: 'Search for a sign or place near you',
    cats: { wc: 'Toilets', food: 'Food', lounge: 'Lounges', hotel: 'Hotels', rooms: 'Meeting rooms', prayer: 'Prayer rooms', info: 'Information' },
    amenities: 'Amenities',
    level: 'Level',
    booth: 'Booth {n}',
    findMe: 'Find me',
    readMore: 'Read more',
    readLess: 'Show less',
    shareText: 'Find {name} at {where}',
    copy: 'Copy link',
    moreShare: 'More options',
    email: 'Email',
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
    chips: { exh: 'Exhibitors', sessions: 'Sessions', cats: 'Categories', saved: 'Saved', visited: 'Visited' },
    sessionsHere: 'Sessions in this room',
    alsoHere: 'Also on this stand',
    empty: { saved: 'Nothing saved yet. Open a stand and tap the bookmark.', visited: 'Nothing marked as visited yet.' },
    status: { available: 'Available', reserved: 'Reserved' },
    featured: 'Featured',
    save: 'Save',
    share: 'Share',
    copied: 'Link copied',
    swap: 'Swap start and destination',
    fullscreen: 'Full screen',
    products: 'Products',
    video: 'Watch the video',
    download: 'Download',
    closePanel: 'Close',
    pick: { choose: 'Choose this stand', other: 'Part of a different package', taken: 'Already taken', free: 'Available stands' },
    view3d: '3D', view2d: 'Map', no3d: 'This browser can’t show the 3D view.',
  },
  ar: {
    title: 'مخطط المكان',
    search: 'ابحث عن العارضين والأجنحة والمنتجات',
    whereTo: 'إلى أين؟',
    pickSearch: 'ابحث عن لافتة أو مكان قريب منك',
    cats: { wc: 'دورات المياه', food: 'الطعام', lounge: 'الاستراحات', hotel: 'الفنادق', rooms: 'قاعات الاجتماعات', prayer: 'المصليات', info: 'الاستعلامات' },
    amenities: 'المرافق',
    level: 'الطابق',
    booth: 'جناح {n}',
    findMe: 'موقعي',
    readMore: 'اقرأ المزيد',
    readLess: 'عرض أقل',
    shareText: 'تجدون {name} في {where}',
    copy: 'نسخ الرابط',
    moreShare: 'خيارات أخرى',
    email: 'البريد الإلكتروني',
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
    chips: { exh: 'العارضون', sessions: 'الجلسات', cats: 'الفئات', saved: 'المحفوظات', visited: 'تمت زيارتها' },
    sessionsHere: 'الجلسات في هذه القاعة',
    alsoHere: 'يشاركون هذا الجناح أيضًا',
    empty: { saved: 'لا توجد أجنحة محفوظة بعد. افتح أي جناح واضغط على علامة الحفظ.', visited: 'لم تُحدَّد أي أجنحة كمزارة بعد.' },
    status: { available: 'متاح', reserved: 'محجوز' },
    featured: 'مميّز',
    save: 'حفظ',
    share: 'مشاركة',
    copied: 'تم نسخ الرابط',
    swap: 'تبديل نقطة الانطلاق والوجهة',
    fullscreen: 'ملء الشاشة',
    products: 'المنتجات',
    video: 'مشاهدة الفيديو',
    download: 'تنزيل',
    closePanel: 'إغلاق',
    pick: { choose: 'اختيار هذا الجناح', other: 'ضمن باقة أخرى', taken: 'محجوز مسبقًا', free: 'الأجنحة المتاحة' },
    view3d: 'ثلاثي الأبعاد', view2d: 'الخريطة', no3d: 'لا يستطيع هذا المتصفح عرض المنظر ثلاثي الأبعاد.',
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

/* The map has the whole screen; the panel, the chips and the controls float
   on it. The layout a trade-show visitor already knows from other floor plans. */
/* The navigation bar: the event, the one search box, the level. */
.vv-nav { position: fixed; inset: 0 0 auto 0; height: var(--vv-nav); z-index: 6; display: flex; align-items: center; gap: 20px; padding: 0 20px;
  background: var(--vv-surface); border-bottom: 1px solid var(--vv-line); box-shadow: 0 1px 6px rgba(26,21,35,.06); }
.vv-brand { flex: 0 1 auto; max-width: 28%; font-size: 20px; font-weight: 700; color: var(--vv-link); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.vv-nav .vv-search { flex: 1; max-width: 800px; margin-inline: auto; }
.vv-nav .vv-search input { border-radius: 24px; border-color: transparent; background: var(--vv-overlay); padding-inline: 48px 18px; }
.vv-nav .vv-search svg { inset-inline-start: 18px; }
.vv-lvl { flex: none; display: flex; align-items: center; gap: 10px; font-size: 14px; color: var(--vv-muted); }
.vv-lvl:empty { display: none; }
.vv-sel { height: 44px; min-width: 150px; padding: 0 14px; border-radius: 22px; border: 1px solid var(--vv-line); background: var(--vv-surface); color: var(--vv-text); font-weight: 600; font-size: 15px; }
.vv-strip { position: fixed; inset: var(--vv-nav) 0 auto 0; height: 56px; z-index: 5; display: flex; align-items: center; gap: 4px; padding: 0 12px;
  overflow-x: auto; background: var(--vv-surface); border-bottom: 1px solid var(--vv-line); scrollbar-width: none; }
.vv-strip[hidden] { display: none; }
.vv-strip::-webkit-scrollbar { display: none; }
.vv-strip button { flex: none; height: 48px; padding: 6px 10px; border: 0; background: none; border-radius: 8px; }
.vv-strip button:hover { background: var(--vv-overlay); }
.vv-strip img { display: block; height: 36px; max-width: 120px; object-fit: contain; }
.vv { position: fixed; inset: calc(var(--vv-nav) + var(--vv-strip, 0px)) 0 0 0; }
.vv-map-wrap { position: absolute; inset: 0; background: var(--vv-bg); }
.vv-panel { position: absolute; top: 16px; inset-inline-start: 16px; width: 400px; max-height: calc(100% - 32px); display: flex; flex-direction: column;
  min-height: 0; background: var(--vv-surface); border-radius: 16px; box-shadow: 0 6px 24px rgba(26,21,35,.18); overflow: hidden; z-index: 3; }
.vv-x { position: absolute; inset-inline-end: 10px; top: 10px; z-index: 2; width: 40px; height: 40px; border: 0; border-radius: 50%;
  background: none; font-size: 26px; line-height: 1; color: var(--vv-text); }
.vv-x:hover { background: var(--vv-overlay); }
/* Desktop: with nothing open the panel is gone and the map has the screen. */
@media (min-width: 900px) {
  .vv-panel[data-idle="1"] { display: none; }
  .vv-panel[data-idle="1"] ~ .vv-map-wrap :is(.vv-chips, .vv-banner, .vv-attr) { inset-inline-start: 16px; }
}
.vv-chips { position: absolute; top: 16px; inset-inline: 432px 16px; z-index: 2; display: flex; gap: 10px; overflow-x: auto; padding: 4px 2px 10px; scrollbar-width: none; }
.vv-chips::-webkit-scrollbar { display: none; }
/* The four filters: icon, label, and the count inside the button. */
.vv-chips .vv-cat { display: inline-flex; align-items: center; gap: 8px; min-height: 48px; padding: 8px 16px; border-radius: 12px;
  border: 1px solid var(--vv-line); background: var(--vv-surface); font-size: 15px; font-weight: 600; box-shadow: 0 2px 8px rgba(26,21,35,.12); }
.vv-cat svg { flex: none; }
.vv-cat i { font-style: normal; font-size: 12px; font-weight: 600; min-width: 24px; padding: 1px 8px; border-radius: 9999px; text-align: center;
  background: color-mix(in srgb, var(--vv-text) 45%, var(--vv-surface)); color: #fff; }
.vv-cat[aria-pressed="true"] i { background: rgba(255,255,255,.28); }
.vv-menu { position: absolute; z-index: 4; min-width: 230px; padding: 6px; background: var(--vv-surface); border-radius: 12px; box-shadow: 0 8px 28px rgba(26,21,35,.2); }
.vv-menu[hidden] { display: none; }
.vv-menu button { display: flex; align-items: center; gap: 12px; width: 100%; min-height: 44px; padding: 6px 10px; border: 0; border-radius: 8px; background: none; text-align: start; font-size: 15px; }
.vv-menu button:hover, .vv-menu button[aria-pressed="true"] { background: var(--vv-overlay); }
.vv-menu i { margin-inline-start: auto; font-style: normal; font-size: 13px; color: var(--vv-muted); }
.vv-mi { flex: none; width: 30px; height: 30px; border-radius: 50%; display: grid; place-items: center; background: var(--vv-primary); color: #fff; }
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
.vv-ends { margin: 8px 0; font-size: 14px; display: flex; align-items: center; gap: 8px; }
.vv-ends-rows { flex: 1; min-width: 0; }
.vv-ends-rows div { display: flex; gap: 8px; align-items: baseline; }
.vv-ends span { color: var(--vv-muted); min-width: 40px; }

/* The stand's card. It has the panel to itself: where you are is asked when
   Directions is pressed, not before. */
.vv-panel[data-view="place"] .vv-head, .vv-panel[data-view="place"] #vv-chip { display: none; }
.vv-hero { display: block; width: calc(100% + 40px); max-width: none; margin: -4px -20px 12px; aspect-ratio: 16 / 9; object-fit: cover; background: var(--vv-overlay); }
.vv-acts { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin: 12px 0; }
.vv-acts .vv-btn { flex: 0 1 auto; display: inline-flex; align-items: center; gap: 6px; padding-inline: 14px; border-radius: 9999px; }
.vv-pill, .vv-rnd { min-height: 44px; border: 1px solid var(--vv-line); background: var(--vv-surface); border-radius: 9999px; font-size: 14px; font-weight: 500;
  display: inline-flex; align-items: center; justify-content: center; gap: 8px; transition: background 150ms ease, border-color 150ms ease; }
.vv-pill { padding: 8px 12px; }
.vv-rnd { width: 44px; padding: 0; flex: none; }
.vv-pill:hover, .vv-rnd:hover { background: var(--vv-overlay); }
.vv-pill[aria-pressed="true"], .vv-rnd[aria-pressed="true"] { border-color: var(--vv-primary); color: var(--vv-primary); background: color-mix(in srgb, var(--vv-primary) 10%, var(--vv-surface)); }
.vv-rnd[aria-pressed="true"] svg { fill: currentColor; }
.vv-tick { width: 16px; height: 16px; border-radius: 50%; border: 2px solid currentColor; opacity: .55; }
[aria-pressed="true"] > .vv-tick { opacity: 1; background: currentColor; box-shadow: inset 0 0 0 2px var(--vv-surface); }
/* The stand's card: who, where, then what to do. */
.vv-ehead { display: flex; gap: 16px; align-items: center; padding-inline-end: 40px; margin: 10px 0 18px; }
.vv-tile { flex: none; width: 88px; height: 88px; border-radius: 10px; border: 1px solid var(--vv-line); background: #fff; object-fit: contain; padding: 6px; }
div.vv-tile { display: grid; place-items: center; padding: 0; border: 0; font-size: 30px; font-weight: 700; background: var(--vv-primary); color: #fff; }
.vv-ehead h2 { margin: 0; font-size: 22px; font-weight: 700; line-height: 1.25; }
.vv-where { margin-top: 4px; font-size: 15px; color: var(--vv-muted); }
.vv-wide { width: 100%; display: flex; align-items: center; justify-content: center; gap: 10px; min-height: 52px; font-size: 16px; font-weight: 600; }
.vv-acts3 { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; margin: 10px 0 16px; }
.vv-acts3 .vv-btn { display: flex; align-items: center; justify-content: center; gap: 8px; padding: 10px 6px; border-color: var(--vv-line); color: var(--vv-text); font-size: 14px; }
.vv-acts3 .vv-btn[aria-pressed="true"] { border-color: var(--vv-primary); color: var(--vv-primary); background: var(--vv-overlay); }
.vv-acts3 .vv-btn[aria-pressed="true"] svg { fill: currentColor; fill-opacity: .18; }
.vv-desc { margin: 14px 0 0; color: var(--vv-text); white-space: pre-line; display: -webkit-box; -webkit-line-clamp: 4; -webkit-box-orient: vertical; overflow: hidden; }
.vv-desc.open { display: block; }
.vv-more { border: 0; background: none; padding: 8px 0; color: var(--vv-link); font-weight: 600; }
.vv-contact { list-style: none; margin: 14px 0 0; padding: 12px 0 0; border-top: 1px solid var(--vv-line); }
.vv-contact a { display: flex; align-items: center; gap: 14px; min-height: 46px; color: var(--vv-link); text-decoration: none; word-break: break-word; }
.vv-contact a:hover { text-decoration: underline; }
.vv-addr { display: flex; align-items: center; gap: 14px; min-height: 46px; white-space: pre-line; }
.vv-ci { flex: none; width: 34px; height: 34px; border-radius: 50%; display: grid; place-items: center; background: var(--vv-overlay); color: var(--vv-link); }
.vv-tags { display: flex; flex-wrap: wrap; gap: 6px; margin: 8px 0; }
.vv-tag { display: inline-block; font-size: 12px; font-weight: 500; line-height: 1.5; padding: 3px 10px; border: 0; border-radius: 9999px; background: var(--vv-overlay); color: var(--vv-text); }
button.vv-tag:hover, .vv-tag.on { background: color-mix(in srgb, var(--vv-primary) 16%, var(--vv-surface)); }
.vv-tag.feat { background: color-mix(in srgb, var(--vv-accent) 30%, var(--vv-surface)); }
.vv-about { display: flex; gap: 12px; align-items: flex-start; }
.vv-about p { flex: 1; margin: 0; color: var(--vv-text); white-space: pre-line; }
.vv-about img, .vv-logo { flex: none; object-fit: contain; background: #fff; border: 1px solid var(--vv-line); border-radius: 8px; }
.vv-about img { width: 88px; max-height: 64px; padding: 4px; }
.vv-logo { width: 44px; height: 32px; padding: 2px; }
/* A product is a photo, not a logo: cropped to fill, big enough to tell apart. */
.vv-prod { flex: none; width: 72px; height: 54px; object-fit: cover; border-radius: 8px; border: 1px solid var(--vv-line); }
.vv-video { display: block; width: 100%; aspect-ratio: 16 / 9; border: 0; border-radius: 10px; margin-top: 12px; }
.vv-gal { display: flex; gap: 8px; overflow-x: auto; margin-top: 12px; }
.vv-gal img { flex: none; height: 120px; border-radius: 10px; }
.vv-links { list-style: none; margin: 12px 0 0; padding: 0; }
.vv-links a { display: flex; align-items: center; min-height: 44px; color: var(--vv-primary); font-weight: 500; text-decoration: none; border-top: 1px solid var(--vv-line); }
.vv-links a:hover { text-decoration: underline; }
li.vv-item { cursor: default; }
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

/* The map's own chrome, together in the bottom corner: level, zoom, find me. */
.vv-ctrl { position: absolute; bottom: 24px; inset-inline-end: 16px; display: flex; align-items: flex-end; gap: 12px; z-index: 2; pointer-events: none; }
.vv-stack { display: flex; flex-direction: column; background: var(--vv-surface); border-radius: 12px; box-shadow: 0 4px 12px rgba(26,21,35,.14); overflow: hidden; pointer-events: auto; }
.vv-lvcard { pointer-events: auto; display: flex; flex-direction: column; gap: 8px; padding: 12px 14px; background: var(--vv-surface); border-radius: 12px;
  box-shadow: 0 4px 12px rgba(26,21,35,.14); font-size: 14px; color: var(--vv-muted); }
/* The open stand's flag: its name and number, pinned above it. */
.vv-flag { position: relative; margin-bottom: 10px; max-width: 240px; padding: 8px 12px 8px 30px; border-radius: 10px; background: var(--vv-primary); color: #fff;
  font-size: 12.5px; line-height: 1.35; box-shadow: 0 4px 14px rgba(0,0,0,.25); pointer-events: none; font-family: var(--vv-font); }
.vv-flag b { display: block; font-size: 14px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.vv-flag::before { content: ''; position: absolute; left: 11px; top: 50%; width: 9px; height: 9px; margin-top: -4.5px; border-radius: 50%; background: #fff; }
.vv-flag::after { content: ''; position: absolute; left: 50%; bottom: -8px; margin-left: -8px; border: 8px solid transparent; border-bottom: 0; border-top-color: var(--vv-primary); }
.vv-stack button { min-width: 44px; min-height: 44px; max-width: 132px; padding: 4px 10px; border: 0; background: transparent; font-size: 13px; font-weight: 600;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis; position: relative; transition: background 150ms ease; }
.vv-stack button + button { border-top: 1px solid var(--vv-line); }
.vv-stack button:hover { background: var(--vv-overlay); }
.vv-stack button[aria-pressed="true"] { background: var(--vv-primary); color: #fff; }
.vv-stack button.on-route::after { content: ''; position: absolute; top: 6px; inset-inline-end: 6px; width: 7px; height: 7px; border-radius: 50%; background: var(--vv-accent); }
.vv-stack .vv-z { font-size: 20px; font-weight: 500; line-height: 1; }
.vv-banner { position: absolute; top: calc(env(safe-area-inset-top, 0px) + 68px); inset-inline-start: 414px; z-index: 2; max-width: calc(100% - 180px);
  padding: 6px 12px; border-radius: 9999px; background: var(--vv-text); color: var(--vv-bg); font-size: 12px; font-weight: 500; }
.vv-banner:empty { display: none; }
/* The street data's credit: shown whenever the streets are, as its licence asks. */
.vv-attr { position: absolute; bottom: 6px; inset-inline-start: 414px; z-index: 2; padding: 2px 8px; border-radius: 9999px; font-size: 11px;
  background: color-mix(in srgb, var(--vv-surface) 80%, transparent); color: var(--vv-muted); text-decoration: none; }
.vv-attr[hidden] { display: none; }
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
dialog.vv-qr .vv-copy { display: flex; gap: 8px; margin-bottom: 14px; }
dialog.vv-qr .vv-copy input { flex: 1; min-width: 0; height: 44px; padding: 0 12px; border: 1px solid var(--vv-line); border-radius: 8px; background: var(--vv-bg); direction: ltr; font-size: 13px; }
dialog.vv-qr .vv-copy .vv-btn { flex: none; display: inline-flex; align-items: center; gap: 8px; }
dialog.vv-qr .vv-social { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin-bottom: 12px; }
dialog.vv-qr .vv-social .vv-btn { display: flex; align-items: center; justify-content: center; padding: 10px 6px; font-size: 14px; text-decoration: none; border-color: var(--vv-line); color: var(--vv-text); }
dialog.vv-qr .vv-url { font-size: 12px; color: var(--vv-muted); word-break: break-all; direction: ltr; margin-bottom: 16px; }

/* < 900px: full-bleed map and a persistent bottom sheet (peek / half / full).
   The panel IS the sheet -- one DOM, two layouts -- so nothing is rendered twice. */
@media (max-width: 899.98px) {
  .vv-panel { position: fixed; top: auto; width: auto; inset-inline: 0; bottom: 0; height: 168px; max-height: calc(100% - env(safe-area-inset-top, 0px) - 40px);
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
  .vv-ctrl { inset-inline-end: 10px; bottom: calc(var(--vv-sheet, 168px) + 12px); }
  .vv-nav { gap: 10px; padding: 0 12px; }
  .vv-nav .vv-lvl { display: none; }
  .vv-brand { max-width: 34%; font-size: 16px; }
  .vv-chips .vv-cat { min-height: 42px; padding: 6px 12px; font-size: 14px; gap: 6px; }
  .vv-x { display: none; }
  .vv-banner { inset-inline-start: 10px; }
  .vv-chips { top: calc(env(safe-area-inset-top, 0px) + 8px); inset-inline: 10px; }
  .vv-attr { bottom: auto; top: calc(env(safe-area-inset-top, 0px) + 62px); inset-inline-start: 10px; }
  .vv-hero { width: calc(100% + 32px); margin-inline: -16px; aspect-ratio: 5 / 2; }
}

/* The 3D hall: a stage over the map, the panel and chips still on top of it. */
.vv-3d { position: absolute; inset: 0; z-index: 1; background: var(--vv-bg); direction: ltr; }
.vv-3d canvas { display: block; width: 100%; height: 100%; touch-action: none; }
.vv-3d .vv-mapmsg { pointer-events: none; }
/* The single-stand preview (?booth=): the stand and nothing else to read or press. */
.vv-solo { background: transparent; }
.vv-solo .vv-panel, .vv-solo .vv-chips, .vv-solo .vv-ctrl, .vv-solo .vv-banner, .vv-solo .vv-strip, .vv-solo .vv-nav { display: none !important; }
.vv-solo .vv { inset: 0; }
@media (max-width: 560px) { .vv-brand { display: none; } }
/* Embedded (the apply form's picker, a CMS page): the host page already names the event. */
.vv-embed .vv-brand { display: none; }

/* Kiosk: a portrait screen read from a step back. No browser chrome is ours to
   hide, so "kiosk" means bigger type, no selection and no stray menus. */
.kiosk { font-size: 18px; user-select: none; -webkit-user-select: none; }
.kiosk .vv-panel { width: 460px; }
.kiosk .vv-chips, .kiosk .vv-banner { inset-inline-start: 484px; }
.kiosk .vv-head h1 { font-size: 24px; }
.kiosk .vv-item { min-height: 64px; }
.kiosk .vv-btn { min-height: 56px; font-size: 18px; }
.kiosk .vv-stack button { min-width: 56px; min-height: 56px; font-size: 15px; }
`;

// The link preview (Open Graph / Twitter card). A shared stand gets its own:
// "Coppice Biotech · Hall 1 · Booth A2", its description and its picture;
// the plain map gets the event's.
function shareMeta(S, title, event, share) {
  const where = share ? [share.hall, S.booth.replace('{n}', share.code || '')].filter(Boolean).join(' · ') : '';
  const t = share ? [share.name, where].filter(Boolean).join(' · ') + (title ? ' — ' + title : '') : [S.title, title].filter(Boolean).join(' · ');
  const d = share ? (share.description || (share.name ? S.shareText.replace('{name}', share.name).replace('{where}', where) : where)) : '';
  const img = (share && share.image) || (/^https:\/\//i.test(event.logo_url || '') ? event.logo_url : '');
  return `<meta property="og:type" content="website" />
<meta property="og:title" content="${esc(t)}" />
${d ? `<meta property="og:description" content="${esc(d)}" /><meta name="description" content="${esc(d)}" />` : ''}
${img ? `<meta property="og:image" content="${esc(img)}" /><meta name="twitter:image" content="${esc(img)}" />` : ''}
<meta name="twitter:card" content="${share && share.wide ? 'summary_large_image' : 'summary'}" />
<meta name="twitter:title" content="${esc(t)}" />`;
}

export function renderVenueViewerHtml({ event, page = null, lang = 'en', from = null, to = null, kiosk = false, embed = false, appLink = null, pick = null, focus = null, pkgUrl = '/api/venue/package', share = null }) {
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
    // 'any' or an event_package_id: the apply widget's stand chooser. The
    // viewer reports the choice to its parent; it never sells anything.
    pick: pick || null,
    // ?booth=<id>: the single-stand preview above the application form. One
    // stand framed, no chrome, nothing to click.
    focus: focus || null,
    // The 3D hall (migration 055), a view mode over the same directory rows.
    can3d: !!event.floorplan_3d,
    // The event's venue package, or its halls on their own (routes/floorplan.js).
    pkgUrl,
    eventId: event.id ?? null, shareTpl, langQ,
    colors: { primary, accent, bg, surface, text },
    glyphs: GLYPHS, rtlPlugin: RTL_PLUGIN, qrLib: QR_LIB,
    S,
  };

  const vars = `:root { --vv-nav: ${focus ? '0px' : '72px'}; --vv-primary: ${primary}; --vv-accent: ${accent}; --vv-bg: ${bg}; --vv-surface: ${surface}; --vv-text: ${text};
  --vv-muted: color-mix(in srgb, ${text} 60%, ${surface}); --vv-line: color-mix(in srgb, ${text} 13%, ${surface});
  --vv-overlay: color-mix(in srgb, ${primary} 6%, ${surface});
  --vv-link: color-mix(in srgb, ${primary} 62%, ${text}); --vv-font: '${font.replace(/'/g, '')}', system-ui, sans-serif; }`;

  const skeleton = '<span class="vv-sk" style="width:40%"></span><span class="vv-sk" style="width:85%"></span><span class="vv-sk" style="width:70%"></span><span class="vv-sk" style="width:78%"></span>';

  return `<!DOCTYPE html>
<html lang="${L}" dir="${dirFor(L)}"${kiosk ? ' class="kiosk"' : ''}>
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
<meta name="theme-color" content="${surface}" />
<title>${share && share.name ? esc(share.name) + ' · ' : ''}${esc(S.title)}${title ? ' · ' + esc(title) : ''}</title>
${shareMeta(S, title, event, share)}
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link rel="preconnect" href="https://cdn.jsdelivr.net" crossorigin />
<link href="${esc(gfUrl)}" rel="stylesheet" />
<link href="${MAPLIBRE}.css" rel="stylesheet" />
<style>${vars}${CSS}</style>
<script defer src="${MAPLIBRE}.js"></script>
${event.floorplan_3d ? `<script type="importmap">
{"imports":{"three":"https://cdn.jsdelivr.net/npm/three@0.161.0/build/three.module.js","three/addons/":"https://cdn.jsdelivr.net/npm/three@0.161.0/examples/jsm/"}}
</script>` : ''}
</head>
<body class="${[focus ? 'vv-solo' : '', embed ? 'vv-embed' : ''].filter(Boolean).join(' ')}"${kiosk ? ' oncontextmenu="return false"' : ''}>
<nav class="vv-nav" id="vv-nav" aria-label="${esc(S.title)}">
  <div class="vv-brand"><bdi>${esc(title || S.title)}</bdi></div>
  <div class="vv-search">
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
    <input id="vv-q" type="search" autocomplete="off" enterkeyhint="search" placeholder="${esc(from ? S.whereTo : S.search)}" aria-label="${esc(S.search)}" disabled />
  </div>
  <div class="vv-lvl" id="vv-lvl"></div>
</nav>
<div class="vv-strip" id="vv-strip" hidden></div>
<div class="vv" id="vv">
  <section class="vv-panel" id="vv-panel" data-snap="peek" data-idle="1" aria-label="${esc(S.title)}">
    <button class="vv-handle" id="vv-handle" type="button" aria-label="${esc(S.resize)}"><span></span></button>
    <button type="button" class="vv-x" data-act="close" aria-label="${esc(S.closePanel)}">×</button>
    <div class="vv-top"><div id="vv-chip"></div></div>
    <div class="vv-body" id="vv-body" aria-live="polite"><p class="vv-empty">${esc(S.loading)}</p>${skeleton}</div>
    <div class="vv-foot" id="vv-foot"></div>
  </section>
  <div class="vv-map-wrap" id="vv-map-wrap">
    <div id="vv-map" role="region" aria-label="${esc(S.title)}"></div>
    <div class="vv-chips" id="vv-chips" role="group"></div>
    <div class="vv-menu" id="vv-menu" hidden></div>
    <div class="vv-banner" id="vv-banner" role="status"></div>
    <div class="vv-ctrl" id="vv-ctrl"></div>
    <a class="vv-attr" id="vv-attr" href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener" hidden>© OpenStreetMap</a>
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
