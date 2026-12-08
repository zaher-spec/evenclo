// outreach-rules.js — every rule of the outreach automation, and nothing else.
//
// Pure: no pool, no network, no clock of its own (callers pass `now`/`today`).
// outreach.js does the I/O and asks this file every question, so the rules are
// tested with no database (scripts/test-outreach-rules.mjs).
// Decisions: docs/sales/OUTREACH_AUTOMATION.md.

export const MAX_SCORE = 6;              // leads at 6 and above stay with the founder, by hand
export const STEP_DAYS = [0, 4, 11];     // day of each email, counted from the first
export const WINDOW_MIN_DAYS = 42;       // enrol only when the next event is 6..16 weeks out
export const WINDOW_MAX_DAYS = 112;
export const DAILY_CAP = 20;             // a new domain's mailbox; more reads as bulk
export const SEND_GAP_MS = 4 * 60 * 1000;
export const HOLD_MS = 24 * 60 * 60 * 1000; // claude_hold: time to read the first line
export const PARK_DAYS = 183;            // a "no" waits six months
export const STATUSES = ['new', 'active', 'replied', 'declined', 'opted_out', 'bounced', 'done', 'manual'];
export const MODES = ['template', 'claude_hold', 'claude_auto'];
const TZ = 'Africa/Cairo';

// ── CSV ─────────────────────────────────────────────────────
// RFC 4180: quoted fields, doubled quotes, newlines inside quotes, CRLF, a BOM.
export function parseCsv(text) {
  const s = String(text || '').replace(/^﻿/, '');
  const rows = []; let row = []; let f = ''; let q = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"') { if (s[i + 1] === '"') { f += '"'; i++; } else q = false; }
      else f += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(f); f = '';
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
    } else f += c;
  }
  if (f !== '' || row.length) { row.push(f); rows.push(row); }
  return rows;
}

// The earliest date on or after `today` in a leads.csv event_dates cell
// ("2027-02-18; 2027-06-10", "2026-04-03..04"). ISO strings compare as dates.
export function nextEventDate(cell, today) {
  const found = String(cell || '').match(/\d{4}-\d{2}-\d{2}/g) || [];
  return found.filter(d => d >= today).sort()[0] || null;
}

// leads.csv → rows for outreach_leads. Only scores below MAX_SCORE; a row the
// founder already worked by hand (any status) comes in as 'manual' and is never
// enrolled. An optional `hook` column carries the dossier line for Claude.
export function csvToLeads(text, today) {
  const [head, ...rows] = parseCsv(text);
  if (!head) return { leads: [], skipped: 0, error: 'Empty file' };
  const col = Object.fromEntries(head.map((h, i) => [h.trim().toLowerCase(), i]));
  if (col.organizer == null || col.score == null) return { leads: [], skipped: 0, error: 'Needs organizer and score columns' };
  const get = (r, k) => (col[k] == null ? '' : String(r[col[k]] ?? '').trim());
  const leads = []; let skipped = 0;
  for (const r of rows) {
    const score = parseFloat(get(r, 'score'));
    const organizer = get(r, 'organizer');
    if (!organizer || !(score < MAX_SCORE)) { skipped++; continue; }
    const email = get(r, 'email').toLowerCase();
    leads.push({
      organizer,
      score,
      contact_name: get(r, 'name') || null,
      contact_title: get(r, 'title') || null,
      email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null,
      linkedin_url: /^https:\/\/([a-z]+\.)?linkedin\.com\//i.test(get(r, 'linkedin_url')) ? get(r, 'linkedin_url') : null,
      phone: get(r, 'phone') || null,
      website: get(r, 'website') || null,
      next_event_name: (get(r, 'events').split(/[;|]/)[0] || '').trim() || null,
      next_event_date: nextEventDate(get(r, 'event_dates'), today),
      hook: get(r, 'hook') || null,
      status: get(r, 'status') ? 'manual' : 'new',
    });
  }
  return { leads, skipped };
}

// ── dates in Cairo ──────────────────────────────────────────
function cairoParts(date) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
    weekday: 'short', hour: '2-digit', hourCycle: 'h23',
  }).formatToParts(date).map(x => [x.type, x.value]));
  return p;
}
export function cairoDay(date) {
  const p = cairoParts(date);
  return `${p.year}-${p.month}-${p.day}`;
}
export function daysBetween(fromIso, toIso) {
  return Math.round((Date.parse(toIso + 'T00:00:00Z') - Date.parse(fromIso + 'T00:00:00Z')) / 86400000);
}
// Sun-Thu, 10:00-13:59 Cairo: the Egyptian work week, mid-morning.
export function inSendWindow(date) {
  const p = cairoParts(date);
  const h = Number(p.hour);
  return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu'].includes(p.weekday) && h >= 10 && h < 14;
}

