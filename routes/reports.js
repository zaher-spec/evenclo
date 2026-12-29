// routes/reports.js
// The tenant's reporting surface. Mounted at /dashboard/api.
//
// One registry, two endpoints. Every report is a row-returning SELECT over the
// event ($1) declared in REPORTS below; the endpoints wrap that SELECT as a CTE
// and derive everything else from it — the table, the CSV, the summary tiles and
// the charts all read the SAME query, so a report can never disagree with its
// own export. Adding a report = adding one entry here, nothing else.
//
// Read-only surface: admins and the read-only roles (finance, viewer) both get it.

import { eventLinks } from '../lib/deployment.js';
import express from 'express';
import { roleGate, can, ownRoutes } from '../auth.js';
import { csvRow } from '../lead-retrieval.js';
import { safeTz } from '../tz.js';

// A staff member's display name, for "who scanned / who invited / who sent".
const STAFF = (alias) =>
  `NULLIF(TRIM(COALESCE(${alias}.first_name,'') || ' ' || COALESCE(${alias}.last_name,'')), '')`;

// Time buckets belong to the VENUE's clock.
//
// `date_trunc('day', registered_at)` truncates a timestamptz in the SERVER's
// zone — UTC on Cloud Run — so a Cairo event's 09:00 check-in rush landed in
// the 07:00 bucket and its late-evening registrations counted against the
// previous day. `AT TIME ZONE` converts to the venue's wall clock first, which
// is what every one of these charts is actually asking about.
//
// $TZ is a placeholder, not string interpolation: the endpoint rewrites it to
// the real positional parameter so the zone name is bound, never inlined.
const BUCKET = (unit, col) => `date_trunc('${unit}', ${col} AT TIME ZONE $TZ)`;
const DAY  = (col) => `${BUCKET('day', col)}::date`;
const HOUR = (col) => BUCKET('hour', col);

