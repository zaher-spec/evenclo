// routes/whatsapp-connect.js
// A tenant connects their own WhatsApp Business number. Mounted at
// /dashboard/api. Owner/admin only — this stores a credential.
//
// Two ways in, one destination (tenant_whatsapp_connections):
//   MANUAL  — the tenant creates a system user in their own Meta Business
//             Manager and pastes its permanent token + WABA id. Works today.
//   SIGNUP  — Meta Embedded Signup. One click, no token ever shown to the
//             tenant. Needs the evenclo Meta app to hold whatsapp_business_*
//             permissions (App Review) and a Login-for-Business config id.
//
// The plaintext token is written once (encrypted) and never read back out.

import express from 'express';
import { requireTenantUser, roleGate, can } from '../auth.js';
import { encryptJson, isEncryptionConfigured } from '../crypto-util.js';
import {
  getConnection, getConnectionPublic, connectionToken, markConnectionStatus,
  platformConfigured,
} from '../lib/whatsapp/credentials.js';
import {
  verifyCredentials, listPhoneNumbers, subscribeAppToWaba, unsubscribeAppFromWaba,
  registerPhoneNumber, buildSignupUrl, exchangeSignupCode, inspectToken, getWaba,
  newState, embeddedSignupConfigured, missingEmbeddedSignupConfig,
} from '../lib/whatsapp/onboarding.js';
import { auditLog } from '../audit.js';

