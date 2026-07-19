// routes/invitations.js — admin API for the invitation workflow.
// Mounted at /dashboard/api. Depends only on auth + the invitations lib.
import express from 'express';
import { roleGate } from '../auth.js';
import {
  createInvitations, sendInvitation, getInviteTemplate,
  DEFAULT_INVITATION_TEMPLATE, DEFAULT_INVITED_CONFIRMATION_TEMPLATE,
} from '../invitations.js';
import { waConfigured } from '../whatsapp.js';

const MODES = ['auto_confirm', 'redirect_form'];

export default function invitationsRoutes(pool) {
  const router = express.Router();
  const adminOnly = roleGate(pool, (req, role) => role === 'owner' || role === 'admin');

  const ownEvent = async (eventId, tenantId) => {
    const { rows } = await pool.query(`SELECT * FROM events WHERE id=$1 AND tenant_id=$2`, [eventId, tenantId]);
    return rows[0] || null;
  };
  const audit = async (req, eventId, action, targetId, meta) => {
    try {
      await pool.query(
        `INSERT INTO audit_log (tenant_id, event_id, user_id, action, target_type, target_id, meta)
         VALUES ($1,$2,$3,$4,'invitation',$5,$6)`,
        [req.user.tenant_id, eventId || null, req.user.id || null, action, targetId || null, JSON.stringify(meta || {})]);
    } catch (e) { console.error('audit_log write failed:', e.message); }
  };

  // Parse a bulk paste/CSV: "Name, email, [phone]" per line, or just an email.
  function parseBulk(text) {
    const out = [];
    for (const line of String(text || '').split(/\r?\n/)) {
      const t = line.trim();
      if (!t) continue;
      const parts = t.split(/[,;\t]/).map(s => s.trim()).filter(Boolean);
      const email = parts.find(p => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(p));
      if (!email) continue;
      const rest = parts.filter(p => p !== email);
      const phone = rest.find(p => /^[+()\d][\d\s()+-]{5,}$/.test(p)) || null;
      const full_name = rest.find(p => p !== phone) || null;
      out.push({ full_name, email, phone });
    }
    return out;
  }

  const counts = async (eventId) => {
    const { rows } = await pool.query(
      `SELECT status, count(*)::int n FROM event_invitations WHERE event_id=$1 GROUP BY status`, [eventId]);
    const by = Object.fromEntries(rows.map(r => [r.status, r.n]));
    return { total: rows.reduce((s, r) => s + r.n, 0), pending: by.pending||0, sent: by.sent||0,
             accepted: by.accepted||0, declined: by.declined||0, failed: by.failed||0 };
  };

  // Make sure the two templates exist as rows so they also appear in the email
  // editor. Idempotent; a no-op once seeded (migration seeds existing events).
  async function ensureTemplates(eventId) {
    for (const t of [DEFAULT_INVITATION_TEMPLATE, DEFAULT_INVITED_CONFIRMATION_TEMPLATE]) {
      await pool.query(
        `INSERT INTO email_templates (event_id, key, name, subject, body_html)
         VALUES ($1,$2,$3,$4,$5) ON CONFLICT (event_id, key) WHERE key IS NOT NULL DO NOTHING`,
        [eventId, t.key, t.name, t.subject, t.body_html]);
    }
  }

  // ── list + settings ─────────────────────────────────────
  router.get('/events/:eventId/invitations', adminOnly, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      await ensureTemplates(ev.id);
      const { rows } = await pool.query(
        `SELECT i.*, r.status AS registrant_status
           FROM event_invitations i LEFT JOIN registrants r ON r.id = i.registrant_id
          WHERE i.event_id=$1 ORDER BY i.created_at DESC`, [ev.id]);
      res.json({
        invitation_mode: ev.invitation_mode || 'auto_confirm',
        whatsapp_enabled: !!ev.whatsapp_enabled && waConfigured(),
        counts: await counts(ev.id),
        invitations: rows,
      });
    } catch (err) { next(err); }
  });

  // ── add (one, array, or bulk text) ──────────────────────
  router.post('/events/:eventId/invitations', adminOnly, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      let list = [];
      if (Array.isArray(req.body.invitees)) list = req.body.invitees;
      else if (typeof req.body.bulk === 'string') list = parseBulk(req.body.bulk);
      else if (req.body.email) list = [{ full_name: req.body.full_name, email: req.body.email, phone: req.body.phone }];
      if (!list.length) return res.status(400).json({ error: 'Add at least one name and email.' });

      const result = await createInvitations(pool, ev.id, list, req.user.id);
      await audit(req, ev.id, 'invitation.added', null, { created: result.created.length, updated: result.updated.length, skipped: result.skipped.length });
      res.status(201).json({
        added: result.created.length, updated: result.updated.length,
        skipped: result.skipped, counts: await counts(ev.id),
      });
    } catch (err) { next(err); }
  });

  // ── send (email or whatsapp) to selected ids or all sendable ─
  router.post('/events/:eventId/invitations/send', adminOnly, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const channel = req.body.channel === 'whatsapp' ? 'whatsapp' : 'email';

      let rows;
      if (Array.isArray(req.body.ids) && req.body.ids.length) {
        ({ rows } = await pool.query(
          `SELECT * FROM event_invitations WHERE event_id=$1 AND id = ANY($2::uuid[])`, [ev.id, req.body.ids]));
      } else {
        // Default: everyone not yet accepted/declined (pending, failed, or re-send sent).
        ({ rows } = await pool.query(
          `SELECT * FROM event_invitations WHERE event_id=$1 AND status IN ('pending','sent','failed')`, [ev.id]));
      }
      if (!rows.length) return res.json({ sent: 0, failed: 0, total: 0 });

      let sent = 0, failed = 0; const errors = [];
      for (const inv of rows) {
        const r = await sendInvitation(pool, ev, inv, channel);
        if (r.ok) sent++; else { failed++; if (errors.length < 5) errors.push({ email: inv.email, error: r.error }); }
      }
      await audit(req, ev.id, 'invitation.sent', null, { channel, sent, failed });
      res.json({ sent, failed, total: rows.length, errors, counts: await counts(ev.id) });
    } catch (err) { next(err); }
  });

  router.post('/events/:eventId/invitations/:id/resend', adminOnly, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { rows } = await pool.query(`SELECT * FROM event_invitations WHERE id=$1 AND event_id=$2`, [req.params.id, ev.id]);
      if (!rows.length) return res.status(404).json({ error: 'Invitation not found' });
      const r = await sendInvitation(pool, ev, rows[0], req.body.channel === 'whatsapp' ? 'whatsapp' : 'email');
      res.json(r.ok ? { ok: true } : { ok: false, error: r.error });
    } catch (err) { next(err); }
  });

  router.delete('/events/:eventId/invitations/:id', adminOnly, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { rowCount } = await pool.query(`DELETE FROM event_invitations WHERE id=$1 AND event_id=$2`, [req.params.id, ev.id]);
      if (!rowCount) return res.status(404).json({ error: 'Invitation not found' });
      await audit(req, ev.id, 'invitation.deleted', req.params.id, {});
      res.json({ ok: true });
    } catch (err) { next(err); }
  });

  // ── settings (the accept-flow toggle) ───────────────────
  router.patch('/events/:eventId/invitations/settings', adminOnly, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      if (!MODES.includes(req.body.invitation_mode)) return res.status(400).json({ error: 'Unknown mode.' });
      await pool.query(`UPDATE events SET invitation_mode=$2 WHERE id=$1`, [ev.id, req.body.invitation_mode]);
      await audit(req, ev.id, 'invitation.settings', null, { invitation_mode: req.body.invitation_mode });
      res.json({ ok: true, invitation_mode: req.body.invitation_mode });
    } catch (err) { next(err); }
  });

  // ── the two editable templates ──────────────────────────
  router.get('/events/:eventId/invitations/templates', adminOnly, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      res.json({
        invitation: await getInviteTemplate(pool, ev.id, 'invitation', DEFAULT_INVITATION_TEMPLATE),
        invited_confirmation: await getInviteTemplate(pool, ev.id, 'invited_confirmation', DEFAULT_INVITED_CONFIRMATION_TEMPLATE),
      });
    } catch (err) { next(err); }
  });

  router.put('/events/:eventId/invitations/templates/:key', adminOnly, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const key = req.params.key;
      if (!['invitation', 'invited_confirmation'].includes(key)) return res.status(400).json({ error: 'Unknown template.' });
      const { subject, body_html } = req.body;
      if (!subject || !body_html) return res.status(400).json({ error: 'Subject and body are required.' });
      const name = key === 'invitation' ? 'Invitation' : 'Invitation confirmed';
      const { rows } = await pool.query(
        `INSERT INTO email_templates (event_id, key, name, subject, body_html)
         VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (event_id, key) WHERE key IS NOT NULL DO UPDATE SET subject=$4, body_html=$5, updated_at=now()
         RETURNING subject, body_html`, [ev.id, key, name, subject, body_html]);
      res.json(rows[0]);
    } catch (err) { next(err); }
  });

  return router;
}
