/* evenclo unified navigation — left sidebar edition.
   Injected on page-editor / form-editor / attendees / checkin.
   admin.html has its own sidebar and is skipped here. */
(function () {
  'use strict';
  // The shell is THE navigation everywhere — including admin.html, whose
  // Overview / Email editor panels are addressed via #hash. Analytics lives in
  // reports.html; badge-kiosk.html is still reachable by URL (it drains the
  // print queue) but is off the nav.
  const DASH = '/dashboard/api';
  // The browser's half of lib/deployment.js. This file is served from
  // dashboard.<base>, so the base domain is this host minus its first label —
  // which is what makes staging link to staging instead of sending an
  // organizer back to production mid-session. Falls back to the current host
  // on localhost, where there is no label to strip.
  const BASE_DOMAIN = location.hostname.split('.').slice(1).join('.') || location.host;
  const eventOrigin = (ev) => `${location.protocol}//${ev.slug}.${BASE_DOMAIN}`;
  const params = new URLSearchParams(location.search);
  let eventId = params.get('event');
  let eventObj = null;
  let me = null;

  const SURFACES = [
    { key: 'overview',  label: 'Overview',     href: ev => eventOrigin(ev) + '/admin.html#overview',  roles: ['owner','admin'] },
    { key: 'page',      label: 'Page editor',  href: ev => `/page-editor.html?event=${ev.id}`,                    roles: ['owner','admin'] },
    { key: 'form',      label: 'Form builder', href: ev => `/form-editor.html?event=${ev.id}`,                    roles: ['owner','admin'], group: 'Registration' },
    { key: 'tickets',   label: 'Tickets',      href: ev => `/tickets.html?event=${ev.id}`,                        roles: ['owner','admin','finance','viewer'], group: 'Registration' },
    { key: 'share',     label: 'Share card',   href: ev => `/share-card.html?event=${ev.id}`,                     roles: ['owner','admin'], group: 'Registration' },
    { key: 'attendees',   label: 'Attendees',   href: ev => `/attendees.html?event=${ev.id}`,                      roles: ['owner','admin','finance','viewer'], group: 'Attendee Management' },
    { key: 'invitations', label: 'Invitations', href: ev => `/invitations.html?event=${ev.id}`,                    roles: ['owner','admin'], group: 'Attendee Management' },
    // `career` is the label at a career fair: the same page, the same tables,
    // the word the organizer and their employers actually use there.
    { key: 'exhibits',  label: 'Exhibitors',   career: 'Employers', href: ev => `/exhibits.html?event=${ev.id}`,                       roles: ['owner','admin'] },
    { key: 'sponsors',  label: 'Sponsors',     href: ev => `/sponsors.html?event=${ev.id}`,                       roles: ['owner','admin','finance','viewer'] },
    { key: 'leads',     label: 'Leads',        career: 'Candidates', href: ev => `/leads.html?event=${ev.id}`,                          roles: ['owner','admin','finance','viewer'] },
    { key: 'leaderboard', label: 'Leaderboard', href: ev => `/leaderboard.html?event=${ev.id}`,                   roles: ['owner','admin','viewer'], group: 'Engagement' },
    { key: 'store',       label: 'Rewards',     href: ev => `/store.html?event=${ev.id}`,                          roles: ['owner','admin','viewer'], group: 'Engagement' },
    { key: 'activities',  label: 'Activity queues', href: ev => `/activities.html?event=${ev.id}`,              roles: ['owner','admin','viewer'], group: 'Engagement' },
    { key: 'trivia',      label: 'Trivia',      href: ev => `/trivia.html?event=${ev.id}`,                         roles: ['owner','admin','viewer'], group: 'Engagement' },
    { key: 'photo_hub', label: 'Photo hub',   href: ev => `/photo-hub.html?event=${ev.id}`,                     roles: ['owner','admin'], group: 'Engagement' },
    { key: 'matchmaking', label: 'Matchmaking', href: ev => `/matchmaking.html?event=${ev.id}`,                   roles: ['owner','admin','viewer'], group: 'Networking' },
    { key: 'meetings',    label: 'Meetings',    href: ev => `/meetings.html?event=${ev.id}`,                       roles: ['owner','admin'], group: 'Networking' },
    { key: 'chat',        label: 'Chat',        href: ev => `/chat.html?event=${ev.id}`,                           roles: ['owner','admin'], group: 'Networking' },
    { key: 'program',   label: 'Program',      href: ev => `/program.html?event=${ev.id}`,                        roles: ['owner','admin'] },
    // The only surface `scientific` can reach. That role exists so a congress
    // can hand the abstract call to a professor without handing them refunds.
    { key: 'submissions', label: 'Submissions', href: ev => `/submissions.html?event=${ev.id}`,                   roles: ['owner','admin','scientific'] },
    { key: 'presenter', label: 'Live session', href: ev => `/presenter.html?event=${ev.id}`,                      roles: ['owner','admin','viewer'] },
    // Where things ARE. The venue map is the building; the floor plan is the
    // booths inside a hall; seating is the chairs inside a room. They were three
    // unrelated places to click before this group existed, and the floor plan
    // was only reachable by knowing it was a tab on Exhibits.
    { key: 'venue',       label: 'Venue map',   href: ev => `/venue.html?event=${ev.id}`,                          roles: ['owner','admin'], group: 'Venue' },
    { key: 'floor',       label: 'Floor plan',  href: ev => `/exhibits.html?event=${ev.id}&tab=floor`,             roles: ['owner','admin'], group: 'Venue' },
    { key: 'seating',     label: 'Seating',     href: ev => `/seating.html?event=${ev.id}`,                        roles: ['owner','admin'], group: 'Venue' },
    { key: 'surveys',     label: 'Surveys',     href: ev => `/surveys.html?event=${ev.id}`,                        roles: ['owner','admin','finance','viewer'], group: 'Attendee Management' },
    { key: 'checkin',   label: 'Check-in',     href: ev => `/checkin.html?event=${ev.id}`,                        roles: ['owner','admin','checkin'] },
    { key: 'badges',       label: 'Badges',      href: ev => `/badge-designer.html?event=${ev.id}`,                roles: ['owner','admin'] },
    { key: 'email',     label: 'Email editor', href: ev => eventOrigin(ev) + '/admin.html#email',     roles: ['owner','admin'] },
    { key: 'whatsapp',  label: 'WhatsApp',     href: ev => `/whatsapp.html?event=${ev.id}`,                        roles: ['owner','admin'] },
    { key: 'announcements', label: 'App alerts', href: ev => `/announcements.html?event=${ev.id}`,                 roles: ['owner','admin'] },
    { key: 'app',       label: 'Mobile app',   href: ev => `/app-settings.html?event=${ev.id}`,                    roles: ['owner','admin'] },
    { key: 'reports',   label: 'Reports',      href: ev => `/reports.html?event=${ev.id}`,                        roles: ['owner','admin','finance','viewer'] },
    // `when` hides a surface the event does not use. Only career fairs have
    // hiring outcomes to report (migration 094).
    { key: 'career',    label: 'Career report', href: ev => `/career-report.html?event=${ev.id}`,                 roles: ['owner','admin','finance','viewer'], when: ev => !!ev.career_fair },
    { key: 'team',      label: 'Team',         href: ev => `/team.html?event=${ev.id}`,                           roles: ['owner','admin'] },
    { key: 'webhooks',  label: 'Webhooks',     href: ev => `/webhooks.html?event=${ev.id}`,                       roles: ['owner','admin'] },
    { key: 'meta-ads',  label: 'Meta Ads',     href: ev => `/meta-ads.html?event=${ev.id}`,                       roles: ['owner','admin'] },
    { key: 'real-estate', label: 'Real Estate', href: ev => `/real-estate.html?event=${ev.id}`,                   roles: ['owner','admin'] },
  ];
  function currentKey() {
    const p = location.pathname;
    if (/page-editor\.html/.test(p)) return 'page';
    if (/form-editor\.html/.test(p)) return 'form';
    if (/tickets\.html/.test(p)) return 'tickets';
    if (/share-card\.html/.test(p)) return 'share';
    // The floor plan is a tab on Exhibits, and the Venue group links straight to
    // it. Without this the child would never highlight and the group would never
    // spring open on arrival.
    if (/exhibits\.html/.test(p)) {
      try { if (new URLSearchParams(location.search).get('tab') === 'floor') return 'floor'; } catch (e) {}
      return 'exhibits';
    }
    if (/venue(-legacy)?\.html/.test(p)) return 'venue';
    if (/sponsors\.html/.test(p)) return 'sponsors';
    if (/leads\.html/.test(p)) return 'leads';
    if (/matchmaking\.html/.test(p)) return 'matchmaking';
    if (/meetings\.html/.test(p)) return 'meetings';
    if (/chat\.html/.test(p)) return 'chat';
    if (/leaderboard\.html/.test(p)) return 'leaderboard';
    if (/store\.html/.test(p)) return 'store';
    if (/activities\.html/.test(p)) return 'activities';
    if (/trivia\.html/.test(p)) return 'trivia';
    if (/whatsapp\.html/.test(p)) return 'whatsapp';
    if (/announcements\.html/.test(p)) return 'announcements';
    if (/photo-hub\.html/.test(p)) return 'photo_hub';
    if (/app-settings\.html/.test(p)) return 'app';
    if (/attendees\.html/.test(p)) return 'attendees';
    if (/invitations\.html/.test(p)) return 'invitations';
    if (/program\.html/.test(p)) return 'program';
    if (/submissions\.html/.test(p)) return 'submissions';
    if (/presenter\.html/.test(p)) return 'presenter';
    if (/surveys\.html/.test(p)) return 'surveys';
    if (/seating\.html/.test(p)) return 'seating';
    if (/checkin\.html/.test(p)) return 'checkin';
    if (/badge-designer\.html/.test(p)) return 'badges';
    if (/reports\.html/.test(p)) return 'reports';
    if (/career-report\.html/.test(p)) return 'career';
    if (/team\.html/.test(p)) return 'team';
    if (/webhooks\.html/.test(p)) return 'webhooks';
    if (/meta-ads\.html/.test(p)) return 'meta-ads';
    if (/real-estate\.html/.test(p)) return 'real-estate';
    if (/admin\.html/.test(p)) {
      if (location.hash === '#email') return 'email';
      return 'overview';
    }
    return null;
  }

  const css = document.createElement('style');
  css.textContent = `
    body.evenshell-on { padding-inline-start: 214px; }
    /* The rail is the darkest thing on screen — near-black with a purple cast,
       not the brand purple itself. A saturated 190px block beside a white table
       is what made this look like an admin panel rather than a product. */
    #evenshell { position: fixed; top: 0; bottom: 0; inset-inline-start: 0; width: 214px; z-index: 500;
      display: flex; flex-direction: column; gap: 2px; padding: 14px 10px 10px; box-sizing: border-box;
      background: #14101B; border-inline-end: 1px solid rgba(241,237,243,.07);
      font: 400 12.5px/1.2 'IBM Plex Sans Arabic', -apple-system, 'Segoe UI', Roboto, sans-serif; }
    #evenshell a, #evenshell button { color: rgba(241,237,243,.62); text-decoration: none;
      display: flex; align-items: center; height: 32px; padding: 0 10px;
      border-radius: 7px; white-space: nowrap; background: none; border: none;
      font: inherit; text-align: start; cursor: pointer; position: relative;
      transition: color .15s cubic-bezier(.22,1,.36,1), background .15s cubic-bezier(.22,1,.36,1); }
    #evenshell a:hover, #evenshell button:hover { color: #F1EDF3; background: rgba(241,237,243,.06); }
    /* Active is a wash plus a 2px ember stripe. The old full-orange fill put the
       loudest colour on the page on whatever you happened to be looking at. */
    #evenshell a.es-active { color: #F1EDF3; background: rgba(154,107,208,.20); font-weight: 500; }
    #evenshell a.es-active::before { content: ''; position: absolute; inset-inline-start: 0;
      top: 8px; bottom: 8px; width: 2px; background: #E8722C; border-radius: 2px; }
    #evenshell .es-brand { font-weight: 600; font-size: 17px; letter-spacing: -.045em;
      color: #F1EDF3; height: auto; margin-bottom: 10px; padding: 4px 10px 10px; }
    #evenshell .es-brand:hover { background: none; }
    #evenshell .es-brand span { color: #E8722C; }
    #evenshell .es-event { color: rgba(241,237,243,.45); font-size: 11px; padding: 0 10px 10px;
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    #evenshell .es-spacer { flex: 1; }
    #evenshell .es-role { font-family: 'IBM Plex Mono', ui-monospace, monospace;
      font-size: 9.5px; text-transform: uppercase; letter-spacing: .18em;
      color: rgba(241,237,243,.35); padding: 0 10px 6px; }
    body.evenshell-on .topbar .brand, body.evenshell-on #back-link, body.evenshell-on .top > a { display: none !important; }
    @media (max-width: 760px) {
      body.evenshell-on { padding-inline-start: 0; padding-top: 46px; }
      #evenshell { flex-direction: row; align-items: center; width: auto; height: 46px; bottom: auto;
        inset-inline-end: 0; padding: 0 8px; overflow-x: auto; }
      #evenshell .es-brand { margin: 0; font-size: 14px; }
      #evenshell .es-event, #evenshell .es-role { display: none; }
      #evenshell a, #evenshell button, #evenshell .es-group { flex-shrink: 0; }
      /* The bar scrolls horizontally, so an inline dropdown would be clipped —
         position:fixed escapes the ancestor's overflow. */
      #evenshell .es-group.es-open .es-group-body {
        display: flex; gap: 4px; position: fixed; top: 46px; inset-inline-start: 0; inset-inline-end: 0;
        margin: 0; padding: 6px 8px; background: #1B1226; border-inline-start: none;
        border-top: 1px solid rgba(255,255,255,.14); box-shadow: 0 10px 24px rgba(0,0,0,.35);
        overflow-x: auto; z-index: 501; }
    }
    #evenshell .es-group-head { display: flex; align-items: center; justify-content: space-between; width: 100%; }
    #evenshell .es-caret { font-size: 9px; opacity: .6; transition: transform .15s; }
    #evenshell .es-group.es-open .es-caret { transform: rotate(90deg); }
    #evenshell .es-group-body { display: none; margin-inline-start: 8px; padding-inline-start: 4px; border-inline-start: 1px solid rgba(255,255,255,.14); }
    #evenshell .es-group.es-open .es-group-body { display: block; }
    #evenshell a.es-child { font-size: 12.5px; padding: 7px 12px; }
  `;
  document.head.appendChild(css);

  const bar = document.createElement('nav');
  bar.id = 'evenshell';
  // Hidden until boot() confirms a session — otherwise the login screens
  // flash a 214px indent before the nav decides it shouldn't be there.
  bar.style.display = 'none';
  bar.innerHTML = `<a class="es-brand" href="#" id="es-home">evenclo<span>.</span></a>
    <span class="es-event" id="es-event"></span>
    <div id="es-links" style="display:contents;"></div>
    <div class="es-spacer"></div>
    <span class="es-role" id="es-role" style="display:none;"></span>
    <button id="es-logout">Sign out</button>`;

  function mount() {
    document.body.prepend(bar);
    document.getElementById('es-home').addEventListener('click', (e) => {
      e.preventDefault();
      if (eventObj) location.href = eventOrigin(eventObj) + '/admin.html';
      else location.href = '/dashboard.html';
    });
    document.getElementById('es-logout').addEventListener('click', async () => {
      try { await fetch(DASH + '/logout', { method: 'POST', credentials: 'include' }); } catch (e) {}
      // On admin, return to admin's own login; elsewhere, to the dashboard.
      location.href = /admin\.html/.test(location.pathname) ? '/admin.html' : '/dashboard.html';
    });
    render();
  }

  function render() {
    const roleEl = document.getElementById('es-role');
    if (me) { roleEl.style.display = ''; roleEl.textContent = me.role || ''; }
    document.getElementById('es-event').textContent = eventObj ? eventObj.title : '';
    const links = document.getElementById('es-links');
    const role = me ? me.role : 'admin';
    const cur = currentKey();
    // Tenant-level pages (e.g. team.html) have no event in scope. Rather than a
    // blank panel, show the surfaces that make sense without one.
    if (!eventObj) {
      const tenantItems = [`<a href="/dashboard.html">← Dashboard</a>`];
      if (role === 'owner' || role === 'admin') {
        tenantItems.push(`<a href="/team.html" class="${cur === 'team' ? 'es-active' : ''}">Team</a>`);
      }
      links.innerHTML = tenantItems.join('');
      return;
    }
    const list = SURFACES.filter(s => s.roles.includes(role) && (!s.when || s.when(eventObj)))
      .map(s => (s.career && eventObj.career_fair ? { ...s, label: s.career } : s));
    const nodes = []; const groups = {};
    for (const s of list) {
      if (s.group) {
        if (!groups[s.group]) { groups[s.group] = { group: s.group, children: [] }; nodes.push(groups[s.group]); }
        groups[s.group].children.push(s);
      } else nodes.push(s);
    }
    links.innerHTML = nodes.map(n => {
      if (n.children) {
        const open = n.children.some(c => c.key === cur);
        const kids = n.children.map(c => `<a href="${c.href(eventObj)}" class="es-child ${cur === c.key ? 'es-active' : ''}">${c.label}</a>`).join('');
        return `<div class="es-group ${open ? 'es-open' : ''}"><button class="es-group-head" type="button">${n.group}<span class="es-caret">▸</span></button><div class="es-group-body">${kids}</div></div>`;
      }
      return `<a href="${n.href(eventObj)}" class="${cur === n.key ? 'es-active' : ''}">${n.label}</a>`;
    }).join('');
    links.querySelectorAll('.es-group-head').forEach(h => h.addEventListener('click', () => h.parentElement.classList.toggle('es-open')));
  }

  function setVisible(on) {
    bar.style.display = on ? '' : 'none';
    document.body.classList.toggle('evenshell-on', on);
  }
  async function boot() {
    try {
      const r = await fetch(DASH + '/me2', { credentials: 'include' });
      if (r.ok) me = await r.json();
    } catch (e) {}
    // No session -> no nav (the admin login page must not show Sign out).
    if (!me) { setVisible(false); return; }
    setVisible(true);
    if (eventId && !eventObj) {
      try {
        const cached = sessionStorage.getItem('es-ev-' + eventId);
        if (cached) eventObj = JSON.parse(cached);
        else {
          const r = await fetch(DASH + '/events', { credentials: 'include' });
          if (r.ok) {
            const all = await r.json();
            eventObj = (all || []).find(e => e.id === eventId) || null;
            if (eventObj) sessionStorage.setItem('es-ev-' + eventId, JSON.stringify({ id: eventObj.id, title: eventObj.title, slug: eventObj.slug, career_fair: !!eventObj.career_fair }));
          }
        }
      } catch (e) {}
    }
    render();
  }

  window.EvenShell = {
    setEvent(ev) {
      if (!ev) return;
      eventObj = { id: ev.id, title: ev.title, slug: ev.slug, career_fair: !!ev.career_fair };
      eventId = ev.id;
      sessionStorage.setItem('es-ev-' + ev.id, JSON.stringify(eventObj));
      // Called right after a successful in-page login (admin.html) — the
      // shell may have hidden itself for the logged-out state; re-boot it.
      if (!me) boot(); else render();
    },
  };

  window.addEventListener('hashchange', render);   // admin panel switches update the highlight

  if (document.body) { mount(); boot(); }
  else document.addEventListener('DOMContentLoaded', () => { mount(); boot(); });
})();