const REPORTS = {

  // ── Attendees ───────────────────────────────────────────────────────────
  registrations: {
    label: 'Registrations',
    group: 'Attendees',
    hint: 'Every attendee record — self-registered, invited, imported or added by staff.',
    date_col: 'registered_at',
    order: 'registered_at DESC NULLS LAST',
    columns: [
      ['full_name', 'Name'], ['email', 'Email'], ['phone', 'Phone'],
      ['attendee_type', 'Type'], ['status', 'Status'], ['source', 'Source'],
      ['payment_status', 'Payment'], ['order_total', 'Paid', 'num'],
      ['registered_at', 'Registered', 'datetime'],
      ['checked_in_at', 'Checked in', 'datetime'],
      ['checked_out_at', 'Checked out', 'datetime'],
      ['badge_printed_at', 'Badge printed', 'datetime'],
      ['tags', 'Tags'], ['qr_code', 'QR code'],
    ],
    tiles: [
      ['Total', 'COUNT(*)'],
      ['Confirmed', `COUNT(*) FILTER (WHERE status = 'confirmed')`],
      ['Checked in', 'COUNT(*) FILTER (WHERE checked_in_at IS NOT NULL)'],
      ['Show rate', `ROUND(100.0 * COUNT(*) FILTER (WHERE checked_in_at IS NOT NULL)
                     / NULLIF(COUNT(*) FILTER (WHERE status = 'confirmed'), 0), 1)`, 'pct'],
    ],
    charts: [
      { label: 'Registrations per day', by: DAY('registered_at'), kind: 'line' },
      { label: 'By source', by: 'source', kind: 'bar' },
      { label: 'By attendee type', by: `COALESCE(attendee_type, '(none)')`, kind: 'bar' },
      { label: 'By status', by: 'status', kind: 'bar' },
    ],
    // Source is derived, not stored — no column to backfill, and it stays right
    // for the rows that already exist.
    sql: `
      SELECT r.id, r.full_name, r.email, r.phone, t.name AS attendee_type, r.status,
             r.payment_status, r.registered_at, r.checked_in_at, r.checked_out_at,
             r.badge_printed_at, r.qr_code, array_to_string(r.tags, ' | ') AS tags,
             CASE WHEN r.exhibitor_id IS NOT NULL THEN 'exhibitor staff'
                  WHEN i.id IS NOT NULL           THEN 'invitation'
                  WHEN j.id IS NOT NULL           THEN 'import'
                  WHEN r.ip_address IS NOT NULL   THEN 'public form'
                  ELSE 'added by staff' END AS source,
             o.total AS order_total, o.status AS order_status
      FROM registrants r
      LEFT JOIN event_attendee_types t ON t.id = r.attendee_type_id
      -- LATERAL, not a plain join: two invitations can point at one registrant
      -- (accepting an invite links to an existing email), and a fan-out here
      -- would list that attendee twice and double every total on the page.
      LEFT JOIN LATERAL (SELECT ei.id FROM event_invitations ei
                          WHERE ei.registrant_id = r.id LIMIT 1) i ON true
      LEFT JOIN LATERAL (SELECT ij.id FROM import_jobs ij
                          WHERE ij.event_id = r.event_id AND ij.reverted_at IS NULL
                            AND ij.details -> 'created_ids' ? r.id::text LIMIT 1) j ON true
      LEFT JOIN LATERAL (SELECT total, status FROM orders
                          WHERE registrant_id = r.id ORDER BY created_at DESC LIMIT 1) o ON true
      WHERE r.event_id = $1`,
  },

  no_shows: {
    label: 'No-shows',
    group: 'Attendees',
    hint: 'Confirmed attendees who never checked in. The follow-up list after the event.',
    date_col: 'registered_at',
    order: 'registered_at DESC NULLS LAST',
    columns: [
      ['full_name', 'Name'], ['email', 'Email'], ['phone', 'Phone'],
      ['attendee_type', 'Type'], ['registered_at', 'Registered', 'datetime'],
      ['badge_printed_at', 'Badge printed', 'datetime'],
    ],
    tiles: [['No-shows', 'COUNT(*)']],
    charts: [{ label: 'By attendee type', by: `COALESCE(attendee_type, '(none)')`, kind: 'bar' }],
    sql: `
      SELECT r.full_name, r.email, r.phone, t.name AS attendee_type,
             r.registered_at, r.badge_printed_at
      FROM registrants r
      LEFT JOIN event_attendee_types t ON t.id = r.attendee_type_id
      WHERE r.event_id = $1 AND r.status = 'confirmed' AND r.checked_in_at IS NULL`,
  },

  invitations: {
    label: 'Invitations',
    group: 'Attendees',
    hint: 'Who was invited, by whom, when it was sent, and whether they accepted or declined.',
    date_col: 'invited_at',
    order: 'invited_at DESC NULLS LAST',
    columns: [
      ['full_name', 'Name'], ['email', 'Email'], ['phone', 'Phone'],
      ['status', 'Status'], ['channel', 'Channel'],
      ['invited_by', 'Invited by'],
      ['invited_at', 'Invited', 'datetime'],
      ['sent_at', 'Sent', 'datetime'],
      ['responded_at', 'Responded', 'datetime'],
      ['hours_to_respond', 'Hrs to respond', 'num'],
      ['registrant_status', 'Registration'], ['checked_in_at', 'Checked in', 'datetime'],
      ['error', 'Delivery error'],
    ],
    tiles: [
      ['Invited', 'COUNT(*)'],
      ['Sent', `COUNT(*) FILTER (WHERE status <> 'pending' AND status <> 'failed')`],
      ['Accepted', `COUNT(*) FILTER (WHERE status = 'accepted')`],
      ['Declined', `COUNT(*) FILTER (WHERE status = 'declined')`],
      ['Acceptance', `ROUND(100.0 * COUNT(*) FILTER (WHERE status = 'accepted')
                      / NULLIF(COUNT(*), 0), 1)`, 'pct'],
    ],
    charts: [
      { label: 'By status', by: 'status', kind: 'bar' },
      { label: 'Invitations sent per day', by: DAY('invited_at'), kind: 'line' },
      { label: 'By inviter', by: `COALESCE(invited_by, '(unknown)')`, kind: 'bar' },
    ],
    sql: `
      SELECT i.full_name, i.email, i.phone, i.status, i.channel, i.error,
             i.created_at AS invited_at, i.sent_at, i.responded_at,
             ROUND(EXTRACT(EPOCH FROM (i.responded_at - i.sent_at)) / 3600.0, 1) AS hours_to_respond,
             COALESCE(${STAFF('u')}, u.email) AS invited_by,
             r.status AS registrant_status, r.checked_in_at
      FROM event_invitations i
      LEFT JOIN users u ON u.id = i.created_by
      LEFT JOIN registrants r ON r.id = i.registrant_id
      WHERE i.event_id = $1`,
  },

  // ── On-site ─────────────────────────────────────────────────────────────
  checkins: {
    label: 'Check-in / check-out',
    group: 'On-site',
    hint: 'Every scan at the door — in, out, re-entry, undo — with the operator who scanned it. Populated from the deploy of this report onward.',
    date_col: 'scanned_at',
    order: 'scanned_at DESC',
    columns: [
      ['scanned_at', 'When', 'datetime'], ['action', 'Action'],
      ['full_name', 'Name'], ['email', 'Email'],
      ['attendee_type', 'Type'], ['method', 'Method'], ['gate', 'Gate'],
      ['scanned_by', 'Scanned by'], ['qr_code', 'QR code'],
    ],
    tiles: [
      ['Scans', 'COUNT(*)'],
      ['Check-ins', `COUNT(*) FILTER (WHERE action = 'in')`],
      ['Re-entries', `COUNT(*) FILTER (WHERE action = 'reentry')`],
      ['Check-outs', `COUNT(*) FILTER (WHERE action = 'out')`],
      ['Unique attendees', 'COUNT(DISTINCT registrant_id)'],
    ],
    charts: [
      { label: 'Scans per hour', by: HOUR('scanned_at'), kind: 'line' },
      { label: 'By action', by: 'action', kind: 'bar' },
      { label: 'By operator', by: `COALESCE(scanned_by, '(unknown)')`, kind: 'bar' },
      { label: 'By gate', by: `COALESCE(gate, '(none)')`, kind: 'bar' },
    ],
    sql: `
      SELECT c.scanned_at, c.action, c.method, c.gate, c.registrant_id,
             r.full_name, r.email, r.qr_code, t.name AS attendee_type,
             COALESCE(${STAFF('u')}, u.email) AS scanned_by
      FROM checkin_scans c
      JOIN registrants r ON r.id = c.registrant_id
      LEFT JOIN event_attendee_types t ON t.id = r.attendee_type_id
      LEFT JOIN users u ON u.id = c.scanned_by
      WHERE c.event_id = $1`,
  },

  badge_prints: {
    label: 'Badges printed',
    group: 'On-site',
    hint: 'One row per print. “Prints for attendee” counts every badge that attendee has had printed — anything above 1 is a reprint.',
    date_col: 'printed_at',
    order: 'printed_at DESC',
    columns: [
      ['printed_at', 'When', 'datetime'],
      ['full_name', 'Name'], ['email', 'Email'], ['attendee_type', 'Type'],
      ['template', 'Template'], ['method', 'Method'],
      ['printed_by', 'Printed by'],
      ['prints_for_attendee', 'Prints for attendee', 'num'],
      ['checked_in_too', 'Checked in by print', 'bool'],
    ],
    tiles: [
      ['Badges printed', 'COUNT(*)'],
      ['Attendees', 'COUNT(DISTINCT registrant_id)'],
      ['Reprints', 'COUNT(*) - COUNT(DISTINCT registrant_id)'],
    ],
    charts: [
      { label: 'Prints per hour', by: HOUR('printed_at'), kind: 'line' },
      { label: 'By operator', by: `COALESCE(printed_by, '(unknown)')`, kind: 'bar' },
      { label: 'By template', by: `COALESCE(template, '(none)')`, kind: 'bar' },
      { label: 'By method', by: 'method', kind: 'bar' },
    ],
    sql: `
      SELECT b.printed_at, b.method, b.checked_in_too, b.registrant_id,
             r.full_name, r.email, t.name AS attendee_type,
             bt.name AS template,
             COALESCE(${STAFF('u')}, u.email) AS printed_by,
             COUNT(*) OVER (PARTITION BY b.registrant_id)::int AS prints_for_attendee
      FROM badge_prints b
      LEFT JOIN registrants r ON r.id = b.registrant_id
      LEFT JOIN event_attendee_types t ON t.id = r.attendee_type_id
      LEFT JOIN badge_templates bt ON bt.id = b.template_id
      LEFT JOIN users u ON u.id = b.printed_by
      WHERE b.event_id = $1`,
  },

  session_checkins: {
    label: 'Session check-in',
    group: 'On-site',
    hint: 'Per-session attendance: who attended which session, and how full each one ran.',
    date_col: 'checked_in_at',
    order: 'checked_in_at DESC NULLS LAST',
    columns: [
      ['session', 'Session'], ['track', 'Track'], ['room', 'Room'],
      ['session_starts_at', 'Session start', 'datetime'],
      ['full_name', 'Name'], ['email', 'Email'], ['attendee_type', 'Type'],
      ['checked_in_at', 'Checked in', 'datetime'],
      ['checked_out_at', 'Checked out', 'datetime'],
      ['minutes_attended', 'Minutes', 'num'],
      ['method', 'Method'], ['gate', 'Gate'], ['scanned_by', 'Scanned by'],
    ],
    tiles: [
      ['Attendances', 'COUNT(*) FILTER (WHERE checked_in_at IS NOT NULL)'],
      ['Unique attendees', 'COUNT(DISTINCT registrant_id)'],
      ['Sessions with attendance', 'COUNT(DISTINCT session)'],
      ['Median minutes', 'ROUND(PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY minutes_attended))', 'num'],
    ],
    charts: [
      { label: 'Attendance by session', by: 'session', kind: 'bar' },
      { label: 'By track', by: `COALESCE(track, '(none)')`, kind: 'bar' },
      { label: 'Check-ins per hour', by: HOUR('checked_in_at'), kind: 'line' },
    ],
    sql: `
      SELECT s.title AS session, s.starts_at AS session_starts_at, s.room,
             tr.name AS track, c.checked_in_at, c.checked_out_at, c.method, c.gate,
             ROUND(EXTRACT(EPOCH FROM (c.checked_out_at - c.checked_in_at)) / 60.0) AS minutes_attended,
             c.registrant_id, r.full_name, r.email, t.name AS attendee_type,
             COALESCE(${STAFF('u')}, u.email) AS scanned_by
      FROM session_check_ins c
      JOIN sessions s ON s.id = c.session_id
      LEFT JOIN tracks tr ON tr.id = s.track_id
      JOIN registrants r ON r.id = c.registrant_id
      LEFT JOIN event_attendee_types t ON t.id = r.attendee_type_id
      LEFT JOIN users u ON u.id = c.scanned_by
      WHERE c.event_id = $1 AND c.checked_in_at IS NOT NULL`,
  },

  // ── Campaigns ───────────────────────────────────────────────────────────
  email_campaigns: {
    label: 'Email campaigns',
    group: 'Campaigns',
    hint: 'Scheduled email sends, with how many landed and how many bounced.',
    date_col: 'send_at',
    order: 'send_at DESC',
    columns: [
      ['template_name', 'Template'], ['trigger_type', 'Trigger'],
      ['send_at', 'Scheduled for', 'datetime'], ['status', 'Status'],
      ['processed_at', 'Processed', 'datetime'],
      ['sent_count', 'Sent', 'num'], ['failed_count', 'Failed', 'num'],
      ['delivery_pct', 'Delivered %', 'pct'],
      ['created_by', 'Created by'],
    ],
    tiles: [
      ['Campaigns', 'COUNT(*)'],
      ['Emails sent', 'COALESCE(SUM(sent_count), 0)'],
      ['Failed', 'COALESCE(SUM(failed_count), 0)'],
      ['Scheduled ahead', `COUNT(*) FILTER (WHERE status = 'scheduled')`],
    ],
    charts: [
      { label: 'Sent per campaign', by: 'template_name', kind: 'bar', metric: 'SUM(sent_count)' },
      { label: 'By status', by: 'status', kind: 'bar' },
    ],
    sql: `
      SELECT t.name AS template_name, s.trigger_type, s.send_at, s.status, s.processed_at,
             COALESCE(s.sent_count, 0) AS sent_count, COALESCE(s.failed_count, 0) AS failed_count,
             ROUND(100.0 * COALESCE(s.sent_count, 0)
                   / NULLIF(COALESCE(s.sent_count, 0) + COALESCE(s.failed_count, 0), 0), 1) AS delivery_pct,
             COALESCE(${STAFF('u')}, u.email) AS created_by
      FROM scheduled_emails s
      JOIN email_templates t ON t.id = s.template_id
      LEFT JOIN users u ON u.id = s.created_by
      WHERE s.event_id = $1`,
  },

  email_log: {
    label: 'Email delivery log',
    group: 'Campaigns',
    hint: 'Every individual email this event has sent, per recipient.',
    date_col: 'sent_at',
    order: 'sent_at DESC',
    columns: [
      ['sent_at', 'When', 'datetime'], ['full_name', 'Recipient'], ['email', 'Email'],
      ['template', 'Template'], ['subject', 'Subject'], ['status', 'Status'],
      ['sent_by', 'Sent by'], ['error', 'Error'],
    ],
    tiles: [
      ['Emails', 'COUNT(*)'],
      ['Sent', `COUNT(*) FILTER (WHERE status = 'sent')`],
      ['Failed', `COUNT(*) FILTER (WHERE status <> 'sent')`],
      ['Recipients', 'COUNT(DISTINCT email)'],
    ],
    charts: [
      { label: 'Emails per day', by: DAY('sent_at'), kind: 'line' },
      { label: 'By template', by: 'template', kind: 'bar' },
      { label: 'By status', by: 'status', kind: 'bar' },
    ],
    sql: `
      SELECT cl.sent_at, cl.template, cl.subject, cl.status, cl.error,
             r.full_name, r.email,
             COALESCE(${STAFF('u')}, u.email) AS sent_by
      FROM communications_log cl
      LEFT JOIN registrants r ON r.id = cl.registrant_id
      LEFT JOIN users u ON u.id = cl.sent_by
      WHERE cl.event_id = $1`,
  },

  whatsapp_campaigns: {
    label: 'WhatsApp campaigns',
    group: 'Campaigns',
    hint: 'Campaign-level WhatsApp results. Delivered/read come from Meta’s receipts, so they trail the send by minutes.',
    date_col: 'created_at',
    order: 'created_at DESC',
    columns: [
      ['name', 'Campaign'], ['template_display_name', 'Template'], ['status', 'Status'],
      ['scheduled_at', 'Scheduled for', 'datetime'], ['created_at', 'Created', 'datetime'],
      ['attempted', 'Attempted', 'num'], ['sent', 'Sent', 'num'],
      ['delivered', 'Delivered', 'num'], ['read', 'Read', 'num'], ['failed', 'Failed', 'num'],
      ['read_pct', 'Read %', 'pct'], ['created_by', 'Created by'],
    ],
    tiles: [
      ['Campaigns', 'COUNT(*)'],
      ['Messages sent', 'COALESCE(SUM(sent), 0)'],
      ['Delivered', 'COALESCE(SUM(delivered), 0)'],
      ['Read', 'COALESCE(SUM(read), 0)'],
      ['Failed', 'COALESCE(SUM(failed), 0)'],
    ],
    charts: [
      { label: 'Sent per campaign', by: 'name', kind: 'bar', metric: 'SUM(sent)' },
      { label: 'Read per campaign', by: 'name', kind: 'bar', metric: 'SUM(read)' },
      { label: 'By status', by: 'status', kind: 'bar' },
    ],
    // Meta's lifecycle is sent -> delivered -> read; fold forward so a read
    // message is also counted as delivered (same rule as whatsapp.js#campaignReport).
    sql: `
      SELECT c.name, c.status, c.scheduled_at, c.created_at,
             t.name AS template_display_name,
             m.attempted, m.sent, m.delivered, m.read, m.failed,
             ROUND(100.0 * m.read / NULLIF(m.sent, 0), 1) AS read_pct,
             COALESCE(${STAFF('u')}, u.email) AS created_by
      FROM whatsapp_campaigns c
      LEFT JOIN whatsapp_templates t ON t.id = c.template_id
      LEFT JOIN users u ON u.id = c.created_by
      LEFT JOIN LATERAL (
        SELECT COUNT(*)::int AS attempted,
               COUNT(*) FILTER (WHERE status <> 'failed')::int AS sent,
               COUNT(*) FILTER (WHERE status IN ('delivered','read'))::int AS delivered,
               COUNT(*) FILTER (WHERE status = 'read')::int AS read,
               COUNT(*) FILTER (WHERE status = 'failed')::int AS failed
        FROM whatsapp_messages wm WHERE wm.campaign_id = c.id) m ON true
      WHERE c.event_id = $1`,
  },

  whatsapp_log: {
    label: 'WhatsApp message log',
    group: 'Campaigns',
    hint: 'Every WhatsApp message, per recipient — campaign sends and one-offs alike.',
    date_col: 'sent_at',
    order: 'sent_at DESC',
    columns: [
      ['sent_at', 'When', 'datetime'], ['full_name', 'Recipient'], ['to_phone', 'Phone'],
      ['campaign', 'Campaign'], ['template', 'Template'], ['status', 'Status'],
      ['error', 'Error'],
    ],
    tiles: [
      ['Messages', 'COUNT(*)'],
      ['Delivered', `COUNT(*) FILTER (WHERE status IN ('delivered','read'))`],
      ['Read', `COUNT(*) FILTER (WHERE status = 'read')`],
      ['Failed', `COUNT(*) FILTER (WHERE status = 'failed')`],
    ],
    charts: [
      { label: 'Messages per day', by: DAY('sent_at'), kind: 'line' },
      { label: 'By status', by: 'status', kind: 'bar' },
      { label: 'By template', by: `COALESCE(template, '(none)')`, kind: 'bar' },
    ],
    sql: `
      SELECT wm.sent_at, wm.to_phone, wm.template, wm.status, wm.error,
             r.full_name, c.name AS campaign
      FROM whatsapp_messages wm
      LEFT JOIN registrants r ON r.id = wm.registrant_id
      LEFT JOIN whatsapp_campaigns c ON c.id = wm.campaign_id
      WHERE wm.event_id = $1`,
  },

  // ── Exhibitors ──────────────────────────────────────────────────────────
  exhibitors: {
    label: 'Exhibitors',
    group: 'Exhibitors',
    hint: 'The exhibitor roster with booths, packages, staff and lead volume.',
    date_col: 'created_at',
    order: 'company_name',
    columns: [
      ['company_name', 'Company'], ['status', 'Status'],
      ['booths', 'Booth(s)'], ['packages', 'Package(s)'],
      ['charged_total', 'Contracted', 'num'],
      ['staff_count', 'Staff accounts', 'num'],
      ['badges_count', 'Staff badges', 'num'],
      ['leads_count', 'Leads captured', 'num'],
      ['created_at', 'Added', 'datetime'],
      ['lead_capture_link_sent_at', 'Capture link sent', 'datetime'],
    ],
    tiles: [
      ['Exhibitors', 'COUNT(*)'],
      ['Booths sold', 'COALESCE(SUM(booth_count), 0)'],
      ['Contracted value', 'COALESCE(SUM(charged_total), 0)', 'num'],
      ['Leads captured', 'COALESCE(SUM(leads_count), 0)'],
      ['Never scanned', 'COUNT(*) FILTER (WHERE leads_count = 0)'],
    ],
    charts: [
      { label: 'Leads by exhibitor', by: 'company_name', kind: 'bar', metric: 'SUM(leads_count)' },
      { label: 'By status', by: 'status', kind: 'bar' },
    ],
    sql: `
      SELECT x.company_name, x.status, x.created_at, x.lead_capture_link_sent_at,
             p.booths, p.packages, p.booth_count, COALESCE(p.charged_total, 0) AS charged_total,
             (SELECT COUNT(*)::int FROM exhibitor_users eu WHERE eu.exhibitor_id = x.id) AS staff_count,
             (SELECT COUNT(*)::int FROM registrants rr WHERE rr.exhibitor_id = x.id) AS badges_count,
             (SELECT COUNT(*)::int FROM leads l WHERE l.exhibitor_id = x.id AND l.deleted_at IS NULL) AS leads_count
      FROM exhibitors x
      LEFT JOIN LATERAL (
        SELECT string_agg(DISTINCT u.code, ', ') AS booths,
               string_agg(DISTINCT pk.name, ', ') AS packages,
               COUNT(DISTINCT u.id)::int AS booth_count,
               SUM(xp.charged_price) AS charged_total
        FROM exhibitor_packages xp
        JOIN event_packages ep ON ep.id = xp.event_package_id
        JOIN exhibit_packages pk ON pk.id = ep.package_id
        LEFT JOIN event_booth_units u ON u.id = xp.event_booth_unit_id
        WHERE xp.exhibitor_id = x.id AND xp.status <> 'cancelled') p ON true
      WHERE x.event_id = $1`,
  },

  leads: {
    label: 'Leads scanned',
    group: 'Exhibitors',
    hint: 'Every badge scan by a booth, with the qualification the staffer recorded.',
    date_col: 'captured_at',
    order: 'captured_at DESC',
    columns: [
      ['captured_at', 'When', 'datetime'], ['company_name', 'Exhibitor'],
      ['booth', 'Booth'], ['full_name', 'Attendee'], ['email', 'Email'],
      ['attendee_type', 'Type'], ['rating', 'Rating', 'num'],
      ['temperature', 'Temperature'], ['captured_by', 'Scanned by'], ['notes', 'Notes'],
    ],
    tiles: [
      ['Leads', 'COUNT(*)'],
      ['Unique attendees', 'COUNT(DISTINCT registrant_id)'],
      ['Exhibitors scanning', 'COUNT(DISTINCT company_name)'],
      ['Hot', `COUNT(*) FILTER (WHERE temperature = 'hot')`],
      ['Avg rating', 'ROUND(AVG(NULLIF(rating, 0)), 2)', 'num'],
    ],
    charts: [
      { label: 'Leads per hour', by: HOUR('captured_at'), kind: 'line' },
      { label: 'By exhibitor', by: 'company_name', kind: 'bar' },
      { label: 'By temperature', by: `COALESCE(temperature, '(unset)')`, kind: 'bar' },
      { label: 'By attendee type', by: `COALESCE(attendee_type, '(none)')`, kind: 'bar' },
    ],
    sql: `
      SELECT l.captured_at, l.rating, l.temperature, l.notes, l.registrant_id,
             x.company_name, b.booth,
             r.full_name, r.email, t.name AS attendee_type,
             COALESCE(eu.name, eu.email) AS captured_by
      FROM leads l
      JOIN exhibitors x ON x.id = l.exhibitor_id
      JOIN registrants r ON r.id = l.registrant_id
      LEFT JOIN event_attendee_types t ON t.id = r.attendee_type_id
      LEFT JOIN exhibitor_users eu ON eu.id = l.captured_by
      LEFT JOIN LATERAL (
        SELECT string_agg(DISTINCT u.code, ', ') AS booth
        FROM exhibitor_packages xp
        LEFT JOIN event_booth_units u ON u.id = xp.event_booth_unit_id
        WHERE xp.exhibitor_id = x.id AND xp.status <> 'cancelled') b ON true
      WHERE l.event_id = $1 AND l.deleted_at IS NULL`,
  },

  leads_per_booth: {
    label: 'Leads per booth',
    group: 'Exhibitors',
    hint: 'Scan volume per stand — who worked the floor and who never picked up the scanner. A lead belongs to the exhibitor, not to one of their stands, so an exhibitor holding several booths appears once with all their booths listed.',
    order: 'leads DESC',
    columns: [
      ['booth', 'Booth(s)'], ['company_name', 'Exhibitor'],
      ['leads', 'Leads', 'num'], ['unique_attendees', 'Unique attendees', 'num'],
      ['hot', 'Hot', 'num'], ['warm', 'Warm', 'num'], ['cold', 'Cold', 'num'],
      ['avg_rating', 'Avg rating', 'num'],
      ['first_scan', 'First scan', 'datetime'], ['last_scan', 'Last scan', 'datetime'],
      ['scanning_staff', 'Staff scanning', 'num'],
    ],
    tiles: [
      ['Booths', 'COUNT(*)'],
      ['Booths that scanned', 'COUNT(*) FILTER (WHERE leads > 0)'],
      ['Total leads', 'COALESCE(SUM(leads), 0)'],
      ['Best booth', 'COALESCE(MAX(leads), 0)'],
    ],
    charts: [
      { label: 'Leads by booth', by: 'booth', kind: 'bar', metric: 'SUM(leads)' },
    ],
    // One row per exhibitor, booths rolled up into a label. Joining booths and
    // leads in the same query would multiply every lead by the exhibitor's booth
    // count — so booths are aggregated in their own LATERAL, never joined
    // alongside the leads being counted.
    sql: `
      SELECT COALESCE(b.booths, '(no booth)') AS booth, x.company_name,
             COUNT(l.id)::int AS leads,
             COUNT(DISTINCT l.registrant_id)::int AS unique_attendees,
             COUNT(*) FILTER (WHERE l.temperature = 'hot')::int AS hot,
             COUNT(*) FILTER (WHERE l.temperature = 'warm')::int AS warm,
             COUNT(*) FILTER (WHERE l.temperature = 'cold')::int AS cold,
             ROUND(AVG(NULLIF(l.rating, 0)), 2) AS avg_rating,
             MIN(l.captured_at) AS first_scan, MAX(l.captured_at) AS last_scan,
             COUNT(DISTINCT l.captured_by)::int AS scanning_staff
      FROM exhibitors x
      LEFT JOIN LATERAL (
        SELECT string_agg(DISTINCT u.code, ', ') AS booths
        FROM exhibitor_packages xp
        LEFT JOIN event_booth_units u ON u.id = xp.event_booth_unit_id
        WHERE xp.exhibitor_id = x.id AND xp.status <> 'cancelled') b ON true
      LEFT JOIN leads l ON l.exhibitor_id = x.id AND l.deleted_at IS NULL
      WHERE x.event_id = $1
      GROUP BY 1, x.company_name`,
  },

  // ── Revenue & traffic ───────────────────────────────────────────────────
  orders: {
    label: 'Orders & revenue',
    group: 'Revenue',
    hint: 'Every order — tickets and exhibitor packages — with what settled and what refunded.',
    date_col: 'created_at',
    order: 'created_at DESC',
    columns: [
      ['created_at', 'When', 'datetime'], ['invoice_number', 'Invoice'],
      ['buyer_name', 'Buyer'], ['buyer_email', 'Email'],
      ['items', 'Items'], ['status', 'Status'], ['provider', 'Provider'],
      ['subtotal', 'Subtotal', 'num'], ['discount_amount', 'Discount', 'num'],
      ['total', 'Total', 'num'], ['refunded_amount', 'Refunded', 'num'],
      ['currency', 'Currency'], ['paid_at', 'Paid', 'datetime'],
    ],
    tiles: [
      ['Orders', 'COUNT(*)'],
      ['Paid', `COUNT(*) FILTER (WHERE status = 'paid')`],
      ['Gross', `COALESCE(SUM(total) FILTER (WHERE status IN ('paid','refunded')), 0)`, 'num'],
      ['Refunded', 'COALESCE(SUM(refunded_amount), 0)', 'num'],
      ['Net', `COALESCE(SUM(total) FILTER (WHERE status IN ('paid','refunded')), 0)
               - COALESCE(SUM(refunded_amount), 0)`, 'num'],
    ],
    charts: [
      { label: 'Revenue per day', by: DAY('created_at'), kind: 'line',
        metric: `SUM(total) FILTER (WHERE status = 'paid')` },
      { label: 'By status', by: 'status', kind: 'bar' },
      { label: 'By provider', by: `COALESCE(provider, '(none)')`, kind: 'bar' },
    ],
    sql: `
      SELECT o.created_at, o.invoice_number, o.status, o.provider, o.currency,
             o.subtotal, o.discount_amount, o.total, o.refunded_amount,
             -- orders has no paid_at (exhibitor_orders does — docs/baseline_schema.sql);
             -- settlement stamps updated_at in the same UPDATE that sets 'paid'.
             -- ponytail: a later refund moves updated_at too; add orders.paid_at if that matters.
             CASE WHEN o.status IN ('paid', 'refunded') THEN o.updated_at END AS paid_at,
             COALESCE(r.full_name, x.company_name) AS buyer_name,
             COALESCE(r.email, o.buyer_email) AS buyer_email,
             (SELECT string_agg(oi.ticket_name || ' ×' || oi.quantity, ', ')
                FROM order_items oi WHERE oi.order_id = o.id) AS items
      FROM orders o
      LEFT JOIN registrants r ON r.id = o.registrant_id
      LEFT JOIN exhibitors x ON x.id = o.exhibitor_id
      WHERE o.event_id = $1`,
  },

  traffic: {
    label: 'Site traffic',
    group: 'Revenue',
    hint: 'Public page views, referrers and UTM-tagged campaigns. Registration conversion is views ÷ registrations.',
    date_col: 'created_at',
    order: 'created_at DESC',
    columns: [
      ['created_at', 'When', 'datetime'], ['page_slug', 'Page'],
      ['referrer', 'Referrer'], ['utm_source', 'UTM source'],
      ['utm_medium', 'UTM medium'], ['utm_campaign', 'UTM campaign'],
    ],
    tiles: [
      ['Page views', 'COUNT(*)'],
      ['UTM-tagged', `COUNT(*) FILTER (WHERE utm_source IS NOT NULL)`],
      ['Referring sites', `COUNT(DISTINCT NULLIF(referrer, ''))`],
    ],
    charts: [
      { label: 'Views per day', by: DAY('created_at'), kind: 'line' },
      { label: 'By page', by: `COALESCE(page_slug, '/')`, kind: 'bar' },
      { label: 'Top referrers', by: `COALESCE(NULLIF(referrer, ''), '(direct)')`, kind: 'bar' },
      { label: 'UTM campaigns', by: `COALESCE(utm_campaign, utm_source, '(untagged)')`, kind: 'bar' },
    ],
    sql: `
      SELECT created_at, page_slug, referrer, utm_source, utm_medium, utm_campaign
      FROM page_views WHERE event_id = $1`,
  },
};

