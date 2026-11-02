// scripts/summit-demo.mjs
// Dresses ONE existing event as "evenclo Summit", the demo used in the investor
// video: the theme (taken from the summit's pasted hero), the built-in sections
// after the pasted ones, and a summit programme (speakers, tracks, sessions).
//
//   DATABASE_URL=... node scripts/summit-demo.mjs --slug <slug> [--dry-run] [--title t] [--hero file] [--about file]
//
// Pasted-code sections (type 'custom' with override_html) are left exactly as
// they are, so it can run on the live event without touching the organiser's
// hero. --hero/--about load pasted code from a file, for a local copy only.
//
// It writes SQL rather than calling the API for the seeder's reason: the
// creation endpoints send email and fire webhooks. Everything is scoped to the
// one event the slug names. Speakers and sessions of that event are REPLACED.
// Names, talks and companies are fictional; portraits are Unsplash photographs.

import pg from 'pg';
import { readFileSync } from 'node:fs';
import { buildPageSnapshot } from '../routes/pages.js';

const arg = (k) => (process.argv.includes(k) ? process.argv[process.argv.indexOf(k) + 1] : undefined);
const SLUG = arg('--slug');
if (!SLUG) { console.error('usage: --slug <event slug> [--hero file] [--about file]'); process.exit(1); }
const DRY = process.argv.includes('--dry-run');
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
// Everything runs in one transaction on one client; --dry-run rolls it back.
let client;
const q = (sql, params) => client.query(sql, params);

// ── the look, read off the hero's own :root ────────────────────────────────
const INK = '#22231f', SAGE = '#e6e9e0', LIME = '#ccff00', NIGHT = '#141412', GREEN = '#2f6b2f';
const COLORS = { primary_color: LIME, accent_color: GREEN, bg_color: SAGE, surface_color: '#f2f4ee', text_color: INK, font_family: 'Space Grotesk' };
const THEME = {
  fonts: { display: { family: 'Anton', weights: [400] }, body: { family: 'Space Grotesk', weights: [400, 500, 700] },
           mono: { family: 'Space Grotesk', weights: [500, 700] } },
  tracking: { display: 0.005, heading: 0.01, eyebrow: 0.08 },
  radius: { sm: 6, md: 14, lg: 28 },
  case: { eyebrow: 'uppercase' },
  container: { width: 1280, gutter: 32 },
  // /register: an info panel beside the form and a pass-style thank-you.
  form: {
    radius: 10, inputs: 'filled', width: 600,
    // Buttons in the hero's CTA style: chartreuse, ink capitals.
    custom_css: '.erf-btn-primary{background:var(--erf-primary);color:var(--erf-text);box-shadow:none;border-radius:8px;text-transform:uppercase;letter-spacing:.02em}',
    aside: {
      image_url: 'https://images.unsplash.com/photo-1540575467063-178a50c2df87?w=1200&q=80&auto=format&fit=crop',
      kicker: '6 to 8 November, Cairo',
      heading: 'Get your pass',
      body: 'Three days of talks, workshops and live demos for people who build. Pick a pass, tell us a little about yourself, and your badge is waiting at the door.',
      items: [{ label: 'Dates', value: '6 to 8 Nov 2026' }, { label: 'Where', value: 'Downtown Cairo' },
              { label: 'Stages', value: '3' }, { label: 'Workshops', value: '12' },
              { label: 'Pay by', value: 'Card or transfer' }, { label: 'Ticket by', value: 'WhatsApp and email' }],
      note: 'Student passes need a university email. Full refund up to 14 days before.',
    },
    success: {
      kicker: 'Pass confirmed',
      heading: "You're in.",
      body: 'Your QR ticket is on its way by email and WhatsApp. Keep it on your phone; your badge prints when you scan in.',
      steps: ['Find the QR ticket in your inbox', 'Book workshops when sign-ups open', 'Scan in at the door on 6 November'],
    },
  },
};
// The live event's own names for the same two questions.
const ALSO_FROM = { 'Hospital or organisation': 'Company', 'Job title': 'Position' };
// Custom questions, renamed in place (seeded answers point at them), then added.
const FIELDS = [
  ['Hospital or organisation', 'Company or university', 'text', null, null, 6],
  ['Job title', 'Role', 'select', ['Founder', 'Engineer', 'Designer', 'Product', 'Investor', 'Student', 'Other'], null, 6],
  ['Medical registration number', 'What are you building?', 'textarea', null, 'One line is plenty. Leave blank if you are still deciding.', 12],
  ['Which sessions interest you most?', 'What do you want from the summit?', 'checkbox',
    ['Hiring', 'Raising', 'Finding customers', 'Learning a craft', 'Meeting a co-founder', 'Just the talks'], 'Pick as many as you like.', 12],
  ['Is this your first Cairo MedTech congress?', 'Is this your first evenclo Summit?', 'radio', ['Yes', 'No'], null, 6],
  [null, 'T-shirt size', 'select', ['XS', 'S', 'M', 'L', 'XL', 'XXL'], 'Every pass comes with one.', 6],
  [null, 'Workshops you would like to join', 'checkbox',
    ['One checkout, three ways to pay', 'Shipping for a clinic floor', 'Arabic models in practice'], 'Seats are confirmed when sign-ups open.', 12],
];
const DARK = { background: { type: 'color', color: NIGHT },
               colors: { bg: NIGHT, surface: '#1d1d1a', text: '#f1f2ec', muted: '#a4a69c', accent: LIME, primary: LIME } };
