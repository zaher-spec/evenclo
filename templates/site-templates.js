// templates/site-templates.js
// ────────────────────────────────────────────────────────────────────────────
// Site template registry.
//
// A "site template" is the recipe used to seed a brand-new event's CMS pages
// (event_pages + event_sections). Each template supplies two things:
//
//   1. `theme`  — event-level design tokens (colors + font) written onto the
//                 events row at creation time. These map 1:1 to the columns
//                 primary_color / accent_color / bg_color / surface_color /
//                 text_color / font_family and feed the CSS custom properties
//                 in section-renderer's BASE_CSS.
//
//   2. `seed()` — inserts the Home + Register pages and their ordered sections.
//                 Every section uses a `type` that already exists in
//                 SECTION_RENDERERS / VALID_SECTION_TYPES and a `settings`
//                 blob using the exact schema wrapSectionShell understands
//                 (background / spacing / layout / colors / corners / anims).
//                 That is what keeps every template 100% editable in the
//                 existing visual page builder — nothing here is bespoke HTML.
//
// To add another template later: append an entry to SITE_TEMPLATES with a new
// key, a theme, and a seed() function. No other file needs to change.
// ────────────────────────────────────────────────────────────────────────────

// Small helper: insert an ordered list of sections for a page. Each item is
// { type, content, settings?, override_css? }. sort_order is derived from
// array position so templates read top-to-bottom like the rendered page.
async function insertSections(client, pageId, sections) {
  for (let i = 0; i < sections.length; i++) {
    const s = sections[i];
    await client.query(
      `INSERT INTO event_sections
         (page_id, type, sort_order, content, settings, override_css)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        pageId,
        s.type,
        i,
        JSON.stringify(s.content || {}),
        JSON.stringify(s.settings || {}),
        s.override_css || null,
      ]
    );
  }
}

async function createPage(client, eventId, { slug, title, isHome, sortOrder }) {
  const { rows } = await client.query(
    `INSERT INTO event_pages (event_id, slug, title, is_homepage, sort_order)
     VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [eventId, slug, title, !!isHome, sortOrder]
  );
  return rows[0].id;
}

// ════════════════════════════════════════════════════════════════════════════
//  TEMPLATE 1 — "classic"  (the original auto-generated template)
//  Behaviour preserved exactly as it was in section-renderer.seedDefaultTemplate
//  so existing events and expectations are unaffected.
// ════════════════════════════════════════════════════════════════════════════

const classicTemplate = {
  key: 'classic',
  name: 'Classic',
  tagline: 'The dependable all-rounder. Clean, dark, and ready for any event.',
  // These match the historical hardcoded defaults in routes/tenant.js.
  theme: {
    primary_color: '#6c47ff',
    accent_color: '#ffa345',
    bg_color: '#0f0a1a',
    surface_color: '#1a1030',
    text_color: '#ffffff',
    font_family: 'Inter',
  },
  async seed(client, eventId) {
    const homeId = await createPage(client, eventId, {
      slug: '', title: 'Home', isHome: true, sortOrder: 0,
    });
    await insertSections(client, homeId, [
      { type: 'navbar',           content: { cta_button_label: 'Register Now', cta_button_url: '/register', nav_links: [] } },
      { type: 'hero',             content: { title: '', subtitle: '', cta_label: 'Register Now', cta_url: '/register', cta2_label: 'View Schedule', cta2_url: '#schedule', badge_text: 'Join us' }, settings: { anims: A.hero } },
      { type: 'countdown',        content: { label: 'Event starts in', live_label: 'The event is live!' }, settings: { anims: { item: { preset: 'fade-up', duration: 600, stagger: 80 } } } },
      { type: 'about_event',      content: { heading: 'Why Attend?', highlights: [] }, settings: { anims: A.center } },
      { type: 'speakers',         content: { heading: 'Speakers', people: [], source: 'live' }, settings: { anims: A.headGrid } },
      { type: 'schedule_agenda',  content: { heading: 'Schedule', days: [], source: 'live' }, settings: { anims: A.headSlide } },
      { type: 'pricing_tickets',  content: { heading: 'Tickets & Pricing', tiers: [] }, settings: { anims: A.headGrid } },
      { type: 'sponsors',         content: { heading: 'Our Sponsors', tiers: [] }, settings: { anims: A.headGrid } },
      { type: 'testimonials',     content: { heading: 'What Attendees Say', items: [] }, settings: { anims: A.headGrid } },
      { type: 'venue_location',   content: { heading: 'Event Location' }, settings: { anims: A.headSlide } },
      { type: 'faq_accordion',    content: { heading: 'Frequently Asked Questions', faqs: [] }, settings: { anims: A.headGrid } },
      { type: 'registration_cta', content: { heading: 'Secure Your Spot', cta_label: 'Register Now', cta_url: '/register' }, settings: { anims: A.band } },
      { type: 'footer',           content: { links: [], social_links: [] } },
    ]);

    const regId = await createPage(client, eventId, {
      slug: 'register', title: 'Register', isHome: false, sortOrder: 1,
    });
    await insertSections(client, regId, [
      { type: 'navbar',            content: { nav_links: [] } },
      { type: 'registration_form', content: { heading: 'Register for the Event', success_message: "You're registered! Check your email for your QR ticket." } },
      { type: 'footer',            content: { links: [], social_links: [] } },
    ]);
  },
};

// ════════════════════════════════════════════════════════════════════════════
//  TEMPLATE 2 — "aurora"  (premium "wow-factor" template)
//  A midnight-navy, luminous look: aurora hero, a social-proof stats band,
//  glassy cards, gradient section bands, gold CTAs, and tasteful scroll
//  animations throughout. Built entirely from existing section types +
//  the settings schema, so it stays fully editable in the page builder.
// ════════════════════════════════════════════════════════════════════════════

// Reusable animation presets (keys map to the ANIMATION_SCRIPT groups:
// heading / text / image / button / item).
const A = {
  hero:      { heading: { preset: 'fade-up', duration: 800, delay: 60 },  text: { preset: 'fade-up', duration: 800, delay: 200 }, button: { preset: 'fade-up', duration: 800, delay: 340 } },
  headGrid:  { heading: { preset: 'fade-up', duration: 700 }, item: { preset: 'fade-up', duration: 650, delay: 60, stagger: 110 } },
  headZoom:  { heading: { preset: 'fade-up', duration: 700 }, item: { preset: 'zoom-in', duration: 620, delay: 40, stagger: 90 } },
  headSlide: { heading: { preset: 'fade-up', duration: 700 }, item: { preset: 'slide-end', duration: 650, delay: 40, stagger: 110 } },
  center:    { heading: { preset: 'blur-in', duration: 850 }, text: { preset: 'fade-up', duration: 700, delay: 140 }, item: { preset: 'fade-up', duration: 650, stagger: 100 } },
  band:      { heading: { preset: 'fade-up', duration: 750 }, text: { preset: 'fade-up', duration: 750, delay: 140 }, button: { preset: 'zoom-in', duration: 650, delay: 260 } },
};

// Background helpers
const gradient = (from, to, angle = 165) => ({ type: 'gradient', gradient: { from, to, angle } });
const solid = (color) => ({ type: 'color', color });

// Signature hero styling. Injected as scoped override_css on the hero section
// only (one hero per page). Everything here is additive — the hero still
// renders through renderHero, so all inline-editable fields and the section's
// visual controls keep working; a client can tweak or clear this in the code
// panel. Uses the aurora theme's own colors so it stays on-brand.
const AURORA_HERO_CSS = [
  '.evc-hero{background:',
  'radial-gradient(120% 80% at 15% 8%, rgba(124,92,255,0.45) 0%, rgba(124,92,255,0) 55%),',
  'radial-gradient(110% 75% at 85% 12%, rgba(224,73,196,0.38) 0%, rgba(224,73,196,0) 52%),',
  'radial-gradient(120% 90% at 50% 100%, rgba(56,189,248,0.30) 0%, rgba(56,189,248,0) 55%),',
  'linear-gradient(180deg, #070a16 0%, #0a0f22 100%);}',
  '.evc-hero-overlay{background:radial-gradient(120% 120% at 50% 0%, rgba(7,10,22,0) 30%, rgba(7,10,22,0.55) 100%);}',
  '.evc-hero::after{content:"";position:absolute;inset:0;z-index:1;pointer-events:none;',
  'background-image:linear-gradient(rgba(255,255,255,0.05) 1px, transparent 1px),linear-gradient(90deg, rgba(255,255,255,0.05) 1px, transparent 1px);',
  'background-size:64px 64px;mask-image:radial-gradient(70% 60% at 50% 40%, #000 0%, transparent 75%);',
  '-webkit-mask-image:radial-gradient(70% 60% at 50% 40%, #000 0%, transparent 75%);opacity:0.5;}',
  '.evc-hero-badge{background:rgba(255,255,255,0.06);border-color:rgba(255,255,255,0.18);color:#e9e2ff;backdrop-filter:blur(6px);}',
  '.evc-hero-title{background:linear-gradient(92deg,#ffffff 0%,#dcccff 46%,#ffdd9b 100%);-webkit-background-clip:text;background-clip:text;color:transparent;}',
].join('');

const auroraTemplate = {
  key: 'aurora',
  name: 'Aurora',
  tagline: 'A premium, luminous showpiece — the first impression that sells the ticket.',
  theme: {
    primary_color: '#7c5cff', // electric indigo
    accent_color: '#ffce54',  // warm gold (drives the primary CTA + highlights)
    bg_color: '#070a16',      // near-black navy
    surface_color: '#0e1626', // raised panel navy
    text_color: '#f3f5ff',
    font_family: 'Archivo',   // architectural grotesque, full 400–900 range
  },
  async seed(client, eventId) {
    const homeId = await createPage(client, eventId, {
      slug: '', title: 'Home', isHome: true, sortOrder: 0,
    });

    await insertSections(client, homeId, [
      // Transparent glass navbar (styling handled by base CSS + scroll script)
      {
        type: 'navbar',
        content: { cta_button_label: 'Get Tickets', cta_button_url: '/register', nav_links: [
          { label: 'About', page_slug: '#about' },
          { label: 'Speakers', page_slug: '#speakers' },
          { label: 'Schedule', page_slug: '#schedule' },
          { label: 'Tickets', page_slug: '#tickets' },
          { label: 'FAQ', page_slug: '#faq' },
        ] },
      },

      // Full-screen aurora hero
      {
        type: 'hero',
        content: {
          title: '', subtitle: 'An unforgettable experience is coming. Reserve your place before the doors open.',
          badge_text: 'Registration Open',
          cta_label: 'Get Tickets', cta_url: '/register',
          cta2_label: 'Explore Schedule', cta2_url: '#schedule',
        },
        settings: { anims: A.hero },
        override_css: AURORA_HERO_CSS,
      },

      // Social-proof stats band right under the hero — instant credibility.
      {
        type: 'stats_social_proof',
        content: { stats: [
          { value: '2,000+', label: 'Attendees' },
          { value: '60+',    label: 'Speakers' },
          { value: '3',      label: 'Days' },
          { value: '25+',    label: 'Countries' },
        ] },
        settings: {
          background: gradient('#0e1626', '#070a16', 180),
          spacing: { paddingTop: 'md', paddingBottom: 'md' },
          corners: 'round',
          anims: { item: { preset: 'zoom-in', duration: 600, stagger: 90 } },
        },
      },

      // About — centered editorial intro with highlight pillars
      {
        type: 'about_event',
        content: {
          label: 'About the Event', heading: 'Where the industry comes together',
          highlights: [
            { icon: '✦', title: 'World-class speakers', description: 'Learn from the people shaping what comes next.' },
            { icon: '◈', title: 'Real connections', description: 'Curated networking with peers who move your field forward.' },
            { icon: '➤', title: 'Hands-on sessions', description: 'Practical workshops you can act on the very next day.' },
          ],
        },
        settings: { layout: { align: 'center', width: 'normal' }, spacing: { paddingTop: 'lg', paddingBottom: 'lg' }, anims: A.center },
      },

      // Countdown — gradient band with a glow
      {
        type: 'countdown',
        content: { label: 'The experience begins in', live_label: "We're live — welcome!" },
        settings: {
          background: gradient('#141a3a', '#0a0f24', 160),
          spacing: { paddingTop: 'lg', paddingBottom: 'lg' },
          anims: { item: { preset: 'fade-up', duration: 600, stagger: 80 } },
        },
      },

      // Speakers — glassy cards, staggered reveal
      {
        type: 'speakers',
        content: { label: 'Meet the Speakers', heading: 'The lineup', people: [], source: 'live' },
        settings: { corners: 'round', spacing: { paddingTop: 'lg', paddingBottom: 'lg' }, anims: A.headGrid },
      },

      // Schedule — on a raised surface so it reads as a distinct "program" block
      {
        type: 'schedule_agenda',
        content: { label: 'Program', heading: 'Schedule & agenda', days: [], source: 'live' },
        settings: { background: solid('#0b1120'), spacing: { paddingTop: 'lg', paddingBottom: 'lg' }, anims: A.headSlide },
      },

      // Gallery — visual proof, zoom-in tiles
      {
        type: 'gallery',
        content: { label: 'Gallery', heading: 'Moments from the room', images: [] },
        settings: { corners: 'round', spacing: { paddingTop: 'lg', paddingBottom: 'lg' }, anims: A.headZoom },
      },

      // Pricing — glass tickets on a subtle gradient
      {
        type: 'pricing_tickets',
        content: {
          label: 'Registration', heading: 'Choose your pass', subtitle: 'Early pricing ends soon — lock in your seat today.',
          tiers: [],
        },
        settings: { background: gradient('#0e1626', '#070a16', 200), corners: 'round', spacing: { paddingTop: 'lg', paddingBottom: 'lg' }, anims: A.headGrid },
      },

      // Testimonials
      {
        type: 'testimonials',
        content: { label: 'What Attendees Say', heading: 'Loved by the community', items: [] },
        settings: { background: solid('#0b1120'), corners: 'round', spacing: { paddingTop: 'lg', paddingBottom: 'lg' }, anims: A.headGrid },
      },

      // Sponsors
      {
        type: 'sponsors',
        content: { label: 'Supported By', heading: 'Our partners', tiers: [] },
        settings: { spacing: { paddingTop: 'lg', paddingBottom: 'lg' }, anims: A.headGrid },
      },

      // Venue
      {
        type: 'venue_location',
        content: { label: 'Location', heading: 'Where it happens' },
        settings: { spacing: { paddingTop: 'lg', paddingBottom: 'lg' }, anims: A.headSlide },
      },

      // FAQ — on a surface panel
      {
        type: 'faq_accordion',
        content: { label: 'FAQ', heading: 'Good to know', faqs: [] },
        settings: { background: solid('#0b1120'), spacing: { paddingTop: 'lg', paddingBottom: 'lg' }, anims: A.headGrid },
      },

      // Signature closing CTA — bold gradient band, gold button, white text
      {
        type: 'registration_cta',
        content: {
          heading: "Don't miss out — seats are limited",
          subtitle: 'Join thousands of attendees. Register in under a minute.',
          cta_label: 'Get Your Ticket', cta_url: '/register',
          trust_signals: ['Instant confirmation', 'QR ticket by email', 'Free cancellation'],
        },
        settings: {
          background: gradient('#6d4bff', '#c026d3', 135),
          colors: { text: '#ffffff', muted: 'rgba(255,255,255,0.85)' },
          spacing: { paddingTop: 'xl', paddingBottom: 'xl' },
          anims: A.band,
        },
      },

      { type: 'footer', content: { tagline: 'See you there.', links: [], social_links: [] } },
    ]);

    // Register page — branded, with the aurora hero-lite feel via a gradient
    // band behind the form.
    const regId = await createPage(client, eventId, {
      slug: 'register', title: 'Register', isHome: false, sortOrder: 1,
    });
    await insertSections(client, regId, [
      { type: 'navbar', content: { cta_button_label: 'Get Tickets', cta_button_url: '/register', nav_links: [] } },
      {
        type: 'registration_form',
        content: { heading: 'Reserve your spot', success_message: "You're in! Check your email for your QR ticket." },
        settings: {
          background: gradient('#0e1626', '#070a16', 180),
          spacing: { paddingTop: 'xl', paddingBottom: 'xl' },
          anims: { heading: { preset: 'fade-up', duration: 700 }, text: { preset: 'fade-up', duration: 700, delay: 120 } },
        },
      },
      { type: 'footer', content: { tagline: 'See you there.', links: [], social_links: [] } },
    ]);
  },
};

// ════════════════════════════════════════════════════════════════════════════
//  TEMPLATE 3 — "vivid"  (light, youthful, energetic, media-first)
//  A bright near-white canvas with playful pastel gradient bands, punchy pink +
//  sunny-amber accents, rounded Poppins type, floaty hero blobs, and media
//  front-and-centre (video-ready hero, a large gallery seeded with colourful
//  placeholders, an image-forward About, photo speaker/testimonial cards).
//  Built from existing section types + the settings schema, so it stays fully
//  editable in the page builder like the others.
// ════════════════════════════════════════════════════════════════════════════

// Compact, self-contained gradient placeholder image (SVG data-URI). Used to
// seed the gallery/About so the media-first layout looks alive out of the box
// and clearly signals "swap in your own photos/video". Renders offline.
function phSvg(c1, c2, label = '') {
  const svg =
    `<svg xmlns='http://www.w3.org/2000/svg' width='600' height='600'>` +
    `<defs><linearGradient id='g' x1='0' y1='0' x2='1' y2='1'>` +
    `<stop offset='0' stop-color='${c1}'/><stop offset='1' stop-color='${c2}'/></linearGradient></defs>` +
    `<rect width='600' height='600' fill='url(#g)'/>` +
    (label
      ? `<text x='50%' y='52%' font-family='Poppins,Arial,sans-serif' font-size='40' font-weight='700' fill='rgba(255,255,255,.92)' text-anchor='middle'>${label}</text>`
      : '') +
    `</svg>`;
  return 'data:image/svg+xml;utf8,' + encodeURIComponent(svg);
}

// Page-wide light polish, injected once via the navbar's override_css (it's the
// first section on every page, so this <style> applies globally). Kept small and
// safe to edit: it fixes the two things a light theme needs on top of the base —
// a readable section kicker colour and soft lifted card shadows.
const VIVID_POLISH_CSS = [
  '.evc-label{color:var(--ev-primary);letter-spacing:.14em;}',
  '.evc-speaker-card,.evc-ticket-card,.evc-testimonial-card,.evc-gallery-item{box-shadow:0 12px 30px rgba(30,27,58,.07);}',
  '.evc-speaker-card:hover,.evc-ticket-card:hover{box-shadow:0 20px 44px rgba(225,29,116,.16);}',
  '.evc-nav-link{font-weight:600;}',
  '.evc-hero-cta,.evc-btn-primary{font-weight:700;}',
].join('');

// Signature light hero: soft multi-colour wash, floaty blurred blobs, a
// gradient-clipped wordmark, and a light scrim (replacing the base dark hero
// overlay). Scoped to the one hero on the page; additive, so all hero content
// stays inline-editable.
const VIVID_HERO_CSS = [
  '.evc-hero{background:',
  'radial-gradient(70% 60% at 12% 8%, #ffe1ec 0%, rgba(255,225,236,0) 60%),',
  'radial-gradient(64% 60% at 88% 6%, #e9e2ff 0%, rgba(233,226,255,0) 60%),',
  'radial-gradient(82% 82% at 50% 110%, #d7f0ff 0%, rgba(215,240,255,0) 60%),',
  'linear-gradient(180deg,#fffdfc 0%,#fff6fa 100%);}',
  '.evc-hero::after{content:"";position:absolute;inset:0;z-index:1;pointer-events:none;filter:blur(4px);',
  'background:',
  'radial-gradient(closest-side, rgba(255,61,129,.18), transparent) 8% 76%/220px 220px no-repeat,',
  'radial-gradient(closest-side, rgba(124,58,237,.15), transparent) 92% 24%/260px 260px no-repeat,',
  'radial-gradient(closest-side, rgba(255,202,58,.22), transparent) 80% 88%/190px 190px no-repeat;}',
  '.evc-hero-overlay{background:radial-gradient(120% 130% at 50% -10%, rgba(255,255,255,0) 45%, rgba(255,255,255,.5) 100%);}',
  '.evc-hero-badge{background:#ffffff;border-color:#ffca3a;color:#b45309;box-shadow:0 8px 20px rgba(124,58,237,.10);}',
  '.evc-hero-title{background:linear-gradient(96deg,#7c3aed 0%,#e11d74 52%,#ff922b 100%);-webkit-background-clip:text;background-clip:text;color:transparent;}',
  '.evc-hero-subtitle{color:#57506f;}',
].join('');

const vividTemplate = {
  key: 'vivid',
  name: 'Vivid',
  tagline: 'Bright, playful and media-first — built for buzz and big turnouts.',
  theme: {
    primary_color: '#e11d74', // vivid raspberry (drives kickers, gradients, accents)
    accent_color: '#ffca3a',  // sunny amber (CTA buttons — dark text on amber pops)
    bg_color: '#fdfbff',      // near-white canvas
    surface_color: '#ffffff', // white cards
    text_color: '#1e1b3a',    // deep indigo ink
    font_family: 'Poppins',   // rounded, friendly, full 400–900 range
  },
  async seed(client, eventId) {
    const homeId = await createPage(client, eventId, {
      slug: '', title: 'Home', isHome: true, sortOrder: 0,
    });

    await insertSections(client, homeId, [
      // Light glass navbar + page-wide polish
      {
        type: 'navbar',
        content: { cta_button_label: 'Grab Tickets', cta_button_url: '/register', nav_links: [
          { label: 'Vibe', page_slug: '#gallery' },
          { label: 'Lineup', page_slug: '#speakers' },
          { label: 'Schedule', page_slug: '#schedule' },
          { label: 'Tickets', page_slug: '#tickets' },
          { label: 'FAQ', page_slug: '#faq' },
        ] },
        override_css: VIVID_POLISH_CSS,
      },

      // Full-screen playful hero (video-ready in the builder)
      {
        type: 'hero',
        content: {
          title: '', subtitle: "Three days of talks, workshops and after-dark fun. Bring your crew — this one's going to be big.",
          badge_text: '2026 Edition · Now Open',
          cta_label: 'Grab Your Spot', cta_url: '/register',
          cta2_label: 'See the Vibe', cta2_url: '#gallery',
        },
        settings: { anims: A.hero },
        override_css: VIVID_HERO_CSS,
      },

      // Energetic stats band on a butter→blush pastel
      {
        type: 'stats_social_proof',
        content: { stats: [
          { value: '5,000+', label: 'Attendees' },
          { value: '80+',    label: 'Sessions' },
          { value: '3',      label: 'Days' },
          { value: '40+',    label: 'Cities' },
        ] },
        settings: {
          background: gradient('#fef3c7', '#ffe4ee', 120),
          spacing: { paddingTop: 'md', paddingBottom: 'md' },
          corners: 'round',
          anims: { item: { preset: 'zoom-in', duration: 560, stagger: 80 } },
        },
      },

      // Gallery high up — media-first. Seeded with colourful placeholders so it
      // looks alive immediately; the client swaps in real photos/clips.
      {
        type: 'gallery',
        content: {
          label: 'The Vibe', heading: 'See what goes down',
          images: [
            { url: phSvg('#ff6fa5', '#7c3aed'), caption: 'Swap in your event photos ✨', span: 'wide' },
            { url: phSvg('#ffca3a', '#ff5c7a') },
            { url: phSvg('#38bdf8', '#7c3aed') },
            { url: phSvg('#ff922b', '#e11d74') },
            { url: phSvg('#22d3ee', '#3b82f6') },
            { url: phSvg('#a855f7', '#ec4899'), span: 'wide' },
          ],
        },
        settings: { corners: 'round', spacing: { paddingTop: 'lg', paddingBottom: 'lg' }, anims: { heading: { preset: 'fade-up', duration: 700 }, item: { preset: 'zoom-in', duration: 560, stagger: 70 } } },
      },

      // Image-forward About — large media panel on the side
      {
        type: 'about_event',
        content: {
          label: 'What to Expect', heading: "It's more than a conference",
          visual_style: 'image',
          background_image_url: phSvg('#7c3aed', '#ff5c7a', 'Add a photo or video'),
          highlights: [
            { icon: '🎤', title: 'Speakers you love', description: 'The people actually shaping the scene.' },
            { icon: '🤝', title: 'Your people', description: 'Meet collaborators, friends and future co-founders.' },
            { icon: '🎉', title: 'After-hours', description: 'Music, food and the good kind of chaos.' },
          ],
        },
        settings: { background: solid('#faf5ff'), spacing: { paddingTop: 'lg', paddingBottom: 'lg' }, anims: { heading: { preset: 'fade-up', duration: 700 }, image: { preset: 'zoom-in', duration: 700, delay: 120 }, item: { preset: 'fade-up', duration: 600, stagger: 100 } } },
      },

      // Speakers — photo cards, bouncy stagger
      {
        type: 'speakers',
        content: { label: 'The Lineup', heading: 'Meet your headliners', people: [], source: 'live' },
        settings: { corners: 'round', spacing: { paddingTop: 'lg', paddingBottom: 'lg' }, anims: A.headGrid },
      },

      // Schedule
      {
        type: 'schedule_agenda',
        content: { label: 'Plan Your Days', heading: 'The schedule', days: [], source: 'live' },
        settings: { background: solid('#ffffff'), spacing: { paddingTop: 'lg', paddingBottom: 'lg' }, anims: A.headSlide },
      },

      // Testimonials on a sky→blush pastel
      {
        type: 'testimonials',
        content: { label: 'The Reviews', heading: 'People kind of love it', items: [] },
        settings: { background: gradient('#e0f2fe', '#fce7f3', 135), corners: 'round', spacing: { paddingTop: 'lg', paddingBottom: 'lg' }, anims: A.headGrid },
      },

      // Pricing on a warm peach pastel
      {
        type: 'pricing_tickets',
        content: { label: 'Tickets', heading: 'Pick your pass', subtitle: 'Early-bird pricing ends soon — grab yours before your friends do.', tiers: [] },
        settings: { background: gradient('#fff7ed', '#fef2f2', 160), corners: 'round', spacing: { paddingTop: 'lg', paddingBottom: 'lg' }, anims: A.headGrid },
      },

      // Sponsors
      {
        type: 'sponsors',
        content: { label: 'Made Possible By', heading: 'Our friends & partners', tiers: [] },
        settings: { spacing: { paddingTop: 'lg', paddingBottom: 'lg' }, anims: A.headGrid },
      },

      // Venue
      {
        type: 'venue_location',
        content: { label: 'The Spot', heading: 'Where the magic happens' },
        settings: { spacing: { paddingTop: 'lg', paddingBottom: 'lg' }, anims: A.headSlide },
      },

      // FAQ on a faint lilac
      {
        type: 'faq_accordion',
        content: { label: 'Questions', heading: 'Good to know', faqs: [] },
        settings: { background: solid('#faf7ff'), spacing: { paddingTop: 'lg', paddingBottom: 'lg' }, anims: A.headGrid },
      },

      // Bold, energetic closing CTA — full-colour band, white text, amber button
      {
        type: 'registration_cta',
        content: {
          heading: "You're going to want to be there",
          subtitle: 'Grab your ticket in under a minute and bring the crew.',
          cta_label: 'Get Your Ticket', cta_url: '/register',
          trust_signals: ['Instant confirmation', 'QR ticket by email', 'Bring-a-friend discounts'],
        },
        settings: {
          background: gradient('#7c3aed', '#ff4d8d', 130),
          colors: { text: '#ffffff', muted: 'rgba(255,255,255,0.88)' },
          spacing: { paddingTop: 'xl', paddingBottom: 'xl' },
          anims: A.band,
        },
      },

      // Deep-ink footer to ground the bright page (light text via settings)
      {
        type: 'footer',
        content: { tagline: 'Catch you there. 🎉', links: [], social_links: [] },
        settings: { background: solid('#1a1730'), colors: { text: '#ffffff', muted: 'rgba(255,255,255,0.6)' } },
      },
    ]);

    // Register page — playful pastel band behind the form
    const regId = await createPage(client, eventId, {
      slug: 'register', title: 'Register', isHome: false, sortOrder: 1,
    });
    await insertSections(client, regId, [
      { type: 'navbar', content: { cta_button_label: 'Grab Tickets', cta_button_url: '/register', nav_links: [] }, override_css: VIVID_POLISH_CSS },
      {
        type: 'registration_form',
        content: { heading: "Let's do this", success_message: "You're in! 🎉 Check your email for your QR ticket." },
        settings: {
          background: gradient('#ede9fe', '#ffe4ee', 150),
          spacing: { paddingTop: 'xl', paddingBottom: 'xl' },
          anims: { heading: { preset: 'fade-up', duration: 700 }, text: { preset: 'fade-up', duration: 700, delay: 120 } },
        },
      },
      { type: 'footer', content: { tagline: 'Catch you there. 🎉', links: [], social_links: [] }, settings: { background: solid('#1a1730'), colors: { text: '#ffffff', muted: 'rgba(255,255,255,0.6)' } } },
    ]);
  },
};

// ════════════════════════════════════════════════════════════════════════════
//  TEMPLATE 4 — "atelier"  (a fundamentally different LAYOUT, not just a reskin)
//  Instead of the usual full-width vertical section stack, this uses the split
//  ("editorial") layout: a sticky, full-height COVER pane on the left (inverted
//  ink-on-paper) and a scrolling, restrained editorial column on the right.
//  It's driven by the new `cover` section type + the split branch in
//  renderPageHtml — every other section in the right column is still a standard,
//  individually-editable section. Warm paper palette, deep-rust accent, and a
//  serif display face (Fraunces) complete the "gallery invitation" concept.
// ════════════════════════════════════════════════════════════════════════════

// muted, editorial-toned placeholder (stone/sepia) for the seeded imagery
const phMuted = (a, b) => phSvg(a, b);

const atelierTemplate = {
  key: 'atelier',
  name: 'Atelier',
  tagline: 'A split-screen editorial layout — a fixed cover beside a quiet, scrolling column.',
  theme: {
    primary_color: '#9c3d2a', // deep rust (eyebrows, index numerals, hairlines)
    accent_color: '#c9863f',  // warm ochre
    bg_color: '#f2ece1',      // warm paper
    surface_color: '#faf6ee', // raised paper panel
    text_color: '#211d1a',    // warm ink (also becomes the cover pane's background)
    font_family: 'Fraunces',  // high-contrast editorial serif (graceful serif fallback)
  },
  async seed(client, eventId) {
    const homeId = await createPage(client, eventId, {
      slug: '', title: 'Home', isHome: true, sortOrder: 0,
    });

    await insertSections(client, homeId, [
      // The sticky cover pane. Its presence is what switches the page into the
      // split layout. Carries the in-page index (there is no navbar here).
      {
        type: 'cover',
        content: {
          eyebrow: 'You are invited',
          title: '', // falls back to the event title
          subtitle: 'An evening of ideas, craft and conversation. A limited gathering — request your place below.',
          cta_label: 'Request Invitation', cta_url: '/register',
          cta2_label: 'View the Programme', cta2_url: '#schedule',
          nav_links: [
            { label: 'About', page_slug: '#about' },
            { label: 'Programme', page_slug: '#schedule' },
            { label: 'Speakers', page_slug: '#speakers' },
            { label: 'Gallery', page_slug: '#gallery' },
            { label: 'Details', page_slug: '#faq' },
          ],
        },
        settings: { anims: { heading: { preset: 'fade-up', duration: 800, delay: 60 }, text: { preset: 'fade-up', duration: 800, delay: 200 } } },
      },

      // Right column — a restrained, whitespace-led editorial flow. Square
      // corners and gentle fade-ups keep it architectural rather than bouncy.
      {
        type: 'about_event',
        content: {
          label: 'Introduction', heading: 'About the evening',
          visual_style: 'image',
          background_image_url: phMuted('#c9b7a1', '#6f5b49'),
          highlights: [
            { icon: '—', title: 'Considered talks', description: 'A handful of speakers, given room to say something real.' },
            { icon: '—', title: 'The right room', description: 'Small by design, so the conversations actually happen.' },
            { icon: '—', title: 'A proper close', description: 'Wine, and time to keep talking once the talks are done.' },
          ],
        },
        settings: { corners: 'square', spacing: { paddingTop: 'lg', paddingBottom: 'lg' }, anims: { heading: { preset: 'fade-up', duration: 700 }, image: { preset: 'fade-up', duration: 700, delay: 120 }, item: { preset: 'fade-up', duration: 600, stagger: 110 } } },
      },
      {
        type: 'speakers',
        content: { label: 'The Voices', heading: 'Speakers', people: [], source: 'live' },
        settings: { background: solid('#faf6ee'), corners: 'square', spacing: { paddingTop: 'lg', paddingBottom: 'lg' }, anims: { heading: { preset: 'fade-up', duration: 700 }, item: { preset: 'fade-up', duration: 600, stagger: 100 } } },
      },
      {
        type: 'schedule_agenda',
        content: { label: 'Programme', heading: 'The evening, hour by hour', days: [], source: 'live' },
        settings: { corners: 'square', spacing: { paddingTop: 'lg', paddingBottom: 'lg' }, anims: { heading: { preset: 'fade-up', duration: 700 }, item: { preset: 'fade-up', duration: 600, stagger: 90 } } },
      },
      {
        type: 'gallery',
        content: {
          label: 'Gallery', heading: 'From previous evenings',
          images: [
            { url: phMuted('#b9a488', '#5f4b3a'), span: 'wide' },
            { url: phMuted('#a8b0a0', '#4a4f45') },
            { url: phMuted('#c2a9a0', '#5c4640') },
            { url: phMuted('#a99f8c', '#585044') },
          ],
        },
        settings: { background: solid('#faf6ee'), corners: 'square', spacing: { paddingTop: 'lg', paddingBottom: 'lg' }, anims: { heading: { preset: 'fade-up', duration: 700 }, item: { preset: 'fade-up', duration: 600, stagger: 80 } } },
      },
      {
        type: 'testimonials',
        content: { label: 'In Their Words', heading: 'From past guests', items: [] },
        settings: { corners: 'square', spacing: { paddingTop: 'lg', paddingBottom: 'lg' }, anims: { heading: { preset: 'fade-up', duration: 700 }, item: { preset: 'fade-up', duration: 600, stagger: 100 } } },
      },
      {
        type: 'faq_accordion',
        content: { label: 'Details', heading: 'Good to know', faqs: [] },
        settings: { background: solid('#faf6ee'), spacing: { paddingTop: 'lg', paddingBottom: 'lg' }, anims: { heading: { preset: 'fade-up', duration: 700 }, item: { preset: 'fade-up', duration: 600, stagger: 80 } } },
      },
      {
        type: 'registration_cta',
        content: {
          heading: 'Request your invitation',
          subtitle: 'Places are limited. Leave your details and we will be in touch.',
          cta_label: 'Request Invitation', cta_url: '/register',
          trust_signals: ['A considered guest list', 'Confirmation by email'],
        },
        settings: { corners: 'square', spacing: { paddingTop: 'xl', paddingBottom: 'xl' }, anims: { heading: { preset: 'fade-up', duration: 700 }, text: { preset: 'fade-up', duration: 700, delay: 120 }, button: { preset: 'fade-up', duration: 700, delay: 240 } } },
      },
      // Ink footer to bookend the ink cover.
      {
        type: 'footer',
        content: { tagline: 'By invitation.', links: [], social_links: [] },
        settings: { background: solid('#211d1a'), colors: { text: '#f2ece1', muted: 'rgba(242,236,225,0.6)' } },
      },
    ]);

    // Register page — same split concept: a compact cover beside the form.
    const regId = await createPage(client, eventId, {
      slug: 'register', title: 'Register', isHome: false, sortOrder: 1,
    });
    await insertSections(client, regId, [
      {
        type: 'cover',
        content: {
          eyebrow: 'Registration',
          title: 'Request an invitation',
          subtitle: 'A few details and you are done. We review requests personally and reply by email.',
          cta2_label: '← Back to the invitation', cta2_url: '/',
          nav_links: [],
        },
      },
      {
        type: 'registration_form',
        content: { heading: 'Your details', success_message: 'Thank you — your request is in. Watch your inbox for confirmation.' },
        settings: { spacing: { paddingTop: 'xl', paddingBottom: 'xl' } },
      },
      {
        type: 'footer',
        content: { tagline: 'By invitation.', links: [], social_links: [] },
        settings: { background: solid('#211d1a'), colors: { text: '#f2ece1', muted: 'rgba(242,236,225,0.6)' } },
      },
    ]);
  },
};

// ════════════════════════════════════════════════════════════════════════════
//  TEMPLATE 5 — "prism"  (interactive low-poly WebGL hero)
//  A dark, tactile hero: a drifting cluster of flat-shaded low-poly shapes you
//  can drag to orbit, that parallax to your cursor, catch a cursor-tracking
//  light, highlight on hover, and scatter on tap. Below it, the standard section
//  stack. The heavy lifting is the `webgl_hero` section type + WEBGL_HERO_SCRIPT;
//  three.js is lazy-loaded with a graceful gradient fallback.
// ════════════════════════════════════════════════════════════════════════════

const prismTemplate = {
  key: 'prism',
  name: 'Prism',
  tagline: 'An interactive low-poly 3D hero visitors can drag, spin and scatter.',
  theme: {
    primary_color: '#22d3ee', // cyan (facets + accents)
    accent_color: '#a3e635',  // lime (CTA buttons)
    bg_color: '#0b0f14',      // near-black slate
    surface_color: '#141b24',
    text_color: '#eef4f8',
    font_family: 'Exo 2',     // techy geometric, full 400–900 range
  },
  async seed(client, eventId) {
    const homeId = await createPage(client, eventId, {
      slug: '', title: 'Home', isHome: true, sortOrder: 0,
    });

    await insertSections(client, homeId, [
      {
        type: 'navbar',
        content: { cta_button_label: 'Register', cta_button_url: '/register', nav_links: [
          { label: 'About', page_slug: '#about' },
          { label: 'Speakers', page_slug: '#speakers' },
          { label: 'Schedule', page_slug: '#schedule' },
          { label: 'Tickets', page_slug: '#tickets' },
          { label: 'FAQ', page_slug: '#faq' },
        ] },
      },
      // The interactive 3D hero. Colors default to the theme (cyan/lime/violet);
      // density controls how many shapes spawn (auto-reduced on mobile).
      {
        type: 'webgl_hero',
        content: {
          badge_text: 'Interactive',
          title: '',
          subtitle: 'Grab it. Spin it. Give it a shake. Then come experience the real thing.',
          cta_label: 'Register', cta_url: '/register',
          cta2_label: 'Explore', cta2_url: '#about',
          hint: 'Drag to orbit · tap to shake',
          preset: 'cluster',
          density: 'medium',
          color3: '#c084fc',
        },
        settings: { anims: { heading: { preset: 'fade-up', duration: 800, delay: 120 }, text: { preset: 'fade-up', duration: 800, delay: 260 }, button: { preset: 'fade-up', duration: 800, delay: 400 } } },
      },
      {
        type: 'stats_social_proof',
        content: { stats: [
          { value: '3,000+', label: 'Attendees' },
          { value: '70+',    label: 'Speakers' },
          { value: '3',      label: 'Days' },
          { value: '30+',    label: 'Countries' },
        ] },
        settings: { background: gradient('#141b24', '#0b0f14', 180), spacing: { paddingTop: 'md', paddingBottom: 'md' }, corners: 'round', anims: { item: { preset: 'zoom-in', duration: 560, stagger: 80 } } },
      },
      { type: 'about_event',     content: { label: 'About', heading: 'Why attend', highlights: [] }, settings: { spacing: { paddingTop: 'lg', paddingBottom: 'lg' }, anims: A.center } },
      { type: 'speakers',        content: { label: 'The Lineup', heading: 'Speakers', people: [], source: 'live' }, settings: { corners: 'round', spacing: { paddingTop: 'lg', paddingBottom: 'lg' }, anims: A.headGrid } },
      { type: 'schedule_agenda', content: { label: 'Programme', heading: 'Schedule', days: [], source: 'live' }, settings: { background: solid('#0d131b'), spacing: { paddingTop: 'lg', paddingBottom: 'lg' }, anims: A.headSlide } },
      { type: 'gallery',         content: { label: 'Gallery', heading: 'Highlights', images: [] }, settings: { corners: 'round', spacing: { paddingTop: 'lg', paddingBottom: 'lg' }, anims: A.headZoom } },
      { type: 'pricing_tickets', content: { label: 'Tickets', heading: 'Passes', subtitle: 'Early pricing ends soon.', tiers: [] }, settings: { background: gradient('#141b24', '#0b0f14', 200), corners: 'round', spacing: { paddingTop: 'lg', paddingBottom: 'lg' }, anims: A.headGrid } },
      { type: 'testimonials',    content: { label: 'Reviews', heading: 'What attendees say', items: [] }, settings: { background: solid('#0d131b'), corners: 'round', spacing: { paddingTop: 'lg', paddingBottom: 'lg' }, anims: A.headGrid } },
      { type: 'sponsors',        content: { label: 'Partners', heading: 'Our sponsors', tiers: [] }, settings: { spacing: { paddingTop: 'lg', paddingBottom: 'lg' }, anims: A.headGrid } },
      { type: 'venue_location',  content: { label: 'Location', heading: 'Where it happens' }, settings: { spacing: { paddingTop: 'lg', paddingBottom: 'lg' }, anims: A.headSlide } },
      { type: 'faq_accordion',   content: { label: 'FAQ', heading: 'Good to know', faqs: [] }, settings: { background: solid('#0d131b'), spacing: { paddingTop: 'lg', paddingBottom: 'lg' }, anims: A.headGrid } },
      {
        type: 'registration_cta',
        content: { heading: 'Come see it in person', subtitle: 'Register in under a minute.', cta_label: 'Register', cta_url: '/register', trust_signals: ['Instant confirmation', 'QR ticket by email'] },
        settings: { background: gradient('#0e7490', '#4d7c0f', 130), colors: { text: '#ffffff', muted: 'rgba(255,255,255,0.85)' }, spacing: { paddingTop: 'xl', paddingBottom: 'xl' }, anims: A.band },
      },
      { type: 'footer', content: { links: [], social_links: [] } },
    ]);

    const regId = await createPage(client, eventId, {
      slug: 'register', title: 'Register', isHome: false, sortOrder: 1,
    });
    await insertSections(client, regId, [
      { type: 'navbar', content: { cta_button_label: 'Register', cta_button_url: '/register', nav_links: [] } },
      { type: 'registration_form', content: { heading: 'Register', success_message: "You're registered! Check your email for your QR ticket." }, settings: { background: gradient('#141b24', '#0b0f14', 180), spacing: { paddingTop: 'xl', paddingBottom: 'xl' } } },
      { type: 'footer', content: { links: [], social_links: [] } },
    ]);
  },
};

// ════════════════════════════════════════════════════════════════════════════
//  TEMPLATE 6 — "meridian"  (editorial conference: alternating ink/paper bands)
//  A midnight hero under a starfield and concentric horizon rings, then the page
//  alternates ink-dark and paper-light bands the way a printed programme does.
//  The alternation is pure section settings — colors.bg/colors.surface flip the
//  card colours per band — so every band stays a normal, editable section.
//  Syne for display and IBM Plex Mono for the kickers are pulled in by the
//  polish CSS; the theme font stays a full 400–900 family so the base @import
//  never 404s.
// ════════════════════════════════════════════════════════════════════════════

// Paper band: an inverted light section inside a dark theme. Cards go white,
// hairlines re-derive from the ink text (see wrapSectionShell).
const paper = (extra = {}) => ({
  background: solid('#f3f0fa'),
  colors: { text: '#160f35', muted: '#4a4270', bg: '#f3f0fa', surface: '#ffffff' },
  spacing: { paddingTop: 'lg', paddingBottom: 'lg' },
  ...extra,
});
const ink = (extra = {}) => ({ spacing: { paddingTop: 'lg', paddingBottom: 'lg' }, ...extra });

// Page-wide polish, injected once through the navbar's override_css (first
// section on every page). Two typefaces and the micro-typography that carries
// this look: mono kickers, an uppercase display hero, and a stats band ruled
// with hairlines instead of gaps.
const MERIDIAN_POLISH_CSS = [
  "@import url('https://fonts.googleapis.com/css2?family=Syne:wght@600;700;800&family=IBM+Plex+Mono:wght@400;500&display=swap');",
  "h1,h2,h3,h4,.evc-hero-title,.evc-stat-value,.evc-cd-val,.evc-ticket-price,.evc-ticket-amount",
  "{font-family:'Syne',var(--ev-font);letter-spacing:-.03em;}",
  // Syne has no Arabic; the translated page falls back to the theme face.
  ':lang(ar) h1,:lang(ar) h2,:lang(ar) h3,:lang(ar) h4{font-family:var(--ev-font);}',
  '.evc-label,.evc-stat-label,.evc-cd-lbl,.evc-countdown-label,.evc-gallery-caption,',
  '.evc-session-time,.evc-session-track,.evc-sponsor-tier-name,.evc-ticket-period,',
  '.evc-trust-signal,.evc-hero-badge,.evc-footer-bottom',
  "{font-family:'IBM Plex Mono',ui-monospace,monospace;letter-spacing:.14em;text-transform:uppercase;}",
  '.evc-label{font-size:.6875rem;font-weight:500;color:var(--ev-text-muted);}',
  '.evc-hero-badge{background:transparent;font-size:.6875rem;font-weight:500;}',
  // Ruled stats band — 1px of border showing between cells, no gaps.
  '.evc-stats-grid{gap:1px;background:var(--ev-border);border-block:1px solid var(--ev-border);text-align:start;}',
  '.evc-stat{background:var(--ev-surface);padding:28px 22px;}',
  '.evc-stat-label{margin-top:10px;}',
].join('');

// Signature hero: night gradient, a masked starfield, a magenta ground glow and
// the concentric horizon rings. All additive and colour-derived from the theme,
// so the organizer's colour picker still reaches it.
const MERIDIAN_HERO_CSS = [
  '.evc-hero{background:',
  'radial-gradient(76% 60% at 50% 118%, color-mix(in srgb, var(--ev-primary) 46%, transparent) 0%, transparent 62%),',
  'linear-gradient(178deg, var(--ev-bg) 0%, color-mix(in srgb, var(--ev-bg) 62%, var(--ev-primary)) 100%);}',
  '.evc-hero::before{content:"";position:absolute;inset:0;z-index:1;pointer-events:none;opacity:.42;',
  'background-image:radial-gradient(rgba(255,255,255,.5) 1px, transparent 1px);background-size:44px 44px;',
  'mask-image:linear-gradient(to bottom, rgba(0,0,0,1), transparent 58%);',
  '-webkit-mask-image:linear-gradient(to bottom, rgba(0,0,0,1), transparent 58%);}',
  '.evc-hero::after{content:"";position:absolute;left:50%;bottom:-30vw;width:104vw;height:104vw;',
  'transform:translateX(-50%);border-radius:50%;z-index:1;pointer-events:none;',
  'background:repeating-radial-gradient(circle at 50% 50%, transparent 0 62px,',
  'color-mix(in srgb, var(--ev-accent) 24%, transparent) 62px 63px);',
  'mask-image:linear-gradient(to top, rgba(0,0,0,1) 10%, transparent 62%);',
  '-webkit-mask-image:linear-gradient(to top, rgba(0,0,0,1) 10%, transparent 62%);}',
  '.evc-hero-overlay{background:linear-gradient(180deg, transparent 45%, color-mix(in srgb, var(--ev-bg) 88%, transparent) 100%);}',
  '.evc-hero-title{text-transform:uppercase;font-weight:800;letter-spacing:-.045em;line-height:.9;}',
].join('');

const meridianTemplate = {
  key: 'meridian',
  name: 'Meridian',
  tagline: 'An editorial conference site — midnight hero, then ink and paper bands.',
  theme: {
    primary_color: '#e8447e', // magenta (hero glow, timeline, highlights)
    accent_color: '#ffc24b',  // solar (CTA buttons, rings, kickers)
    bg_color: '#0a0e2e',      // night
    surface_color: '#0d1236', // raised night panel
    text_color: '#f3f0fa',    // paper
    font_family: 'Chivo',     // grotesque with the full 400–900 range
  },
  async seed(client, eventId) {
    const homeId = await createPage(client, eventId, {
      slug: '', title: 'Home', isHome: true, sortOrder: 0,
    });

    await insertSections(client, homeId, [
      {
        type: 'navbar',
        content: { cta_button_label: 'Get Tickets', cta_button_url: '/register', nav_links: [
          { label: 'About', page_slug: '#about' },
          { label: 'Speakers', page_slug: '#speakers' },
          { label: 'Schedule', page_slug: '#schedule' },
          { label: 'Tickets', page_slug: '#tickets' },
          { label: 'Venue', page_slug: '#venue' },
          { label: 'FAQ', page_slug: '#faq' },
        ] },
        override_css: MERIDIAN_POLISH_CSS,
      },
      {
        type: 'hero',
        content: {
          title: '', badge_text: 'Registration open',
          subtitle: 'Three days of talks, workshops and the conversations that happen between them.',
          cta_label: 'Get your ticket', cta_url: '/register',
          cta2_label: 'See the programme', cta2_url: '#schedule',
        },
        settings: { anims: A.hero },
        override_css: MERIDIAN_HERO_CSS,
      },
      {
        type: 'countdown',
        content: { label: 'Doors open in', live_label: 'We are live — welcome.' },
        settings: { background: solid('#0d1236'), spacing: { paddingTop: 'md', paddingBottom: 'md' },
          anims: { item: { preset: 'fade-up', duration: 600, stagger: 80 } } },
      },
      {
        type: 'stats_social_proof',
        content: { stats: [
          { value: '3,000', label: 'Attendees' },
          { value: '120',   label: 'Talks' },
          { value: '64',    label: 'Exhibitors' },
          { value: '22',    label: 'Countries' },
        ] },
        settings: { background: solid('#0d1236'), spacing: { paddingTop: 'none', paddingBottom: 'md' },
          anims: { item: { preset: 'fade-up', duration: 560, stagger: 70 } } },
      },

      // ── paper band ──
      {
        type: 'about_event',
        content: {
          label: 'About the event', heading: 'For the people who ship, not the people who sell.',
          highlights: [
            { icon: '01', title: 'No pay-to-speak', description: 'Sponsors get booths and workshops. The main stage is earned through review.' },
            { icon: '02', title: 'Cases, not overviews', description: 'Every speaker brings one shipped thing: what it cost and what the numbers did.' },
            { icon: '03', title: 'Hallways are the programme', description: 'Long lunches, a quiet room, and matchmaking with people on your exact problem.' },
          ],
        },
        settings: paper({ anims: A.center }),
      },
      { type: 'speakers',        content: { label: 'The lineup', heading: 'Speakers', people: [], source: 'live' }, settings: ink({ corners: 'soft', anims: A.headGrid }) },
      { type: 'schedule_agenda', content: { label: 'Programme', heading: 'The days, hour by hour', days: [], source: 'live' }, settings: paper({ corners: 'soft', anims: A.headSlide }) },
      {
        type: 'gallery',
        content: {
          label: 'Gallery', heading: 'Last edition, in four frames',
          images: [
            { url: phSvg('#140d3a', '#2a1e63'), span: 'wide', caption: 'Main stage, opening keynote' },
            { url: phSvg('#101a44', '#6ee7c8'), caption: 'The expo floor' },
            { url: phSvg('#2a1450', '#e8447e'), caption: 'Workshop hall' },
            { url: phSvg('#0e1338', '#ffc24b'), caption: 'The hallway track' },
          ],
        },
        settings: ink({ corners: 'soft', anims: A.headZoom }),
      },
      {
        type: 'pricing_tickets',
        content: { label: 'Tickets', heading: 'Every pass covers all days', subtitle: 'Early pricing ends when the allocation runs out — whichever comes first.', tiers: [] },
        settings: paper({ corners: 'soft', anims: A.headGrid }),
      },
      { type: 'testimonials', content: { label: 'From last year', heading: 'What the room said', items: [] }, settings: ink({ background: solid('#0d1236'), corners: 'soft', anims: A.headGrid }) },
      { type: 'sponsors',     content: { label: 'Partners', heading: 'Backed by teams who hire from this room', tiers: [] }, settings: ink({ anims: A.headGrid }) },
      { type: 'venue_location', content: { label: 'Venue', heading: 'Where it happens' }, settings: paper({ corners: 'soft', anims: A.headSlide }) },
      { type: 'faq_accordion',  content: { label: 'FAQ', heading: 'Before you ask', faqs: [] }, settings: ink({ anims: A.headGrid }) },
      {
        type: 'registration_cta',
        content: {
          heading: 'Seats are limited. Then the price goes up.',
          subtitle: 'Register in under a minute and get your QR ticket by email.',
          cta_label: 'Get your ticket', cta_url: '/register',
          trust_signals: ['Instant confirmation', 'Free transfer to a colleague'],
        },
        settings: {
          background: gradient('#2a1e63', '#8a2a55', 120),
          colors: { text: '#f3f0fa', muted: 'rgba(243,240,250,0.82)' },
          spacing: { paddingTop: 'xl', paddingBottom: 'xl' },
          anims: A.band,
        },
      },
      { type: 'footer', content: { tagline: 'See you there.', links: [], social_links: [] }, settings: { background: solid('#080b24') } },
    ]);

    const regId = await createPage(client, eventId, {
      slug: 'register', title: 'Register', isHome: false, sortOrder: 1,
    });
    await insertSections(client, regId, [
      {
        type: 'navbar',
        content: { cta_button_label: 'Get Tickets', cta_button_url: '/register', nav_links: [] },
        override_css: MERIDIAN_POLISH_CSS,
      },
      {
        type: 'registration_form',
        content: { heading: 'Register', success_message: "You're in. Check your email for your QR ticket." },
        settings: { background: gradient('#0d1236', '#0a0e2e', 178), spacing: { paddingTop: 'xl', paddingBottom: 'xl' } },
      },
      { type: 'footer', content: { tagline: 'See you there.', links: [], social_links: [] }, settings: { background: solid('#080b24') } },
    ]);
  },
};

// ════════════════════════════════════════════════════════════════════════════
//  Registry + lookup
// ════════════════════════════════════════════════════════════════════════════

export const SITE_TEMPLATES = {
  [classicTemplate.key]: classicTemplate,
  [auroraTemplate.key]: auroraTemplate,
  [vividTemplate.key]: vividTemplate,
  [atelierTemplate.key]: atelierTemplate,
  [prismTemplate.key]: prismTemplate,
  [meridianTemplate.key]: meridianTemplate,
};

export const DEFAULT_TEMPLATE_KEY = 'classic';

// Public, safe-to-serve metadata (no seed functions) — handy if you later want
// to drive the picker from an API instead of hardcoding it in the dashboard.
export const TEMPLATE_LIST = Object.values(SITE_TEMPLATES).map(t => ({
  key: t.key, name: t.name, tagline: t.tagline, theme: t.theme,
}));

export function getTemplate(key) {
  return SITE_TEMPLATES[key] || SITE_TEMPLATES[DEFAULT_TEMPLATE_KEY];
}

export function isValidTemplateKey(key) {
  return typeof key === 'string' && Object.prototype.hasOwnProperty.call(SITE_TEMPLATES, key);
}
