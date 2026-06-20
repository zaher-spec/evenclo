// Server-side rendering for the structured, section-based landing page
// system (event_pages / event_sections tables). Kept separate from
// landing-template.js, which remains the legacy single-blob renderer for
// events not yet migrated to this system - see hasSectionPages() below for
// how callers decide which renderer to use.

function escapeHtml(str) {
  if (str == null) return '';
  return String(str).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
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
        wrap.innerHTML = '<label>' + field.label + '</label><select' + (field.required ? ' required' : '') + '><option value="">Select\u2026</option>' + options + '</select>';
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
}

function renderFooter(content) {
  const links = (content.links || [])
    .map(l => `<a href="${escapeAttr(l.url)}">${escapeHtml(l.label)}</a>`)
    .join('');
  return `<footer class="evc-section evc-footer">
  <span>${escapeHtml(content.text || 'Powered by evenclo.')}</span>
  <nav class="evc-footer-links">${links}</nav>
</footer>`;
}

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
};

/**
 * Renders a single section row to an HTML string. If the section has a
 * non-null override_html, that's used INSTEAD of the structured content
 * renderer (override is all-or-nothing per section, not layered on top -
 * confirmed in spec). override_css/override_js are collected separately
 * by the caller (renderPage) since they need to be hoisted into the
 * page-level <style>/<script>, not inlined per-section.
 */
function renderSection(section, event) {
  if (section.override_html != null) {
    return section.override_html;
  }
  const renderer = SECTION_RENDERERS[section.type];
  if (!renderer) {
    console.error(`Unknown section type "${section.type}" (section id ${section.id}) - skipping`);
    return '';
  }
  return renderer(section.content || {}, event);
}

// Base styles every structured section relies on - the actual color
// values come from the --event-primary / --event-accent custom
// properties injected per-event, not hardcoded here.
const BASE_SECTION_CSS = `
:root { --event-primary: PRIMARY_PLACEHOLDER; --event-accent: ACCENT_PLACEHOLDER; }
* { box-sizing: border-box; }
body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; color: #1d1a24; }
.evc-section { padding: 48px 24px; max-width: 960px; margin: 0 auto; }
.evc-btn { display: inline-block; padding: 10px 24px; border-radius: 8px; font-weight: 700; text-decoration: none; }
.evc-btn-primary { background: var(--event-accent); color: #1a1a1a; }

.evc-header { background: var(--event-primary); padding: 16px 24px; max-width: none; }
.evc-header-inner { max-width: 960px; margin: 0 auto; display: flex; align-items: center; justify-content: space-between; }
.evc-logo { height: 36px; }
.evc-logo-text { color: #fff; font-weight: 700; font-size: 18px; }
.evc-nav { display: flex; gap: 20px; }
.evc-nav-link { color: #fff; text-decoration: none; font-size: 14px; opacity: 0.9; }
.evc-nav-link:hover { opacity: 1; }

.evc-countdown { text-align: center; padding: 32px 24px; }
.evc-countdown-label { display: block; font-size: 13px; text-transform: uppercase; letter-spacing: 0.05em; color: #6b6577; margin-bottom: 12px; }
.evc-countdown-timer { display: flex; justify-content: center; gap: 20px; }
.evc-countdown-unit { display: flex; flex-direction: column; align-items: center; }
.evc-countdown-value { font-size: 32px; font-weight: 700; color: var(--event-primary); }
.evc-countdown-unit-label { font-size: 11px; text-transform: uppercase; color: #6b6577; }

.evc-hero { text-align: center; padding: 80px 24px; background-size: cover; background-position: center; }
.evc-hero-title { font-size: 40px; font-weight: 700; margin: 0 0 12px; }
.evc-hero-subtitle { font-size: 18px; color: #6b6577; margin: 0 0 24px; }

.evc-cta { text-align: center; }
.evc-cta h2 { font-size: 28px; margin: 0 0 12px; }

.evc-sponsors h2, .evc-speakers h2, .evc-exhibitors h2 { text-align: center; font-size: 26px; margin: 0 0 32px; }
.evc-sponsor-tier { margin-bottom: 32px; text-align: center; }
.evc-sponsor-tier-name { font-size: 14px; text-transform: uppercase; letter-spacing: 0.05em; color: #6b6577; margin-bottom: 16px; }
.evc-sponsor-logos { display: flex; flex-wrap: wrap; justify-content: center; gap: 24px; }
.evc-sponsor-logo img { height: 48px; }

.evc-speaker-grid, .evc-exhibitor-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 24px; }
.evc-speaker-card { text-align: center; }
.evc-speaker-photo { width: 120px; height: 120px; border-radius: 50%; object-fit: cover; margin: 0 auto 12px; }
.evc-speaker-photo-placeholder { background: #f0eef4; }
.evc-speaker-name { font-size: 16px; margin: 0 0 4px; }
.evc-speaker-title { font-size: 13px; color: #6b6577; margin: 0 0 8px; }
.evc-speaker-bio { font-size: 13px; color: #6b6577; }
.evc-speaker-socials { display: flex; justify-content: center; gap: 10px; margin-top: 8px; }
.evc-speaker-social { font-size: 12px; color: var(--event-primary); text-decoration: none; }

.evc-exhibitor-card { display: block; text-decoration: none; color: inherit; border: 1px solid #e3e0ea; border-radius: 10px; padding: 20px; text-align: center; }
.evc-exhibitor-logo { height: 40px; margin-bottom: 12px; }

.evc-footer { background: #f7f6f9; text-align: center; padding: 32px 24px; max-width: none; }
.evc-footer-links { display: flex; justify-content: center; gap: 16px; margin-top: 8px; }
.evc-footer-links a { color: #6b6577; font-size: 12px; text-decoration: none; }

.evc-registration { max-width: 480px; }
.evc-registration-heading { text-align: center; font-size: 26px; margin: 0 0 24px; }
.evc-reg-form { text-align: left; }
.evc-field { margin-bottom: 16px; }
.evc-field label { display: block; font-size: 13px; margin-bottom: 4px; color: #6b6577; }
.evc-field input, .evc-field select { width: 100%; padding: 9px 12px; border-radius: 6px; border: 1px solid #e3e0ea; font-size: 14px; font-family: inherit; }
.evc-reg-submit { display: block; width: 100%; margin-top: 8px; }
.evc-reg-error { color: #c0392b; font-size: 13px; margin-top: 10px; display: none; }
.evc-reg-success { display: none; text-align: center; }
`;

