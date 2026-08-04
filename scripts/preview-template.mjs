// Render a template's ACTUAL seed to an HTML file, filled with demo content, so
// you can look at what an organizer gets on day one instead of at an empty
// shell. No database: it runs the same seed() the create-event flow runs
// against a fake pg client, then hands the sections to the real renderer.
//
//   node scripts/preview-template.mjs                     # meridian → ./preview-meridian.html
//   node scripts/preview-template.mjs aurora
//   node scripts/preview-template.mjs vivid out.html
//   node scripts/preview-template.mjs meridian out.html --empty   # no demo content
//   node scripts/preview-template.mjs --all                       # every template
//
// This is what the template screenshots come from. It is also the honest half
// of "seed a demo event": everything except writing rows, which needs a live
// database and belongs in a migration-style script, not here.
import fs from 'fs';
import path from 'path';
import { SITE_TEMPLATES } from '../templates/site-templates.js';
import { renderPageHtml } from '../section-renderer.js';

const argv = process.argv.slice(2).filter(a => a !== '--all' && a !== '--empty');
const EMPTY = process.argv.includes('--empty');
const ALL = process.argv.includes('--all');
const keys = ALL ? Object.keys(SITE_TEMPLATES) : [argv[0] || 'meridian'];
if (!ALL && !SITE_TEMPLATES[keys[0]]) {
  console.error(`Unknown template "${keys[0]}". Try: ${Object.keys(SITE_TEMPLATES).join(', ')}`);
  process.exit(1);
}

for (const key of keys) {
  const out = (!ALL && argv[1]) || `preview-${key}.html`;
  await renderTemplate(key, out);
}

