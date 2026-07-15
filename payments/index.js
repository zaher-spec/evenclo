import * as paymob from './paymob.js';
import * as paymobLegacy from './paymob-legacy.js';
import * as manualTransfer from './manual-transfer.js';

// Stub adapters: they define their config fields + currencies and can be saved
// and validated, but can't transact yet. Phase 2+ will implement them. Keeping
// the interface identical means the Tickets UI and checkout code need no
// special-casing when they're added.
function stub({ provider, label, currencies, fields, note }) {
  return {
    provider, label, currencies, fields,
    implemented: false,
    validateConfig(creds) {
      for (const f of fields) if (f.required && !String((creds || {})[f.key] || '').trim())
        return { ok: false, error: `Missing ${f.label}` };
      return { ok: true };
    },
    async testConnection() { return { ok: false, error: note || `${label} is not available yet` }; },
    async createCheckout() { throw new Error(note || `${label} is not available yet`); },
    verifyWebhook() { return { ok: false }; },
    async refund() { throw new Error('Not implemented'); },
  };
}

const REGISTRY = {
  paymob: { ...paymob, implemented: true },
  // Deprecated. Still transacts for anyone who connected before the Intention
  // migration, but hidden from providerCatalog() so it cannot be newly added.
  paymob_legacy: { ...paymobLegacy, implemented: true, deprecated: true },
  // Offline "gateway": conforms to the interface so checkout, invoice numbering
  // and hold expiry work unchanged, but it cannot settle itself (no webhook).
  manual_transfer: { ...manualTransfer, implemented: true },
  fawry: stub({
    provider: 'fawry', label: 'Fawry (cash / kiosk / cards)', currencies: ['EGP'],
    fields: [
      { key: 'merchant_code', label: 'Merchant code', secret: false, required: true },
      { key: 'security_key', label: 'Security key', secret: true, required: true },
    ],
    note: 'Fawry integration is coming soon',
  }),
  stripe: stub({
    provider: 'stripe', label: 'Stripe (international cards)', currencies: ['USD', 'EGP'],
    fields: [
      { key: 'secret_key', label: 'Secret key (sk_…)', secret: true, required: true },
      { key: 'publishable_key', label: 'Publishable key (pk_…)', secret: false, required: true },
      { key: 'webhook_secret', label: 'Webhook signing secret (whsec_…)', secret: true, required: false },
    ],
    note: 'Stripe integration is coming soon',
  }),
  paypal: stub({
    provider: 'paypal', label: 'PayPal (international)', currencies: ['USD'],
    fields: [
      { key: 'client_id', label: 'Client ID', secret: false, required: true },
      { key: 'client_secret', label: 'Client secret', secret: true, required: true },
    ],
    note: 'PayPal integration is coming soon',
  }),
};

export function getAdapter(provider) {
  const a = REGISTRY[provider];
  if (!a) throw new Error(`Unknown payment provider: ${provider}`);
  return a;
}
export function isValidProvider(p) { return Object.prototype.hasOwnProperty.call(REGISTRY, p); }

// Safe metadata for the admin UI (no secrets, no functions). Deprecated
// adapters are excluded so the UI can't offer them for new connections.
export function providerCatalog() {
  return Object.values(REGISTRY).filter(a => !a.deprecated).map(a => ({
    provider: a.provider, label: a.label, currencies: a.currencies,
    implemented: !!a.implemented,
    hold_minutes: a.holdMinutes || 30,
    settles_via: a.verifyWebhook && a.provider !== 'manual_transfer' ? 'webhook' : 'manual',
    fields: a.fields.map(f => ({ key: f.key, label: f.label, secret: !!f.secret, required: !!f.required, hint: f.hint || null, type: f.type || 'string' })),
  }));
}
