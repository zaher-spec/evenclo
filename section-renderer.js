// Server-side rendering for the structured, section-based landing page
// system (event_pages / event_sections tables). Kept separate from
// landing-template.js, which remains the legacy single-blob renderer for
// events not yet migrated to this system - see hasSectionPages() below for
// how callers decide which renderer to use.

function escapeHtml(str) {
  if (str == null) return '';
  const map = {
    '&': '&',
    '<': '<',
    '>': '>',
    '"': '"',
    "'": '&#39;'
  };
  return String(str).replace(/[&<>"']/g, c => map[c]);
}

function escapeAttr(str) {
  // For use inside HTML attribute values specifically (href, src) - same
  // escaping as escapeHtml covers this safely, kept as a separate name
  // for readability at call sites.
  return escapeHtml(str);
}

function escapeCss(value, fallback) {
  const cleaned = String(value || '').replace(/[^#0-9a-fA-F]/g, '');
  return cleaned || fallback;
}

// ---------- per-section-type renderers ----------
// Each function receives (content, event) and returns an HTML string for
// just that section's body. event is passed through because a few types
// (header's logo, countdown's dates) read event-level fields rather than
// their own section content - see the spec for why.

function renderHeader(content, event) {
  const navLinks = (content.nav_links || [])
    .map(link => `<a href="/${escapeAttr(link.page_slug || '')}" class="evc-nav-link">${escapeHtml(link.label)}</a>`)
    .join('');
  const logo = event.logo_url
    ? `<img src="${escapeAttr(event.logo_url)}" alt="${escapeAttr(event.title)}" class="evc-logo" />`
    : `<span class="evc-logo-text">${escapeHtml(event.title)}</span>`;
  return `<header class="evc-section evc-header">
  <div class="evc-header-inner">
    ${logo}
    <nav class="evc-nav">${navLinks}</nav>
  </div>
</header>`;
}

function renderCountdown(content, event) {
  const label = escapeHtml(content.label || 'Event starts in');
  const liveLabel = escapeHtml(content.live_label || 'Event is live');
  const startsAt = event.starts_at ? new Date(event.starts_at).toISOString() : null;

  if (!startsAt) {
    // No start date set - nothing meaningful to count down to. Render
    // nothing rather than a countdown to an undefined date.
    return '';
  }

  // Unique id so multiple countdown sections on a page (unlikely, but not
  // prevented by the schema) don't collide.
  const elId = `evc-countdown-${Math.random().toString(36).slice(2, 9)}`;

  return `<section class="evc-section evc-countdown" id="${elId}" data-starts-at="${escapeAttr(startsAt)}" data-label="${escapeAttr(label)}" data-live-label="${escapeAttr(liveLabel)}">
  <span class="evc-countdown-label">${label}</span>
  <div class="evc-countdown-timer">
    <div class="evc-countdown-unit"><span class="evc-countdown-value" data-unit="days">--</span><span class="evc-countdown-unit-label">days</span></div>
    <div class="evc-countdown-unit"><span class="evc-countdown-value" data-unit="hours">--</span><span class="evc-countdown-unit-label">hrs</span></div>
    <div class="evc-countdown-unit"><span class="evc-countdown-value" data-unit="minutes">--</span><span class="evc-countdown-unit-label">min</span></div>
    <div class="evc-countdown-unit"><span class="evc-countdown-value" data-unit="seconds">--</span><span class="evc-countdown-unit-label">sec</span></div>
  </div>
</section>`;
}

function renderHero(content, event) {
  const bg = content.background_image_url
    ? ` style="background-image:url('${escapeAttr(content.background_image_url)}')"`
    : '';
  const cta = content.cta_label
    ? `<a href="${escapeAttr(content.cta_url || '#')}" class="evc-btn evc-btn-primary">${escapeHtml(content.cta_label)}</a>`
    : '';
  return `<section class="evc-section evc-hero"${bg}>
  <h1 class="evc-hero-title">${escapeHtml(content.title || event.title)}</h1>
  ${content.subtitle ? `<p class="evc-hero-subtitle">${escapeHtml(content.subtitle)}</p>` : ''}
  ${cta}
</section>`;
}

function renderCta(content) {
  return `<section class="evc-section evc-cta">
  ${content.heading ? `<h2>${escapeHtml(content.heading)}</h2>` : ''}
  ${content.body ? `<p>${escapeHtml(content.body)}</p>` : ''}
  ${content.button_label ? `<a href="${escapeAttr(content.button_url || '#')}" class="evc-btn evc-btn-primary">${escapeHtml(content.button_label)}</a>` : ''}
</section>`;
}

function renderSponsors(content) {
  const tiers = (content.tiers || []).map(tier => `
    <div class="evc-sponsor-tier">
      <h3 class="evc-sponsor-tier-name">${escapeHtml(tier.tier_name)}</h3>
      <div class="evc-sponsor-logos">
        ${(tier.logos || []).map(logo => `
          <a href="${escapeAttr(logo.link_url || '#')}" class="evc-sponsor-logo">
            <img src="${escapeAttr(logo.logo_url)}" alt="${escapeAttr(logo.name)}" />
          </a>`).join('')}
      </div>
    </div>`).join('');
  return `<section class="evc-section evc-sponsors">
  <h2>${escapeHtml(content.heading || 'Our Sponsors')}</h2>
  ${tiers}
</section>`;
}

function renderSpeakers(content) {
  const people = (content.people || []).map(person => `
    <div class="evc-speaker-card">
      ${person.photo_url ? `<img src="${escapeAttr(person.photo_url)}" alt="${escapeAttr(person.name)}" class="evc-speaker-photo" />` : '<div class="evc-speaker-photo evc-speaker-photo-placeholder"></div>'}
      <h3 class="evc-speaker-name">${escapeHtml(person.name)}</h3>
      ${person.title ? `<p class="evc-speaker-title">${escapeHtml(person.title)}</p>` : ''}
      ${person.bio ? `<p class="evc-speaker-bio">${escapeHtml(person.bio)}</p>` : ''}
      <div class="evc-speaker-socials">
        ${(person.social_links || []).map(s => `<a href="${escapeAttr(s.url)}" class="evc-speaker-social">${escapeHtml(s.platform)}</a>`).join('')}
      </div>
    </div>`).join('');
  return `<section class="evc-section evc-speakers">
  <h2>${escapeHtml(content.heading || 'Speakers')}</h2>
  <div class="evc-speaker-grid">${people}</div>
</section>`;
}

function renderExhibitors(content) {
  const booths = (content.booths || []).map(booth => `
    <a href="${escapeAttr(booth.link_url || '#')}" class="evc-exhibitor-card">
      ${booth.logo_url ? `<img src="${escapeAttr(booth.logo_url)}" alt="${escapeAttr(booth.name)}" class="evc-exhibitor-logo" />` : ''}
      <h3>${escapeHtml(booth.name)}</h3>
      ${booth.description ? `<p>${escapeHtml(booth.description)}</p>` : ''}
    </a>`).join('');
  return `<section class="evc-section evc-exhibitors">
  <h2>${escapeHtml(content.heading || 'Exhibitors')}</h2>
  <div class="evc-exhibitor-grid">${booths}</div>
</section>`;
}

function renderCustom(content) {
  return `<section class="evc-section evc-custom">
  ${content.heading ? `<h2>${escapeHtml(content.heading)}</h2>` : ''}
  ${content.body ? `<div class="evc-custom-body">${escapeHtml(content.body)}</div>` : ''}
</section>`;
}

function renderRegistrationForm(content) {
  const heading = escapeHtml(content.heading || 'Register');
  const successMessage = escapeHtml(content.success_message || "You're registered. Check your email for confirmation.");
  const formId = `evc-reg-${Math.random().toString(36).slice(2, 9)}`;

  return `<section class="evc-section evc-registration" id="${formId}">
  <h2 class="evc-registration-heading">${heading}</h2>
  <form class="evc-reg-form">
    <div class="evc-field">
      <label>Full name</label>
      <input type="text" name="full_name" required>
    </div>
    <div class="evc-field">
      <label>Email</label>
      <input type="email" name="email" required>
    </div>
    <div class="evc-dynamic-fields"></div>
    <button type="submit" class="evc-btn evc-btn-primary evc-reg-submit">Register</button>
    <p class="evc-reg-error"></p>
  </form>
  <div class="evc-reg-success">
    <p>${successMessage}</p>
  </div>
</section>
<script>
(function() {
  var root = document.getElementById('${formId}');
  var form = root.querySelector('.evc-reg-form');
  var dynamicFields = root.querySelector('.evc-dynamic-fields');
  var errorEl = root.querySelector('.evc-reg-error');
  var successEl = root.querySelector('.evc-reg-success');

  // Field DEFINITIONS always come live from /api/fields - never from this
  // section's own content, per the requirement that registration fields
  // are only ever editable via the separate form builder.
  fetch('/api/fields').then(function(r) { return r.json(); }).then(function(fields) {
    fields.forEach(function(field) {
      var wrap = document.createElement('div');
      wrap.className = 'evc-field';
      wrap.dataset.fieldId = field.id;
      if (field.field_type === 'select') {
        var options = (field.options || []).map(function(o) { return '<option value="' + o + '">' + o + '</option>'; }).join('');
        wrap.innerHTML = '<label>' + field.label + '</label><select' + (field.required ? ' required' : '') + '><option value="">Select…</option>' + options + '</select>';
      } else if (field.field_type === 'checkbox') {
        wrap.innerHTML = '<label><input type="checkbox"' + (field.required ? ' required' : '') + '> ' + field.label + '</label>';
      } else {
        wrap.innerHTML = '<label>' + field.label + '</label><input type="text"' + (field.required ? ' required' : '') + '>';
      }
      dynamicFields.appendChild(wrap);
    });
  });

  form.addEventListener('submit', function(e) {
    e.preventDefault();
    errorEl.style.display = 'none';
    var btn = form.querySelector('.evc-reg-submit');
    btn.disabled = true;

    var fullName = form.querySelector('[name="full_name"]').value.trim();
    var email = form.querySelector('[name="email"]').value.trim();
    var responses = [];
    dynamicFields.querySelectorAll('.evc-field').forEach(function(wrap) {
      var fieldId = wrap.dataset.fieldId;
      var input = wrap.querySelector('input, select');
      if (!input) return;
      var value = input.type === 'checkbox' ? (input.checked ? 'true' : '') : input.value.trim();
      if (value) responses.push({ field_id: fieldId, value: value });
    });

    fetch('/api/registrants', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ full_name: fullName, email: email, responses: responses }),
    }).then(function(res) {
      return res.json().then(function(data) { return { ok: res.ok, data: data }; });
    }).then(function(result) {
      if (!result.ok) throw new Error(result.data.error || 'Registration failed');
      form.style.display = 'none';
      successEl.style.display = 'block';
    }).catch(function(err) {
      errorEl.textContent = err.message;
      errorEl.style.display = 'block';
      btn.disabled = false;
    });
  });
})();
</script>`;
}/*

function renderFooter(content) {
  const links = (content.links || [])
    .map(l => `<a href="${escapeAttr(l.url)}">${escapeHtml(l.label)}</a>`)
    .join('');
  return `<footer class="evc-section evc-footer">
  <span>${escapeHtml(content.text || 'Powered by evenclo.')}</span>
  <nav class="evc-footer-links">${links}</nav>
</footer>`;
}*/

// NEW SECTION RENDERERS FOR THE REDESIGNED LANDING PAGE TEMPLATE

function renderNavbar(content, event) {
  const navLinks = (content.nav_links || [])
    .map(link => `<a href="/${escapeAttr(link.page_slug || '')}" class="evc-nav-link">${escapeHtml(link.label)}</a>`)
    .join('');
  const logo = event.logo_url
    ? `<img src="${escapeAttr(event.logo_url)}" alt="${escapeAttr(event.title)}" class="evc-logo" />`
    : `<span class="evc-logo-text">${escapeHtml(event.title)}</span>`;
  const ctaButton = content.cta_button_label
    ? `<a href="${escapeAttr(content.cta_button_url || '#register')}" class="evc-btn evc-btn-primary evc-nav-cta">${escapeHtml(content.cta_button_label)}</a>`
    : '';

  return `<header class="evc-section evc-navbar">
  <div class="evc-navbar-container">
    <div class="evc-navbar-brand">${logo}</div>
    <nav class="evc-navbar-menu">
      ${navLinks}
    </nav>
    <div class="evc-navbar-cta">
      ${ctaButton}
      <button class="evc-navbar-toggle" aria-label="Toggle navigation">
        <span></span>
        <span></span>
        <span></span>
      </button>
    </div>
  </div>
</header>`;
}

function renderAboutEvent(content, event) {
  const description = content.description || event.description || 'Join us for an unforgettable experience';
  const highlights = (content.highlights || []).map(highlight => `
    <div class="evc-about-highlight">
      <div class="evc-highlight-icon">${highlight.icon || '🎯'}</div>
      <div class="evc-highlight-text">
        <h3>${escapeHtml(highlight.title || 'Key Feature')}</h3>
        <p>${escapeHtml(highlight.description || '')}</p>
      </div>
    </div>`).join('');

  const visualStyle = content.visual_style || 'gradient';
  let visualContent = '';

  if (visualStyle === 'image' && content.background_image_url) {
    visualContent = `<div class="evc-about-visual evc-about-image" style="background-image: url('${escapeAttr(content.background_image_url)}')"></div>`;
  } else if (visualStyle === 'video' && content.video_url) {
    visualContent = `<div class="evc-about-visual evc-about-video">
      <video muted loop playsinline>
        <source src="${escapeAttr(content.video_url)}" type="video/mp4">
      </video>
    </div>`;
  } else {
    // Default gradient blob
    visualContent = `<div class="evc-about-visual evc-about-blob"></div>`;
  }

  return `<section class="evc-section evc-about-event">
  <div class="evc-about-container">
    <div class="evc-about-content">
      <h2>${escapeHtml(content.heading || 'About the Event')}</h2>
      <p class="evc-about-description">${escapeHtml(description)}</p>
      ${highlights ? `<div class="evc-about-highlights">${highlights}</div>` : ''}
    </div>
    <div class="evc-about-visual-wrapper">
      ${visualContent}
    </div>
  </div>
</section>`;
}

function renderStatsSocialProof(content, event) {
  const stats = (content.stats || []).map((stat, index) => `
    <div class="evc-stat-item" data-value="${stat.value || 0}">
      <div class="evc-stat-number">0</div>
      <div class="evc-stat-label">${escapeHtml(stat.label || '')}</div>
    </div>`).join('');

  return `<section class="evc-section evc-stats">
  <div class="evc-stats-container">
    <h2>${escapeHtml(content.heading || 'Event Stats')}</h2>
    <div class="evc-stats-grid">
      ${stats}
    </div>
  </div>
</section>`;
}

function renderScheduleAgenda(content, event) {
  const days = (content.days || []).map((day, index) => ({
    index: index + 1,
    label: day.label || `Day ${index + 1}`,
    sessions: day.sessions || []
  }));

  const tabsHtml = days.map(day => `
    <button class="evc-agenda-tab${day.index === 1 ? ' evc-active' : ''}" data-day="${day.index}">${escapeHtml(day.label)}</button>`).join('');

  const daysHtml = days.map(day => `
    <div class="evc-agenda-day${day.index === 1 ? ' evc-active' : ''}" data-day="${day.index}">
      ${day.sessions.map((session, sessionIndex) => `
        <div class="evc-agenda-session">
          <div class="evc-session-time">${escapeHtml(session.time || '')}</div>
          <div class="evc-session-content">
            <h3 class="evc-session-title">${escapeHtml(session.title || '')}</h3>
            ${session.speaker ? `<p class="evc-session-speaker">${escapeHtml(session.speaker)}</p>` : ''}
            ${session.description ? `<p class="evc-session-description">${escapeHtml(session.description)}</p>` : ''}
            ${session.track ? `<span class="evc-session-track">${escapeHtml(session.track)}</span>` : ''}
          </div>
        </div>`).join('')}
    </div>`).join('');

  return `<section class="evc-section evc-schedule-agenda">
  <div class="evc-agenda-container">
    <h2>${escapeHtml(content.heading || 'Schedule & Agenda')}</h2>
    <div class="evc-agenda-tabs">
      ${tabsHtml}
    </div>
    <div class="evc-agenda-days">
      ${daysHtml}
    </div>
  </div>
</section>`;
}

function renderWorkshopsServices(content, event) {
  const workshops = (content.workshops || []).map(workshop => `
    <div class="evc-workshop-card">
      ${workshop.icon ? `<div class="evc-workshop-icon">${workshop.icon}</div>` : '<div class="evc-workshop-icon">🎓</div>'}
      <div class="evc-workshop-content">
        <h3>${escapeHtml(workshop.title || 'Workshop Title')}</h3>
        <p>${escapeHtml(workshop.description || 'Workshop description')}</p>
        <div class="evc-workshop-meta">
          <span class="evc-workshop-duration">${escapeHtml(workshop.duration || '1 hour')}</span>
          <span class="evc-workshop-capacity">${escapeHtml(workshop.capacity || '20 spots')}</span>
        </div>
        ${workshop.cta_label ? `<a href="${escapeAttr(workshop.cta_url || '#')}" class="evc-btn evc-btn-outline evc-workshop-cta">${escapeHtml(workshop.cta_label)}</a>` : ''}
      </div>
    </div>`).join('');

  return `<section class="evc-section evc-workshops-services">
  <div class="evc-workshops-container">
    <h2>${escapeHtml(content.heading || 'Workshops & Services')}</h2>
    <p>${escapeHtml(content.subtitle || 'Enhance your experience with our specialized workshops')}</p>
    <div class="evc-workshops-grid">
      ${workshops}
    </div>
  </div>
</section>`;
}

function renderVenueLocation(content, event) {
  const venueName = escapeHtml(event.venue_name || content.venue_name || 'Venue TBD');
  const venueCity = escapeHtml(event.venue_city || content.venue_city || 'City TBD');
  const venueAddress = escapeHtml(event.venue_address || content.venue_address || 'Address TBD');
  const amenities = (content.amenities || []).map(amenity => `
    <div class="evc-amenity-item">
      <div class="evc-amenity-icon">${amenity.icon || '✓'}</div>
      <div class="evc-amenity-text">${escapeHtml(amenity.text || '')}</div>
    </div>`).join('');

  // Google Maps iframe - using placeholder URL as per constraints
  const mapUrl = content.google_maps_url ||
    `https://www.google.com/maps/embed/v1/place?key=YOUR_API_KEY&q=${encodeURIComponent(venueName + ', ' + venueCity)}`;

  return `<section class="evc-section evc-venue-location">
  <div class="evc-location-container">
    <div class="evc-location-info">
      <h2>${escapeHtml(content.heading || 'Event Location')}</h2>
      <div class="evc-venue-details">
        <h3>${venueName}</h3>
        <p class="evc-venue-address">${venueAddress}</p>
        <p class="evc-venue-city">${venueCity}</p>
        ${amenities ? `<div class="evc-venue-amenities">${amenities}</div>` : ''}
      </div>
    </div>
    <div class="evc-location-map">
      <iframe
        src="${escapeAttr(mapUrl)}"
        width="100%"
        height="400"
        style="border:0; border-radius: 12px;"
        allowfullscreen=""
        loading="lazy">
      </iframe>
    </div>
  </div>
</section>`;
}

function renderRegistrationCta(content, event) {
  return `<section class="evc-section evc-registration-cta">
  <div class="evc-cta-container">
    <h2>${escapeHtml(content.heading || 'Secure Your Spot')}</h2>
    <p>${escapeHtml(content.subtitle || 'Limited seats available - register now!')}</p>
    <a href="${escapeAttr(content.cta_url || '#register')}" class="evc-btn evc-btn-primary evc-cta-button">
      ${escapeHtml(content.cta_label || 'Register Now')}
    </a>
    <div class="evc-cta-trust-signals">
      <span>Free cancellation</span>
      <span>Instant confirmation</span>
      <span>QR ticket delivered by email</span>
    </div>
  </div>
</section>`;
}

function renderFaqAccordion(content, event) {
  const faqs = (content.faqs || []).map((faq, index) => `
    <div class="evc-faq-item">
      <div class="evc-faq-question" data-index="${index}">
        <h3>${escapeHtml(faq.question || '')}</h3>
        <button class="evc-faq-toggle" aria-expanded="false">
          <span class="evc-toggle-icon">+</span>
        </button>
      </div>
      <div class="evc-faq-answer">
        <p>${escapeHtml(faq.answer || '')}</p>
      </div>
    </div>`).join('');

  return `<section class="evc-section evc-faq-accordion">
  <div class="evc-faq-container">
    <h2>${escapeHtml(content.heading || 'Frequently Asked Questions')}</h2>
    <div class="evc-faq-list">
      ${faqs}
    </div>
  </div>
</section>`;
}

function renderFooter(content, event) {
  const linkItems = (content.links || [])
    .map(l => `<a href="${escapeAttr(l.url)}">${escapeHtml(l.label)}</a>`);
  const socialLinks = (content.social_links || [])
    .map(social => `
      <a href="${escapeAttr(social.url)}" class="evc-social-link" aria-label="${escapeHtml(social.platform || 'social')}">
        ${social.icon || (social.platform ? social.platform[0].toUpperCase() : '?')}
      </a>`).join('');

  return `<footer class="evc-section evc-footer">
  <div class="evc-footer-container">
    <div class="evc-footer-brand">
      ${event.logo_url ? `<img src="${escapeAttr(event.logo_url)}" alt="${escapeAttr(event.title)}" class="evc-footer-logo" />` : `<span class="evc-footer-logo-text">${escapeHtml(event.title)}</span>`}
      <p>${escapeHtml(event.description || 'Powered by evenclo.')}</p>
    </div>
    <nav class="evc-footer-nav">
      <div class="evc-footer-nav-column">
        <h3>${escapeHtml(content.nav_heading_1 || 'Company')}</h3>
        ${linkItems.slice(0, 3).join('')}
      </div>
      <div class="evc-footer-nav-column">
        <h3>${escapeHtml(content.nav_heading_2 || 'Resources')}</h3>
        ${linkItems.slice(3, 6).join('')}
      </div>
      <div class="evc-footer-nav-column">
        <h3>${escapeHtml(content.nav_heading_3 || 'Help')}</h3>
        ${linkItems.slice(6, 9).join('')}
      </div>
    </nav>
    <div class="evc-footer-social">
      ${socialLinks}
    </div>
    <div class="evc-footer-bottom">
      <span>&copy; ${new Date().getFullYear()} ${escapeHtml(event.title || 'Event')}. All rights reserved.</span>
      <span class="evc-powered-by">Powered by <a href="https://evenclo.com">evenclo</a></span>
    </div>
  </div>
</footer>`;
}

// UPDATED SECTION_RENDERERS with new sections
// renderFooter above takes (content, event) - event used for logo/title/copyright
const SECTION_RENDERERS = {
  header: renderHeader,
  countdown: renderCountdown,
  hero: renderHero,
  cta: renderCta,
  sponsors: renderSponsors,
  speakers: renderSpeakers,
  exhibitors: renderExhibitors,
  custom: renderCustom,
  footer: renderFooter,
  registration_form: renderRegistrationForm,
  // NEW SECTIONS
  navbar: renderNavbar,
  about_event: renderAboutEvent,
  stats_social_proof: renderStatsSocialProof,
  schedule_agenda: renderScheduleAgenda,
  workshops_services: renderWorkshopsServices,
  venue_location: renderVenueLocation,
  registration_cta: renderRegistrationCta,
  faq_accordion: renderFaqAccordion,
};

// Base styles every structured section relies on - the actual color
// values come from the --event-primary / --event-accent custom
// properties injected per-event, not hardcoded here.
const BASE_SECTION_CSS = `
:root { --event-primary: PRIMARY_PLACEHOLDER; --event-accent: ACCENT_PLACEHOLDER; }
* { box-sizing: border-box; }
body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; color: #1d1a24; }
.evc-section { padding: 48px 24px; max-width: 960px; margin: 0 auto; position: relative; overflow: hidden; }
.evc-btn { display: inline-block; padding: 10px 24px; border-radius: 8px; font-weight: 700; text-decoration: none; }
.evc-btn-primary { background: var(--event-accent); color: #1a1a1a; }
.evc-btn-outline { border: 2px solid var(--event-accent); color: var(--event-accent); background: transparent; }
.evc-btn-outline:hover { background: var(--event-accent); color: #1a1a1a; }

/* Navbar Styles */
.evc-navbar {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  z-index: 1000;
  background: rgba(15, 10, 26, 0.8);
  backdrop-filter: blur(12px);
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  transition: background 0.3s ease;
}
.evc-navbar.scrolled {
  background: rgba(15, 10, 26, 0.95);
}
.evc-navbar-container {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16px 24px;
  max-width: 960px;
  margin: 0 auto;
}
.evc-navbar-brand {
  display: flex;
  align-items: center;
  gap: 12px;
}
.evc-logo {
  height: 36px;
}
.evc-logo-text {
  color: #fff;
  font-weight: 700;
  font-size: 18px;
}
.evc-navbar-menu {
  display: flex;
  gap: 24px;
}
.evc-nav-link {
  color: #fff;
  text-decoration: none;
  font-weight: 500;
  font-size: 14px;
  opacity: 0.9;
  transition: opacity 0.2s ease;
}
.evc-nav-link:hover {
  opacity: 1;
}
.evc-navbar-cta {
  display: flex;
  align-items: center;
  gap: 16px;
}
.evc-navbar-toggle {
  display: none;
  flex-direction: column;
  justify-content: space-between;
  width: 24px;
  height: 18px;
  background: transparent;
  border: none;
  cursor: pointer;
  padding: 0;
}
.evc-navbar-toggle span {
  display: block;
  height: 2px;
  background: #fff;
  border-radius: 2px;
  transition: all 0.3s ease;
}
.evc-navbar-toggle.active span:nth-child(1) {
  transform: rotate(45deg) translate(5px, 5px);
}
.evc-navbar-toggle.active span:nth-child(2) {
  opacity: 0;
}
.evc-navbar-toggle.active span:nth-child(3) {
  transform: rotate(-45deg) translate(5px, -5px);
}

/* Hero Styles */
.evc-hero {
  text-align: center;
  padding: 80px 24px;
  background-size: cover;
  background-position: center;
  position: relative;
  overflow: hidden;
}
.evc-hero::before {
  content: '';
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  background: linear-gradient(135deg, var(--color-primary-dark) 0%, var(--color-primary) 50%, #8b5cf6 100%);
  opacity: 0.8;
}
.evc-hero-content {
  position: relative;
  z-index: 2;
  color: white;
}
.evc-hero-title {
  font-size: 40px;
  font-weight: 700;
  margin: 0 0 12px;
  line-height: 1.2;
}
.evc-hero-subtitle {
  font-size: 18px;
  color: #6b6577;
  margin: 0 0 24px;
  max-width: 600px;
  margin-left: auto;
  margin-right: auto;
}
.evc-hero-cta {
  display: inline-flex;
  gap: 16px;
  margin-top: 24px;
}
.evc-btn-primary {
  background: var(--event-accent);
  color: #1a1a1a;
  border: none;
  padding: 12px 24px;
  border-radius: 50px;
  font-weight: 700;
  cursor: pointer;
  transition: all 0.3s ease;
  box-shadow: 0 4px 15px rgba(255, 163, 69, 0.4);
}
.evc-btn-primary:hover {
  transform: translateY(-3px);
  box-shadow: 0 6px 20px rgba(255, 163, 69, 0.6);
}
.evc-btn-outline {
  border: 2px solid rgba(255, 255, 255, 0.5);
  color: white;
  background: transparent;
  padding: 12px 24px;
  border-radius: 50px;
  font-weight: 700;
  cursor: pointer;
  transition: all 0.3s ease;
}
.evc-btn-outline:hover {
  background: rgba(255, 255, 255, 0.1);
  color: white;
}

/* Hero Particle Effect */
.evc-hero-particles {
  position: absolute;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
  overflow: hidden;
}
.evc-hero-particle {
  position: absolute;
  background: rgba(255, 255, 255, 0.1);
  border-radius: 50%;
  pointer-events: none;
}

/* Countdown Styles */
.evc-countdown {
  text-align: center;
  padding: 32px 24px;
}
.evc-countdown-label {
  display: block;
  font-size: 13px;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: #6b6577;
  margin-bottom: 12px;
}
.evc-countdown-timer {
  display: flex;
  justify-content: center;
  gap: 20px;
}
.evc-countdown-unit {
  display: flex;
  flex-direction: column;
  align-items: center;
}
.evc-countdown-value {
  font-size: 32px;
  font-weight: 700;
  color: var(--event-primary);
}
.evc-countdown-unit-label {
  font-size: 11px;
  text-transform: uppercase;
  color: #6b6577;
}

/* About Event Styles */
.evc-about-event {
  position: relative;
  overflow: hidden;
}
.evc-about-container {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 48px;
  align-items: center;
}
.evc-about-content {
  max-width: 500px;
}
.evc-about-heading {
  font-size: 28px;
  font-weight: 700;
  margin-bottom: 24px;
}
.evc-about-description {
  font-size: 16px;
  line-height: 1.6;
  color: #6b6577;
  margin-bottom: 32px;
}
.evc-about-highlights {
  display: grid;
  gap: 24px;
}
.evc-about-highlight {
  display: flex;
  align-items: flex-start;
  gap: 16px;
}
.evc-highlight-icon {
  font-size: 24px;
  flex-shrink: 0;
}
.evc-highlight-text h3 {
  font-size: 18px;
  font-weight: 600;
  margin-bottom: 8px;
}
.evc-highlight-text p {
  font-size: 14px;
  line-height: 1.5;
  color: #6b6577;
}
.evc-about-visual-wrapper {
  position: relative;
  width: 100%;
  height: 400px;
  border-radius: 20px;
  overflow: hidden;
  box-shadow: 0 8px 32px rgba(0, 0, 0, 0.2);
}
.evc-about-visual {
  width: 100%;
  height: 100%;
  background-size: cover;
  background-position: center;
  transition: transform 0.5s ease;
}
.evc-about-visual:hover {
  transform: scale(1.05);
}
.evc-about-blob {
  width: 100%;
  height: 100%;
  background: linear-gradient(45deg, transparent 30%, rgba(98, 65, 133, 0.3) 50%, transparent 70%);
  position: relative;
  overflow: hidden;
}
.evc-about-blob::before,
.evc-about-blob::after {
  content: '';
  position: absolute;
  width: 200px;
  height: 200px;
  background: radial-gradient(circle, rgba(98, 65, 133, 0.2) 0%, transparent 70%);
  border-radius: 50%;
  animation: float 6s ease-in-out infinite;
}
.evc-about-blob::before {
  top: -50px;
  left: -50px;
  animation-delay: 0s;
}
.evc-about-blob::after {
  bottom: -50px;
  right: -50px;
  animation-delay: 3s;
}
@keyframes float {
  0%, 100% { transform: translateY(0px); }
  50% { transform: translateY(-20px); }
}

/* Stats Styles */
.evc-stats {
  position: relative;
  overflow: hidden;
}
.evc-stats::before {
  content: '';
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  background: linear-gradient(180deg, #0f0a1a 0%, #1a0f2e 100%);
  opacity: 0.9;
}
.evc-stats-container {
  position: relative;
  z-index: 2;
  color: white;
  text-align: center;
}
.evc-stats-heading {
  font-size: 28px;
  font-weight: 700;
  margin-bottom: 40px;
  color: white;
}
.evc-stats-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
  gap: 32px;
  max-width: 800px;
  margin: 0 auto;
}
.evc-stat-item {
  text-align: center;
  padding: 24px;
  background: rgba(255, 255, 255, 0.05);
  border-radius: 16px;
  backdrop-filter: blur(10px);
  border: 1px solid rgba(255, 255, 255, 0.08);
  transition: all 0.3s ease;
}
.evc-stat-item:hover {
  transform: translateY(-8px);
  background: rgba(255, 255, 255, 0.08);
  box-shadow: 0 8px 32px rgba(0, 0, 0, 0.2);
}
.evc-stat-number {
  font-size: 48px;
  font-weight: 800;
  line-height: 1;
  margin-bottom: 8px;
  color: white;
  font-variant-numeric: tabular-nums;
}
.evc-stat-label {
  font-size: 16px;
  font-weight: 500;
  opacity: 0.9;
}

/* Speakers Styles */
.evc-speakers {
  position: relative;
  overflow: hidden;
}
.evc-speakers-heading {
  font-size: 28px;
  font-weight: 700;
  text-align: center;
  margin-bottom: 40px;
  position: relative;
}
.evc-speakers-heading::after {
  content: '';
  position: absolute;
  bottom: -8px;
  left: 50%;
  transform: translateX(-50%);
  width: 60px;
  height: 4px;
  background: var(--event-accent);
  border-radius: 2px;
}
.evc-speaker-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: 24px;
  margin-top: 0;
}
.evc-speaker-card {
  background: white;
  border-radius: 16px;
  overflow: hidden;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.1);
  transition: transform 0.3s ease, box-shadow 0.3s ease;
  position: relative;
  overflow: hidden;
}
.evc-speaker-card:hover {
  transform: translateY(-8px);
  box-shadow: 0 8px 20px rgba(0, 0, 0, 0.15);
}
.evc-speaker-card::before {
  content: '';
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 4px;
  background: linear-gradient(90deg, transparent, var(--event-accent), transparent);
  opacity: 0;
  transition: opacity 0.3s ease;
}
.evc-speaker-card:hover::before {
  opacity: 1;
}
.evc-speaker-photo {
  width: 100%;
  height: 200px;
  background-size: cover;
  background-position: center;
  background-repeat: no-repeat;
}
.evc-speaker-photo-placeholder {
  background: #f0eef4;
  display: flex;
  align-items: center;
  justify-content: center;
}
.evc-speaker-name {
  font-size: 1.4rem;
  margin: 20px 15px 8px;
  color: var(--event-primary);
}
.evc-speaker-title {
  font-size: 1.1rem;
  color: #6b6577;
  margin: 0 15px 8px;
}
.evc-speaker-company {
  font-size: 0.9rem;
  color: #888;
  margin: 0 15px 12px;
}
.evc-speaker-socials {
  display: flex;
  justify-content: center;
  gap: 12px;
  margin: 0 15px 20px;
}
.evc-social-link {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  background: #eee;
  border-radius: 50%;
  color: #333;
  font-size: 1.2rem;
  transition: all 0.3s ease;
}
.evc-social-link:hover {
  background: var(--event-accent);
  color: white;
  transform: rotate(360deg);
}

/* Schedule Styles */
.evc-schedule-agenda {
  position: relative;
  overflow: hidden;
}
.evc-schedule-heading {
  font-size: 28px;
  font-weight: 700;
  text-align: center;
  margin-bottom: 40px;
  position: relative;
}
.evc-schedule-heading::after {
  content: '';
  position: absolute;
  bottom: -8px;
  left: 50%;
  transform: translateX(-50%);
  width: 60px;
  height: 4px;
  background: var(--event-accent);
  border-radius: 2px;
}
.evc-agenda-container {
  max-width: 900px;
  margin: 0 auto;
}
.evc-agenda-tabs {
  display: flex;
  justify-content: center;
  gap: 12px;
  margin-bottom: 32px;
  flex-wrap: wrap;
}
.evc-agenda-tab {
  background: transparent;
  border: 2px solid rgba(255, 255, 255, 0.2);
  color: rgba(255, 255, 255, 0.7);
  padding: 12px 24px;
  border-radius: 50px;
  cursor: pointer;
  font-weight: 600;
  transition: all 0.3s ease;
  font-size: 14px;
}
.evc-agenda-tab:hover, .evc-agenda-tab.evc-active {
  background: var(--event-accent);
  color: #1a1a1a;
  border-color: var(--event-accent);
}
.evc-agenda-day {
  display: none;
  animation: fadeIn 0.5s ease;
}
.evc-agenda-day.evc-active {
  display: block;
}
.evc-agenda-session {
  background: rgba(255, 255, 255, 0.05);
  border-radius: 12px;
  padding: 20px;
  margin-bottom: 16px;
  border-left: 3px solid transparent;
  transition: all 0.3s ease;
}
.evc-agenda-session:hover {
  background: rgba(255, 255, 255, 0.08);
  border-left-color: var(--event-accent);
  transform: translateX(4px);
}
.evc-session-time {
  display: inline-block;
  background: var(--event-accent);
  color: white;
  padding: 4px 12px;
  border-radius: 20px;
  font-size: 0.9rem;
  font-weight: 600;
  margin-bottom: 12px;
}
.evc-session-title {
  font-size: 1.4rem;
  margin-bottom: 8px;
  color: white;
}
.evc-session-speaker {
  font-size: 1rem;
  opacity: 0.8;
  margin-bottom: 8px;
}
.evc-session-description {
  font-size: 0.9rem;
  line-height: 1.5;
  opacity: 0.9;
}
.evc-session-track {
  display: inline-block;
  background: rgba(255, 255, 255, 0.1);
  color: white;
  padding: 4px 12px;
  border-radius: 20px;
  font-size: 0.8rem;
  font-weight: 500;
  text-transform: uppercase;
  letter-spacing: 0.5px;
}

/* Workshops Styles */
.evc-workshops-services {
  position: relative;
  overflow: hidden;
}
.evc-workshops-heading {
  font-size: 28px;
  font-weight: 700;
  text-align: center;
  margin-bottom: 24px;
}
.evc-workshops-subtitle {
  font-size: 16px;
  text-align: center;
  color: #6b6577;
  margin-bottom: 40px;
  max-width: 600px;
  margin-left: auto;
  margin-right: auto;
}
.evc-workshops-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
  gap: 24px;
}
.evc-workshop-card {
  background: rgba(255, 255, 255, 0.05);
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 16px;
  padding: 24px;
  backdrop-filter: blur(10px);
  transition: all 0.3s ease;
  position: relative;
  overflow: hidden;
}
.evc-workshop-card:hover {
  transform: translateY(-8px);
  background: rgba(255, 255, 255, 0.08);
  box-shadow: 0 8px 32px rgba(0, 0, 0, 0.15);
}
.evc-workshop-card::before {
  content: '';
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 3px;
  background: linear-gradient(90deg, transparent, var(--event-accent), transparent);
  opacity: 0;
  transition: opacity 0.3s ease;
}
.evc-workshop-card:hover::before {
  opacity: 1;
}
.evc-workshop-icon {
  font-size: 24px;
  margin-bottom: 16px;
  width: 48px;
  height: 48px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(255, 255, 255, 0.1);
  border-radius: 12px;
}
.evc-workshop-content h3 {
  font-size: 1.4rem;
  color: white;
  margin-bottom: 12px;
}
.evc-workshop-content p {
  font-size: 1rem;
  line-height: 1.5;
  color: rgba(255, 255, 255, 0.7);
  margin-bottom: 16px;
}
.evc-workshop-meta {
  display: flex;
  justify-content: space-between;
  font-size: 0.9rem;
  opacity: 0.8;
  flex-wrap: wrap;
  gap: 8px;
}
.evc-workshop-duration,
.evc-workshop-capacity {
  background: rgba(255, 255, 255, 0.1);
  padding: 4px 8px;
  border-radius: 12px;
}
.evc-workshop-cta {
  display: inline-block;
  margin-top: 16px;
  padding: 10px 20px;
  background: var(--event-accent);
  color: #1a1a1a;
  border: none;
  border-radius: 50px;
  font-weight: 600;
  cursor: pointer;
  transition: all 0.3s ease;
}
.evc-workshop-cta:hover {
  transform: translateY(-2px);
  box-shadow: 0 4px 12px rgba(255, 163, 69, 0.3);
}

/* Sponsors Styles */
.evc-sponsors {
  position: relative;
  overflow: hidden;
}
.evc-sponsors h2 {
  font-size: 26px;
  margin: 0 0 32px;
  text-align: center;
}
.evc-sponsor-tier {
  margin-bottom: 32px;
  text-align: center;
}
.evc-sponsor-tier-name {
  font-size: 14px;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: #6b6577;
  margin-bottom: 16px;
}
.evc-sponsor-logos {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 24px;
}
.evc-sponsor-logo {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 120px;
  height: 80px;
  background: white;
  border-radius: 12px;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.1);
  transition: transform 0.3s ease;
}
.evc-sponsor-logo:hover {
  transform: translateY(-5px);
}
.evc-sponsor-logo img {
  max-height: 48px;
  max-width: 100%;
  object-fit: contain;
  filter: grayscale(70%);
  opacity: 0.7;
  transition: all 0.3s ease;
}
.evc-sponsor-logo img:hover {
  filter: grayscale(0%);
  opacity: 1;
}

/* Venue Location Styles */
.evc-venue-location {
  position: relative;
  overflow: hidden;
}
.evc-location-container {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 48px;
  align-items: start;
}
.evc-location-info {
  max-width: 400px;
}
.evc-venue-details h3 {
  font-size: 1.8rem;
  margin-bottom: 12px;
  color: var(--event-primary);
}
.evc-venue-address,
.evc-venue-city {
  font-size: 1.1rem;
  color: #6b6577;
  margin-bottom: 8px;
}
.evc-venue-amenities {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  margin-top: 16px;
}
.amenity {
  display: flex;
  align-items: center;
  gap: 8px;
  background: rgba(255, 255, 255, 0.05);
  padding: 8px 12px;
  border-radius: 20px;
  backdrop-filter: blur(8px);
}
.evc-amenity-icon {
  font-size: 16px;
  flex-shrink: 0;
}
.evc-amenity-text {
  font-size: 0.9rem;
}
.evc-location-map {
  border-radius: 16px;
  overflow: hidden;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.1);
}
.evc-location-map iframe {
  width: 100%;
  height: 100%;
  border: 0;
}

/* Registration CTA Styles */
.evc-registration-cta {
  position: relative;
  overflow: hidden;
}
.evc-registration-cta::before {
  content: '';
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  background: linear-gradient(135deg, var(--color-accent) 0%, var(--color-primary) 100%);
}
.evc-cta-container {
  position: relative;
  z-index: 2;
  text-align: center;
  color: white;
  padding: 48px 24px;
}
.evc-cta-heading {
  font-size: 28px;
  font-weight: 700;
  margin-bottom: 16px;
}
.evc-cta-subtitle {
  font-size: 16px;
  opacity: 0.9;
  margin-bottom: 24px;
  max-width: 500px;
  margin-left: auto;
  margin-right: auto;
}
.evc-cta-button {
  display: inline-block;
  background: white;
  color: var(--event-primary);
  border: none;
  padding: 14px 32px;
  border-radius: 50px;
  font-weight: 700;
  font-size: 1.1rem;
  cursor: pointer;
  transition: all 0.3s ease;
  box-shadow: 0 4px 15px rgba(0, 0, 0, 0.2);
  position: relative;
  overflow: hidden;
}
.evc-cta-button::before {
  content: '';
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  background: rgba(0, 0, 0, 0.1);
  opacity: 0;
  transition: opacity 0.3s ease;
}
.evc-cta-button:hover::before {
  opacity: 0.1;
}
.evc-cta-button:active {
  transform: scale(0.95);
}
.evc-cta-trust-signals {
  display: flex;
  justify-content: center;
  gap: 24px;
  margin-top: 24px;
  flex-wrap: wrap;
}
.evc-cta-trust-signals span {
  font-size: 0.9rem;
  opacity: 0.8;
  display: flex;
  align-items: center;
  gap: 4px;
}
.evc-cta-trust-signals span::before {
  content: '•';
  font-size: 0.8rem;
}

/* FAQ Styles */
.evc-faq-accordion {
  position: relative;
  overflow: hidden;
}
.evc-faq-heading {
  font-size: 28px;
  font-weight: 700;
  text-align: center;
  margin-bottom: 24px;
}
.evc-faq-list {
  max-width: 600px;
  margin: 0 auto;
}
.evc-faq-item {
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  transition: background 0.2s ease;
}
.evc-faq-item:hover {
  background: rgba(255, 255, 255, 0.02);
}
.evc-faq-question {
  padding: 20px 24px;
  cursor: pointer;
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.evc-faq-question h3 {
  font-size: 1.2rem;
  margin: 0;
  color: white;
  flex-grow: 1;
}
.evc-faq-toggle {
  background: transparent;
  border: none;
  color: rgba(255, 255, 255, 0.5);
  font-size: 1.2rem;
  width: 24px;
  height: 24px;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: all 0.2s ease;
}
.evc-faq-toggle[aria-expanded="true"] {
  transform: rotate(180deg);
  color: var(--event-accent);
}
.evc-faq-answer {
  max-height: 0;
  overflow: hidden;
  transition: max-height 0.3s ease, opacity 0.3s ease;
  opacity: 0;
  padding: 0 24px 20px;
}
.evc-faq-answer[aria-hidden="false"] {
  max-height: 200px;
  opacity: 1;
  padding: 0 24px 20px;
}
.evc-faq-answer p {
  color: rgba(255, 255, 255, 0.7);
  line-height: 1.6;
  margin: 0;
}

/* Footer Styles - Updated to match new spec */
.evc-footer {
  position: relative;
  overflow: hidden;
  background: var(--color-bg);
  color: var(--color-text-primary);
  padding: 48px 0 24px;
}
.evc-footer-container {
  max-width: 960px;
  margin: 0 auto;
  display: grid;
  grid-template-columns: 1fr 1fr 1fr;
  gap: 32px;
  text-align: start;
}
@media (max-width: 768px) {
  .evc-footer-container {
    grid-template-columns: 1fr;
    gap: 24px;
    text-align: center;
  }
}
.evc-footer-brand {
  text-align: start;
}
@media (max-width: 768px) {
  .evc-footer-brand {
    text-align: center;
  }
}
.evc-footer-logo {
  height: 32px;
  margin-bottom: 16px;
}
.evc-footer-logo-text {
  font-size: 1.2rem;
  font-weight: 600;
}
.evc-footer-brand p {
  font-size: 0.9rem;
  opacity: 0.7;
  line-height: 1.5;
  margin-top: 8px;
}
.evc-footer-nav h3 {
  font-size: 1rem;
  font-weight: 600;
  margin-bottom: 16px;
  text-transform: uppercase;
  letter-spacing: 0.5px;
}
.evc-footer-nav a {
  display: block;
  color: var(--color-text-secondary);
  text-decoration: none;
  margin-bottom: 8px;
  font-size: 0.9rem;
  transition: color 0.2s ease;
}
.evc-footer-nav a:hover {
  color: var(--color-text-primary);
}
.evc-footer-social {
  display: flex;
  gap: 16px;
  justify-content: center;
}
.evc-social-link {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  background: rgba(255, 255, 255, 0.08);
  border-radius: 50%;
  color: var(--color-text-primary);
  font-size: 1.1rem;
  transition: all 0.3s ease;
}
.evc-social-link:hover {
  background: rgba(255, 255, 255, 0.15);
  transform: translateY(-2px);
}
.evc-footer-bottom {
  margin-top: 32px;
  padding-top: 24px;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 16px;
  font-size: 0.85rem;
  opacity: 0.6;
}
@media (max-width: 480px) {
  .evc-footer-bottom {
    flex-direction: column;
    text-align: center;
  }
}
.evc-powered-by a {
  color: var(--color-text-primary);
  text-decoration: none;
  font-weight: 500;
}
.evc-powered-by a:hover {
  text-decoration: underline;
}

/* ANIMATIONS */
@keyframes fadeIn {
  from { opacity: 0; transform: translateY(20px); }
  to { opacity: 1; transform: translateY(0); }
}
@keyframes slideUp {
  from { opacity: 0; transform: translateY(30px); }
  to { opacity: 1; transform: translateY(0); }
}
@keyframes pulse {
  0% { transform: scale(1); }
  50% { transform: scale(1.05); }
  100% { transform: scale(1); }
}
@keyframes breathe {
  0% { transform: scale(1); }
  50% { transform: scale(1.04); }
  100% { transform: scale(1); }
}
@keyframes countUp {
  from { opacity: 0; transform: translateY(10px); }
  to { opacity: 1; transform: translateY(0); }
}
@keyframes staggerFadeUp {
  from { opacity: 0; transform: translateY(20px); }
  to { opacity: 1; transform: translateY(0); }
}

/* RESPONSIVE DESIGN */
@media (max-width: 768px) {
  .evc-hero-title {
    font-size: 2.5rem;
  }
  .evc-hero-subtitle {
    font-size: 1.2rem;
  }
  .evc-section-title {
    font-size: 2rem;
  }
  .evc-about-container {
    grid-template-columns: 1fr;
  }
  .evc-location-container {
    grid-template-columns: 1fr;
  }
  .evc-navbar-menu {
    position: fixed;
    top: 70px;
    left: 0;
    right: 0;
    bottom: 0;
    background: rgba(15, 10, 26, 0.95);
    backdrop-filter: blur(12px);
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 24px;
    transform: translateX(100%);
    transition: transform 0.3s ease;
    z-index: 999;
  }
  .evc-navbar-menu.open {
    transform: translateX(0);
  }
  .evc-navbar-toggle {
    display: flex;
  }
}

/* PREFERS-REDUCED-MOTION */
@media (prefers-reduced-motion: reduce) {
  * {
    animation-duration: 0.001ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.001ms !important;
    scroll-behavior: auto !important;
  }
  .evc-hero-particle {
    animation: none !important;
    transition: none !important;
  }
}
`;

const COUNTDOWN_SCRIPT = `
(function() {
  function pad(n) { return String(n).padStart(2, '0'); }
  function tick(el, target) {
    var diff = Math.max(0, Math.floor((target - Date.now()) / 1000));
    if (diff === 0) {
      var label = el.getAttribute('data-live-label');
      el.querySelector('.evc-countdown-label').textContent = label;
      el.querySelector('.evc-countdown-timer').style.display = 'none';
      return;
    }
    var d = Math.floor(diff / 86400);
    var h = Math.floor((diff % 86400) / 3600);
    var m = Math.floor((diff % 3600) / 60);
    var s = diff % 60;
    el.querySelector('[data-unit="days"]').textContent = d;
    el.querySelector('[data-unit="hours"]').textContent = pad(h);
    el.querySelector('[data-unit="minutes"]').textContent = pad(m);
    el.querySelector('[data-unit="seconds"]').textContent = pad(s);
    setTimeout(function() { tick(el, target); }, 1000);
  }
  document.querySelectorAll('.evc-countdown[data-starts-at]').forEach(function(el) {
    var target = new Date(el.getAttribute('data-starts-at')).getTime();
    tick(el, target);
  });
})();
`;

export function renderPageHtml(page, event, sections) {
  const primaryColor = escapeCss(event.primary_color, '#6c47ff');
  const accentColor = escapeCss(event.accent_color, '#00d4ff');

  const sectionsHtml = sections.map(section => {
    if (section.override_html != null) return section.override_html;
    const renderer = SECTION_RENDERERS[section.type];
    if (!renderer) return `<!-- unknown section type: ${escapeHtml(section.type)} -->`;
    const content = typeof section.content === 'string'
      ? JSON.parse(section.content)
      : (section.content || {});
    return renderer(content, event);
  }).join('\n');

  // Base styles every structured section relies on - the actual color
  // values come from the --event-primary / --event-accent custom
  // properties injected per-event, not hardcoded here.
  const baseCss = BASE_SECTION_CSS
    .replace('PRIMARY_PLACEHOLDER', primaryColor)
    .replace('ACCENT_PLACEHOLDER', accentColor);

// Collect per-section CSS/JS overrides (only present when that section
// is in override mode) and hoist them into the page-level style/script
// tags, after the base structured CSS so overrides can win on specificity.
const overrideCss = sections.filter(s => s.override_css).map(s => s.override_css).join('\n');
const overrideJs = sections.filter(s => s.override_js).map(s => s.override_js).join('\n');

const needsCountdownScript = sections.some(
  s => s.type === 'countdown' && s.override_html == null && event.starts_at
);

return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${escapeHtml(page.title)} — ${escapeHtml(event.title)}</title>
<style>
${baseCss}
${overrideCss}
</style>
</head>
<body>
${sectionsHtml}
${needsCountdownScript ? `<script>${COUNTDOWN_SCRIPT}</script>` : ''}
${overrideJs ? `<script>${overrideJs}</script>` : ''}
</body>
</html>`;
}

// Convenience wrapper so server.js can call renderPage(page, sections, event)
// with the same argument order it already uses.
export function renderPage(page, sections, event) {
  return renderPageHtml(page, event, sections);
}

// Fetches a page by event + slug and its ordered sections in one go.
// Returns { page, sections } or null if no matching page found.
// slug '' matches the homepage (is_homepage = true).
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

// Returns true if this event has any structured pages (event_pages rows),
// which determines whether the public renderer uses renderPageHtml or the
// legacy landing-template.js blob renderer.
export async function hasSectionPages(pool, eventId) {
  const { rows } = await pool.query(
    `SELECT 1 FROM event_pages WHERE event_id = $1 LIMIT 1`,
    [eventId]
  );
  return rows.length > 0;
}

// Seeds the default two-page template (Home + Register) for a newly
// created event, inserting pages and sections in the same transaction
// the caller opened. client must be a pg PoolClient with an active BEGIN.
export async function seedDefaultTemplate(client, eventId) {
  // --- Home page ---
  const { rows: homeRows } = await client.query(
    `INSERT INTO event_pages (event_id, slug, title, is_homepage, sort_order)
     VALUES ($1, '', 'Home', true, 0)
     RETURNING id`,
    [eventId]
  );
  const homePageId = homeRows[0].id;

  const homeSections = [
    { type: 'navbar',       sort_order: 0, content: { cta_button_label: 'Register', cta_button_url: '#register' } },
    { type: 'hero',         sort_order: 1, content: { title: '', subtitle: '', cta_label: 'Register Now', cta_url: '/register' } },
    { type: 'about_event',  sort_order: 2, content: { heading: 'About the Event', highlights: [] } },
    { type: 'countdown',    sort_order: 3, content: { label: 'Event starts in', live_label: 'Event is live!' } },
    { type: 'speakers',     sort_order: 4, content: { heading: 'Speakers', people: [] } },
    { type: 'schedule_agenda', sort_order: 5, content: { heading: 'Schedule', days: [] } },
    { type: 'sponsors',     sort_order: 6, content: { heading: 'Our Sponsors', tiers: [] } },
    { type: 'venue_location', sort_order: 7, content: { heading: 'Event Location' } },
    { type: 'registration_cta', sort_order: 8, content: { heading: 'Secure Your Spot', cta_label: 'Register Now', cta_url: '/register' } },
    { type: 'footer',       sort_order: 9, content: { links: [], social_links: [] } },
  ];

  for (const s of homeSections) {
    await client.query(
      `INSERT INTO event_sections (page_id, type, sort_order, content)
       VALUES ($1, $2, $3, $4)`,
      [homePageId, s.type, s.sort_order, JSON.stringify(s.content)]
    );
  }

  // --- Register page ---
  const { rows: regRows } = await client.query(
    `INSERT INTO event_pages (event_id, slug, title, is_homepage, sort_order)
     VALUES ($1, 'register', 'Register', false, 1)
     RETURNING id`,
    [eventId]
  );
  const regPageId = regRows[0].id;

  const regSections = [
    { type: 'navbar',            sort_order: 0, content: {} },
    { type: 'registration_form', sort_order: 1, content: { heading: 'Register', success_message: "You're registered! Check your email for your confirmation and QR ticket." } },
    { type: 'footer',            sort_order: 2, content: { links: [], social_links: [] } },
  ];

  for (const s of regSections) {
    await client.query(
      `INSERT INTO event_sections (page_id, type, sort_order, content)
       VALUES ($1, $2, $3, $4)`,
      [regPageId, s.type, s.sort_order, JSON.stringify(s.content)]
    );
  }
}