/* evenclo unified navigation shell.
   Include with <script src="/shell.js"></script> on any event surface.
   Auto-detects the event from ?event=; pages without it (admin.html) call
   EvenShell.setEvent(eventObj) once their event loads. Role-aware. */
(function () {
  'use strict';
  const DASH = '/dashboard/api';
  const params = new URLSearchParams(location.search);
  let eventId = params.get('event');
  let eventObj = null;
  let me = null;

  const SURFACES = [
    { key: 'overview',  label: 'Overview',     match: /admin\.html/,        href: ev => `https://${ev.slug}.evenclo.com/admin.html`, roles: ['owner','admin'] },
    { key: 'page',      label: 'Page editor',  match: /page-editor\.html/,  href: ev => `/page-editor.html?event=${ev.id}`,          roles: ['owner','admin'] },
    { key: 'form',      label: 'Form builder', match: /form-editor\.html/,  href: ev => `/form-editor.html?event=${ev.id}`,          roles: ['owner','admin'] },
    { key: 'attendees', label: 'Attendees',    match: /attendees\.html/,    href: ev => `/attendees.html?event=${ev.id}`,            roles: ['owner','admin'] },
    { key: 'checkin',   label: 'Check-in',     match: /checkin\.html/,      href: ev => `/checkin.html?event=${ev.id}`,              roles: ['owner','admin','checkin'] },
  ];
  const current = SURFACES.find(s => s.match.test(location.pathname));

  const css = document.createElement('style');
  css.textContent = `
    #evenshell { position: sticky; top: 0; z-index: 500; display: flex; align-items: center; gap: 14px;
      height: 40px; padding: 0 14px; background: #0b0814; border-bottom: 1px solid #2c2440;
      font: 600 12px/1 -apple-system, 'Segoe UI', Roboto, sans-serif; color: #9a90b8; }
    #evenshell a { color: #9a90b8; text-decoration: none; padding: 4px 8px; border-radius: 6px; white-space: nowrap; }
    #evenshell a:hover { color: #efeaff; background: #1a1528; }
    #evenshell a.es-active { color: #fff; background: #6c47ff; }
    #evenshell .es-brand { font-weight: 800; font-size: 13px; color: #efeaff; padding-inline-start: 0; }
    #evenshell .es-brand span { color: #6c47ff; }
    #evenshell .es-event { max-width: 200px; overflow: hidden; text-overflow: ellipsis; color: #efeaff; font-weight: 700; }
    #evenshell .es-sep { width: 1px; height: 18px; background: #2c2440; }
    #evenshell .es-spacer { flex: 1; }
    #evenshell .es-role { font-size: 10px; text-transform: uppercase; letter-spacing: .08em; border: 1px solid #2c2440; border-radius: 10px; padding: 3px 8px; }
    #evenshell button { all: unset; cursor: pointer; color: #9a90b8; padding: 4px 8px; border-radius: 6px; font: inherit; }
    #evenshell button:hover { color: #efeaff; background: #1a1528; }
    /* hide the per-page legacy brand/back links the shell supersedes */
    body.evenshell-on .topbar .brand, body.evenshell-on #back-link, body.evenshell-on .top > a { display: none !important; }
    @media (max-width: 640px) { #evenshell { overflow-x: auto; } #evenshell .es-role { display: none; } }
  `;
  document.head.appendChild(css);

  const bar = document.createElement('nav');
  bar.id = 'evenshell';
  bar.innerHTML = `<a class="es-brand" href="https://evenclo.com/dashboard.html">evenclo<span>.</span></a>
    <div class="es-sep"></div><span class="es-event" id="es-event"></span>
    <div id="es-links" style="display:flex;gap:2px;align-items:center;"></div>
    <div class="es-spacer"></div>
    <span class="es-role" id="es-role" style="display:none;"></span>
    <button id="es-logout">Sign out</button>`;

  function mount() {
    document.body.prepend(bar);
    document.body.classList.add('evenshell-on');
    document.getElementById('es-logout').addEventListener('click', async () => {
      try { await fetch(DASH + '/logout', { method: 'POST', credentials: 'include' }); } catch (e) {}
      location.href = 'https://evenclo.com/dashboard.html';
    });
    render();
  }

  function render() {
    const roleEl = document.getElementById('es-role');
    if (me) { roleEl.style.display = ''; roleEl.textContent = me.role || ''; }
    document.getElementById('es-event').textContent = eventObj ? eventObj.title : '';
    const links = document.getElementById('es-links');
    if (!eventObj) { links.innerHTML = ''; return; }
    const role = me ? me.role : 'admin';
    links.innerHTML = SURFACES
      .filter(s => s.roles.includes(role))
      .map(s => `<a href="${s.href(eventObj)}" class="${current && current.key === s.key ? 'es-active' : ''}">${s.label}</a>`)
      .join('');
  }

  async function boot() {
    try {
      const r = await fetch(DASH + '/me2', { credentials: 'include' });
      if (r.ok) me = await r.json();
    } catch (e) {}
    if (eventId && !eventObj) {
      try {
        const cached = sessionStorage.getItem('es-ev-' + eventId);
        if (cached) eventObj = JSON.parse(cached);
        else {
          const r = await fetch(DASH + '/events', { credentials: 'include' });
          if (r.ok) {
            const all = await r.json();
            eventObj = (all || []).find(e => e.id === eventId) || null;
            if (eventObj) sessionStorage.setItem('es-ev-' + eventId, JSON.stringify({ id: eventObj.id, title: eventObj.title, slug: eventObj.slug }));
          }
        }
      } catch (e) {}
    }
    render();
  }

  window.EvenShell = {
    setEvent(ev) {
      if (!ev) return;
      eventObj = { id: ev.id, title: ev.title, slug: ev.slug };
      eventId = ev.id;
      sessionStorage.setItem('es-ev-' + ev.id, JSON.stringify(eventObj));
      render();
    },
  };

  if (document.body) { mount(); boot(); }
  else document.addEventListener('DOMContentLoaded', () => { mount(); boot(); });
})();
