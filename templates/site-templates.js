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
        settings: {
          // The luminous wash is three glow layers and a faint grid, all keyed
          // to the theme's own colours; the wordmark is the gradient type fill.
          background: gradient('#070a16', '#0a0f22', 180),
          decor: [
            { type: 'glow', at: 'top-start', color: 'primary', strength: 0.45, size: '70vw' },
            { type: 'glow', at: 'top-end',   color: 'accent',  strength: 0.30, size: '62vw' },
            { type: 'glow', at: 'bottom',    color: 'primary', strength: 0.28, size: '80vw' },
            { type: 'grid', size: 64, color: 'text', opacity: 0.05, fade: 'bottom' },
          ],
          chip: { style: 'soft', case: 'upper', tracking: 0.08 },
          type: { heading: { font: 'display', fill: 'gradient', tracking: -0.02 } },
          anims: A.hero,
        },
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
        settings: {
          // Pastel wash + floaty blobs, as decor rather than a stylesheet.
          background: gradient('#fffdfc', '#fff6fa', 180),
          decor: [
            { type: 'glow', at: 'top-start',    color: 'primary', strength: 0.18, size: '58vw' },
            { type: 'glow', at: 'top-end',      color: '#7c3aed', strength: 0.15, size: '54vw' },
            { type: 'glow', at: 'bottom',       color: 'accent',  strength: 0.22, size: '66vw' },
          ],
          chip: { style: 'soft', shape: 'pill', color: 'primary' },
          type: { heading: { font: 'display', fill: 'gradient' } },
          colors: { muted: '#57506f' },
          anims: A.hero,
        },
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
      { type: 'navbar', content: { cta_button_label: 'Grab Tickets', cta_button_url: '/register', nav_links: [] }, settings: { chip: { color: 'primary' } } },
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
//
//  This template carries NO override_css. Everything that makes it look like
//  itself — three type families, the hero decor, the ruled stat band, the
//  four-up cards, the split CTA — is settings the organizer can find and change
//  in the Style tab. That is the whole point of it: it is not a skin bolted on
//  over the component library, it is the component library used properly, and
//  anything it does is available to every other event.
// ════════════════════════════════════════════════════════════════════════════

// Paper band: an inverted light section inside a dark theme. Cards go white and
// hairlines re-derive from the ink text (see wrapSectionShell's colors block).
const paper = (extra = {}) => ({
  background: solid('#f3f0fa'),
  colors: { text: '#160f35', muted: '#4a4270', bg: '#f3f0fa', surface: '#ffffff' },
  spacing: { paddingTop: 'lg', paddingBottom: 'lg' },
  ...extra,
});
const ink = (extra = {}) => ({ spacing: { paddingTop: 'lg', paddingBottom: 'lg' }, ...extra });

// The two type treatments this look repeats: a tight display face for headings
// and a wide-tracked mono for every small label.
const DISPLAY = { font: 'display', tracking: -0.035 };
const MONO    = { font: 'mono', tracking: 0.18, case: 'upper' };
const TYPE    = { heading: DISPLAY, eyebrow: MONO };

