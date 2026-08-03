// section-renderer.js
// Server-side renderer for the structured event landing page system.
// Exports: renderPage, renderPageHtml, loadPage, hasSectionPages, seedDefaultTemplate

import { getTemplate, DEFAULT_TEMPLATE_KEY } from './templates/site-templates.js';
import { t, fontFor, localeFor, mergeI18n } from './i18n.js';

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
  const cta = content.cta_button_label
    ? `<a href="${escapeAttr(content.cta_button_url || '/register')}" class="evc-btn evc-btn-primary evc-nav-cta">${escapeHtml(T(content.cta_button_label))}</a>`
    : '';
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
  const badge = content.badge_text
    ? `<span class="evc-hero-badge"${ef('badge_text')}>${escapeHtml(content.badge_text)}</span>` : '';
  const meta = [];
  if (event.starts_at) {
    const d = new Date(event.starts_at);
    meta.push(`<span class="evc-hero-meta-item">📅 ${d.toLocaleDateString(localeFor(LANG),{month:'long',day:'numeric',year:'numeric'})}</span>`);
  }
  if (event.venue_city) meta.push(`<span class="evc-hero-meta-item">📍 ${escapeHtml([event.venue_name, event.venue_city].filter(Boolean).join(', '))}</span>`);
  const cta1 = content.cta_label
    ? `<a href="${escapeAttr(content.cta_url || '/register')}" class="evc-btn evc-btn-primary evc-btn-lg"><span${ef('cta_label')}>${escapeHtml(content.cta_label)}</span></a>` : '';
  const cta2 = content.cta2_label
    ? `<a href="${escapeAttr(content.cta2_url || '#about')}" class="evc-btn evc-btn-ghost evc-btn-lg"><span${ef('cta2_label')}>${escapeHtml(content.cta2_label)}</span></a>` : '';
  return `<section class="evc-hero${hasVideo ? ' evc-hero--video' : ''}"${bgStyle} aria-label="Hero">
  ${videoHtml}
  <div class="evc-hero-overlay"></div>
  <div class="evc-hero-content">
    ${badge}
    <h1 class="evc-hero-title"${ef('title')}>${escapeHtml(content.title || event.title)}</h1>
    ${content.subtitle ? `<p class="evc-hero-subtitle"${ef('subtitle')}>${escapeHtml(content.subtitle)}</p>` : ''}
    ${meta.length ? `<div class="evc-hero-meta">${meta.join('')}</div>` : ''}
    ${cta1 || cta2 ? `<div class="evc-hero-ctas">${cta1}${cta2}</div>` : ''}
  </div>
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
  let visual = `<div class="evc-about-blob" aria-hidden="true"></div>`;
  if (content.visual_style === 'image' && content.background_image_url) {
    visual = `<div class="evc-about-img" style="background-image:url('${escapeAttr(content.background_image_url)}')" role="img" aria-label="${escapeAttr(content.heading || 'About')}"></div>`;
  } else if (content.visual_style === 'video' && content.video_url) {
    visual = `<div class="evc-about-video-wrap"><video autoplay muted loop playsinline><source src="${escapeAttr(content.video_url)}" type="video/mp4"></video></div>`;
  }
  return `<section class="evc-about" id="about">
  <div class="evc-container evc-about-grid">
    <div class="evc-about-text">
      <p class="evc-label"${ef('label')}>${escapeHtml(T(content.label || 'About the Event'))}</p>
      <h2${ef('heading')}>${escapeHtml(T(content.heading || 'Why Attend?'))}</h2>
      <p class="evc-about-desc"${ef('description')}>${escapeHtml(content.description || event.description || '')}</p>
      ${highlights ? `<div class="evc-about-highlights">${highlights}</div>` : ''}
    </div>
    <div class="evc-about-visual">${visual}</div>
  </div>