// Section headings in the hero's voice: Anton capitals, tight leading.
const HEAD = { heading: { font: 'display', size: '4xl', weight: 400, case: 'upper', leading: 0.92, tracking: 0.005 } };

// ── programme ──────────────────────────────────────────────────────────────
const U = (id) => `https://images.unsplash.com/photo-${id}?w=900&q=80&auto=format&fit=crop`;
const SPEAKERS = [
  ['Mariam Fouad', 'Founder', 'Tawla', 'Opening keynote', U('1494790108377-be9c29b29330'),
    'Built Tawla from a two-person kitchen-booking tool to the reservations desk behind 1,900 Cairo restaurants.'],
  ['Karim Nassar', 'Head of Design', 'Qanater', 'Design systems', U('1531427186611-ecfd6d936c79'),
    'Runs a design team of fourteen across Cairo and Amman and still reviews every button by hand.'],
  ['Hana Radwan', 'Staff Engineer', 'Masar Pay', 'Payments', U('1531123897727-8f129e1688ce'),
    'Keeps a payments stack up through Ramadan peaks. Talks about the boring parts that make it work.'],
  ['Omar Halim', 'Partner', 'Delta Ventures', 'Fireside', U('1519085360753-af0119f7cbe7'),
    'Has backed thirty-one companies at pre-seed and turned down far more. Will say why on stage.'],
  ['Salma Ezzat', 'Product Lead', 'Rafiq Health', 'Workshop', U('1544005313-94ddf0286df2'),
    'Ships software for clinics that open at seven and close when the last patient leaves.'],
  ['Tarek Zohdy', 'CTO', 'Sahl Logistics', 'Live demo', U('1599566150163-29194dcaad36'),
    'Routes 40,000 deliveries a day through streets that are not on the map yet.'],
  ['Reem Shafik', 'Researcher', 'Cairo AI Lab', 'Arabic NLP', U('1534528741775-53994a69daeb'),
    'Works on Arabic language models that understand dialect without being told which one.'],
  ['Ziad Maher', 'Founder', 'Bab Studio', 'Closing set', U('1506794778202-cad84cf45f1d'),
    'A games studio of nine people with two titles in the top hundred. Closes the summit.'],
];
// The live schedule groups sessions by track, so the tracks are the three days
// and the stage goes in `room`.
const TRACKS = [['Fri 6 Nov', LIME], ['Sat 7 Nov', '#7a8f3a'], ['Sun 8 Nov', '#2f6b2f']];
// Created when missing. Without a payment method on the event they are free,
// so nobody gets stuck at a checkout that cannot take money.
const PASSES = [['3-day pass', 'Every stage, every day, the demo alley and the afterparty.', 3200],
  ['Day pass', 'One day of your choice.', 1200], ['Student', 'Register with your university email.', 900],
  ['Speaker', 'For people on the programme.', 0], ['Press', 'Accredited media.', 0]];
