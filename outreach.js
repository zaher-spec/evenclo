// outreach.js — the outreach cron and the few writes the admin routes share.
//
// One CRON_JOBS row ('outreach') runs runOutreach(): enrol leads whose next
// event is 6-16 weeks out, have Claude draft first lines, send at most one
// email per run inside the Cairo send window, and (every 30 minutes) read the
// mailbox for replies and bounces. Every rule is asked of outreach-rules.js.
// Safe to overlap with itself: the send claims its step with SKIP LOCKED.

import Anthropic from '@anthropic-ai/sdk';
import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  enrolBlock, composeStep, nextDue, inSendWindow, optOutFooter,
  DAILY_CAP, SEND_GAP_MS, HOLD_MS, PARK_DAYS, cairoDay, formatDate,
} from './outreach-rules.js';
import { mailerReady, sendOutreach, sender, threadReplies, recentBounces } from './outreach-mailer.js';
import { getJwtSecret } from './auth.js';
import { dashboardOrigin } from './lib/deployment.js';
import { reportError } from './error-reporting.js';

// ── opt-out link ────────────────────────────────────────────
const sign = id => createHmac('sha256', getJwtSecret()).update(`outreach-unsub:${id}`).digest('base64url').slice(0, 22);
export const unsubToken = id => `${id}.${sign(id)}`;
export function verifyUnsub(t) {
  const m = /^(\d+)\.([A-Za-z0-9_-]{22})$/.exec(String(t || ''));
  if (!m) return null;
  const a = Buffer.from(sign(m[1])); const b = Buffer.from(m[2]);
  return a.length === b.length && timingSafeEqual(a, b) ? Number(m[1]) : null;
}
export const unsubscribeUrl = id => `${dashboardOrigin()}/outreach/unsubscribe?t=${unsubToken(id)}`;

// ── shared writes ───────────────────────────────────────────
// Move a lead to a final-ish status and cancel what was still to go.
export async function stopLead(pool, leadId, status) {
  await pool.query(
    `UPDATE outreach_leads SET status = $2, status_at = now(), updated_at = now(),
            parked_until = CASE WHEN $2 = 'declined' THEN (now() + make_interval(days => $3))::date ELSE parked_until END
      WHERE id = $1`, [leadId, status, PARK_DAYS]);
  await pool.query(`UPDATE outreach_steps SET status = 'cancelled' WHERE lead_id = $1 AND status = 'queued'`, [leadId]);
}

export async function suppress(pool, email, reason) {
  if (!email) return;
  await pool.query(
    `INSERT INTO outreach_suppressions (email, reason) VALUES (lower($1), $2) ON CONFLICT (email) DO NOTHING`,
    [email, reason]);
}

// ── Claude first line ───────────────────────────────────────
const MODEL = 'claude-opus-5'; // the house model (match-tagger, chat)
let client = null;
const ai = () => (process.env.ANTHROPIC_API_KEY ? (client ||= new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY })) : null);

const LINE_SYSTEM = `You write the first sentence of a short cold email from the founder of evenclo, an event registration and management platform in Cairo, to an event organizer.

Rules:
- One sentence, at most 30 words.
- Use ONLY facts given in HOOK and EVENT. Never invent a number, a name, a date or a result.
- About them and their event, not about evenclo. No praise words (amazing, impressive, great), no exclamation marks.
- Never name the tools they use or point out a flaw.
- If LANGUAGE is ar: plain professional Modern Standard Arabic, never colloquial; an attendee is زائر.
- Output the sentence only, no quotes.`;

export async function draftFirstLine(lead, campaign) {
  const c = ai();
  if (!c) throw new Error('ANTHROPIC_API_KEY not set');
  const msg = await c.messages.create({
    model: MODEL,
    max_tokens: 300,
    system: LINE_SYSTEM,
    output_config: { effort: 'low' },
    messages: [{ role: 'user', content: [
      `LANGUAGE: ${campaign.lang}`,
      `ORGANIZER: ${lead.organizer}`,
      `CONTACT: ${lead.contact_name || ''}${lead.contact_title ? `, ${lead.contact_title}` : ''}`,
      `EVENT: ${lead.next_event_name || ''} on ${formatDate(lead.next_event_date, campaign.lang)}`,
      `HOOK: ${lead.hook}`,
    ].join('\n') }],
  });
  const text = (msg.content.find(b => b.type === 'text')?.text || '').trim().replace(/^["“]|["”]$/g, '');
  if (!text) throw new Error('empty first line');
  return text;
}

// ── the cron ────────────────────────────────────────────────
let lastPoll = 0;

