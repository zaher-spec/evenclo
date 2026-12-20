// Pure helpers for ticket pricing and order totals (no I/O — unit-testable).

// The price step in force at `now`. Phases are evaluated in sort_order; the
// FIRST phase whose [starts_at, ends_at] window contains `now` wins (null
// bounds are open), and a phase with ends_after_sold also ends once `sold`
// (paid + live holds of this ticket) reaches it. This covers early-bird, a
// limited-time discount, "the first 100 seats" and "raise price after date" —
// the organizer just orders the steps by priority. null = the base price.
export function activePhase(phases, now = new Date(), sold = 0) {
  const t = +now;
  const live = (p) => {
    const s = p.starts_at ? Date.parse(p.starts_at) : -Infinity;
    const e = p.ends_at ? Date.parse(p.ends_at) : Infinity;
    return t >= s && t <= e && (p.ends_after_sold == null || sold < Number(p.ends_after_sold));
  };
  const ordered = [...(phases || [])].sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));
  return ordered.find(live) || null;
}

export function activePrice(ticket, phases, now = new Date(), sold = 0) {
  const hit = activePhase(phases, now, sold);
  return hit ? Number(hit.price) : Number(ticket.base_price || 0);
}

// One ticket line, priced only from facts the buyer can see on the page: the
// step in force (its name, end date, seats left at this price), the group
// rate for this quantity, the time and how many are taken. Nothing about the
// buyer goes in, which is the fairness rule: two people buying the same
// ticket at the same moment pay the same. scripts/test-pricing.mjs holds it.
//
// `lines` is what the checkout shows and the order stores; `unit` is what is
// charged per person. A group rate applies only when it is cheaper than the
// step in force: the buyer gets the better of the two, never both.
export function resolvePrice(ticket, phases, { now = new Date(), sold = 0, quantity = 1 } = {}) {
  const qty = Math.max(1, parseInt(quantity, 10) || 1);
  if (ticket.kind === 'free') return { unit: 0, quantity: qty, line_total: 0, lines: [] };
  const step = activePhase(phases, now, sold);
  let unit = step ? Number(step.price) : Number(ticket.base_price || 0);
  const lines = [];
  if (step) {
    lines.push({
      kind: 'step', label: step.name || null, ends_at: step.ends_at || null,
      left: step.ends_after_sold != null ? Math.max(0, Number(step.ends_after_sold) - sold) : null,
    });
  }
  const gMin = Number(ticket.group_min_qty) || 0;
  if (gMin >= 2 && qty >= gMin && ticket.group_unit_price != null && Number(ticket.group_unit_price) < unit) {
    lines.push({ kind: 'group', min: gMin, unit_before: unit });
    unit = Number(ticket.group_unit_price);
  }
  return { unit: money(unit), quantity: qty, line_total: money(unit * qty), lines };
}

// Does `email` satisfy an attendee type's proof domains? A domain entry
// starting with '.' matches any subdomain ('.edu.eg' takes 'cu.edu.eg');
// otherwise it is the exact domain or one of its subdomains.
export function emailMeetsProof(email, domains) {
  if (!Array.isArray(domains) || !domains.length) return true;
  const host = String(email || '').toLowerCase().trim().split('@')[1] || '';
  if (!host) return false;
  return domains.some(d => {
    const dom = String(d || '').toLowerCase().trim().replace(/^@/, '');
    if (!dom) return false;
    const bare = dom.replace(/^\./, '');
    return host === bare || host.endsWith('.' + bare);
  });
}

// Is the ticket currently on sale (sales window + not disabled/hidden)?
export function isOnSale(ticket, now = new Date()) {
  if (ticket.disabled || !ticket.visible) return false;
  const t = +now;
  if (ticket.sales_start && t < Date.parse(ticket.sales_start)) return false;
  if (ticket.sales_end && t > Date.parse(ticket.sales_end)) return false;
  return true;
}

// Round to 2dp without float drift.
export function money(n) { return Math.round((Number(n) + Number.EPSILON) * 100) / 100; }

// Compute an order total from line items and event tax settings.
// items: [{ unit_price, quantity }]. settings: { tax_enabled, tax_rate, tax_inclusive }.
export function computeOrder(items, settings = {}) {
  const gross = money((items || []).reduce((s, i) => s + Number(i.unit_price) * Number(i.quantity || 1), 0));
  const rate = settings.tax_enabled ? Number(settings.tax_rate || 0) / 100 : 0;
  let subtotal, tax, total;
  if (!rate) { subtotal = gross; tax = 0; total = gross; }
  else if (settings.tax_inclusive) {
    // gross already includes tax → back it out
    subtotal = money(gross / (1 + rate));
    tax = money(gross - subtotal);
    total = gross;
  } else {
    subtotal = gross;
    tax = money(gross * rate);
    total = money(gross + tax);
  }
  return { subtotal, tax_amount: tax, total };
}

export function toCents(amount) { return Math.round(Number(amount) * 100); }

// The refusal for a proof that fails, naming the address so a delegation of
// twenty is told which person to fix.
export function proofError(lang, type, email) {
  const name = (type && type.name) || '';
  const doms = (type.proof_email_domains || []).join(', ');
  return lang === 'ar'
    ? `يتطلب نوع التسجيل «${name}» بريدًا إلكترونيًا من النطاقات: ${doms}. العنوان ${email} ليس منها.`
    : `${name} needs an email address at ${doms}. ${email} isn't one.`;
}

// Personal mailbox providers. An address at one says nothing about an
// employer, so the group-rate prompt is not shown for it.
export const FREEMAIL_DOMAINS = ['gmail.com', 'googlemail.com', 'yahoo.com', 'hotmail.com', 'outlook.com', 'live.com',
  'icloud.com', 'me.com', 'aol.com', 'proton.me', 'protonmail.com', 'msn.com', 'yandex.com', 'mail.com',
  // regional and lesser-known personal mailboxes (EventHub's agency sign-up refuses these too)
  'yahoo.com.eg', 'yahoo.co.uk', 'yahoo.fr', 'ymail.com', 'rocketmail.com', 'hotmail.co.uk', 'hotmail.fr',
  'live.co.uk', 'outlook.sa', 'outlook.ae', 'gmx.com', 'gmx.de', 'zohomail.com', 'mail.ru', 'qq.com', '163.com'];
export function isWorkEmail(email) {
  const dom = String(email || '').toLowerCase().trim().split('@')[1] || '';
  return !!dom && !FREEMAIL_DOMAINS.includes(dom);
}
