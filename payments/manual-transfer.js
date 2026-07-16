import crypto from 'crypto';

// Bank transfer — an offline "gateway".
//
// It conforms to the same adapter interface as Paymob, which is the point: the
// checkout route, order creation, invoice numbering and hold expiry all work
// unchanged. What it cannot do is settle itself.
//
// THE IMPORTANT DIFFERENCE: for Paymob the webhook is the source of truth. Here
// there is no webhook. Settlement is a human action, so verifyWebhook() always
// refuses and the order only moves to `paid` via the organizer's explicit
// reconcile action, which writes an audit_log row naming who did it and against
// which proof.
//
// Q3: booth prices are 10-100x a ticket and Egyptian card limits make full card
// payment unrealistic for B2B floor space, so this is not a fallback — for many
// tenants it will be the primary path.

export const provider = 'manual_transfer';
export const label = 'Bank transfer';
// Unlike Paymob (EGP only, because the Intention currency must match the
// integration ID), a wire settles in whatever currency the account holds. A USD
// account can take a USD-listed package directly — no FX, no rate to snapshot.
export const currencies = ['EGP', 'USD', 'EUR', 'SAR', 'AED'];

// A wire is not a card: 30 minutes is meaningless. The vendor needs to raise a
// PO, get it approved and reach their bank.
export const holdMinutes = 7 * 24 * 60;

export const fields = [
  { key: 'accounts', label: 'Bank accounts', secret: false, required: true, type: 'json',
    hint: 'One per currency you can receive. Shown to the buyer on the payment instructions page.' },
  { key: 'instructions', label: 'Payment instructions', secret: false, required: false, type: 'text',
    hint: 'Optional. Anything else the buyer needs — reference format, finance contact, cut-off times.' },
];

// Not secrets in the cryptographic sense, but they still route money, so they
// live in credentials_enc like every other provider's config rather than being
// special-cased into a new table.
export function validateConfig(creds, opts = {}) {
  const c = creds || {};
  let accounts = c.accounts;
  if (typeof accounts === 'string') {
    try { accounts = JSON.parse(accounts); } catch { return { ok: false, error: 'Bank accounts must be valid JSON' }; }
  }
  if (!Array.isArray(accounts) || !accounts.length) {
    return { ok: false, error: 'Add at least one bank account for buyers to transfer to' };
  }
  const seen = new Set();
  for (const a of accounts) {
    if (!String(a.bank_name || '').trim()) return { ok: false, error: 'Every account needs a bank name' };
    if (!String(a.account_name || '').trim()) return { ok: false, error: 'Every account needs an account holder name' };
    if (!String(a.iban || a.account_number || '').trim()) return { ok: false, error: 'Every account needs an IBAN or account number' };
    const cur = String(a.currency || '').toUpperCase();
    if (!currencies.includes(cur)) return { ok: false, error: `Unsupported currency "${a.currency}"` };
    // Two accounts in one currency means the buyer has to guess which to use.
    if (seen.has(cur)) return { ok: false, error: `You have two ${cur} accounts — the buyer would not know which to pay` };
    seen.add(cur);
  }
  return { ok: true, mode: opts.mode || 'live', accounts: accounts.length };
}

// Nothing to reach. Returning ok:true is honest here — the config either
// parses or it doesn't, and validateConfig already said so.
export async function testConnection(creds) {
  const v = validateConfig(creds);
  return v.ok ? { ok: true, accounts: v.accounts, note: 'No gateway to test — bank details are shown to the buyer as-is.' }
              : { ok: false, error: v.error };
}

export function accountFor(creds, currency) {
  let accounts = (creds || {}).accounts;
  if (typeof accounts === 'string') { try { accounts = JSON.parse(accounts); } catch { accounts = []; } }
  const want = String(currency || '').toUpperCase();
  return (accounts || []).find(a => String(a.currency).toUpperCase() === want) || null;
}

// No gateway handoff. The "redirect" is our own instructions page, which shows
// the account for the order's currency plus the invoice reference to quote.
export async function createCheckout({ creds, currency, amount, merchantOrderId, origin }) {
  const acct = accountFor(creds, currency);
  if (!acct) {
    // Better to fail loudly at checkout than to send someone a proforma with no
    // account on it.
    throw new Error(`No bank account configured for ${currency}. Add one in Payment methods.`);
  }
  if (!(Number(amount) > 0)) throw new Error('Bank transfer needs a positive amount');
  return {
    redirect_url: `${origin || ''}/pay/transfer/${encodeURIComponent(merchantOrderId)}`,
    provider_ref: String(merchantOrderId),
    // Surfaced on the instructions page and the proforma.
    instructions: { account: acct, note: (creds || {}).instructions || null },
  };
}

// There is no webhook. If something ever POSTs here, it is not a bank.
export function verifyWebhook() {
  return { ok: false, matched: false, error: 'Bank transfer has no webhook — settlement is a manual reconcile action' };
}

// Q8: the vendor claims their own payment against their own order, so there is
// nothing to fuzzy-match in the common case. This only scores the leftovers —
// a transfer that arrived with no claim attached. Egyptian bank statements
// truncate references, so this suggests, it never decides.
export function scoreProofMatch(order, claim) {
  let score = 0;
  const reasons = [];
  const claimed = Number(claim.amount_claimed);
  const total = Number(order.total);
  if (claimed && total) {
    if (Math.abs(claimed - total) < 0.01) { score += 50; reasons.push('amount matches exactly'); }
    else if (Math.abs(claimed - total) / total < 0.02) { score += 20; reasons.push('amount within 2%'); }
    else reasons.push(`amount differs: claimed ${claimed}, owed ${total}`);
  }
  const ref = String(claim.reference || '').replace(/[\s-]+/g, '').toLowerCase();
  // payment_reference is issued at checkout; invoice_number only exists after
  // settlement, so it is useless for matching an incoming transfer.
  const ours = [order.payment_reference, order.invoice_number]
    .filter(Boolean).map(x => String(x).replace(/[\s-]+/g, '').toLowerCase());
  // Banks truncate: containment either way still counts.
  if (ref && ours.some(o => ref.includes(o) || o.includes(ref))) { score += 40; reasons.push('payment reference present'); }
  if (claim.transfer_date && order.created_at) {
    const days = (new Date(claim.transfer_date) - new Date(order.created_at)) / 86400000;
    if (days >= -1 && days <= 14) { score += 10; reasons.push('transfer date within the hold window'); }
    else reasons.push('transfer date outside the hold window');
  }
  return { score, reasons, confident: score >= 90 };
}

export function newIdempotencyKey() { return crypto.randomUUID(); }

export async function refund() {
  throw new Error('Bank transfers are refunded outside evenclo — record it against the order instead');
}