const COUNTDOWN_SCRIPT = `
(function() {
  document.querySelectorAll('.evc-countdown[data-starts-at]').forEach(function(el) {
    var target = new Date(el.dataset.startsAt).getTime();
    var liveLabel = el.dataset.liveLabel;
    function tick() {
      var diff = target - Date.now();
      if (diff <= 0) {
        el.querySelector('.evc-countdown-label').textContent = liveLabel;
        el.querySelector('.evc-countdown-timer').style.display = 'none';
        clearInterval(timer);
        return;
      }
      var s = Math.floor(diff / 1000);
      var d = Math.floor(s / 86400); s -= d * 86400;
      var h = Math.floor(s / 3600); s -= h * 3600;
      var m = Math.floor(s / 60); s -= m * 60;
      el.querySelector('[data-unit="days"]').textContent = d;
      el.querySelector('[data-unit="hours"]').textContent = h;
      el.querySelector('[data-unit="minutes"]').textContent = m;
      el.querySelector('[data-unit="seconds"]').textContent = s;
    }
    tick();
    var timer = setInterval(tick, 1000);
  });
})();
`;

/**
 * Renders a full HTML document for one page (a row from event_pages,
 * with its event_sections already loaded and sorted by sort_order).
 */
export function renderPage(page, sections, event) {
  const primaryColor = escapeCss(event.primary_color, '#624185');
  const accentColor = escapeCss(event.accent_color, '#FFA345');

  const sectionsHtml = sections.map(s => renderSection(s, event)).join('\n');

  // Collect per-section CSS/JS overrides (only present when that section
  // is in override mode) and hoist them into the page-level style/script
  // tags, after the base structured CSS so overrides can win on specificity.
  const overrideCss = sections.filter(s => s.override_css).map(s => s.override_css).join('\n');
  const overrideJs = sections.filter(s => s.override_js).map(s => s.override_js).join('\n');

  const baseCss = BASE_SECTION_CSS
    .replace('PRIMARY_PLACEHOLDER', primaryColor)
    .replace('ACCENT_PLACEHOLDER', accentColor);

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

/**
 * Checks whether an event has been migrated to the new section-based page
 * system (i.e. has at least one row in event_pages) or should still use
 * the legacy landing_page JSONB renderer. Takes a pg pool and event id;
 * returns a boolean.
 */
export async function hasSectionPages(pool, eventId) {
  const { rows } = await pool.query(
    `SELECT 1 FROM event_pages WHERE event_id = $1 LIMIT 1`,
    [eventId]
  );
  return rows.length > 0;
}

/**
 * Default multi-page template, seeded onto every newly created event.
 * Two pages: the homepage (richer than before - sponsors/speakers/CTA in
 * addition to header/countdown/hero/footer) and a dedicated Register page
 * hosting the registration_form section. Both pages' header sections link
 * to each other so the default site is navigable without the tenant
 * adding anything manually.
 *
 * Exported as data (not auto-run) so callers/tests can inspect the shape
 * directly - seedDefaultTemplate() below does the actual DB writes.
 */
export const DEFAULT_TEMPLATE_PAGES = [
  {
    slug: '',
    title: 'Home',
    sections: [
      { type: 'header', content: { nav_links: [{ label: 'Register', page_slug: 'register' }] } },
      { type: 'countdown', content: { label: 'Event starts in', live_label: 'Event is live' } },
      { type: 'hero', content: { title: '', subtitle: '', cta_label: 'Register Now', cta_url: '/register' } },
      { type: 'sponsors', content: { heading: 'Our Sponsors', tiers: [] } },
      { type: 'speakers', content: { heading: 'Speakers', people: [] } },
      { type: 'cta', content: { heading: "Don't miss out", body: 'Register today to secure your spot.', button_label: 'Register Now', button_url: '/register' } },
      { type: 'footer', content: { text: 'Powered by evenclo.', links: [{ label: 'Register', url: '/register' }] } },
    ],
  },
  {
    slug: 'register',
    title: 'Register',
    sections: [
      { type: 'header', content: { nav_links: [{ label: 'Home', page_slug: '' }] } },
      { type: 'registration_form', content: { heading: 'Register', success_message: "You're registered. Check your email for confirmation." } },
      { type: 'footer', content: { text: 'Powered by evenclo.', links: [] } },
    ],
  },
];

/**
 * Creates the default multi-page template (event_pages + event_sections
 * rows for every page in DEFAULT_TEMPLATE_PAGES) for a newly created
 * event, using the given client (so callers can run this inside their own
 * transaction alongside the events INSERT - see routes/tenant.js
 * POST /events). Does NOT manage the transaction itself (no BEGIN/COMMIT
 * here) - that's the caller's responsibility. Returns the created
 * homepage row (matches the old seedDefaultHomepage's return shape, for
 * any caller that only needs that).
 */
export async function seedDefaultTemplate(client, eventId) {
  let homepage = null;
  for (let pageIndex = 0; pageIndex < DEFAULT_TEMPLATE_PAGES.length; pageIndex++) {
    const pageTemplate = DEFAULT_TEMPLATE_PAGES[pageIndex];
    const { rows: pageRows } = await client.query(
      `INSERT INTO event_pages (event_id, slug, title, is_homepage, sort_order)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING *`,
      [eventId, pageTemplate.slug, pageTemplate.title, pageTemplate.slug === '', pageIndex]
    );
    const page = pageRows[0];
    if (page.is_homepage) homepage = page;

    for (let i = 0; i < pageTemplate.sections.length; i++) {
      const section = pageTemplate.sections[i];
      await client.query(
        `INSERT INTO event_sections (page_id, type, sort_order, content)
         VALUES ($1, $2, $3, $4)`,
        [page.id, section.type, i, JSON.stringify(section.content)]
      );
    }
  }
  return homepage;

  return page;
}

/**
 * Loads a specific page (by event id + page slug) along with its sections,
 * ordered correctly. Returns null if no such page exists for this event -
 * callers should treat that as a 404, not fall back to the homepage.
 */
export async function loadPage(pool, eventId, pageSlug) {
  const { rows: pageRows } = await pool.query(
    `SELECT * FROM event_pages WHERE event_id = $1 AND slug = $2`,
    [eventId, pageSlug]
  );
  if (!pageRows.length) return null;
  const page = pageRows[0];

  const { rows: sections } = await pool.query(
    `SELECT * FROM event_sections WHERE page_id = $1 ORDER BY sort_order ASC`,
    [page.id]
  );

  return { page, sections };
}