export async function runOutreach(pool, now = new Date()) {
  const out = { enrolled: 0, drafted: 0, sent: 0, replies: 0, bounces: 0 };
  out.enrolled = await enrolDue(pool, now);
  out.drafted = await draftDue(pool);
  out.sent = await sendOne(pool, now);
  if (mailerReady() && now.getTime() - lastPoll > 30 * 60 * 1000) {
    lastPoll = now.getTime();
    Object.assign(out, await pollMailbox(pool));
  }
  return out;
}

async function enrolDue(pool, now) {
  const today = cairoDay(now);
  const { rows } = await pool.query(
    `SELECT l.*, to_char(l.next_event_date, 'YYYY-MM-DD') AS next_event_date,
            to_char(l.parked_until, 'YYYY-MM-DD') AS parked_until,
            to_char(l.enrolled_event_date, 'YYYY-MM-DD') AS enrolled_event_date,
            row_to_json(c) AS campaign,
            EXISTS (SELECT 1 FROM outreach_suppressions s WHERE s.email = lower(l.email)) AS suppressed
       FROM outreach_leads l LEFT JOIN outreach_campaigns c ON c.id = l.campaign_id
      WHERE l.status IN ('new', 'declined', 'done') AND l.email IS NOT NULL`);
  let n = 0;
  for (const lead of rows) {
    const campaign = lead.campaign;
    let block = enrolBlock(lead, campaign, today, lead.suppressed);
    if (!block) {
      // Every email must render before the first goes; a placeholder stands in
      // for a first line Claude has not written yet.
      for (const step of [1, 2, 3]) {
        const r = composeStep(campaign, lead, step, campaign.first_line_mode === 'template' ? '' : 'x', sender().name || 'x');
        if (r.error) { block = r.error; break; }
      }
    }
    if (block) {
      if (block !== lead.blocked_reason) await pool.query(`UPDATE outreach_leads SET blocked_reason = $2 WHERE id = $1`, [lead.id, block]);
      continue;
    }
    const firstLine = campaign.first_line_mode === 'template' ? '' : null;
    await pool.query(
      `INSERT INTO outreach_steps (lead_id, campaign_id, step, event_date, due_at, first_line)
       VALUES ($1, $2, 1, $3, now(), $4), ($1, $2, 2, $3, NULL, ''), ($1, $2, 3, $3, NULL, '')
       ON CONFLICT (lead_id, event_date, step) DO NOTHING`,
      [lead.id, campaign.id, lead.next_event_date, firstLine]);
    await pool.query(
      `UPDATE outreach_leads SET status = 'active', status_at = now(), updated_at = now(),
              enrolled_event_date = next_event_date, blocked_reason = NULL, gmail_thread_id = NULL
        WHERE id = $1`, [lead.id]);
    n++;
  }
  return n;
}

async function draftDue(pool) {
  const { rows } = await pool.query(
    `SELECT s.id AS step_id, l.*, to_char(l.next_event_date, 'YYYY-MM-DD') AS next_event_date, row_to_json(c) AS campaign
       FROM outreach_steps s JOIN outreach_leads l ON l.id = s.lead_id JOIN outreach_campaigns c ON c.id = s.campaign_id
      WHERE s.step = 1 AND s.status = 'queued' AND s.first_line IS NULL AND l.status = 'active'
      ORDER BY s.id LIMIT 5`);
  let n = 0;
  for (const r of rows) {
    try {
      const line = await draftFirstLine(r, r.campaign);
      const hold = r.campaign.first_line_mode === 'claude_hold' ? HOLD_MS : 0;
      await pool.query(
        `UPDATE outreach_steps SET first_line = $2, due_at = now() + make_interval(secs => $3), error = NULL
          WHERE id = $1 AND first_line IS NULL`, [r.step_id, line, hold / 1000]);
      n++;
    } catch (err) {
      await pool.query(`UPDATE outreach_steps SET error = $2 WHERE id = $1`, [r.step_id, `first line: ${err.message}`]);
      reportError(err, { kind: 'outreach:first-line' });
    }
  }
  return n;
}

