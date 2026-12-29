// assistant-tools.js — what the dashboard assistant can see and suggest.
//
// Two kinds of tool, and the line between them is the design:
//
//   READ tools run here, on the server, and every query is scoped to the event
//   the request was authorised for (`ev`, from ownEvent). The model chooses ids;
//   it never chooses the event, so it cannot read another tenant's data however
//   it is prompted.
//
//   PROPOSE tools change nothing. They validate the model's arguments against
//   this event, then return a `proposal`: the exact dashboard request to make,
//   with a plain sentence describing it. The panel shows it with a Confirm
//   button, and the BROWSER makes the request with the user's own session. So a
//   confirmed action goes through the same route, role check, validation and
//   audit line as the button on the page, and a model mistake costs a click on
//   Cancel, never 5,000 emails.
//
// Handlers return { content, proposal?, link? }. `content` is what the model
// reads back; the other two are sent to the panel.

import { searchIndex, getArticle } from './kb-renderer.js';
import { dashboardOrigin, eventOrigin } from './lib/deployment.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STATUSES = ['confirmed', 'waitlisted', 'rejected', 'cancelled', 'pending'];
const LOCAL = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

// Where the assistant can send someone. Mirrors shell.js SURFACES (keys and
// paths); scripts/test-assistant.mjs fails if a path here has no page.
export const PAGES = {
  overview: { label: 'Overview', admin: 'overview' },
  email: { label: 'Email editor', admin: 'email' },
  insights: { label: 'Insights', path: '/insights' },
  page: { label: 'Page editor', path: '/page-editor' },
  form: { label: 'Form builder', path: '/form-editor' },
  tickets: { label: 'Tickets', path: '/tickets' },
  attendees: { label: 'Attendees', path: '/attendees' },
  invitations: { label: 'Invitations', path: '/invitations' },
  surveys: { label: 'Surveys', path: '/surveys' },
  segments: { label: 'Segments', path: '/segments' },
  offers: { label: 'Offers', path: '/offers' },
  exhibits: { label: 'Exhibitors', path: '/exhibits' },
  sponsors: { label: 'Sponsors', path: '/sponsors' },
  leads: { label: 'Leads', path: '/leads' },
  program: { label: 'Program', path: '/program' },
  submissions: { label: 'Submissions', path: '/submissions' },
  venue: { label: 'Venue map', path: '/venue' },
  seating: { label: 'Seating', path: '/seating' },
  checkin: { label: 'Check-in', path: '/checkin' },
  badges: { label: 'Badges', path: '/badge-designer' },
  whatsapp: { label: 'WhatsApp', path: '/whatsapp' },
  announcements: { label: 'App alerts', path: '/announcements' },
  app: { label: 'Mobile app', path: '/app-settings' },
  reports: { label: 'Reports', path: '/reports' },
  team: { label: 'Team', path: '/team' },
  meetings: { label: 'Meetings', path: '/meetings' },
  matchmaking: { label: 'Matchmaking', path: '/matchmaking' },
  leaderboard: { label: 'Leaderboard', path: '/leaderboard' },
};

export function pageUrl(ev, key) {
  const p = PAGES[key];
  if (!p) return null;
  return p.admin ? eventOrigin(ev, `/admin#${p.admin}`) : `${dashboardOrigin(ev.tenant_id)}${p.path}?event=${ev.id}`;
}

const str = (v, n = 200) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
const json = (o) => JSON.stringify(o);

// The audience a campaign reaches, as routes/registrants.js#email-campaigns
// filters it. Kept to the same three keys so the count shown is the count sent.
function audienceOf(input) {
  const a = {};
  if (STATUSES.includes(input?.status)) a.status = input.status;
  if (UUID.test(String(input?.attendee_type_id || ''))) a.type = input.attendee_type_id;
  if (input?.checked_in === true) a.checked_in = '1';
  if (input?.checked_in === false) a.checked_in = '0';
  return a;
}
async function audienceCount(pool, ev, a) {
  const where = ['event_id = $1']; const vals = [ev.id];
  if (a.status) { vals.push(a.status); where.push(`status = $${vals.length}`); }
  if (a.type) { vals.push(a.type); where.push(`attendee_type_id = $${vals.length}`); }
  if (a.checked_in === '1') where.push('checked_in_at IS NOT NULL');
  if (a.checked_in === '0') where.push('checked_in_at IS NULL');
  const { rows: [r] } = await pool.query(`SELECT count(*)::int AS n FROM registrants WHERE ${where.join(' AND ')}`, vals);
  // The campaign route sends to at most 5,000 at a time.
  return Math.min(r.n, 5000);
}