// Renames in place (registrants point at these rows), matched by the current name.
const RENAME_TYPES = [['Attendee', '3-day pass', 'Every stage, every day, the demo alley and the afterparty.'],
  ['Delegate', '3-day pass', 'Every stage, every day, the demo alley and the afterparty.'],
  ['Resident / Trainee', 'Day pass', 'One day of your choice.'], ['Nurse / Allied Health', 'Student', 'Register with your university email.'],
  ['Presenter', 'Speaker', 'For people on the programme.'], ['Exhibitor Staff', 'Partner staff', 'For people working a stand.'], ['Press', 'Press', 'Accredited media.']];
const RENAME_TICKETS = [
  ['Early Bird Delegate', '3-day pass, early', 'Every stage, all three days, the demo alley and the afterparty.'],
  ['Standard Delegate', '3-day pass', 'Every stage, all three days, the demo alley and the afterparty.'],
  ['Resident / Trainee', 'Student pass', 'All three days. Register with your university email.'],
  ['Nurse / Allied Health', 'Day pass, Friday', 'Openers, the main stage and the demo alley on 6 November.'],
  ['Day Pass — Saturday', 'Day pass, Saturday', 'The workshop floor day: talks, demos and office hours on 7 November.'],
  ['Workshop: Live Radial Access', 'Workshop: one checkout, three ways to pay', 'Hands-on, forty seats. Add it to any pass.'],
  ['Workshop: Echo in the Acute Setting', 'Workshop: shipping for a clinic floor', 'Hands-on, forty seats. Add it to any pass.']];
// [day, hh, mm, minutes, title, track, type, speaker indexes]
const PROGRAMME = [
  [0, 10, 0, 45, 'Doors, badges and coffee', 'Main Stage', 'break', []],
  [0, 11, 0, 40, 'Opening keynote: the year we stopped waiting', 'Main Stage', 'keynote', [0]],
  [0, 12, 0, 45, 'Design systems that survive a second language', 'Main Stage', 'talk', [1]],
  [0, 14, 0, 90, 'Workshop: one checkout, three ways to pay', 'Workshop Floor', 'workshop', [2]],
  [0, 16, 0, 60, 'Demo alley opens', 'Demo Alley', 'talk', [5]],
  [1, 10, 0, 50, 'Routing a city that changes every week', 'Main Stage', 'talk', [5]],
  [1, 11, 0, 90, 'Workshop: shipping for a clinic floor', 'Workshop Floor', 'workshop', [4]],
  [1, 13, 0, 45, 'Arabic models that know the dialect', 'Main Stage', 'talk', [6]],
  [1, 15, 0, 60, 'Office hours with people who have done it', 'Demo Alley', 'panel', [0, 2, 3]],
  [2, 11, 0, 45, 'Fireside: what a pre-seed cheque is really for', 'Main Stage', 'panel', [3, 0]],
  [2, 12, 30, 60, 'Partner showcase', 'Demo Alley', 'talk', []],
  [2, 15, 0, 40, 'Closing set: nine people, two hits', 'Main Stage', 'keynote', [7]],
  [2, 20, 0, 180, 'Afterparty', 'Main Stage', 'break', []],
];
const DAY0 = '2026-11-06';
const at = (d, h, m) => new Date(`${DAY0}T00:00:00+02:00`).getTime() + ((d * 24 + h) * 60 + m) * 6e4;