// ── enrolment ───────────────────────────────────────────────
// Why this lead may not start an email sequence today, or null if it may.
export function enrolBlock(lead, campaign, today, suppressed = false) {
  if (!campaign) return 'no campaign';
  if (!campaign.active) return 'campaign paused';
  if (!lead.email) return 'no email';
  if (suppressed) return 'suppressed';
  if (!(Number(lead.score) < MAX_SCORE)) return 'score 6 or above';
  const d = lead.next_event_date;
  if (!d) return 'no event date';
  const days = daysBetween(today, d);
  if (days < WINDOW_MIN_DAYS) return 'event too close';
  if (days > WINDOW_MAX_DAYS) return 'event too far';
  if (lead.status === 'declined' && !(lead.parked_until && lead.parked_until <= today)) return 'parked';
  if (lead.status === 'done' && !(lead.enrolled_event_date && d > lead.enrolled_event_date)) return 'waiting for next edition';
  if (!['new', 'declined', 'done'].includes(lead.status)) return `status ${lead.status}`;
  if (campaign.first_line_mode !== 'template' && !lead.hook) return 'needs a hook for Claude';
  return null;
}

// When step `step` (2 or 3) is due, given when the one before it went out.
export function nextDue(prevSentAt, step) {
  return new Date(new Date(prevSentAt).getTime() + (STEP_DAYS[step - 1] - STEP_DAYS[step - 2]) * 86400000);
}

// ── text ────────────────────────────────────────────────────
const TITLES = /^(dr|eng|prof|mr|mrs|ms|mx|د|م|أ|أ\.د|ا\.د)\.?$/i;
export function firstName(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  while (parts.length > 1 && TITLES.test(parts[0])) parts.shift();
  return parts[0] || '';
}

const AR_MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
const EN_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function formatDate(iso, lang) {
  if (!iso) return '';
  const [y, m, d] = String(iso).slice(0, 10).split('-').map(Number);
  return `${d} ${(lang === 'ar' ? AR_MONTHS : EN_MONTHS)[m - 1]} ${y}`;
}

export const FIELDS = ['first_name', 'name', 'organizer', 'event', 'event_date', 'first_line', 'sender_name'];

// Fill {{field}}s. A field the text uses but the lead lacks is an error, never
// an empty gap: "Hi ," goes out under the founder's name. The one exception is
// {{first_line}} alone on its line, which a template campaign leaves out whole.
export function render(text, fields) {
  const unknown = []; const missing = [];
  const out = String(text || '')
    .replace(/^[ \t]*\{\{\s*first_line\s*\}\}[ \t]*(\r?\n)?/gm, (m, nl) => (fields.first_line ? `${fields.first_line}${nl || ''}` : ''))
    .replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (m, k) => {
      if (!FIELDS.includes(k)) { unknown.push(k); return m; }
      const v = fields[k];
      if (v == null || String(v).trim() === '') { missing.push(k); return m; }
      return String(v);
    });
  if (unknown.length) return { error: `unknown field: ${[...new Set(unknown)].join(', ')}` };
  if (missing.length) return { error: `missing: ${[...new Set(missing)].join(', ')}` };
  return { text: out.trim() };
}

export function leadFields(lead, campaign, firstLine, senderName) {
  return {
    first_name: firstName(lead.contact_name),
    name: lead.contact_name,
    organizer: lead.organizer,
    event: lead.next_event_name,
    event_date: formatDate(lead.next_event_date, campaign.lang),
    first_line: firstLine || '',
    sender_name: senderName,
  };
}

// Subject and body of one email. Steps 2 and 3 answer in the thread of step 1.
export function composeStep(campaign, lead, step, firstLine, senderName) {
  const f = leadFields(lead, campaign, step === 1 ? firstLine : '', senderName);
  const subject = render(campaign.subject, f);
  if (subject.error) return { error: `subject ${subject.error}` };
  const body = render(campaign[`body${step}`], f);
  if (body.error) return { error: `email ${step} ${body.error}` };
  if (!body.text) return { error: `email ${step} is empty` };
  return { subject: step === 1 ? subject.text : `Re: ${subject.text}`, body: body.text };
}

// Every email carries one. Opting out is the link (or the mail app's own
// Unsubscribe button, from the List-Unsubscribe header), never a reply: any
// reply only stops the sequence and goes to the founder to read.
export function optOutFooter(lang, url) {
  return lang === 'ar'
    ? `\n\n--\nإلغاء الاشتراك: ${url}`
    : `\n\n--\nUnsubscribe: ${url}`;
}

// The LinkedIn queue: leads the founder sends to by hand. Email leads are left
// to the cron, so a lead is never written to on both channels.
export function linkedinStage(lead, campaign, today) {
  if (!lead.linkedin_url || lead.email || !campaign) return null;
  if (!['new', 'active'].includes(lead.status)) return null;
  if (lead.linkedin_message_at) return null;
  if (lead.linkedin_note_at) return 'message';
  const d = lead.next_event_date;
  if (!d) return null;
  const days = daysBetween(today, d);
  return days >= WINDOW_MIN_DAYS && days <= WINDOW_MAX_DAYS ? 'note' : null;
}
