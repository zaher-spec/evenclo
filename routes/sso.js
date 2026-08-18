// routes/sso.js
// Single sign-on for tenant staff, through WorkOS -- SAML and OIDC both, since
// WorkOS normalises either into one authorize/token/profile flow. Talked to
// with native fetch, no SDK: the same call lib/meta/ makes about Facebook, and
// one fewer dependency to answer for in a security review.
//
// Mounted by server.js ONLY when WORKOS_API_KEY and WORKOS_CLIENT_ID are set
// (the assertMetaConfig pattern), so a deploy without the keys is inert.
//
// The trust boundaries, each held in one place:
//   - Which IdP a login goes to is OUR row (tenant_sso_connections), looked up
//     by email domain -- never anything the browser sends beyond the address.
//   - `state` is a 10-minute signed JWT. Without it, an attacker can complete
//     their own IdP login in a victim's browser (login CSRF) and have the
//     victim working inside the attacker's account.
//   - NO just-in-time provisioning. The profile must match an EXISTING user of
//     the connection's tenant, matched on lower(email). The invitation flow
//     stays the only door users are created through, so connecting an IdP can
//     never silently widen who has access -- the IdP authenticates, evenclo
//     authorizes.
//   - An unknown domain gets the same answer as a real one. Which companies
//     use SSO is a list of who our enterprise customers are, and this endpoint
//     must not become the probe for it.
import express from 'express';
import jwt from 'jsonwebtoken';
import { issueToken, getJwtSecret } from '../auth.js';
import { rateLimitMiddleware } from '../bot-protection.js';
import { auditLog } from '../audit.js';

const WORKOS = 'https://api.workos.com';

export function ssoConfigured() {
  return !!(process.env.WORKOS_API_KEY && process.env.WORKOS_CLIENT_ID);
}

export default function ssoRoutes(pool) {
  const router = express.Router();

  const startLimiter = rateLimitMiddleware(pool, { name: 'sso-start', limit: 20, windowSec: 600 });

  const stateSign = (connectionId) =>
    jwt.sign({ type: 'sso_state', c: connectionId }, getJwtSecret(), { expiresIn: '10m' });
  const stateRead = (t) => {
    try {
      const p = jwt.verify(String(t || ''), getJwtSecret());
      return p.type === 'sso_state' ? p : null;
    } catch { return null; }
  };

  const callbackUrl = (req) => {
    const host = req.get('x-forwarded-host') || req.get('host');
    return (process.env.DASHBOARD_ORIGIN || `https://${host}`) + '/dashboard/api/sso/callback';
  };

  // Step 1: the email's domain picks the connection; WorkOS takes it from
  // there. A GET because the login page navigates here -- the redirect chain
  // has to survive a top-level navigation, which fetch+JSON would not.
  router.get('/sso/start', startLimiter, async (req, res, next) => {
    try {
      const email = String(req.query.email || '').trim().toLowerCase();
      const domain = email.split('@')[1] || '';
      const { rows } = domain ? await pool.query(
        `SELECT * FROM tenant_sso_connections WHERE lower(email_domain) = $1 LIMIT 1`, [domain])
        : { rows: [] };
      if (!rows[0]) {
        // Same shape and same destination as a wrong password: back to the
        // login page with a generic note. Never "no SSO configured for X".
        return res.redirect('/dashboard.html?sso=unknown');
      }
      const u = new URL(WORKOS + '/sso/authorize');
      // The mapping column accepts either grain WorkOS routes by: a connection
      // (conn_..., one IdP) or an organization (org_..., which WorkOS resolves
      // to its connection -- and which is what their staging Test Organization
      // hands you). The id's own prefix says which parameter it is.
      const woId = rows[0].workos_connection_id;
      u.searchParams.set(woId.startsWith('org_') ? 'organization' : 'connection', woId);
      u.searchParams.set('client_id', process.env.WORKOS_CLIENT_ID);
      u.searchParams.set('redirect_uri', callbackUrl(req));
      u.searchParams.set('response_type', 'code');
      u.searchParams.set('state', stateSign(woId));
      res.redirect(u.toString());
    } catch (err) { next(err); }
  });

  // Step 2: the IdP said yes; now evenclo decides. The code is exchanged
  // server-to-server (the API key never leaves here), and the profile has to
  // land on an existing, active user of the connection's own tenant.
  router.get('/sso/callback', async (req, res, next) => {
    try {
      const state = stateRead(req.query.state);
      if (!state || !req.query.code) return res.redirect('/dashboard.html?sso=failed');

      // Form-encoded, not JSON: /sso/token is modeled on the OAuth 2.0 token
      // endpoint and that is the contract it documents. The code is valid for
      // ten minutes and single-use.
      const tr = await fetch(WORKOS + '/sso/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: process.env.WORKOS_CLIENT_ID,
          client_secret: process.env.WORKOS_API_KEY,
          grant_type: 'authorization_code',
          code: String(req.query.code),
        }).toString(),
      });
      if (!tr.ok) return res.redirect('/dashboard.html?sso=failed');
      const { profile } = await tr.json();
      const email = String(profile?.email || '').trim().toLowerCase();

      // The id in the state is the one the login STARTED with; the profile
      // must come back from that same connection or organization, or a second
      // tenant's IdP response could be replayed into the first's mapping. This
      // is the check the WorkOS docs call mandatory ("always validate the
      // returned profile's organization ID... unsafe to validate using email
      // domains") -- the domain only ROUTES a login, it never authorizes one.
      const cameBack = state.c.startsWith('org_') ? profile?.organization_id : profile?.connection_id;
      if (!email || cameBack !== state.c) {
        return res.redirect('/dashboard.html?sso=failed');
      }
      const { rows: [conn] } = await pool.query(
        `SELECT * FROM tenant_sso_connections WHERE workos_connection_id = $1`, [state.c]);
      if (!conn) return res.redirect('/dashboard.html?sso=failed');

      const { rows: [user] } = await pool.query(
        `SELECT * FROM users WHERE tenant_id = $1 AND lower(email) = $2 LIMIT 1`,
        [conn.tenant_id, email]);
      if (!user || user.is_active === false) {
        // The IdP vouched for them; evenclo has no account for them. No JIT:
        // they are told to ask their admin for an invite, and the refusal is
        // on the trail because it is exactly what an access review looks for.
        auditLog(pool, null, { tenantId: conn.tenant_id, action: 'auth.sso_refused',
          meta: { email, reason: user ? 'deactivated' : 'no_account' } });
        return res.redirect('/dashboard.html?sso=noaccount');
      }

      // SSO satisfies MFA: the IdP's own factors stand in for TOTP, which is
      // the entire point of an organization bringing its identity provider.
      issueToken(res, { type: 'tenant_user', id: user.id, tenant_id: user.tenant_id, role: user.role }, req);
      auditLog(pool, { id: user.id, tenant_id: user.tenant_id }, {
        action: 'auth.sso_login', targetType: 'user', targetId: user.id, meta: { email } });
      res.redirect('/dashboard.html');
    } catch (err) { next(err); }
  });

  return router;
}