// ── sections after the pasted ones ─────────────────────────────────────────
const FOOTER_HTML = readFileSync(new URL('./fixtures/summit-footer.html', import.meta.url), 'utf8');
const CONFIRM_HTML = readFileSync(new URL('./fixtures/summit-confirmation.html', import.meta.url), 'utf8');
const SECTIONS = [
  ['speakers', { label: 'The line-up', heading: 'Speakers', source: 'live', layout: 'showcase', detail_label: 'Read more' },
    { ...DARK, type: HEAD, spacing: { top: 120, bottom: 140 } }],
  ['schedule_agenda', { label: 'Programme', heading: 'Three days hour by hour', source: 'live', layout: 'board' },
    { type: HEAD, spacing: { top: 120, bottom: 120 } }],
  ['faq_accordion', { label: 'Before you come', heading: 'Questions', layout: 'columns', faqs: [
    { question: 'Where is it?', answer: 'Downtown Cairo, across three halls and a terrace. The full address is on your ticket.' },
    { question: 'What does a pass include?', answer: 'Every talk on every stage, the demo alley and the afterparty. Workshops are booked separately, first come.' },
    { question: 'Is there a student rate?', answer: 'Yes. Register with your university email and the student price applies.' },
    { question: 'Can I pay by bank transfer?', answer: 'Yes. Choose transfer at checkout and upload the receipt; your ticket is confirmed when it clears.' },
    { question: 'Which language are the talks in?', answer: 'Mostly English, with Arabic sessions marked on the programme.' },
    { question: 'Can I get a refund?', answer: 'Up to fourteen days before the summit, in full.' } ] },
    { type: HEAD, spacing: { top: 120, bottom: 120 } }],
  ['custom', { heading: '', body: '' }, {}, FOOTER_HTML],
];