</section>`;
}

function renderCountdown(content, event) {
  const startsAt = event.starts_at ? new Date(event.starts_at).toISOString() : null;
  if (!startsAt) return '';
  const id = `evc-cd-${Math.random().toString(36).slice(2,8)}`;
  return `<section class="evc-countdown" id="${id}" data-starts-at="${escapeAttr(startsAt)}" data-live-label="${escapeAttr(T(content.live_label || 'The event is live!'))}">
  <div class="evc-container evc-countdown-inner">
    <p class="evc-countdown-label"${ef('label')}>${escapeHtml(T(content.label || 'Event starts in'))}</p>
    <div class="evc-countdown-units">
      <div class="evc-cd-unit"><span class="evc-cd-val" data-unit="days">--</span><span class="evc-cd-lbl">${escapeHtml(T('Days'))}</span></div>
      <span class="evc-cd-sep">:</span>
      <div class="evc-cd-unit"><span class="evc-cd-val" data-unit="hours">--</span><span class="evc-cd-lbl">${escapeHtml(T('Hours'))}</span></div>
      <span class="evc-cd-sep">:</span>
      <div class="evc-cd-unit"><span class="evc-cd-val" data-unit="minutes">--</span><span class="evc-cd-lbl">${escapeHtml(T('Minutes'))}</span></div>
      <span class="evc-cd-sep">:</span>
      <div class="evc-cd-unit"><span class="evc-cd-val" data-unit="seconds">--</span><span class="evc-cd-lbl">${escapeHtml(T('Seconds'))}</span></div>
    </div>
  </div>
</section>`;
}

// Four categorically different speaker layouts share one data pipeline, one
// detail modal and one animation config: every item keeps the
// .evc-speaker-card class, which is what ANIMATION_SCRIPT's `item` group
// already targets, so entrance animations work on all four for free.
const SPEAKER_LAYOUTS = ['grid', 'spotlight', 'mosaic', 'roster'];

function speakerPhoto(p, cls) {
  return p.photo_url
    ? `<img src="${escapeAttr(p.photo_url)}" alt="${escapeAttr(p.name || '')}" class="${cls}" loading="lazy" />`
    : `<div class="${cls} evc-speaker-placeholder" aria-hidden="true"></div>`;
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
    ? (((event && event.program && event.program.speakers) || []).map(sp => ({
        name: sp.full_name, title: sp.title, company: sp.organization, bio: sp.bio, photo_url: sp.photo_url, _live: true })))
    : (content.people || []);
  const layout = SPEAKER_LAYOUTS.includes(content.layout) ? content.layout : 'grid';
  const railId = `evc-rail-${Math.random().toString(36).slice(2, 8)}`;
  const moreLabel = T(content.detail_label || 'View profile');

  const people = peopleData.map((p, pi) => {
    const F = (k) => (live ? '' : ef(`people.${pi}.${k}`));
    // Only worth a modal when it holds something the card doesn't already show.
    const hasDetail = !!(p.bio || (p.social_links || []).length);
    const tag = hasDetail ? 'button' : 'div';
    const attrs = hasDetail ? ` type="button" data-evc-detail aria-label="${escapeAttr(`${moreLabel}: ${p.name || ''}`)}"` : '';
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

const SCHEDULE_LAYOUTS = ['tabs', 'timeline', 'board', 'accordion'];

function renderScheduleAgenda(content, event) {
  const live = content.source === 'live';
  let days;
  if (live) {
    const prog = (event && event.program) || {};
    const tracks = prog.tracks || [];
    const sessions = prog.sessions || [];
    const mapS = (s) => ({
      time: [fmtTime(s.starts_at, event), fmtTime(s.ends_at, event)].filter(Boolean).join('–'),
      track: s.room || '',
      title: s.title || '',
      speaker: s.speaker_names || '',
      description: s.description || '',
      handouts: s.handouts || [],
    });
    if (tracks.length) {
      days = tracks.map(t => ({ label: t.name, sessions: sessions.filter(s => s.track_id === t.id).map(mapS) }));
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
          const attrs = hasDetail ? ` type="button" data-evc-detail` : '';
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
  const tiers = (content.tiers || []).map((tier, ti) => `
    <div class="evc-sponsor-tier">
      <p class="evc-sponsor-tier-name"${ef(`tiers.${ti}.tier_name`)}>${escapeHtml(tier.tier_name || '')}</p>
      <div class="evc-sponsor-logos">
        ${(tier.logos||[]).map(l=>`
          <a href="${escapeAttr(l.link_url||'#')}" class="evc-sponsor-logo-wrap" target="_blank" rel="noopener noreferrer">
            <img src="${escapeAttr(l.logo_url)}" alt="${escapeAttr(l.name)}" loading="lazy" />
          </a>`).join('')}
      </div>
    </div>`).join('');
  return `<section class="evc-sponsors" id="sponsors">
  <div class="evc-container">
    <p class="evc-label"${ef('label')}>${escapeHtml(T(content.label || 'Supported By'))}</p>
    <h2${ef('heading')}>${escapeHtml(T(content.heading || 'Our Sponsors'))}</h2>
    ${tiers}
  </div>
