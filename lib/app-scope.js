// lib/app-scope.js — what a branded build of the attendee app may see.
//
// The app sends its key as X-App-Id. The scope is that app's tenant, or its one
// event in single mode; every sign-in list goes through inScope(), so a branded
// app never shows another organizer's event even to someone registered for both.
// No header, or a key we do not know, is evenclo's own app: no limit.
// Read from the row whatever the white-label switch says: turning the switch
// off must not widen what a client's app shows.
export async function appScope(pool, req) {
  const key = String(req.get('x-app-id') || '').slice(0, 64);
  if (!key) return null;
  const { rows } = await pool.query(`SELECT tenant_id, mode, event_id FROM branded_apps WHERE app_key = $1`, [key]);
  return rows[0] || null;
}

export const inScope = (scope, tenantId, eventId) => !scope
  || (scope.tenant_id === tenantId && (scope.mode !== 'single' || scope.event_id === eventId));
