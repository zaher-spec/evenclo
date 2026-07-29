// jobs/meta-token-health.js
// Validates each Meta connection's token and updates its status. Run on a
// schedule via Cloud Scheduler (same mechanism as evenclo's scheduled emails),
// e.g. an authenticated internal route that calls runMetaTokenHealth(db).
import { debugToken } from '../lib/meta/oauth.js';
import { getDecryptedToken, markConnectionStatus } from '../lib/meta/connections.js';

const EXPIRY_WARN_DAYS = 7;
const DAY_MS = 86400000;

export async function runMetaTokenHealth(db) {
  const { rows } = await db.query(
    "SELECT tenant_id FROM meta_connections WHERE status IN ('active','error')",
  );

  const results = [];
  for (const { tenant_id: tenantId } of rows) {
    try {
      const token = await getDecryptedToken(db, tenantId);
      if (!token) {
        await markConnectionStatus(db, tenantId, 'revoked', 'no stored token');
        results.push({ tenantId, status: 'revoked' });
        continue;
      }

      const info = await debugToken(token);
      if (!info || info.is_valid === false) {
        await markConnectionStatus(db, tenantId, 'expired', 'token no longer valid');
        results.push({ tenantId, status: 'expired' });
        continue;
      }

      let status = 'active';
      let detail = null;
      const expSecs = info.expires_at;
      if (expSecs && expSecs > 0) {
        const daysLeft = (expSecs * 1000 - Date.now()) / DAY_MS;
        if (daysLeft <= 0) {
          status = 'expired';
          detail = 'expired';
        } else if (daysLeft <= EXPIRY_WARN_DAYS) {
          detail = `expiring in ${Math.floor(daysLeft)}d`;
        }
      }

      await markConnectionStatus(db, tenantId, status, detail);
      results.push({ tenantId, status, detail });
    } catch (e) {
      await markConnectionStatus(db, tenantId, 'error', e.message);
      results.push({ tenantId, status: 'error', detail: e.message });
    }
  }
  return results;
}