</section>`;
}

function renderTestimonials(content) {
  const items = (content.items || []).map((t, tmi) => `
    <div class="evc-testimonial-card">
      <div class="evc-testimonial-stars">${'★'.repeat(Math.min(5, t.rating||5))}</div>
      <blockquote class="evc-testimonial-quote"${ef(`items.${tmi}.quote`)}>${escapeHtml(t.quote || '')}</blockquote>
      <div class="evc-testimonial-author">
        ${t.photo_url ? `<img src="${escapeAttr(t.photo_url)}" alt="${escapeAttr(t.name)}" class="evc-testimonial-avatar" loading="lazy" />` : ''}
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
      ${t.featured ? `<div class="evc-ticket-badge">${escapeHtml(T('Most Popular'))}</div>` : ''}
      <h3 class="evc-ticket-name"${ef(`tiers.${ti}.name`)}>${escapeHtml(t.name || '')}</h3>
      <div class="evc-ticket-price">
        ${t.price ? `<span class="evc-ticket-amount">${escapeHtml(t.currency||'$')}${escapeHtml(t.price)}</span>` : `<span class="evc-ticket-amount">${escapeHtml(T('Free'))}</span>`}
        ${t.period ? `<span class="evc-ticket-period">/ ${escapeHtml(t.period)}</span>` : ''}
      </div>
      ${t.description ? `<p class="evc-ticket-desc"${ef(`tiers.${ti}.description`)}>${escapeHtml(t.description)}</p>` : ''}
      <ul class="evc-ticket-features">
        ${(t.features||[]).map(f=>`<li class="evc-ticket-feature"><span class="evc-tick">✓</span>${escapeHtml(T(f))}</li>`).join('')}
      </ul>
      <a href="${escapeAttr(t.cta_url || '/register')}" class="evc-btn ${t.featured ? 'evc-btn-primary' : 'evc-btn-outline'} evc-ticket-cta">${escapeHtml(T(t.cta_label || 'Get Ticket'))}</a>
    </div>`).join('');
  return `<section class="evc-pricing" id="tickets">
  <div class="evc-container">
    <p class="evc-label"${ef('label')}>${escapeHtml(T(content.label || 'Registration'))}</p>
    <h2${ef('heading')}>${escapeHtml(T(content.heading || 'Tickets & Pricing'))}</h2>
    ${content.subtitle ? `<p class="evc-pricing-sub"${ef('subtitle')}>${escapeHtml(content.subtitle)}</p>` : ''}
    <div class="evc-pricing-grid">${tiers}</div>
  </div>
</section>`;
}

function renderVenueLocation(content, event) {
  const name = event.venue_name || content.venue_name || '';
  const city = event.venue_city || content.venue_city || '';
  const address = event.venue_address || content.venue_address || '';
  const amenities = (content.amenities || []).map(a => `
    <div class="evc-amenity">
      <span class="evc-amenity-icon">${escapeHtml(a.icon||'✓')}</span>
      <span>${escapeHtml(a.text||'')}</span>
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
      <iframe
        src="${escapeAttr(mapSrc)}"
        title="Event venue map"
        width="100%" height="420"
        style="border:0;border-radius:12px;"
        allowfullscreen loading="lazy"
        referrerpolicy="no-referrer-when-downgrade">
      </iframe>
    </div>
  </div>