const AUDIENCE_SCHEMA = {
  type: 'object',
  properties: {
    status: { type: 'string', enum: STATUSES, description: 'Only registrants with this status. Omit for every status.' },
    attendee_type_id: { type: 'string', description: 'Only this attendee type (id from list_attendee_types).' },
    checked_in: { type: 'boolean', description: 'true: only people who checked in. false: only people who have not.' },
  },
  additionalProperties: false,
};

export const TOOLS = [
  {
    name: 'search_help',
    description: 'Search the evenclo help centre. Use it before explaining how any feature works, so the answer matches the product. Returns article slugs, titles, summaries and the dashboard page each one is about.',
    input_schema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'], additionalProperties: false },
  },
  {
    name: 'read_help_article',
    description: 'Read one help article in full, by slug from search_help.',
    input_schema: { type: 'object', properties: { slug: { type: 'string' } }, required: ['slug'], additionalProperties: false },
  },
  {
    name: 'open_page',
    description: 'Give the user a link to a dashboard page. Use it whenever you tell them where something is.',
    input_schema: { type: 'object', properties: { page: { type: 'string', enum: Object.keys(PAGES) } }, required: ['page'], additionalProperties: false },
  },
  {
    name: 'get_event_setup',
    description: 'The event as it stands: dates, venue, timezone, whether the site is published, attendee types, tickets and whether paid ones can be bought, registrations, team size, and emails that failed to send.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'list_attendee_types',
    description: "The event's attendee types with ids, capacities and how many places are taken.",
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'list_email_templates',
    description: 'Email templates that can be sent as a campaign (ids, names, subjects). The event\'s automatic emails (ticket, approval) are not campaigns and are not listed.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'count_audience',
    description: 'How many registrants a campaign audience would reach.',
    input_schema: AUDIENCE_SCHEMA,
  },
  {
    name: 'list_sessions',
    description: 'Programme sessions with ids, times in the venue\'s local time, room and track. Optionally only one day (YYYY-MM-DD, venue time) or titles containing some text.',
    input_schema: {
      type: 'object',
      properties: { day: { type: 'string' }, title_contains: { type: 'string' } },
      additionalProperties: false,
    },
  },
  {
    name: 'list_site_pages',
    description: 'The event website pages: title, address, whether published, and the sections on each in order.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'list_badge_templates',
    description: 'Badge and certificate templates: name, size, orientation, which is the default.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'propose_send_campaign',
    description: 'Prepare sending an existing email template to an audience. Nothing is sent: the user sees the template, the audience and the count, and sends it themselves with a Confirm button. Check the count with count_audience first and say it in your reply.',
    input_schema: {
      type: 'object',
      properties: { template_id: { type: 'string' }, audience: AUDIENCE_SCHEMA },
      required: ['template_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'propose_session_change',
    description: 'Prepare a change to one session: its start, end (venue local time, YYYY-MM-DDTHH:MM) or room. Nothing changes until the user confirms. To move a session keep its length unless asked otherwise. One call per session.',
    input_schema: {
      type: 'object',
      properties: {
        session_id: { type: 'string' },
        starts_at_local: { type: 'string' },
        ends_at_local: { type: 'string' },
        room: { type: 'string' },
      },
      required: ['session_id'],
      additionalProperties: false,
    },
  },
];

export async function runTool(pool, ev, name, input) {
  switch (name) {
    case 'search_help': {
      const words = str(input?.query, 200).toLowerCase().split(/\W+/).filter(w => w.length > 2);
      const scored = searchIndex('en').map(a => {
        const hay = `${a.t} ${a.d} ${a.k}`.toLowerCase();
        return { a, score: words.reduce((n, w) => n + (hay.includes(w) ? (a.t.toLowerCase().includes(w) ? 3 : 1) : 0), 0) };
      }).filter(x => x.score > 0).sort((x, y) => y.score - x.score).slice(0, 6);
      if (!scored.length) return { content: 'No help article matches. Say so rather than guessing how the feature works.' };
      return { content: json(scored.map(({ a }) => ({ slug: a.s, title: a.t, summary: a.d, page: getArticle('en', a.s)?.page || null }))) };
    }
    case 'read_help_article': {
      const a = getArticle('en', str(input?.slug, 120));
      if (!a) return { content: 'No article with that slug.' };
      return { content: `# ${a.title}\n(page: ${a.page || 'none'})\n\n${String(a.body).slice(0, 12000)}` };
    }
    case 'open_page': {
      const key = str(input?.page, 40);
      const href = pageUrl(ev, key);
      if (!href) return { content: 'Unknown page.' };
      return { content: `Link to ${PAGES[key].label} shown to the user.`, link: { label: PAGES[key].label, href } };
    }
    case 'get_event_setup': {
      const q = (sql) => pool.query(sql, [ev.id]).then(r => r.rows);
      const [[counts], types, tickets, providers, [fails]] = await Promise.all([
        q(`SELECT (SELECT count(*)::int FROM registrants WHERE event_id = $1) AS registrations,
                  (SELECT count(*)::int FROM registrants WHERE event_id = $1 AND status = 'confirmed') AS confirmed,
                  (SELECT count(*)::int FROM registrants WHERE event_id = $1 AND checked_in_at IS NOT NULL) AS checked_in,
                  (SELECT count(*)::int FROM event_pages WHERE event_id = $1 AND published_at IS NOT NULL) AS published_pages,
                  (SELECT count(*)::int FROM sessions WHERE event_id = $1) AS sessions,
                  (SELECT count(*)::int FROM users u JOIN events e ON e.tenant_id = u.tenant_id WHERE e.id = $1 AND u.is_active) AS team`),
        q(`SELECT name, capacity FROM event_attendee_types WHERE event_id = $1 AND NOT is_exhibitor ORDER BY sort_order`),
        q(`SELECT name, base_price, visible, disabled FROM tickets WHERE event_id = $1 ORDER BY sort_order`),
        q(`SELECT p.provider, p.label FROM event_enabled_providers ep JOIN tenant_payment_providers p ON p.id = ep.provider_id
            WHERE ep.event_id = $1 AND p.is_active`),
        q(`SELECT count(*)::int AS n FROM (
             SELECT DISTINCT ON (registrant_id, template) status FROM communications_log
              WHERE event_id = $1 AND sent_at > now() - interval '30 days' ORDER BY registrant_id, template, sent_at DESC) x
            WHERE status = 'failed'`),
      ]);
      const paid = tickets.filter(t => Number(t.base_price) > 0 && t.visible && !t.disabled);
      return { content: json({
        title: ev.title, starts: ev.starts_at, ends: ev.ends_at, timezone: ev.timezone,
        venue: [ev.venue_name, ev.venue_city].filter(Boolean).join(', ') || null, site: eventOrigin(ev),
        ...counts, attendee_types: types, tickets: tickets.map(t => ({ name: t.name, price: Number(t.base_price), on_sale: t.visible && !t.disabled })),
        payment_methods: providers, paid_tickets_without_payment_method: paid.length > 0 && !providers.length,
        people_whose_last_email_failed_30d: fails.n,
      }) };
    }
    case 'list_attendee_types': {
      const { rows } = await pool.query(
        `SELECT t.id, t.name, t.capacity, t.requires_approval,
                (SELECT count(*)::int FROM registrants r WHERE r.attendee_type_id = t.id
                   AND r.status NOT IN ('rejected','waitlisted','cancelled')) AS taken
           FROM event_attendee_types t WHERE t.event_id = $1 AND NOT t.is_exhibitor ORDER BY t.sort_order`, [ev.id]);
      return { content: json(rows) };
    }
    case 'list_email_templates': {
      const { rows } = await pool.query(
        `SELECT id, name, subject, updated_at,
                EXISTS (SELECT 1 FROM email_templates a WHERE a.event_id = t.event_id AND a.name = t.name AND a.lang = 'ar') AS has_arabic
           FROM email_templates t WHERE event_id = $1 AND key IS NULL AND COALESCE(lang, 'en') = 'en'
          ORDER BY updated_at DESC LIMIT 50`, [ev.id]);
      return { content: rows.length ? json(rows) : 'This event has no campaign templates yet. They are made in the Email editor.' };
    }
    case 'count_audience': {
      const a = audienceOf(input);
      return { content: json({ audience: a, recipients: await audienceCount(pool, ev, a) }) };
    }
    case 'list_sessions': {
      const vals = [ev.id, ev.timezone || 'UTC'];
      const where = ['s.event_id = $1'];
      const day = str(input?.day, 10);
      if (/^\d{4}-\d{2}-\d{2}$/.test(day)) { vals.push(day); where.push(`(s.starts_at AT TIME ZONE $2)::date = $${vals.length}::date`); }
      const t = str(input?.title_contains, 80);
      if (t) { vals.push(`%${t}%`); where.push(`s.title ILIKE $${vals.length}`); }
      const { rows } = await pool.query(
        `SELECT s.id, s.title, s.room, tr.name AS track,
                to_char(s.starts_at AT TIME ZONE $2, 'YYYY-MM-DD"T"HH24:MI') AS starts_local,
                to_char(s.ends_at AT TIME ZONE $2, 'YYYY-MM-DD"T"HH24:MI') AS ends_local
           FROM sessions s LEFT JOIN tracks tr ON tr.id = s.track_id
          WHERE ${where.join(' AND ')} ORDER BY s.starts_at NULLS LAST, s.sort_order LIMIT 150`, vals);
      return { content: rows.length ? json(rows) : 'No sessions match.' };
    }
    case 'list_site_pages': {
      const { rows } = await pool.query(
        `SELECT p.title, p.slug, p.is_homepage, p.published_at IS NOT NULL AS published,
                COALESCE((SELECT json_agg(s.type ORDER BY s.sort_order) FROM event_sections s WHERE s.page_id = p.id AND s.visible), '[]') AS sections
           FROM event_pages p WHERE p.event_id = $1 ORDER BY p.sort_order`, [ev.id]);
      return { content: rows.length ? json(rows) : 'No pages yet: the site is built in the Page editor.' };
    }
    case 'list_badge_templates': {
      const { rows } = await pool.query(
        `SELECT name, kind, width_mm, height_mm, orientation, is_default, published
           FROM badge_templates WHERE event_id = $1 ORDER BY is_default DESC, name`, [ev.id]);
      return { content: rows.length ? json(rows) : 'No badge templates yet: they are made in the Badges designer.' };
    }
    case 'propose_send_campaign': {
      const id = str(input?.template_id, 40);
      if (!UUID.test(id)) return { content: 'template_id must be an id from list_email_templates.' };
      const { rows: [tpl] } = await pool.query(
        `SELECT id, name, subject FROM email_templates WHERE id = $1 AND event_id = $2 AND key IS NULL`, [id, ev.id]);
      if (!tpl) return { content: 'No campaign template with that id in this event.' };
      const a = audienceOf(input?.audience);
      const n = await audienceCount(pool, ev, a);
      if (!n) return { content: 'That audience has nobody in it. Nothing to propose.' };
      const who = [a.status || 'every status', a.type ? 'one attendee type' : null,
        a.checked_in === '1' ? 'checked in' : a.checked_in === '0' ? 'not checked in' : null].filter(Boolean).join(', ');
      return {
        content: `Shown to the user for confirmation: "${tpl.name}" to ${n} people. Nothing has been sent.`,
        proposal: {
          title: `Send “${tpl.name}” to ${n} ${n === 1 ? 'person' : 'people'}`,
          detail: `Subject: ${tpl.subject || '(none)'} · Audience: ${who}`,
          method: 'POST', path: `/events/${ev.id}/email-campaigns`, body: { template_id: tpl.id, audience: a },
          confirm: `Send to ${n}`,
        },
      };
    }
    case 'propose_session_change': {
      const id = str(input?.session_id, 40);
      if (!UUID.test(id)) return { content: 'session_id must be an id from list_sessions.' };
      const { rows: [s] } = await pool.query(
        `SELECT id, title, room,
                to_char(starts_at AT TIME ZONE $3, 'YYYY-MM-DD"T"HH24:MI') AS starts_local,
                to_char(ends_at AT TIME ZONE $3, 'YYYY-MM-DD"T"HH24:MI') AS ends_local
           FROM sessions WHERE id = $1 AND event_id = $2`, [id, ev.id, ev.timezone || 'UTC']);
      if (!s) return { content: 'No session with that id in this event.' };
      const body = {}; const changes = [];
      for (const k of ['starts_at_local', 'ends_at_local']) {
        if (input?.[k] == null) continue;
        if (!LOCAL.test(String(input[k]))) return { content: `${k} must look like 2026-03-14T11:00 (venue time).` };
        body[k] = input[k];
      }
      const start = body.starts_at_local || s.starts_local, end = body.ends_at_local || s.ends_local;
      if (start && end && end <= start) return { content: 'That would end the session before it starts.' };
      const at = (v) => (v ? v.replace('T', ' ') : 'unset');
      if (body.starts_at_local) changes.push(`starts ${at(s.starts_local)} → ${at(body.starts_at_local)}`);
      if (body.ends_at_local) changes.push(`ends ${at(s.ends_local)} → ${at(body.ends_at_local)}`);
      const room = str(input?.room, 120);
      if (room && room !== s.room) { body.room = room; changes.push(`room ${s.room || 'none'} → ${room}`); }
      if (!changes.length) return { content: 'Nothing would change.' };
      return {
        content: `Shown to the user for confirmation: ${s.title}: ${changes.join('; ')}. Not changed yet.`,
        proposal: {
          title: `Change “${s.title}”`, detail: changes.join(' · '),
          method: 'PATCH', path: `/sessions/${s.id}`, body, confirm: 'Apply',
        },
      };
    }
    default:
      return { content: 'Unknown tool.' };
  }
}
