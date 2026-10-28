// insights-cards.js — the Insights panel's cards, from data already loaded.
// Pure: no pool, no DOM (routes/insights.js loads, scripts/test-insights.mjs
// asserts). Every card:
//   - says what it was worked out from and over what window,
//   - is absent (null) until there is enough to say something true,
//   - gives a forecast as a range, never one number,
//   - suggests an action and links to the screen where it is taken.
// Nothing here changes anything.
//
// severity: 3 = act this week, 2 = worth a look, 1 = for information.

const DAY = 86400000;

// P(X <= k) for X ~ Binomial(n, 1/2).
export function binomLowerTail(k, n) {
  let p = 0, c = 1;
  for (let i = 0; i <= k; i++) { p += c; c = c * (n - i) / (i + 1); }
  return p / Math.pow(2, n);
}
const fmtDay = (d) => new Date(d).toISOString().slice(0, 10);

// Expected attendance, from the no-show forecast (noshow-load.js).
export function attendanceCard(ns, ev) {
  if (!ns || !ns.enough) return null;
  const e = ns.expected;
  return {
    key: 'attendance', severity: ns.at_risk.total > ns.registered * 0.3 ? 2 : 1,
    title: 'Expected attendance',
    value: `${e.p10}–${e.p90} of ${ns.registered}`,
    detail: `Most likely about ${e.mean}. ` + (ns.at_risk.total
      ? `${ns.at_risk.total} confirmed ${ns.at_risk.total === 1 ? 'person is' : 'people are'} less likely than not to come`
        + (ns.at_risk.free ? `, ${ns.at_risk.free} of them on free tickets` : '') + '.'
      : 'Nobody confirmed looks less likely than not to come.'),
    source: ns.mode === 'learned'
      ? `Learned from your ${ns.learned_from.events} past events (${ns.learned_from.people} people)${ns.auc != null ? `; on your latest event it ranked who came correctly ${Math.round(ns.auc * 100)}% of the time` : ''}.`
      : 'Standard weights, set to the arrival rate steering learned from your past events. It learns your own once two events have check-ins.',
    window: 'Confirmed registrations now',
    action: { label: 'Download the people least likely to come', href: `/dashboard/api/events/${ev.id}/noshow.csv` },
  };
}

// Registrations this week against last week. Counts, not just a percentage:
// "down 50%" from 4 to 2 is not news.
export function paceCard(days, ev, now = new Date()) {
  const total = days.reduce((s, d) => s + d.n, 0);
  if (days.length < 7 || total < 30) return null;
  // Whole days only: today is still filling up and would read as a drop.
  const today = Date.parse(new Date(now).toISOString().slice(0, 10));
  const ago = (d) => Math.round((today - Date.parse(String(d.day).slice(0, 10))) / DAY);
  const sum = (a, b) => days.filter(d => ago(d) >= a && ago(d) <= b).reduce((s, d) => s + d.n, 0);
  const last = sum(1, 7), prev = sum(8, 14);
  if (!prev && !last) return null;
  const change = prev ? (last - prev) / prev : null;
  // A slowdown is a drop of 30% or more that chance would rarely produce:
  // with equal weeks, last ~ Binomial(last + prev, ½).
  const slow = change != null && change <= -0.3 && binomLowerTail(last, last + prev) < 0.05;
  return {
    key: 'pace', severity: slow ? 2 : 1,
    title: 'Registration pace',
    value: `${last} this week`,
    detail: prev ? `${prev} the week before (${change >= 0 ? '+' : ''}${Math.round(change * 100)}%).` : 'None the week before.',
    source: 'Registrations by day, excluding rejected and exhibitor staff.',
    window: 'Last 14 days',
    action: slow ? { label: 'Create an offer link for a campaign', href: `/tickets.html?event=${ev.id}#discounts` } : null,
  };
}

// A price step that ends on a count, selling faster or slower than its date.
// The straight-line sell-out day is a guess, so it is a window of days.
export function stepCards(steps, ev, now = new Date()) {
  const out = [];
  for (const s of steps) {
    if (s.ends_after_sold == null || !s.ends_at || s.sold >= s.ends_after_sold) continue;
    if (s.sold_7d < 5) continue;
    const left = s.ends_after_sold - s.sold;
    const perDay = s.sold_7d / 7;
    const daysToSellOut = left / perDay;
    const daysToDate = (Date.parse(s.ends_at) - +now) / DAY;
    if (daysToDate <= 0) continue;
    const early = daysToSellOut < daysToDate * 0.7;
    // ±40% on the rate: one week of sales is a noisy speedometer.
    const lo = fmtDay(+now + (left / (perDay * 1.4)) * DAY), hi = fmtDay(+now + (left / (perDay * 0.6)) * DAY);
    out.push({
      key: `step:${s.id}`, severity: early ? 2 : 1,
      title: `${s.ticket_name}: ${s.name || 'price step'}`,
      value: `${s.sold} of ${s.ends_after_sold} sold`,
      detail: early
        ? `At this week's pace it sells out between ${lo} and ${hi}, before its end date of ${fmtDay(s.ends_at)}. The next price starts then.`
        : `At this week's pace it would sell out between ${lo} and ${hi}; it ends on ${fmtDay(s.ends_at)} either way.`,
      source: `${s.sold_7d} sold in the last 7 days.`,
      window: 'Last 7 days',
      action: { label: 'Review price steps', href: `/tickets.html?event=${ev.id}` },
    });
  }
  return out;
}