</section>`;
}

function renderFaqAccordion(content) {
  const faqs = (content.faqs || []).map((faq, i) => `
    <div class="evc-faq-item">
      <button class="evc-faq-q" type="button" aria-expanded="false" aria-controls="evc-faq-a-${i}">
        <span${ef(`faqs.${i}.question`)}>${escapeHtml(faq.question || '')}</span>
        <span class="evc-faq-icon" aria-hidden="true">+</span>
      </button>
      <div class="evc-faq-a" id="evc-faq-a-${i}" hidden>
        <p${ef(`faqs.${i}.answer`)}>${escapeHtml(faq.answer || '')}</p>
      </div>
    </div>`).join('');
  return `<section class="evc-faq" id="faq">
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
  return `<section class="evc-reg-cta" id="register-cta">
  <div class="evc-reg-cta-bg" aria-hidden="true"></div>
  <div class="evc-container evc-reg-cta-inner">
    <h2${ef('heading')}>${escapeHtml(T(content.heading || 'Secure Your Spot'))}</h2>
    <p class="evc-reg-cta-sub"${ef('subtitle')}>${escapeHtml(T(content.subtitle || 'Limited seats available — register now.'))}</p>
    <a href="${escapeAttr(content.cta_url || '/register')}" class="evc-btn evc-btn-primary evc-btn-lg"><span${ef('cta_label')}>${escapeHtml(T(content.cta_label || 'Register Now'))}</span></a>
    <div class="evc-trust-signals">
      ${signals.map(s=>`<span class="evc-trust-signal"><span class="evc-tick">✓</span>${escapeHtml(T(s))}</span>`).join('')}
    </div>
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
    <iframe class="evc-reg-frame" src="/register?embed=1&amp;lang=${LANG}" title="${escapeAttr(T("Registration form"))}"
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
    <iframe class="evc-reg-frame" src="/exhibit?embed=1&amp;lang=${LANG}" title="${escapeAttr(T("Exhibitor application"))}"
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
    <iframe class="evc-reg-frame" src="/floorplan?embed=1&amp;lang=${LANG}" title="${escapeAttr(T("Floor plan"))}"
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
    <iframe class="evc-reg-frame" src="/seating?embed=1&amp;lang=${LANG}" title="${escapeAttr(T("Seating plan"))}"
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
    <iframe class="evc-reg-frame" src="/meetings?embed=1&amp;lang=${LANG}" title="${escapeAttr(T('Meetings'))}"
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
    <iframe class="evc-reg-frame" src="/agenda?embed=1&amp;lang=${LANG}" title="${escapeAttr(T('My agenda'))}"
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
    <iframe class="evc-reg-frame" src="/survey/${escapeAttr(content.survey_id)}?embed=1&amp;lang=${LANG}"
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
  return `<section class="evc-section evc-reg-form-section" id="${id}">
  <div class="evc-container evc-reg-form-inner">
    ${heading}
    <iframe class="evc-reg-frame" src="/explore?embed=1&amp;lang=${LANG}" title="${escapeAttr(T("3D compound explorer"))}"
            loading="lazy"
            style="width:100%;border:0;display:block;height:640px;"></iframe>
  </div>
</section>`;
}

function renderFooter(content, event) {
  const logo = event.logo_url
    ? `<img src="${escapeAttr(event.logo_url)}" alt="${escapeAttr(event.title)}" class="evc-footer-logo" />`
    : `<span class="evc-footer-logo-text">${escapeHtml(event.title)}</span>`;
  const links = (content.links || []);
  const col1 = links.slice(0, 4).map(l=>`<a href="${escapeAttr(l.url)}">${escapeHtml(T(l.label))}</a>`).join('');
  const col2 = links.slice(4, 8).map(l=>`<a href="${escapeAttr(l.url)}">${escapeHtml(T(l.label))}</a>`).join('');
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
    ${col1 ? `<div class="evc-footer-col"><h4${ef('col1_heading')}>${escapeHtml(T(content.col1_heading||'Event'))}</h4>${col1}</div>` : ''}
    ${col2 ? `<div class="evc-footer-col"><h4${ef('col2_heading')}>${escapeHtml(T(content.col2_heading||'Info'))}</h4>${col2}</div>` : ''}
  </div>
  <div class="evc-footer-bottom">
    <div class="evc-container evc-footer-bottom-inner">
      <span>&copy; ${new Date().getFullYear()} ${escapeHtml(T(event.title||'Event'))}. ${escapeHtml(T('All rights reserved.'))}</span>
      <span class="evc-powered"><a href="https://evenclo.com" target="_blank" rel="noopener noreferrer">${escapeHtml(T('Powered by evenclo'))}</a></span>
    </div>
  </div>
</footer>`;
}