async function renderTemplate(key, out) {

  const pages = [];
  let cur = null;
  const fake = { query: async (sql, params) => {
    if (/INSERT INTO event_pages/.test(sql)) {
      cur = { slug: params[1], title: params[2], sections: [] }; pages.push(cur);
      return { rows: [{ id: 'page-' + pages.length }] };
    }
    if (/INSERT INTO event_sections/.test(sql)) {
      cur.sections.push({ id: 's' + cur.sections.length, type: params[1], sort_order: params[2],
        content: JSON.parse(params[3]), settings: JSON.parse(params[4]), override_css: params[5] });
    }
    return { rows: [] };
  } };
  await SITE_TEMPLATES[key].seed(fake, 'event-1');
  const home = pages[0];

  // What the organizer would have added by launch: the live-bound sections read
  // from event.program, the rest from their own content.
  const program = {
    speakers: [
      ['Yasmine Marei','VP Product','Halasat','Opening keynote'], ['Tarek Fahmy','Founder','Bardi Labs','Closing keynote'],
      ['Lina Haddad','Head of Design','Waslah','Design systems'], ['Omar Zeidan','Director of Growth','Sanabel','Growth'],
      ['Farah El-Kholy','Principal Engineer','Nubis Cloud','AI in production'], ['Karim Nassar','Chief Product Officer','Qanater Bank','Fintech'],
      ['Dalia Sobhy','Research Lead','Mizan','Research'], ['Hussein Barakat','Founder','Delta Founders','Teams'],
    ].map(([full_name, title, organization, tag]) => ({ full_name, title, organization, tag, bio: '', photo_url: null })),
    tracks: [], sessions: [],
  };

  // --empty shows the template as a brand-new event actually gets it: live
  // sections with nothing in them yet. Useful for checking empty states.
  for (const s of (EMPTY ? [] : home.sections)) {
    if (s.type === 'schedule_agenda') {
      s.content.source = 'manual';
      s.content.days = [
        { label: 'Day one', sublabel: 'Thu 12 Nov', sessions: [
          { time: '08:00', duration: 'Doors',  track: 'Doors',      title: 'Registration and badge collection', speaker: 'Coffee on the terrace', room: 'Foyer' },
          { time: '09:30', duration: '45 min', track: 'Keynote',    title: 'Opening keynote — the roadmap we threw away', speaker: 'Yasmine Marei · Halasat', room: 'Stage 1' },
          { time: '10:30', duration: '35 min', track: 'Main stage', title: 'Pricing a product for three currencies', speaker: 'Karim Nassar · Qanater Bank', room: 'Stage 1' },
          { time: '11:20', duration: '35 min', track: 'Track 2',    title: 'Design tokens after the rebrand', speaker: 'Lina Haddad · Waslah', room: 'Stage 2' },
          { time: '12:00', duration: '90 min', track: 'Break',      title: 'Lunch and matchmaking round one', speaker: 'Assigned tables by problem area', room: 'Terrace' },
          { time: '13:40', duration: '35 min', track: 'Main stage', title: 'Shipping AI features people actually keep', speaker: 'Farah El-Kholy · Nubis Cloud', room: 'Stage 1' },
        ] },
        { label: 'Day two', sublabel: 'Fri 13 Nov', sessions: [
          { time: '09:00', duration: '35 min', track: 'Main stage', title: 'Retention is a product problem, not a campaign', speaker: 'Omar Zeidan · Sanabel', room: 'Stage 1' },
          { time: '11:30', duration: '90 min', track: 'Workshop',   title: 'Evidence-based roadmapping', speaker: '30 seats · bundle ticket only', room: 'Hall B' },
          { time: '20:00', duration: '—',      track: 'Social',     title: 'Riverside gala dinner', speaker: 'Separate ticket · dress code smart', room: 'Terrace' },
        ] },
        { label: 'Day three', sublabel: 'Sat 14 Nov', sessions: [
          { time: '09:00', duration: '35 min', track: 'Main stage', title: 'The onboarding rewrite that failed twice', speaker: 'Rana Sayed · Tamweel', room: 'Stage 1' },
          { time: '15:30', duration: '45 min', track: 'Keynote',    title: 'Closing keynote — the next ten years', speaker: 'Tarek Fahmy · Bardi Labs', room: 'Stage 1' },
        ] },
      ];
    }
    if (s.type === 'pricing_tickets') s.content.tiers = [
      { name: 'Community', price: '1,900', currency: 'EGP ', availability: 'Students, NGOs, between roles',
        features: ['All three days, all stages', 'Expo floor access', 'Talk recordings, 12 months', '✗ Lunch not included', '✗ No workshop day'], cta_label: 'Apply for community rate' },
      { name: 'Early bird', price: '3,600', currency: 'EGP ', featured: true, price_note: 'then 4,900', availability: '184 of 900 left · ends 31 Aug',
        features: ['All three days, all stages', 'Lunch and coffee daily', 'Expo floor and matchmaking list', 'Talk recordings, 12 months', 'Free transfer until 1 Nov'], cta_label: 'Get this ticket' },
      { name: 'Workshop bundle', price: '4,900', currency: 'EGP ', price_note: 'save 600', availability: '62 of 180 seats left',
        features: ['Everything in Early bird', 'Workshop day, 11 Nov', 'Pick two of six sessions', 'Materials and templates', 'Priority seating on Stage 1'], cta_label: 'Get this ticket' },
      { name: 'Team of five', price: '16,200', currency: 'EGP ', price_note: '20% off', availability: 'One invoice · ETA compliant', availability_tone: 'out',
        features: ['Five Early bird passes', 'One invoice, one payment', 'Name your attendees until 1 Nov', 'Reserved table at lunch', 'Company name on badges'], cta_label: 'Request an invoice' },
    ];
    if (s.type === 'testimonials') s.content.items = [
      { quote: 'I came for two specific talks and left with a rewritten Q1 roadmap. The pricing session alone changed how we structure our tiers.', name: 'Rana Sayed', role: 'Head of Product · Tamweel' },
      { quote: 'First conference in years where nobody read their slides at me. Every speaker brought numbers, and half of them brought the numbers that did not work.', name: 'Mostafa Ghanem', role: 'Engineering Manager · Nubis Cloud' },
      { quote: 'The matchmaking list put me next to four people solving the same onboarding problem in three countries.', name: 'Aya Nabil', role: 'Design Lead · Waslah' },
    ];
    if (s.type === 'sponsors') s.content.tiers = [
      { tier_name: 'Headline partner', size: 'lg', logos: [{ name: 'Qanater Bank' }, { name: 'Nubis Cloud' }] },
      { tier_name: 'Stage partners', logos: [{ name: 'Halasat' }, { name: 'Sanabel' }, { name: 'Mizan' }, { name: 'Bardi Labs' }] },
      { tier_name: 'Community partners', size: 'sm', logos: [{ name: 'Delta Founders' }, { name: 'Waslah' }, { name: 'Cairo Design Club' }, { name: 'Alexandria Devs' }] },
    ];
    if (s.type === 'faq_accordion') s.content.faqs = [
      { question: 'What language are the talks in?', answer: 'Both. Roughly 60% in English and 40% in Arabic, with live interpretation on Stage 1 all three days.', open: true },
      { question: 'Can I transfer my ticket to a colleague?', answer: 'Yes, free of charge until 1 November.' },
      { question: "What's your refund policy?", answer: 'Full refund until 15 October, no questions asked.' },
      { question: 'Is lunch included?', answer: 'On all three days with every pass except Community.' },
      { question: 'Do you issue an official invoice?', answer: 'Yes — an ETA-compliant electronic invoice within the hour.' },
      { question: 'Are the talks recorded?', answer: 'Main-stage and Stage 2 talks are published to ticket holders within three weeks.' },
    ];
    if (s.type === 'venue_location') s.content.amenities = [
      { label: 'Metro', text: 'Capital Line, Expo District station — 6 minutes on foot from the north entrance.' },
      { label: 'Shuttle', text: 'Free shuttle from Nasr City and Maadi, every 30 minutes from 07:30.' },
      { label: 'Parking', text: '1,400 free spaces in P1 and P2. Gate opens 07:00.' },
      { label: 'Hotels', text: 'Four partner hotels within 3km at a fixed rate — code MERIDIAN26.' },
      { label: 'Access', text: 'Step-free throughout, quiet room on level 2, sign interpretation on Stage 1.' },
    ];
  }

  const th = SITE_TEMPLATES[key].theme;
  const ev = {
    id: 'e1', slug: key, title: 'Meridian Cairo 26',
    description: "Three days where the region's product, design and growth teams take the stage instead of the sales deck.",
    starts_at: '2026-11-12T07:00:00Z', ends_at: '2026-11-14T16:00:00Z',
    venue_name: 'Nile Riverside Convention Centre', venue_city: 'New Administrative Capital',
    venue_address: 'Plot 14, Northern Expo District', logo_url: null, arabic_enabled: true,
    program, ...th, theme: th.design || null,
  };

  fs.writeFileSync(out, renderPageHtml({ id: 'p1', slug: '', title: 'Home' }, ev, home.sections, {}));
  console.log(`${key.padEnd(10)} → ${path.resolve(out)}`
    + `  (${home.sections.length} sections, ${home.sections.filter(s => s.override_css).length} with custom CSS)`);
}
