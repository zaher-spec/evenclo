// assistant-panel.js — the dashboard assistant's panel (server: routes/assistant.js).
//
// Loaded by shell.js on every dashboard page that has an event open, and by
// admin.html for the overview. Mount is idempotent. Import-free: it is served
// as is to the browser.
//
// A proposal from the server is shown as a card. Confirm makes the dashboard
// request ITSELF, with the user's session: the assistant never applies a
// change, the user does, through the same route as the page's own button.
(function () {
  if (window.EvencloAssistant) return;
  const DASH = '/dashboard/api';
  let eventId = null, pageKey = null, chatId = null, busy = false, root = null;

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  // Plain text with line breaks and **bold**; nothing the model writes becomes markup.
  const fmt = (s) => esc(s).replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>').replace(/\n/g, '<br>');
  const store = (k, v) => { try { if (v === undefined) return sessionStorage.getItem(k); sessionStorage.setItem(k, v); } catch (e) { return null; } };

  const CSS = `
  #eva-btn { position: fixed; inset-inline-end: 20px; bottom: 20px; z-index: 900; display: flex; align-items: center; gap: 8px;
    padding: 10px 16px; border-radius: 999px; border: 1px solid var(--bd, rgba(26,21,35,.12)); cursor: pointer;
    background: var(--pu, #624185); color: #fff; font: 600 13px/1 var(--sans, system-ui, sans-serif); box-shadow: 0 6px 20px rgba(0,0,0,.18); }
  #eva-panel { position: fixed; inset-inline-end: 20px; bottom: 20px; z-index: 901; width: min(400px, calc(100vw - 32px));
    height: min(620px, calc(100vh - 40px)); display: none; flex-direction: column; overflow: hidden; border-radius: 14px;
    background: var(--cd, #fff); color: var(--tx, #1a1523); border: 1px solid var(--bd, rgba(26,21,35,.12));
    box-shadow: 0 18px 50px rgba(0,0,0,.25); font: 400 13.5px/1.5 var(--sans, system-ui, sans-serif); }
  #eva-panel.open { display: flex; }
  #eva-head { display: flex; align-items: center; gap: 8px; padding: 12px 14px; border-bottom: 1px solid var(--bd, rgba(26,21,35,.1)); }
  #eva-head strong { flex: 1; font-size: 14px; }
  #eva-head button { background: none; border: 0; color: inherit; cursor: pointer; font-size: 12.5px; opacity: .7; padding: 4px 6px; }
  #eva-log { flex: 1; overflow-y: auto; padding: 14px; display: flex; flex-direction: column; gap: 10px; }
  .eva-m { max-width: 88%; padding: 9px 12px; border-radius: 12px; overflow-wrap: anywhere; }
  .eva-u { align-self: flex-end; background: var(--pu, #624185); color: #fff; }
  .eva-a { align-self: flex-start; background: var(--bg, rgba(26,21,35,.05)); }
  .eva-note { align-self: center; font-size: 12px; opacity: .7; }
  .eva-err { align-self: flex-start; color: var(--danger, #c0392b); font-size: 12.5px; }
  .eva-link { align-self: flex-start; font-weight: 600; color: var(--pu, #624185); }
  .eva-card { align-self: stretch; border: 1px solid var(--bd, rgba(26,21,35,.15)); border-radius: 12px; padding: 12px; }
  .eva-card .t { font-weight: 700; margin-bottom: 4px; }
  .eva-card .d { font-size: 12.5px; opacity: .8; margin-bottom: 10px; }
  .eva-card .r { display: flex; gap: 8px; align-items: center; }
  .eva-card button { border-radius: 8px; padding: 7px 12px; cursor: pointer; font: 600 12.5px/1 var(--sans, system-ui, sans-serif);
    border: 1px solid var(--bd, rgba(26,21,35,.15)); background: transparent; color: inherit; }
  .eva-card button.go { background: var(--pu, #624185); border-color: transparent; color: #fff; }
  .eva-card .s { font-size: 12.5px; }
  #eva-form { display: flex; gap: 8px; padding: 10px; border-top: 1px solid var(--bd, rgba(26,21,35,.1)); }
  #eva-in { flex: 1; resize: none; min-height: 38px; max-height: 120px; padding: 9px 10px; border-radius: 10px;
    border: 1px solid var(--bd, rgba(26,21,35,.15)); background: transparent; color: inherit; font: inherit; }
  #eva-send { border: 0; border-radius: 10px; padding: 0 14px; background: var(--pu, #624185); color: #fff; font-weight: 600; cursor: pointer; }
  #eva-send:disabled { opacity: .5; cursor: default; }
  @media print { #eva-btn, #eva-panel { display: none !important; } }`;

  function el(html) { const d = document.createElement('div'); d.innerHTML = html.trim(); return d.firstChild; }
  const log = () => root.querySelector('#eva-log');
  function add(node) { log().appendChild(node); log().scrollTop = log().scrollHeight; return node; }

  function build() {
    const st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);
    const btn = el('<button id="eva-btn" type="button" aria-haspopup="dialog">Ask evenclo</button>');
    root = el(`<section id="eva-panel" role="dialog" aria-label="evenclo assistant">
      <div id="eva-head"><strong>Assistant</strong><button type="button" data-new>New chat</button><button type="button" data-close aria-label="Close">Close</button></div>
      <div id="eva-log" aria-live="polite"></div>
      <form id="eva-form"><textarea id="eva-in" rows="1" placeholder="Ask, or tell me what to do" aria-label="Message"></textarea><button id="eva-send" type="submit">Send</button></form>
    </section>`);
    document.body.appendChild(btn); document.body.appendChild(root);
    btn.addEventListener('click', () => { root.classList.add('open'); btn.style.display = 'none'; root.querySelector('#eva-in').focus(); greet(); });
    root.querySelector('[data-close]').addEventListener('click', () => { root.classList.remove('open'); btn.style.display = ''; });
    root.querySelector('[data-new]').addEventListener('click', () => { chatId = null; store('eva-chat-' + eventId, ''); log().innerHTML = ''; greet(); });
    const input = root.querySelector('#eva-in');
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); root.querySelector('#eva-form').requestSubmit(); } });
    root.querySelector('#eva-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const t = input.value.trim(); if (!t || busy) return;
      input.value = ''; ask(t);
    });
  }

  function greet() {
    if (log().children.length) return;
    add(el(`<div class="eva-m eva-a">${fmt('Ask how to do something, or ask me to do it: for example "move the keynote to 11:00" or "send the reminder template to everyone confirmed". I prepare the change and you confirm it.')}</div>`));
  }

  async function ask(text) {
    busy = true; root.querySelector('#eva-send').disabled = true;
    add(el(`<div class="eva-m eva-u">${fmt(text)}</div>`));
    let bubble = null, said = '';
    const speak = (d) => { said += d; if (!bubble) bubble = add(el('<div class="eva-m eva-a"></div>')); bubble.innerHTML = fmt(said.replace(/\s+$/, '')); log().scrollTop = log().scrollHeight; };
    try {
      const r = await fetch(`${DASH}/events/${eventId}/assistant`, {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: text, chat_id: chatId, page: pageKey }) });
      if (!r.ok || !r.body) throw new Error(r.status === 404 ? 'This event is not available.' : 'The assistant could not be reached.');
      const reader = r.body.getReader(); const dec = new TextDecoder(); let buf = '';
      for (;;) {
        const { value, done } = await reader.read(); if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const line = buf.slice(0, i); buf = buf.slice(i + 2);
          if (!line.startsWith('data: ')) continue;
          let m; try { m = JSON.parse(line.slice(6)); } catch (e) { continue; }
          if (m.chat_id) { chatId = m.chat_id; store('eva-chat-' + eventId, chatId); }
          if (m.delta) speak(m.delta);
          if (m.link) { add(el(`<a class="eva-link" href="${esc(m.link.href)}">Open ${esc(m.link.label)} →</a>`)); bubble = null; said = ''; }
          if (m.proposal) { card(m.proposal); bubble = null; said = ''; }
          if (m.error) add(el(`<div class="eva-err">${esc(m.error)}</div>`));
        }
      }
    } catch (e) {
      add(el(`<div class="eva-err">${esc(e.message || 'Something went wrong.')}</div>`));
    }
    busy = false; root.querySelector('#eva-send').disabled = false;
  }

  function card(p) {
    const c = add(el(`<div class="eva-card"><div class="t">${esc(p.title)}</div><div class="d">${esc(p.detail)}</div>
      <div class="r"><button type="button" class="go">${esc(p.confirm || 'Confirm')}</button><button type="button" class="no">Cancel</button><span class="s"></span></div></div>`));
    const go = c.querySelector('.go'), no = c.querySelector('.no'), s = c.querySelector('.s');
    const settle = (note) => {
      go.remove(); no.remove();
      if (chatId) fetch(`${DASH}/events/${eventId}/assistant/${chatId}/outcome`, { method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ note }) }).catch(() => {});
    };
    no.addEventListener('click', () => { s.textContent = 'Cancelled.'; settle(`Cancelled: ${p.title}`); });
    go.addEventListener('click', async () => {
      go.disabled = true; no.disabled = true; s.textContent = 'Working…';
      try {
        const r = await fetch(DASH + p.path, { method: p.method, credentials: 'include',
          headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(p.body) });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(d.error || `Refused (${r.status})`);
        const msg = d.sent != null ? `Done: ${d.sent} sent${d.failed ? `, ${d.failed} failed` : ''}.` : 'Done.';
        s.textContent = msg; settle(`Confirmed: ${p.title}. ${msg}`);
      } catch (e) {
        s.textContent = e.message; go.disabled = false; no.disabled = false;
      }
    });
  }

  window.EvencloAssistant = {
    // Called with the open event, and the SURFACES key of the page if known.
    mount(id, page) {
      if (!id) return;
      if (eventId !== id) { eventId = id; chatId = store('eva-chat-' + id) || null; if (root) log().innerHTML = ''; }
      pageKey = page || null;
      if (!root) build();
    },
  };
})();
