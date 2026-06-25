// section-renderer.js
// Clean rewrite — server-side renderer for the structured section-based
// landing page system (event_pages / event_sections tables).
// RTL-aware, animation-ready, no client-side dependencies except inline JS.

// ---------------------------------------------------------------------------
// Utilities
// ---------------------------------------------------------------------------

function esc(str) {
  if (str == null) return '';
  return String(str).replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function attr(str) { return esc(str); }

function css(value, fallback) {
  const cleaned = String(value || '').replace(/[^#0-9a-fA-F]/g, '');
  return cleaned || fallback;
}

// ---------------------------------------------------------------------------
// Section renderers
// ---------------------------------------------------------------------------

function renderNavbar(content, event) {
  const logo = event.logo_url
    ? `<img src="${attr(event.logo_url)}" alt="${attr(event.title)}" class="evc-logo-img" />`
    : `<span class="evc-logo-text">${esc(event.title)}</span>`;

  const navLinks = (content.nav_links || [
    { label: 'About', page_slug: '#about' },
    { label: 'Speakers', page_slug: '#speakers' },
    { label: 'Schedule', page_slug: '#schedule' },
    { label: 'Sponsors', page_slug: '#sponsors' },
  ]).map(l => `<a href="${attr(l.page_slug || '#')}" class="evc-nav-link">${esc(l.label)}</a>`).join('');

  const cta = content.cta_label !== undefined ? content.cta_label : 'Register Now';
  const ctaUrl = content.cta_url || '/register';

  return `<nav class="evc-navbar" id="evc-navbar">
  <div class="evc-navbar-inner">
    <div class="evc-navbar-brand">${logo}</div>
    <div class="evc-navbar-links">${navLinks}</div>
    <a href="${attr(ctaUrl)}" class="evc-btn evc-btn-primary evc-navbar-cta">${esc(cta)}</a>
    <button class="evc-hamburger" aria-label="Menu" aria-expanded="false">
      <span></span><span></span><span></span>
    </button>
  </div>
  <div class="evc-mobile-menu">
    ${navLinks}
    <a href="${attr(ctaUrl)}" class="evc-btn evc-btn-primary">${esc(cta)}</a>
  </div>
</nav>`;
}

function renderHero(content, event) {
  const title = content.title || event.title || 'Welcome to the Event';
  const subtitle = content.subtitle || event.description || 'An extraordinary experience awaits.';
  const cta = content.cta_label !== undefined ? content.cta_label : 'Register Now';
  const ctaUrl = content.cta_url || '/register';
  const bg = content.background_image_url
    ? `style="background-image:url('${attr(content.background_image_url)}')"` : '';
  const date = event.starts_at
    ? new Date(event.starts_at).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })
    : null;
  const venue = [event.venue_name, event.venue_city].filter(Boolean).join(', ');

  return `<section class="evc-hero" ${bg}>
  <div class="evc-hero-overlay"></div>
  <div class="evc-hero-particles" aria-hidden="true">
    ${Array.from({length: 12}, (_, i) => `<span class="evc-particle evc-particle-${i+1}"></span>`).join('')}
  </div>
  <div class="evc-container evc-hero-content evc-fade-in">
    ${date ? `<div class="evc-hero-badge">${esc(date)}${venue ? ` &mdash; ${esc(venue)}` : ''}</div>` : ''}
    <h1 class="evc-hero-title">${esc(title)}</h1>
    <p class="evc-hero-subtitle">${esc(subtitle)}</p>
    <div class="evc-hero-actions">
      <a href="${attr(ctaUrl)}" class="evc-btn evc-btn-primary evc-btn-lg">${esc(cta)}</a>
      ${content.secondary_label ? `<a href="${attr(content.secondary_url || '#about')}" class="evc-btn evc-btn-outline evc-btn-lg">${esc(content.secondary_label)}</a>` : ''}
    </div>
  </div>
</section>`;
}

function renderAbout(content, event) {
  const heading = content.heading || 'About the Event';
  const description = content.description || event.description || 'Join us for an extraordinary gathering of minds, ideas, and innovation.';
  const highlights = content.highlights || [
    { icon: '🎯', title: 'World-Class Speakers', description: 'Learn from industry leaders and innovators.' },
    { icon: '🤝', title: 'Networking', description: 'Connect with thousands of professionals.' },
    { icon: '💡', title: 'Workshops', description: 'Hands-on sessions to sharpen your skills.' },
  ];

  const highlightHtml = highlights.map(h => `
    <div class="evc-highlight-card evc-reveal">
      <div class="evc-highlight-icon">${h.icon || '✦'}</div>
      <h3>${esc(h.title || '')}</h3>
      <p>${esc(h.description || '')}</p>
    </div>`).join('');

  return `<section class="evc-section evc-about" id="about">
  <div class="evc-container">
    <div class="evc-section-header evc-reveal">
      <h2>${esc(heading)}</h2>
      <p class="evc-section-lead">${esc(description)}</p>
    </div>
    <div class="evc-highlight-grid">${highlightHtml}</div>
  </div>
</section>`;
}

function renderCountdown(content, event) {
  const label = content.label || 'Event Starts In';
  const liveLabel = content.live_label || 'The Event Is Live!';
  if (!event.starts_at) return '';
  const iso = new Date(event.starts_at).toISOString();
  const id = `evc-cd-${Math.random().toString(36).slice(2, 8)}`;

  return `<section class="evc-section evc-countdown-section" id="${id}"
  data-starts-at="${attr(iso)}"
  data-label="${attr(label)}"
  data-live-label="${attr(liveLabel)}">
  <div class="evc-container">
    <p class="evc-countdown-label">${esc(label)}</p>
    <div class="evc-countdown-grid">
      <div class="evc-countdown-unit"><span class="evc-cd-val" data-unit="days">00</span><span class="evc-cd-key">Days</span></div>
      <div class="evc-countdown-sep">:</div>
      <div class="evc-countdown-unit"><span class="evc-cd-val" data-unit="hours">00</span><span class="evc-cd-key">Hours</span></div>
      <div class="evc-countdown-sep">:</div>
      <div class="evc-countdown-unit"><span class="evc-cd-val" data-unit="minutes">00</span><span class="evc-cd-key">Minutes</span></div>
      <div class="evc-countdown-sep">:</div>
      <div class="evc-countdown-unit"><span class="evc-cd-val" data-unit="seconds">00</span><span class="evc-cd-key">Seconds</span></div>
    </div>
  </div>
</section>`;
}

function renderSpeakers(content) {
  const heading = content.heading || 'Featured Speakers';
  const people = content.people && content.people.length ? content.people : [
    { name: 'Dr. Sarah Mitchell', title: 'CEO', company: 'TechVentures', photo_url: '' },
    { name: 'James Al-Rashid', title: 'Head of Innovation', company: 'FutureWorks', photo_url: '' },
    { name: 'Layla Chen', title: 'CTO', company: 'DataFlow Inc.', photo_url: '' },
    { name: 'Omar Khalil', title: 'VP Strategy', company: 'GlobalEdge', photo_url: '' },
    { name: 'Nina Petrov', title: 'Lead Researcher', company: 'AI Labs', photo_url: '' },
    { name: 'Marcus Webb', title: 'Director', company: 'ScaleUp Group', photo_url: '' },
  ];

  const cards = people.map(p => {
    const initials = (p.name || '?').split(' ').map(w => w[0]).join('').slice(0, 2).toUpperCase();
    const avatar = p.photo_url
      ? `<img src="${attr(p.photo_url)}" alt="${attr(p.name)}" class="evc-speaker-photo" />`
      : `<div class="evc-speaker-avatar">${esc(initials)}</div>`;
    return `<div class="evc-speaker-card evc-reveal">
      ${avatar}
      <h3 class="evc-speaker-name">${esc(p.name || '')}</h3>
      ${p.title ? `<p class="evc-speaker-role">${esc(p.title)}${p.company ? `, ${esc(p.company)}` : ''}</p>` : ''}
      ${p.bio ? `<p class="evc-speaker-bio">${esc(p.bio)}</p>` : ''}
    </div>`;
  }).join('');

  return `<section class="evc-section evc-speakers" id="speakers">
  <div class="evc-container">
    <div class="evc-section-header evc-reveal"><h2>${esc(heading)}</h2></div>
    <div class="evc-speakers-grid">${cards}</div>
  </div>
</section>`;
}

function renderSchedule(content) {
  const heading = content.heading || 'Schedule & Agenda';
  const days = content.days && content.days.length ? content.days : [
    {
      label: 'Day 1',
      sessions: [
        { time: '09:00', title: 'Registration & Welcome Coffee', speaker: '' },
        { time: '10:00', title: 'Opening Keynote', speaker: 'Dr. Sarah Mitchell' },
        { time: '11:30', title: 'Innovation Panel Discussion', speaker: 'James Al-Rashid & Layla Chen' },
        { time: '13:00', title: 'Networking Lunch', speaker: '' },
        { time: '14:30', title: 'Breakout Sessions', speaker: 'Various Speakers' },
        { time: '17:00', title: 'Day 1 Wrap-up', speaker: '' },
      ],
    },
    {
      label: 'Day 2',
      sessions: [
        { time: '09:30', title: 'Morning Workshop: Strategy & Growth', speaker: 'Omar Khalil' },
        { time: '11:00', title: 'Tech Deep Dive', speaker: 'Nina Petrov' },
        { time: '13:00', title: 'Lunch & Demo Showcase', speaker: '' },
        { time: '14:30', title: 'Future Trends Keynote', speaker: 'Marcus Webb' },
        { time: '16:00', title: 'Closing Ceremony & Awards', speaker: '' },
      ],
    },
  ];

  const tabs = days.map((d, i) =>
    `<button class="evc-agenda-tab${i === 0 ? ' evc-active' : ''}" data-day="${i}">${esc(d.label || `Day ${i+1}`)}</button>`
  ).join('');

  const panels = days.map((d, i) => {
    const sessions = (d.sessions || []).map(s => `
      <div class="evc-session">
        <div class="evc-session-time">${esc(s.time || '')}</div>
        <div class="evc-session-body">
          <h4>${esc(s.title || '')}</h4>
          ${s.speaker ? `<p class="evc-session-speaker">${esc(s.speaker)}</p>` : ''}
          ${s.description ? `<p class="evc-session-desc">${esc(s.description)}</p>` : ''}
        </div>
      </div>`).join('');
    return `<div class="evc-agenda-panel${i === 0 ? ' evc-active' : ''}" data-day="${i}">${sessions}</div>`;
  }).join('');

  return `<section class="evc-section evc-schedule" id="schedule">
  <div class="evc-container">
    <div class="evc-section-header evc-reveal"><h2>${esc(heading)}</h2></div>
    <div class="evc-agenda-tabs evc-reveal">${tabs}</div>
    <div class="evc-agenda-panels">${panels}</div>
  </div>
</section>`;
}

function renderSponsors(content) {
  const heading = content.heading || 'Our Sponsors';
  const tiers = content.tiers && content.tiers.length ? content.tiers : [
    {
      tier_name: 'Platinum',
      logos: [
        { name: 'Acme Corp', logo_url: '', link_url: '#' },
        { name: 'GlobalTech', logo_url: '', link_url: '#' },
      ],
    },
    {
      tier_name: 'Gold',
      logos: [
        { name: 'InnovateCo', logo_url: '', link_url: '#' },
        { name: 'FutureSys', logo_url: '', link_url: '#' },
        { name: 'DataStream', logo_url: '', link_url: '#' },
      ],
    },
  ];

  const tiersHtml = tiers.map(tier => {
    const logos = (tier.logos || []).map(l => {
      const inner = l.logo_url
        ? `<img src="${attr(l.logo_url)}" alt="${attr(l.name)}" />`
        : `<span class="evc-sponsor-name-placeholder">${esc(l.name || 'Sponsor')}</span>`;
      return `<a href="${attr(l.link_url || '#')}" class="evc-sponsor-logo" target="_blank" rel="noopener">${inner}</a>`;
    }).join('');
    return `<div class="evc-sponsor-tier">
      <p class="evc-tier-label">${esc(tier.tier_name || '')}</p>
      <div class="evc-sponsor-logos">${logos}</div>
    </div>`;
  }).join('');

  return `<section class="evc-section evc-sponsors" id="sponsors">
  <div class="evc-container">
    <div class="evc-section-header evc-reveal"><h2>${esc(heading)}</h2></div>
    <div class="evc-sponsor-tiers evc-reveal">${tiersHtml}</div>
  </div>
</section>`;
}

function renderVenue(content, event) {
  const heading = content.heading || 'Venue & Location';
  const name = event.venue_name || content.venue_name || 'Venue TBA';
  const city = event.venue_city || content.venue_city || '';
  const address = event.venue_address || content.address || '';
  const mapUrl = content.google_maps_embed_url || '';

  return `<section class="evc-section evc-venue" id="venue">
  <div class="evc-container">
    <div class="evc-section-header evc-reveal"><h2>${esc(heading)}</h2></div>
    <div class="evc-venue-grid">
      <div class="evc-venue-info evc-reveal">
        <h3>${esc(name)}</h3>
        ${city ? `<p class="evc-venue-city">📍 ${esc(city)}</p>` : ''}
        ${address ? `<p class="evc-venue-address">${esc(address)}</p>` : ''}
        ${content.transport_notes ? `<p class="evc-venue-transport">${esc(content.transport_notes)}</p>` : ''}
        ${content.hotel_notes ? `<p class="evc-venue-hotel">${esc(content.hotel_notes)}</p>` : ''}
      </div>
      <div class="evc-venue-map evc-reveal">
        ${mapUrl
          ? `<iframe src="${attr(mapUrl)}" width="100%" height="360" style="border:0;border-radius:12px" allowfullscreen loading="lazy"></iframe>`
          : `<div class="evc-map-placeholder">🗺 Map coming soon</div>`}
      </div>
    </div>
  </div>
</section>`;
}

function renderFaq(content) {
  const heading = content.heading || 'Frequently Asked Questions';
  const faqs = content.faqs && content.faqs.length ? content.faqs : [
    { question: 'Who should attend this event?', answer: 'This event is designed for professionals, executives, and enthusiasts across all industries looking to connect and grow.' },
    { question: 'Is the event in-person or online?', answer: 'The event is held in-person. Details on the venue and logistics are available in the Venue section.' },
    { question: 'How do I register?', answer: 'Click the Register Now button at the top of the page to secure your spot. Spots are limited.' },
    { question: 'What is included in the registration?', answer: 'Registration includes access to all sessions, workshops, networking events, and lunch on both days.' },
    { question: 'Is there a refund policy?', answer: 'Registrations are refundable up to 14 days before the event. Please contact us for special circumstances.' },
  ];

  const items = faqs.map((f, i) => `
    <div class="evc-faq-item">
      <button class="evc-faq-question" aria-expanded="false" data-faq="${i}">
        <span>${esc(f.question || '')}</span>
        <span class="evc-faq-icon">+</span>
      </button>
      <div class="evc-faq-answer" id="faq-${i}">${esc(f.answer || '')}</div>
    </div>`).join('');

  return `<section class="evc-section evc-faq" id="faq">
  <div class="evc-container">
    <div class="evc-section-header evc-reveal"><h2>${esc(heading)}</h2></div>
    <div class="evc-faq-list evc-reveal">${items}</div>
  </div>
</section>`;
}

function renderRegistrationCta(content, event) {
  const heading = content.heading || 'Secure Your Spot';
  const subtitle = content.subtitle || 'Limited seats available. Register today and be part of this incredible event.';
  const cta = content.cta_label || 'Register Now';
  const ctaUrl = content.cta_url || '/register';

  return `<section class="evc-section evc-reg-cta">
  <div class="evc-container">
    <div class="evc-reg-cta-inner evc-reveal">
      <h2>${esc(heading)}</h2>
      <p>${esc(subtitle)}</p>
      <a href="${attr(ctaUrl)}" class="evc-btn evc-btn-primary evc-btn-lg">${esc(cta)}</a>
      <div class="evc-trust-signals">
        <span>✓ Free cancellation</span>
        <span>✓ Instant confirmation</span>
        <span>✓ QR ticket by email</span>
      </div>
    </div>
  </div>
</section>`;
}

function renderFooter(content, event) {
  const year = new Date().getFullYear();
  const linkItems = (content.links || [])
    .map(l => `<a href="${attr(l.url || '#')}">${esc(l.label)}</a>`);

  const socialLinks = (content.social_links || [])
    .map(s => `<a href="${attr(s.url || '#')}" class="evc-social-link" aria-label="${esc(s.platform || 'social')}" target="_blank" rel="noopener">
      ${esc(s.icon || (s.platform ? s.platform[0].toUpperCase() : '?'))}
    </a>`).join('');

  const logo = event.logo_url
    ? `<img src="${attr(event.logo_url)}" alt="${attr(event.title)}" class="evc-footer-logo-img" />`
    : `<span class="evc-footer-logo-text">${esc(event.title)}</span>`;

  return `<footer class="evc-footer">
  <div class="evc-container">
    <div class="evc-footer-grid">
      <div class="evc-footer-brand">
        ${logo}
        ${event.description ? `<p>${esc(event.description)}</p>` : ''}
        ${socialLinks ? `<div class="evc-footer-social">${socialLinks}</div>` : ''}
      </div>
      ${linkItems.length ? `
      <nav class="evc-footer-nav">
        <h4>${esc(content.links_heading || 'Quick Links')}</h4>
        ${linkItems.join('')}
      </nav>` : ''}
      ${content.contact_email || content.contact_phone ? `
      <div class="evc-footer-contact">
        <h4>Contact</h4>
        ${content.contact_email ? `<p><a href="mailto:${attr(content.contact_email)}">${esc(content.contact_email)}</a></p>` : ''}
        ${content.contact_phone ? `<p>${esc(content.contact_phone)}</p>` : ''}
      </div>` : ''}
    </div>
    <div class="evc-footer-bottom">
      <span>&copy; ${year} ${esc(event.title || 'Event')}. All rights reserved.</span>
      <span>Powered by <a href="https://evenclo.com" target="_blank" rel="noopener">evenclo</a></span>
    </div>
  </div>
</footer>`;
}

function renderRegistrationPage(content) {
  const heading = esc(content.heading || 'Register');
  const success = esc(content.success_message || "You're registered! Check your email for your QR ticket.");
  const formId = `evc-reg-${Math.random().toString(36).slice(2, 8)}`;

  return `<section class="evc-section evc-reg-form-section" id="${formId}">
  <div class="evc-container evc-reg-container">
    <h2>${heading}</h2>
    <form class="evc-form" novalidate>
      <div class="evc-field">
        <label>Full Name <span class="evc-required">*</span></label>
        <input type="text" name="full_name" required autocomplete="name" placeholder="Your full name" />
      </div>
      <div class="evc-field">
        <label>Email Address <span class="evc-required">*</span></label>
        <input type="email" name="email" required autocomplete="email" placeholder="you@example.com" />
      </div>
      <div class="evc-dynamic-fields"></div>
      <button type="submit" class="evc-btn evc-btn-primary evc-btn-lg evc-submit-btn">Register</button>
      <p class="evc-form-error" role="alert"></p>
    </form>
    <div class="evc-form-success">
      <div class="evc-success-icon">✓</div>
      <p>${success}</p>
    </div>
  </div>
</section>`;
}

// ---------------------------------------------------------------------------
// CSS
// ---------------------------------------------------------------------------

const BASE_CSS = `
*,*::before,*::after{box-sizing:border-box;margin:0;padding:0}
:root{
  --primary:__PRIMARY__;
  --accent:__ACCENT__;
  --bg:#0f0a1a;
  --bg2:#1a1230;
  --surface:rgba(255,255,255,0.05);
  --border:rgba(255,255,255,0.1);
  --text:#f0edf8;
  --text-muted:rgba(240,237,248,0.6);
  --radius:12px;
  --radius-lg:20px;
  --shadow:0 4px 24px rgba(0,0,0,0.4);
  --transition:0.3s cubic-bezier(0.4,0,0.2,1);
}
html{scroll-behavior:smooth;font-size:16px}
body{background:var(--bg);color:var(--text);font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','Noto Sans Arabic',Roboto,sans-serif;line-height:1.6;overflow-x:hidden}
a{color:var(--accent);text-decoration:none}
a:hover{text-decoration:underline}
img{max-width:100%;height:auto;display:block}

/* Container */
.evc-container{max-width:1100px;margin:0 auto;padding:0 24px}

/* Buttons */
.evc-btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;padding:12px 28px;border-radius:var(--radius);font-weight:600;font-size:0.95rem;cursor:pointer;border:none;transition:transform var(--transition),box-shadow var(--transition),opacity var(--transition);text-decoration:none!important}
.evc-btn-primary{background:var(--accent);color:#0f0a1a}
.evc-btn-primary:hover{transform:translateY(-2px);box-shadow:0 8px 24px color-mix(in srgb,var(--accent) 40%,transparent)}
.evc-btn-outline{background:transparent;border:2px solid var(--accent);color:var(--accent)}
.evc-btn-outline:hover{background:var(--accent);color:#0f0a1a}
.evc-btn-lg{padding:16px 36px;font-size:1.05rem;border-radius:var(--radius-lg)}

/* Sections */
.evc-section{padding:96px 0}
.evc-section:nth-child(even){background:var(--bg2)}
.evc-section-header{text-align:center;margin-bottom:56px}
.evc-section-header h2{font-size:clamp(1.8rem,4vw,2.8rem);font-weight:700;letter-spacing:-0.02em;margin-bottom:16px}
.evc-section-header h2::after{content:'';display:block;width:60px;height:4px;background:var(--accent);border-radius:2px;margin:12px auto 0}
.evc-section-lead{color:var(--text-muted);font-size:1.1rem;max-width:600px;margin:0 auto}

/* Animations */
@keyframes fadeUp{from{opacity:0;transform:translateY(30px)}to{opacity:1;transform:translateY(0)}}
@keyframes fadeIn{from{opacity:0}to{opacity:1}}
@keyframes float{0%,100%{transform:translateY(0)}50%{transform:translateY(-12px)}}
.evc-fade-in{animation:fadeIn 1s ease both}
.evc-reveal{opacity:0;transform:translateY(30px);transition:opacity 0.7s ease,transform 0.7s ease}
.evc-reveal.evc-visible{opacity:1;transform:none}

/* Navbar */
.evc-navbar{position:fixed;top:0;inset-inline-start:0;inset-inline-end:0;z-index:1000;padding:0;background:transparent;transition:background var(--transition),box-shadow var(--transition)}
.evc-navbar.scrolled{background:rgba(15,10,26,0.92);backdrop-filter:blur(16px);box-shadow:0 2px 20px rgba(0,0,0,0.4)}
.evc-navbar-inner{display:flex;align-items:center;gap:16px;padding:18px 24px;max-width:1100px;margin:0 auto}
.evc-navbar-brand{flex:0 0 auto}
.evc-logo-img{height:36px;width:auto}
.evc-logo-text{font-size:1.2rem;font-weight:700;color:var(--text)}
.evc-navbar-links{display:flex;gap:32px;flex:1;justify-content:center}
.evc-navbar-links a{color:var(--text-muted);font-size:0.95rem;font-weight:500;transition:color var(--transition)}
.evc-navbar-links a:hover{color:var(--text);text-decoration:none}
.evc-navbar-cta{margin-inline-start:auto;flex:0 0 auto}
.evc-hamburger{display:none;flex-direction:column;gap:5px;background:none;border:none;cursor:pointer;padding:4px;margin-inline-start:16px}
.evc-hamburger span{display:block;width:24px;height:2px;background:var(--text);border-radius:2px;transition:transform var(--transition),opacity var(--transition)}
.evc-mobile-menu{display:none;flex-direction:column;align-items:center;gap:24px;padding:24px;background:rgba(15,10,26,0.98);border-top:1px solid var(--border)}
.evc-mobile-menu a{color:var(--text);font-size:1.1rem}
.evc-mobile-menu.open{display:flex}
@media(max-width:768px){
  .evc-navbar-links,.evc-navbar-cta{display:none}
  .evc-hamburger{display:flex}
}

/* Hero */
.evc-hero{min-height:100vh;display:flex;align-items:center;justify-content:center;text-align:center;position:relative;overflow:hidden;background:linear-gradient(135deg,var(--bg) 0%,color-mix(in srgb,var(--primary) 20%,var(--bg)) 100%);background-size:cover;background-position:center}
.evc-hero-overlay{position:absolute;inset:0;background:linear-gradient(to bottom,rgba(15,10,26,0.5) 0%,rgba(15,10,26,0.8) 100%)}
.evc-hero-content{position:relative;z-index:2;padding:120px 24px 80px}
.evc-hero-badge{display:inline-block;background:var(--surface);border:1px solid var(--border);border-radius:100px;padding:6px 18px;font-size:0.85rem;color:var(--text-muted);margin-bottom:24px;backdrop-filter:blur(8px)}
.evc-hero-title{font-size:clamp(2.4rem,7vw,5rem);font-weight:800;letter-spacing:-0.03em;line-height:1.1;margin-bottom:24px;background:linear-gradient(135deg,var(--text) 0%,color-mix(in srgb,var(--accent) 80%,var(--text)) 100%);-webkit-background-clip:text;-webkit-text-fill-color:transparent;background-clip:text}
.evc-hero-subtitle{font-size:clamp(1rem,2.5vw,1.3rem);color:var(--text-muted);max-width:600px;margin:0 auto 40px}
.evc-hero-actions{display:flex;gap:16px;justify-content:center;flex-wrap:wrap}

/* Hero particles */
.evc-hero-particles{position:absolute;inset:0;pointer-events:none;overflow:hidden}
.evc-particle{position:absolute;width:6px;height:6px;border-radius:50%;background:var(--accent);opacity:0.2;animation:float 4s ease-in-out infinite}
.evc-particle-1{top:20%;left:10%;animation-delay:0s}
.evc-particle-2{top:40%;left:85%;animation-delay:0.5s}
.evc-particle-3{top:70%;left:15%;animation-delay:1s}
.evc-particle-4{top:15%;left:60%;animation-delay:1.5s}
.evc-particle-5{top:80%;left:70%;animation-delay:2s}
.evc-particle-6{top:55%;left:45%;animation-delay:2.5s;width:4px;height:4px}
.evc-particle-7{top:30%;left:30%;animation-delay:0.3s;width:8px;height:8px}
.evc-particle-8{top:65%;left:90%;animation-delay:1.2s}
.evc-particle-9{top:10%;left:40%;animation-delay:1.8s;width:5px;height:5px}
.evc-particle-10{top:90%;left:35%;animation-delay:0.7s}
.evc-particle-11{top:45%;left:5%;animation-delay:2.2s;width:7px;height:7px}
.evc-particle-12{top:25%;left:75%;animation-delay:0.9s;width:4px;height:4px}

/* About */
.evc-highlight-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:24px}
.evc-highlight-card{background:var(--surface);border:1px solid var(--border);border-radius:var(--radius-lg);padding:32px;transition:transform var(--transition),border-color var(--transition)}
.evc-highlight-card:hover{transform:translateY(-4px);border-color:var(--accent)}
.evc-highlight-icon{font-size:2rem;margin-bottom:16px}
.evc-highlight-card h3{font-size:1.1rem;font-weight:600;margin-bottom:8px}
.evc-highlight-card p{color:var(--text-muted);font-size:0.95rem}

/* Countdown */
.evc-countdown-section{background:linear-gradient(135deg,color-mix(in srgb,var(--primary) 30%,var(--bg)),var(--bg));text-align:center;padding:72px 0}
.evc-countdown-label{font-size:1.1rem;color:var(--text-muted);margin-bottom:32px;text-transform:uppercase;letter-spacing:0.1em}
.evc-countdown-grid{display:flex;align-items:center;justify-content:center;gap:8px;flex-wrap:wrap}
.evc-countdown-unit{display:flex;flex-direction:column;align-items:center;min-width:90px}
.evc-cd-val{font-size:clamp(2.5rem,8vw,4.5rem);font-weight:800;color:var(--accent);line-height:1;font-variant-numeric:tabular-nums}
.evc-cd-key{font-size:0.75rem;text-transform:uppercase;letter-spacing:0.12em;color:var(--text-muted);margin-top:6px}
.evc-countdown-sep{font-size:clamp(2rem,6vw,3.5rem);font-weight:700;color:var(--accent);opacity:0.5;margin-bottom:24px}

/* Speakers */
.evc-speakers-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:24px}
.evc-speaker-card{background:var(--surface);border:1px solid var(--border);border-radius:var(--radius-lg);padding:28px 20px;text-align:center;transition:transform var(--transition),border-color var(--transition)}
.evc-speaker-card:hover{transform:translateY(-4px);border-color:var(--accent)}
.evc-speaker-photo{width:88px;height:88px;border-radius:50%;object-fit:cover;margin:0 auto 16px;border:3px solid var(--accent)}
.evc-speaker-avatar{width:88px;height:88px;border-radius:50%;background:linear-gradient(135deg,var(--primary),var(--accent));display:flex;align-items:center;justify-content:center;font-size:1.5rem;font-weight:700;color:#0f0a1a;margin:0 auto 16px;border:3px solid var(--accent)}
.evc-speaker-name{font-size:1rem;font-weight:600;margin-bottom:4px}
.evc-speaker-role{font-size:0.85rem;color:var(--text-muted)}
.evc-speaker-bio{font-size:0.85rem;color:var(--text-muted);margin-top:8px}

/* Schedule */
.evc-agenda-tabs{display:flex;gap:8px;justify-content:center;margin-bottom:40px;flex-wrap:wrap}
.evc-agenda-tab{background:var(--surface);border:1px solid var(--border);color:var(--text-muted);border-radius:100px;padding:8px 24px;cursor:pointer;font-size:0.9rem;font-weight:500;transition:all var(--transition)}
.evc-agenda-tab.evc-active,.evc-agenda-tab:hover{background:var(--accent);border-color:var(--accent);color:#0f0a1a;font-weight:600}
.evc-agenda-panel{display:none}
.evc-agenda-panel.evc-active{display:block}
.evc-session{display:grid;grid-template-columns:100px 1fr;gap:24px;padding:24px 0;border-bottom:1px solid var(--border)}
.evc-session:last-child{border-bottom:none}
.evc-session-time{color:var(--accent);font-weight:600;font-size:0.9rem;padding-top:2px}
.evc-session-body h4{font-size:1rem;font-weight:600;margin-bottom:4px}
.evc-session-speaker{color:var(--text-muted);font-size:0.9rem}
.evc-session-desc{color:var(--text-muted);font-size:0.9rem;margin-top:4px}
@media(max-width:600px){
  .evc-session{grid-template-columns:1fr;gap:4px}
  .evc-session-time{font-size:0.8rem}
}

/* Sponsors */
.evc-sponsor-tier{margin-bottom:48px;text-align:center}
.evc-tier-label{font-size:0.75rem;text-transform:uppercase;letter-spacing:0.15em;color:var(--accent);font-weight:600;margin-bottom:20px}
.evc-sponsor-logos{display:flex;flex-wrap:wrap;gap:16px;justify-content:center;align-items:center}
.evc-sponsor-logo{display:flex;align-items:center;justify-content:center;background:var(--surface);border:1px solid var(--border);border-radius:var(--radius);padding:16px 32px;min-width:140px;min-height:72px;transition:border-color var(--transition),transform var(--transition)}
.evc-sponsor-logo:hover{border-color:var(--accent);transform:translateY(-2px)}
.evc-sponsor-logo img{max-height:40px;width:auto;filter:brightness(0) invert(1);opacity:0.7;transition:opacity var(--transition)}
.evc-sponsor-logo:hover img{opacity:1}
.evc-sponsor-name-placeholder{color:var(--text-muted);font-size:0.9rem;font-weight:500}

/* Venue */
.evc-venue-grid{display:grid;grid-template-columns:1fr 1fr;gap:48px;align-items:start}
.evc-venue-info h3{font-size:1.4rem;font-weight:700;margin-bottom:12px}
.evc-venue-city{color:var(--accent);font-size:1rem;margin-bottom:8px}
.evc-venue-address,.evc-venue-transport,.evc-venue-hotel{color:var(--text-muted);font-size:0.95rem;margin-top:8px}
.evc-map-placeholder{background:var(--surface);border:1px solid var(--border);border-radius:var(--radius-lg);height:360px;display:flex;align-items:center;justify-content:center;font-size:2rem;color:var(--text-muted)}
@media(max-width:768px){.evc-venue-grid{grid-template-columns:1fr}}

/* FAQ */
.evc-faq-list{max-width:760px;margin:0 auto}
.evc-faq-item{border-bottom:1px solid var(--border)}
.evc-faq-question{width:100%;display:flex;justify-content:space-between;align-items:center;gap:16px;padding:20px 0;background:none;border:none;color:var(--text);font-size:1rem;font-weight:500;cursor:pointer;text-align:start}
.evc-faq-icon{color:var(--accent);font-size:1.3rem;flex-shrink:0;transition:transform var(--transition)}
.evc-faq-question[aria-expanded="true"] .evc-faq-icon{transform:rotate(45deg)}
.evc-faq-answer{max-height:0;overflow:hidden;color:var(--text-muted);font-size:0.95rem;line-height:1.7;transition:max-height 0.4s ease,padding 0.3s ease}
.evc-faq-answer.open{max-height:400px;padding-bottom:20px}

/* Registration CTA */
.evc-reg-cta{background:linear-gradient(135deg,color-mix(in srgb,var(--primary) 40%,var(--bg)),color-mix(in srgb,var(--accent) 20%,var(--bg)))}
.evc-reg-cta-inner{text-align:center;max-width:700px;margin:0 auto}
.evc-reg-cta-inner h2{font-size:clamp(1.8rem,4vw,2.8rem);font-weight:700;margin-bottom:16px}
.evc-reg-cta-inner p{color:var(--text-muted);font-size:1.05rem;margin-bottom:36px}
.evc-trust-signals{display:flex;gap:24px;justify-content:center;flex-wrap:wrap;margin-top:24px}
.evc-trust-signals span{color:var(--text-muted);font-size:0.9rem}

/* Footer */
.evc-footer{background:#08050f;border-top:1px solid var(--border);padding:64px 0 32px}
.evc-footer-grid{display:grid;grid-template-columns:2fr 1fr 1fr;gap:48px;margin-bottom:48px}
.evc-footer-brand p{color:var(--text-muted);font-size:0.9rem;margin-top:12px;line-height:1.6}
.evc-footer-logo-img{height:32px;width:auto;margin-bottom:12px}
.evc-footer-logo-text{font-size:1.2rem;font-weight:700}
.evc-footer-social{display:flex;gap:12px;margin-top:20px}
.evc-social-link{width:36px;height:36px;border-radius:50%;background:var(--surface);border:1px solid var(--border);display:flex;align-items:center;justify-content:center;color:var(--text-muted);font-size:0.9rem;transition:all var(--transition)}
.evc-social-link:hover{background:var(--accent);border-color:var(--accent);color:#0f0a1a;text-decoration:none}
.evc-footer-nav h4,.evc-footer-contact h4{font-size:0.8rem;text-transform:uppercase;letter-spacing:0.1em;color:var(--text-muted);margin-bottom:16px}
.evc-footer-nav a{display:block;color:var(--text-muted);font-size:0.9rem;margin-bottom:10px;transition:color var(--transition)}
.evc-footer-nav a:hover{color:var(--text);text-decoration:none}
.evc-footer-contact p{color:var(--text-muted);font-size:0.9rem;margin-bottom:8px}
.evc-footer-bottom{border-top:1px solid var(--border);padding-top:24px;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px;font-size:0.85rem;color:var(--text-muted)}
.evc-footer-bottom a{color:var(--text-muted);transition:color var(--transition)}
.evc-footer-bottom a:hover{color:var(--accent);text-decoration:none}
@media(max-width:768px){.evc-footer-grid{grid-template-columns:1fr}}

/* Registration form */
.evc-reg-form-section{padding-top:160px}
.evc-reg-container{max-width:560px}
.evc-reg-container h2{font-size:clamp(1.6rem,4vw,2.4rem);font-weight:700;margin-bottom:40px}
.evc-form{display:flex;flex-direction:column;gap:20px}
.evc-field{display:flex;flex-direction:column;gap:6px}
.evc-field label{font-size:0.9rem;font-weight:500;color:var(--text-muted)}
.evc-required{color:var(--accent)}
.evc-field input,.evc-field select,.evc-field textarea{background:var(--surface);border:1px solid var(--border);border-radius:var(--radius);padding:12px 16px;color:var(--text);font-size:1rem;font-family:inherit;transition:border-color var(--transition)}
.evc-field input:focus,.evc-field select:focus,.evc-field textarea:focus{outline:none;border-color:var(--accent)}
.evc-field input::placeholder,.evc-field textarea::placeholder{color:rgba(240,237,248,0.3)}
.evc-submit-btn{margin-top:8px;width:100%}
.evc-form-error{color:#ff6b6b;font-size:0.9rem;min-height:20px}
.evc-form-success{display:none;text-align:center;padding:48px 0}
.evc-success-icon{font-size:3rem;color:var(--accent);margin-bottom:16px}
.evc-form-success p{font-size:1.1rem;color:var(--text-muted)}

/* RTL */
[dir="rtl"] .evc-section-header h2::after{margin:12px auto 0}
[dir="rtl"] .evc-navbar-cta{margin-inline-start:auto;margin-inline-end:0}
[dir="rtl"] .evc-faq-question{text-align:end}
[dir="rtl"] .evc-session{direction:rtl}

/* Reduced motion */
@media(prefers-reduced-motion:reduce){
  *{animation-duration:0.001ms!important;transition-duration:0.001ms!important}
  .evc-reveal{opacity:1;transform:none}
}
`;

// ---------------------------------------------------------------------------
// Client-side scripts (inlined)
// ---------------------------------------------------------------------------

const CLIENT_SCRIPTS = `
(function(){
  // Navbar scroll
  var navbar = document.getElementById('evc-navbar');
  if(navbar){
    window.addEventListener('scroll',function(){
      navbar.classList.toggle('scrolled',window.scrollY>60);
    },{passive:true});
  }

  // Hamburger
  var ham = document.querySelector('.evc-hamburger');
  var mob = document.querySelector('.evc-mobile-menu');
  if(ham && mob){
    ham.addEventListener('click',function(){
      var open = mob.classList.toggle('open');
      ham.setAttribute('aria-expanded', open);
    });
    mob.querySelectorAll('a').forEach(function(a){
      a.addEventListener('click',function(){ mob.classList.remove('open'); ham.setAttribute('aria-expanded','false'); });
    });
  }

  // Reveal on scroll
  var reveals = document.querySelectorAll('.evc-reveal');
  if('IntersectionObserver' in window && reveals.length){
    var io = new IntersectionObserver(function(entries){
      entries.forEach(function(e){
        if(e.isIntersecting){ e.target.classList.add('evc-visible'); io.unobserve(e.target); }
      });
    },{threshold:0.12});
    reveals.forEach(function(el){ io.observe(el); });
  } else {
    reveals.forEach(function(el){ el.classList.add('evc-visible'); });
  }

  // Agenda tabs
  document.querySelectorAll('.evc-agenda-tab').forEach(function(tab){
    tab.addEventListener('click',function(){
      var day = tab.getAttribute('data-day');
      var wrap = tab.closest('.evc-schedule');
      if(!wrap) return;
      wrap.querySelectorAll('.evc-agenda-tab').forEach(function(t){ t.classList.remove('evc-active'); });
      wrap.querySelectorAll('.evc-agenda-panel').forEach(function(p){ p.classList.remove('evc-active'); });
      tab.classList.add('evc-active');
      var panel = wrap.querySelector('.evc-agenda-panel[data-day="'+day+'"]');
      if(panel) panel.classList.add('evc-active');
    });
  });

  // FAQ accordion
  document.querySelectorAll('.evc-faq-question').forEach(function(btn){
    btn.addEventListener('click',function(){
      var idx = btn.getAttribute('data-faq');
      var answer = document.getElementById('faq-'+idx);
      var open = answer && answer.classList.contains('open');
      document.querySelectorAll('.evc-faq-answer').forEach(function(a){ a.classList.remove('open'); });
      document.querySelectorAll('.evc-faq-question').forEach(function(b){ b.setAttribute('aria-expanded','false'); });
      if(!open && answer){ answer.classList.add('open'); btn.setAttribute('aria-expanded','true'); }
    });
  });

  // Registration form
  var regForm = document.querySelector('.evc-form');
  if(regForm){
    fetch('/api/fields').then(function(r){ return r.json(); }).then(function(fields){
      var df = document.querySelector('.evc-dynamic-fields');
      if(!df) return;
      fields.forEach(function(f){
        var wrap = document.createElement('div');
        wrap.className = 'evc-field';
        wrap.dataset.fieldId = f.id;
        var req = f.required ? ' required' : '';
        var label = '<label>' + f.label + (f.required ? ' <span class="evc-required">*</span>' : '') + '</label>';
        if(f.field_type === 'select'){
          var opts = (f.options||[]).map(function(o){ return '<option value="'+o+'">'+o+'</option>'; }).join('');
          wrap.innerHTML = label + '<select'+req+'><option value="">Select\u2026</option>'+opts+'</select>';
        } else if(f.field_type === 'checkbox'){
          wrap.innerHTML = '<label><input type="checkbox"'+req+'> '+f.label+'</label>';
        } else if(f.field_type === 'textarea'){
          wrap.innerHTML = label + '<textarea rows="4"'+req+' placeholder=""></textarea>';
        } else {
          wrap.innerHTML = label + '<input type="text"'+req+' placeholder="">';
        }
        df.appendChild(wrap);
      });
    }).catch(function(){});

    regForm.addEventListener('submit',function(e){
      e.preventDefault();
      var btn = regForm.querySelector('.evc-submit-btn');
      var errEl = regForm.querySelector('.evc-form-error');
      var successEl = document.querySelector('.evc-form-success');
      btn.disabled = true;
      btn.textContent = 'Submitting\u2026';
      errEl.textContent = '';
      var fullName = regForm.querySelector('[name="full_name"]').value.trim();
      var email = regForm.querySelector('[name="email"]').value.trim();
      var responses = [];
      regForm.querySelectorAll('.evc-dynamic-fields .evc-field').forEach(function(w){
        var inp = w.querySelector('input,select,textarea');
        if(!inp) return;
        var val = inp.type==='checkbox' ? (inp.checked?'true':'') : inp.value.trim();
        if(val) responses.push({field_id:w.dataset.fieldId,value:val});
      });
      fetch('/api/registrants',{
        method:'POST',
        headers:{'Content-Type':'application/json'},
        body:JSON.stringify({full_name:fullName,email:email,responses:responses}),
      }).then(function(res){
        return res.json().then(function(d){ return {ok:res.ok,data:d}; });
      }).then(function(r){
        if(!r.ok) throw new Error(r.data.error||'Registration failed');
        regForm.style.display='none';
        if(successEl){ successEl.style.display='block'; }
      }).catch(function(err){
        errEl.textContent = err.message;
        btn.disabled = false;
        btn.textContent = 'Register';
      });
    });
  }
})();
`;

const COUNTDOWN_SCRIPT = `
(function(){
  function pad(n){ return String(n).padStart(2,'0'); }
  document.querySelectorAll('.evc-countdown-section[data-starts-at]').forEach(function(el){
    var target = new Date(el.getAttribute('data-starts-at')).getTime();
    var liveLabel = el.getAttribute('data-live-label') || 'The Event Is Live!';
    function tick(){
      var diff = Math.max(0, Math.floor((target - Date.now()) / 1000));
      if(diff === 0){
        el.querySelector('.evc-countdown-label').textContent = liveLabel;
        el.querySelector('.evc-countdown-grid').style.display = 'none';
        return;
      }
      var d = Math.floor(diff/86400);
      var h = Math.floor((diff%86400)/3600);
      var m = Math.floor((diff%3600)/60);
      var s = diff%60;
      el.querySelector('[data-unit="days"]').textContent = d;
      el.querySelector('[data-unit="hours"]').textContent = pad(h);
      el.querySelector('[data-unit="minutes"]').textContent = pad(m);
      el.querySelector('[data-unit="seconds"]').textContent = pad(s);
      setTimeout(tick, 1000);
    }
    tick();
  });
})();
`;

// ---------------------------------------------------------------------------
// Section dispatch
// ---------------------------------------------------------------------------

const RENDERERS = {
  navbar:           renderNavbar,
  hero:             renderHero,
  about_event:      renderAbout,
  countdown:        renderCountdown,
  speakers:         renderSpeakers,
  schedule_agenda:  renderSchedule,
  sponsors:         renderSponsors,
  venue_location:   renderVenue,
  faq_accordion:    renderFaq,
  registration_cta: renderRegistrationCta,
  footer:           renderFooter,
  // Register page
  registration_form: renderRegistrationPage,
  // Legacy aliases
  header:           renderNavbar,
  hero_section:     renderHero,
  about:            renderAbout,
  schedule:         renderSchedule,
  venue:            renderVenue,
  faq:              renderFaq,
};

// ---------------------------------------------------------------------------
// Page renderer
// ---------------------------------------------------------------------------

export function renderPageHtml(page, event, sections) {
  const primary = css(event.primary_color, '#624185');
  const accent  = css(event.accent_color,  '#FFA345');
  const dir     = event.rtl ? 'rtl' : 'ltr';
  const lang    = event.locale || (event.rtl ? 'ar' : 'en');

  const finalCss = BASE_CSS
    .replace('__PRIMARY__', primary)
    .replace('__ACCENT__', accent);

  const overrideCss = sections
    .filter(s => s.override_css)
    .map(s => s.override_css)
    .join('\n');

  const overrideJs = sections
    .filter(s => s.override_js)
    .map(s => s.override_js)
    .join('\n');

  const needsCountdown = sections.some(
    s => s.type === 'countdown' && !s.override_html && event.starts_at
  );

  const body = sections.map(section => {
    if (section.override_html != null) return section.override_html;
    const renderer = RENDERERS[section.type];
    if (!renderer) return `<!-- unknown section type: ${esc(section.type)} -->`;
    const content = typeof section.content === 'string'
      ? JSON.parse(section.content)
      : (section.content || {});
    return renderer(content, event);
  }).join('\n');

  return `<!DOCTYPE html>
<html lang="${attr(lang)}" dir="${attr(dir)}">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${esc(page.title)} — ${esc(event.title)}</title>
<meta name="description" content="${attr(event.description || event.title)}" />
${event.logo_url ? `<link rel="icon" href="${attr(event.logo_url)}" />` : ''}
<style>${finalCss}${overrideCss}</style>
</head>
<body>
${body}
<script>${CLIENT_SCRIPTS}</script>
${needsCountdown ? `<script>${COUNTDOWN_SCRIPT}</script>` : ''}
${overrideJs ? `<script>${overrideJs}</script>` : ''}
</body>
</html>`;
}

// ---------------------------------------------------------------------------
// Public exports
// ---------------------------------------------------------------------------

export function renderPage(page, sections, event) {
  return renderPageHtml(page, event, sections);
}

export async function loadPage(pool, eventId, slug) {
  let pageRow;
  if (slug === '') {
    const { rows } = await pool.query(
      `SELECT * FROM event_pages WHERE event_id = $1 AND is_homepage = true LIMIT 1`,
      [eventId]
    );
    pageRow = rows[0];
  } else {
    const { rows } = await pool.query(
      `SELECT * FROM event_pages WHERE event_id = $1 AND slug = $2 LIMIT 1`,
      [eventId, slug]
    );
    pageRow = rows[0];
  }
  if (!pageRow) return null;
  const { rows: sections } = await pool.query(
    `SELECT * FROM event_sections WHERE page_id = $1 ORDER BY sort_order ASC`,
    [pageRow.id]
  );
  return { page: pageRow, sections };
}

export async function hasSectionPages(pool, eventId) {
  const { rows } = await pool.query(
    `SELECT 1 FROM event_pages WHERE event_id = $1 LIMIT 1`,
    [eventId]
  );
  return rows.length > 0;
}

export async function seedDefaultTemplate(client, eventId) {
  // Home page
  const { rows: homeRows } = await client.query(
    `INSERT INTO event_pages (event_id, slug, title, is_homepage, sort_order)
     VALUES ($1, '', 'Home', true, 0) RETURNING id`,
    [eventId]
  );
  const homeId = homeRows[0].id;

  const homeSections = [
    { type: 'navbar',           sort_order: 0,  content: { cta_label: 'Register Now', cta_url: '/register' } },
    { type: 'hero',             sort_order: 1,  content: { cta_label: 'Register Now', cta_url: '/register', secondary_label: 'Learn More', secondary_url: '#about' } },
    { type: 'about_event',      sort_order: 2,  content: {} },
    { type: 'countdown',        sort_order: 3,  content: {} },
    { type: 'speakers',         sort_order: 4,  content: {} },
    { type: 'schedule_agenda',  sort_order: 5,  content: {} },
    { type: 'sponsors',         sort_order: 6,  content: {} },
    { type: 'venue_location',   sort_order: 7,  content: {} },
    { type: 'faq_accordion',    sort_order: 8,  content: {} },
    { type: 'registration_cta', sort_order: 9,  content: {} },
    { type: 'footer',           sort_order: 10, content: {} },
  ];

  for (const s of homeSections) {
    await client.query(
      `INSERT INTO event_sections (page_id, type, sort_order, content)
       VALUES ($1, $2, $3, $4)`,
      [homeId, s.type, s.sort_order, JSON.stringify(s.content)]
    );
  }

  // Register page
  const { rows: regRows } = await client.query(
    `INSERT INTO event_pages (event_id, slug, title, is_homepage, sort_order)
     VALUES ($1, 'register', 'Register', false, 1) RETURNING id`,
    [eventId]
  );
  const regId = regRows[0].id;

  const regSections = [
    { type: 'navbar',            sort_order: 0, content: {} },
    { type: 'registration_form', sort_order: 1, content: { heading: 'Register for the Event', success_message: "You're registered! Check your email for your QR ticket." } },
    { type: 'footer',            sort_order: 2, content: {} },
  ];

  for (const s of regSections) {
    await client.query(
      `INSERT INTO event_sections (page_id, type, sort_order, content)
       VALUES ($1, $2, $3, $4)`,
      [regId, s.type, s.sort_order, JSON.stringify(s.content)]
    );
  }
}
