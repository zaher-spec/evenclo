// lib/meta/connections.js
// Persistence for meta_connections. Every function takes `db` — a node-postgres
// Pool/Client whose query() resolves to { rows }. If evenclo's db helper differs
// (e.g. returns rows directly), adapt these five functions (see META-ADS-PHASE1.md).
import { encryptToken, decryptToken } from './tokens.js';

export async function getConnection(db, tenantId) {
  const { rows } = await db.query(
    'SELECT * FROM meta_connections WHERE tenant_id = $1 LIMIT 1',
    [tenantId],
  );
  return rows[0] || null;
}

export async function upsertConnection(db, tenantId, data) {
  const {
    businessId = null, adAccountId = null, pageId = null, igUserId = null,
    systemUserId = null, accessToken = null, tokenType = null,
    scopes = [], expiresAt = null, connectedBy = null,
  } = data;
  const tokenSecret = accessToken ? encryptToken(accessToken) : null;

  const { rows } = await db.query(
    `INSERT INTO meta_connections
       (tenant_id, business_id, ad_account_id, page_id, ig_user_id, system_user_id,
        token_secret, token_type, scopes, status, expires_at, connected_by,
        connected_at, last_validated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,'active',$10,$11, now(), now())
     ON CONFLICT (tenant_id) DO UPDATE SET
       business_id       = EXCLUDED.business_id,
       ad_account_id     = EXCLUDED.ad_account_id,
       page_id           = EXCLUDED.page_id,
       ig_user_id        = EXCLUDED.ig_user_id,
       system_user_id    = EXCLUDED.system_user_id,
       token_secret      = COALESCE(EXCLUDED.token_secret, meta_connections.token_secret),
       token_type        = EXCLUDED.token_type,
       scopes            = EXCLUDED.scopes,
       status            = 'active',
       expires_at        = EXCLUDED.expires_at,
       connected_by      = EXCLUDED.connected_by,
       last_validated_at = now(),
       error_detail      = NULL
     RETURNING *`,
    [tenantId, businessId, adAccountId, pageId, igUserId, systemUserId,
      tokenSecret, tokenType, JSON.stringify(scopes || []), expiresAt, connectedBy],
  );
  return rows[0];
}

export async function getDecryptedToken(db, tenantId) {
  const conn = await getConnection(db, tenantId);
  if (!conn || !conn.token_secret) return null;
  return decryptToken(conn.token_secret);
}

export async function markConnectionStatus(db, tenantId, status, errorDetail = null) {
  await db.query(
    `UPDATE meta_connections
        SET status = $2, error_detail = $3, last_validated_at = now()
      WHERE tenant_id = $1`,
    [tenantId, status, errorDetail],
  );
}

export async function deleteConnection(db, tenantId) {
  await db.query('DELETE FROM meta_connections WHERE tenant_id = $1', [tenantId]);
}