const meridianTemplate = {
  key: 'meridian',
  name: 'Meridian',
  tagline: 'An editorial conference site — midnight hero, then ink and paper bands.',
  theme: {
    primary_color: '#e8447e', // magenta (hero glow, meters, highlights)
    accent_color: '#ffc24b',  // solar (CTA buttons, rings, keynote tags)
    bg_color: '#0a0e2e',      // night
    surface_color: '#0d1236', // raised night panel
    text_color: '#f3f0fa',    // paper
    font_family: 'IBM Plex Sans', // body
    // Three faces, each asking only for the weights it has. Syne stops at 800:
    // under the old one-family-fits-all request (400..900) its 900 came back
    // missing and every display heading rendered as fake bold, which is why
    // this template originally settled for one compromise family.
    design: {
      v: 2,
      fonts: {
        display: { family: 'Syne',          weights: [600, 700, 800] },
        body:    { family: 'IBM Plex Sans', weights: [400, 500, 600] },
        mono:    { family: 'IBM Plex Mono', weights: [400, 500] },
        arabic:  { family: 'Cairo',         weights: [400, 600, 700] },
      },
      tracking:  { display: -0.045, heading: -0.035, eyebrow: 0.18 },
      container: { width: '1300px', gutter: 'clamp(18px,3vw,44px)' },
      radius:    { sm: '6px', md: '14px', lg: '18px' },
    },
  },
  async seed(client, eventId) {
    const homeId = await createPage(client, eventId, {
      slug: '', title: 'Home', isHome: true, sortOrder: 0,
    });

    await insertSections(client, homeId, [
      {
        type: 'navbar',
        content: {
          cta_button_label: 'Get tickets', cta_button_url: '/register',
          cta2_button_label: 'Apply to speak', cta2_button_url: '#',
          nav_links: [
            { label: 'About', page_slug: '#about' },
            { label: 'Speakers', page_slug: '#speakers' },
            { label: 'Schedule', page_slug: '#schedule' },
            { label: 'Tickets', page_slug: '#tickets' },
            { label: 'Venue', page_slug: '#venue' },
            { label: 'FAQ', page_slug: '#faq' },
          ],
        },
        settings: { type: { eyebrow: MONO } },
      },

      // The signature hero: starfield, ground glow and horizon rings are three
      // decor layers, and every colour in them is a theme token — change the
      // accent and the rings follow.
      {
        type: 'hero',
        content: {
          title: '', // falls back to the event title
          pills: [
            { text: 'Registration open', style: 'live' },
            { text: 'Early bird pricing', style: 'hot' },
          ],
          subtitle: 'Three days of talks, workshops and the conversations that happen between them.',
          cta_label: 'Get your ticket', cta_url: '/register',
          cta2_label: 'See the programme', cta2_url: '#schedule',
          micro: 'Free transfer to a colleague until the week before.',
          countdown: true,
          scroll_cue: 'Scroll',
        },
        settings: {
          type: { heading: { font: 'display', case: 'upper', tracking: -0.045, leading: 0.9, size: '4xl' }, eyebrow: MONO },
          chip: { style: 'outline', case: 'upper', tracking: 0.14, size: 11 },
          decor: [
            { type: 'stars', size: 44, opacity: 0.42, fade: 'bottom' },
            { type: 'glow',  at: 'bottom', color: 'primary', strength: 0.42, size: '76vw' },
            { type: 'rings', at: 'bottom', color: 'accent', strength: 0.24, gap: 62, fade: 'top' },
          ],
          anims: A.hero,
        },
      },

      // Ruled figures band — hairline gaps instead of card gutters.
      {
        type: 'stats_social_proof',
        content: { layout: 'figures', stats: [
          { value: '3,000', label: 'Attendees',  note: 'Capped, so the halls stay walkable' },
          { value: '120',   label: 'Talks',      note: 'Every one vetted by the committee' },
          { value: '64',    label: 'Exhibitors', note: 'One floor, no booth arms race' },
          { value: '22',    label: 'Countries',  note: 'Mostly regional, some further out' },
        ] },
        settings: {
          background: solid('#0d1236'),
          grid: { columns: 4, columnsMd: 2, columnsSm: 2, divider: 'hairline' },
          card: { padding: 26 }, layout: { align: 'start' },
          spacing: { paddingTop: 'none', paddingBottom: 'none' },
          type: { eyebrow: MONO },
          anims: { item: { preset: 'fade-up', duration: 560, stagger: 70 } },
        },
      },

      // ── paper band ──
      {
        type: 'about_event',
        content: {
          layout: 'split-cards',
          label: 'About the event', heading: 'For the people who ship, not the people who sell.',
          description: 'Real cases, real numbers, and speakers who still have the scar tissue.',
          meters_heading: "Who's in the room",
          meters: [
            { label: 'Product', value: '34%' },
            { label: 'Engineering', value: '24%' },
            { label: 'Design', value: '19%' },
            { label: 'Growth & marketing', value: '15%' },
            { label: 'Founders & investors', value: '8%' },
          ],
          highlights: [
            { icon: '01', title: 'No pay-to-speak', description: 'Sponsors get booths and workshops. The main stage is earned through review.' },
            { icon: '02', title: 'Cases, not overviews', description: 'Every speaker brings one shipped thing: what it cost and what the numbers did.' },
            { icon: '03', title: 'Hallways are the programme', description: 'Long lunches, a quiet room, and matchmaking with people on your exact problem.' },
          ],
        },
        settings: paper({ card: { style: 'fill', padding: 22 }, type: TYPE, anims: A.center }),
      },

      {
        type: 'speakers',
        content: { label: 'The lineup', heading: 'Speakers', people: [], source: 'live' },
        settings: ink({
          grid: { columns: 4, columnsMd: 2, gap: 14 },
          card: { style: 'ghost', padding: 20, hover: 'border' },
          media: { shape: 'circle', aspect: '1/1' },
          chip: { style: 'outline' }, type: TYPE, anims: A.headGrid,
        }),
      },

      // Day pills over a ruled table — the printed-programme reading.
      {
        type: 'schedule_agenda',
        content: { layout: 'grid', label: 'Programme', heading: 'The days, hour by hour', days: [], source: 'live' },
        settings: paper({ chip: { style: 'soft', case: 'upper', size: 10 }, type: TYPE, anims: A.headSlide }),
      },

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
        settings: ink({
          grid: { columns: 4, columnsMd: 2, gap: 12 },
          media: { aspect: '4/3', captions: 'overlay' },
          type: TYPE, anims: A.headZoom,
        }),
      },

      {
        type: 'pricing_tickets',
        content: {
          label: 'Tickets', heading: 'Every pass covers all days',
          subtitle: 'Early pricing ends when the allocation runs out — whichever comes first.',
          footnote: 'Prices exclude VAT · Refundable in full up to a month before · Transferable to a colleague until the week before.',
          tiers: [],
        },
        settings: paper({
          grid: { columns: 4, columnsMd: 2, gap: 14 },
          card: { style: 'outline', padding: 24 },
          type: TYPE, anims: A.headGrid,
        }),
      },

      {
        type: 'testimonials',
        content: { label: 'From last year', heading: 'What the room said', mark: 'quote', items: [] },
        settings: ink({
          background: solid('#0d1236'),
          grid: { columns: 3, columnsMd: 1, gap: 14 },
          card: { style: 'ghost', padding: 24 },
          type: TYPE, anims: A.headGrid,
        }),
      },

      {
        type: 'sponsors',
        content: {
          layout: 'rows', label: 'Partners', heading: 'Backed by teams who hire from this room',
          footer_text: 'Sponsor packages close before the programme is published. Booths, workshops and stage naming — never main-stage talks.',
          footer_cta_label: 'Get the sponsor pack', footer_cta_url: '/exhibit',
          tiers: [],
        },
        settings: ink({ chip: { style: 'text' }, type: TYPE, anims: A.headGrid }),
      },

      {
        type: 'venue_location',
        content: { label: 'Venue', heading: 'Where it happens', amenities: [
          { label: 'Getting there', text: 'Add the nearest metro stop, shuttle or parking here.' },
          { label: 'Access', text: 'Step-free routes, quiet room, and interpretation if you offer it.' },
        ] },
        settings: paper({ type: TYPE, anims: A.headSlide }),
      },

      {
        type: 'faq_accordion',
        content: { layout: 'columns', label: 'FAQ', heading: 'Before you ask', faqs: [] },
        settings: ink({ type: TYPE, anims: A.headGrid }),
      },

      // Split band: the ask on one side, and on the other an email box that
      // hands the address to the registration form to prefill (no list to run).
      {
        type: 'registration_cta',
        content: {
          layout: 'split', label: 'Registration is open',
          heading: 'Seats are limited. Then the price goes up.',
          subtitle: 'Register in under a minute and get your QR ticket by email.',
          cta_label: 'Get your ticket', cta_url: '/register',
          trust_signals: ['Instant confirmation', 'Free transfer to a colleague'],
          capture_label: 'Not ready yet?',
          capture_text: 'Get the programme drop and one reminder before the price changes. Nothing else.',
          capture_placeholder: 'name@company.com', capture_button_label: 'Keep me posted',
          capture_fine_print: 'One email a month. Unsubscribe in a click.',
        },
        settings: {
          background: gradient('#2a1e63', '#8a2a55', 120),
          colors: { text: '#f3f0fa', muted: 'rgba(243,240,250,0.82)' },
          spacing: { paddingTop: 'xl', paddingBottom: 'xl' },
          decor: [{ type: 'glow', at: 'top-end', color: 'accent', strength: 0.35, size: '52vw' }],
          type: TYPE, anims: A.band,
        },
      },

      {
        type: 'footer',
        content: {
          tagline: 'See you there.',
          columns: [
            { heading: 'Event', links: [
              { label: 'About', url: '#about' }, { label: 'Speakers', url: '#speakers' },
              { label: 'Schedule', url: '#schedule' }, { label: 'Venue', url: '#venue' } ] },
            { heading: 'Take part', links: [
              { label: 'Buy a ticket', url: '/register' }, { label: 'Exhibit or sponsor', url: '/exhibit' } ] },
            { heading: 'Contact', links: [{ label: 'FAQ', url: '#faq' }] },
          ],
          legal_links: [], social_links: [],
        },
        settings: {
          background: solid('#080b24'),
          grid: { template: '1.4fr 1fr 1fr 1fr', gap: 40 },
          chip: { style: 'outline' }, type: { eyebrow: MONO },
        },
      },
    ]);

    const regId = await createPage(client, eventId, {
      slug: 'register', title: 'Register', isHome: false, sortOrder: 1,
    });
    await insertSections(client, regId, [
      {
        type: 'navbar',
        content: { cta_button_label: 'Get tickets', cta_button_url: '/register', nav_links: [] },
        settings: { type: { eyebrow: MONO } },
      },
      {
        type: 'registration_form',
        content: { heading: 'Register', success_message: "You're in. Check your email for your QR ticket." },
        settings: {
          background: gradient('#0d1236', '#0a0e2e', 178),
          spacing: { paddingTop: 'xl', paddingBottom: 'xl' },
          type: TYPE,
        },
      },
      {
        type: 'footer',
        content: { tagline: 'See you there.', columns: [], legal_links: [], social_links: [] },
        settings: { background: solid('#080b24'), type: { eyebrow: MONO } },
      },
    ]);

    // This template's footer sells booths ("Exhibit or sponsor" -> /exhibit), so
    // it seeds the page that link points at. Without a CMS page there, /exhibit
    // falls back to the bare widget — no navbar, no footer, and nothing for the
    // organizer to edit in the page builder.
    const exhId = await createPage(client, eventId, {
      slug: 'exhibit', title: 'Exhibit', isHome: false, sortOrder: 2,
    });
    await insertSections(client, exhId, [
      {
        type: 'navbar',
        content: { cta_button_label: 'Get tickets', cta_button_url: '/register', nav_links: [] },
        settings: { type: { eyebrow: MONO } },
      },
      {
        type: 'exhibit_apply',
        content: { heading: 'Exhibit or sponsor' },
        settings: {
          background: gradient('#0d1236', '#0a0e2e', 178),
          spacing: { paddingTop: 'xl', paddingBottom: 'xl' },
          type: TYPE,
        },
      },
      {
        type: 'footer',
        content: { tagline: 'See you there.', columns: [], legal_links: [], social_links: [] },
        settings: { background: solid('#080b24'), type: { eyebrow: MONO } },
      },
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
