// routes/invitations.js — admin API for the invitation workflow.
// Mounted at /dashboard/api. Depends only on auth + the invitations lib.
import express from 'express';
import { roleGate, can } from '../auth.js';
import {
  createInvitations, sendInvitation, inviteTemplateFor, typeTemplateKey,
} from '../invitations.js';
import { parseCsv } from '../csv-util.js';
import { emailLang } from '../i18n.js';
import { whatsappAvailability } from '../lib/whatsapp/credentials.js';
import { auditLog } from '../audit.js';

const MODES = ['auto_confirm', 'redirect_form'];

export default function invitationsRoutes(pool) {
  const router = express.Router();
  const adminOnly = roleGate(pool, (req, role) => can.admin(role) || (req.method === 'GET' && can.read(role)));

  const ownEvent = async (eventId, tenantId) => {
    const { rows } = await pool.query(`SELECT * FROM events WHERE id=$1 AND tenant_id=$2`, [eventId, tenantId]);
    return rows[0] || null;
  };
  // A thin shim over audit.js#auditLog -- the call sites keep their local
  // signature, the INSERT lives in exactly one file. The middleware in
  // server.js is the coverage floor; these calls are the rich entries.
  const audit = (req, eventId, action, targetId, meta) =>
    auditLog(pool, req.user, { eventId, action, targetType: 'invitation', targetId, meta });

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

  // The types an invitee can be given: the registration form's, never the
  // exhibitor-staff type (public.js refuses that one at /registrants too).
  const eventTypes = async (eventId) => (await pool.query(
    `SELECT t.id, t.name, t.color, t.invitation_mode, t.invitation_wa_template_id,
            EXISTS (SELECT 1 FROM email_templates e WHERE e.event_id = t.event_id AND e.key = 'invitation:' || t.id::text) AS has_template,
            EXISTS (SELECT 1 FROM email_templates e WHERE e.event_id = t.event_id AND e.key = 'invited_confirmation:' || t.id::text) AS has_confirmation
       FROM event_attendee_types t WHERE t.event_id=$1 AND NOT t.is_exhibitor ORDER BY t.sort_order, t.name`, [eventId])).rows;

  // Give each row its attendee_type_id: an id must be one of this event's
  // types; a CSV names the type, matched case-insensitively. A row naming a
  // type that doesn't exist is refused rather than silently left untyped.
  function resolveTypes(list, types) {
    const byId = new Map(types.map(t => [String(t.id), t.id]));
    // A name two types share (events from before names were unique) maps to
    // null, so the row is refused rather than filed under either.
    const byName = new Map();
    for (const t of types) { const k = t.name.trim().toLowerCase(); byName.set(k, byName.has(k) ? null : t.id); }
    const ok = [], bad = [];
    for (const r of list) {
      const id = r.attendee_type_id ? byId.get(String(r.attendee_type_id)) : null;
      const name = String(r.attendee_type || '').trim();
      const byN = name ? byName.get(name.toLowerCase()) : null;
      if (name && byN === null) { bad.push({ email: r.email || '', reason: `two attendee types are called "${name}"; rename one on the registration form` }); continue; }
      if ((r.attendee_type_id && !id) || (name && !byN)) { bad.push({ email: r.email || '', reason: `unknown attendee type "${name || r.attendee_type_id}"` }); continue; }
      ok.push({ ...r, attendee_type_id: id || byN || null });
    }
    return { ok, bad };
  }

  const counts = async (eventId) => {
    const { rows } = await pool.query(
      `SELECT status, count(*)::int n FROM event_invitations WHERE event_id=$1 GROUP BY status`, [eventId]);
    const by = Object.fromEntries(rows.map(r => [r.status, r.n]));
    return { total: rows.reduce((s, r) => s + r.n, 0), pending: by.pending||0, sent: by.sent||0,
             accepted: by.accepted||0, declined: by.declined||0, failed: by.failed||0 };
  };

  // ── list + settings ─────────────────────────────────────
  router.get('/events/:eventId/invitations', adminOnly, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { rows } = await pool.query(
        `SELECT i.*, r.status AS registrant_status
           FROM event_invitations i LEFT JOIN registrants r ON r.id = i.registrant_id
          WHERE i.event_id=$1 ORDER BY i.created_at DESC`, [ev.id]);
      const wa = !!ev.whatsapp_enabled && (await whatsappAvailability(pool, ev)).available;
      res.json({
        // A stored value outside MODES (older seeds wrote 'open') reads as the default.
        invitation_mode: MODES.includes(ev.invitation_mode) ? ev.invitation_mode : 'auto_confirm',
        whatsapp_enabled: wa,
        // What a type can pick for its WhatsApp invitation.
        wa_templates: wa ? (await pool.query(
          `SELECT id, name, key, status FROM whatsapp_templates WHERE event_id=$1 OR event_id IS NULL
            ORDER BY (event_id IS NULL), name`, [ev.id])).rows : [],
        counts: await counts(ev.id),
        types: await eventTypes(ev.id),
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
      else if (typeof req.body.csv === 'string') {
        // The template's columns: full_name, email, phone, attendee_type.
        list = parseCsv(req.body.csv).map(r => ({ full_name: r.full_name || r.name, email: r.email, phone: r.phone, attendee_type: r.attendee_type }));
        if (!list.length) return res.status(400).json({ error: 'The file has no rows under the header.' });
      }
      else if (typeof req.body.bulk === 'string') list = parseBulk(req.body.bulk);
      else if (req.body.email) list = [{ full_name: req.body.full_name, email: req.body.email, phone: req.body.phone, attendee_type_id: req.body.attendee_type_id }];
      if (!list.length) return res.status(400).json({ error: 'Add at least one name and email.' });

      const typed = resolveTypes(list, await eventTypes(ev.id));
      const result = await createInvitations(pool, ev.id, typed.ok, req.user.id);
      result.skipped.unshift(...typed.bad);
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

  // ── per-type accept flow (null = follow the event's) ────
  router.patch('/events/:eventId/invitations/types/:typeId', adminOnly, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      // Either field may be sent alone; null puts it back on the event's.
      const sets = [], vals = [req.params.typeId, ev.id];
      if ('invitation_mode' in req.body) {
        const mode = req.body.invitation_mode || null;
        if (mode && !MODES.includes(mode)) return res.status(400).json({ error: 'Unknown mode.' });
        vals.push(mode); sets.push(`invitation_mode=$${vals.length}`);
      }
      if ('invitation_wa_template_id' in req.body) {
        const wid = req.body.invitation_wa_template_id || null;
        if (wid) {
          const { rows: ok } = await pool.query(
            `SELECT 1 FROM whatsapp_templates WHERE id=$1 AND (event_id=$2 OR event_id IS NULL)`, [wid, ev.id]);
          if (!ok.length) return res.status(400).json({ error: 'That WhatsApp template does not belong to this event.' });
        }
        vals.push(wid); sets.push(`invitation_wa_template_id=$${vals.length}`);
      }
      if (!sets.length) return res.status(400).json({ error: 'Nothing to update.' });
      const { rows } = await pool.query(
        `UPDATE event_attendee_types SET ${sets.join(', ')} WHERE id=$1 AND event_id=$2 AND NOT is_exhibitor
         RETURNING invitation_mode, invitation_wa_template_id`, vals);
      if (!rows.length) return res.status(404).json({ error: 'Attendee type not found' });
      await audit(req, ev.id, 'invitation.type_settings', null, { attendee_type_id: req.params.typeId, ...rows[0] });
      res.json({ ok: true, ...rows[0] });
    } catch (err) { next(err); }
  });

  // ── the editable templates ──────────────────────────────
  // ?type=<id> reads/writes that type's copies; a type with none shows (and
  // sends) the event's.
  const typeParam = async (req, ev) => {
    if (!req.query.type) return { ok: true, type: null };
    const t = (await eventTypes(ev.id)).find(x => String(x.id) === String(req.query.type));
    return t ? { ok: true, type: t } : { ok: false };
  };

  router.get('/events/:eventId/invitations/templates', adminOnly, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const tp = await typeParam(req, ev);
      if (!tp.ok) return res.status(404).json({ error: 'Attendee type not found' });
      res.json({
        // The language the send path reads (invitations.js uses emailLang too),
        // so an Arabic event edits its Arabic copy.
        invitation: await inviteTemplateFor(pool, ev.id, 'invitation', tp.type && tp.type.id, emailLang(ev)),
        invited_confirmation: await inviteTemplateFor(pool, ev.id, 'invited_confirmation', tp.type && tp.type.id, emailLang(ev)),
        lang: emailLang(ev),
      });
    } catch (err) { next(err); }
  });

  router.put('/events/:eventId/invitations/templates/:key', adminOnly, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      if (!['invitation', 'invited_confirmation'].includes(req.params.key)) return res.status(400).json({ error: 'Unknown template.' });
      const tp = await typeParam(req, ev);
      if (!tp.ok) return res.status(404).json({ error: 'Attendee type not found' });
      const key = tp.type ? typeTemplateKey(tp.type.id, req.params.key) : req.params.key;
      const { subject, body_html } = req.body;
      if (!subject || !body_html) return res.status(400).json({ error: 'Subject and body are required.' });
      const label = req.params.key === 'invitation' ? 'Invitation' : 'Invitation confirmed';
      const name = tp.type ? `${label}: ${tp.type.name}` : label;
      const { rows } = await pool.query(
        // Uniqueness is (event_id, key, lang) since migration 030 — the arbiter
        // must match the index or this INSERT errors instead of upserting.
        // Invitation copy is edited in the event's email language, the row
        // the send path reads; there is no English fallback.
        `INSERT INTO email_templates (event_id, key, name, subject, body_html, lang)
         VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (event_id, key, lang) WHERE key IS NOT NULL DO UPDATE SET subject=$4, body_html=$5, updated_at=now()
         RETURNING subject, body_html`, [ev.id, key, name, subject, body_html, emailLang(ev)]);
      res.json(rows[0]);
    } catch (err) { next(err); }
  });

  return router;
}
