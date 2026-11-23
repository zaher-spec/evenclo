// The event's currency is event_payment_settings.currency: chosen on event
// setup, changed on the Tickets settings tab, and the default every module
// (tickets, exhibit packages, workforce) prices in unless it sets its own.
// EGP first, SAR second, in this order wherever a picker lists them.
export const EVENT_CURRENCIES = ['EGP', 'SAR', 'AED', 'USD'];

// A single ticket may also be priced in one of these.
export const PRICE_CURRENCIES = [...EVENT_CURRENCIES, 'EUR'];

export const DEFAULT_CURRENCY = 'EGP';

export function eventCurrencyOr(value) {
  const c = String(value || '').toUpperCase();
  return EVENT_CURRENCIES.includes(c) ? c : DEFAULT_CURRENCY;
}

export async function eventCurrency(db, eventId) {
  const { rows } = await db.query('SELECT currency FROM event_payment_settings WHERE event_id = $1', [eventId]);
  return rows[0]?.currency || DEFAULT_CURRENCY;
}
