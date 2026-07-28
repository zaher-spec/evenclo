// lib/meta/require-meta-enabled.js
// Gate that blocks the Meta module for tenants whose feature toggle is off.
// Expects req.tenantId to be set by evenclo's Bearer auth middleware.
export function makeRequireMetaEnabled(db) {
  return async function requireMetaEnabled(req, res, next) {
    try {
      const { rows } = await db.query(
        'SELECT meta_enabled FROM tenants WHERE id = $1',
        [req.tenantId],
      );
      if (!rows[0] || rows[0].meta_enabled !== true) {
        return res.status(403).json({ error: 'meta_disabled' });
      }
      return next();
    } catch (e) {
      return next(e);
    }
  };
}