export default function whatsappConnectRoutes(pool) {
  const router = express.Router();

  const adminOnly = roleGate(pool, (req, role) => can.admin(role));

  // A thin shim over audit.js#auditLog -- the call sites keep their local
  // signature, the INSERT lives in exactly one file. The middleware in
  // server.js is the coverage floor; these calls are the rich entries.
  const audit = (req, action, meta) =>
    auditLog(pool, req.user, { action, targetType: 'whatsapp_connection', targetId: req.user.tenant_id, meta });

  // Replace the tenant's number list with what Meta currently reports.
  // The unique index on phone_number_id is what stops one tenant adopting a
  // number another tenant already connected — surfaced as a clear error.
  async function syncNumbers(conn, numbers) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`DELETE FROM tenant_whatsapp_numbers WHERE connection_id = $1`, [conn.id]);
      for (const [i, n] of numbers.entries()) {
        await client.query(
          `INSERT INTO tenant_whatsapp_numbers
             (connection_id, tenant_id, phone_number_id, display_phone_number, verified_name,
              quality_rating, status, is_default)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [conn.id, conn.tenant_id, String(n.id), n.display_phone_number || null,
           n.verified_name || null, n.quality_rating || null,
           n.code_verification_status || n.status || null, i === 0]);
      }
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      if (e.code === '23505') {
        throw new Error('One of those numbers is already connected to a different evenclo account.');
      }
      throw e;
    } finally { client.release(); }
  }

  async function saveConnection(req, { wabaId, businessId, token, source, tokenExpiresAt, label }) {
    const { rows } = await pool.query(
      `INSERT INTO tenant_whatsapp_connections
         (tenant_id, label, waba_id, business_id, credentials_enc, token_type, expires_at,
          source, status, connected_by, last_validated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'active',$9, now())
       ON CONFLICT (tenant_id) DO UPDATE SET
         label = EXCLUDED.label, waba_id = EXCLUDED.waba_id, business_id = EXCLUDED.business_id,
         credentials_enc = EXCLUDED.credentials_enc, token_type = EXCLUDED.token_type,
         expires_at = EXCLUDED.expires_at, source = EXCLUDED.source, status = 'active',
         error_detail = NULL, connected_by = EXCLUDED.connected_by,
         last_validated_at = now(), updated_at = now()
       RETURNING *`,
      [req.user.tenant_id, label || null, wabaId, businessId || null,
       encryptJson({ access_token: token }), tokenExpiresAt ? 'user' : 'permanent',
       tokenExpiresAt || null, source, req.user.id]);
    return rows[0];
  }

  // ── status ───────────────────────────────────────────────
  router.get('/whatsapp/connection', requireTenantUser, async (req, res, next) => {
    try {
      const { rows: [tenant] } = await pool.query(
        `SELECT whatsapp_shared_number_allowed FROM tenants WHERE id = $1`, [req.user.tenant_id]);
      res.json({
        connection: await getConnectionPublic(pool, req.user.tenant_id),
        embedded_signup_available: embeddedSignupConfigured(),
        embedded_signup_missing: missingEmbeddedSignupConfig(),
        encryption_ready: isEncryptionConfigured(),
        shared_number_allowed: !!(tenant && tenant.whatsapp_shared_number_allowed),
        shared_number_configured: platformConfigured(),
      });
    } catch (e) { next(e); }
  });

  // ── manual: verify + store ───────────────────────────────
  router.post('/whatsapp/connection', adminOnly, async (req, res, next) => {
    try {
      if (!isEncryptionConfigured()) {
        return res.status(500).json({ error: 'Server encryption key not configured (PAYMENT_ENC_KEY).' });
      }
      const token = String(req.body.access_token || '').trim();
      const wabaId = String(req.body.waba_id || '').trim() || null;
      if (!token) return res.status(400).json({ error: 'access_token is required' });

      // Never store something we haven't proven works — otherwise the failure
      // surfaces later as a dead campaign instead of here, on this form.
      const v = await verifyCredentials({ token, wabaId });
      if (!v.ok) return res.status(400).json({ error: v.error });

      const conn = await saveConnection(req, {
        wabaId: v.wabaId, token, source: 'manual',
        tokenExpiresAt: v.tokenExpiresAt, label: req.body.label || v.wabaName,
      });
      try { await syncNumbers(conn, v.numbers); }
      catch (e) {
        await pool.query(`DELETE FROM tenant_whatsapp_connections WHERE id = $1`, [conn.id]);
        return res.status(409).json({ error: e.message });
      }
      // Without this we never receive their delivery receipts or template
      // approvals. Non-fatal: the connection still sends.
      let subscribed = true;
      try { await subscribeAppToWaba(token, v.wabaId); }
      catch (e) { subscribed = false; }

      await audit(req, 'whatsapp.connected', { source: 'manual', waba_id: v.wabaId, subscribed });
      res.status(201).json({
        connection: await getConnectionPublic(pool, req.user.tenant_id),
        subscribed,
        warning: subscribed ? null : 'Connected, but evenclo could not subscribe to your account’s webhooks — delivery receipts and template approvals may not update automatically.',
      });
    } catch (e) { next(e); }
  });

  // ── embedded signup: start ───────────────────────────────
  router.get('/whatsapp/connection/signup-url', adminOnly, async (req, res, next) => {
    try {
      if (!embeddedSignupConfigured()) {
        return res.status(501).json({
          error: 'Embedded Signup is not configured on this server.',
          missing: missingEmbeddedSignupConfig(),
        });
      }
      const state = newState();
      await pool.query(
        `INSERT INTO whatsapp_signup_states (state, tenant_id, user_id, return_to) VALUES ($1,$2,$3,$4)`,
        [state, req.user.tenant_id, req.user.id, req.body?.return_to || req.query.return_to || null]);
      res.json({ url: buildSignupUrl(state) });
    } catch (e) { next(e); }
  });

  // ── embedded signup: callback ────────────────────────────
  // Meta redirects the admin's BROWSER here, so this answers with HTML, not
  // JSON. It is deliberately not role-gated: the state nonce is the authority,
  // and it was minted by an admin in this tenant.
  router.get('/whatsapp/connection/callback', async (req, res) => {
    const done = (ok, message) => res.status(ok ? 200 : 400).send(
      `<!doctype html><meta charset="utf-8"><title>WhatsApp</title>
       <body style="font:15px -apple-system,'Segoe UI',Roboto,sans-serif;padding:40px;max-width:520px;margin:0 auto;color:#2a2140">
       <h2 style="color:${ok ? '#1f9d68' : '#d6335a'}">${ok ? 'WhatsApp connected' : 'Connection failed'}</h2>
       <p>${String(message).replace(/[<>&]/g, '')}</p>
       <p><a href="/whatsapp.html" style="color:#624185;font-weight:700">Back to WhatsApp settings</a></p>
       <script>try{window.opener&&window.opener.postMessage({evencloWhatsApp:${ok ? 'true' : 'false'}},'*')}catch(e){}</script>`);
    try {
      if (req.query.error) return done(false, req.query.error_description || req.query.error);
      const code = String(req.query.code || '');
      const state = String(req.query.state || '');
      if (!code || !state) return done(false, 'Meta did not return an authorization code.');

      // One-shot: consume the nonce so a replayed callback cannot re-connect.
      const { rows: [st] } = await pool.query(
        `DELETE FROM whatsapp_signup_states WHERE state = $1 AND expires_at > now() RETURNING *`, [state]);
      if (!st) return done(false, 'This connection link has expired. Start again from WhatsApp settings.');

      const tok = await exchangeSignupCode(code);
      if (!tok || !tok.access_token) return done(false, 'Meta did not return an access token.');

      const info = await inspectToken(tok.access_token);
      const wabaId = info.wabaIds[0];
      if (!wabaId) return done(false, 'No WhatsApp Business Account was shared with evenclo during signup.');

      const [waba, numbers] = await Promise.all([
        getWaba(tok.access_token, wabaId).catch(() => ({})),
        listPhoneNumbers(tok.access_token, wabaId).catch(() => []),
      ]);

      const fakeReq = { user: { tenant_id: st.tenant_id, id: st.user_id } };
      const conn = await saveConnection(fakeReq, {
        wabaId, businessId: waba.owner_business_info?.id || null,
        token: tok.access_token, source: 'embedded_signup',
        tokenExpiresAt: info.expiresAt, label: waba.name || null,
      });
      try { await syncNumbers(conn, numbers); }
      catch (e) {
        await pool.query(`DELETE FROM tenant_whatsapp_connections WHERE id = $1`, [conn.id]);
        return done(false, e.message);
      }
      try { await subscribeAppToWaba(tok.access_token, wabaId); } catch (e) { /* non-fatal */ }

      done(true, numbers.length
        ? `${numbers.length} number${numbers.length > 1 ? 's are' : ' is'} ready to send.`
        : 'No numbers on this account yet — add one in Meta Business Manager, then re-sync.');
    } catch (e) {
      done(false, e.message || 'Something went wrong.');
    }
  });

  // ── re-sync numbers from Meta ────────────────────────────
  router.post('/whatsapp/connection/sync', adminOnly, async (req, res, next) => {
    try {
      const conn = await getConnection(pool, req.user.tenant_id);
      if (!conn) return res.status(404).json({ error: 'No WhatsApp account connected.' });
      let numbers;
      try { numbers = await listPhoneNumbers(connectionToken(conn), conn.waba_id); }
      catch (e) {
        await markConnectionStatus(pool, conn.id, 'error', e.message);
        return res.status(400).json({ error: e.message });
      }
      await syncNumbers(conn, numbers);
      await markConnectionStatus(pool, conn.id, 'active', null);
      res.json({ connection: await getConnectionPublic(pool, req.user.tenant_id) });
    } catch (e) { next(e); }
  });

  // ── register a number for the Cloud API (needs its 2FA PIN) ──
  router.post('/whatsapp/connection/numbers/:phoneNumberId/register', adminOnly, async (req, res, next) => {
    try {
      const conn = await getConnection(pool, req.user.tenant_id);
      if (!conn) return res.status(404).json({ error: 'No WhatsApp account connected.' });
      const { rows } = await pool.query(
        `SELECT 1 FROM tenant_whatsapp_numbers WHERE connection_id = $1 AND phone_number_id = $2`,
        [conn.id, req.params.phoneNumberId]);
      if (!rows.length) return res.status(404).json({ error: 'That number is not on your account.' });
      const pin = String(req.body.pin || '');
      if (!/^\d{6}$/.test(pin)) return res.status(400).json({ error: 'The PIN is the 6-digit two-step verification code for that number.' });
      try { await registerPhoneNumber(connectionToken(conn), req.params.phoneNumberId, pin); }
      catch (e) { return res.status(400).json({ error: e.message }); }
      await audit(req, 'whatsapp.number.registered', { phone_number_id: req.params.phoneNumberId });
      res.json({ registered: true });
    } catch (e) { next(e); }
  });

  // ── disconnect ───────────────────────────────────────────
  router.delete('/whatsapp/connection', adminOnly, async (req, res, next) => {
    try {
      const conn = await getConnection(pool, req.user.tenant_id);
      if (!conn) return res.status(404).json({ error: 'No WhatsApp account connected.' });
      try { await unsubscribeAppFromWaba(connectionToken(conn), conn.waba_id); } catch (e) { /* best effort */ }
      // Switch WhatsApp off across the tenant, not just on events naming one of
      // these numbers — an event with no explicit number was sending on the
      // connection's default and would otherwise stay "enabled" with nothing
      // behind it, still showing the consent checkbox on its form.
      await pool.query(
        `UPDATE events SET whatsapp_number_id = NULL, whatsapp_enabled = false WHERE tenant_id = $1`,
        [req.user.tenant_id]);
      await pool.query(`DELETE FROM tenant_whatsapp_connections WHERE id = $1`, [conn.id]);
      await audit(req, 'whatsapp.disconnected', { waba_id: conn.waba_id });
      res.json({ disconnected: true });
    } catch (e) { next(e); }
  });

  return router;
}