// Offer codes: what each brought in and what it cost.
export function offersCard(codes, ev, currency) {
  const used = codes.filter(c => c.orders > 0);
  if (!used.length) return null;
  const rows = used.sort((a, b) => b.revenue - a.revenue).slice(0, 5);
  return {
    key: 'offers', severity: 1,
    title: 'Offer codes',
    value: `${used.reduce((s, c) => s + c.orders, 0)} paid orders`,
    detail: rows.map(c => `${c.code}: ${c.orders} orders, ${currency} ${Math.round(c.revenue)} paid, ${currency} ${Math.round(c.discount)} given`).join('. ') + '.',
    source: 'Paid orders that used a code.',
    window: 'Since the event opened',
    action: { label: 'Manage codes', href: `/tickets.html?event=${ev.id}#discounts` },
  };
}

// Sessions likely to be thin, from steering's own forecast. Only rooms with a
// capacity and a start still ahead.
export function roomsCard(forecast, ev, now = new Date()) {
  if (!forecast) return null;
  const ahead = (forecast.sessions || []).filter(s => s.fill != null && Date.parse(s.starts_at) > +now && s.fill < 0.5);
  if (!ahead.length) return null;
  const soon = ev.starts_at && Date.parse(ev.starts_at) - +now < 7 * DAY;
  const top = ahead.slice(0, 3);
  return {
    key: 'rooms', severity: soon ? 3 : 2,
    title: 'Sessions likely to be thin',
    value: `${ahead.length} under half full`,
    detail: top.map(s => `${s.title}: about ${Math.round(s.fill * 100)}% of ${s.capacity}`).join('. ') + '.',
    source: `Steering's forecast from saved sessions and your past events${forecast.learned_from && forecast.learned_from.events ? ` (${forecast.learned_from.events})` : ''}.`,
    window: 'Sessions still ahead',
    action: { label: 'Set a goal to fill a room', href: `/steering.html?event=${ev.id}` },
  };
}

// Recovery: what the reminders brought back.
export function recoveryCard(r, settings, ev) {
  if (!settings.recovery || !r || !r.reminders_sent) return null;
  return {
    key: 'recovery', severity: 1,
    title: 'People who came back to finish',
    value: `${r.recovered_after_reminder} of ${r.reminders_sent} reminders`,
    detail: `${r.open_drafts} unfinished ${r.open_drafts === 1 ? 'registration is' : 'registrations are'} waiting. ${r.finished_unprompted} finished before any reminder.`,
    source: 'Visitors who ticked "email me a link to finish".',
    window: 'Last 14 days of drafts',
    action: { label: 'Recovery settings', href: `/personalize.html?event=${ev.id}` },
  };
}

// Landing variants against the holdout. "Too few to tell" is the answer
// until each arm has 30 people.
export function variantsCard(results, ev) {
  if (!results || !results.length) return null;
  const hold = results.find(r => r.variant === 'holdout');
  const arms = results.filter(r => r.variant !== 'holdout');
  if (!arms.length) return null;
  const ready = arms.filter(r => !r.too_few);
  return {
    key: 'variants', severity: 1,
    title: 'Landing page words',
    value: ready.length ? `${ready.length} of ${arms.length} variants readable` : 'Too few visitors to tell yet',
    detail: (ready.length
      ? ready.map(r => `${r.variant}: ${r.rate}% registered of ${r.visitors}`).join('. ') + '. '
      : '') + (hold ? (hold.too_few ? `The comparison group has ${hold.visitors} so far; a rate shows from 30.` : `Standard page: ${hold.rate}% of ${hold.visitors}.`) : 'No comparison group: set one on Personalization.'),
    source: 'Visitors who allowed the site to remember them.',
    window: 'Last 180 days',
    action: { label: 'Edit variants', href: `/personalize.html?event=${ev.id}` },
  };
}

export function sortCards(cards) {
  return cards.filter(Boolean).sort((a, b) => b.severity - a.severity);
}
