import * as paymob from './paymob.js';
import * as paymobLegacy from './paymob-legacy.js';
import * as manualTransfer from './manual-transfer.js';

const REGISTRY = {
  paymob: { ...paymob, implemented: true },
  // Deprecated. Still transacts for anyone who connected before the Intention
  // migration, but hidden from providerCatalog() so it cannot be newly added.
  paymob_legacy: { ...paymobLegacy, implemented: true, deprecated: true },
  // Offline "gateway": conforms to the interface so checkout, invoice numbering
  // and hold expiry work unchanged, but it cannot settle itself (no webhook).
  manual_transfer: { ...manualTransfer, implemented: true },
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
