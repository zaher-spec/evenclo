// section-renderer.js
// Server-side renderer for the structured event landing page system.
// Exports: renderPage, renderPageHtml, loadPage, hasSectionPages, seedDefaultTemplate

import { showsPoweredBy } from './lib/client-hosts.js';
import { getTemplate, DEFAULT_TEMPLATE_KEY } from './templates/site-templates.js';
import { t, fontFor, localeFor, mergeI18n, localize } from './i18n.js';
import { scriptJson } from './script-json.js';
import { SECTIONS } from './section-registry.js';
import { matchVariant, applyVariant, editableFields } from './landing-variants.js';
import { annotate, cleanDocument, scopeCss, scopeStyles } from './custom-code.js';

// ---------- helpers ----------

function escapeHtml(str) {
  if (str == null) return '';
  return String(str).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}
function escapeAttr(str) { return escapeHtml(str); }
function escapeCss(value, fallback) {
  const cleaned = String(value || '').replace(/[^#0-9a-fA-F]/g, '');
  return cleaned || fallback;
}
// ---------- editor-mode inline-edit binding ----------
// When rendering for the visual editor, ef(path) emits a data-evc-field
// attribute so the in-iframe bridge can make that element contenteditable
// and post value changes back to the editor, keyed by content path.
let EDITOR_MODE = false;
function ef(path) {
  return EDITOR_MODE ? ` data-evc-field="${escapeAttr(path)}"` : '';
}

// ---------- language ----------
// Same module-level-flag pattern as EDITOR_MODE above: renderPageHtml sets it
// and resets it, and every renderer below is synchronous, so no request can
// observe another's language. Keeping it out of the signatures avoids threading
// a third argument through ~25 render functions that mostly don't need it.
//
// T() is applied around the WHOLE `content.x || 'Default'` expression, not just
// the fallback. That is deliberate: a section seeded from a site template has
// the English default sitting in `content`, so translating the resolved value
// covers both the fallback and the seeded default, with no data backfill.
// Tenant-authored text that isn't a known default passes through unchanged and
// is translated from content.i18n.ar instead (applied by mergeI18n).
let LANG = 'en';
function T(s) { return t(LANG, s); }

// Read-only rendering. The two sections that embed a live widget (registration,
// exhibit apply) propagate it into their iframe URL, so a page shown as a demo
// somewhere else — the marketing site's services strip, a sales deck — can be
// clicked through without creating a registrant or an application on a real
// event. renderFormHtml/renderExhibitHtml already implement the actual guard;
// this only carries the flag across the page -> section -> widget boundary.
let PREVIEW = false;
// Where embedded widgets (/register, /exhibit, /jobs...) load from. Empty on the
// event's own host; the editor preview is served from the dashboard host, which
// has none of those routes, so it passes the event's origin.
let EMBED_ORIGIN = '';

function escapeCssFont(value, fallback) {
  // Allow letters, digits, spaces, commas, dashes, plus signs for Google Fonts
  const cleaned = String(value || '').replace(/[^a-zA-Z0-9 ,+\-_]/g, '');
  return cleaned || fallback;
}

// Format a timestamptz to a short local time (HH:MM), honouring the event's
// timezone when available. Returns '' for null/invalid input.
function fmtTime(value, event) {
  if (!value) return '';
  const d = new Date(value);
  if (isNaN(d.getTime())) return '';
  try {
    const opts = { hour: '2-digit', minute: '2-digit' };
    if (event && event.timezone) opts.timeZone = event.timezone;
    return d.toLocaleTimeString(localeFor(LANG), opts);
  } catch (e) {
    return d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
  }
}

// ---------- per-section renderers ----------

function renderNavbar(content, event) {
  const logo = event.logo_url
    ? `<img src="${escapeAttr(event.logo_url)}" alt="${escapeAttr(event.title)}" class="evc-logo" />`
    : `<span class="evc-logo-text">${escapeHtml(event.title)}</span>`;
  const navLinks = (content.nav_links || [])
    .map(l => {
      // Accept '#anchor', absolute URLs, or a bare page slug
      const raw = String(l.page_slug || '').trim();
      const href = (raw.startsWith('#') || raw.startsWith('/') || raw.startsWith('http')) ? raw : `/${raw}`;
      return `<a href="${escapeAttr(href)}" class="evc-nav-link">${escapeHtml(T(l.label))}</a>`;
    })
    .join('');
  // A conference header usually has two: the ask ("get tickets") and the
  // secondary door ("apply to speak", "become a sponsor").
  const cta2 = content.cta2_button_label
    ? `<a href="${escapeAttr(content.cta2_button_url || '#')}" class="evc-btn evc-btn-ghost evc-nav-cta evc-nav-cta2">${escapeHtml(T(content.cta2_button_label))}</a>`
    : '';
  const cta = cta2 + (content.cta_button_label
    ? `<a href="${escapeAttr(content.cta_button_url || '/register')}" class="evc-btn evc-btn-primary evc-nav-cta">${escapeHtml(T(content.cta_button_label))}</a>`
    : '');
  const toggle = langToggleHtml(event);
  return `<header class="evc-navbar" role="banner">
  <div class="evc-navbar-inner">
    <a href="/" class="evc-navbar-brand">${logo}</a>
    <nav class="evc-navbar-menu" aria-label="${escapeAttr(T('Main navigation'))}">${navLinks}</nav>
    <div class="evc-navbar-actions">
      ${toggle}
      ${cta}
      <button class="evc-hamburger" aria-label="${escapeAttr(T('Open menu'))}" aria-expanded="false" aria-controls="evc-mobile-menu">
        <span></span><span></span><span></span>
      </button>
    </div>
  </div>
  <div class="evc-mobile-menu" id="evc-mobile-menu" aria-hidden="true">
    ${navLinks}
    ${cta}
    ${toggle}
  </div>
</header>`;
}

// The visitor-facing language switch. A plain link that flips ?lang= on the
// current URL — no JS, so it works before hydration and on a cached page. The
// server sets the evc_lang cookie from that param, which is what carries the
// choice through the registration POST and the payment redirect, neither of
// which comes back with our query string attached.
function langToggleHtml(event) {
  if (!event || event.arabic_enabled === false) return '';
  const to = LANG === 'ar' ? 'en' : 'ar';
  const label = to === 'ar' ? 'العربية' : 'English';
  return `<a href="?lang=${to}" class="evc-lang-toggle" rel="nofollow" hreflang="${to}"`
    + ` aria-label="${escapeAttr(t(to, to === 'ar' ? 'Arabic' : 'English'))}">${escapeHtml(label)}</a>`;
}

function renderHero(content, event) {
  const hasVideo = !!content.video_url;
  const hasImage = !!content.background_image_url;
  const bgStyle = hasImage && !hasVideo
    ? ` style="--evc-hero-bg:url('${escapeAttr(content.background_image_url)}')"` : '';
  const videoHtml = hasVideo
    ? `<video class="evc-hero-video" autoplay muted loop playsinline>
        <source src="${escapeAttr(content.video_url)}" type="video/mp4">
       </video>` : '';
  // One badge became a row of them: "third edition" and "12–14 Nov" and "early
  // bird ends 31 Aug" are three different facts and a hero usually wants all
  // three. badge_text still works and normalizeSection lifts it into pills[].
  const pills = Array.isArray(content.pills) && content.pills.length
    ? content.pills
    : (content.badge_text ? [{ text: content.badge_text }] : []);
  const pillsHtml = pills.length ? `<div class="evc-hero-pills">${pills.map((p, i) => {
    const tone = ['hot', 'live'].includes(p.style) ? ` evc-pill--${p.style}` : '';
    const dot = p.style === 'live' ? '<span class="evc-pill-dot" aria-hidden="true"></span>' : '';
    const path = Array.isArray(content.pills) && content.pills.length ? `pills.${i}.text` : 'badge_text';
    return `<span class="evc-hero-badge${tone}"${ef(path)}>${dot}${escapeHtml(T(p.text || ''))}</span>`;
  }).join('')}</div>` : '';
  // Typed meta wins over the derived date/venue line — an event whose "where"
  // is "4 stages · 2 workshop halls" can say so.
  const typedMeta = Array.isArray(content.meta) ? content.meta.filter(Boolean) : [];
  const meta = typedMeta.length
    ? typedMeta.map((m, i) => `<span class="evc-hero-meta-item"${ef(`meta.${i}`)}>${escapeHtml(T(m))}</span>`)
    : [];
  if (!typedMeta.length) {
    if (event.starts_at) {
      const d = new Date(event.starts_at);
      meta.push(`<span class="evc-hero-meta-item">📅 ${d.toLocaleDateString(localeFor(LANG),{month:'long',day:'numeric',year:'numeric'})}</span>`);
    }
    if (event.venue_city) meta.push(`<span class="evc-hero-meta-item">📍 ${escapeHtml([event.venue_name, event.venue_city].filter(Boolean).join(', '))}</span>`);
  }
  const cta1 = content.cta_label
    ? `<a href="${escapeAttr(content.cta_url || '/register')}" class="evc-btn evc-btn-primary evc-btn-lg"><span${ef('cta_label')}>${escapeHtml(content.cta_label)}</span></a>` : '';
  const cta2 = content.cta2_label
    ? `<a href="${escapeAttr(content.cta2_url || '#about')}" class="evc-btn evc-btn-ghost evc-btn-lg"><span${ef('cta2_label')}>${escapeHtml(content.cta2_label)}</span></a>` : '';
  // A title typed across two lines stays two lines, which is also what the
  // "outline every line after the first" type treatment needs to target.
  const rawTitle = content.title || event.title || '';
  const title = rawTitle.includes('\n')
    ? rawTitle.split('\n').filter(Boolean).map(l => `<span class="evc-hero-line">${escapeHtml(l)}</span>`).join('')
    : escapeHtml(rawTitle);
  const clock = content.countdown && event.starts_at
    ? `<div class="evc-hero-clock" data-starts-at="${escapeAttr(new Date(event.starts_at).toISOString())}" data-live-label="${escapeAttr(T(content.live_label || 'The event is live!'))}">${countdownUnitsHtml(false)}</div>`
    : '';
  return `<section class="evc-hero${hasVideo ? ' evc-hero--video' : ''}"${bgStyle} aria-label="Hero">
  ${videoHtml}
  <div class="evc-hero-overlay"></div>
  <div class="evc-hero-content">
    ${pillsHtml}
    <h1 class="evc-hero-title"${ef('title')}>${title}</h1>
    ${content.subtitle ? `<p class="evc-hero-subtitle"${ef('subtitle')}>${escapeHtml(content.subtitle)}</p>` : ''}
    ${meta.length ? `<div class="evc-hero-meta">${meta.join('')}</div>` : ''}
    ${cta1 || cta2 ? `<div class="evc-hero-ctas">${cta1}${cta2}</div>` : ''}
    ${content.micro ? `<p class="evc-hero-micro"${ef('micro')}>${escapeHtml(T(content.micro))}</p>` : ''}
    ${clock}
  </div>
  ${content.scroll_cue ? `<div class="evc-hero-cue"${ef('scroll_cue')}>${escapeHtml(T(content.scroll_cue))}</div>` : ''}
</section>`;
}

function renderAboutEvent(content, event) {
  const highlights = (content.highlights || []).map((h, hi) => `
    <div class="evc-about-highlight">
      <div class="evc-highlight-icon">${escapeHtml(h.icon || '✦')}</div>
      <div>
        <h3 class="evc-highlight-title"${ef(`highlights.${hi}.title`)}>${escapeHtml(h.title || '')}</h3>
        <p class="evc-highlight-desc"${ef(`highlights.${hi}.description`)}>${escapeHtml(h.description || '')}</p>
      </div>
    </div>`).join('');
  // A labelled breakdown ("who's actually in the room") sitting under the copy.
  // It is a block inside a column of a section, which the section model has no
  // way to express — so it's a content field on the section that owns that
  // column rather than a nesting primitive nobody else would use.
  const meters = (content.meters || []).map((m, mi) => {
    const pct = Math.max(0, Math.min(100, parseFloat(String(m.value).replace(/[^\d.]/g, '')) || 0));
    return `<div class="evc-meter">
        <span class="evc-meter-label"${ef(`meters.${mi}.label`)}>${escapeHtml(T(m.label || ''))}</span>
        <span class="evc-meter-track" aria-hidden="true"><i style="width:${pct}%"></i></span>
        <span class="evc-meter-value"${ef(`meters.${mi}.value`)}>${escapeHtml(m.value || '')}</span>
      </div>`;
  }).join('');
  const metersHtml = meters ? `<div class="evc-meters">
      ${content.meters_heading ? `<p class="evc-label"${ef('meters_heading')}>${escapeHtml(T(content.meters_heading))}</p>` : ''}
      ${meters}
    </div>` : '';

  // 'split-cards' drops the decorative visual and puts the highlight cards in
  // the second column, so the section reads as two real columns of content.
  const splitCards = content.layout === 'split-cards';
  let visual = `<div class="evc-about-blob" aria-hidden="true"></div>`;
  if (content.visual_style === 'image' && content.background_image_url) {
    visual = `<div class="evc-about-img" style="background-image:url('${escapeAttr(content.background_image_url)}')" role="img" aria-label="${escapeAttr(content.heading || 'About')}"></div>`;
  } else if (content.visual_style === 'video' && content.video_url) {
    visual = `<div class="evc-about-video-wrap"><video autoplay muted loop playsinline><source src="${escapeAttr(content.video_url)}" type="video/mp4"></video></div>`;
  }
  return `<section class="evc-about${splitCards ? ' evc-about--split-cards' : ''}" id="about">
  <div class="evc-container evc-about-grid">
    <div class="evc-about-text">
      <p class="evc-label"${ef('label')}>${escapeHtml(T(content.label || 'About the Event'))}</p>
      <h2${ef('heading')}>${escapeHtml(T(content.heading || 'Why Attend?'))}</h2>
      <p class="evc-about-desc"${ef('description')}>${escapeHtml(content.description || event.description || '')}</p>
      ${splitCards ? metersHtml : (highlights ? `<div class="evc-about-highlights">${highlights}</div>` : '')}
    </div>
    <div class="evc-about-visual">${splitCards ? (highlights ? `<div class="evc-about-highlights">${highlights}</div>` : '') : visual + metersHtml}</div>
  </div>
</section>`;
}

// The clock itself. Shared with the hero, which can carry one inline — the
// countdown is the single most common thing a hero wants and re-implementing it
// there would mean two things to keep in step with COUNTDOWN_SCRIPT.
function countdownUnitsHtml(sep = true) {
  const unit = (key, label) =>
    `<div class="evc-cd-unit"><span class="evc-cd-val" data-unit="${key}">--</span><span class="evc-cd-lbl">${escapeHtml(T(label))}</span></div>`;
  const s = sep ? '<span class="evc-cd-sep">:</span>' : '';
  return `<div class="evc-countdown-units">
      ${unit('days', 'Days')}
      ${s}
      ${unit('hours', 'Hours')}
      ${s}
      ${unit('minutes', 'Minutes')}
      ${s}
      ${unit('seconds', 'Seconds')}
    </div>`;
}

function renderCountdown(content, event) {
  const startsAt = event.starts_at ? new Date(event.starts_at).toISOString() : null;
  if (!startsAt) return '';
  const id = `evc-cd-${Math.random().toString(36).slice(2,8)}`;
  return `<section class="evc-countdown" id="${id}" data-starts-at="${escapeAttr(startsAt)}" data-live-label="${escapeAttr(T(content.live_label || 'The event is live!'))}">
  <div class="evc-container evc-countdown-inner">
    <p class="evc-countdown-label"${ef('label')}>${escapeHtml(T(content.label || 'Event starts in'))}</p>
    ${countdownUnitsHtml()}
  </div>
</section>`;
}

// Four categorically different speaker layouts share one data pipeline, one
// detail modal and one animation config: every item keeps the
// .evc-speaker-card class, which is what ANIMATION_SCRIPT's `item` group
// already targets, so entrance animations work on all four for free.
const SPEAKER_LAYOUTS = ['grid', 'spotlight', 'mosaic', 'roster', 'showcase'];

// First letters of the first and last word — the fallback that reads as a
// designed avatar rather than a missing image. Works for Arabic names too,
// since it takes whole code points, not bytes.
function initialsOf(name) {
  const words = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return '';
  const first = [...words[0]][0] || '';
  const last = words.length > 1 ? ([...words[words.length - 1]][0] || '') : '';
  return (first + last).toUpperCase();
}

function speakerPhoto(p, cls) {
  if (p.photo_url) {
    return `<img src="${escapeAttr(p.photo_url)}" alt="${escapeAttr(p.name || '')}" class="${cls}" loading="lazy" />`;
  }
  // The empty state carries the initials; media.avatar decides which one shows
  // (a gradient block or the monogram), so a lineup with no headshots yet still
  // looks deliberate.
  const initials = initialsOf(p.name);
  return `<div class="${cls} evc-speaker-placeholder" aria-hidden="true">`
    + (initials ? `<span class="evc-avatar-initials">${escapeHtml(initials)}</span>` : '') + `</div>`;
}

// Hidden <template> carrying the full profile. The shared modal script clones
// it on click; template content is inert, so it never affects layout, the
// animation observer or the editor's inline-edit bridge.
function speakerDetailTpl(p) {
  const socials = (p.social_links || []).map(s =>
    `<a href="${escapeAttr(s.url)}" class="evc-social-link" target="_blank" rel="noopener">${escapeHtml(s.platform || '↗')}</a>`).join('');
  return `<template class="evc-detail">
        <div class="evc-modal-head">
          ${speakerPhoto(p, 'evc-modal-img')}
          <div>
            <h3 class="evc-modal-title">${escapeHtml(p.name || '')}</h3>
            ${p.title ? `<p class="evc-modal-role">${escapeHtml(p.title)}</p>` : ''}
            ${p.company ? `<p class="evc-modal-company">${escapeHtml(p.company)}</p>` : ''}
          </div>
        </div>
        ${p.bio ? `<p class="evc-modal-bio">${escapeHtml(p.bio)}</p>` : ''}
        ${socials ? `<div class="evc-speaker-socials">${socials}</div>` : ''}
      </template>`;
}

function renderSpeakers(content, event) {
  const live = content.source === 'live';
  const peopleData = live
    // speakers.i18n (migration 047) holds the tenant's Arabic; localize falls
    // back to the English column, then to the dictionary.
    ? (((event && event.program && event.program.speakers) || [])
        .map(raw => localize(raw, LANG, ['full_name', 'title', 'organization', 'bio', 'tag']))
        .map(sp => ({
        name: sp.full_name, title: sp.title, company: sp.organization, bio: sp.bio, photo_url: sp.photo_url,
        // speakers.tag (migration 045) — "Opening keynote", "Design systems".
        // ref: what the site's interest beacon records (personalize.js), live only.
        tag: sp.tag, ref: sp.id ? `p:${sp.id}` : '', _live: true })))
    : (content.people || []);
  const layout = SPEAKER_LAYOUTS.includes(content.layout) ? content.layout : 'grid';
  const railId = `evc-rail-${Math.random().toString(36).slice(2, 8)}`;
  const moreLabel = T(content.detail_label || 'View profile');

  const people = peopleData.map((p, pi) => {
    const F = (k) => (live ? '' : ef(`people.${pi}.${k}`));
    // Only worth a modal when it holds something the card doesn't already show.
    const hasDetail = !!(p.bio || (p.social_links || []).length);
    const tag = hasDetail ? 'button' : 'div';
    const attrs = hasDetail ? ` type="button" data-evc-detail${p.ref ? ` data-evc-ref="${escapeAttr(p.ref)}"` : ''} aria-label="${escapeAttr(`${moreLabel}: ${p.name || ''}`)}"` : '';
    const open = (extra) => `<${tag} class="evc-speaker-card ${extra}"${attrs}>`;
    const close = `${hasDetail ? speakerDetailTpl(p) : ''}</${tag}>`;

    if (layout === 'spotlight') {
      return `
      ${open('evc-sp-slide')}
        <div class="evc-sp-slide-media">${speakerPhoto(p, 'evc-speaker-img')}</div>
        <div class="evc-sp-slide-caption">
          <h3 class="evc-speaker-name"${F('name')}>${escapeHtml(p.name || '')}</h3>
          ${p.title ? `<p class="evc-speaker-role"${F('title')}>${escapeHtml(p.title)}</p>` : ''}
          ${p.company ? `<p class="evc-speaker-company"${F('company')}>${escapeHtml(p.company)}</p>` : ''}
          ${hasDetail ? `<span class="evc-sp-more">${escapeHtml(moreLabel)} →</span>` : ''}
        </div>
      ${close}`;
    }
    if (layout === 'mosaic') {
      // Every 5th tile is promoted to a 2×2 feature, which is what gives the
      // grid its editorial rhythm without any per-speaker configuration.
      return `
      ${open(`evc-sp-tile${pi % 5 === 0 ? ' evc-sp-tile--feature' : ''}`)}
        ${speakerPhoto(p, 'evc-speaker-img')}
        <div class="evc-sp-tile-overlay">
          <h3 class="evc-speaker-name"${F('name')}>${escapeHtml(p.name || '')}</h3>
          ${p.title ? `<p class="evc-speaker-role"${F('title')}>${escapeHtml(p.title)}</p>` : ''}
          ${p.bio ? `<p class="evc-sp-tile-bio">${escapeHtml(p.bio)}</p>` : ''}
        </div>
      ${close}`;
    }
    if (layout === 'showcase') {
      // The name sits in a tab notched into the card's bottom corner; the tag
      // (or company) beside it takes the accent, like a year on a collectible.
      const second = p.tag ? T(p.tag) : (p.company || '');
      return `
      ${open('evc-sp-case')}
        <span class="evc-sp-case-media">${speakerPhoto(p, 'evc-speaker-img')}</span>
        <span class="evc-sp-case-tab">
          <span class="evc-speaker-name"${F('name')}>${escapeHtml(p.name || '')}</span>
          ${second ? `<span class="evc-sp-case-meta">${escapeHtml(second)}</span>` : ''}
        </span>
      ${close}`;
    }
    if (layout === 'roster') {
      return `
      ${open('evc-sp-row')}
        <span class="evc-sp-row-num" aria-hidden="true">${String(pi + 1).padStart(2, '0')}</span>
        <span class="evc-sp-row-name"${F('name')}>${escapeHtml(p.name || '')}</span>
        <span class="evc-sp-row-meta">
          ${p.title ? `<span class="evc-speaker-role"${F('title')}>${escapeHtml(p.title)}</span>` : ''}
          ${p.company ? `<span class="evc-speaker-company"${F('company')}>${escapeHtml(p.company)}</span>` : ''}
        </span>
        <span class="evc-sp-row-thumb">${speakerPhoto(p, 'evc-speaker-img')}</span>
        ${hasDetail ? `<span class="evc-sp-row-arrow" aria-hidden="true">→</span>` : ''}
      ${close}`;
    }
    return `
      ${open('evc-sp-card')}
        <div class="evc-speaker-img-wrap">${speakerPhoto(p, 'evc-speaker-img')}</div>
        <div class="evc-speaker-info">
          <h3 class="evc-speaker-name"${F('name')}>${escapeHtml(p.name || '')}</h3>
          ${p.title ? `<p class="evc-speaker-role"${F('title')}>${escapeHtml(p.title)}</p>` : ''}
          ${p.company ? `<p class="evc-speaker-company"${F('company')}>${escapeHtml(p.company)}</p>` : ''}
          ${p.bio ? `<p class="evc-speaker-bio"${F('bio')}>${escapeHtml(p.bio)}</p>` : ''}
          ${p.tag ? `<span class="evc-speaker-tag${p.tag_featured ? ' evc-speaker-tag--key' : ''}"${F('tag')}>${escapeHtml(T(p.tag))}</span>` : ''}
          ${hasDetail ? `<span class="evc-sp-more">${escapeHtml(moreLabel)} →</span>` : ''}
        </div>
      ${close}`;
  }).join('');

  let body;
  if (layout === 'spotlight') {
    body = `<div class="evc-sp-rail-wrap">
      <div class="evc-sp-rail" id="${railId}">${people}</div>
      <div class="evc-sp-rail-nav">
        <button type="button" class="evc-rail-btn" data-evc-rail-nav="${railId}" data-dir="prev" aria-label="${escapeAttr(T('Previous'))}">←</button>
        <button type="button" class="evc-rail-btn" data-evc-rail-nav="${railId}" data-dir="next" aria-label="${escapeAttr(T('Next'))}">→</button>
      </div>
    </div>`;
  } else if (layout === 'mosaic') {
    body = `<div class="evc-sp-mosaic">${people}</div>`;
  } else if (layout === 'roster') {
    body = `<div class="evc-sp-roster">${people}</div>`;
  } else if (layout === 'showcase') {
    body = `<div class="evc-sp-cases">${people}</div>`;
  } else {
    body = `<div class="evc-speakers-grid">${people}</div>`;
  }

  const emptyNote = (live && !peopleData.length)
    ? `<p class="evc-empty-note">${EDITOR_MODE ? 'No speakers yet — add them in the Program tab.' : ''}</p>` : '';
  const manageNote = (EDITOR_MODE && live)
    ? `<p class="evc-live-note">◆ Speakers are managed in the <strong>Program</strong> tab. Edits there appear here automatically.</p>` : '';
  return `<section class="evc-speakers evc-sp--${layout}" id="speakers">
  <div class="evc-container">
    <p class="evc-label"${ef('label')}>${escapeHtml(T(content.label || 'Meet the Speakers'))}</p>
    <h2${ef('heading')}>${escapeHtml(T(content.heading || 'Speakers'))}</h2>
    ${manageNote}
    ${body}${emptyNote}
  </div>
</section>`;
}

const SCHEDULE_LAYOUTS = ['tabs', 'timeline', 'board', 'accordion', 'grid'];

function renderScheduleAgenda(content, event) {
  const live = content.source === 'live';
  let days;
  if (live) {
    const prog = (event && event.program) || {};
    const tracks = prog.tracks || [];
    const sessions = prog.sessions || [];
    const mapS = (raw) => {
      const s = localize(raw, LANG, ['title', 'description', 'room']);
      return {
        time: [fmtTime(s.starts_at, event), fmtTime(s.ends_at, event)].filter(Boolean).join('–'),
        track: s.room || '',
        title: s.title || '',
        speaker: (LANG === 'ar' && raw.speaker_names_ar) || raw.speaker_names || '',
        description: s.description || '',
        handouts: s.handouts || [],
        ref: raw.id ? `s:${raw.id}` : '',
      };
    };
    if (tracks.length) {
      days = tracks.map(t => ({ label: localize(t, LANG, ['name']).name, sessions: sessions.filter(s => s.track_id === t.id).map(mapS) }));
      const ungrouped = sessions.filter(s => !s.track_id);
      if (ungrouped.length) days.push({ label: T(content.other_label || 'More'), sessions: ungrouped.map(mapS) });
      days = days.filter(d => d.sessions.length);
    } else {
      days = [{ label: T(content.day_label || 'Schedule'), sessions: sessions.map(mapS) }];
    }
  } else {
    days = (content.days || []);
  }

  const layout = SCHEDULE_LAYOUTS.includes(content.layout) ? content.layout : 'tabs';
  const dayLabel = (day, i) => escapeHtml(day.label ? T(day.label) : `${T('Day')} ${i + 1}`);
  // Per-session pieces every layout draws from; `F` keeps the editor's
  // inline-edit binding attached wherever the field is actually rendered.
  const parts = (s, i, si) => {
    const F = (k) => (live ? '' : ef(`days.${i}.sessions.${si}.${k}`));
    return {
      F,
      handouts: (s.handouts && s.handouts.length)
        ? `<div class="evc-session-handouts">${s.handouts.map(h => `<a class="evc-session-handout" href="${escapeAttr(h.file_url)}" target="_blank" rel="noopener">↓ ${escapeHtml(h.file_name)}</a>`).join('')}</div>` : '',
      hasDetail: !!(s.description || (s.handouts && s.handouts.length)),
    };
  };

  let body;
  if (layout === 'timeline') {
    // One continuous rail across every day — no switching, the whole
    // programme reads top to bottom. Expansion is native <details>, no JS.
    body = `<div class="evc-sc-timeline">${days.map((day, i) => `
      <div class="evc-sc-tl-day">
        <p class="evc-sc-tl-daylabel">${dayLabel(day, i)}</p>
        ${(day.sessions || []).map((s, si) => {
          const { F, handouts, hasDetail } = parts(s, i, si);
          const head = `
            <span class="evc-session-time"${F('time')}>${escapeHtml(s.time || '')}</span>
            <span class="evc-session-body">
              ${s.track ? `<span class="evc-session-track"${F('track')}>${escapeHtml(s.track)}</span>` : ''}
              <span class="evc-session-title"${F('title')}>${escapeHtml(s.title || '')}</span>
              ${s.speaker ? `<span class="evc-session-speaker"${F('speaker')}>${escapeHtml(s.speaker)}</span>` : ''}
            </span>`;
          if (!hasDetail) return `<div class="evc-session evc-sc-tl-item">${head}</div>`;
          return `
          <details class="evc-session evc-sc-tl-item">
            <summary class="evc-sc-tl-summary">${head}<span class="evc-sc-chev" aria-hidden="true">⌄</span></summary>
            <div class="evc-sc-tl-detail">
              ${s.description ? `<p class="evc-session-desc"${F('description')}>${escapeHtml(s.description)}</p>` : ''}
              ${handouts}
            </div>
          </details>`;
        }).join('')}
      </div>`).join('')}</div>`;
  } else if (layout === 'board') {
    // Parallel columns, one per day/track, so the whole programme is
    // comparable side by side. Details open in the shared modal.
    body = `<div class="evc-sc-board">${days.map((day, i) => `
      <div class="evc-sc-col">
        <p class="evc-sc-col-head">${dayLabel(day, i)}</p>
        <div class="evc-sc-col-body">${(day.sessions || []).map((s, si) => {
          const { F, handouts, hasDetail } = parts(s, i, si);
          const tag = hasDetail ? 'button' : 'div';
          const attrs = hasDetail ? ` type="button" data-evc-detail${s.ref ? ` data-evc-ref="${escapeAttr(s.ref)}"` : ''}` : '';
          return `
          <${tag} class="evc-session evc-sc-card"${attrs}>
            <span class="evc-session-time"${F('time')}>${escapeHtml(s.time || '')}</span>
            ${s.track ? `<span class="evc-session-track"${F('track')}>${escapeHtml(s.track)}</span>` : ''}
            <span class="evc-session-title"${F('title')}>${escapeHtml(s.title || '')}</span>
            ${s.speaker ? `<span class="evc-session-speaker"${F('speaker')}>${escapeHtml(s.speaker)}</span>` : ''}
            ${hasDetail ? `<template class="evc-detail">
              <h3 class="evc-modal-title">${escapeHtml(s.title || '')}</h3>
              <p class="evc-modal-role">${escapeHtml([s.time, s.track].filter(Boolean).join(' · '))}</p>
              ${s.speaker ? `<p class="evc-modal-company">${escapeHtml(s.speaker)}</p>` : ''}
              ${s.description ? `<p class="evc-modal-bio">${escapeHtml(s.description)}</p>` : ''}
              ${handouts}
            </template>` : ''}
          </${tag}>`;
        }).join('')}</div>
      </div>`).join('')}</div>`;
  } else if (layout === 'accordion') {
    // Whole days collapse — the layout for a long multi-day programme where
    // the tab strip would overflow. First day open, rest closed.
    body = `<div class="evc-sc-accordion">${days.map((day, i) => `
      <details class="evc-sc-acc-day"${i === 0 ? ' open' : ''}>
        <summary class="evc-sc-acc-head">
          <span>${dayLabel(day, i)}</span>
          <span class="evc-sc-acc-count">${(day.sessions || []).length} ${escapeHtml(T('sessions'))}</span>
          <span class="evc-sc-chev" aria-hidden="true">⌄</span>
        </summary>
        <div class="evc-sc-acc-body">${(day.sessions || []).map((s, si) => {
          const { F, handouts } = parts(s, i, si);
          return `
          <div class="evc-session evc-sc-acc-row">
            <div class="evc-session-time"${F('time')}>${escapeHtml(s.time || '')}</div>
            <div class="evc-session-body">
              ${s.track ? `<span class="evc-session-track"${F('track')}>${escapeHtml(s.track)}</span>` : ''}
              <h3 class="evc-session-title"${F('title')}>${escapeHtml(s.title || '')}</h3>
              ${s.speaker ? `<p class="evc-session-speaker"${F('speaker')}>${escapeHtml(s.speaker)}</p>` : ''}
              ${s.description ? `<p class="evc-session-desc"${F('description')}>${escapeHtml(s.description)}</p>` : ''}
              ${handouts}
            </div>
          </div>`;
        }).join('')}</div>
      </details>`).join('')}</div>`;
  } else if (layout === 'grid') {
    // The printed-programme reading: day pills over a ruled table whose columns
    // are time / track / what & who / where. Same day-switching JS as `tabs`
    // (SCHEDULE_SCRIPT keys off .evc-tab-btn and .evc-tab-panel), so the
    // variant is markup only — no second script to keep in step.
    const tabsHtml = days.map((day, i) =>
      `<button class="evc-tab-btn${i === 0 ? ' evc-active' : ''}" data-day="${i}" type="button">${dayLabel(day, i)}`
      + `${day.sublabel ? `<small>${escapeHtml(T(day.sublabel))}</small>` : ''}</button>`).join('');
    const daysHtml = days.map((day, i) => `
      <div class="evc-tab-panel${i === 0 ? ' evc-active' : ''}" data-day="${i}">
        ${(day.sessions || []).map((s, si) => {
          const { F, handouts, hasDetail } = parts(s, i, si);
          return `
          <div class="evc-session evc-sc-grid-row">
            <div class="evc-session-time"${F('time')}>${escapeHtml(s.time || '')}
              ${s.duration ? `<i${F('duration')}>${escapeHtml(T(s.duration))}</i>` : ''}</div>
            ${s.track ? `<span class="evc-session-track"${F('track')}>${escapeHtml(s.track)}</span>` : '<span></span>'}
            <div class="evc-session-body">
              <h3 class="evc-session-title"${F('title')}>${escapeHtml(s.title || '')}</h3>
              ${s.speaker ? `<p class="evc-session-speaker"${F('speaker')}>${escapeHtml(s.speaker)}</p>` : ''}
              ${hasDetail && s.description ? `<p class="evc-session-desc"${F('description')}>${escapeHtml(s.description)}</p>` : ''}
              ${handouts}
            </div>
            ${s.room ? `<div class="evc-session-room"${F('room')}>${escapeHtml(T(s.room))}</div>` : '<div></div>'}
          </div>`;
        }).join('')}
      </div>`).join('');
    body = `<div class="evc-tabs-nav evc-sc-daypills">${tabsHtml}</div>
    <div class="evc-tabs-body evc-sc-gridtable">${daysHtml}</div>`;
  } else {
    const tabsHtml = days.map((day, i) =>
      `<button class="evc-tab-btn${i===0?' evc-active':''}" data-day="${i}" type="button">${dayLabel(day, i)}</button>`
    ).join('');
    const daysHtml = days.map((day, i) => `
      <div class="evc-tab-panel${i===0?' evc-active':''}" data-day="${i}">
        ${(day.sessions||[]).map((s,si)=>{
          const { F, handouts } = parts(s, i, si);
          return `
          <div class="evc-session">
            <div class="evc-session-time"${F('time')}>${escapeHtml(s.time||'')}</div>
            <div class="evc-session-body">
              ${s.track ? `<span class="evc-session-track"${F('track')}>${escapeHtml(s.track)}</span>` : ''}
              <h3 class="evc-session-title"${F('title')}>${escapeHtml(s.title||'')}</h3>
              ${s.speaker ? `<p class="evc-session-speaker"${F('speaker')}>${escapeHtml(s.speaker)}</p>` : ''}
              ${s.description ? `<p class="evc-session-desc"${F('description')}>${escapeHtml(s.description)}</p>` : ''}
              ${handouts}
            </div>
          </div>`;
        }).join('')}
      </div>`).join('');
    body = `<div class="evc-tabs-nav">${tabsHtml}</div>
    <div class="evc-tabs-body">${daysHtml}</div>`;
  }

  const manageNote = (EDITOR_MODE && live)
    ? `<p class="evc-live-note">◆ The agenda is managed in the <strong>Program</strong> tab. Edits there appear here automatically.</p>` : '';
  return `<section class="evc-schedule evc-sc--${layout}" id="schedule">
  <div class="evc-container">
    <p class="evc-label"${ef('label')}>${escapeHtml(T(content.label || 'Program'))}</p>
    <h2${ef('heading')}>${escapeHtml(T(content.heading || 'Schedule & Agenda'))}</h2>
    ${manageNote}
    ${body}
  </div>
</section>`;
}

function renderSponsors(content) {
  // 'rows' puts the tier name in a label column beside its logos instead of
  // above them, which is how a partner wall reads on a dense conference page.
  const rows = content.layout === 'rows';
  const tiers = (content.tiers || []).map((tier, ti) => `
    <div class="evc-sponsor-tier">
      <p class="evc-sponsor-tier-name"${ef(`tiers.${ti}.tier_name`)}>${escapeHtml(tier.tier_name || '')}</p>
      <div class="evc-sponsor-logos">
        ${(tier.logos||[]).map((l, li) => {
          // A sponsor with no logo file still belongs on the wall — their name
          // set in the display face reads as a wordmark rather than a gap.
          const inner = l.logo_url
            ? `<img src="${escapeAttr(l.logo_url)}" alt="${escapeAttr(l.name)}" loading="lazy" />`
            : `<span class="evc-sponsor-name"${ef(`tiers.${ti}.logos.${li}.name`)}>${escapeHtml(l.name || '')}</span>`;
          const size = ['lg','md','sm'].includes(tier.size) ? ` evc-sponsor--${tier.size}` : '';
          return `<a href="${escapeAttr(l.link_url||'#')}" class="evc-sponsor-logo-wrap${size}" target="_blank" rel="noopener noreferrer">${inner}</a>`;
        }).join('')}
      </div>
    </div>`).join('');
  const foot = content.footer_text || content.footer_cta_label ? `
    <div class="evc-sponsor-foot">
      ${content.footer_text ? `<p${ef('footer_text')}>${escapeHtml(T(content.footer_text))}</p>` : ''}
      ${content.footer_cta_label ? `<a href="${escapeAttr(content.footer_cta_url || '/exhibit')}" class="evc-btn evc-btn-primary"><span${ef('footer_cta_label')}>${escapeHtml(T(content.footer_cta_label))}</span></a>` : ''}
    </div>` : '';
  return `<section class="evc-sponsors${rows ? ' evc-sponsors--rows' : ''}" id="sponsors">
  <div class="evc-container">
    <p class="evc-label"${ef('label')}>${escapeHtml(T(content.label || 'Supported By'))}</p>
    <h2${ef('heading')}>${escapeHtml(T(content.heading || 'Our Sponsors'))}</h2>
    ${tiers}
    ${foot}
  </div>
</section>`;
}

function renderTestimonials(content) {
  // Stars suit a product review; a conference quote wall usually wants the
  // typographic quote mark instead, and nothing at all is also a valid answer.
  const mark = content.mark === 'quote', hideStars = content.mark === 'quote' || content.mark === 'none';
  const items = (content.items || []).map((t, tmi) => `
    <div class="evc-testimonial-card">
      ${mark ? `<span class="evc-quote-mark" aria-hidden="true">&ldquo;</span>` : ''}
      ${hideStars ? '' : `<div class="evc-testimonial-stars">${'★'.repeat(Math.min(5, t.rating||5))}</div>`}
      <blockquote class="evc-testimonial-quote"${ef(`items.${tmi}.quote`)}>${escapeHtml(t.quote || '')}</blockquote>
      <div class="evc-testimonial-author">
        ${t.photo_url
          ? `<img src="${escapeAttr(t.photo_url)}" alt="${escapeAttr(t.name)}" class="evc-testimonial-avatar" loading="lazy" />`
          : (initialsOf(t.name) ? `<span class="evc-testimonial-avatar evc-avatar-initials">${escapeHtml(initialsOf(t.name))}</span>` : '')}
        <div>
          <p class="evc-testimonial-name"${ef(`items.${tmi}.name`)}>${escapeHtml(t.name||'')}</p>
          ${t.role ? `<p class="evc-testimonial-role"${ef(`items.${tmi}.role`)}>${escapeHtml(t.role)}</p>` : ''}
        </div>
      </div>
    </div>`).join('');
  return `<section class="evc-testimonials" id="testimonials">
  <div class="evc-container">
    <p class="evc-label"${ef('label')}>${escapeHtml(T(content.label || 'What Attendees Say'))}</p>
    <h2${ef('heading')}>${escapeHtml(T(content.heading || 'Testimonials'))}</h2>
    <div class="evc-testimonials-grid">${items}</div>
  </div>
</section>`;
}

function renderGallery(content) {
  const images = (content.images || []).map((img, i) => `
    <div class="evc-gallery-item${img.span === 'wide' ? ' evc-gallery-wide' : ''}">
      <img src="${escapeAttr(img.url)}" alt="${escapeAttr(img.caption || `Photo ${i+1}`)}" loading="lazy" />
      ${img.caption ? `<p class="evc-gallery-caption"${ef(`images.${i}.caption`)}>${escapeHtml(img.caption)}</p>` : ''}
    </div>`).join('');
  return `<section class="evc-gallery" id="gallery">
  <div class="evc-container">
    <p class="evc-label"${ef('label')}>${escapeHtml(T(content.label || 'Gallery'))}</p>
    <h2${ef('heading')}>${escapeHtml(T(content.heading || 'Event Highlights'))}</h2>
    <div class="evc-gallery-grid">${images}</div>
  </div>
</section>`;
}

function renderPricingTickets(content, event) {
  const tiers = (content.tiers || []).map((t, ti) => `
    <div class="evc-ticket-card${t.featured ? ' evc-ticket-featured' : ''}">
      ${t.featured ? `<div class="evc-ticket-badge"${t.badge ? ef(`tiers.${ti}.badge`) : ''}>${escapeHtml(T(t.badge || 'Most Popular'))}</div>` : ''}
      <h3 class="evc-ticket-name"${ef(`tiers.${ti}.name`)}>${escapeHtml(t.name || '')}</h3>
      <div class="evc-ticket-price">
        ${t.price ? `<span class="evc-ticket-amount">${escapeHtml(t.currency||'$')}${escapeHtml(t.price)}</span>` : `<span class="evc-ticket-amount">${escapeHtml(T('Free'))}</span>`}
        ${t.period ? `<span class="evc-ticket-period">/ ${escapeHtml(t.period)}</span>` : ''}
      </div>
      ${t.price_note ? `<p class="evc-ticket-pricenote"${ef(`tiers.${ti}.price_note`)}>${escapeHtml(T(t.price_note))}</p>` : ''}
      ${t.availability ? `<p class="evc-ticket-avail${t.availability_tone === 'out' ? ' evc-ticket-avail--out' : ''}"${ef(`tiers.${ti}.availability`)}>${escapeHtml(T(t.availability))}</p>` : ''}
      ${t.description ? `<p class="evc-ticket-desc"${ef(`tiers.${ti}.description`)}>${escapeHtml(t.description)}</p>` : ''}
      <ul class="evc-ticket-features">
        ${(t.features||[]).map(f => {
          // A tier is defined as much by what it excludes. Rather than a second
          // list to maintain, a leading ✗ / - on the line marks it excluded.
          const line = String(f || '');
          const excluded = /^\s*[✗x×-]\s+/i.test(line);
          const text = line.replace(/^\s*[✓✗x×+-]\s+/i, '');
          return `<li class="evc-ticket-feature${excluded ? ' evc-ticket-feature--no' : ''}">`
            + `<span class="evc-tick">${excluded ? '✗' : '✓'}</span>${escapeHtml(T(text))}</li>`;
        }).join('')}
      </ul>
      <a href="${escapeAttr(t.cta_url || '/register')}" class="evc-btn ${t.featured ? 'evc-btn-primary' : 'evc-btn-outline'} evc-ticket-cta">${escapeHtml(T(t.cta_label || 'Get Ticket'))}</a>
    </div>`).join('');
  return `<section class="evc-pricing" id="tickets">
  <div class="evc-container">
    <p class="evc-label"${ef('label')}>${escapeHtml(T(content.label || 'Registration'))}</p>
    <h2${ef('heading')}>${escapeHtml(T(content.heading || 'Tickets & Pricing'))}</h2>
    ${content.subtitle ? `<p class="evc-pricing-sub"${ef('subtitle')}>${escapeHtml(content.subtitle)}</p>` : ''}
    <div class="evc-pricing-grid">${tiers}</div>
    ${content.footnote ? `<p class="evc-pricing-footnote"${ef('footnote')}>${escapeHtml(T(content.footnote))}</p>` : ''}
  </div>
</section>`;
}

function renderVenueLocation(content, event) {
  const name = event.venue_name || content.venue_name || '';
  const city = event.venue_city || content.venue_city || '';
  const address = event.venue_address || content.venue_address || '';
  // `label` turns the amenity list into a ruled definition list (Metro / Parking
  // / Hotels), which is what a venue block usually wants; `icon` keeps the old
  // emoji-bullet reading. Existing rows have only `icon`, so they're unchanged.
  const amenities = (content.amenities || []).map((a, ai) => `
    <div class="evc-amenity${a.label ? ' evc-amenity--labelled' : ''}">
      <span class="evc-amenity-icon"${a.label ? ef(`amenities.${ai}.label`) : ''}>${escapeHtml(T(a.label || a.icon || '✓'))}</span>
      <span${ef(`amenities.${ai}.text`)}>${escapeHtml(T(a.text||''))}</span>
    </div>`).join('');
  // Prefer an embed URL the tenant explicitly set; otherwise fall back to
  // a text-based search query in the embed API (no API key needed for this form).
  const query = encodeURIComponent([name, address, city].filter(Boolean).join(', '));
  const mapSrc = content.google_maps_embed_url ||
    `https://maps.google.com/maps?q=${query}&output=embed`;
  return `<section class="evc-venue" id="venue">
  <div class="evc-container evc-venue-grid">
    <div class="evc-venue-info">
      <p class="evc-label"${ef('label')}>${escapeHtml(T(content.label || 'Location'))}</p>
      <h2${ef('heading')}>${escapeHtml(T(content.heading || 'Event Venue'))}</h2>
      ${name ? `<h3 class="evc-venue-name">${escapeHtml(name)}</h3>` : ''}
      ${address ? `<p class="evc-venue-address">${escapeHtml(address)}</p>` : ''}
      ${city ? `<p class="evc-venue-city">${escapeHtml(city)}</p>` : ''}
      ${amenities ? `<div class="evc-amenities">${amenities}</div>` : ''}
      ${content.directions_url ? `<a href="${escapeAttr(content.directions_url)}" class="evc-btn evc-btn-outline" target="_blank" rel="noopener noreferrer">${escapeHtml(T('Get Directions'))} ↗</a>` : ''}
    </div>
    <div class="evc-venue-map">
      ${content.map_source === 'none' ? ''
        : content.map_source === 'image' && content.map_image_url
          ? `<img src="${escapeAttr(content.map_image_url)}" alt="${escapeAttr(T('Map of the venue'))}" class="evc-venue-map-img" loading="lazy" />`
          : `<iframe
        src="${escapeAttr(mapSrc)}"
        title="Event venue map"
        width="100%" height="420"
        style="border:0;border-radius:12px;"
        allowfullscreen loading="lazy"
        referrerpolicy="no-referrer-when-downgrade">
      </iframe>`}
    </div>
  </div>
</section>`;
}

function renderFaqAccordion(content) {
  const faqs = (content.faqs || []).map((faq, i) => `
    <div class="evc-faq-item">
      <button class="evc-faq-q" type="button" aria-expanded="${faq.open ? 'true' : 'false'}" aria-controls="evc-faq-a-${i}">
        <span${ef(`faqs.${i}.question`)}>${escapeHtml(faq.question || '')}</span>
        <span class="evc-faq-icon" aria-hidden="true">${faq.open ? '–' : '+'}</span>
      </button>
      <div class="evc-faq-a" id="evc-faq-a-${i}"${faq.open ? '' : ' hidden'}>
        <p${ef(`faqs.${i}.answer`)}>${escapeHtml(faq.answer || '')}</p>
      </div>
    </div>`).join('');
  // 'columns' drops the heading-beside-list split and runs the questions in two
  // balanced columns under a full-width heading — the denser reading for a long
  // FAQ. It's CSS columns, so the list stays one DOM order for screen readers.
  const cols = content.layout === 'columns';
  return `<section class="evc-faq${cols ? ' evc-faq--columns' : ''}" id="faq">
  <div class="evc-container evc-faq-inner">
    <div class="evc-faq-header">
      <p class="evc-label"${ef('label')}>${escapeHtml(T(content.label || 'FAQ'))}</p>
      <h2${ef('heading')}>${escapeHtml(T(content.heading || 'Frequently Asked Questions'))}</h2>
    </div>
    <div class="evc-faq-list">${faqs}</div>
  </div>
</section>`;
}

function renderRegistrationCta(content) {
  const signals = (content.trust_signals || ['Free cancellation','Instant confirmation','QR ticket by email']);
  // 'split' puts the pitch on one side and a "not ready yet?" panel on the
  // other. The capture box is deliberately NOT a mailing list: it hands the
  // address to /register, which prefills it (form-renderer#prefillValue). A
  // real notify-me list is a table and an endpoint, not a builder knob.
  const split = content.layout === 'split';
  const captureHtml = split && (content.capture_button_label || content.capture_placeholder) ? `
      <div class="evc-cta-side">
        ${content.capture_label ? `<p class="evc-label"${ef('capture_label')}>${escapeHtml(T(content.capture_label))}</p>` : ''}
        ${content.capture_text ? `<p class="evc-cta-side-text"${ef('capture_text')}>${escapeHtml(T(content.capture_text))}</p>` : ''}
        <form class="evc-cta-capture" action="${escapeAttr(content.cta_url || '/register')}" method="get">
          <input type="email" name="email" required
                 placeholder="${escapeAttr(T(content.capture_placeholder || 'name@company.com'))}"
                 aria-label="${escapeAttr(T('Email address'))}" />
          <button type="submit" class="evc-btn evc-btn-primary"><span${ef('capture_button_label')}>${escapeHtml(T(content.capture_button_label || 'Keep me posted'))}</span></button>
        </form>
        ${content.capture_fine_print ? `<p class="evc-cta-fine"${ef('capture_fine_print')}>${escapeHtml(T(content.capture_fine_print))}</p>` : ''}
      </div>` : '';
  return `<section class="evc-reg-cta${split ? ' evc-reg-cta--split' : ''}" id="register-cta">
  <div class="evc-reg-cta-bg" aria-hidden="true"></div>
  <div class="evc-container evc-reg-cta-inner">
    <div class="evc-cta-main">
      ${content.label ? `<p class="evc-label"${ef('label')}>${escapeHtml(T(content.label))}</p>` : ''}
      <h2${ef('heading')}>${escapeHtml(T(content.heading || 'Secure Your Spot'))}</h2>
      <p class="evc-reg-cta-sub"${ef('subtitle')}>${escapeHtml(T(content.subtitle || 'Limited seats available — register now.'))}</p>
      <a href="${escapeAttr(content.cta_url || '/register')}" class="evc-btn evc-btn-primary evc-btn-lg"><span${ef('cta_label')}>${escapeHtml(T(content.cta_label || 'Register Now'))}</span></a>
      <div class="evc-trust-signals">
        ${signals.map(s=>`<span class="evc-trust-signal"><span class="evc-tick">✓</span>${escapeHtml(T(s))}</span>`).join('')}
      </div>
    </div>
    ${captureHtml}
  </div>
</section>`;
}

function renderRegistrationForm(content, event) {
  // This section IS the live registration form. It embeds /register — the exact
  // same renderFormHtml the form editor previews and attendees actually submit —
  // so the page builder and the real registration page can never drift.
  //
  // It used to render its own simplified form here: a single step, hardcoded
  // name/email, generic text inputs from /api/fields, no attendee types, no
  // multi-step wizard, no ticket selection, no payment. That is precisely why
  // "the register page in the builder" looked nothing like what shipped. The
  // form now has exactly one renderer.
  const id = `evc-rf-${Math.random().toString(36).slice(2, 8)}`;
  const heading = content.heading
    ? `<h2 class="evc-reg-heading"${ef('heading')}>${escapeHtml(T(content.heading))}</h2>` : '';
  // Same-origin (/register on this event's own domain), so the parent can size
  // the frame to its content — no scrollbars, no guessed fixed height.
  return `<section class="evc-section evc-reg-form-section" id="${id}">
  <div class="evc-container evc-reg-form-inner">
    ${heading}
    <iframe class="evc-reg-frame" src="${EMBED_ORIGIN}/register?embed=1&amp;lang=${LANG}${PREVIEW ? '&amp;preview=1' : ''}" title="${escapeAttr(T("Registration form"))}"
            loading="lazy" scrolling="no"
            style="width:100%;border:0;display:block;min-height:520px;"></iframe>
  </div>
</section>
<script>
(function(){
  var frame=document.getElementById('${id}').querySelector('.evc-reg-frame');
  function fit(){
    try{
      var doc=frame.contentWindow.document;
      var h=Math.max(doc.body.scrollHeight, doc.documentElement.scrollHeight);
      if(h>0) frame.style.height=h+'px';
    }catch(e){/* not ready yet */}
  }
  frame.addEventListener('load',function(){ fit(); setInterval(fit,600); });
  window.addEventListener('resize',fit);
})();
</script>`;
}

function renderAbstractSubmission(content, event) {
  // Same reasoning as renderRegistrationForm: this section IS the live
  // submission form. It embeds /submit/<call-slug>, so the committee's own
  // questions, character caps, de-identification rules, fee and access mode are
  // whatever the Submissions page says today — there is no second form here to
  // fall out of step with the one authors actually file.
  const id = `evc-as-${Math.random().toString(36).slice(2, 8)}`;
  const heading = content.heading
    ? `<h2 class="evc-reg-heading"${ef('heading')}>${escapeHtml(T(content.heading))}</h2>` : '';
  const slug = String(content.call_slug || '').trim();
  // No call chosen yet is an editor state, not a page state: an empty iframe
  // pointed at /submit/ would render the author portal's sign-in gate inside
  // the customer's own page, which is the one thing this section must not do.
  if (!slug) {
    return `<section class="evc-section evc-abstract-form-section" id="${id}">
  <div class="evc-container evc-reg-form-inner">
    ${heading}
    <p style="opacity:.7;text-align:center;padding:36px 0">${escapeHtml(T('Choose which call this form should show.'))}</p>
  </div>
</section>`;
  }
  return `<section class="evc-section evc-abstract-form-section" id="${id}">
  <div class="evc-container evc-reg-form-inner">
    ${heading}
    <iframe class="evc-reg-frame" src="${EMBED_ORIGIN}/submit/${encodeURIComponent(slug)}?embed=1&amp;lang=${LANG}" title="${escapeAttr(T("Abstract submission"))}"
            loading="lazy" scrolling="no"
            style="width:100%;border:0;display:block;min-height:520px;"></iframe>
  </div>
</section>
<script>
(function(){
  var frame=document.getElementById('${id}').querySelector('.evc-reg-frame');
  function fit(){
    try{
      var doc=frame.contentWindow.document;
      var h=Math.max(doc.body.scrollHeight, doc.documentElement.scrollHeight);
      if(h>0) frame.style.height=h+'px';
    }catch(e){/* not ready yet */}
  }
  frame.addEventListener('load',function(){ fit(); setInterval(fit,600); });
  window.addEventListener('resize',fit);
})();
</script>`;
}

// The career fair's job board (jobs-renderer.js), iframed the way exhibit_apply
// iframes /exhibit: one board, never a second copy in section HTML.
// The Workforce staff application form (workforce-renderer.js), iframed the
// way exhibit_apply is, so there is one form and never a drifted copy.
function renderStaffApply(content, event) {
  const id = `evc-sa-${Math.random().toString(36).slice(2, 8)}`;
  const heading = content.heading
    ? `<h2 class="evc-reg-heading"${ef('heading')}>${escapeHtml(T(content.heading))}</h2>` : '';
  return `<section class="evc-section evc-reg-form-section" id="${id}">
  <div class="evc-container evc-reg-form-inner">
    ${heading}
    <iframe class="evc-reg-frame" src="${EMBED_ORIGIN}/staff-apply?embed=1&amp;lang=${LANG}${PREVIEW ? '&amp;preview=1' : ''}" title="${escapeAttr(T('Apply to work at this event'))}"
            loading="lazy" scrolling="no"
            style="width:100%;border:0;display:block;min-height:520px;"></iframe>
  </div>
</section>
<script>
(function(){
  var frame=document.getElementById('${id}').querySelector('.evc-reg-frame');
  function fit(){
    try{
      var doc=frame.contentWindow.document;
      var h=Math.max(doc.body.scrollHeight, doc.documentElement.scrollHeight);
      if(h>0) frame.style.height=h+'px';
    }catch(e){/* not ready yet */}
  }
  frame.addEventListener('load',function(){ fit(); setInterval(fit,600); });
  window.addEventListener('resize',fit);
})();
</script>`;
}

function renderJobBoard(content, event) {
  const id = `evc-jb-${Math.random().toString(36).slice(2, 8)}`;
  const heading = content.heading
    ? `<h2 class="evc-reg-heading"${ef('heading')}>${escapeHtml(T(content.heading))}</h2>` : '';
  return `<section class="evc-section evc-reg-form-section" id="${id}">
  <div class="evc-container evc-reg-form-inner">
    ${heading}
    <iframe class="evc-reg-frame" src="${EMBED_ORIGIN}/jobs?embed=1&amp;lang=${LANG}" title="${escapeAttr(T('Jobs'))}"
            loading="lazy" scrolling="no"
            style="width:100%;border:0;display:block;min-height:520px;"></iframe>
  </div>
</section>
<script>
(function(){
  var frame=document.getElementById('${id}').querySelector('.evc-reg-frame');
  // The candidate's own link rides into the frame, so Apply works from the
  // fair's home page and not only from /jobs.
  var t=new URLSearchParams(location.search).get('t');
  if(t) frame.src=frame.getAttribute('src')+'&t='+encodeURIComponent(t);
  function fit(){
    try{
      var doc=frame.contentWindow.document;
      var h=Math.max(doc.body.scrollHeight, doc.documentElement.scrollHeight);
      if(h>0) frame.style.height=h+'px';
    }catch(e){/* not ready yet */}
  }
  frame.addEventListener('load',function(){ fit(); setInterval(fit,600); });
  window.addEventListener('resize',fit);
})();
</script>`;
}

function renderExhibitApply(content, event) {
  // Same reasoning as renderRegistrationForm: this section IS the live
  // exhibit-application widget. It embeds /exhibit — the exact same
  // renderExhibitHtml the public /exhibit page and the editor preview use —
  // so there is exactly one apply/checkout flow, never a second drifted copy.
  const id = `evc-ea-${Math.random().toString(36).slice(2, 8)}`;
  const heading = content.heading
    ? `<h2 class="evc-reg-heading"${ef('heading')}>${escapeHtml(T(content.heading))}</h2>` : '';
  return `<section class="evc-section evc-reg-form-section" id="${id}">
  <div class="evc-container evc-reg-form-inner">
    ${heading}
    <iframe class="evc-reg-frame" src="${EMBED_ORIGIN}/exhibit?embed=1&amp;lang=${LANG}${PREVIEW ? '&amp;preview=1' : ''}" title="${escapeAttr(T("Exhibitor application"))}"
            loading="lazy" scrolling="no"
            style="width:100%;border:0;display:block;min-height:520px;"></iframe>
  </div>
</section>
<script>
(function(){
  var frame=document.getElementById('${id}').querySelector('.evc-reg-frame');
  function fit(){
    try{
      var doc=frame.contentWindow.document;
      var h=Math.max(doc.body.scrollHeight, doc.documentElement.scrollHeight);
      if(h>0) frame.style.height=h+'px';
    }catch(e){/* not ready yet */}
  }
  frame.addEventListener('load',function(){ fit(); setInterval(fit,600); });
  window.addEventListener('resize',fit);
})();
</script>`;
}

function renderFloorPlan(content, event) {
  // Same reasoning as renderExhibitApply: this section IS the live floor plan.
  // It embeds /floorplan — the same renderFloorPlanHtml the vendor apply widget
  // and the mobile app's data feed sit on — with no reserve flow, because the
  // public plan is read-only by definition. Fixed height for the same reason
  // the explorer is: the plan sizes itself to its own box.
  const id = `evc-fp-${Math.random().toString(36).slice(2, 8)}`;
  const heading = content.heading
    ? `<h2 class="evc-reg-heading"${ef('heading')}>${escapeHtml(T(content.heading))}</h2>` : '';
  return `<section class="evc-section evc-reg-form-section" id="${id}">
  <div class="evc-container evc-reg-form-inner">
    ${heading}
    <iframe class="evc-reg-frame" src="${EMBED_ORIGIN}/floorplan?embed=1&amp;lang=${LANG}" title="${escapeAttr(T("Floor plan"))}"
            loading="lazy"
            style="width:100%;border:0;display:block;height:720px;"></iframe>
  </div>
</section>`;
}

function renderSeatingPlan(content, event) {
  // Same reasoning as renderFloorPlan: this section IS the live seating plan. It
  // embeds /seating — the same renderSeatingPlanHtml the standalone page and any
  // attendee app's data feed sit on — so there is one plan, never a drifted copy.
  //
  // Note the iframe carries no ?t= token: a personal seat link has to be opened
  // directly (server.js's /seating handler skips the CMS page when a token is
  // present), because a token pasted into a wrapper page would be dropped here.
  const id = `evc-sp-${Math.random().toString(36).slice(2, 8)}`;
  const heading = content.heading
    ? `<h2 class="evc-reg-heading"${ef('heading')}>${escapeHtml(T(content.heading))}</h2>` : '';
  return `<section class="evc-section evc-reg-form-section" id="${id}">
  <div class="evc-container evc-reg-form-inner">
    ${heading}
    <iframe class="evc-reg-frame" src="${EMBED_ORIGIN}/seating?embed=1&amp;lang=${LANG}" title="${escapeAttr(T("Seating plan"))}"
            loading="lazy"
            style="width:100%;border:0;display:block;height:720px;"></iframe>
  </div>
</section>`;
}

function renderVenueMap(content, event) {
  // Same reasoning as renderSeatingPlan: this section IS the live venue map,
  // embedded from /venue, so the page and the attendee app read one map.
  //
  // Not to be confused with renderVenueLocation, which is the address on a
  // street map. This one is the building's own floor drawing.
  const id = `evc-vm-${Math.random().toString(36).slice(2, 8)}`;
  const heading = content.heading
    ? `<h2 class="evc-reg-heading"${ef('heading')}>${escapeHtml(T(content.heading))}</h2>` : '';
  return `<section class="evc-section evc-reg-form-section" id="${id}">
  <div class="evc-container evc-reg-form-inner">
    ${heading}
    <iframe class="evc-reg-frame" src="${EMBED_ORIGIN}/venue?embed=1&amp;lang=${LANG}" title="${escapeAttr(T("Venue map"))}"
            loading="lazy"
            style="width:100%;border:0;display:block;height:720px;"></iframe>
  </div>
</section>`;
}

function renderMeetings(content, event) {
  // Same reasoning as renderSeatingPlan: this section IS the live meetings
  // widget, embedded from /meetings, so the page and both mobile apps read one
  // diary. No ?t= for the same reason — a personal link pasted into a wrapper
  // page would be dropped by the iframe, so /meetings?t=… is opened directly.
  const id = `evc-mt-${Math.random().toString(36).slice(2, 8)}`;
  const heading = content.heading
    ? `<h2 class="evc-reg-heading"${ef('heading')}>${escapeHtml(T(content.heading))}</h2>` : '';
  return `<section class="evc-section evc-reg-form-section" id="${id}">
  <div class="evc-container evc-reg-form-inner">
    ${heading}
    <iframe class="evc-reg-frame" src="${EMBED_ORIGIN}/meetings?embed=1&amp;lang=${LANG}" title="${escapeAttr(T('Meetings'))}"
            loading="lazy"
            style="width:100%;border:0;display:block;height:760px;"></iframe>
  </div>
</section>`;
}

function renderMyAgenda(content, event) {
  // Same reasoning as renderSeatingPlan: this section IS the live agenda. It
  // embeds /agenda — the same renderAgendaHtml the standalone page and the
  // mobile app's data feed sit on — so the programme is never a drifted copy of
  // itself. Unlike schedule_agenda, which is the marketing timetable, this one
  // lets an attendee save sessions.
  //
  // No ?t= here, for the same reason the seating section carries none: a
  // personal link pasted into a wrapper page would be dropped by the iframe.
  // The embed shows the programme read-only and points people at their link.
  const id = `evc-ag-${Math.random().toString(36).slice(2, 8)}`;
  const heading = content.heading
    ? `<h2 class="evc-reg-heading"${ef('heading')}>${escapeHtml(T(content.heading))}</h2>` : '';
  return `<section class="evc-section evc-reg-form-section" id="${id}">
  <div class="evc-container evc-reg-form-inner">
    ${heading}
    <iframe class="evc-reg-frame" src="${EMBED_ORIGIN}/agenda?embed=1&amp;lang=${LANG}" title="${escapeAttr(T('My agenda'))}"
            loading="lazy"
            style="width:100%;border:0;display:block;height:760px;"></iframe>
  </div>
</section>`;
}

function renderSurvey(content, event) {
  // Same reasoning as renderRegistrationForm: this section IS the live survey.
  // It embeds /survey/:id — the same renderSurveyHtml the standalone page, the
  // form-editor preview and the mobile app's data feed sit on — so there is one
  // survey widget, never a drifted copy.
  //
  // An event has many surveys, unlike its one seating plan, so the section has
  // to name one. Nothing is rendered until it does: a heading over an empty box
  // on a live page is worse than no section at all.
  if (!content.survey_id) {
    return `<!-- survey section: no survey chosen yet -->`;
  }
  // No ?t= here, for the same reason the seating section carries none: a
  // personal link pasted into a wrapper page would be dropped by the iframe.
  // Named surveys are opened from their email; this embed is for anonymous ones.
  const id = `evc-sv-${Math.random().toString(36).slice(2, 8)}`;
  const heading = content.heading
    ? `<h2 class="evc-reg-heading"${ef('heading')}>${escapeHtml(T(content.heading))}</h2>` : '';
  return `<section class="evc-section evc-reg-form-section" id="${id}">
  <div class="evc-container evc-reg-form-inner">
    ${heading}
    <iframe class="evc-reg-frame" src="${EMBED_ORIGIN}/survey/${escapeAttr(content.survey_id)}?embed=1&amp;lang=${LANG}"
            title="${escapeAttr(T('Survey'))}" loading="lazy"
            style="width:100%;border:0;display:block;min-height:520px;"></iframe>
  </div>
</section>`;
}

function renderRealEstateExplorer(content, event) {
  // Same reasoning as renderRegistrationForm/renderExhibitApply: this section
  // IS the live 3D compound/unit explorer. It embeds /explore — the exact
  // same renderRealEstateHtml the public /explore page and the editor
  // preview use — so there is exactly one explorer, never a drifted copy.
  //
  // Unlike the form/apply sections, this does NOT auto-fit height to
  // content: a 3D viewport wants a real fixed height, not "however tall the
  // content is" — and since the embedded page sizes itself in vh units
  // relative to the iframe's own box, measuring its scrollHeight to then
  // resize that same box would be circular. Fixed height it is.
  const id = `evc-re-${Math.random().toString(36).slice(2, 8)}`;
  const heading = content.heading
    ? `<h2 class="evc-reg-heading"${ef('heading')}>${escapeHtml(T(content.heading))}</h2>` : '';
  // "full" fills the screen; anything else is clamped rather than trusted,
  // since a height typed as "1e9" or "0" would give the page an unusable frame.
  const full = String(content.height) === 'full';
  const height = full ? '100dvh' : `${Math.min(1400, Math.max(320, parseInt(content.height, 10) || 640))}px`;
  // ?s=<slug> opens the explorer on one building, so a tower can have its own
  // page without a second explorer existing.
  const scene = content.scene ? `&amp;s=${encodeURIComponent(String(content.scene).trim())}` : '';

  // How the explorer is dressed, and what its floating panel is made of. Posted
  // in rather than passed on the URL: the blocks carry authored HTML, which a
  // query string is the wrong place for. The explorer ships complete defaults,
  // so a page that never sends this still renders a finished product.
  const cfg = {
    blocks: Array.isArray(content.blocks) ? content.blocks.filter(b => b && b.type) : null,
    panel: content.panel || 'right',
    panelWidth: Math.min(680, Math.max(240, parseInt(content.panel_width, 10) || 360)),
    panelOpen: content.panel_open !== false,
    pins: content.pins || 'pill',
    stops: content.stops || 'chips',
    notes: content.stop_notes !== false,
    // Injected inside the frame. A section's own override_css lands on the
    // PARENT page and so cannot reach anything in here — this is the only way
    // to restyle the panel, the pins or the chips.
    css: String(content.panel_css || '').trim() || null,
    // Set as CSS variables inside the frame, so one accent value reaches the
    // pins, the active stop chip, the slider and the reserve button at once.
    // Blank means inherit the event's branding, which is the normal case.
    colors: {
      surface: String(content.panel_bg || '').trim() || null,
      text: String(content.panel_text || '').trim() || null,
      accent: String(content.accent || '').trim() || null,
    },
  };

  // NOT evc-reg-form-inner: that is the registration form's 520px reading
  // column, and it was quietly squeezing a 3D viewport into half the page.
  return `<section class="evc-section evc-reg-form-section${full ? ' evc-re-full' : ''}" id="${id}">
  <div class="${full ? 'evc-re-bleed' : 'evc-container'}">
    ${heading}
    <iframe class="evc-reg-frame" id="${id}-f" src="${EMBED_ORIGIN}/explore?embed=1&amp;lang=${LANG}${scene}" title="${escapeAttr(T("3D property explorer"))}"
            loading="lazy"
            style="width:100%;border:0;display:block;height:${height};"></iframe>
  </div>
  <script>
  (function(){
    var f = document.getElementById('${id}-f');
    var cfg = ${scriptJson(cfg)};
    var send = function(){ try { f.contentWindow.postMessage({ type: 'evc-estate-config', config: cfg }, '*'); } catch (e) {} };
    // The explorer says when it is listening, and that is the send that
    // actually matters: its listener goes up before its first await, but the
    // frame's own load event fires earlier still, so a send timed on that
    // alone lands before anything can hear it and the page silently keeps the
    // defaults. The other two are belt and braces for a cached frame.
    window.addEventListener('message', function(e){
      if (e.source === f.contentWindow && e.data && e.data.type === 'evc-estate-ready') send();
    });
    f.addEventListener('load', send);
    if (f.contentWindow && f.contentDocument && f.contentDocument.readyState === 'complete') send();
  })();
  </script>
</section>`;
}

function renderFooter(content, event) {
  const logo = event.logo_url
    ? `<img src="${escapeAttr(event.logo_url)}" alt="${escapeAttr(event.title)}" class="evc-footer-logo" />`
    : `<span class="evc-footer-logo-text">${escapeHtml(event.title)}</span>`;
  // Columns used to be one flat list sliced 4/4 into two hardcoded columns, so
  // a fifth link in the first column was impossible and a third column was
  // out of the question. normalizeSection converts the old shape on read.
  const columns = Array.isArray(content.columns) && content.columns.length
    ? content.columns
    : [
        { heading: content.col1_heading || 'Event', links: (content.links || []).slice(0, 4) },
        { heading: content.col2_heading || 'Info',  links: (content.links || []).slice(4, 8) },
      ].filter(c => c.links.length);
  const colsHtml = columns.map((col, ci) => {
    const items = (col.links || []).map((l, li) =>
      `<a href="${escapeAttr(l.url)}"${ef(`columns.${ci}.links.${li}.label`)}>${escapeHtml(T(l.label))}</a>`).join('');
    if (!items) return '';
    return `<div class="evc-footer-col"><h4${ef(`columns.${ci}.heading`)}>${escapeHtml(T(col.heading || ''))}</h4>${items}</div>`;
  }).join('');
  const legal = (content.legal_links || []).map((l, li) =>
    `<a href="${escapeAttr(l.url)}"${ef(`legal_links.${li}.label`)}>${escapeHtml(T(l.label))}</a>`).join('');
  const socials = (content.social_links || []).map(s =>
    `<a href="${escapeAttr(s.url)}" class="evc-social" aria-label="${escapeHtml(s.platform||'')}" target="_blank" rel="noopener noreferrer">${escapeHtml(s.icon||s.platform||'')}</a>`
  ).join('');
  return `<footer class="evc-footer">
  <div class="evc-container evc-footer-inner">
    <div class="evc-footer-brand">
      ${logo}
      ${content.tagline ? `<p class="evc-footer-tagline"${ef('tagline')}>${escapeHtml(content.tagline)}</p>` : ''}
      ${socials ? `<div class="evc-footer-socials">${socials}</div>` : ''}
    </div>
    ${colsHtml}
  </div>
  <div class="evc-footer-bottom">
    <div class="evc-container evc-footer-bottom-inner">
      <span>&copy; ${new Date().getFullYear()} ${escapeHtml(T(event.title||'Event'))}. ${escapeHtml(T('All rights reserved.'))}</span>
      ${legal ? `<span class="evc-footer-legal">${legal}</span>` : ''}
      ${showsPoweredBy(event.tenant_id) ? `<span class="evc-powered"><a href="https://evenclo.com" target="_blank" rel="noopener noreferrer">${escapeHtml(T('Powered by evenclo'))}</a></span>` : ''}
    </div>
  </div>
</footer>`;
}

function renderStats(content) {
  // 'bars' turns the same numbers into a labelled meter — the "who's in the
  // room" breakdown every conference site wants, without a second section type.
  const bars = content.layout === 'bars';
  const stats = (content.stats || []).map((s, si) => {
    const pct = bars ? Math.max(0, Math.min(100, parseFloat(String(s.value).replace(/[^\d.]/g, '')) || 0)) : 0;
    return `
    <div class="evc-stat${bars ? ' evc-stat--bar' : ''}">
      ${bars ? `<span class="evc-stat-label"${ef(`stats.${si}.label`)}>${escapeHtml(s.label || '')}</span>
      <span class="evc-stat-track" aria-hidden="true"><i style="width:${pct}%"></i></span>
      <span class="evc-stat-value"${ef(`stats.${si}.value`)}>${escapeHtml(s.value || '')}</span>`
      : `<span class="evc-stat-value"${ef(`stats.${si}.value`)}>${escapeHtml(s.value || '')}</span>
      <span class="evc-stat-label"${ef(`stats.${si}.label`)}>${escapeHtml(s.label || '')}</span>
      ${s.note ? `<span class="evc-stat-note"${ef(`stats.${si}.note`)}>${escapeHtml(T(s.note))}</span>` : ''}`}
    </div>`;
  }).join('');
  return `<section class="evc-stats${bars ? ' evc-stats--bars' : ''}" id="stats">
  <div class="evc-container">
    ${content.label ? `<p class="evc-label"${ef('label')}>${escapeHtml(content.label)}</p>` : ''}
    ${content.heading ? `<h2${ef('heading')}>${escapeHtml(T(content.heading))}</h2>` : ''}
    <div class="evc-stats-grid">${stats}</div>
  </div>
</section>`;
}


// ══════════════════════════════════════════════════════════════════
//  Page Editor v2 — per-section settings, animations, editor bridge
// ══════════════════════════════════════════════════════════════════

function parseMaybeJson(v) {
  if (v == null) return null;
  if (typeof v === 'string') { try { return JSON.parse(v); } catch { return null; } }
  return v;
}

const SPACING_SCALE = { none: 0, sm: 32, md: 64, lg: 96, xl: 140 };
function resolveSpacing(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return Math.max(0, Math.min(400, v));
  if (SPACING_SCALE[v] !== undefined) return SPACING_SCALE[v];
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? Math.max(0, Math.min(400, n)) : null;
}
const WIDTH_SCALE = { narrow: '820px', normal: '1140px', wide: '1400px', full: '100%' };
const CORNER_SCALE = { square: ['0px','0px'], soft: ['8px','14px'], round: ['16px','28px'], pill: ['24px','40px'] };
function cssColor(v) {
  // permits hex, rgb()/rgba(), hsl(), and simple gradients built by the editor
  const s = String(v || '').trim();
  if (!s || /[<>"';{}]/.test(s)) return '';
  return s;
}

// Wraps a rendered section in a controllable shell that applies the
// section's `settings` JSONB (background, spacing, layout, colors,
// corners, per-element animations) as scoped CSS custom properties,
// plus legacy bg_override for backwards compatibility.
function wrapSectionShell(section, inner) {
  const st = parseMaybeJson(section.settings) || {};
  const legacy = parseMaybeJson(section.bg_override);
  const classes = ['evc-sec-wrap'];
  const styles = [];
  let overlay = '';

  // ── background (settings wins over legacy bg_override) ──
  let bg = st.background && st.background.type && st.background.type !== 'none' ? st.background : null;
  if (!bg && legacy && legacy.type && legacy.value) {
    bg = legacy.type === 'image'
      ? { type: 'image', image: { url: legacy.value, overlay: typeof legacy.overlay === 'number' ? legacy.overlay : 0.4 } }
      : { type: 'color', color: legacy.value };
  }
  if (bg) {
    if (bg.type === 'color' && cssColor(bg.color)) {
      classes.push('evc-sw--bg');
      styles.push(`background-color:${cssColor(bg.color)}`);
    } else if (bg.type === 'gradient' && bg.gradient) {
      const g = bg.gradient;
      const from = cssColor(g.from), to = cssColor(g.to);
      if (from && to) {
        classes.push('evc-sw--bg');
        const angle = Number.isFinite(+g.angle) ? +g.angle : 160;
        styles.push(`background-image:linear-gradient(${angle}deg, ${from}, ${to})`);
      }
    } else if (bg.type === 'image' && bg.image && bg.image.url) {
      classes.push('evc-sw--bg', 'evc-sw--layered');
      styles.push(`background-image:url('${escapeAttr(bg.image.url)}')`);
      styles.push('background-size:cover');
      styles.push(`background-position:${['top','center','bottom'].includes(bg.image.position) ? bg.image.position : 'center'}`);
      if (bg.image.parallax) styles.push('background-attachment:fixed');
      const ov = typeof bg.image.overlay === 'number' ? Math.max(0, Math.min(1, bg.image.overlay)) : 0.4;
      const ovColor = cssColor(bg.image.overlayColor) || '#000000';
      overlay = `<div class="evc-sw-overlay" aria-hidden="true" style="background:${ovColor};opacity:${ov};"></div>`;
    }
  }

  // ── spacing ──
  const pt = resolveSpacing(st.spacing && st.spacing.paddingTop);
  const pb = resolveSpacing(st.spacing && st.spacing.paddingBottom);
  if (pt != null || pb != null) {
    classes.push('evc-sw--pad');
    styles.push(`--sw-pt:${pt != null ? pt : 96}px`);
    styles.push(`--sw-pb:${pb != null ? pb : 96}px`);
  }

  // ── layout ──
  const layout = st.layout || {};
  if (layout.width && WIDTH_SCALE[layout.width] && layout.width !== 'normal') {
    styles.push(`--sw-maxw:${WIDTH_SCALE[layout.width]}`);
  }
  if (layout.align === 'center' || layout.align === 'start' || layout.align === 'end') {
    classes.push(`evc-sw--align-${layout.align}`);
  }

  // ── per-section color overrides (scoped CSS custom properties) ──
  const colors = st.colors || {};
  if (cssColor(colors.text))    {
    styles.push(`--ev-text:${cssColor(colors.text)}`);
    styles.push(`--ev-text-muted:${cssColor(colors.muted) || cssColor(colors.text)}`);
    // --ev-border is derived from --ev-text at :root, so it does NOT follow a
    // section-level text override — re-derive it here or a light band inside a
    // dark theme gets invisible hairlines.
    styles.push(`--ev-border:color-mix(in srgb, ${cssColor(colors.text)} 14%, transparent)`);
  }
  else if (cssColor(colors.muted)) styles.push(`--ev-text-muted:${cssColor(colors.muted)}`);
  if (cssColor(colors.accent))  styles.push(`--ev-accent:${cssColor(colors.accent)}`);
  if (cssColor(colors.primary)) styles.push(`--ev-primary:${cssColor(colors.primary)}`);
  // Cards read from --ev-bg (speakers) and --ev-surface (tickets, panels), so a
  // section that flips light/dark has to flip both, not just the wrapper's own
  // background colour.
  if (cssColor(colors.bg))      styles.push(`--ev-bg:${cssColor(colors.bg)}`);
  if (cssColor(colors.surface)) styles.push(`--ev-surface:${cssColor(colors.surface)}`);

  // ── corners ──
  if (st.corners && CORNER_SCALE[st.corners]) {
    const [r, rl] = CORNER_SCALE[st.corners];
    styles.push(`--ev-radius:${r}`); styles.push(`--ev-radius-lg:${rl}`);
  }

  // ── layout knobs (grid / cards / chips / media / type) + decor layers ──
  applyKnobs(st, classes, styles);
  const decor = renderDecor(st.decor);
  if (decor) classes.push('evc-sw--layered');

  if (st.customClass && /^[a-zA-Z0-9 _-]{1,120}$/.test(st.customClass)) classes.push(st.customClass);

  // ── per-element animations ──
  let animsAttr = '';
  const anims = st.anims && typeof st.anims === 'object' ? st.anims : null;
  if (anims && Object.values(anims).some(a => a && a.preset && a.preset !== 'none')) {
    animsAttr = ` data-evc-anims="${escapeAttr(JSON.stringify(anims))}"`;
  }

  // ── editor decorations ──
  let editorAttrs = '';
  if (EDITOR_MODE) {
    editorAttrs = ` data-evc-section-id="${escapeAttr(section.id)}" data-evc-type="${escapeAttr(section.type)}"`;
    if (section.visible === false) classes.push('evc-sw--hidden');
  }

  const styleAttr = styles.length ? ` style="${styles.join(';')}"` : '';
  // Several knobs share a gate class (every grid knob needs evc-sw--grid), so
  // dedupe rather than making each caller check.
  const classAttr = [...new Set(classes)].join(' ');
  return `<div class="${classAttr}"${styleAttr}${animsAttr}${editorAttrs}>${overlay}${decor}${inner}</div>`;
}

const SETTINGS_CSS = `
/* ── Page Editor v2 section shell ── */
.evc-sec-wrap { position: relative; }
.evc-sw-overlay, .evc-sw-decor { position: absolute; inset: 0; pointer-events: none; z-index: 0; }
.evc-sw--layered > *:not(.evc-sw-overlay):not(.evc-sw-decor) { position: relative; z-index: 1; }
/* Decor layers are deliberately oversized — a 104vw ring set, a glow hanging
   off the bottom edge. Unclipped they widen the DOCUMENT, and since every
   section is a centred max-width container, the whole page then sits off-centre
   with dead space down one side; the narrower the viewport, the worse the
   ratio, which is why it only ever showed up on phones. clip, not hidden, so a
   sticky child inside a decorated section still sticks. */
.evc-sw--layered { overflow: clip; }
.evc-sw--bg > section, .evc-sw--bg > footer, .evc-sw--bg > header { background: transparent !important; }
.evc-sw--pad > section, .evc-sw--pad > footer { padding-top: var(--sw-pt) !important; padding-bottom: var(--sw-pb) !important; }
.evc-sec-wrap .evc-container { max-width: var(--sw-maxw, var(--ev-container, 1140px)); }
.evc-sw--align-center { text-align: center; }
.evc-sw--align-center .evc-about-highlight, .evc-sw--align-center .evc-session { text-align: start; }
.evc-sw--align-start { text-align: start; }
.evc-sw--align-end { text-align: end; }
.evc-sw--hidden { opacity: 0.35; outline: 2px dashed rgba(255,255,255,0.35); outline-offset: -2px; }
/* stats section (new renderer) */
.evc-stats { padding: 72px 0; }
.evc-stats-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 28px; text-align: center; }
.evc-stat-value { display: block; font-size: clamp(2rem, 4vw, 3rem); font-weight: 800; color: var(--ev-accent); line-height: 1.1; }
.evc-stat-label { display: block; margin-top: 6px; font-size: 0.85rem; text-transform: uppercase; letter-spacing: 0.08em; color: var(--ev-text-muted); }
`;

// ══════════════════════════════════════════════════════════════════════════
//  Layout knobs
// ══════════════════════════════════════════════════════════════════════════
// What a section can be told about its own shape without its renderer knowing:
// how many columns, whether the cards are filled or outlined, what decorates
// the background. Read ONLY here, in wrapSectionShell — renderers stay dumb, so
// one knob works across every section that has a grid rather than needing 26
// separate implementations.
//
// THE RULE: a knob that isn't set emits nothing — no class, no custom property.
// Section CSS therefore stays exactly as BASE_CSS declares it, and a page with
// no knobs renders byte-for-byte what it rendered before any of this existed.
// scripts/test-knobs.mjs asserts that, and every knob rule below is gated on a
// class so it is true by construction rather than by care.

// Every card-ish element, in one place. ANIMATION_SCRIPT's `item` group and the
// card/hover knobs both need this list; it used to exist only inside the
// animation script, where renaming a class silently killed its animation.
const ITEM_SELECTOR = '.evc-speaker-card,.evc-testimonial-card,.evc-ticket-card,.evc-gallery-item,'
  + '.evc-faq-item,.evc-session,.evc-sponsor-tier,.evc-about-highlight,.evc-stat,.evc-cd-unit,.evc-amenity';

const GAP_SCALE   = { none: '0px', hairline: 'var(--ev-line-w, 1px)', xs: '8px', sm: '14px', md: '28px', lg: '44px' };
const pick        = (v, allowed) => (allowed.includes(v) ? v : null);
const clamp       = (v, lo, hi, d) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
// Track lists come from a picker, but `template` is free text: allow only what
// a grid track list can contain, so it can never break out of the style attr.
const TRACKS_RE   = /^[\dA-Za-z .%(),/_-]{1,120}$/;

// Resolve a colour knob. A token name keeps the organizer's palette wired up
// (they change the accent, the hero glow follows); anything else falls through
// to cssColor's own validation.
function tok(value, fallbackToken, alpha) {
  const TOKENS = { primary: '--ev-primary', accent: '--ev-accent', text: '--ev-text',
    bg: '--ev-bg', surface: '--ev-surface', border: '--ev-border' };
  const name = TOKENS[value] || TOKENS[fallbackToken];
  if (!TOKENS[value] && value && cssColor(value)) {
    const a = clamp(alpha, 0, 1, 1);
    return a >= 1 ? cssColor(value) : `color-mix(in srgb, ${cssColor(value)} ${Math.round(a * 100)}%, transparent)`;
  }
  const a = clamp(alpha, 0, 1, 1);
  return a >= 1 ? `var(${name})` : `color-mix(in srgb, var(${name}) ${Math.round(a * 100)}%, transparent)`;
}

function maskFade(dir) {
  const d = pick(dir, ['top', 'bottom', 'start', 'end']);
  if (!d) return '';
  const to = d === 'top' ? 'to top' : d === 'bottom' ? 'to bottom' : (d === 'start' ? 'to left' : 'to right');
  const g = `linear-gradient(${to}, rgba(0,0,0,1), transparent 70%)`;
  return `-webkit-mask-image:${g};mask-image:${g};`;
}

// Where a decor layer sits. Default is the whole section; the corner/edge
// placements are for the round ones (a glow rising off the bottom edge).
function place(at, size) {
  const s = /^[\d.]+(px|vw|vh|%)$/.test(String(size)) ? String(size) : '70vw';
  const box = `width:${s};height:${s};border-radius:50%;`;
  switch (pick(at, ['top', 'bottom', 'top-start', 'top-end', 'bottom-start', 'bottom-end', 'center'])) {
    case 'top':          return `inset:auto;left:50%;top:calc(${s} / -2.6);transform:translateX(-50%);${box}`;
    case 'bottom':       return `inset:auto;left:50%;bottom:calc(${s} / -2.6);transform:translateX(-50%);${box}`;
    case 'center':       return `inset:auto;left:50%;top:50%;transform:translate(-50%,-50%);${box}`;
    case 'top-start':    return `inset:auto;left:calc(${s} / -3);top:calc(${s} / -3);${box}`;
    case 'top-end':      return `inset:auto;right:calc(${s} / -3);top:calc(${s} / -3);${box}`;
    case 'bottom-start': return `inset:auto;left:calc(${s} / -3);bottom:calc(${s} / -3);${box}`;
    case 'bottom-end':   return `inset:auto;right:calc(${s} / -3);bottom:calc(${s} / -3);${box}`;
    default:             return '';
  }
}

// A parameterised decorative layer. This is what stops "the hero needs a
// starfield" from meaning "the template hand-writes override_css" — the
// organizer gets the same effect as data, with their own colours in it.
const DECOR = {
  stars: (c) => `background-image:radial-gradient(${tok(c.color, 'text', clamp(c.dotOpacity, 0, 1, 0.5))} 1px, transparent 1px);`
    + `background-size:${clamp(c.size, 8, 200, 44)}px ${clamp(c.size, 8, 200, 44)}px;`
    + `opacity:${clamp(c.opacity, 0, 1, 0.42)};` + maskFade(c.fade || 'bottom'),
  grid: (c) => `background-image:linear-gradient(${tok(c.color, 'border', 1)} 1px, transparent 1px),`
    + `linear-gradient(90deg, ${tok(c.color, 'border', 1)} 1px, transparent 1px);`
    + `background-size:${clamp(c.size, 8, 400, 64)}px ${clamp(c.size, 8, 400, 64)}px;`
    + `opacity:${clamp(c.opacity, 0, 1, 0.5)};` + maskFade(c.fade),
  glow: (c) => `background:radial-gradient(circle, ${tok(c.color, 'primary', clamp(c.strength, 0, 1, 0.42))} 0%, transparent 62%);`
    + place(c.at || 'bottom', c.size || '76vw'),
  rings: (c) => `background:repeating-radial-gradient(circle at 50% 50%, transparent 0 ${clamp(c.gap, 8, 300, 62)}px,`
    + ` ${tok(c.color, 'accent', clamp(c.strength, 0, 1, 0.24))} ${clamp(c.gap, 8, 300, 62)}px ${clamp(c.gap, 8, 300, 62) + 1}px);`
    + place(c.at || 'bottom', c.size || '104vw') + maskFade(c.fade || 'top'),
  noise: (c) => {
    const svg = `<svg xmlns='http://www.w3.org/2000/svg'><filter id='n'><feTurbulence type='fractalNoise' baseFrequency='.8'/></filter><rect width='100%' height='100%' filter='url(%23n)'/></svg>`;
    return `background-image:url("data:image/svg+xml,${svg.replace(/"/g, "'").replace(/#/g, '%23')}");`
      + `opacity:${clamp(c.opacity, 0, 0.4, 0.05)};`;
  },
  image: (c) => {
    const url = cssColor(c.url) && /^(https?:|data:|\/)/.test(c.url) ? c.url : '';
    if (!url) return '';
    const w = /^[\d.]+(px|vw|%)$/.test(String(c.width)) ? c.width : '100%';
    return `background-image:url('${escapeAttr(url)}');background-repeat:no-repeat;background-size:contain;`
      + `background-position:${pick(c.at, ['top', 'bottom', 'center']) || 'bottom'} center;`
      + `width:${w};left:50%;transform:translateX(-50%);opacity:${clamp(c.opacity, 0, 1, 1)};`;
  },
};

function renderDecor(list) {
  if (!Array.isArray(list) || !list.length) return '';
  return list.slice(0, 6).map(layer => {
    const build = layer && DECOR[layer.type];
    if (!build) return '';
    const css = build(layer);
    return css ? `<div class="evc-sw-decor" aria-hidden="true" style="${escapeAttr(css)}"></div>` : '';
  }).join('');
}

// Translate settings.{grid,card,chip,media,type} into classes + custom
// properties. Mutates the two arrays wrapSectionShell already builds.
function applyKnobs(st, classes, styles) {
  const g = st.grid || {};
  if (g.template && TRACKS_RE.test(g.template)) { classes.push('evc-sw--grid'); styles.push(`--sw-cols:${g.template}`); }
  else if (g.columns) {
    classes.push('evc-sw--grid');
    styles.push(`--sw-cols:${g.columns === 'auto' ? 'repeat(auto-fit,minmax(220px,1fr))' : `repeat(${clamp(g.columns, 1, 8, 3)},minmax(0,1fr))`}`);
  }
  if (g.columnsMd) styles.push(`--sw-cols-md:repeat(${clamp(g.columnsMd, 1, 6, 2)},minmax(0,1fr))`);
  if (g.columnsSm) styles.push(`--sw-cols-sm:repeat(${clamp(g.columnsSm, 1, 4, 1)},minmax(0,1fr))`);
  if (g.gap != null && g.gap !== '') {
    classes.push('evc-sw--grid');
    styles.push(`--sw-gap:${GAP_SCALE[g.gap] || `${clamp(g.gap, 0, 120, 24)}px`}`);
  }
  // The 1px-gap trick: the grid paints a hairline and each cell paints over it,
  // so the rules land exactly between cells with no borders to double up.
  const divider = pick(g.divider, ['hairline', 'rule']);
  if (divider) { classes.push('evc-sw--grid', 'evc-sw--div'); if (divider === 'rule') styles.push('--sw-rule:2px'); }
  if (g.order === 'media-first') classes.push('evc-sw--order-media');

  const c = st.card || {};
  const cardStyle = pick(c.style, ['fill', 'outline', 'ghost', 'raised', 'plain']);
  if (cardStyle) classes.push('evc-sw--card', `evc-sw--card-${cardStyle}`);
  const cardBorder = pick(c.border, ['none', 'hairline', 'strong']);
  if (cardBorder) { classes.push('evc-sw--card'); styles.push(`--sw-card-bw:${cardBorder === 'none' ? '0px' : cardBorder === 'strong' ? '2px' : 'var(--ev-line-w, 1px)'}`); }
  if (c.padding != null && c.padding !== '') { classes.push('evc-sw--card'); styles.push(`--sw-card-pad:${clamp(c.padding, 0, 96, 24)}px`); }
  const hover = pick(c.hover, ['none', 'lift', 'glow', 'border']);
  if (hover) classes.push(`evc-sw--hover-${hover}`);

  const ch = st.chip || {};
  const chipStyle = pick(ch.style, ['solid', 'outline', 'soft', 'text']);
  if (chipStyle) classes.push('evc-sw--chip', `evc-sw--chip-${chipStyle}`);
  const chipShape = pick(ch.shape, ['pill', 'rounded', 'square']);
  if (chipShape) { classes.push('evc-sw--chip'); styles.push(`--sw-chip-r:${chipShape === 'pill' ? '999px' : chipShape === 'rounded' ? '6px' : '0px'}`); }
  if (ch.case) { classes.push('evc-sw--chip'); styles.push(`--sw-chip-case:${ch.case === 'upper' ? 'uppercase' : 'none'}`); }
  if (ch.tracking != null) { classes.push('evc-sw--chip'); styles.push(`--sw-chip-track:${clamp(ch.tracking, -0.1, 0.5, 0.12)}em`); }
  if (ch.size != null) { classes.push('evc-sw--chip'); styles.push(`--sw-chip-size:${clamp(ch.size, 8, 24, 11)}px`); }
  // Eyebrows default to the accent, which is also the CTA colour — fine on a
  // dark theme, unreadable when the accent is a light amber on white.
  if (ch.color) { classes.push('evc-sw--chip'); styles.push(`--sw-chip-color:${tok(ch.color, 'accent', 1)}`); }

  const m = st.media || {};
  const aspect = pick(m.aspect, ['1/1', '4/3', '3/2', '16/9', '3/4', 'auto']);
  if (aspect && aspect !== 'auto') { classes.push('evc-sw--media'); styles.push(`--sw-aspect:${aspect}`); }
  if (pick(m.fit, ['cover', 'contain'])) { classes.push('evc-sw--media'); styles.push(`--sw-fit:${m.fit}`); }
  const shape = pick(m.shape, ['circle', 'rounded', 'square']);
  if (shape) { classes.push('evc-sw--media'); styles.push(`--sw-media-r:${shape === 'circle' ? '50%' : shape === 'rounded' ? 'var(--ev-radius)' : '0px'}`); }
  if (m.captions === 'overlay') classes.push('evc-sw--cap-overlay');
  if (m.captions === 'none') classes.push('evc-sw--cap-none');

  const ty = st.type || {};
  const FONT_ROLE = { display: 'var(--ev-font-display)', body: 'var(--ev-font)', mono: 'var(--ev-font-mono)' };
  const typeVars = (cfg, prefix) => {
    if (!cfg) return;
    classes.push('evc-sw--type');
    if (FONT_ROLE[cfg.font]) styles.push(`--sw-${prefix}-font:${FONT_ROLE[cfg.font]}`);
    if (cfg.size && TEXT_SCALE[cfg.size]) styles.push(`--sw-${prefix}-size:var(--ev-text-${cfg.size})`);
    if (cfg.weight != null) styles.push(`--sw-${prefix}-weight:${clamp(cfg.weight, 100, 900, 700)}`);
    if (cfg.tracking != null) styles.push(`--sw-${prefix}-track:${clamp(cfg.tracking, -0.15, 0.5, 0)}em`);
    if (cfg.leading != null) styles.push(`--sw-${prefix}-lead:${clamp(cfg.leading, 0.7, 2.4, 1.2)}`);
    if (cfg.case) styles.push(`--sw-${prefix}-case:${cfg.case === 'upper' ? 'uppercase' : 'none'}`);
  };
  typeVars(ty.heading, 'h');
  typeVars(ty.eyebrow, 'eb');
  typeVars(ty.body, 'body');
  if (ty.body && ty.body.measure && /^\d{2,3}ch$/.test(ty.body.measure)) styles.push(`--sw-body-measure:${ty.body.measure}`);
  if (ty.heading && pick(ty.heading.fill, ['outline', 'outline-after-first', 'gradient']))
    classes.push(`evc-sw--fill-${ty.heading.fill}`);
  // No `sticky` knob: the navbar already goes from transparent to a blurred
  // solid on scroll (.evc-navbar.is-scrolled, driven by NAVBAR_SCRIPT), which
  // is the only behaviour anyone has wanted. A knob would just be a second way
  // to spell the default.
}

// Knob stylesheet. Every rule is gated on an evc-sw--* class that applyKnobs
// only emits when the knob is set, so this whole block is inert on a page that
// doesn't use it. Each grid keeps its own default inside the var() fallback —
// without that, setting only `gap` would leave grid-template-columns invalid
// and collapse the section to one column.
const KNOB_CSS = `
/* ── grid ── */
.evc-sw--grid .evc-speakers-grid      { grid-template-columns: var(--sw-cols, repeat(auto-fill, minmax(230px, 1fr))); gap: var(--sw-gap, 24px); }
.evc-sw--grid .evc-pricing-grid       { grid-template-columns: var(--sw-cols, repeat(auto-fit, minmax(260px, 1fr)));  gap: var(--sw-gap, 24px); }
.evc-sw--grid .evc-gallery-grid       { grid-template-columns: var(--sw-cols, repeat(3, 1fr));                        gap: var(--sw-gap, 16px); }
.evc-sw--grid .evc-testimonials-grid  { grid-template-columns: var(--sw-cols, repeat(auto-fill, minmax(300px, 1fr))); gap: var(--sw-gap, 24px); }
.evc-sw--grid .evc-stats-grid         { grid-template-columns: var(--sw-cols, repeat(auto-fit, minmax(160px, 1fr)));  gap: var(--sw-gap, 28px); }
.evc-sw--grid .evc-exhibit-grid       { grid-template-columns: var(--sw-cols, repeat(auto-fit, minmax(260px, 1fr)));  gap: var(--sw-gap, 24px); }
.evc-sw--grid .evc-footer-inner       { grid-template-columns: var(--sw-cols, 2fr 1fr 1fr);                           gap: var(--sw-gap, 48px); }
.evc-sw--grid .evc-about-highlights   { gap: var(--sw-gap, 20px); }
.evc-sw--grid .evc-sponsor-logos      { gap: var(--sw-gap, 20px); }
.evc-sw--grid .evc-faq-list           { gap: var(--sw-gap, 12px); }
@media (max-width: 1024px) {
  .evc-sw--grid .evc-speakers-grid, .evc-sw--grid .evc-pricing-grid, .evc-sw--grid .evc-gallery-grid,
  .evc-sw--grid .evc-testimonials-grid, .evc-sw--grid .evc-stats-grid, .evc-sw--grid .evc-footer-inner
  { grid-template-columns: var(--sw-cols-md, var(--sw-cols)); }
}
@media (max-width: 640px) {
  .evc-sw--grid .evc-speakers-grid, .evc-sw--grid .evc-pricing-grid, .evc-sw--grid .evc-gallery-grid,
  .evc-sw--grid .evc-testimonials-grid, .evc-sw--grid .evc-stats-grid, .evc-sw--grid .evc-footer-inner
  { grid-template-columns: var(--sw-cols-sm, repeat(1, minmax(0,1fr))); }
}
/* Hairline rules between cells: the grid shows through a 1px gap. */
.evc-sw--div .evc-stats-grid, .evc-sw--div .evc-speakers-grid, .evc-sw--div .evc-pricing-grid,
.evc-sw--div .evc-testimonials-grid, .evc-sw--div .evc-exhibit-grid {
  gap: var(--sw-rule, var(--ev-line-w, 1px));
  background: var(--ev-hairline, var(--ev-border));
  border-block: var(--sw-rule, var(--ev-line-w, 1px)) solid var(--ev-hairline, var(--ev-border));
}
.evc-sw--div .evc-stat, .evc-sw--div .evc-speaker-card, .evc-sw--div .evc-ticket-card,
.evc-sw--div .evc-testimonial-card, .evc-sw--div .evc-exhibit-card {
  background: var(--ev-surface); border-radius: 0; border: 0;
  padding: var(--sw-card-pad, 28px) var(--sw-card-pad, 22px);
}
.evc-sw--order-media .evc-venue-grid, .evc-sw--order-media .evc-about-grid { direction: rtl; }
.evc-sw--order-media .evc-venue-grid > *, .evc-sw--order-media .evc-about-grid > * { direction: ltr; }
[dir="rtl"] .evc-sw--order-media .evc-venue-grid, [dir="rtl"] .evc-sw--order-media .evc-about-grid { direction: ltr; }
[dir="rtl"] .evc-sw--order-media .evc-venue-grid > *, [dir="rtl"] .evc-sw--order-media .evc-about-grid > * { direction: rtl; }

/* ── cards ── */
.evc-sw--card ${ITEM_SELECTOR.split(',').join(', .evc-sw--card ')} {
  border-width: var(--sw-card-bw, 1px); padding: var(--sw-card-pad, 24px);
}
.evc-sw--card-fill    ${ITEM_SELECTOR.split(',').join(', .evc-sw--card-fill ')}    { background: var(--ev-surface); border-style: solid; border-color: var(--ev-border); }
.evc-sw--card-outline ${ITEM_SELECTOR.split(',').join(', .evc-sw--card-outline ')} { background: transparent; border-style: solid; border-color: var(--ev-border); }
.evc-sw--card-ghost   ${ITEM_SELECTOR.split(',').join(', .evc-sw--card-ghost ')}   { background: color-mix(in srgb, var(--ev-text) 5%, transparent); border-style: solid; border-color: var(--ev-border); }
.evc-sw--card-raised  ${ITEM_SELECTOR.split(',').join(', .evc-sw--card-raised ')}  { background: var(--ev-surface); border: 0; box-shadow: var(--ev-shadow); }
.evc-sw--card-plain   ${ITEM_SELECTOR.split(',').join(', .evc-sw--card-plain ')}   { background: transparent; border: 0; box-shadow: none; padding-inline: 0; }
.evc-sw--hover-none   ${ITEM_SELECTOR.split(',').join(':hover, .evc-sw--hover-none ')}:hover   { transform: none; box-shadow: none; }
.evc-sw--hover-lift   ${ITEM_SELECTOR.split(',').join(':hover, .evc-sw--hover-lift ')}:hover   { transform: translateY(-4px); }
.evc-sw--hover-glow   ${ITEM_SELECTOR.split(',').join(':hover, .evc-sw--hover-glow ')}:hover   { box-shadow: 0 10px 40px color-mix(in srgb, var(--ev-primary) 30%, transparent); }
.evc-sw--hover-border ${ITEM_SELECTOR.split(',').join(':hover, .evc-sw--hover-border ')}:hover { border-color: var(--ev-accent); }

/* ── chips & eyebrows ── */
.evc-sw--chip .evc-label, .evc-sw--chip .evc-session-track, .evc-sw--chip .evc-hero-badge,
.evc-sw--chip .evc-ticket-badge, .evc-sw--chip .evc-sponsor-tier-name, .evc-sw--chip .evc-social-link {
  border-radius: var(--sw-chip-r, 999px);
  text-transform: var(--sw-chip-case, uppercase);
  letter-spacing: var(--sw-chip-track, 0.12em);
  font-size: var(--sw-chip-size, 0.6875rem);
}
.evc-sw--chip .evc-label { color: var(--sw-chip-color, var(--ev-accent)); }
.evc-sw--chip-solid .evc-session-track, .evc-sw--chip-solid .evc-hero-badge, .evc-sw--chip-solid .evc-ticket-badge { background: var(--ev-accent); color: var(--ev-bg); border-color: transparent; }
.evc-sw--chip-outline .evc-session-track, .evc-sw--chip-outline .evc-hero-badge, .evc-sw--chip-outline .evc-ticket-badge { background: transparent; border: 1px solid var(--ev-border); color: var(--ev-text-muted); }
.evc-sw--chip-soft .evc-session-track, .evc-sw--chip-soft .evc-hero-badge, .evc-sw--chip-soft .evc-ticket-badge { background: color-mix(in srgb, var(--ev-accent) 16%, transparent); color: var(--ev-accent); border-color: transparent; }
.evc-sw--chip-text .evc-session-track, .evc-sw--chip-text .evc-hero-badge, .evc-sw--chip-text .evc-ticket-badge { background: transparent; border: 0; padding-inline: 0; color: var(--ev-text-muted); }

/* ── media ── */
.evc-sw--media .evc-speaker-img-wrap, .evc-sw--media .evc-gallery-item, .evc-sw--media .evc-about-img { aspect-ratio: var(--sw-aspect, auto); }
.evc-sw--media .evc-speaker-img, .evc-sw--media .evc-gallery-item img, .evc-sw--media .evc-testimonial-avatar { object-fit: var(--sw-fit, cover); border-radius: var(--sw-media-r, 0); }
.evc-sw--media .evc-speaker-img-wrap { border-radius: var(--sw-media-r, 0); overflow: hidden; }
/* A wide gallery tile is two cells of the same rhythm, so its aspect derives
   from the base one rather than being a second knob to keep in sync. */
.evc-sw--media .evc-gallery-wide { aspect-ratio: calc(2 * (var(--sw-aspect, 4/3))); }
.evc-sw--cap-none .evc-gallery-caption { display: none; }
.evc-sw--cap-overlay .evc-gallery-item { position: relative; }
.evc-sw--cap-overlay .evc-gallery-caption {
  position: absolute; inset-inline: 14px; bottom: 12px; margin: 0; z-index: 2;
  color: #fff; text-shadow: 0 1px 12px rgba(0,0,0,.65);
}
.evc-sw--cap-overlay .evc-gallery-item::after {
  content: ""; position: absolute; inset: 0; z-index: 1; pointer-events: none;
  background: linear-gradient(to top, rgba(0,0,0,.62), transparent 55%);
}

/* ══ variants & content added in Phase 3 ══
   These are plain section CSS, not knobs: each is inert unless the renderer
   emits the element, so nothing here affects an existing page. */

/* hero: pill row, micro line, inline clock, scroll cue, split title lines */
.evc-hero-pills { display: flex; flex-wrap: wrap; justify-content: inherit; gap: 10px; margin-bottom: 20px; }
.evc-hero-content .evc-hero-pills { justify-content: center; }
.evc-hero-pills .evc-hero-badge { margin-bottom: 0; display: inline-flex; align-items: center; gap: 7px; }
.evc-hero-badge.evc-pill--hot { border-color: color-mix(in srgb, var(--ev-primary) 55%, transparent); color: color-mix(in srgb, var(--ev-primary) 80%, var(--ev-text)); }
.evc-pill-dot { width: 6px; height: 6px; border-radius: 50%; background: currentColor; flex: none; animation: evc-pulse 2.2s infinite; }
@keyframes evc-pulse { 0% { box-shadow: 0 0 0 0 currentColor; opacity: 1; } 70% { box-shadow: 0 0 0 7px transparent; opacity: .75; } 100% { box-shadow: 0 0 0 0 transparent; opacity: 1; } }
.evc-hero-line { display: block; }
.evc-hero-micro { margin-top: 12px; font-family: var(--ev-font-mono); font-size: 0.72rem; letter-spacing: .05em; color: var(--ev-text-muted); }
.evc-hero-clock { margin-top: 30px; display: flex; justify-content: center; }
.evc-hero-clock .evc-countdown-units { gap: 10px; }
.evc-hero-clock .evc-cd-unit { min-width: 78px; padding: 11px 10px 9px; border-radius: var(--ev-radius); background: color-mix(in srgb, var(--ev-text) 7%, transparent); border: 1px solid var(--ev-border); }
.evc-hero-cue { position: absolute; inset-inline: 0; bottom: 24px; text-align: center; z-index: 2; font-family: var(--ev-font-mono); font-size: 0.62rem; letter-spacing: .2em; text-transform: uppercase; color: var(--ev-text-muted); }

/* stats: sub-caption and the bars variant */
.evc-stat-note { display: block; margin-top: 7px; font-size: 0.78rem; line-height: 1.45; color: var(--ev-text-muted); }
.evc-stats--bars .evc-stats-grid { grid-template-columns: var(--sw-cols, 1fr); gap: var(--sw-gap, 2px); background: none; border: 0; }
.evc-stat--bar { display: flex; align-items: center; gap: 14px; padding: 9px 0; background: none; }
.evc-stat--bar .evc-stat-label { flex: none; width: 150px; margin: 0; text-transform: none; letter-spacing: 0; font-size: 0.875rem; color: var(--ev-text); }
.evc-stat-track { flex: 1; height: 7px; border-radius: 999px; background: color-mix(in srgb, var(--ev-text) 10%, transparent); overflow: hidden; }
.evc-stat-track i { display: block; height: 100%; border-radius: 999px; background: var(--ev-primary); }
.evc-stat--bar .evc-stat-value { flex: none; width: 52px; text-align: end; font-size: 0.875rem; font-family: var(--ev-font-mono); color: var(--ev-text); }

/* about: meters, and the split-cards variant */
.evc-meters { margin-top: 30px; background: var(--ev-surface); border: 1px solid var(--ev-border); border-radius: var(--ev-radius-lg); padding: 20px 22px; }
.evc-meter { display: flex; align-items: center; gap: 14px; padding: 8px 0; }
.evc-meter-label { flex: none; width: 150px; font-size: 0.875rem; color: var(--ev-text-muted); }
.evc-meter-track { flex: 1; height: 7px; border-radius: 999px; background: color-mix(in srgb, var(--ev-text) 10%, transparent); overflow: hidden; }
.evc-meter-track i { display: block; height: 100%; border-radius: 999px; background: var(--ev-primary); }
.evc-meter:nth-child(3n) .evc-meter-track i { background: var(--ev-accent); }
.evc-meter-value { flex: none; width: 48px; text-align: end; font-family: var(--ev-font-mono); font-size: 0.8125rem; }
.evc-about--split-cards .evc-about-grid { align-items: start; }
.evc-about--split-cards .evc-about-visual { display: block; }
.evc-about--split-cards .evc-about-highlights { display: flex; flex-direction: column; gap: 14px; }

/* speakers: tag chip + initials monogram */
.evc-speaker-tag { display: inline-block; margin-top: 12px; padding: 3px 9px; border: 1px solid var(--ev-border); border-radius: var(--sw-chip-r, 5px); font-family: var(--ev-font-mono); font-size: 0.6rem; letter-spacing: .13em; text-transform: uppercase; color: var(--ev-text-muted); }
.evc-speaker-tag--key { border-color: color-mix(in srgb, var(--ev-accent) 55%, transparent); color: var(--ev-accent); }
.evc-avatar-initials { display: flex; align-items: center; justify-content: center; width: 100%; height: 100%; font-family: var(--ev-font-display); font-weight: 700; font-size: 1.15rem; color: var(--ev-bg); background: var(--ev-accent); }
.evc-testimonial-avatar.evc-avatar-initials { width: 38px; height: 38px; border-radius: 50%; font-size: 0.8125rem; flex: none; }

/* schedule: the ruled grid variant */
.evc-sc-daypills { border: 0; gap: 8px; flex-wrap: wrap; }
.evc-sc-daypills .evc-tab-btn { border: 1px solid var(--ev-border); border-radius: 999px; padding: 10px 20px; line-height: 1.2; }
.evc-sc-daypills .evc-tab-btn small { display: block; font-family: var(--ev-font-mono); font-size: 0.6rem; opacity: .7; margin-top: 2px; letter-spacing: .05em; }
.evc-sc-daypills .evc-tab-btn.evc-active { background: var(--ev-text); border-color: var(--ev-text); color: var(--ev-bg); }
.evc-sc-gridtable { border: 1px solid var(--ev-border); border-radius: var(--ev-radius-lg); overflow: hidden; background: var(--ev-surface); }
.evc-sc-grid-row { display: grid; grid-template-columns: 112px 128px minmax(0,1fr) 170px; gap: 18px; align-items: center; padding: 16px 20px; border-bottom: 1px solid var(--ev-border); }
.evc-sc-grid-row:last-child { border-bottom: 0; }
.evc-sc-grid-row .evc-session-time i { display: block; font-style: normal; font-size: 0.7rem; color: var(--ev-text-muted); margin-top: 3px; }
.evc-sc-grid-row .evc-session-track { justify-self: start; }
.evc-sc-grid-row .evc-session-title { font-size: 0.97rem; }
.evc-session-room { font-family: var(--ev-font-mono); font-size: 0.72rem; color: var(--ev-text-muted); text-align: end; letter-spacing: .04em; }
@media (max-width: 900px) {
  .evc-sc-grid-row { grid-template-columns: 96px minmax(0,1fr); gap: 12px; }
  .evc-sc-grid-row .evc-session-track, .evc-sc-grid-row .evc-session-room { grid-column: 2; text-align: start; }
}

/* pricing: excluded features, availability, footnote */
.evc-ticket-feature--no { color: var(--ev-text-muted); }
.evc-ticket-feature--no .evc-tick { opacity: .5; }
.evc-ticket-pricenote { font-family: var(--ev-font-mono); font-size: 0.7rem; color: var(--ev-text-muted); margin-top: 6px; }
.evc-ticket-avail { font-family: var(--ev-font-mono); font-size: 0.72rem; margin-top: 9px; color: color-mix(in srgb, var(--ev-accent) 75%, var(--ev-text)); }
.evc-ticket-avail--out { color: var(--ev-text-muted); }
.evc-pricing-footnote { margin-top: 20px; font-family: var(--ev-font-mono); font-size: 0.72rem; color: var(--ev-text-muted); line-height: 1.6; }

/* testimonials: quote mark */
.evc-quote-mark { display: block; font-family: var(--ev-font-display); font-weight: 800; font-size: 2.75rem; line-height: .6; height: 22px; color: var(--ev-accent); }

/* sponsors: rows variant, name fallback, closing band */
.evc-sponsors--rows .evc-sponsor-tier { display: flex; align-items: center; gap: 14px; flex-wrap: wrap; margin-bottom: 14px; }
.evc-sponsors--rows .evc-sponsor-tier-name { width: 150px; flex: none; margin: 0; }
.evc-sponsors--rows .evc-sponsor-logos { flex: 1; display: flex; gap: 14px; flex-wrap: wrap; }
.evc-sponsors--rows .evc-sponsor-logo-wrap { flex: 1; min-width: 150px; }
.evc-sponsor-name { font-family: var(--ev-font-display); font-weight: 700; letter-spacing: -.02em; font-size: 1rem; }
.evc-sponsor--lg .evc-sponsor-name { font-size: 1.4rem; }
.evc-sponsor--sm .evc-sponsor-name { font-size: 0.9rem; color: var(--ev-text-muted); }
.evc-sponsor-foot { margin-top: 26px; padding-top: 24px; border-top: 1px solid var(--ev-border); display: flex; align-items: center; gap: 18px; flex-wrap: wrap; }
.evc-sponsor-foot p { flex: 1; min-width: 260px; }

/* venue: labelled amenity rows, image map */
.evc-amenity--labelled { align-items: start; gap: 14px; }
.evc-amenity--labelled .evc-amenity-icon { width: 96px; flex: none; font-family: var(--ev-font-mono); font-size: 0.66rem; letter-spacing: .11em; text-transform: uppercase; color: var(--ev-text-muted); background: none; }
.evc-amenities:has(.evc-amenity--labelled) { display: block; }
.evc-amenities:has(.evc-amenity--labelled) .evc-amenity { border-bottom: 1px solid var(--ev-border); padding: 13px 0; }
.evc-venue-map-img { width: 100%; height: 100%; object-fit: cover; border-radius: var(--ev-radius); display: block; }

/* faq: two-column variant */
.evc-faq--columns .evc-faq-inner { grid-template-columns: 1fr; }
.evc-faq--columns .evc-faq-list { columns: 2; column-gap: 40px; }
.evc-faq--columns .evc-faq-item { break-inside: avoid; }
@media (max-width: 780px) { .evc-faq--columns .evc-faq-list { columns: 1; } }

/* cta: split variant with the prefill capture */
.evc-reg-cta--split .evc-reg-cta-inner { display: grid; grid-template-columns: 1.15fr .85fr; gap: clamp(24px, 4vw, 60px); align-items: center; text-align: start; }
.evc-reg-cta--split .evc-trust-signals { justify-content: flex-start; }
.evc-cta-side-text { font-size: 0.95rem; margin-top: 10px; }
/* Wraps rather than overflows: an <input>'s intrinsic width (~20ch) is its
   min-content contribution even with min-width:0, so a nowrap row here set the
   whole grid track ~50px wider than a phone and pushed the page off-centre. */
.evc-cta-capture { display: flex; flex-wrap: wrap; gap: 9px; margin-top: 16px; }
.evc-cta-capture input { flex: 1 1 200px; min-width: 0; height: 48px; padding: 0 18px; border-radius: 999px; border: 1px solid var(--ev-border); background: color-mix(in srgb, var(--ev-bg) 45%, transparent); color: var(--ev-text); font-family: var(--ev-font); font-size: 0.95rem; }
.evc-cta-capture input:focus { outline: none; border-color: var(--ev-accent); }
.evc-cta-fine { font-family: var(--ev-font-mono); font-size: 0.68rem; margin-top: 12px; color: var(--ev-text-muted); }
@media (max-width: 860px) { .evc-reg-cta--split .evc-reg-cta-inner { grid-template-columns: 1fr; } }

/* footer: real columns + legal row */
.evc-footer-legal { display: flex; gap: 16px; flex-wrap: wrap; }

/* ── typography ── */
.evc-sw--type h1, .evc-sw--type h2, .evc-sw--type h3, .evc-sw--type .evc-hero-title {
  font-family: var(--sw-h-font, inherit);
  letter-spacing: var(--sw-h-track, var(--ev-track-heading));
  text-transform: var(--sw-h-case, none);
  line-height: var(--sw-h-lead, 1.15);
  font-weight: var(--sw-h-weight, 800);
}
.evc-sw--type .evc-hero-title, .evc-sw--type h1 { font-size: var(--sw-h-size, clamp(2.25rem, 6vw, 4.25rem)); }
.evc-sw--type h2 { font-size: var(--sw-h-size, clamp(1.5rem, 3.5vw, 2.5rem)); }
.evc-sw--type .evc-label {
  font-family: var(--sw-eb-font, inherit);
  letter-spacing: var(--sw-eb-track, var(--ev-track-eyebrow));
  text-transform: var(--sw-eb-case, var(--ev-case-eyebrow));
  font-size: var(--sw-eb-size, 0.75rem);
}
.evc-sw--type p { line-height: var(--sw-body-lead, 1.65); font-size: var(--sw-body-size, inherit); }
.evc-sw--type .evc-hero-subtitle, .evc-sw--type .evc-about-desc { max-width: var(--sw-body-measure, none); }
/* Outlined display type: the fill is knocked out and the stroke carries it. */
.evc-sw--fill-outline .evc-hero-title, .evc-sw--fill-outline h2 {
  color: transparent; -webkit-text-stroke: 1.6px var(--ev-accent);
}
.evc-sw--fill-outline-after-first .evc-hero-line:not(:first-child) {
  color: transparent; -webkit-text-stroke: 1.6px var(--ev-accent);
}
/* Gradient-clipped display type, built from the theme's own three colours so
   the organizer's palette still drives it. */
.evc-sw--fill-gradient .evc-hero-title, .evc-sw--fill-gradient h1 {
  background: linear-gradient(92deg, var(--ev-text) 0%, color-mix(in srgb, var(--ev-primary) 65%, var(--ev-text)) 46%, var(--ev-accent) 100%);
  -webkit-background-clip: text; background-clip: text; color: transparent;
}
`;

// IntersectionObserver-driven, per-element entrance animations.
// Config lives in each wrapper's data-evc-anims JSON:
//   { heading:{preset,duration,delay}, text:{...}, image:{...}, button:{...}, item:{...,stagger} }
const ANIMATION_SCRIPT = `
(function(){
  if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  var GROUPS = {
    item: '${ITEM_SELECTOR}',
    image: 'img,.evc-about-img,.evc-hero-video,.evc-venue-map,.evc-about-blob',
    heading: 'h1,h2,h3,.evc-hero-title,.evc-label',
    text: 'p,blockquote,.evc-hero-subtitle',
    button: '.evc-btn'
  };
  var ORDER = ['item','image','heading','text','button'];
  var isRTL = (document.documentElement.getAttribute('dir') === 'rtl');
  var targets = [];
  var wraps = document.querySelectorAll('[data-evc-anims]');
  for (var w = 0; w < wraps.length; w++) {
    var wrap = wraps[w], cfg;
    try { cfg = JSON.parse(wrap.getAttribute('data-evc-anims')); } catch (e) { continue; }
    for (var g = 0; g < ORDER.length; g++) {
      var group = ORDER[g], a = cfg[group];
      if (!a || !a.preset || a.preset === 'none') continue;
      var els = wrap.querySelectorAll(GROUPS[group]);
      var seq = 0;
      for (var i = 0; i < els.length; i++) {
        var el = els[i];
        if (el.__evcAnim) continue;
        el.__evcAnim = true;
        var dur = Math.max(100, Math.min(4000, parseInt(a.duration, 10) || 700));
        var delay = Math.max(0, Math.min(4000, parseInt(a.delay, 10) || 0));
        if (group === 'item') delay += seq * Math.max(0, Math.min(1000, parseInt(a.stagger, 10) || 120));
        seq++;
        el.style.transitionProperty = 'opacity, transform, filter';
        el.style.transitionTimingFunction = 'cubic-bezier(.22,.61,.36,1)';
        el.style.transitionDuration = dur + 'ms';
        el.style.transitionDelay = delay + 'ms';
        var p = a.preset, t = '';
        if (p === 'fade-up') t = 'translateY(30px)';
        else if (p === 'fade-down') t = 'translateY(-30px)';
        else if (p === 'slide-start') t = 'translateX(' + (isRTL ? '44px' : '-44px') + ')';
        else if (p === 'slide-end') t = 'translateX(' + (isRTL ? '-44px' : '44px') + ')';
        else if (p === 'zoom-in') t = 'scale(0.88)';
        el.style.opacity = '0';
        if (t) el.style.transform = t;
        if (p === 'blur-in') el.style.filter = 'blur(10px)';
        targets.push(el);
      }
    }
  }
  if (!targets.length) return;
  if (!('IntersectionObserver' in window)) {
    for (var r = 0; r < targets.length; r++) { targets[r].style.opacity = '1'; targets[r].style.transform = 'none'; targets[r].style.filter = 'none'; }
    return;
  }
  var io = new IntersectionObserver(function(entries){
    for (var e = 0; e < entries.length; e++) {
      if (!entries[e].isIntersecting) continue;
      var el = entries[e].target;
      el.style.opacity = '1'; el.style.transform = 'none'; el.style.filter = 'none';
      io.unobserve(el);
    }
  }, { threshold: 0.12, rootMargin: '0px 0px -5% 0px' });
  for (var o = 0; o < targets.length; o++) io.observe(targets[o]);
})();
`;

// In-iframe bridge for the visual editor: hover outlines + section
// toolbar, click-to-select, and inline contenteditable text editing
// on [data-evc-field] elements. Talks to the parent via postMessage.
const EDITOR_BRIDGE_SCRIPT = `
(function(){
  var post = function(msg){ parent.postMessage(msg, '*'); };

  // kill real navigation / submissions inside the canvas
  document.addEventListener('click', function(e){
    var a = e.target.closest('a');
    if (a) e.preventDefault();
  }, true);
  document.addEventListener('submit', function(e){ e.preventDefault(); }, true);

  var css = document.createElement('style');
  css.textContent = '\\n' +
    '.evc-ed-hover { outline: 2px solid rgba(108,71,255,.85); outline-offset: -2px; }\\n' +
    '.evc-ed-selected { outline: 2px solid #ffa345 !important; outline-offset: -2px; }\\n' +
    '.evc-ed-bar { position: absolute; top: 8px; inset-inline-end: 8px; z-index: 2147483000; display: flex; gap: 4px; align-items: center; background: #17112b; border: 1px solid rgba(255,255,255,.16); border-radius: 8px; padding: 4px 6px; font: 600 11px/1 -apple-system, "Segoe UI", sans-serif; color: #fff; box-shadow: 0 6px 22px rgba(0,0,0,.45); }\\n' +
    '.evc-ed-bar .evc-ed-type { padding: 0 6px 0 2px; opacity: .8; letter-spacing: .04em; text-transform: uppercase; font-size: 10px; }\\n' +
    '.evc-ed-bar button { all: unset; cursor: pointer; width: 22px; height: 22px; display: inline-flex; align-items: center; justify-content: center; border-radius: 5px; font-size: 12px; }\\n' +
    '.evc-ed-bar button:hover { background: rgba(255,255,255,.14); }\\n' +
    '[data-evc-field] { cursor: text; transition: box-shadow .12s; border-radius: 3px; }\\n' +
    '[data-evc-field]:hover { box-shadow: 0 0 0 1.5px rgba(255,163,69,.7); }\\n' +
    '[data-evc-field][contenteditable] { box-shadow: 0 0 0 2px #ffa345; outline: none; min-width: 1ch; }\\n' +
    '[data-evc-ctext] { cursor: text; } [data-evc-ctext]:hover, [data-evc-cimg]:hover { box-shadow: 0 0 0 1.5px rgba(255,163,69,.7); }\\n' +
    '[data-evc-ctext][contenteditable] { box-shadow: 0 0 0 2px #ffa345; outline: none; min-width: 1ch; } [data-evc-cimg] { cursor: pointer; }\\n';
  document.head.appendChild(css);

  var hoverEl = null, selectedId = null, bar = null;

  function makeBar(wrap) {
    removeBar();
    bar = document.createElement('div');
    bar.className = 'evc-ed-bar';
    bar.innerHTML = '<span class="evc-ed-type">' + (wrap.getAttribute('data-evc-type') || '') + '</span>' +
      '<button data-act="up" title="Move up">\\u2191</button>' +
      '<button data-act="down" title="Move down">\\u2193</button>' +
      '<button data-act="duplicate" title="Duplicate">\\u29c9</button>' +
      '<button data-act="toggle" title="Show / hide">\\ud83d\\udc41</button>' +
      '<button data-act="delete" title="Delete">\\u2715</button>';
    bar.addEventListener('mousedown', function(e){ e.stopPropagation(); });
    bar.addEventListener('click', function(e){
      var b = e.target.closest('button'); if (!b) return;
      e.stopPropagation();
      post({ evc: 'action', action: b.getAttribute('data-act'), sectionId: wrap.getAttribute('data-evc-section-id') });
    });
    wrap.appendChild(bar);
  }
  function removeBar(){ if (bar && bar.parentNode) bar.parentNode.removeChild(bar); bar = null; }

  document.addEventListener('mouseover', function(e){
    var wrap = e.target.closest('.evc-sec-wrap');
    if (wrap === hoverEl) return;
    if (hoverEl) { hoverEl.classList.remove('evc-ed-hover'); }
    removeBar();
    hoverEl = wrap;
    if (wrap) { wrap.classList.add('evc-ed-hover'); makeBar(wrap); }
  });
  document.addEventListener('mouseleave', function(){ if (hoverEl){ hoverEl.classList.remove('evc-ed-hover'); removeBar(); hoverEl = null; } });

  function selectWrap(wrap, notify) {
    document.querySelectorAll('.evc-ed-selected').forEach(function(el){ el.classList.remove('evc-ed-selected'); });
    if (!wrap) { selectedId = null; return; }
    wrap.classList.add('evc-ed-selected');
    selectedId = wrap.getAttribute('data-evc-section-id');
    if (notify) post({ evc: 'select', sectionId: selectedId });
  }

  // ── inline text editing ──
  var editTimer = null, editingEl = null;
  function startEdit(el) {
    if (editingEl === el) return;
    stopEdit();
    editingEl = el;
    try { el.contentEditable = 'plaintext-only'; } catch (err) { el.contentEditable = 'true'; }
    el.focus();
    el.addEventListener('input', onEditInput);
    el.addEventListener('blur', stopEdit);
    el.addEventListener('keydown', onEditKey);
  }
  function onEditKey(e) {
    if (e.key === 'Enter' && !/^(P|BLOCKQUOTE|TEXTAREA)$/.test(editingEl.tagName)) { e.preventDefault(); editingEl.blur(); }
    if (e.key === 'Escape') { editingEl.blur(); }
  }
  function pushEdit() {
    if (!editingEl) return;
    var wrap = editingEl.closest('.evc-sec-wrap');
    if (!wrap) return;
    // Pasted code has no content paths: its slots are numbered (custom-code.js).
    if (editingEl.hasAttribute('data-evc-ctext')) {
      post({ evc: 'ctext', sectionId: wrap.getAttribute('data-evc-section-id'),
             // textContent, not innerText: pasted code leans on text-transform, and
             // innerText would write the uppercased rendering back into the source.
             index: Number(editingEl.getAttribute('data-evc-ctext')), value: editingEl.textContent });
      return;
    }
    post({ evc: 'field', sectionId: wrap.getAttribute('data-evc-section-id'),
           path: editingEl.getAttribute('data-evc-field'), value: editingEl.innerText });
  }
  function onEditInput() {
    clearTimeout(editTimer);
    editTimer = setTimeout(pushEdit, 350);
  }
  function stopEdit() {
    if (!editingEl) return;
    clearTimeout(editTimer);
    pushEdit();
    editingEl.removeEventListener('input', onEditInput);
    editingEl.removeEventListener('blur', stopEdit);
    editingEl.removeEventListener('keydown', onEditKey);
    editingEl.removeAttribute('contenteditable');
    editingEl = null;
  }

  document.addEventListener('click', function(e){
    if (e.target.closest('.evc-ed-bar')) return;
    var field = e.target.closest('[data-evc-field],[data-evc-ctext]');
    var wrap = e.target.closest('.evc-sec-wrap');
    var img = e.target.closest('[data-evc-cimg]');
    // Pasted code stacks decorative layers over its own text and often sets
    // pointer-events:none on it, so hit-test by box: the smallest slot under the click.
    var cc = !field && !img && e.target.closest('.evc-cc');
    if (cc) {
      var best = null, bestArea = Infinity;
      cc.querySelectorAll('[data-evc-ctext],[data-evc-cimg]').forEach(function(el){
        var r = el.getBoundingClientRect();
        if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) return;
        if (r.width * r.height < bestArea) { best = el; bestArea = r.width * r.height; }
      });
      if (best && best.hasAttribute('data-evc-cimg')) img = best; else if (best) field = best;
    }
    if (img && wrap) {
      stopEdit();
      selectWrap(wrap, true);
      post({ evc: 'cimg', sectionId: wrap.getAttribute('data-evc-section-id'), index: Number(img.getAttribute('data-evc-cimg')) });
      return;
    }
    if (field) {
      selectWrap(wrap, true);
      startEdit(field);
      return;
    }
    stopEdit();
    selectWrap(wrap, true);
  });

  window.addEventListener('message', function(e){
    var d = e.data || {};
    if (d.evc === 'scrollTo') {
      var el = document.querySelector('[data-evc-section-id="' + d.sectionId + '"]');
      if (el) { el.scrollIntoView({ behavior: 'smooth', block: 'start' }); selectWrap(el, false); }
    } else if (d.evc === 'select') {
      var el2 = document.querySelector('[data-evc-section-id="' + d.sectionId + '"]');
      selectWrap(el2, false);
    } else if (d.evc === 'setScroll') {
      window.scrollTo(0, d.y || 0);
      if (d.sectionId) { var el3 = document.querySelector('[data-evc-section-id="' + d.sectionId + '"]'); selectWrap(el3, false); }
    }
  });

  window.addEventListener('scroll', function(){
    clearTimeout(window.__evcScrollT);
    window.__evcScrollT = setTimeout(function(){ post({ evc: 'scroll', y: window.scrollY }); }, 150);
  }, { passive: true });

  post({ evc: 'ready' });
})();
`;

// ---------- section renderer map ----------

// Interactive low-poly WebGL hero. Renders a <canvas> with the headline/CTA
// layered over it as real DOM (so it survives no-WebGL, screen readers and SEO),
// plus a small JSON config the shared WEBGL_HERO_SCRIPT reads to build the scene.
// Scene colors default to the event's own theme (primary/accent). The heavy
// three.js work + all interaction/guards live in WEBGL_HERO_SCRIPT.
function renderWebglHero(content, event) {
  const c1 = escapeCss(content.color1 || event.primary_color, '#22d3ee');
  const c2 = escapeCss(content.color2 || event.accent_color, '#a3e635');
  const c3 = escapeCss(content.color3, '#c084fc');
  const preset = ['cluster', 'crystal'].includes(content.preset) ? content.preset : 'cluster';
  const density = ['low', 'medium', 'high'].includes(content.density) ? content.density : 'medium';
  const countMap = { low: [18, 10], medium: [32, 16], high: [52, 24] };
  const [desktop, mobile] = countMap[density];
  const cfg = { preset, colors: [c1, c2, c3], count: { desktop, mobile } };

  const badge = content.badge_text
    ? `<div class="evc-webgl-badge"${ef('badge_text')}>${escapeHtml(content.badge_text)}</div>` : '';
  const subtitle = content.subtitle
    ? `<p class="evc-webgl-subtitle"${ef('subtitle')}>${escapeHtml(content.subtitle)}</p>` : '';
  const cta1 = content.cta_label
    ? `<a href="${escapeAttr(content.cta_url || '/register')}" class="evc-btn evc-btn-primary"${ef('cta_label')}>${escapeHtml(content.cta_label)}</a>` : '';
  const cta2 = content.cta2_label
    ? `<a href="${escapeAttr(content.cta2_url || '#about')}" class="evc-btn evc-btn-ghost"${ef('cta2_label')}>${escapeHtml(content.cta2_label)}</a>` : '';
  const hint = escapeHtml(T(content.hint || 'Drag to explore · tap to shake'));

  return `<section class="evc-webgl" data-evc-preset="${escapeAttr(preset)}">
  <canvas class="evc-webgl-canvas"></canvas>
  <div class="evc-webgl-overlay"></div>
  <script type="application/json" class="evc-webgl-cfg">${JSON.stringify(cfg).replace(/</g, '\\u003c')}</script>
  <div class="evc-webgl-content">
    ${badge}
    <h1 class="evc-webgl-title"${ef('title')}>${escapeHtml(content.title || event.title)}</h1>
    ${subtitle}
    ${cta1 || cta2 ? `<div class="evc-webgl-ctas">${cta1}${cta2}</div>` : ''}
  </div>
  <div class="evc-webgl-hint"><span class="evc-webgl-hint-dot"></span>${hint}</div>
</section>`;
}

// Cover pane for the split ("editorial") layout. Renders the fixed left-hand
// pane: eyebrow, title, meta (date/venue), CTAs, and an optional vertical index
// that doubles as in-page navigation (since split pages carry no navbar).
// Inline-editable like every other section via ef().
function renderCover(content, event) {
  const eyebrow = content.eyebrow
    ? `<p class="evc-cover-eyebrow"${ef('eyebrow')}>${escapeHtml(content.eyebrow)}</p>` : '';
  const brand = event.logo_url
    ? `<img src="${escapeAttr(event.logo_url)}" alt="${escapeAttr(event.title)}" class="evc-cover-logo" />`
    : '';
  const meta = [];
  if (event.starts_at) {
    const d = new Date(event.starts_at);
    meta.push(`<span class="evc-cover-meta-item">${d.toLocaleDateString(localeFor(LANG),{weekday:'short',month:'long',day:'numeric',year:'numeric'})}</span>`);
  }
  const place = [event.venue_name, event.venue_city].filter(Boolean).join(', ');
  if (place) meta.push(`<span class="evc-cover-meta-item">${escapeHtml(place)}</span>`);

  const cta1 = content.cta_label
    ? `<a href="${escapeAttr(content.cta_url || '/register')}" class="evc-cover-cta"><span${ef('cta_label')}>${escapeHtml(content.cta_label)}</span><span class="evc-cover-cta-arrow" aria-hidden="true">→</span></a>` : '';
  const cta2 = content.cta2_label
    ? `<a href="${escapeAttr(content.cta2_url || '#about')}" class="evc-cover-cta2"><span${ef('cta2_label')}>${escapeHtml(content.cta2_label)}</span></a>` : '';

  const index = (content.nav_links || []).map((l, i) => {
    const raw = String(l.page_slug || '').trim();
    const href = (raw.startsWith('#') || raw.startsWith('/') || raw.startsWith('http')) ? raw : `/${raw}`;
    const n = String(i + 1).padStart(2, '0');
    return `<a href="${escapeAttr(href)}" class="evc-cover-index-item"><span class="evc-cover-index-num">${n}</span>${escapeHtml(l.label)}</a>`;
  }).join('');

  return `<div class="evc-cover">
  <div class="evc-cover-top">
    ${brand}
    ${eyebrow}
    <h1 class="evc-cover-title"${ef('title')}>${escapeHtml(content.title || event.title)}</h1>
    ${content.subtitle ? `<p class="evc-cover-subtitle"${ef('subtitle')}>${escapeHtml(content.subtitle)}</p>` : ''}
    ${meta.length ? `<div class="evc-cover-meta">${meta.join('<span class="evc-cover-dot">·</span>')}</div>` : ''}
    ${cta1 || cta2 ? `<div class="evc-cover-ctas">${cta1}${cta2}</div>` : ''}
  </div>
  ${index ? `<nav class="evc-cover-index" aria-label="Sections">${index}</nav>` : ''}
</div>`;
}

function renderExhibitPackages(content, event) {
  // Data-bound like Speakers and Schedule: `content.source === 'live'` reads
  // event.exhibit (attached by loadExhibitData) instead of hand-typed JSON.
  // Legacy/static content still renders, so an organizer can hard-code tiers.
  const live = content.source === 'live';
  const pkgs = live
    ? (((event && event.exhibit && event.exhibit.packages) || []).map(p => ({
        name: p.name,
        kind: p.kind,
        description: p.description,
        price: p.price,
        currency: p.currency,
        sold_out: p.sold_out,
        remaining: p.remaining,
        features: (p.includes || []).map(e => e.label).filter(Boolean),
      })))
    : (content.packages || []);

  if (live && !pkgs.length) {
    // Nothing on sale: render nothing rather than an empty shell that makes the
    // page look broken. The editor still shows a placeholder (EDITOR_MODE).
    if (!EDITOR_MODE) return '';
    return `<section class="evc-section evc-exhibit"><div class="evc-container"><p class="evc-exhibit-empty">No exhibit packages are on sale yet. They'll appear here once you add one in the Exhibits console.</p></div></section>`;
  }

  const url = content.cta_url || '/exhibit';
  const cards = pkgs.map((p, i) => `
    <div class="evc-exhibit-card${p.sold_out ? ' evc-exhibit-out' : ''}">
      ${p.kind ? `<span class="evc-exhibit-kind">${escapeHtml(p.kind === 'sponsorship' ? 'Sponsorship' : p.kind === 'bundle' ? 'Bundle' : 'Booth')}</span>` : ''}
      <h3${ef(`packages.${i}.name`)}>${escapeHtml(p.name || '')}</h3>
      ${p.description ? `<p class="evc-exhibit-desc"${ef(`packages.${i}.description`)}>${escapeHtml(p.description)}</p>` : ''}
      ${p.price != null ? `<div class="evc-exhibit-price">${escapeHtml(p.currency || '')} ${Number(p.price).toLocaleString()}</div>` : ''}
      ${p.remaining != null && p.remaining <= 3 && !p.sold_out ? `<div class="evc-exhibit-left">Only ${p.remaining} left</div>` : ''}
      ${(p.features || []).length ? `<ul class="evc-exhibit-list">${p.features.map(x => `<li>${escapeHtml(x)}</li>`).join('')}</ul>` : ''}
      ${p.sold_out
        ? `<span class="evc-exhibit-btn evc-exhibit-btn-out">Sold out</span>`
        : `<a class="evc-exhibit-btn" href="${escapeAttr(url)}">${escapeHtml(T(content.cta_label || 'Get started'))}</a>`}
    </div>`).join('');

  return `<section class="evc-section evc-exhibit">
    <div class="evc-container">
      ${content.heading ? `<h2 class="evc-section-title"${ef('heading')}>${escapeHtml(T(content.heading))}</h2>` : ''}
      ${content.subheading ? `<p class="evc-section-sub"${ef('subheading')}>${escapeHtml(content.subheading)}</p>` : ''}
      <div class="evc-exhibit-grid">${cards}</div>
      ${content.footnote ? `<p class="evc-exhibit-foot"${ef('footnote')}>${escapeHtml(content.footnote)}</p>` : ''}
    </div>
  </section>`;
}

// Exported so scripts/test-registry.mjs can assert these keys match
// section-registry.js — the two lists drifting is what that test exists for.
export const SECTION_RENDERERS = {
  exhibit_packages:   renderExhibitPackages,
  navbar:             renderNavbar,
  hero:               renderHero,
  webgl_hero:         renderWebglHero,
  cover:              renderCover,
  about_event:        renderAboutEvent,
  countdown:          renderCountdown,
  speakers:           renderSpeakers,
  schedule_agenda:    renderScheduleAgenda,
  sponsors:           renderSponsors,
  testimonials:       renderTestimonials,
  gallery:            renderGallery,
  pricing_tickets:    renderPricingTickets,
  venue_location:     renderVenueLocation,
  faq_accordion:      renderFaqAccordion,
  registration_cta:   renderRegistrationCta,
  registration_form:  renderRegistrationForm,
  abstract_submission: renderAbstractSubmission,
  exhibit_apply:      renderExhibitApply,
  job_board:          renderJobBoard,
  staff_apply:        renderStaffApply,
  real_estate_explorer: renderRealEstateExplorer,
  floor_plan:         renderFloorPlan,
  seating_plan:       renderSeatingPlan,
  venue_map:          renderVenueMap,
  my_agenda:          renderMyAgenda,
  meetings:           renderMeetings,
  survey:             renderSurvey,
  footer:             renderFooter,
  // legacy
  header:             renderNavbar,
  cta:                renderRegistrationCta,
  exhibitors:         (c) => renderSponsors({...c, heading: c.heading||'Exhibitors', label:'Exhibitors'}),
  custom:             (c) => `<section class="evc-section evc-custom"><div class="evc-container">${c.heading?`<h2>${escapeHtml(c.heading)}</h2>`:''}<div>${escapeHtml(c.body||'')}</div></div></section>`,
  stats_social_proof: renderStats,
  // Reshapes workshops[] into tiers[] before borrowing the pricing renderer, so
  // the ef() paths that renderer emits ("tiers.0.name") address keys this
  // section does not store — an inline edit would write them and the next
  // render would drop them. The drawer form, which uses the real schema, stays
  // the way to edit it.
  workshops_services: noInlineEdit((c) => renderPricingTickets({...c, heading: c.heading||'Workshops', tiers:(c.workshops||[]).map(w=>({name:w.title,description:w.description,cta_label:w.cta_label,cta_url:w.cta_url,features:[w.duration,w.capacity].filter(Boolean)}))})),
};

// Wrap a renderer that draws content under a different shape than it is stored
// in: click-to-edit is suppressed for it, everything else is unchanged.
function noInlineEdit(fn) {
  return (...args) => {
    const was = EDITOR_MODE;
    EDITOR_MODE = false;
    try { return fn(...args); } finally { EDITOR_MODE = was; }
  };
}

// ---------- theme ----------
// One font, five colours and a fixed 12px radius was the whole design surface,
// which is why every template ended up looking like the same page recoloured.
// `events.theme` (jsonb, nullable) adds the rest — three type families, a size
// scale, tracking, hairlines, container width — while the six original event
// columns keep their exact meaning. theme = NULL renders byte-identical to the
// old hardcoded :root, so nothing that exists today changes.

// Named sizes a section's typography knob can point at (Phase 2 consumes these).
const TEXT_SCALE = {
  xs: '0.6875rem', sm: '0.8125rem', md: '1rem', lg: '1.25rem',
  xl: '1.75rem', '2xl': 'clamp(1.5rem, 3.5vw, 2.5rem)',
  '3xl': 'clamp(2rem, 5vw, 3.75rem)', '4xl': 'clamp(2.75rem, 8vw, 6rem)',
};

// Weights the old single-family @import always asked for. Kept as the default
// so an event without a theme loads exactly what it loaded before.
const DEFAULT_WEIGHTS = [400, 500, 600, 700, 800, 900];

// Resolve the three type roles for a language. display/mono fall back to body,
// body falls back to the event's existing font_family column — so a template
// that sets nothing gets one family in all three slots, as today.
function resolveFonts(event, lang) {
  const th = parseMaybeJson(event.theme) || {};
  const f = th.fonts || {};
  const arabic = (f.arabic && f.arabic.family) || '';
  // fontFor() swaps a Latin-only family for an Arabic-capable one; when the
  // template named its own Arabic face, prefer that over the global default.
  const forLang = (family) => {
    const resolved = fontFor(lang, family);
    return (lang === 'ar' && arabic && resolved !== family) ? arabic : resolved;
  };
  const role = (name, fallbackFamily, fallbackWeights) => {
    const cfg = f[name] || {};
    const family = escapeCssFont(forLang(cfg.family || fallbackFamily), 'Inter');
    const weights = Array.isArray(cfg.weights) && cfg.weights.length
      ? [...new Set(cfg.weights.map(Number).filter(w => w >= 100 && w <= 900))].sort((a, b) => a - b)
      : fallbackWeights;
    return { family, weights };
  };
  const body = role('body', event.font_family, DEFAULT_WEIGHTS);
  return { body, display: role('display', body.family, body.weights), mono: role('mono', body.family, body.weights) };
}

// One stylesheet request for every family, each asking only for the weights it
// actually has. The old single URL asked every family for 400..900 no matter
// what it shipped, and Google punishes that two different ways: a weight above
// the family's range (Syne tops out at 800) comes back 200 with that face
// simply missing — headings then render as browser-synthesised fake bold — and
// a weight below the range 400s the ENTIRE stylesheet, dropping the page to
// system sans. Per-family weights avoid both; scripts/test-fonts.mjs asserts
// every weight we ask for is really served.
function googleFontsHref(fonts) {
  const byFamily = new Map();
  for (const { family, weights } of fonts) {
    if (!family) continue;
    const set = byFamily.get(family) || new Set();
    for (const w of (weights && weights.length ? weights : [400, 600, 700])) set.add(w);
    byFamily.set(family, set);
  }
  if (!byFamily.size) return '';
  const families = [...byFamily].map(([family, weights]) =>
    `family=${encodeURIComponent(family).replace(/%20/g, '+')}:wght@${[...weights].sort((a, b) => a - b).join(';')}`);
  return `https://fonts.googleapis.com/css2?${families.join('&')}&display=swap`;
}

// The :root block. Every line is `token: <theme value or the value that was
// hardcoded here before>`, which is what makes theme = NULL a no-op.
function themeVars(event, lang) {
  const th = parseMaybeJson(event.theme) || {};
  const fonts = resolveFonts(event, lang);
  const scale = th.scale || {}, track = th.tracking || {}, radius = th.radius || {};
  const line = th.line || {}, container = th.container || {}, cases = th.case || {};
  const stack = (family) => `'${family}', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif`;
  const px = (v, d) => (typeof v === 'number' ? `${v}px` : (cssColor(v) || d));
  const em = (v, d) => (Number.isFinite(+v) ? `${+v}em` : d);
  const sizes = Object.entries(TEXT_SCALE)
    .map(([k, v]) => `  --ev-text-${k}: ${cssColor(scale[k]) || v};`).join('\n');
  return `:root {
  --ev-primary:   ${escapeCss(event.primary_color, '#6c47ff')};
  --ev-accent:    ${escapeCss(event.accent_color,  '#ffa345')};
  --ev-bg:        ${escapeCss(event.bg_color,      '#0f0a1a')};
  --ev-surface:   ${escapeCss(event.surface_color, '#1a1030')};
  --ev-text:      ${escapeCss(event.text_color,    '#ffffff')};
  /* Derived from --ev-text so both dark and light themes stay legible.
     Dark text=#fff → ~white muted/border; light text=dark ink → readable grey. */
  --ev-text-muted: color-mix(in srgb, var(--ev-text) 60%, transparent);
  --ev-border:    ${cssColor(line.color) || 'color-mix(in srgb, var(--ev-text) 14%, transparent)'};
  --ev-hairline:  var(--ev-border);
  --ev-line-w:    ${px(line.width, '1px')};
  --ev-radius:    ${px(radius.md, '12px')};
  --ev-radius-lg: ${px(radius.lg, '20px')};
  --ev-radius-sm: ${px(radius.sm, '8px')};
  --ev-shadow:    0 4px 24px rgba(0,0,0,0.35);
  --ev-font:         ${stack(fonts.body.family)};
  --ev-font-display: ${stack(fonts.display.family)};
  --ev-font-mono:    '${fonts.mono.family}', ui-monospace, SFMono-Regular, Menlo, monospace;
  --ev-track-display: ${em(track.display, '-0.02em')};
  --ev-track-heading: ${em(track.heading, '-0.01em')};
  --ev-track-eyebrow: ${em(track.eyebrow, '0.12em')};
  --ev-case-eyebrow:  ${cases.eyebrow === 'none' ? 'none' : 'uppercase'};
  --ev-container: ${px(container.width, '1140px')};
  --ev-gutter:    ${px(container.gutter, '24px')};
${sizes}
}`;
}

// ---------- CSS ----------

// The :root block that used to live here is generated per-render by
// themeVars() below — a template can now set three type families and a scale,
// which a fixed string of PLACEHOLDER tokens could not express. Everything in
// this sheet reads the tokens through var(), so an event with no `theme` row
// gets exactly the values that used to be hardcoded.
const BASE_CSS = `
*,*::before,*::after { box-sizing: border-box; margin: 0; padding: 0; }

html { scroll-behavior: smooth; }

body {
  font-family: var(--ev-font);
  background: var(--ev-bg);
  color: var(--ev-text);
  line-height: 1.65;
  -webkit-font-smoothing: antialiased;
}

[dir="rtl"] { direction: rtl; }
[dir="rtl"] .evc-about-grid,
[dir="rtl"] .evc-venue-grid { direction: rtl; }

/* Arabic script has a taller x-height and no capitals, so the Latin defaults
   read cramped. Grid tracks and every spacing/alignment rule in this sheet are
   already logical (margin-inline / padding-inline / text-align:start), so the
   layout mirrors on its own — this is purely a legibility adjustment. */
:lang(ar) body { line-height: 1.8; letter-spacing: 0; }
:lang(ar) h1, :lang(ar) h2, :lang(ar) h3, :lang(ar) h4 { line-height: 1.4; letter-spacing: 0; }
:lang(ar) .evc-label { letter-spacing: 0; }

/* ── Language toggle ────────────────────────────────────── */
.evc-lang-toggle {
  display: inline-flex; align-items: center; justify-content: center;
  min-width: 44px; padding: 7px 12px;
  border: 1px solid color-mix(in srgb, var(--ev-text) 22%, transparent);
  border-radius: 999px;
  font-size: .8125rem; font-weight: 600; line-height: 1;
  color: var(--ev-text); text-decoration: none;
  background: transparent; transition: background .18s, border-color .18s;
}
.evc-lang-toggle:hover,
.evc-lang-toggle:focus-visible {
  background: color-mix(in srgb, var(--ev-text) 10%, transparent);
  border-color: color-mix(in srgb, var(--ev-text) 45%, transparent);
}
/* Pages with no navbar section still need a way to switch. */
.evc-lang-float {
  position: fixed; inset-block-start: 16px; inset-inline-end: 16px; z-index: 60;
  background: color-mix(in srgb, var(--ev-surface) 88%, transparent);
  backdrop-filter: blur(8px);
}

/* ── Layout ─────────────────────────────────────────────── */
.evc-container {
  width: 100%;
  max-width: var(--ev-container, 1140px);
  margin-inline: auto;
  padding-inline: var(--ev-gutter, 24px);
}

/* ── Typography ─────────────────────────────────────────── */
h1,h2,h3,h4 { font-weight: 800; line-height: 1.15; color: var(--ev-text); }
h1 { font-size: clamp(2rem, 5vw, 3.75rem); }
h2 { font-size: clamp(1.5rem, 3.5vw, 2.5rem); margin-bottom: 1rem; }
h3 { font-size: 1.125rem; }
p  { color: var(--ev-text-muted); }

.evc-label {
  display: inline-block;
  font-size: 0.75rem;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.12em;
  color: var(--ev-accent);
  margin-bottom: 0.5rem;
}

/* ── Buttons ────────────────────────────────────────────── */
.evc-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 11px 28px;
  border-radius: 50px;
  font-family: var(--ev-font);
  font-weight: 700;
  font-size: 0.9375rem;
  text-decoration: none;
  border: 2px solid transparent;
  cursor: pointer;
  transition: transform 0.15s ease, box-shadow 0.15s ease, background 0.15s ease;
  white-space: nowrap;
}
.evc-btn:hover { transform: translateY(-2px); }
.evc-btn-lg { padding: 14px 36px; font-size: 1rem; }
.evc-btn-block { width: 100%; }
.evc-btn-primary {
  background: var(--ev-accent);
  color: #0a0515;
  box-shadow: 0 4px 20px color-mix(in srgb, var(--ev-accent) 45%, transparent);
}
.evc-btn-primary:hover {
  box-shadow: 0 8px 32px color-mix(in srgb, var(--ev-accent) 55%, transparent);
}
.evc-btn-ghost {
  background: color-mix(in srgb, var(--ev-text) 6%, transparent);
  color: var(--ev-text);
  border-color: var(--ev-border);
  backdrop-filter: blur(8px);
}
.evc-btn-ghost:hover { background: color-mix(in srgb, var(--ev-text) 11%, transparent); }
.evc-btn-outline {
  background: transparent;
  color: var(--ev-accent);
  border-color: var(--ev-accent);
}
.evc-btn-outline:hover { background: var(--ev-accent); color: #0a0515; }

/* ── Navbar ─────────────────────────────────────────────── */
.evc-navbar {
  position: fixed;
  inset-block-start: 0;
  inset-inline: 0;
  z-index: 1000;
  background: color-mix(in srgb, var(--ev-bg) 72%, transparent);
  backdrop-filter: blur(16px) saturate(1.4);
  border-bottom: 1px solid var(--ev-border);
  transition: background 0.3s;
}
.evc-navbar.is-scrolled { background: color-mix(in srgb, var(--ev-bg) 94%, transparent); }

.evc-navbar-inner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 64px;
  padding-inline: 24px;
  max-width: 1140px;
  margin-inline: auto;
  gap: 24px;
}
.evc-navbar-brand { display: flex; align-items: center; text-decoration: none; flex-shrink: 0; }
.evc-logo { height: 36px; width: auto; }
.evc-logo-text { font-size: 1.125rem; font-weight: 800; color: var(--ev-text); }

.evc-navbar-menu {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-inline-start: auto;
}
.evc-nav-link {
  padding: 6px 14px;
  border-radius: 6px;
  font-size: 0.9rem;
  font-weight: 500;
  color: var(--ev-text-muted);
  text-decoration: none;
  transition: color 0.15s, background 0.15s;
}
.evc-nav-link:hover { color: var(--ev-text); background: color-mix(in srgb, var(--ev-text) 7%, transparent); }

.evc-navbar-actions { display: flex; align-items: center; gap: 12px; }
.evc-nav-cta { padding: 8px 20px; font-size: 0.875rem; }

.evc-hamburger {
  display: none;
  flex-direction: column;
  justify-content: space-between;
  width: 24px;
  height: 17px;
  background: none;
  border: none;
  cursor: pointer;
  padding: 0;
}
.evc-hamburger span { display: block; height: 2px; background: var(--ev-text); border-radius: 2px; transition: all 0.25s; }
.evc-hamburger.is-open span:nth-child(1) { transform: rotate(45deg) translate(5px,5px); }
.evc-hamburger.is-open span:nth-child(2) { opacity: 0; }
.evc-hamburger.is-open span:nth-child(3) { transform: rotate(-45deg) translate(5px,-5px); }

.evc-mobile-menu {
  display: none;
  flex-direction: column;
  gap: 4px;
  padding: 12px 24px 20px;
  border-top: 1px solid var(--ev-border);
}
.evc-mobile-menu.is-open { display: flex; }
.evc-mobile-menu .evc-nav-link { padding: 10px 12px; font-size: 1rem; }
.evc-mobile-menu .evc-btn { margin-top: 8px; width: 100%; justify-content: center; }

/* ── Hero ───────────────────────────────────────────────── */
.evc-hero {
  position: relative;
  min-height: 100svh;
  display: flex;
  align-items: center;
  justify-content: center;
  text-align: center;
  overflow: hidden;
  background-color: var(--ev-bg);
  background-image: var(--evc-hero-bg);
  background-size: cover;
  background-position: center;
  padding-block: 120px 80px;
  padding-inline: 24px;
}
.evc-hero-video {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  z-index: 0;
}
.evc-hero-overlay {
  position: absolute;
  inset: 0;
  background: linear-gradient(160deg, rgba(10,5,21,0.85) 0%, rgba(10,5,21,0.6) 60%, rgba(10,5,21,0.8) 100%);
  z-index: 1;
}
.evc-hero-content { position: relative; z-index: 2; max-width: 780px; margin-inline: auto; }

.evc-hero-badge {
  display: inline-block;
  background: color-mix(in srgb, var(--ev-accent) 15%, transparent);
  border: 1px solid color-mix(in srgb, var(--ev-accent) 40%, transparent);
  color: var(--ev-accent);
  font-size: 0.8125rem;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  padding: 5px 14px;
  border-radius: 50px;
  margin-bottom: 20px;
}
.evc-hero-title {
  font-size: clamp(2.25rem, 6vw, 4.25rem);
  font-weight: 900;
  letter-spacing: -0.02em;
  color: var(--ev-text);
  margin-bottom: 16px;
}
.evc-hero-subtitle {
  font-size: clamp(1rem, 2.5vw, 1.3125rem);
  color: var(--ev-text-muted);
  max-width: 600px;
  margin-inline: auto;
  margin-bottom: 24px;
}
.evc-hero-meta {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 16px;
  margin-bottom: 32px;
}
.evc-hero-meta-item {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 0.9375rem;
  font-weight: 500;
  color: var(--ev-text-muted);
}
.evc-hero-ctas { display: flex; flex-wrap: wrap; justify-content: center; gap: 12px; }

/* ── Sections (shared) ──────────────────────────────────── */
.evc-about, .evc-countdown, .evc-speakers, .evc-schedule,
.evc-sponsors, .evc-testimonials, .evc-gallery, .evc-pricing,
.evc-venue, .evc-faq, .evc-reg-cta, .evc-reg-form-section, .evc-footer {
  padding-block: 96px;
}

/* ── About ──────────────────────────────────────────────── */
.evc-about-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 64px;
  align-items: center;
}
.evc-about-text h2 { margin-bottom: 16px; }
.evc-about-desc { font-size: 1.0625rem; line-height: 1.75; margin-bottom: 32px; }
.evc-about-highlights { display: flex; flex-direction: column; gap: 20px; }
.evc-about-highlight { display: flex; align-items: flex-start; gap: 16px; }
.evc-highlight-icon { font-size: 1.5rem; line-height: 1; flex-shrink: 0; margin-top: 2px; }
.evc-highlight-title { font-size: 1rem; font-weight: 700; color: var(--ev-text); margin-bottom: 4px; }
.evc-highlight-desc { font-size: 0.9rem; }

.evc-about-visual { position: relative; }
.evc-about-blob {
  aspect-ratio: 1;
  border-radius: 40% 60% 55% 45% / 50% 40% 60% 50%;
  background: linear-gradient(135deg, var(--ev-primary), var(--ev-accent));
  opacity: 0.35;
  filter: blur(40px);
  animation: blobmorph 8s ease-in-out infinite;
}
@keyframes blobmorph {
  0%,100% { border-radius: 40% 60% 55% 45% / 50% 40% 60% 50%; }
  50%      { border-radius: 60% 40% 45% 55% / 40% 60% 50% 60%; }
}
.evc-about-img {
  aspect-ratio: 4/3;
  border-radius: var(--ev-radius-lg);
  background-size: cover;
  background-position: center;
}
.evc-about-video-wrap { border-radius: var(--ev-radius-lg); overflow: hidden; }
.evc-about-video-wrap video { width: 100%; display: block; }

/* ── Countdown ──────────────────────────────────────────── */
.evc-countdown {
  background: var(--ev-surface);
  border-block: 1px solid var(--ev-border);
  padding-block: 64px;
}
.evc-countdown-inner { text-align: center; }
.evc-countdown-label {
  font-size: 0.875rem;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.1em;
  color: var(--ev-accent);
  margin-bottom: 24px;
}
.evc-countdown-units { display: flex; justify-content: center; align-items: center; gap: 0; flex-wrap: wrap; }
.evc-cd-unit { text-align: center; padding: 0 24px; }
.evc-cd-val {
  display: block;
  font-size: clamp(2.5rem, 8vw, 5rem);
  font-weight: 900;
  color: var(--ev-text);
  line-height: 1;
  font-variant-numeric: tabular-nums;
}
.evc-cd-lbl { display: block; font-size: 0.75rem; font-weight: 600; text-transform: uppercase; letter-spacing: 0.1em; color: var(--ev-text-muted); margin-top: 8px; }
.evc-cd-sep { font-size: clamp(2rem, 6vw, 3.5rem); font-weight: 900; color: var(--ev-accent); opacity: 0.5; padding-bottom: 20px; }

/* ── Speakers ───────────────────────────────────────────── */
.evc-speakers { background: var(--ev-surface); }
.evc-speakers h2, .evc-schedule h2, .evc-sponsors h2,
.evc-testimonials h2, .evc-gallery h2, .evc-pricing h2,
.evc-faq h2 { margin-bottom: 48px; }
.evc-speakers-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(230px, 1fr));
  gap: 24px;
}
.evc-speaker-card {
  background: var(--ev-bg);
  border: 1px solid var(--ev-border);
  border-radius: var(--ev-radius-lg);
  overflow: hidden;
  transition: transform 0.2s, box-shadow 0.2s;
}
.evc-speaker-card:hover { transform: translateY(-4px); box-shadow: var(--ev-shadow); }
.evc-speaker-img-wrap { aspect-ratio: 1; overflow: hidden; }
.evc-speaker-img { width: 100%; height: 100%; object-fit: cover; display: block; }
.evc-speaker-placeholder { background: linear-gradient(135deg, var(--ev-surface), var(--ev-primary)); }
.evc-speaker-info { padding: 20px; }
.evc-speaker-name { font-size: 1.0625rem; font-weight: 700; color: var(--ev-text); margin-bottom: 4px; }
.evc-speaker-role { font-size: 0.875rem; color: var(--ev-accent); margin-bottom: 2px; }
.evc-speaker-company { font-size: 0.8125rem; color: var(--ev-text-muted); margin-bottom: 10px; }
.evc-speaker-bio { font-size: 0.875rem; line-height: 1.6; margin-bottom: 12px; }
.evc-speaker-socials { display: flex; gap: 8px; flex-wrap: wrap; }
.evc-social-link { font-size: 0.8125rem; color: var(--ev-accent); text-decoration: none; padding: 3px 8px; border: 1px solid var(--ev-border); border-radius: 4px; }

/* Cards that open the detail modal are real <button>s (keyboard + screen
   reader for free), so strip the UA button chrome back to a plain block. */
button.evc-speaker-card, button.evc-session {
  font: inherit; color: inherit; text-align: inherit; cursor: pointer;
  appearance: none; -webkit-appearance: none; width: 100%;
}
.evc-speaker-card:focus-visible, .evc-session:focus-visible,
.evc-rail-btn:focus-visible { outline: 2px solid var(--ev-accent); outline-offset: 3px; }
.evc-sp-more {
  display: inline-block; margin-top: 4px;
  font-size: 0.8125rem; font-weight: 600; color: var(--ev-accent);
  opacity: 0.75; transition: opacity 0.2s, transform 0.2s;
}
.evc-speaker-card:hover .evc-sp-more { opacity: 1; transform: translateX(3px); }
[dir="rtl"] .evc-speaker-card:hover .evc-sp-more { transform: translateX(-3px); }

/* ── Speakers · grid (default) ──────────────────────────── */
.evc-sp-card .evc-speaker-bio {
  display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical;
  overflow: hidden;
}

/* ── Speakers · spotlight (horizontal cinematic rail) ───── */
.evc-sp-rail-wrap { position: relative; }
.evc-sp-rail {
  display: flex; gap: 20px;
  overflow-x: auto; scroll-snap-type: x mandatory;
  padding-bottom: 12px; scrollbar-width: thin;
}
.evc-sp-slide {
  position: relative; flex: 0 0 clamp(240px, 30vw, 340px);
  scroll-snap-align: start;
  aspect-ratio: 3 / 4;
  border: 0; padding: 0; overflow: hidden;
  border-radius: var(--ev-radius-lg);
  background: var(--ev-surface);
  transition: transform 0.35s cubic-bezier(.22,.61,.36,1), box-shadow 0.35s;
}
.evc-sp-slide:hover { transform: translateY(-6px) scale(1.015); box-shadow: var(--ev-shadow); }
.evc-sp-slide-media { position: absolute; inset: 0; }
.evc-sp-slide-media .evc-speaker-img { width: 100%; height: 100%; object-fit: cover; display: block; transition: transform 0.6s cubic-bezier(.22,.61,.36,1); }
.evc-sp-slide:hover .evc-sp-slide-media .evc-speaker-img { transform: scale(1.07); }
.evc-sp-slide-caption {
  position: absolute; inset-inline: 0; bottom: 0; z-index: 1;
  padding: 20px;
  background: linear-gradient(to top, rgba(0,0,0,0.88), rgba(0,0,0,0.5) 45%, transparent);
  color: #fff;
}
.evc-sp-slide-caption .evc-speaker-name { color: #fff; }
.evc-sp-slide-caption .evc-speaker-company { color: rgba(255,255,255,0.7); }
.evc-sp-rail-nav { display: flex; gap: 8px; justify-content: flex-end; margin-top: 12px; }
.evc-rail-btn {
  width: 40px; height: 40px; border-radius: 50%;
  background: transparent; border: 1px solid var(--ev-border);
  color: var(--ev-text); font-size: 1rem; cursor: pointer;
  transition: background 0.15s, border-color 0.15s;
}
.evc-rail-btn:hover { background: var(--ev-primary); border-color: var(--ev-primary); }

/* ── Speakers · showcase (outlined cases, staggered columns) ── */
.evc-sp-cases {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 16px;
  padding-bottom: 12%;  /* room for the dropped columns */
}
.evc-sp-case {
  position: relative; display: block; width: 100%;
  aspect-ratio: 1 / 1.02;
  padding: 0; font: inherit; color: inherit; text-align: start; cursor: default;
  background: transparent;
  border: var(--ev-line-w) solid color-mix(in srgb, var(--ev-text) 28%, transparent);
  border-radius: var(--ev-radius);
}
button.evc-sp-case { cursor: pointer; }
.evc-sp-case:nth-child(4n+2), .evc-sp-case:nth-child(4n+4) { transform: translateY(46%); }
.evc-sp-case-media {
  position: absolute; inset: 10% 10% 20%;
  display: flex; align-items: center; justify-content: center;
}
.evc-sp-case .evc-speaker-img {
  width: 100%; height: 100%; object-fit: cover; object-position: 50% 20%; display: block;
  /* Fades a studio portrait's edges into the case, so a dark-ground photo
     reads as a cut-out object rather than a rectangle. */
  -webkit-mask-image: radial-gradient(ellipse 58% 62% at 50% 44%, #000 58%, transparent 100%);
  mask-image: radial-gradient(ellipse 58% 62% at 50% 44%, #000 58%, transparent 100%);
  transition: transform 0.6s cubic-bezier(.22,.61,.36,1);
}
.evc-sp-case:hover .evc-speaker-img { transform: scale(1.06) rotate(-2deg); }
/* The notch: the tab covers the corner's border with the section's own ground,
   draws its own top edge, and a skewed shoulder joins it to the card's bottom. */
.evc-sp-case-tab {
  position: absolute; inset-inline-end: calc(-1 * var(--ev-line-w)); bottom: calc(-1 * var(--ev-line-w));
  display: flex; gap: 0.6em; align-items: baseline;
  padding: 10px 0 0 14px;
  background: var(--ev-bg);
  border-top: var(--ev-line-w) solid color-mix(in srgb, var(--ev-text) 28%, transparent);
  border-start-start-radius: var(--ev-radius-sm);
  font-size: 0.95rem; font-weight: 700; white-space: nowrap;
}
.evc-sp-case-tab::before {
  content: ''; position: absolute; top: calc(-1 * var(--ev-line-w)); inset-inline-end: 100%;
  width: 34px; height: calc(100% + var(--ev-line-w));
  background: var(--ev-bg);
  border-top: var(--ev-line-w) solid color-mix(in srgb, var(--ev-text) 28%, transparent);
  transform: skewX(-42deg); transform-origin: bottom right;
}
[dir="rtl"] .evc-sp-case-tab::before { transform: skewX(42deg); transform-origin: bottom left; }
.evc-sp-case-tab .evc-speaker-name { font-size: inherit; margin: 0; color: var(--ev-text); }
.evc-sp-case-meta { color: var(--ev-accent); }

/* ── Speakers · mosaic (full-bleed editorial tiles) ─────── */
.evc-sp-mosaic {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
  grid-auto-rows: 200px;
  gap: 12px;
}
.evc-sp-tile {
  position: relative; overflow: hidden;
  border: 0; padding: 0;
  border-radius: var(--ev-radius);
  background: var(--ev-surface);
}
.evc-sp-tile--feature { grid-column: span 2; grid-row: span 2; }
.evc-sp-tile .evc-speaker-img {
  width: 100%; height: 100%; object-fit: cover; display: block;
  filter: grayscale(1) contrast(1.05);
  transition: filter 0.5s, transform 0.6s cubic-bezier(.22,.61,.36,1);
}
.evc-sp-tile:hover .evc-speaker-img { filter: none; transform: scale(1.06); }
.evc-sp-tile-overlay {
  position: absolute; inset-inline: 0; bottom: 0;
  padding: 16px;
  color: #fff;
  background: linear-gradient(to top, rgba(0,0,0,0.9), transparent);
  transform: translateY(calc(100% - 4.2em));
  transition: transform 0.4s cubic-bezier(.22,.61,.36,1);
}
.evc-sp-tile:hover .evc-sp-tile-overlay,
.evc-sp-tile:focus-visible .evc-sp-tile-overlay { transform: translateY(0); }
.evc-sp-tile-overlay .evc-speaker-name { color: #fff; }
.evc-sp-tile-bio {
  font-size: 0.8125rem; line-height: 1.5; margin-top: 8px; color: rgba(255,255,255,0.85);
  display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden;
}

/* ── Speakers · roster (typographic index) ──────────────── */
.evc-sp-roster { border-top: 1px solid var(--ev-border); }
.evc-sp-row {
  display: grid;
  grid-template-columns: 3ch 1fr auto 56px 1.5em;
  align-items: center; gap: 20px;
  padding: 18px 8px;
  background: transparent; border: 0;
  border-bottom: 1px solid var(--ev-border);
  border-radius: 0;
  transition: background 0.25s, padding-inline 0.25s;
}
.evc-sp-row:hover { background: color-mix(in srgb, var(--ev-accent) 8%, transparent); padding-inline: 16px; }
.evc-sp-row-num { font-size: 0.75rem; font-variant-numeric: tabular-nums; color: var(--ev-text-muted); }
.evc-sp-row-name { font-size: clamp(1.05rem, 2vw, 1.5rem); font-weight: 700; color: var(--ev-text); }
.evc-sp-row-meta { display: flex; flex-direction: column; align-items: flex-end; gap: 2px; font-size: 0.8125rem; }
.evc-sp-row-thumb { width: 56px; height: 56px; border-radius: 50%; overflow: hidden; opacity: 0; transform: scale(0.7); transition: opacity 0.3s, transform 0.3s cubic-bezier(.22,.61,.36,1); }
.evc-sp-row:hover .evc-sp-row-thumb { opacity: 1; transform: scale(1); }
.evc-sp-row-thumb .evc-speaker-img { width: 100%; height: 100%; object-fit: cover; display: block; }
.evc-sp-row-arrow { color: var(--ev-accent); opacity: 0; transition: opacity 0.25s, transform 0.25s; }
.evc-sp-row:hover .evc-sp-row-arrow { opacity: 1; transform: translateX(4px); }
[dir="rtl"] .evc-sp-row-arrow { display: inline-block; transform: scaleX(-1); }
[dir="rtl"] .evc-sp-row:hover .evc-sp-row-arrow { transform: scaleX(-1) translateX(4px); }

/* ── Schedule ───────────────────────────────────────────── */
.evc-tabs-nav { display: flex; gap: 4px; margin-bottom: 32px; flex-wrap: wrap; }
.evc-tab-btn {
  padding: 9px 24px;
  border-radius: 50px;
  font-family: var(--ev-font);
  font-size: 0.875rem;
  font-weight: 600;
  background: transparent;
  border: 1px solid var(--ev-border);
  color: var(--ev-text-muted);
  cursor: pointer;
  transition: all 0.15s;
}
.evc-tab-btn.evc-active { background: var(--ev-primary); border-color: var(--ev-primary); color: var(--ev-text); }
.evc-tab-panel { display: none; flex-direction: column; gap: 12px; }
.evc-tab-panel.evc-active { display: flex; }
.evc-session {
  display: grid;
  grid-template-columns: 100px 1fr;
  gap: 20px;
  padding: 20px;
  background: var(--ev-surface);
  border: 1px solid var(--ev-border);
  border-radius: var(--ev-radius);
  align-items: start;
}
.evc-session-time { font-size: 0.875rem; font-weight: 700; color: var(--ev-accent); padding-top: 3px; }
.evc-session-track { display: inline-block; font-size: 0.75rem; font-weight: 700; text-transform: uppercase; letter-spacing: 0.06em; color: var(--ev-accent); background: color-mix(in srgb, var(--ev-accent) 12%, transparent); padding: 2px 10px; border-radius: 50px; margin-bottom: 6px; }
.evc-session-title { font-size: 1rem; font-weight: 700; color: var(--ev-text); margin-bottom: 4px; }
.evc-session-speaker { font-size: 0.875rem; color: var(--ev-text-muted); margin-bottom: 4px; }
.evc-session-desc { font-size: 0.875rem; }
.evc-session-handouts { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; }
.evc-session-handout { display: inline-flex; align-items: center; gap: 4px; font-size: 0.8rem; font-weight: 600; text-decoration: none; color: var(--ev-accent); border: 1px solid var(--ev-border); border-radius: 6px; padding: 4px 10px; transition: background 0.15s; }
.evc-session-handout:hover { background: color-mix(in srgb, var(--ev-accent) 12%, transparent); }
.evc-live-note { font-size: 0.8rem; color: var(--ev-text-muted); border: 1px dashed var(--ev-border); border-radius: 8px; padding: 8px 12px; margin: 0 auto 20px; max-width: 520px; }
.evc-empty-note { font-size: 0.9rem; color: var(--ev-text-muted); text-align: center; }

/* ── Schedule · timeline (one continuous rail) ──────────── */
.evc-sc-timeline { position: relative; }
.evc-sc-tl-day { position: relative; padding-inline-start: 32px; }
.evc-sc-tl-day::before {
  content: ''; position: absolute; inset-block: 0; inset-inline-start: 7px;
  width: 2px; background: linear-gradient(to bottom, var(--ev-primary), color-mix(in srgb, var(--ev-accent) 60%, transparent));
}
.evc-sc-tl-daylabel {
  position: relative; margin: 28px 0 14px;
  font-size: 0.75rem; font-weight: 700; text-transform: uppercase; letter-spacing: 0.12em;
  color: var(--ev-accent);
}
.evc-sc-tl-day:first-child .evc-sc-tl-daylabel { margin-top: 0; }
.evc-sc-tl-item {
  display: block; position: relative;
  margin-bottom: 12px; padding: 16px 20px;
}
.evc-sc-tl-item::before {
  content: ''; position: absolute; inset-inline-start: -32px; top: 22px;
  width: 16px; height: 16px; border-radius: 50%;
  background: var(--ev-bg); border: 3px solid var(--ev-primary);
  transition: background 0.25s, transform 0.25s;
}
.evc-sc-tl-item[open]::before, .evc-sc-tl-item:hover::before { background: var(--ev-accent); transform: scale(1.15); }
.evc-sc-tl-summary {
  display: grid; grid-template-columns: 90px 1fr 1.2em; gap: 16px;
  align-items: center; cursor: pointer; list-style: none;
}
.evc-sc-tl-summary::-webkit-details-marker { display: none; }
.evc-sc-tl-item .evc-session-body { display: flex; flex-direction: column; gap: 2px; align-items: flex-start; }
.evc-sc-tl-item .evc-session-title { font-size: 1rem; font-weight: 700; color: var(--ev-text); }
.evc-sc-chev { color: var(--ev-text-muted); transition: transform 0.25s; }
[open] > .evc-sc-tl-summary .evc-sc-chev, [open] > .evc-sc-acc-head .evc-sc-chev { transform: rotate(180deg); }
.evc-sc-tl-detail {
  padding-top: 12px; margin-top: 12px;
  border-top: 1px solid var(--ev-border);
  animation: evc-sc-reveal 0.3s cubic-bezier(.22,.61,.36,1);
}
@keyframes evc-sc-reveal { from { opacity: 0; transform: translateY(-6px); } to { opacity: 1; transform: none; } }

/* ── Schedule · board (parallel day columns) ────────────── */
.evc-sc-board {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
  gap: 16px; align-items: start;
}
.evc-sc-col { min-width: 0; }
.evc-sc-col-head {
  position: sticky; top: 0; z-index: 1;
  padding: 10px 14px; margin-bottom: 12px;
  background: var(--ev-primary); color: var(--ev-text);
  border-radius: var(--ev-radius);
  font-size: 0.8125rem; font-weight: 700; text-transform: uppercase; letter-spacing: 0.08em;
}
.evc-sc-col-body { display: flex; flex-direction: column; gap: 10px; }
.evc-sc-card {
  display: flex; flex-direction: column; align-items: flex-start; gap: 4px;
  grid-template-columns: none;
  padding: 14px 16px;
  transition: transform 0.25s cubic-bezier(.22,.61,.36,1), border-color 0.25s, box-shadow 0.25s;
}
.evc-sc-card:hover { transform: translateY(-3px); border-color: var(--ev-accent); box-shadow: var(--ev-shadow); }
.evc-sc-card .evc-session-title { font-size: 0.9375rem; font-weight: 700; color: var(--ev-text); }

/* ── Schedule · accordion (collapsible days) ────────────── */
.evc-sc-acc-day { border: 1px solid var(--ev-border); border-radius: var(--ev-radius); margin-bottom: 10px; overflow: hidden; }
.evc-sc-acc-head {
  display: flex; align-items: center; gap: 14px;
  padding: 16px 20px; cursor: pointer; list-style: none;
  font-weight: 700; color: var(--ev-text);
  background: var(--ev-surface);
  transition: background 0.2s;
}
.evc-sc-acc-head::-webkit-details-marker { display: none; }
.evc-sc-acc-head:hover { background: color-mix(in srgb, var(--ev-accent) 10%, var(--ev-surface)); }
.evc-sc-acc-count { margin-inline-start: auto; font-size: 0.75rem; font-weight: 500; color: var(--ev-text-muted); }
.evc-sc-acc-body { display: flex; flex-direction: column; gap: 1px; padding: 4px; animation: evc-sc-reveal 0.3s cubic-bezier(.22,.61,.36,1); }
.evc-sc-acc-row { border: 0; border-radius: 0; background: transparent; transition: background 0.2s; }
.evc-sc-acc-row:hover { background: color-mix(in srgb, var(--ev-accent) 7%, transparent); }

/* ── Shared detail modal (speakers + board sessions) ────── */
dialog.evc-modal {
  width: min(560px, calc(100vw - 32px));
  max-height: calc(100vh - 32px); overflow: auto;
  /* the global *{margin:0} reset strips the UA margin:auto that centres a modal dialog */
  margin: auto;
  padding: 0; border: 1px solid var(--ev-border);
  border-radius: var(--ev-radius-lg);
  background: var(--ev-surface); color: var(--ev-text);
  font-family: var(--ev-font);
  box-shadow: 0 24px 70px rgba(0,0,0,0.5);
}
dialog.evc-modal::backdrop { background: rgba(0,0,0,0.65); backdrop-filter: blur(3px); }
dialog.evc-modal[open] { animation: evc-modal-in 0.28s cubic-bezier(.22,.61,.36,1); }
@keyframes evc-modal-in { from { opacity: 0; transform: translateY(16px) scale(0.97); } to { opacity: 1; transform: none; } }
.evc-modal-body { padding: 28px; }
.evc-modal-close {
  position: absolute; top: 10px; inset-inline-end: 10px; z-index: 2;
  width: 34px; height: 34px; border-radius: 50%;
  background: var(--ev-bg); border: 1px solid var(--ev-border);
  color: var(--ev-text); font-size: 1.1rem; line-height: 1; cursor: pointer;
}
.evc-modal-close:hover { background: var(--ev-primary); }
.evc-modal-head { display: flex; gap: 18px; align-items: center; margin-bottom: 18px; }
.evc-modal-img { width: 96px; height: 96px; border-radius: var(--ev-radius); object-fit: cover; flex: 0 0 auto; }
.evc-modal-title { font-size: 1.25rem; font-weight: 800; color: var(--ev-text); }
.evc-modal-role { font-size: 0.9rem; color: var(--ev-accent); }
.evc-modal-company { font-size: 0.85rem; color: var(--ev-text-muted); }
.evc-modal-bio { font-size: 0.9375rem; line-height: 1.7; margin-bottom: 16px; white-space: pre-wrap; }

/* ── Sponsors ───────────────────────────────────────────── */
.evc-sponsor-tier { margin-bottom: 48px; }
.evc-sponsor-tier-name { font-size: 0.75rem; font-weight: 700; text-transform: uppercase; letter-spacing: 0.1em; color: var(--ev-text-muted); text-align: center; margin-bottom: 24px; }
.evc-sponsor-logos { display: flex; flex-wrap: wrap; justify-content: center; align-items: center; gap: 24px; }
.evc-sponsor-logo-wrap {
  display: flex; align-items: center; justify-content: center;
  padding: 16px 24px;
  background: var(--ev-surface);
  border: 1px solid var(--ev-border);
  border-radius: var(--ev-radius);
  transition: border-color 0.2s, transform 0.2s;
}
.evc-sponsor-logo-wrap:hover { border-color: var(--ev-accent); transform: scale(1.04); }
.evc-sponsor-logo-wrap img { height: 40px; width: auto; filter: brightness(0) invert(1); opacity: 0.75; transition: opacity 0.2s; }
.evc-sponsor-logo-wrap:hover img { opacity: 1; }

/* ── Testimonials ───────────────────────────────────────── */
.evc-testimonials { background: var(--ev-surface); }
.evc-testimonials-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); gap: 24px; }
.evc-testimonial-card {
  background: var(--ev-bg);
  border: 1px solid var(--ev-border);
  border-radius: var(--ev-radius-lg);
  padding: 28px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.evc-testimonial-stars { color: var(--ev-accent); letter-spacing: 2px; }
.evc-testimonial-quote { font-size: 1rem; font-style: italic; color: var(--ev-text-muted); line-height: 1.7; flex: 1; }
.evc-testimonial-author { display: flex; align-items: center; gap: 12px; }
.evc-testimonial-avatar { width: 44px; height: 44px; border-radius: 50%; object-fit: cover; flex-shrink: 0; }
.evc-testimonial-name { font-size: 0.9375rem; font-weight: 700; color: var(--ev-text); }
.evc-testimonial-role { font-size: 0.8125rem; color: var(--ev-text-muted); }

/* ── Gallery ────────────────────────────────────────────── */
.evc-gallery-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  grid-auto-rows: 240px;
  gap: 12px;
}
.evc-gallery-item { position: relative; border-radius: var(--ev-radius); overflow: hidden; background: var(--ev-surface); }
.evc-gallery-wide { grid-column: span 2; }
.evc-gallery-item img { width: 100%; height: 100%; object-fit: cover; display: block; transition: transform 0.4s ease; }
.evc-gallery-item:hover img { transform: scale(1.05); }
.evc-gallery-caption { position: absolute; bottom: 0; inset-inline: 0; padding: 10px 14px; font-size: 0.8125rem; color: #fff; background: linear-gradient(transparent, rgba(0,0,0,0.7)); }

/* ── Exhibit packages ───────────────────────────────────── */
.evc-exhibit-sub, .evc-section-sub { text-align: center; margin-bottom: 44px; font-size: 1.0625rem; opacity: .78; }
.evc-exhibit-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 24px; }
.evc-exhibit-card {
  position: relative; display: flex; flex-direction: column;
  background: var(--ev-surface); border: 1px solid var(--ev-border);
  border-radius: var(--ev-radius-lg); padding: 28px 24px;
}
.evc-exhibit-card h3 { font-size: 1.3125rem; font-weight: 800; letter-spacing: -0.02em; margin-bottom: 6px; }
.evc-exhibit-kind { align-self: flex-start; font-size: 0.625rem; font-weight: 800; letter-spacing: .08em; text-transform: uppercase; padding: 3px 9px; border-radius: 20px; background: color-mix(in srgb, var(--ev-primary) 20%, transparent); margin-bottom: 12px; }
.evc-exhibit-desc { font-size: 0.875rem; opacity: .72; margin-bottom: 14px; line-height: 1.6; }
.evc-exhibit-price { font-size: 1.75rem; font-weight: 800; letter-spacing: -0.03em; }
.evc-exhibit-left { font-size: 0.75rem; font-weight: 700; color: var(--ev-accent); margin-top: 4px; }
.evc-exhibit-list { list-style: none; margin: 16px 0 22px; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.evc-exhibit-list li { font-size: 0.8125rem; opacity: .8; padding-inline-start: 20px; position: relative; line-height: 1.5; }
.evc-exhibit-list li::before { content: "\\2713"; position: absolute; inset-inline-start: 0; color: var(--ev-accent); font-weight: 800; }
.evc-exhibit-btn {
  margin-top: auto; display: block; text-align: center; text-decoration: none;
  background: var(--ev-primary); color: #fff; border-radius: var(--ev-radius);
  padding: 12px 18px; font-size: 0.9375rem; font-weight: 700; transition: filter .2s ease;
}
.evc-exhibit-btn:hover { filter: brightness(1.12); }
.evc-exhibit-out { opacity: .55; }
.evc-exhibit-btn-out { background: transparent; border: 1px solid var(--ev-border); color: inherit; cursor: default; }
.evc-exhibit-foot { text-align: center; margin-top: 28px; font-size: 0.8125rem; opacity: .6; }
.evc-exhibit-empty { text-align: center; opacity: .55; padding: 40px 20px; font-size: 0.9375rem; }

/* ── Pricing / Tickets ──────────────────────────────────── */
.evc-pricing-sub { text-align: center; margin-bottom: 48px; font-size: 1.0625rem; }
.evc-pricing-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 24px; }
.evc-ticket-card {
  position: relative;
  background: var(--ev-surface);
  border: 1px solid var(--ev-border);
  border-radius: var(--ev-radius-lg);
  padding: 32px 28px;
  display: flex;
  flex-direction: column;
  gap: 16px;
  transition: transform 0.2s, box-shadow 0.2s;
}
.evc-ticket-card:hover { transform: translateY(-4px); box-shadow: var(--ev-shadow); }
.evc-ticket-featured {
  border-color: var(--ev-accent);
  background: color-mix(in srgb, var(--ev-accent) 5%, var(--ev-surface));
}
.evc-ticket-badge {
  position: absolute;
  top: -1px;
  inset-inline-start: 50%;
  translate: -50% 0;
  background: var(--ev-accent);
  color: #0a0515;
  font-size: 0.75rem;
  font-weight: 700;
  padding: 4px 16px;
  border-radius: 0 0 8px 8px;
}
.evc-ticket-name { font-size: 1.125rem; font-weight: 700; color: var(--ev-text); margin-top: 12px; }
.evc-ticket-price { display: flex; align-items: baseline; gap: 4px; }
.evc-ticket-amount { font-size: 2.25rem; font-weight: 900; color: var(--ev-text); }
.evc-ticket-period { font-size: 0.9rem; color: var(--ev-text-muted); }
.evc-ticket-desc { font-size: 0.9375rem; flex: 1; }
.evc-ticket-features { list-style: none; display: flex; flex-direction: column; gap: 10px; }
.evc-ticket-feature { display: flex; align-items: flex-start; gap: 10px; font-size: 0.9rem; }
.evc-tick { color: var(--ev-accent); font-weight: 900; flex-shrink: 0; }
.evc-ticket-cta { margin-top: auto; }

/* ── Venue ──────────────────────────────────────────────── */
.evc-venue-grid {
  display: grid;
  grid-template-columns: 1fr 1.2fr;
  gap: 64px;
  align-items: start;
}
.evc-venue-info h2 { margin-bottom: 24px; }
.evc-venue-name { font-size: 1.25rem; font-weight: 700; color: var(--ev-text); margin-bottom: 6px; }
.evc-venue-address, .evc-venue-city { font-size: 1rem; color: var(--ev-text-muted); }
.evc-amenities { display: flex; flex-direction: column; gap: 10px; margin: 24px 0; }
.evc-amenity { display: flex; align-items: center; gap: 12px; font-size: 0.9375rem; color: var(--ev-text-muted); }
.evc-amenity-icon { font-size: 1.125rem; color: var(--ev-accent); flex-shrink: 0; }
.evc-venue-map iframe { border-radius: var(--ev-radius-lg); display: block; width: 100%; height: 420px; }

/* ── FAQ ────────────────────────────────────────────────── */
.evc-faq-inner {
  display: grid;
  grid-template-columns: 1fr 2fr;
  gap: 64px;
  align-items: start;
}
.evc-faq-list { display: flex; flex-direction: column; }
.evc-faq-item { border-bottom: 1px solid var(--ev-border); }
.evc-faq-q {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  background: none;
  border: none;
  color: var(--ev-text);
  font-family: var(--ev-font);
  font-size: 1rem;
  font-weight: 600;
  text-align: start;
  padding: 20px 0;
  cursor: pointer;
  transition: color 0.15s;
}
.evc-faq-q:hover { color: var(--ev-accent); }
.evc-faq-q[aria-expanded="true"] .evc-faq-icon { transform: rotate(45deg); color: var(--ev-accent); }
.evc-faq-icon { font-size: 1.5rem; line-height: 1; flex-shrink: 0; transition: transform 0.25s; }
.evc-faq-a { overflow: hidden; }
.evc-faq-a p { padding-bottom: 20px; font-size: 0.9375rem; line-height: 1.7; }

/* ── Registration CTA ───────────────────────────────────── */
.evc-reg-cta {
  position: relative;
  overflow: hidden;
  text-align: center;
  padding-block: 120px;
}
.evc-reg-cta-bg {
  position: absolute;
  inset: 0;
  background: radial-gradient(ellipse at 50% 120%, color-mix(in srgb, var(--ev-primary) 60%, transparent) 0%, transparent 70%);
  pointer-events: none;
}
.evc-reg-cta-inner { position: relative; z-index: 1; }
.evc-reg-cta h2 { margin-bottom: 16px; font-size: clamp(1.75rem, 4vw, 3rem); }
.evc-reg-cta-sub { font-size: 1.0625rem; margin-bottom: 40px; }
.evc-trust-signals {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 20px;
  margin-top: 28px;
}
.evc-trust-signal { display: flex; align-items: center; gap: 6px; font-size: 0.875rem; color: var(--ev-text-muted); }

/* ── Registration Form ──────────────────────────────────── */
.evc-reg-form-section { background: var(--ev-surface); }
/* The explorer at "full" height: edge to edge, no container gutter and no
   section padding, because the model IS the page at that size. */
.evc-re-full { padding: 0 !important; }
.evc-re-bleed { width: 100%; max-width: none; padding: 0; }
.evc-reg-form-inner { max-width: 520px; }
.evc-reg-heading { margin-bottom: 32px; }
.evc-reg-form { display: flex; flex-direction: column; gap: 16px; }
.evc-field { display: flex; flex-direction: column; gap: 6px; }
.evc-field label { font-size: 0.875rem; font-weight: 600; color: var(--ev-text); }
.evc-field span { color: var(--ev-accent); }
.evc-field input,
.evc-field select,
.evc-field textarea {
  background: var(--ev-bg);
  border: 1px solid var(--ev-border);
  border-radius: 8px;
  color: var(--ev-text);
  font-family: var(--ev-font);
  font-size: 1rem;
  padding: 11px 14px;
  transition: border-color 0.15s;
  width: 100%;
}
.evc-field input:focus,
.evc-field select:focus,
.evc-field textarea:focus { outline: none; border-color: var(--ev-accent); }
.evc-reg-error { color: #ff5e7e; font-size: 0.875rem; margin-top: 4px; }
.evc-reg-success { text-align: center; padding: 40px 0; }
.evc-success-icon {
  width: 64px; height: 64px;
  border-radius: 50%;
  background: color-mix(in srgb, var(--ev-accent) 15%, transparent);
  color: var(--ev-accent);
  font-size: 1.75rem;
  line-height: 64px;
  text-align: center;
  margin: 0 auto 16px;
}

/* ── Footer ─────────────────────────────────────────────── */
.evc-footer { background: color-mix(in srgb, var(--ev-bg) 60%, #000); border-top: 1px solid var(--ev-border); padding-block: 72px 0; }
.evc-footer-inner { display: grid; grid-template-columns: 2fr 1fr 1fr; gap: 48px; padding-bottom: 56px; }
.evc-footer-logo { height: 32px; width: auto; }
.evc-footer-logo-text { font-size: 1.125rem; font-weight: 800; color: var(--ev-text); }
.evc-footer-tagline { font-size: 0.9375rem; margin-top: 12px; }
.evc-footer-socials { display: flex; gap: 12px; margin-top: 20px; }
.evc-social { display: flex; align-items: center; justify-content: center; width: 36px; height: 36px; border-radius: 8px; background: var(--ev-surface); border: 1px solid var(--ev-border); color: var(--ev-text-muted); text-decoration: none; font-size: 0.8125rem; font-weight: 700; transition: all 0.15s; }
.evc-social:hover { background: var(--ev-accent); color: #0a0515; border-color: var(--ev-accent); }
.evc-footer-col h4 { font-size: 0.8125rem; font-weight: 700; text-transform: uppercase; letter-spacing: 0.08em; color: var(--ev-text-muted); margin-bottom: 16px; }
.evc-footer-col a { display: block; font-size: 0.9375rem; color: var(--ev-text-muted); text-decoration: none; margin-bottom: 10px; transition: color 0.15s; }
.evc-footer-col a:hover { color: var(--ev-text); }
.evc-footer-bottom { border-top: 1px solid var(--ev-border); padding-block: 20px; }
.evc-footer-bottom-inner { display: flex; align-items: center; justify-content: space-between; gap: 16px; font-size: 0.8125rem; color: var(--ev-text-muted); }
.evc-powered a { color: var(--ev-text-muted); text-decoration: none; }
.evc-powered a:hover { color: var(--ev-accent); }

/* ── Responsive ─────────────────────────────────────────── */
@media (max-width: 900px) {
  /* The navbar collapses here, not at 640: brand + links + language + two CTAs
     is ~950px of content, so between 641 and 900 the row ran past the viewport
     and the CTAs sat off-screen. Everything it hides is in the hamburger. */
  .evc-navbar-menu { display: none; }
  .evc-navbar-actions .evc-nav-cta { display: none; }
  .evc-hamburger { display: flex; }

  .evc-about-grid { grid-template-columns: 1fr; }
  .evc-about-visual { order: -1; }
  .evc-venue-grid { grid-template-columns: 1fr; }
  .evc-faq-inner { grid-template-columns: 1fr; gap: 32px; }
  .evc-footer-inner { grid-template-columns: 1fr 1fr; }
  .evc-footer-brand { grid-column: 1 / -1; }
  .evc-gallery-grid { grid-template-columns: 1fr 1fr; }
  .evc-gallery-wide { grid-column: span 2; }
}

@media (max-width: 640px) {
  .evc-speakers-grid { grid-template-columns: 1fr; }
  .evc-testimonials-grid { grid-template-columns: 1fr; }
  .evc-pricing-grid { grid-template-columns: 1fr; }
  .evc-gallery-grid { grid-template-columns: 1fr; }
  .evc-gallery-wide { grid-column: span 1; }
  .evc-footer-inner { grid-template-columns: 1fr; }
  .evc-cd-unit { padding: 0 12px; }
  .evc-session { grid-template-columns: 80px 1fr; gap: 12px; }
  .evc-footer-bottom-inner { flex-direction: column; text-align: center; }

  /* Layout variants: collapse to a single column; the spotlight rail stays
     horizontal because a swipeable rail is the right mobile affordance. */
  .evc-sp-mosaic { grid-auto-rows: 160px; grid-template-columns: 1fr 1fr; }
  .evc-sp-cases { grid-template-columns: 1fr 1fr; gap: 12px; }
  .evc-sp-case:nth-child(4n+2), .evc-sp-case:nth-child(4n+4) { transform: none; }
  .evc-sp-case:nth-child(even) { transform: translateY(40%); }
  .evc-sp-case-tab { font-size: 0.8rem; }
  .evc-sp-tile--feature { grid-column: span 2; grid-row: span 1; }
  .evc-sp-row { grid-template-columns: 2.5ch 1fr auto; gap: 12px; }
  .evc-sp-row-thumb, .evc-sp-row-arrow { display: none; }
  .evc-sp-row-meta { align-items: flex-end; text-align: end; }
  .evc-sc-tl-summary { grid-template-columns: 70px 1fr 1.2em; gap: 10px; }
  .evc-sc-tl-day { padding-inline-start: 24px; }
  .evc-sc-tl-item::before { inset-inline-start: -24px; width: 12px; height: 12px; }
  .evc-sc-acc-row { grid-template-columns: 1fr; }
  .evc-modal-head { flex-direction: column; align-items: flex-start; gap: 12px; }
  .evc-modal-body { padding: 22px; }
}

/* ══ Split ("editorial") layout ═══════════════════════════════════
   Activated only when a page contains a \`cover\` section. The cover is a
   sticky full-height pane; the remaining sections flow in a scrolling
   column beside it. The cover pane inverts the palette (uses --ev-text as
   its background and --ev-bg as its ink) for a high-contrast editorial
   split that themes automatically from the event's own colors. */
.evc-split { display: grid; grid-template-columns: 42% 1fr; align-items: start; }
.evc-split-cover {
  position: sticky;
  inset-block-start: 0;
  height: 100vh;
  height: 100svh;
  overflow: hidden;
  background: var(--ev-text);
  color: var(--ev-bg);
  display: flex;
}
.evc-split-cover > .evc-sec-wrap { flex: 1; display: flex; }
.evc-split-main { min-width: 0; }
/* In the scroll column, keep the standard sections comfortably inset. */
.evc-split-main .evc-container { padding-inline: clamp(24px, 5vw, 72px); }
.evc-split-main > .evc-sec-wrap:first-child > section { padding-block-start: clamp(64px, 9vw, 120px); }

.evc-cover {
  width: 100%;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 32px;
  padding: clamp(32px, 4.5vw, 68px);
}
.evc-cover-logo { height: 40px; width: auto; margin-bottom: 8px; filter: brightness(0) invert(1); }
.evc-cover-eyebrow {
  font-size: 0.72rem; font-weight: 600; text-transform: uppercase; letter-spacing: 0.24em;
  color: var(--ev-primary); margin-bottom: 22px;
}
.evc-cover-title {
  font-size: clamp(2.4rem, 4.6vw, 4.4rem);
  font-weight: 800; line-height: 1.02; letter-spacing: -0.015em;
  color: var(--ev-bg);
}
.evc-cover-subtitle {
  margin-top: 20px; max-width: 34ch;
  font-size: clamp(1rem, 1.3vw, 1.18rem); line-height: 1.6;
  color: color-mix(in srgb, var(--ev-bg) 72%, transparent);
}
.evc-cover-meta {
  margin-top: 26px; display: flex; flex-wrap: wrap; align-items: center; gap: 10px;
  font-size: 0.9rem; letter-spacing: 0.02em;
  color: color-mix(in srgb, var(--ev-bg) 82%, transparent);
}
.evc-cover-dot { opacity: 0.5; }
.evc-cover-ctas { margin-top: 34px; display: flex; flex-wrap: wrap; align-items: center; gap: 14px 26px; }
.evc-cover-cta {
  display: inline-flex; align-items: center; gap: 12px;
  background: var(--ev-bg); color: var(--ev-text);
  padding: 14px 26px; border-radius: 2px; text-decoration: none;
  font-weight: 700; font-size: 0.95rem; letter-spacing: 0.01em;
  transition: gap 0.2s ease, transform 0.2s ease;
}
.evc-cover-cta:hover { gap: 18px; transform: translateY(-1px); }
.evc-cover-cta-arrow { transition: transform 0.2s ease; }
.evc-cover-cta2 {
  color: var(--ev-bg); text-decoration: none; font-weight: 600; font-size: 0.95rem;
  border-bottom: 1px solid color-mix(in srgb, var(--ev-bg) 45%, transparent); padding-bottom: 2px;
}
.evc-cover-cta2:hover { border-bottom-color: var(--ev-bg); }
.evc-cover-index { display: flex; flex-direction: column; gap: 2px; border-top: 1px solid color-mix(in srgb, var(--ev-bg) 22%, transparent); padding-top: 18px; }
.evc-cover-index-item {
  display: flex; align-items: baseline; gap: 14px;
  color: color-mix(in srgb, var(--ev-bg) 72%, transparent);
  text-decoration: none; font-size: 0.98rem; padding: 7px 0;
  border-bottom: 1px solid color-mix(in srgb, var(--ev-bg) 12%, transparent);
  transition: color 0.15s ease, padding-inline-start 0.15s ease;
}
.evc-cover-index-item:hover { color: var(--ev-bg); padding-inline-start: 8px; }
.evc-cover-index-num { font-size: 0.72rem; letter-spacing: 0.08em; color: var(--ev-primary); font-variant-numeric: tabular-nums; }

@media (max-width: 900px) {
  .evc-split { grid-template-columns: 1fr; }
  .evc-split-cover { position: relative; height: auto; min-height: 82vh; }
  .evc-split-main > .evc-sec-wrap:first-child > section { padding-block-start: clamp(56px, 9vw, 96px); }
}

/* ══ Interactive low-poly WebGL hero ══════════════════════════════
   Canvas fills the section; headline/CTA are real DOM layered on top.
   The section has a themed gradient background so that if WebGL is
   unavailable (or three.js fails to load) it degrades to a clean
   gradient hero with the copy intact. */
.evc-webgl {
  position: relative;
  min-height: 100vh;
  min-height: 100svh;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  cursor: grab;
  background:
    radial-gradient(90% 70% at 18% 12%, color-mix(in srgb, var(--ev-primary) 26%, transparent) 0%, transparent 55%),
    radial-gradient(80% 70% at 85% 20%, color-mix(in srgb, var(--ev-accent) 20%, transparent) 0%, transparent 55%),
    var(--ev-bg);
  touch-action: pan-y;
}
.evc-webgl.evc-webgl-grabbing { cursor: grabbing; }
.evc-webgl-canvas { position: absolute; inset: 0; width: 100%; height: 100%; display: block; z-index: 0; }
.evc-webgl-overlay {
  position: absolute; inset: 0; z-index: 1; pointer-events: none;
  background: radial-gradient(120% 90% at 50% 42%, transparent 38%, color-mix(in srgb, var(--ev-bg) 72%, transparent) 100%);
}
.evc-webgl-cfg { display: none; }
.evc-webgl-content {
  position: relative; z-index: 2; text-align: center;
  max-width: 820px; padding: 120px 24px 96px; pointer-events: none;
}
.evc-webgl-content a, .evc-webgl-content button { pointer-events: auto; }
.evc-webgl-badge {
  display: inline-block; margin-bottom: 22px; padding: 7px 16px;
  font-size: 0.78rem; font-weight: 600; letter-spacing: 0.14em; text-transform: uppercase;
  color: var(--ev-text); background: color-mix(in srgb, var(--ev-text) 8%, transparent);
  border: 1px solid var(--ev-border); border-radius: 100px; backdrop-filter: blur(8px);
}
.evc-webgl-title { font-size: clamp(2.6rem, 6vw, 5rem); font-weight: 800; line-height: 1.03; letter-spacing: -0.02em; color: var(--ev-text); }
.evc-webgl-subtitle { margin: 20px auto 0; max-width: 60ch; font-size: clamp(1.02rem, 1.5vw, 1.28rem); line-height: 1.6; color: var(--ev-text-muted); }
.evc-webgl-ctas { margin-top: 34px; display: flex; gap: 14px; justify-content: center; flex-wrap: wrap; }
.evc-webgl-hint {
  position: absolute; z-index: 2; inset-block-end: 26px; inset-inline-start: 50%; transform: translateX(-50%);
  display: flex; align-items: center; gap: 9px; pointer-events: none;
  font-size: 0.76rem; letter-spacing: 0.08em; text-transform: uppercase; white-space: nowrap;
  color: var(--ev-text-muted); opacity: 0; transition: opacity 0.6s ease;
}
.evc-webgl-live .evc-webgl-hint { opacity: 0.85; }
.evc-webgl-fallback .evc-webgl-hint { display: none; }
.evc-webgl-hint-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--ev-accent); box-shadow: 0 0 0 0 color-mix(in srgb, var(--ev-accent) 60%, transparent); animation: evc-webgl-pulse 2s ease-out infinite; }
@keyframes evc-webgl-pulse { 0% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--ev-accent) 55%, transparent); } 70% { box-shadow: 0 0 0 10px transparent; } 100% { box-shadow: 0 0 0 0 transparent; } }
@media (prefers-reduced-motion: reduce) { .evc-webgl-hint-dot { animation: none; } .evc-webgl { cursor: default; } }
`;

// ---------- interactive scripts ----------

const NAVBAR_SCRIPT = `
(function(){
  var nb = document.querySelector('.evc-navbar');
  var hb = document.querySelector('.evc-hamburger');
  var mm = document.querySelector('.evc-mobile-menu');
  if (!nb) return;
  window.addEventListener('scroll', function(){
    nb.classList.toggle('is-scrolled', window.scrollY > 10);
  }, {passive:true});
  if (hb && mm) {
    hb.addEventListener('click', function(){
      var open = mm.classList.toggle('is-open');
      hb.classList.toggle('is-open', open);
      hb.setAttribute('aria-expanded', String(open));
      mm.setAttribute('aria-hidden', String(!open));
    });
  }
})();`;

const COUNTDOWN_SCRIPT = `
(function(){
  document.querySelectorAll('[data-starts-at]').forEach(function(el){
    var target = new Date(el.dataset.startsAt).getTime();
    var liveLabel = el.dataset.liveLabel || 'The event is live!';
    function tick() {
      var now = Date.now(), diff = target - now;
      if (diff <= 0) {
        el.querySelector('.evc-countdown-units').innerHTML = '<p style="font-size:1.5rem;font-weight:700;color:var(--ev-accent)">' + liveLabel + '</p>';
        return;
      }
      var d=Math.floor(diff/86400000),
          h=Math.floor((diff%86400000)/3600000),
          m=Math.floor((diff%3600000)/60000),
          s=Math.floor((diff%60000)/1000);
      function fmt(n){return String(n).padStart(2,'0');}
      el.querySelector('[data-unit="days"]').textContent = fmt(d);
      el.querySelector('[data-unit="hours"]').textContent = fmt(h);
      el.querySelector('[data-unit="minutes"]').textContent = fmt(m);
      el.querySelector('[data-unit="seconds"]').textContent = fmt(s);
    }
    tick();
    setInterval(tick, 1000);
  });
})();`;

const SCHEDULE_SCRIPT = `
(function(){
  document.querySelectorAll('.evc-tabs-nav').forEach(function(nav){
    var body = nav.nextElementSibling;
    nav.querySelectorAll('.evc-tab-btn').forEach(function(btn){
      btn.addEventListener('click', function(){
        var day = btn.dataset.day;
        nav.querySelectorAll('.evc-tab-btn').forEach(function(b){ b.classList.remove('evc-active'); });
        body.querySelectorAll('.evc-tab-panel').forEach(function(p){ p.classList.remove('evc-active'); });
        btn.classList.add('evc-active');
        body.querySelector('[data-day="'+day+'"]').classList.add('evc-active');
      });
    });
  });
})();`;

// Shared detail popup for the speaker and session layouts. Each trigger holds
// its own inert <template class="evc-detail">; clicking clones it into one
// <dialog>, so Esc, focus trapping and backdrop dismissal come from the
// platform rather than from us. Also drives the spotlight rail's arrows.
const DETAIL_MODAL_SCRIPT = `
(function(){
  var trigs = document.querySelectorAll('[data-evc-detail]');
  if (trigs.length && typeof HTMLDialogElement !== 'undefined') {
    var dlg = document.createElement('dialog');
    dlg.className = 'evc-modal';
    dlg.innerHTML = '<button class="evc-modal-close" type="button" aria-label="Close">\\u00d7</button><div class="evc-modal-body"></div>';
    document.body.appendChild(dlg);
    var body = dlg.querySelector('.evc-modal-body');
    dlg.querySelector('.evc-modal-close').addEventListener('click', function(){ dlg.close(); });
    dlg.addEventListener('click', function(e){ if (e.target === dlg) dlg.close(); });
    dlg.addEventListener('close', function(){ body.innerHTML = ''; });
    trigs.forEach(function(trig){
      trig.addEventListener('click', function(){
        var tpl = trig.querySelector('template.evc-detail');
        if (!tpl) return;
        body.innerHTML = '';
        body.appendChild(tpl.content.cloneNode(true));
        dlg.showModal();
      });
    });
  }
  document.querySelectorAll('[data-evc-rail-nav]').forEach(function(btn){
    var rail = document.getElementById(btn.getAttribute('data-evc-rail-nav'));
    if (!rail) return;
    btn.addEventListener('click', function(){
      var step = Math.max(240, rail.clientWidth * 0.8);
      rail.scrollBy({ left: (btn.getAttribute('data-dir') === 'prev' ? -step : step), behavior: 'smooth' });
    });
  });
})();`;

const FAQ_SCRIPT = `
(function(){
  document.querySelectorAll('.evc-faq-q').forEach(function(btn){
    btn.addEventListener('click', function(){
      var expanded = btn.getAttribute('aria-expanded') === 'true';
      btn.setAttribute('aria-expanded', String(!expanded));
      var answer = document.getElementById(btn.getAttribute('aria-controls'));
      if (answer) answer.hidden = expanded;
    });
  });
})();`;

// Interactive low-poly WebGL hero. One shared script initialises every
// .evc-webgl on the page. three.js is loaded lazily via dynamic import() so a
// CDN/offline failure degrades gracefully to the CSS gradient hero (the canvas
// is transparent and the headline/CTA are real DOM on top). Guards: WebGL
// feature-detect, prefers-reduced-motion (static frame), capped DPR + count on
// mobile, and the render loop pauses when the hero is offscreen or the tab is
// hidden. Interaction: drag to orbit (with inertia), pointer parallax, a
// cursor-tracking light, raycast hover highlight, and tap/click to "shake".
const WEBGL_HERO_SCRIPT = `
(function(){
  var roots = [].slice.call(document.querySelectorAll('.evc-webgl'));
  if (!roots.length) return;
  var THREE_URL = 'https://cdn.jsdelivr.net/npm/three@0.161.0/build/three.module.js';
  var reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;

  function fallback(root){
    var c = root.querySelector('.evc-webgl-canvas'); if (c) c.style.display = 'none';
    root.classList.add('evc-webgl-fallback');
  }

  import(THREE_URL).then(function(THREE){
    roots.forEach(function(root){ try { initHero(THREE, root); } catch(e){ fallback(root); } });
  }).catch(function(){ roots.forEach(fallback); });

  function readCfg(root){
    var el = root.querySelector('.evc-webgl-cfg'); var cfg = {};
    if (el){ try { cfg = JSON.parse(el.textContent); } catch(e){} }
    if (!cfg.colors || !cfg.colors.length) cfg.colors = ['#22d3ee','#a3e635','#c084fc'];
    if (!cfg.count) cfg.count = { desktop: 32, mobile: 16 };
    cfg.preset = cfg.preset || 'cluster';
    return cfg;
  }

  function initHero(THREE, root){
    if (root.dataset.evcInit) return; root.dataset.evcInit = '1';
    var canvas = root.querySelector('.evc-webgl-canvas'); if (!canvas) return;
    var probe = canvas.getContext('webgl2') || canvas.getContext('webgl');
    if (!probe) { fallback(root); return; }

    var cfg = readCfg(root);
    var mobile = matchMedia('(max-width: 768px)').matches;
    var renderer = new THREE.WebGLRenderer({ canvas: canvas, antialias: !mobile, alpha: true, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, mobile ? 1.5 : 2));

    var scene = new THREE.Scene();
    var camera = new THREE.PerspectiveCamera(55, 1, 0.1, 100);
    camera.position.set(0, 0, 15);

    var pal = cfg.colors.map(function(h){ return new THREE.Color(h); });

    scene.add(new THREE.AmbientLight(0xffffff, 0.55));
    var key = new THREE.DirectionalLight(0xffffff, 1.05); key.position.set(6, 9, 7); scene.add(key);
    var fill = new THREE.DirectionalLight(pal[0].getHex(), 0.55); fill.position.set(-7, -4, 4); scene.add(fill);
    var cursorLight = new THREE.PointLight(pal[1].getHex(), 0.9, 60); cursorLight.position.set(0, 0, 12); scene.add(cursorLight);

    var geoms;
    if (cfg.preset === 'crystal') {
      geoms = [ new THREE.OctahedronGeometry(1,0), new THREE.IcosahedronGeometry(1,0), new THREE.ConeGeometry(0.9,1.8,6) ];
    } else {
      geoms = [ new THREE.IcosahedronGeometry(1,0), new THREE.DodecahedronGeometry(1,0), new THREE.OctahedronGeometry(1,0), new THREE.TetrahedronGeometry(1,0), new THREE.ConeGeometry(1,1.6,5) ];
    }

    var group = new THREE.Group(); scene.add(group);
    var count = mobile ? cfg.count.mobile : cfg.count.desktop;
    var shapes = [];
    var spreadX = cfg.preset === 'crystal' ? 5.5 : 9.5;
    for (var i = 0; i < count; i++){
      var g = geoms[(Math.random()*geoms.length)|0];
      var col = pal[(Math.random()*pal.length)|0];
      var mat = new THREE.MeshStandardMaterial({ color: col.clone(), flatShading: true, roughness: 0.42, metalness: 0.16, emissive: col.clone().multiplyScalar(0.14) });
      var m = new THREE.Mesh(g, mat);
      var base = new THREE.Vector3((Math.random()*2-1)*spreadX, (Math.random()*2-1)*spreadX*0.6, (Math.random()*2-1)*spreadX*0.55);
      m.position.copy(base);
      var s = (cfg.preset === 'crystal' ? 0.6 : 0.35) + Math.random()*0.95;
      m.scale.setScalar(s);
      m.rotation.set(Math.random()*6, Math.random()*6, Math.random()*6);
      m.userData = { base: base.clone(), baseScale: s, targetScale: s,
        spin: new THREE.Vector3((Math.random()-0.5)*0.012,(Math.random()-0.5)*0.012,(Math.random()-0.5)*0.012),
        phase: Math.random()*6.28, offset: new THREE.Vector3() };
      group.add(m); shapes.push(m);
    }

    var ray = new THREE.Raycaster();
    var ndc = new THREE.Vector2(0,0);
    var pointer = { x:0, y:0 };
    var dragging = false, lastX = 0, lastY = 0, velX = 0, velY = 0, rotX = 0, rotY = 0, moved = 0;
    var hovered = null;

    function resize(){
      var r = root.getBoundingClientRect();
      var w = Math.max(1, r.width), h = Math.max(1, r.height);
      renderer.setSize(w, h, false);
      camera.aspect = w / h; camera.updateProjectionMatrix();
    }
    resize();
    if (window.ResizeObserver) { new ResizeObserver(resize).observe(root); } else { window.addEventListener('resize', resize); }

    function onMove(e){
      var r = root.getBoundingClientRect();
      pointer.x = ((e.clientX - r.left)/r.width)*2 - 1;
      pointer.y = -(((e.clientY - r.top)/r.height)*2 - 1);
      ndc.x = pointer.x; ndc.y = pointer.y;
      if (dragging){ velY += (e.clientX - lastX)*0.006; velX += (e.clientY - lastY)*0.006; moved += Math.abs(e.clientX-lastX)+Math.abs(e.clientY-lastY); lastX = e.clientX; lastY = e.clientY; }
    }
    function onDown(e){
      if (e.target.closest('a,button')) return;
      dragging = true; moved = 0; lastX = e.clientX; lastY = e.clientY;
      root.classList.add('evc-webgl-grabbing');
      if (root.setPointerCapture) { try { root.setPointerCapture(e.pointerId); } catch(_){} }
    }
    function onUp(e){
      if (e.target.closest('a,button')) return;
      if (dragging && moved < 7) burst();
      dragging = false; root.classList.remove('evc-webgl-grabbing');
    }
    root.addEventListener('pointermove', onMove);
    root.addEventListener('pointerdown', onDown);
    root.addEventListener('pointerup', onUp);
    root.addEventListener('pointerleave', function(){ dragging = false; root.classList.remove('evc-webgl-grabbing'); });

    function burst(){
      for (var i = 0; i < shapes.length; i++){
        var u = shapes[i].userData;
        var dir = u.base.clone();
        if (dir.lengthSq() < 0.001) dir.set(Math.random()-0.5, Math.random()-0.5, Math.random()-0.5);
        dir.normalize().multiplyScalar(2.4 + Math.random()*1.8);
        u.offset.add(dir);
        u.targetScale = u.baseScale * 1.5;
        (function(uu){ setTimeout(function(){ uu.targetScale = uu.baseScale; }, 240); })(u);
      }
      cursorLight.intensity = 3.0;
    }

    var running = true, raf = 0, t0 = performance.now();
    function schedule(){ if (!raf) raf = requestAnimationFrame(tick); }
    function stop(){ if (raf){ cancelAnimationFrame(raf); raf = 0; } }

    function tick(){
      raf = 0;
      if (!running || reduced) return;
      frame();
      schedule();
    }

    function frame(){
      var t = (performance.now() - t0) * 0.001;
      ray.setFromCamera(ndc, camera);
      var hit = ray.intersectObjects(shapes, false)[0];
      var nh = hit ? hit.object : null;
      if (nh !== hovered){
        if (hovered) hovered.userData.targetScale = hovered.userData.baseScale;
        hovered = nh;
        if (hovered) hovered.userData.targetScale = hovered.userData.baseScale * 1.6;
        root.style.cursor = hovered ? 'pointer' : '';
      }
      if (!dragging){ velY *= 0.94; velX *= 0.94; rotY += 0.0016; }
      rotY += velY; rotX += velX;
      rotX = Math.max(-0.6, Math.min(0.6, rotX));
      group.rotation.y += (rotY + pointer.x*0.35 - group.rotation.y) * 0.08;
      group.rotation.x += (rotX - pointer.y*0.28 - group.rotation.x) * 0.08;
      cursorLight.position.set(pointer.x*11, pointer.y*8, 10);
      cursorLight.intensity += (0.95 - cursorLight.intensity) * 0.06;
      for (var i = 0; i < shapes.length; i++){
        var m = shapes[i], u = m.userData;
        m.rotation.x += u.spin.x; m.rotation.y += u.spin.y; m.rotation.z += u.spin.z;
        u.offset.multiplyScalar(0.90);
        var bob = Math.sin(t*0.8 + u.phase) * 0.25;
        m.position.set(u.base.x + u.offset.x, u.base.y + u.offset.y + bob, u.base.z + u.offset.z);
        m.scale.setScalar(m.scale.x + (u.targetScale - m.scale.x) * 0.12);
        m.material.emissive.copy(m.material.color).multiplyScalar(m === hovered ? 0.5 : 0.14);
      }
      renderer.render(scene, camera);
    }

    var io = new IntersectionObserver(function(en){
      en.forEach(function(e){ running = e.isIntersecting; if (running && !reduced) schedule(); else stop(); });
    }, { threshold: 0.01 });
    io.observe(root);
    document.addEventListener('visibilitychange', function(){
      if (document.hidden){ running = false; stop(); } else if (!reduced){ running = true; schedule(); }
    });

    root.classList.add('evc-webgl-live');
    if (reduced){ resize(); frame(); } else { schedule(); }
  }
})();`;

// ---------- section normalizer ----------
// Live rows and published snapshots both flow through here on read, so a v1
// page renders under v2 rules without anyone rewriting a JSONB column — which
// is the one migration that could take every live site down at once.
// Idempotent by construction: it only fills a v2 key when it is absent.
//
// event_pages.snapshot_version marks what has already been written in the new
// shape (buildSnapshot stamps 2). When no NULLs remain, this function can go.
export function normalizeSection(section) {
  if (!section || section.__v === 2) return section;
  const content  = parseMaybeJson(section.content)  || {};
  const settings = parseMaybeJson(section.settings) || {};
  let c = content, st = settings, touched = false;
  const editC = () => { if (c === content) { c = { ...content }; touched = true; } return c; };
  const editS = () => { if (st === settings) { st = { ...settings }; touched = true; } return st; };

  // speakers/schedule chose their layout in content; it is a layout knob.
  if (content.layout && !settings.variant) editS().variant = content.layout;
  // hero badge_text became pills[] so a hero can carry the date and the
  // early-bird warning next to the "registration open" chip.
  if (content.badge_text && !content.pills) editC().pills = [{ text: content.badge_text }];
  // footer links were a flat list split 4/4 across two hardcoded columns.
  if (Array.isArray(content.links) && content.links.length && !content.columns) {
    editC().columns = [
      { heading: content.col1_heading || '', links: content.links.slice(0, 4) },
      { heading: content.col2_heading || '', links: content.links.slice(4, 8) },
    ].filter(col => col.links.length);
  }
  return touched ? { ...section, content: c, settings: st, __v: 2 } : section;
}

// ---------- page renderer ----------

export function renderPageHtml(page, event, sections, opts = {}) {
  EDITOR_MODE = !!opts.editorMode;
  // An event that opted out of Arabic never serves Arabic publicly. The editor
  // preview is exempt: an author has to be able to write the translation before
  // switching it on, and nobody but them can see it.
  LANG = opts.lang === 'ar' && (EDITOR_MODE || event.arabic_enabled !== false) ? 'ar' : 'en';
  PREVIEW = !!opts.preview;
  EMBED_ORIGIN = opts.embedOrigin || '';
  // Colours, type roles and the rest of the design tokens, as one generated
  // :root block. A Latin face renders Arabic as tofu, so an Arabic page falls
  // back to an Arabic-capable family — handled per role inside resolveFonts.
  const rootCss = themeVars(event, LANG);
  const fonts   = resolveFonts(event, LANG);

  const rendered = sections.map((rawSection, idx) => {
    // Old rows and old published snapshots are brought up to the current shape
    // here, once, before anything reads them — see normalizeSection.
    const section = normalizeSection(rawSection);
    // Hidden sections are skipped on the public page but shown dimmed in the editor
    if (section.visible === false && !EDITOR_MODE) return { type: section.type, html: '' };

    let inner;
    // Pasted code is a whole page: its stylesheets are scoped to this section so
    // its body/:root/* rules stop restyling the rest of the site (custom-code.js).
    const ccId = String(section.id || `s${idx}`);
    const ccScope = `.evc-cc[data-cc="${ccId.replace(/["\\]/g, '')}"]`;
    if (section.override_html != null) {
      // Pasted code has no fields to translate, so its other-language copy is a
      // whole second document at content.i18n.<lang>.override_html.
      const ovr = LANG !== 'en' ? parseMaybeJson(section.content)?.i18n?.[LANG]?.override_html : null;
      const html = typeof ovr === 'string' && ovr.trim() ? ovr : section.override_html;
      const code = EDITOR_MODE ? annotate(html) : html;
      inner = `<div class="evc-cc" data-cc="${escapeAttr(ccId)}">${scopeStyles(cleanDocument(code), ccScope)}</div>`;
    } else {
      const renderer = SECTION_RENDERERS[section.type];
      if (!renderer) return { type: section.type, html: `<!-- unknown section type: ${escapeHtml(section.type)} -->` };
      const raw = typeof section.content === 'string'
        ? JSON.parse(section.content)
        : (section.content || {});
      // Tenant translations live at content.i18n.<lang>, mirroring the content
      // shape, so they ride along with the wholesale content PATCH, the
      // published snapshot, export/import and revision history for free.
      let content = mergeI18n(raw, LANG);
      // A landing variant for this visitor (landing-variants.js). Only when
      // the server put a visitor context on the event: never in the editor,
      // a preview, for a crawler or for the holdout. The applied id is noted
      // on the context so the server can record the exposure.
      const vctx = !EDITOR_MODE && !PREVIEW && event.visitor_ctx;
      if (vctx && !vctx.holdout && Array.isArray(raw.variants) && raw.variants.length) {
        const v = matchVariant(raw.variants, vctx, LANG);
        if (v) { content = applyVariant(content, v, editableFields(SECTIONS[section.type])); (vctx.applied ||= []).push(v.id); }
      }
      // The layout picker moved from content.layout to settings.variant so it
      // sits with the other layout knobs; renderers still read content.layout,
      // which keeps them free of the settings object.
      const st = parseMaybeJson(section.settings) || {};
      inner = renderer(st.variant ? { ...content, layout: st.variant } : content, event);
    }

    const sectionCss = section.override_css
      ? `<style>${section.override_html != null ? scopeCss(section.override_css, ccScope) : section.override_css}</style>` : '';
    const sectionJs  = section.override_js  ? `<script>${section.override_js}</script>` : '';
    return { type: section.type, html: `${sectionCss}${wrapSectionShell(section, inner)}${sectionJs}` };
  });

  // ── Layout assembly ──────────────────────────────────────────────
  // Default: a flat vertical stack (classic/aurora/vivid and every legacy
  // page). If the page contains a `cover` section, switch to the split
  // layout: the cover becomes a sticky full-height pane and every other
  // section flows in a scrolling column beside it. This branch is inert
  // unless a cover section is present, so existing pages are unaffected.
  const coverEntry = rendered.find(r => r.type === 'cover' && r.html);
  let sectionsHtml;
  if (coverEntry) {
    const restHtml = rendered.filter(r => r !== coverEntry).map(r => r.html).join('\n');
    sectionsHtml =
      `<div class="evc-split">` +
        `<aside class="evc-split-cover">${coverEntry.html}</aside>` +
        `<main class="evc-split-main">${restHtml}</main>` +
      `</div>`;
  } else {
    sectionsHtml = rendered.map(r => r.html).join('\n');
  }

  const activeSections = EDITOR_MODE ? sections : sections.filter(s => s.visible !== false);
  // A hero can carry the clock inline (content.countdown), and COUNTDOWN_SCRIPT
  // drives anything with [data-starts-at], so both cases want the same script.
  const needsCountdown = !!event.starts_at && activeSections.some(s =>
    !s.override_html && (s.type === 'countdown'
      || (s.type === 'hero' && (parseMaybeJson(s.content) || {}).countdown)));
  const needsSchedule  = activeSections.some(s => s.type === 'schedule_agenda' && !s.override_html);
  const needsDetail    = activeSections.some(s => (s.type === 'speakers' || s.type === 'schedule_agenda') && !s.override_html);
  const needsFaq       = activeSections.some(s => s.type === 'faq_accordion' && !s.override_html);
  const needsWebgl     = activeSections.some(s => s.type === 'webgl_hero' && !s.override_html);
  // An Arabic render is RTL by definition; otherwise the event's own setting
  // still governs (an event can be Hebrew, or English-but-RTL).
  const dir = LANG === 'ar' ? 'rtl' : (event.rtl ? 'rtl' : 'ltr');

  // A page with no navbar section would otherwise have nowhere to switch
  // language from, so it gets a floating pill instead.
  const hasNavbar = rendered.some(r => (r.type === 'navbar' || r.type === 'header') && r.html);
  const floatingToggle = hasNavbar ? '' : langToggleHtml(event).replace('class="evc-lang-toggle"', 'class="evc-lang-toggle evc-lang-float"');

  // SEO — page-level overrides fall back to event-level values
  const metaTitle       = page.meta_title       || `${page.title} — ${event.title}`;
  const metaDescription = page.meta_description || event.description || '';
  const ogImage         = page.og_image_url     || event.logo_url    || '';

  // One request covering display + body + mono, each with its own weights.
  const googleFontsUrl = googleFontsHref([fonts.body, fonts.display, fonts.mono]);

  const html = `<!DOCTYPE html>
<html lang="${escapeAttr(LANG === 'ar' ? 'ar' : (event.locale || 'en'))}" dir="${dir}">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${escapeHtml(metaTitle)}</title>
${metaDescription ? `<meta name="description" content="${escapeAttr(metaDescription)}" />` : ''}
<meta property="og:title"       content="${escapeAttr(metaTitle)}" />
${metaDescription ? `<meta property="og:description" content="${escapeAttr(metaDescription)}" />` : ''}
${ogImage         ? `<meta property="og:image"       content="${escapeAttr(ogImage)}" />` : ''}
<meta property="og:type" content="website" />
<meta name="twitter:card" content="summary_large_image" />
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
${googleFontsUrl ? `<link href="${escapeAttr(googleFontsUrl)}" rel="stylesheet" />` : ''}
<style>${rootCss}${BASE_CSS}${SETTINGS_CSS}${KNOB_CSS}</style>
</head>
<body>
${floatingToggle}
${sectionsHtml}
<script>${NAVBAR_SCRIPT}</script>
${needsCountdown ? `<script>${COUNTDOWN_SCRIPT}</script>` : ''}
${needsSchedule  ? `<script>${SCHEDULE_SCRIPT}</script>`  : ''}
${needsDetail    ? `<script>${DETAIL_MODAL_SCRIPT}</script>` : ''}
${needsFaq       ? `<script>${FAQ_SCRIPT}</script>`       : ''}
${needsWebgl     ? `<script>${WEBGL_HERO_SCRIPT}</script>` : ''}
<script>${ANIMATION_SCRIPT}</script>
${EDITOR_MODE ? `<script>${EDITOR_BRIDGE_SCRIPT}</script>` : ''}
</body>
</html>`;
  EDITOR_MODE = false;
  LANG = 'en';
  PREVIEW = false;
  EMBED_ORIGIN = '';
  return html;
}

// Load the live program (visible tracks, sessions with speaker names +
// handouts, and speakers) for a data-bound render. Attach the result to
// `event.program` before calling renderPage/renderPageHtml so the Speakers
// and Schedule sections render from it. Returns empty arrays on any error so a
// page never goes dark because of the program tables.
export async function loadProgramData(pool, eventId) {
  try {
    const [tracks, sessions, speakers] = await Promise.all([
      pool.query(`SELECT id, name, color_hex, i18n FROM tracks WHERE event_id = $1 AND hidden = false ORDER BY sort_order, created_at`, [eventId]),
      pool.query(
        `SELECT s.id, s.track_id, s.title, s.description, s.starts_at, s.ends_at, s.room, s.i18n,
           COALESCE((SELECT string_agg(spk.full_name, ', ' ORDER BY ss.sort_order)
                     FROM session_speakers ss JOIN speakers spk ON spk.id = ss.speaker_id
                     WHERE ss.session_id = s.id AND spk.hidden = false), '') AS speaker_names,
           -- The names are joined in SQL, so the translated join has to be built
           -- here too. One column per language; LANGS is en + ar.
           -- ponytail: add a column if a third language ever lands.
           COALESCE((SELECT string_agg(COALESCE(spk.i18n->'ar'->>'full_name', spk.full_name), '، ' ORDER BY ss.sort_order)
                     FROM session_speakers ss JOIN speakers spk ON spk.id = ss.speaker_id
                     WHERE ss.session_id = s.id AND spk.hidden = false), '') AS speaker_names_ar,
           COALESCE((SELECT jsonb_agg(jsonb_build_object('file_name', file_name, 'file_url', file_url) ORDER BY sort_order)
                     FROM session_handouts WHERE session_id = s.id), '[]'::jsonb) AS handouts
         FROM sessions s WHERE s.event_id = $1 AND s.hidden = false
         ORDER BY s.sort_order, s.starts_at NULLS LAST, s.created_at`, [eventId]),
      pool.query(`SELECT id, full_name, title, organization, bio, photo_url, tag, i18n FROM speakers WHERE event_id = $1 AND hidden = false ORDER BY sort_order, created_at`, [eventId]),
    ]);
    return { tracks: tracks.rows, sessions: sessions.rows, speakers: speakers.rows };
  } catch (e) {
    return { tracks: [], sessions: [], speakers: [] };
  }
}

// Mirrors loadProgramData: attach to `event.exhibit` before rendering so the
// Exhibit packages section can bind live. Returns an empty list on any error --
// the landing page must never go dark because the booth tables misbehaved.
export async function loadExhibitData(pool, eventId) {
  try {
    const { rows } = await pool.query(
      `SELECT ep.id, ep.price, ep.currency, ep.quantity_limit, ep.sales_mode,
              p.name, p.kind, p.description,
              (SELECT count(*) FROM exhibitor_packages xp
                 LEFT JOIN orders o ON o.id = xp.order_id
                WHERE xp.event_package_id = ep.id AND xp.status <> 'cancelled'
                  AND (xp.acquisition <> 'paid' OR o.status = 'paid'
                       OR (o.status = 'pending' AND o.hold_expires_at > now()))) AS taken,
              (SELECT count(*) FROM event_booth_units u
                WHERE u.event_package_id = ep.id AND u.status = 'available') AS free_units,
              EXISTS(SELECT 1 FROM package_entitlements e
                      WHERE e.package_id = p.id AND e.kind = 'booth_space') AS has_booth,
              COALESCE((SELECT jsonb_agg(jsonb_build_object('kind', e.kind, 'quantity', e.quantity, 'config', e.config)
                        ORDER BY e.sort_order) FROM package_entitlements e WHERE e.package_id = p.id), '[]'::jsonb) AS ents
       FROM event_packages ep
       JOIN exhibit_packages p ON p.id = ep.package_id
       WHERE ep.event_id = $1 AND ep.visible = true AND ep.disabled = false
         AND (ep.sales_start IS NULL OR ep.sales_start <= now())
         AND (ep.sales_end IS NULL OR ep.sales_end > now())
       ORDER BY ep.sort_order, p.name`, [eventId]);

    const packages = rows.map(r => {
      const taken = Number(r.taken);
      const limited = r.quantity_limit != null;
      // A booth package with no free units is sold out even without a limit --
      // otherwise the landing page advertises floor space that doesn't exist.
      const soldOut = (limited && taken >= r.quantity_limit)
        || (r.has_booth && Number(r.free_units) === 0);
      return {
        id: r.id, name: r.name, kind: r.kind, description: r.description,
        price: r.price, currency: r.currency,
        sold_out: soldOut,
        remaining: limited ? Math.max(0, r.quantity_limit - taken) : null,
        includes: (r.ents || []).map(e => ({ label: entitlementLabel(e) })).filter(x => x.label),
      };
    });
    return { packages };
  } catch (e) {
    return { packages: [] };
  }
}

function entitlementLabel(e) {
  const n = Number(e.quantity) || 1;
  const c = e.config || {};
  switch (e.kind) {
    case 'booth_space':     return c.width_cm ? `${c.width_cm / 100}\u00d7${c.height_cm / 100}m of floor space` : 'Floor space';
    case 'staff_badges':    return `${n} staff badge${n > 1 ? 's' : ''}`;
    case 'logo_placement':  return 'Logo placement';
    case 'session_slot':    return `${n} speaking slot${n > 1 ? 's' : ''}`;
    case 'attendee_passes': return `${n} attendee pass${n > 1 ? 'es' : ''}`;
    case 'lead_retrieval':  return `${n} lead-retrieval licence${n > 1 ? 's' : ''}`;
    case 'ad_placement':    return 'Advertising placement';
    case 'bag_insert':      return `${n} bag insert${n > 1 ? 's' : ''}`;
    case 'steering_boost':  return `${n * (Number(c.visits) || 0)} suggested visits from interested attendees`;
    default: return null;
  }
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

  // Draft/Publish: the public site renders from the immutable snapshot
  // written at publish time. The normalized rows are the working draft.
  // Pages without a snapshot (pre-migration, or never published) fall
  // back to live rows so nothing goes dark.
  const snap = parseMaybeJson(pageRow.published_snapshot);
  if (snap && Array.isArray(snap.sections)) {
    const page = { ...pageRow, ...(snap.page || {}), id: pageRow.id };
    return { page, sections: snap.sections };
  }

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

// Seed a brand-new event's CMS pages from a named site template.
//
// The actual per-template recipes live in ./templates/site-templates.js. This
// wrapper is kept as the stable entry point (routes import it from here) and
// simply delegates to the chosen template's seeder. `templateKey` defaults to
// 'classic', so any existing caller that omits it gets the original behaviour
// unchanged.
export async function seedDefaultTemplate(client, eventId, templateKey = DEFAULT_TEMPLATE_KEY) {
  const template = getTemplate(templateKey);
  await template.seed(client, eventId);
  return template.key;
}