const WEB_ROW_LIMIT = 2000;    // the table on screen; CSV streams the lot
const CSV_ROW_LIMIT = 100000;
const CHART_BUCKETS = 20;      // bars per categorical chart, biggest first

export default function reportsRoutes(pool) {
  const router = express.Router();

  // Reporting is deliberately open to the read-only roles — a finance or viewer
  // seat exists to read exactly this. can.read already covers owner and admin.
  router.use(ownRoutes(router, roleGate(pool, (req, role) => can.read(role))));

  async function ownEvent(eventId, tenantId) {
    const { rows } = await pool.query(
      `SELECT id, title, slug FROM events WHERE id = $1 AND tenant_id = $2`, [eventId, tenantId]);
    return rows[0] || null;
  }

  // Wrap a report's SELECT as a CTE and bolt the date filter on the outside, so
  // rows / tiles / charts are all provably the same population.
  function scope(def, query) {
    const params = [];
    let where = '';
    if (def.date_col) {
      if (query.from && !isNaN(Date.parse(query.from))) {
        params.push(query.from);
        where += ` AND q.${def.date_col} >= $${params.length + 1}::timestamptz`;
      }
      if (query.to && !isNaN(Date.parse(query.to))) {
        params.push(query.to);
        // Inclusive of the whole end day — a date-only "to" should not drop it.
        where += ` AND q.${def.date_col} < $${params.length + 1}::timestamptz + interval '1 day'`;
      }
    }
    return { cte: `WITH q AS (${def.sql}) SELECT * FROM q WHERE true${where}`, params };
  }

  // ── catalogue ────────────────────────────────────────────
  router.get('/events/:eventId/reports', async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      res.json({
        event: { id: ev.id, title: ev.title, slug: ev.slug, ...eventLinks(req, ev) },
        reports: Object.entries(REPORTS).map(([key, d]) => ({
          key, label: d.label, group: d.group, hint: d.hint, filterable: !!d.date_col,
        })),
      });
    } catch (err) { next(err); }
  });

  // ── one report: rows + tiles + charts ────────────────────
  router.get('/events/:eventId/reports/:key', async (req, res, next) => {
    try {
      const def = REPORTS[req.params.key];
      if (!def) return res.status(404).json({ error: 'Unknown report' });
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });

      const { cte, params } = scope(def, req.query);
      const args = [ev.id, ...params];
      const limit = Math.min(WEB_ROW_LIMIT, Math.max(1, parseInt(req.query.limit, 10) || WEB_ROW_LIMIT));

      const tileExpr = (def.tiles || []).map(([, expr], i) => `(${expr}) AS t${i}`).join(', ');
      // A time-bucketed chart takes one extra parameter — the venue's timezone
      // that its $TZ placeholder resolves to. Bound, not interpolated, and only
      // for the charts that actually reference it: Postgres rejects a bind with
      // more parameters than the statement uses, so a plain "by status" bar
      // chart must keep the original argument list.
      const tz = safeTz(ev.timezone);
      const [rowsQ, countQ, tilesQ, ...chartQs] = await Promise.all([
        pool.query(`${cte} ORDER BY ${def.order || '1'} LIMIT ${limit}`, args),
        pool.query(`SELECT COUNT(*)::int AS n FROM (${cte}) c`, args),
        tileExpr ? pool.query(`SELECT ${tileExpr} FROM (${cte}) c`, args) : Promise.resolve(null),
        ...(def.charts || []).map(c => {
          const needsTz = String(c.by).includes('$TZ');
          const chartArgs = needsTz ? [...args, tz] : args;
          const by = needsTz ? String(c.by).split('$TZ').join(`$${chartArgs.length}`) : String(c.by);
          return pool.query(
            `SELECT (${by})::text AS k, ${c.metric || 'COUNT(*)'} AS n FROM (${cte}) c
             WHERE (${by}) IS NOT NULL GROUP BY 1
             ORDER BY ${c.kind === 'line' ? '1' : '2 DESC NULLS LAST'}
             LIMIT ${c.kind === 'line' ? 400 : CHART_BUCKETS}`, chartArgs);
        }),
      ]);

      const t = tilesQ ? tilesQ.rows[0] : {};
      res.json({
        key: req.params.key, label: def.label, hint: def.hint, group: def.group,
        date_col: def.date_col || null,
        columns: (def.columns || []).map(([key, label, fmt]) => ({ key, label, fmt: fmt || 'text' })),
        rows: rowsQ.rows,
        total: countQ.rows[0].n,
        truncated: countQ.rows[0].n > rowsQ.rows.length,
        tiles: (def.tiles || []).map(([label, , fmt], i) => ({ label, value: t[`t${i}`], fmt: fmt || 'num' })),
        charts: (def.charts || []).map((c, i) => ({
          label: c.label, kind: c.kind, points: chartQs[i].rows.map(r => ({ k: r.k, n: Number(r.n) || 0 })),
        })),
      });
    } catch (err) { next(err); }
  });

  // ── same report, as a sheet ──────────────────────────────
  router.get('/events/:eventId/reports/:key/export.csv', async (req, res, next) => {
    try {
      const def = REPORTS[req.params.key];
      if (!def) return res.status(404).json({ error: 'Unknown report' });
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });

      const { cte, params } = scope(def, req.query);
      const { rows } = await pool.query(
        `${cte} ORDER BY ${def.order || '1'} LIMIT ${CSV_ROW_LIMIT}`, [ev.id, ...params]);

      const cols = def.columns || [];
      const lines = [csvRow(cols.map(c => c[1]))];
      for (const r of rows) {
        lines.push(csvRow(cols.map(([k, , fmt]) => {
          const v = r[k];
          if (v == null) return '';
          if (v instanceof Date) return v.toISOString();
          if (fmt === 'bool') return v ? 'yes' : 'no';
          return v;
        })));
      }
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition',
        `attachment; filename="${req.params.key}-${ev.slug || ev.id}.csv"`);
      // BOM so Excel opens UTF-8 names (Arabic exhibitor names) correctly.
      res.send('﻿' + lines.join('\n'));
    } catch (err) { next(err); }
  });

  return router;
}

export { REPORTS };