async function sendOne(pool, now) {
  if (!mailerReady() || !inSendWindow(now)) return 0;
  const { rows: [stats] } = await pool.query(
    `SELECT count(*) FILTER (WHERE (sent_at AT TIME ZONE 'Africa/Cairo')::date = (now() AT TIME ZONE 'Africa/Cairo')::date)::int AS today,
            coalesce(bool_or(sent_at > now() - make_interval(secs => $1)), false) AS too_soon
       FROM outreach_steps WHERE status = 'sent'`, [SEND_GAP_MS / 1000]);
  if (stats.today >= DAILY_CAP || stats.too_soon) return 0;

  const { rows: [step] } = await pool.query(
    `UPDATE outreach_steps SET status = 'sending'
      WHERE id = (SELECT s.id FROM outreach_steps s JOIN outreach_leads l ON l.id = s.lead_id
                   WHERE s.status = 'queued' AND s.due_at <= now() AND s.first_line IS NOT NULL AND l.status = 'active'
                   ORDER BY s.due_at, s.id LIMIT 1 FOR UPDATE OF s SKIP LOCKED)
      RETURNING id, lead_id, campaign_id, step, to_char(event_date, 'YYYY-MM-DD') AS event_date`);
  if (!step) return 0;

  const { rows: [lead] } = await pool.query(
    `SELECT l.*, to_char(l.next_event_date, 'YYYY-MM-DD') AS next_event_date, row_to_json(c) AS campaign,
            EXISTS (SELECT 1 FROM outreach_suppressions s WHERE s.email = lower(l.email)) AS suppressed,
            (SELECT f.rfc_message_id FROM outreach_steps f WHERE f.lead_id = l.id AND f.event_date = $2 AND f.step = 1) AS first_msg_id,
            (SELECT f.first_line FROM outreach_steps f WHERE f.lead_id = l.id AND f.event_date = $2 AND f.step = 1) AS first_line
       FROM outreach_leads l JOIN outreach_campaigns c ON c.id = $3 WHERE l.id = $1`,
    [step.lead_id, step.event_date, step.campaign_id]);
  const fail = async (error) => {
    await pool.query(`UPDATE outreach_steps SET status = 'failed', error = $2 WHERE id = $1`, [step.id, error]);
    return 0;
  };
  if (!lead || !lead.campaign) return fail('campaign deleted');
  if (lead.suppressed) { await stopLead(pool, lead.id, 'opted_out'); return 0; }

  const c = composeStep(lead.campaign, lead, step.step, lead.first_line, sender().name);
  if (c.error) return fail(c.error);
  const url = unsubscribeUrl(lead.id);
  const r = await sendOutreach({
    to: lead.email, subject: c.subject, body: c.body + optOutFooter(lead.campaign.lang, url),
    threadId: step.step > 1 ? lead.gmail_thread_id : null,
    inReplyTo: step.step > 1 ? lead.first_msg_id : null,
    unsubscribeUrl: url,
  });
  if (!r.ok) {
    reportError(new Error(`outreach send failed: ${r.error}`), { kind: 'outreach:send' });
    return fail(r.error);
  }
  await pool.query(
    `UPDATE outreach_steps SET status = 'sent', sent_at = now(), gmail_message_id = $2, rfc_message_id = $3, error = NULL WHERE id = $1`,
    [step.id, r.id, r.messageId]);
  if (step.step === 1) await pool.query(`UPDATE outreach_leads SET gmail_thread_id = $2 WHERE id = $1`, [lead.id, r.threadId]);
  if (step.step < 3) {
    await pool.query(
      `UPDATE outreach_steps SET due_at = $3 WHERE lead_id = $1 AND event_date = $2 AND step = $4 AND status = 'queued'`,
      [lead.id, step.event_date, nextDue(new Date(), step.step + 1), step.step + 1]);
  } else {
    // The sequence is over; a late reply still flips it (pollMailbox reads 'done' for 14 days).
    await pool.query(`UPDATE outreach_leads SET status = 'done', status_at = now() WHERE id = $1 AND status = 'active'`, [lead.id]);
  }
  return 1;
}

async function pollMailbox(pool) {
  let replies = 0; let bounces = 0;
  try {
    const { rows } = await pool.query(
      `SELECT id, gmail_thread_id FROM outreach_leads
        WHERE gmail_thread_id IS NOT NULL
          AND (status = 'active' OR (status = 'done' AND status_at > now() - interval '14 days'))`);
    for (const l of rows) {
      const got = await threadReplies(l.gmail_thread_id);
      if (!got.length) continue;
      // Any reply, "stop" included, is for the founder to read; only the link opts out.
      await stopLead(pool, l.id, 'replied');
      replies++;
    }
    for (const email of await recentBounces()) {
      await suppress(pool, email, 'bounce');
      const { rows: hit } = await pool.query(
        `SELECT id FROM outreach_leads WHERE lower(email) = $1 AND status IN ('active', 'done')`, [email]);
      for (const h of hit) { await stopLead(pool, h.id, 'bounced'); bounces++; }
    }
  } catch (err) {
    reportError(err, { kind: 'outreach:poll' });
  }
  return { replies, bounces };
}