function renderStats(content) {
  const stats = (content.stats || []).map((s, si) => `
    <div class="evc-stat">
      <span class="evc-stat-value"${ef(`stats.${si}.value`)}>${escapeHtml(s.value || '')}</span>
      <span class="evc-stat-label"${ef(`stats.${si}.label`)}>${escapeHtml(s.label || '')}</span>
    </div>`).join('');
  return `<section class="evc-stats" id="stats">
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
  return `<div class="${classes.join(' ')}"${styleAttr}${animsAttr}${editorAttrs}>${overlay}${inner}</div>`;
}

const SETTINGS_CSS = `
/* ── Page Editor v2 section shell ── */
.evc-sec-wrap { position: relative; }
.evc-sw-overlay { position: absolute; inset: 0; pointer-events: none; z-index: 0; }
.evc-sw--layered > *:not(.evc-sw-overlay) { position: relative; z-index: 1; }
.evc-sw--bg > section, .evc-sw--bg > footer, .evc-sw--bg > header { background: transparent !important; }
.evc-sw--pad > section, .evc-sw--pad > footer { padding-top: var(--sw-pt) !important; padding-bottom: var(--sw-pb) !important; }
.evc-sec-wrap .evc-container { max-width: var(--sw-maxw, 1140px); }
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

// IntersectionObserver-driven, per-element entrance animations.
// Config lives in each wrapper's data-evc-anims JSON:
//   { heading:{preset,duration,delay}, text:{...}, image:{...}, button:{...}, item:{...,stagger} }
const ANIMATION_SCRIPT = `
(function(){
  if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  var GROUPS = {
    item: '.evc-speaker-card,.evc-testimonial-card,.evc-ticket-card,.evc-gallery-item,.evc-faq-item,.evc-session,.evc-sponsor-tier,.evc-about-highlight,.evc-stat,.evc-cd-unit,.evc-amenity',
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
    '[data-evc-field][contenteditable] { box-shadow: 0 0 0 2px #ffa345; outline: none; min-width: 1ch; }\\n';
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
    var field = e.target.closest('[data-evc-field]');
    var wrap = e.target.closest('.evc-sec-wrap');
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

const SECTION_RENDERERS = {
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
  exhibit_apply:      renderExhibitApply,
  real_estate_explorer: renderRealEstateExplorer,
  floor_plan:         renderFloorPlan,
  seating_plan:       renderSeatingPlan,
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
  workshops_services: (c) => renderPricingTickets({...c, heading: c.heading||'Workshops', tiers:(c.workshops||[]).map(w=>({name:w.title,description:w.description,cta_label:w.cta_label,cta_url:w.cta_url,features:[w.duration,w.capacity].filter(Boolean)}))}),
};

// ---------- CSS ----------

const BASE_CSS = `
@import url('https://fonts.googleapis.com/css2?family=FONT_PLACEHOLDER:wght@400;500;600;700;800;900&display=swap');

:root {
  --ev-primary:   PRIMARY_PLACEHOLDER;
  --ev-accent:    ACCENT_PLACEHOLDER;
  --ev-bg:        BG_PLACEHOLDER;
  --ev-surface:   SURFACE_PLACEHOLDER;
  --ev-text:      TEXT_PLACEHOLDER;
  /* Derived from --ev-text so both dark and light themes stay legible.
     Dark text=#fff → ~white muted/border (matches the previous hardcoded
     rgba(255,255,255,.55)/.10); light text=dark ink → readable grey. */
  --ev-text-muted: color-mix(in srgb, var(--ev-text) 60%, transparent);
  --ev-border:    color-mix(in srgb, var(--ev-text) 14%, transparent);
  --ev-radius:    12px;
  --ev-radius-lg: 20px;
  --ev-shadow:    0 4px 24px rgba(0,0,0,0.35);
  --ev-font:      'FONT_PLACEHOLDER', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
}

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
  max-width: 1140px;
  margin-inline: auto;
  padding-inline: 24px;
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
  .evc-navbar-menu { display: none; }
  .evc-navbar-actions .evc-nav-cta { display: none; }
  .evc-hamburger { display: flex; }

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

// ---------- page renderer ----------

export function renderPageHtml(page, event, sections, opts = {}) {
  EDITOR_MODE = !!opts.editorMode;
  // An event that opted out of Arabic never serves Arabic publicly. The editor
  // preview is exempt: an author has to be able to write the translation before
  // switching it on, and nobody but them can see it.
  LANG = opts.lang === 'ar' && (EDITOR_MODE || event.arabic_enabled !== false) ? 'ar' : 'en';
  const primaryColor = escapeCss(event.primary_color, '#6c47ff');
  const accentColor  = escapeCss(event.accent_color,  '#ffa345');
  const bgColor      = escapeCss(event.bg_color,      '#0f0a1a');
  const surfaceColor = escapeCss(event.surface_color, '#1a1030');
  const textColor    = escapeCss(event.text_color,    '#ffffff');
  // A Latin face renders Arabic as tofu, so an Arabic page falls back to Cairo
  // unless the tenant already picked an Arabic-capable family.
  const fontFamily   = escapeCssFont(fontFor(LANG, event.font_family), 'Inter');
  // Sanitise font family for Google Fonts URL (replace spaces with +)
  const fontParam    = fontFamily.replace(/ /g, '+');

  const rendered = sections.map(section => {
    // Hidden sections are skipped on the public page but shown dimmed in the editor
    if (section.visible === false && !EDITOR_MODE) return { type: section.type, html: '' };

    let inner;
    if (section.override_html != null) {
      inner = `${section.override_html}`;
    } else {
      const renderer = SECTION_RENDERERS[section.type];
      if (!renderer) return { type: section.type, html: `<!-- unknown section type: ${escapeHtml(section.type)} -->` };
      const raw = typeof section.content === 'string'
        ? JSON.parse(section.content)
        : (section.content || {});
      // Tenant translations live at content.i18n.<lang>, mirroring the content
      // shape, so they ride along with the wholesale content PATCH, the
      // published snapshot, export/import and revision history for free.
      const content = mergeI18n(raw, LANG);
      inner = renderer(content, event);
    }

    const sectionCss = section.override_css ? `<style>${section.override_css}</style>` : '';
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

  const css = BASE_CSS
    .replace(/PRIMARY_PLACEHOLDER/g, primaryColor)
    .replace(/ACCENT_PLACEHOLDER/g,  accentColor)
    .replace(/BG_PLACEHOLDER/g,      bgColor)
    .replace(/SURFACE_PLACEHOLDER/g, surfaceColor)
    .replace(/TEXT_PLACEHOLDER/g,    textColor)
    .replace(/FONT_PLACEHOLDER/g,    fontFamily)
    .replace(/font_param_placeholder/g, fontParam);

  const activeSections = EDITOR_MODE ? sections : sections.filter(s => s.visible !== false);
  const needsCountdown = activeSections.some(s => s.type === 'countdown' && !s.override_html && event.starts_at);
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

  // Google Fonts import
  const googleFontsUrl = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(fontFamily)}:wght@400;500;600;700;800;900&display=swap`;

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
<link href="${escapeAttr(googleFontsUrl)}" rel="stylesheet" />
<style>${css.replace(/FONT_PLACEHOLDER/g, fontFamily)}${SETTINGS_CSS}</style>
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
      pool.query(`SELECT id, name, color_hex FROM tracks WHERE event_id = $1 AND hidden = false ORDER BY sort_order, created_at`, [eventId]),
      pool.query(
        `SELECT s.id, s.track_id, s.title, s.description, s.starts_at, s.ends_at, s.room,
           COALESCE((SELECT string_agg(spk.full_name, ', ' ORDER BY ss.sort_order)
                     FROM session_speakers ss JOIN speakers spk ON spk.id = ss.speaker_id
                     WHERE ss.session_id = s.id AND spk.hidden = false), '') AS speaker_names,
           COALESCE((SELECT jsonb_agg(jsonb_build_object('file_name', file_name, 'file_url', file_url) ORDER BY sort_order)
                     FROM session_handouts WHERE session_id = s.id), '[]'::jsonb) AS handouts
         FROM sessions s WHERE s.event_id = $1 AND s.hidden = false
         ORDER BY s.sort_order, s.starts_at NULLS LAST, s.created_at`, [eventId]),
      pool.query(`SELECT full_name, title, organization, bio, photo_url FROM speakers WHERE event_id = $1 AND hidden = false ORDER BY sort_order, created_at`, [eventId]),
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