// Turns a live page's scoped custom code back into source the renderer can
// re-scope: `.evc-cc[data-cc="…"]` was `:root`/`html`/`body` before scoping.
const unscope = (html) => html.replace(/\.evc-cc\[data-cc="[^"]+"\]/g, ':root');

async function main() {
  client = await pool.connect();
  await q('BEGIN');
  const ev = (await q('SELECT id, tenant_id FROM events WHERE slug = $1', [SLUG])).rows[0];
  if (!ev) throw new Error(`no event with slug ${SLUG}`);

  await q(`UPDATE events SET primary_color=$2, accent_color=$3, bg_color=$4, surface_color=$5, text_color=$6,
             font_family=$7, theme=$8, timezone='Africa/Cairo', venue_city='Cairo' WHERE id=$1`,
    [ev.id, COLORS.primary_color, COLORS.accent_color, COLORS.bg_color, COLORS.surface_color, COLORS.text_color,
     COLORS.font_family, JSON.stringify(THEME)]);
  // A live event keeps its own dates; a local copy gets the summit's.
  if (arg('--hero')) await q('UPDATE events SET starts_at=$2, ends_at=$3 WHERE id=$1', [ev.id, new Date(at(0, 10, 0)), new Date(at(2, 23, 0))]);

  if (arg('--title')) await q('UPDATE events SET title=$2 WHERE id=$1', [ev.id, arg('--title')]);
  await q("UPDATE events SET form_submit_label='Get my pass' WHERE id=$1", [ev.id]);
  for (const [from, name, description] of RENAME_TYPES)
    await q('UPDATE event_attendee_types SET name=$3, description=$4 WHERE event_id=$1 AND name=$2', [ev.id, from, name, description]);
  const paid = (await q('SELECT 1 FROM event_payment_settings WHERE event_id=$1', [ev.id])).rowCount > 0;
  for (const [i, [name, description, price]] of PASSES.entries()) {
    if (!(await q('SELECT 1 FROM event_attendee_types WHERE event_id=$1 AND name=$2', [ev.id, name])).rowCount)
      await q('INSERT INTO event_attendee_types (event_id, name, description, price, sort_order) VALUES ($1,$2,$3,$4,$5)',
        [ev.id, name, description, paid ? price : 0, i]);
  }
  for (const [from, name, description] of RENAME_TICKETS)
    await q('UPDATE tickets SET name=$3, description=$4 WHERE event_id=$1 AND name IN ($2, $3)', [ev.id, from, name, description]);

  let fo = (await q('SELECT coalesce(max(sort_order),0)+1 AS n FROM event_registration_fields WHERE event_id=$1', [ev.id])).rows[0].n;
  for (const [fromRaw, label, type, options, helper, width] of FIELDS) {
    const from = fromRaw ? [fromRaw].concat(ALSO_FROM[fromRaw] || []) : null;
    const opts = options ? JSON.stringify(options.map(o => ({ label: o, value: o }))) : null;
    const hit = from && (await q(`UPDATE event_registration_fields SET label=$3, field_type=$4, options=$5, helper_text=$6, width=$7
                                  WHERE event_id=$1 AND label = ANY($2::text[]) AND NOT is_built_in`, [ev.id, from, label, type, opts, helper, width])).rowCount;
    const exists = (await q('SELECT 1 FROM event_registration_fields WHERE event_id=$1 AND label=$2', [ev.id, label])).rowCount;
    if (!hit && !exists) await q(`INSERT INTO event_registration_fields (event_id, label, field_type, required, options, helper_text, width, sort_order, is_built_in, attendee_editable)
                                   VALUES ($1,$2,$3,false,$4,$5,$6,$7,false,true)`, [ev.id, label, type, opts, helper, width, fo++]);
  }

  // The confirmation email in the same look, as the email editor would save it.
  // English only: an Arabic registrant still gets the built-in Arabic.
  const mail = [ev.id, "You're in: your pass for {{event_title}}", CONFIRM_HTML];
  if (!(await q(`UPDATE email_templates SET subject=$2, body_html=$3, updated_at=now()
                 WHERE event_id=$1 AND key='confirmation' AND lang='en'`, mail)).rowCount)
    await q(`INSERT INTO email_templates (event_id, key, lang, name, subject, body_html)
             VALUES ($1, 'confirmation', 'en', 'Confirmation', $2, $3)`, mail);

  // The badge: an A6 lanyard card in the page's look, on every pass.
  const T = (id, x, y, w, h, content, style) => ({ id, type: 'text', x_mm: x, y_mm: y, w_mm: w, h_mm: h, z: 3, content, style });
  const R = (id, x, y, w, h, fill, radius = 0) => ({ id, type: 'shape', shape: 'rect', x_mm: x, y_mm: y, w_mm: w, h_mm: h, z: 1, fill, radius_mm: radius });
  const ANTON = "Anton, Impact, 'Arial Narrow', sans-serif", GROT = "'Space Grotesk', Arial, sans-serif";
  const BADGE = { elements: [
    R('band', 0, 0, 100, 36, LIME),
    T('event', 8, 7, 84, 14, 'evenclo Summit', { font_family: ANTON, font_size_pt: 30, color: INK, uppercase: true, line_height: 1 }),
    T('dates', 8, 23, 84, 6, '6 to 8 Nov 2026, Cairo', { font_family: GROT, font_size_pt: 9, font_weight: 'bold', color: INK, uppercase: true }),
    T('name', 8, 46, 84, 30, '{{full_name}}', { font_family: ANTON, font_size_pt: 34, color: INK, uppercase: true, line_height: 0.95, valign: 'bottom' }),
    T('company', 8, 78, 84, 7, '{{company_name}}', { font_family: GROT, font_size_pt: 11, color: INK }),
    R('pill', 8, 90, 44, 9, NIGHT, 4.5),
    T('type', 8, 90, 44, 9, '{{attendee_type_name}}', { font_family: GROT, font_size_pt: 9, font_weight: 'bold', color: LIME, align: 'center', valign: 'middle', uppercase: true }),
    R('qrbg', 58, 88, 34, 34, '#ffffff', 3),
    { id: 'qr', type: 'qr', x_mm: 60, y_mm: 90, w_mm: 30, h_mm: 30, z: 3, source: 'qr_code' },
    T('scan', 8, 108, 46, 12, 'Scan at every door. Your badge is your ticket.', { font_family: GROT, font_size_pt: 7.5, color: INK, line_height: 1.3 }),
    R('strip', 0, 130, 100, 10, NIGHT),
    T('strip-t', 8, 132.6, 84, 5, 'Talks  /  Workshops  /  Demo alley', { font_family: GROT, font_size_pt: 7.5, font_weight: 'bold', color: LIME, uppercase: true }),
  ] };
  let badge = (await q("SELECT id FROM badge_templates WHERE event_id=$1 AND name='Summit badge'", [ev.id])).rows[0];
  if (badge) await q('UPDATE badge_templates SET design_json=$2, updated_at=now() WHERE id=$1', [badge.id, JSON.stringify(BADGE)]);
  else badge = (await q(`INSERT INTO badge_templates (event_id, name, kind, media_type, width_mm, height_mm, orientation, bleed_mm, safe_margin_mm, mode, background, is_default, published, design_json)
                         VALUES ($1,'Summit badge','badge','paper',100,140,'portrait',0,5,'visual',$2,false,true,$3) RETURNING id`,
    [ev.id, SAGE, JSON.stringify(BADGE)])).rows[0];
  await q("UPDATE badge_templates SET is_default = (id = $2) WHERE event_id=$1 AND coalesce(kind,'badge')='badge'", [ev.id, badge.id]);
  await q('UPDATE event_attendee_types SET badge_template_id=$2 WHERE event_id=$1', [ev.id, badge.id]);

  // ── programme: replace ──
  await q('DELETE FROM session_speakers WHERE session_id IN (SELECT id FROM sessions WHERE event_id=$1)', [ev.id]);
  await q('DELETE FROM sessions WHERE event_id=$1', [ev.id]);
  await q('DELETE FROM speakers WHERE event_id=$1', [ev.id]);
  await q('DELETE FROM tracks WHERE event_id=$1', [ev.id]);
  const spIds = [];
  for (const [i, [name, title, org, tag, photo, bio]] of SPEAKERS.entries()) {
    spIds.push((await q(`INSERT INTO speakers (event_id, full_name, title, organization, tag, photo_url, bio, sort_order, hidden)
                         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,false) RETURNING id`, [ev.id, name, title, org, tag, photo, bio, i])).rows[0].id);
  }
  const trackIds = {};
  for (const [i, [name, color]] of TRACKS.entries()) {
    trackIds[name] = (await q(`INSERT INTO tracks (event_id, name, color_hex, sort_order, hidden) VALUES ($1,$2,$3,$4,false) RETURNING id`,
      [ev.id, name, color, i])).rows[0].id;
  }
  for (const [i, [d, h, m, mins, title, track, type, who]] of PROGRAMME.entries()) {
    const s = at(d, h, m);
    const sid = (await q(`INSERT INTO sessions (event_id, track_id, title, starts_at, ends_at, room, session_type, sort_order, hidden, capacity, highlighted)
                          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,false,$9,$10) RETURNING id`,
      [ev.id, trackIds[TRACKS[d][0]], title, new Date(s), new Date(s + mins * 6e4), track, type, i,
       type === 'workshop' ? 40 : 600, type === 'keynote'])).rows[0].id;
    for (const k of who) await q('INSERT INTO session_speakers (session_id, speaker_id) VALUES ($1,$2)', [sid, spIds[k]]);
  }

  // ── pages ──
  let page = (await q('SELECT id FROM event_pages WHERE event_id=$1 AND is_homepage ORDER BY sort_order LIMIT 1', [ev.id])).rows[0];
  if (!page) page = (await q(`INSERT INTO event_pages (event_id, slug, title, is_homepage, sort_order) VALUES ($1,'home','Home',true,0) RETURNING id`, [ev.id])).rows[0];
  // The tab title and link previews follow the event, not whatever seeded it.
  await q(`UPDATE event_pages p SET meta_title = e.title,
             meta_description = 'Three days of talks, workshops and live demos for people who build. 6 to 8 November, Cairo.'
           FROM events e WHERE p.id = $1 AND e.id = p.event_id`, [page.id]);
  const pasted = [arg('--hero'), arg('--about')].filter(Boolean);
  if (pasted.length) await q('DELETE FROM event_sections WHERE page_id=$1', [page.id]);
  else {
    // Pasted code is kept whatever the section's type (the live hero is a 'hero').
    // ...except this script's own footer, which it adds again below.
    await q("DELETE FROM event_sections WHERE page_id=$1 AND (coalesce(override_html,'') = '' OR override_html = $2)", [page.id, FOOTER_HTML]);
    const kept = (await q('SELECT id, override_html, override_js FROM event_sections WHERE page_id=$1', [page.id])).rows;
    for (const k of kept) {
      // The About block's script repeated the hero's "const words", so it never
      // ran and its text stayed invisible. Keep only its reveal code, in a block.
      const js = k.override_js || '';
      const cut = js.indexOf('// About section');
      const fixedJs = cut >= 0 && /const words/.test(js) ? '{\n' + js.slice(cut).replace(/<\/script>\s*$/, '') + '\n}' : js;
      const fixedHtml = (k.override_html || '')
        .replace('<a href="#" class="header__cta">', '<a href="/register" class="header__cta">')
        .replace('<a class="btn btn--solid" href="#">Get tickets</a>', '<a class="btn btn--solid" href="/register">Get tickets</a>');
      if (fixedJs !== js || fixedHtml !== k.override_html)
        await q('UPDATE event_sections SET override_js=$2, override_html=$3 WHERE id=$1', [k.id, fixedJs || null, fixedHtml]);
    }
  }
  let order = pasted.length ? 0
    : (await q('SELECT coalesce(max(sort_order),-1)+1 AS n FROM event_sections WHERE page_id=$1', [page.id])).rows[0].n;
  for (const file of pasted) {
    await q(`INSERT INTO event_sections (page_id, type, sort_order, visible, content, settings, override_html)
             VALUES ($1,'custom',$2,true,'{}','{}',$3)`, [page.id, order++, unscope(readFileSync(file, 'utf8'))]);
  }
  for (const [type, content, settings, html] of SECTIONS) {
    await q(`INSERT INTO event_sections (page_id, type, sort_order, visible, content, settings, override_html)
             VALUES ($1,$2,$3,true,$4,$5,$6)`, [page.id, type, order++, JSON.stringify(content), JSON.stringify(settings), html || null]);
  }
  // A CMS register page frames the form; hide (not delete) its cover and old
  // footer so the form's own side panel leads, and close on the summit footer.
  const reg = (await q("SELECT id FROM event_pages WHERE event_id=$1 AND slug='register'", [ev.id])).rows[0];
  if (reg) {
    await q("UPDATE event_sections SET visible=false WHERE page_id=$1 AND type IN ('cover','footer') AND coalesce(override_html,'')=''", [reg.id]);
    if (!(await q("SELECT 1 FROM event_sections WHERE page_id=$1 AND type='custom' AND override_html=$2", [reg.id, FOOTER_HTML])).rowCount)
      await q("INSERT INTO event_sections (page_id, type, sort_order, visible, content, settings, override_html) VALUES ($1,'custom',99,true,'{}','{}',$2)",
        [reg.id, FOOTER_HTML]);
  }
  if (DRY) { await q('ROLLBACK'); console.log('dry run: rolled back, nothing written'); return; }
  await q('COMMIT');
  // Publish the way the editor's Publish button does, or the old snapshot keeps serving.
  for (const pid of [page.id, reg && reg.id].filter(Boolean)) {
    const snap = await buildPageSnapshot(pool, pid);
    await pool.query('UPDATE event_pages SET published_snapshot=$1, published_at=now(), snapshot_version=2 WHERE id=$2',
      [JSON.stringify(snap), pid]);
  }
  console.log(`dressed ${SLUG}: ${SPEAKERS.length} speakers, ${PROGRAMME.length} sessions, ${SECTIONS.length + pasted.length} sections added`);
}

main().then(() => { client.release(); return pool.end(); }, async (e) => {
  console.error(e.message);
  if (client) { await client.query('ROLLBACK').catch(() => {}); client.release(); }
  await pool.end(); process.exit(1);
});
