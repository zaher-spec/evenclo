// Pure helpers for ticket pricing and order totals (no I/O — unit-testable).

// Resolve the price of a ticket at `now`. Phases are evaluated in sort_order;
// the FIRST phase whose [starts_at, ends_at] window contains `now` wins
// (null bounds are open). Falls back to the ticket's base_price. This covers
// early-bird, a limited-time discount, and "raise price after date" — the
// client just orders the windows by priority.
export function activePrice(ticket, phases, now = new Date()) {
  const t = +now;
  const inWindow = (p) => {
    const s = p.starts_at ? Date.parse(p.starts_at) : -Infinity;
    const e = p.ends_at ? Date.parse(p.ends_at) : Infinity;
    return t >= s && t <= e;
  };
  const ordered = [...(phases || [])].sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));
  const hit = ordered.find(inWindow);
  return hit ? Number(hit.price) : Number(ticket.base_price || 0);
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
