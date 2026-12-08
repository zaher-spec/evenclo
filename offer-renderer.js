// offer-renderer.js
// The public offer page, at /offer/:id on an event subdomain: what a
// registered attendee can add (add-ons for themselves, tickets for guests)
// and the button that pays for it. Same contract as survey-renderer.js: a pure
// function, branding off the event row, client JS inlined, ?embed=1 for an
// iframe or the app's web view. The server prices and re-checks everything
// (routes/tickets.js /offers/:id/checkout); the total here is a preview.

import { scriptJson } from './script-json.js';
import { t, dirFor, fontFor } from './i18n.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const CSS = `
:root { --of-primary: PRIMARY; --of-accent: ACCENT; --of-bg: BG; --of-surface: SURFACE; --of-text: TEXT;
  --of-muted: color-mix(in srgb, TEXT 58%, transparent); --of-line: color-mix(in srgb, TEXT 16%, transparent); }
* { box-sizing: border-box; }
html, body { margin: 0; background: var(--of-bg); color: var(--of-text); font-family: FONT; }
.of-wrap { max-width: 640px; margin: 0 auto; padding: 28px 16px 48px; }
.of-head h1 { font-size: 26px; font-weight: 800; margin: 0 0 6px; line-height: 1.25; }
.of-head p { color: var(--of-muted); font-size: 14.5px; margin: 0 0 6px; line-height: 1.55; white-space: pre-line; }
.of-hi { font-size: 13px; color: var(--of-muted); margin: 10px 0 18px; }
.of-hi b { color: var(--of-text); }
.of-item { display: block; background: var(--of-surface); border: 1px solid var(--of-line); border-radius: 14px; padding: 16px 18px; margin-bottom: 12px; }
.of-item.off { opacity: .6; }
.of-top { display: flex; gap: 12px; align-items: flex-start; }
.of-top input[type=checkbox] { width: 20px; height: 20px; margin: 2px 0 0; accent-color: var(--of-primary); flex: none; }
.of-name { font-weight: 700; font-size: 15.5px; }
.of-price { margin-inline-start: auto; font-weight: 800; white-space: nowrap; font-variant-numeric: tabular-nums; }
.of-desc { color: var(--of-muted); font-size: 13.5px; margin: 6px 0 0; line-height: 1.5; }
.of-unlocks { font-size: 12.5px; margin: 8px 0 0; color: var(--of-muted); }
.of-tag { display: inline-block; font-size: 12px; font-weight: 700; padding: 3px 9px; border-radius: 99px; background: var(--of-line); margin-top: 8px; }
.of-guests { margin-top: 12px; display: none; }
.of-guests.on { display: block; }
.of-step { display: flex; align-items: center; gap: 10px; margin-top: 10px; font-size: 14px; }
.of-step button { width: 34px; height: 34px; border-radius: 9px; border: 1px solid var(--of-line); background: var(--of-bg); color: var(--of-text); font-size: 18px; cursor: pointer; }
.of-guest { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-top: 8px; }
.of-guest input { width: 100%; border: 1px solid var(--of-line); background: var(--of-bg); color: var(--of-text); border-radius: 9px; padding: 10px 12px; font: inherit; font-size: 14px; }
.of-guest .wide { grid-column: 1 / -1; }
@media (max-width: 480px) { .of-guest { grid-template-columns: 1fr; } }
.of-pay { margin: 18px 0 8px; }
.of-pay label { display: flex; gap: 10px; align-items: center; padding: 10px 0; font-size: 14px; }
.of-total { display: flex; justify-content: space-between; font-size: 16px; font-weight: 800; margin: 16px 0 10px; }
.of-btn { background: var(--of-primary); color: #fff; border: 0; border-radius: 11px; padding: 14px 30px; font: inherit; font-size: 15px; font-weight: 700; cursor: pointer; width: 100%; }
.of-btn[disabled] { opacity: .55; cursor: default; }
.of-err { color: #b3261e; font-size: 13px; margin-top: 10px; font-weight: 600; }
.of-note { text-align: center; padding: 56px 20px; }
.of-note h2 { font-size: 21px; font-weight: 800; margin: 0 0 8px; }
.of-note p { color: var(--of-muted); font-size: 14.5px; margin: 0; }
.of-wait { margin-top: 10px; background: var(--of-bg); color: var(--of-primary); border: 1px solid var(--of-primary); border-radius: 9px; padding: 9px 16px; font: inherit; font-size: 14px; font-weight: 700; cursor: pointer; }
.of-wait[disabled] { opacity: .55; cursor: default; }
`;

export function renderOfferHtml({ event, offer, tickets = [], payment_methods = [], viewer = null, closed = null,
  currency = 'EGP', token = null, embed = false, lang = 'en' }) {
  const L = lang === 'ar' && event.arabic_enabled !== false ? 'ar' : 'en';
  const T = (s) => t(L, s);
  const font = fontFor(L, event.font_family || 'Inter');
  const css = CSS.replace(/PRIMARY/g, event.primary_color || '#624185').replace(/ACCENT/g, event.accent_color || '#FFA345')
    .replace(/BG/g, event.bg_color || '#ffffff').replace(/SURFACE/g, event.surface_color || '#f7f7fa')
    .replace(/TEXT/g, event.text_color || '#1a1a1a').replace('FONT', `'${font}', sans-serif`);
  const money = (n, cur) => `${esc(cur || currency)} ${Number(n).toLocaleString(L === 'ar' ? 'ar-EG' : 'en-US')}`;
  const note = (h, p) => `<div class="of-note"><h2>${esc(h)}</h2>${p ? `<p>${esc(p)}</p>` : ''}</div>`;

  let body;
  const canBuy = !!viewer && !closed && tickets.some(x => x.available);
  if (!viewer) body = note(T('Open the personal link from your email to see this offer.'), event.title || '');
  else if (closed) body = note(closed, event.title || '');
  else {
    const item = (x) => {
      const off = !x.available;
      const unlocks = Array.isArray(x.unlocks) && x.unlocks.length
        ? `<p class="of-unlocks">${esc(T('Gives access to'))}: ${x.unlocks.map(esc).join(', ')}</p>` : '';
      const tag = x.owned ? `<span class="of-tag">${esc(T('You have this'))}</span>`
        : x.waitlisted ? `<span class="of-tag">${esc(T('You are on the waitlist. We will email you if a place opens.'))}</span>`
        : x.waitlist ? `<span class="of-tag">${esc(x.unavailable)}</span><br /><button type="button" class="of-wait" data-wait="${esc(x.id)}">${esc(T('Join the waitlist'))}</button>`
        : off ? `<span class="of-tag">${esc(x.unavailable)}</span>`
        : x.left != null && x.left <= 20 ? `<span class="of-tag">${esc(T('{n} left').replace('{n}', x.left))}</span>` : '';
      if (x.sold_as === 'addon') {
        return `<label class="of-item${off ? ' off' : ''}"><div class="of-top">
          <input type="checkbox" data-addon="${esc(x.id)}"${off ? ' disabled' : ''} />
          <span class="of-name">${esc(x.name)}</span><span class="of-price">${x.price > 0 ? money(x.price, x.currency) : esc(T('Free'))}</span></div>
          ${x.description ? `<p class="of-desc">${esc(x.description)}</p>` : ''}${unlocks}${tag}</label>`;
      }
      return `<div class="of-item${off ? ' off' : ''}" data-guest-ticket="${esc(x.id)}"><div class="of-top">
          <span class="of-name">${esc(x.name)}</span><span class="of-price">${x.price > 0 ? money(x.price, x.currency) : esc(T('Free'))} ${esc(T('per guest'))}</span></div>
          ${x.description ? `<p class="of-desc">${esc(x.description)}</p>` : ''}${tag}
          ${off ? '' : `<div class="of-step"><button type="button" data-step="-1" aria-label="${esc(T('Fewer guests'))}">−</button>
            <span data-count>${esc(T('No guests'))}</span>
            <button type="button" data-step="1" aria-label="${esc(T('More guests'))}">+</button></div>
          <div class="of-guests" data-guests></div>`}</div>`;
    };
    body = `<div class="of-head"><h1>${esc(offer.title)}</h1>${offer.message ? `<p>${esc(offer.message)}</p>` : ''}</div>
  <div class="of-hi">${esc(T('Buying as'))} <b>${esc(viewer.name)}</b></div>
  <form id="of-form" novalidate>
    ${tickets.map(item).join('')}
    <div class="of-pay" id="of-pay" hidden>${payment_methods.map((m, i) => `<label><input type="radio" name="provider" value="${esc(m.provider_id)}"${i === 0 ? ' checked' : ''} /> ${esc(m.label || m.provider)}</label>`).join('')}</div>
    <div class="of-total"><span>${esc(T('Total'))}</span><span id="of-total">${money(0)}</span></div>
    <button type="submit" class="of-btn" id="of-btn" disabled>${esc(T('Continue'))}</button>
    <div class="of-err" id="of-err" hidden></div>
  </form>`;
  }

  return `<!DOCTYPE html>
<html lang="${esc(L)}" dir="${dirFor(L)}">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<meta name="robots" content="noindex" />
<title>${esc(offer.title)} | ${esc(event.title || '')}</title>
<link href="https://fonts.googleapis.com/css2?family=${encodeURIComponent(font)}:wght@400;600;700;800&display=swap" rel="stylesheet" />
<style>${css}</style>
${embed ? `<style>html, body { background: transparent !important; } .of-wrap { padding: 0 0 8px; }</style>` : ''}
</head>
<body>
<div class="of-wrap" id="of-wrap">${body}</div>
${viewer && !closed && tickets.some(x => x.waitlist && !x.waitlisted) ? `<script>
(function(){
  var URL_ = ${scriptJson(`/api/offers/${offer.id}/waitlist`)}, TOKEN = ${scriptJson(token)};
  var S = ${scriptJson({ on: T('You are on the waitlist. We will email you if a place opens.'), failed: T('Could not join the waitlist. Please try again.') })};
  document.querySelectorAll('[data-wait]').forEach(function(b){
    b.addEventListener('click', function(e){
      e.preventDefault(); b.disabled = true;
      fetch(URL_, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ t: TOKEN, ticket_id: b.dataset.wait }) })
        .then(function(r){ if (!r.ok) throw 0; var s = document.createElement('span'); s.className = 'of-tag'; s.textContent = S.on; b.replaceWith(s); })
        .catch(function(){ b.disabled = false; b.textContent = S.failed; });
    });
  });
})();
</script>` : ''}
${canBuy ? `<script>
(function(){
  var TK = ${scriptJson(tickets.filter(x => x.available).map(x => ({ id: x.id, sold_as: x.sold_as, price: x.price, max: x.per_order_max })))};
  var URL_ = ${scriptJson(`/api/offers/${offer.id}/checkout`)};
  var TOKEN = ${scriptJson(token)};
  var CUR = ${scriptJson(currency)};
  var S = ${scriptJson({ name: T('Guest name'), email: T('Email'), phone: T('Phone (optional)'), failed: T('Could not start the purchase. Please try again.'),
    none: T('No guests'), one: T('1 guest'), many: T('{n} guests'),
    continue_: T('Continue'), pay: T('Pay'), working: T('One moment…'), missing: T('Enter a name and email for each guest.') })};
  var form = document.getElementById('of-form'), btn = document.getElementById('of-btn'), err = document.getElementById('of-err');
  var price = {}; TK.forEach(function(x){ price[x.id] = x; });
  var guests = 0;
  function total(){
    var sum = 0;
    form.querySelectorAll('[data-addon]').forEach(function(c){ if (c.checked && price[c.dataset.addon]) sum += price[c.dataset.addon].price; });
    var g = form.querySelector('[data-guest-ticket]');
    if (g && price[g.dataset.guestTicket]) sum += guests * price[g.dataset.guestTicket].price;
    return sum;
  }
  function refresh(){
    var sum = total();
    document.getElementById('of-total').textContent = CUR + ' ' + sum.toLocaleString();
    document.getElementById('of-pay').hidden = !(sum > 0);
    var any = guests > 0 || !!form.querySelector('[data-addon]:checked');
    btn.disabled = !any;
    btn.textContent = sum > 0 ? S.pay : S.continue_;
  }
  function guestRow(i){
    var d = document.createElement('div'); d.className = 'of-guest';
    ['full_name', 'email', 'phone'].forEach(function(k){
      var inp = document.createElement('input');
      inp.name = 'g' + i + '_' + k; inp.placeholder = k === 'full_name' ? S.name : k === 'email' ? S.email : S.phone;
      if (k === 'email') inp.type = 'email';
      if (k === 'phone') { inp.type = 'tel'; inp.className = 'wide'; }
      d.appendChild(inp);
    });
    return d;
  }
  form.querySelectorAll('[data-step]').forEach(function(b){
    b.addEventListener('click', function(){
      var box = b.closest('[data-guest-ticket]'), max = price[box.dataset.guestTicket].max;
      guests = Math.max(0, Math.min(max, guests + Number(b.dataset.step)));
      box.querySelector('[data-count]').textContent = guests === 0 ? S.none : guests === 1 ? S.one : S.many.replace('{n}', guests);
      var list = box.querySelector('[data-guests]');
      while (list.children.length < guests) list.appendChild(guestRow(list.children.length));
      while (list.children.length > guests) list.removeChild(list.lastChild);
      list.classList.toggle('on', guests > 0);
      refresh();
    });
  });
  form.addEventListener('change', refresh);
  form.addEventListener('submit', function(e){
    e.preventDefault(); err.hidden = true;
    var items = [], party = [];
    form.querySelectorAll('[data-addon]:checked').forEach(function(c){ items.push({ ticket_id: c.dataset.addon }); });
    var g = form.querySelector('[data-guest-ticket]');
    if (g && guests > 0) {
      items.push({ ticket_id: g.dataset.guestTicket });
      for (var i = 0; i < guests; i++) {
        var p = { full_name: form['g' + i + '_full_name'].value.trim(), email: form['g' + i + '_email'].value.trim(), phone: form['g' + i + '_phone'].value.trim() };
        if (!p.full_name || !p.email) { err.textContent = S.missing; err.hidden = false; return; }
        party.push(p);
      }
    }
    var prov = form.querySelector('input[name=provider]:checked');
    btn.disabled = true; btn.textContent = S.working;
    fetch(URL_, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ t: TOKEN, items: items, guests: party, provider_id: prov ? prov.value : null }) })
      .then(function(r){ return r.json().then(function(d){ return { ok: r.ok, d: d }; }); })
      .then(function(res){
        if (!res.ok || !res.d.redirect_url) throw new Error((res.d && res.d.error) || S.failed);
        try { parent.postMessage({ type: 'evc-offer-checkout', paid: !!res.d.paid }, '*'); } catch (e2) {}
        // A gateway refuses to load inside a frame, so leave it.
        try { window.top.location.href = res.d.redirect_url; } catch (e3) { window.location.href = res.d.redirect_url; }
      })
      .catch(function(e4){ btn.disabled = false; refresh(); err.textContent = e4.message || S.failed; err.hidden = false; });
  });
  refresh();
})();
</script>` : ''}
</body>
</html>`;
}
