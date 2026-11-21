// section-registry.js
// ────────────────────────────────────────────────────────────────────────────
// THE list of section types. One file, two consumers:
//
//   • Node   — `routes/pages.js` derives VALID_SECTION_TYPES from it, and the
//              test suite checks it against section-renderer's SECTION_RENDERERS.
//   • Browser — `page-editor.html` imports it over express.static('.') to build
//              the Add-Section palette and the Content tab. No build step: this
//              is a plain ES module both sides can load as-is.
//
// It used to be three hand-maintained lists (the editor's SEC/SEC_ORDER, the
// router's VALID_SECTION_TYPES, the renderer's SECTION_RENDERERS) that had
// already drifted — `header`/`cta`/`exhibitors` rendered fine but had no editor
// UI at all. Now the first two come from here and a test asserts the third
// matches.
//
// KEEP THIS FILE DATA-ONLY (JSON-shaped: no functions, no imports). The browser
// and the server both eval it, the test suite walks it, and a select whose
// choices depend on live data declares `optionsFrom` for the editor to resolve
// rather than closing over editor state.
//
// Entry shape:
//   label, icon, desc   — palette + drawer chrome
//   defaults            — content written when the section is added
//   note?               — help text at the top of the Content tab
//   manageTab?          — "this data lives elsewhere" pointer
//   fields[]            — Content tab schema; types: text, textarea, url,
//                         select (options: [value,label][] | optionsFrom),
//                         number, checkbox, lines, image, list (itemFields[])
//   hidden?             — kept renderable/validatable, but out of the palette
//   aliasOf?            — renders through another type's renderer
// ────────────────────────────────────────────────────────────────────────────

const link = () => ([
  { key: 'label', label: 'Label', type: 'text' },
  { key: 'page_slug', label: 'Page slug or #anchor', type: 'text' },
]);

export const SECTIONS = {
  navbar: { label:'Navigation Bar', icon:'☰', desc:'Logo, menu links and CTA button.',
    defaults:{ nav_links:[{label:'About',page_slug:'#about'},{label:'Speakers',page_slug:'#speakers'}], cta_button_label:'Register Now', cta_button_url:'/register' },
    fields:[
      { key:'nav_links', label:'Navigation links', type:'list', itemLabel:'Link', itemFields: link() },
      { key:'cta_button_label', label:'CTA button label', type:'text' },
      { key:'cta_button_url', label:'CTA button link', type:'url' },
      { key:'cta2_button_label', label:'Second button label (e.g. "Apply to speak")', type:'text' },
      { key:'cta2_button_url', label:'Second button link', type:'url' } ] },
  hero: { label:'Hero', icon:'★', desc:'Big headline, subtitle, media background and CTAs.',
    defaults:{ pills:[{ text:'Join us' }], title:'', subtitle:'An unforgettable experience awaits.', cta_label:'Register Now', cta_url:'/register', cta2_label:'View Schedule', cta2_url:'#schedule' },
    fields:[
      { key:'pills', label:'Pills (small badges above the title)', type:'list', itemLabel:'Pill', itemFields:[
        { key:'text', label:'Text', type:'text' },
        { key:'style', label:'Emphasis', type:'select', options:[['','Normal'],['hot','Highlighted'],['live','Pulsing dot']] } ] },
      { key:'title', label:'Title (blank = event title; one line per line)', type:'textarea' },
      { key:'subtitle', label:'Subtitle', type:'textarea' },
      { key:'background_image_url', label:'Background image', type:'image' },
      { key:'video_url', label:'Background video URL (mp4, overrides image)', type:'url' },
      { key:'cta_label', label:'Primary button label', type:'text' },
      { key:'cta_url', label:'Primary button link', type:'url' },
      { key:'cta2_label', label:'Secondary button label', type:'text' },
      { key:'cta2_url', label:'Secondary button link', type:'url' },
      { key:'meta', label:'Facts row (one per line; blank = date and venue)', type:'lines' },
      { key:'micro', label:'Small print under the buttons', type:'text' },
      { key:'countdown', label:'Show a countdown in the hero', type:'checkbox' },
      { key:'scroll_cue', label:'Scroll cue text', type:'text' } ] },
  cover: { label:'Cover (split layout)', icon:'▟', desc:'Sticky full-height pane; the rest of the page scrolls beside it.',
    defaults:{ eyebrow:'', title:'', subtitle:'', cta_label:'Register Now', cta_url:'/register' },
    note:'Adding this switches the whole page to the split layout.',
    fields:[
      { key:'eyebrow', label:'Eyebrow', type:'text' },
      { key:'title', label:'Title', type:'text' },
      { key:'subtitle', label:'Subtitle', type:'textarea' },
      { key:'nav_links', label:'Navigation links', type:'list', itemLabel:'Link', itemFields: link() },
      { key:'cta_label', label:'Primary button label', type:'text' },
      { key:'cta_url', label:'Primary button link', type:'url' },
      { key:'cta2_label', label:'Secondary button label', type:'text' },
      { key:'cta2_url', label:'Secondary button link', type:'url' } ] },
  webgl_hero: { label:'Animated Hero', icon:'✷', desc:'Hero with an interactive WebGL background.',
    defaults:{ title:'', subtitle:'', cta_label:'Register Now', cta_url:'/register', preset:'particles', hint:'Drag to explore · tap to shake' },
    fields:[
      { key:'badge_text', label:'Badge text', type:'text' },
      { key:'title', label:'Title', type:'text' },
      { key:'subtitle', label:'Subtitle', type:'textarea' },
      { key:'hint', label:'Interaction hint', type:'text' },
      { key:'preset', label:'Effect', type:'select', options:[['particles','Particles'],['waves','Waves'],['blob','Blob']] },
      { key:'density', label:'Density', type:'number' },
      { key:'color1', label:'Colour 1', type:'text' },
      { key:'color2', label:'Colour 2', type:'text' },
      { key:'color3', label:'Colour 3', type:'text' },
      { key:'cta_label', label:'Primary button label', type:'text' },
      { key:'cta_url', label:'Primary button link', type:'url' },
      { key:'cta2_label', label:'Secondary button label', type:'text' },
      { key:'cta2_url', label:'Secondary button link', type:'url' } ] },
  countdown: { label:'Countdown', icon:'⏱', desc:'Counts down to the event start date.',
    defaults:{ label:'Event starts in', live_label:'The event is live!' },
    note:'Counts down to this event’s start date, set on the event itself.',
    fields:[
      { key:'label', label:'Label (before event starts)', type:'text' },
      { key:'live_label', label:'Label (once event is live)', type:'text' } ] },
  about_event: { label:'About the Event', icon:'✦', desc:'Description with highlight cards and a visual.',
    defaults:{ label:'About the Event', heading:'Why Attend?', description:'Tell attendees why this event matters.', visual_style:'blob', layout:'visual', highlights:[{icon:'🎤',title:'World-class speakers',description:'Learn from the best in the field.'}] },
    variants:[
      { key:'visual',      label:'With visual', desc:'Copy beside an image or shape' },
      { key:'split-cards', label:'Split cards', desc:'Copy beside the highlight cards' } ],
    fields:[
      { key:'label', label:'Small label', type:'text' },
      { key:'heading', label:'Heading', type:'text' },
      { key:'description', label:'Description', type:'textarea' },
      { key:'visual_style', label:'Visual style', type:'select', options:[['blob','Decorative shape'],['image','Image'],['video','Video']] },
      { key:'background_image_url', label:'Image (for Image style)', type:'image' },
      { key:'video_url', label:'Video URL (for Video style)', type:'url' },
      { key:'highlights', label:'Highlights', type:'list', itemLabel:'Highlight', itemFields:[
        { key:'icon', label:'Icon (emoji or number)', type:'text' },
        { key:'title', label:'Title', type:'text' },
        { key:'description', label:'Description', type:'textarea' } ] },
      { key:'meters_heading', label:'Breakdown heading', type:'text' },
      { key:'meters', label:'Breakdown bars (e.g. who is in the room)', type:'list', itemLabel:'Bar', itemFields:[
        { key:'label', label:'Label', type:'text' },
        { key:'value', label:'Value (e.g. "34%")', type:'text' } ] } ] },
  stats_social_proof: { label:'Stats & Numbers', icon:'📈', desc:'Big numbers, or a labelled breakdown.',
    defaults:{ heading:'', layout:'figures', stats:[{value:'2,000+',label:'Attendees'},{value:'40',label:'Speakers'},{value:'3',label:'Days'}] },
    variants:[
      { key:'figures', label:'Figures', desc:'Big numbers side by side' },
      { key:'bars',    label:'Bars',    desc:'Labelled percentage meters' } ],
    fields:[
      { key:'label', label:'Small label', type:'text' },
      { key:'heading', label:'Heading (optional)', type:'text' },
      { key:'stats', label:'Statistics', type:'list', itemLabel:'Stat', itemFields:[
        { key:'value', label:'Value (e.g. "2,400"; a % drives the bar)', type:'text' },
        { key:'label', label:'Label', type:'text' },
        { key:'note', label:'Caption under it', type:'text' } ] } ] },
  speakers: { label:'Speakers', icon:'🎤', desc:'Speaker cards in one of four layouts — data comes from the Program module.',
    manageTab:'Speakers',
    defaults:{ label:'Meet the Speakers', heading:'Speakers', source:'live', layout:'grid' },
    variants:[
      { key:'grid',      label:'Grid',      desc:'Photo cards side by side' },
      { key:'spotlight', label:'Spotlight', desc:'Swipeable cinematic rail' },
      { key:'mosaic',    label:'Mosaic',    desc:'Full-bleed image tiles' },
      { key:'roster',    label:'Roster',    desc:'Typographic numbered list' },
      { key:'showcase',  label:'Showcase',  desc:'Outlined cases in staggered columns, name in a corner tab' } ],
    fields:[
      { key:'label', label:'Small label', type:'text' },
      { key:'heading', label:'Heading', type:'text' },
      { key:'detail_label', label:'Detail link label', type:'text' } ] },
  schedule_agenda: { label:'Schedule & Agenda', icon:'🗓', desc:'Agenda in one of four layouts — data comes from the Program module.',
    manageTab:'Agenda',
    defaults:{ label:'Program', heading:'Schedule & Agenda', source:'live', layout:'tabs' },
    variants:[
      { key:'tabs',      label:'Tabs',      desc:'One day at a time' },
      { key:'timeline',  label:'Timeline',  desc:'One rail, expandable sessions' },
      { key:'board',     label:'Board',     desc:'Days as parallel columns' },
      { key:'accordion', label:'Accordion', desc:'Collapsible day groups' },
      { key:'grid',      label:'Grid',      desc:'Ruled table: time, track, session, room' } ],
    fields:[
      { key:'label', label:'Small label', type:'text' },
      { key:'heading', label:'Heading', type:'text' } ] },
  workshops_services: { label:'Workshops & Services', icon:'🛠', desc:'Cards for workshops or paid add-ons.',
    defaults:{ heading:'Workshops', subtitle:'', workshops:[] },
    fields:[
      { key:'heading', label:'Heading', type:'text' },
      { key:'subtitle', label:'Subtitle', type:'textarea' },
      { key:'workshops', label:'Workshops', type:'list', itemLabel:'Workshop', itemFields:[
        { key:'icon', label:'Icon (emoji)', type:'text' },
        { key:'title', label:'Title', type:'text' },
        { key:'description', label:'Description', type:'textarea' },
        { key:'duration', label:'Duration (e.g. "2 hours")', type:'text' },
        { key:'capacity', label:'Capacity (e.g. "20 seats")', type:'text' },
        { key:'cta_label', label:'Button label', type:'text' },
        { key:'cta_url', label:'Button link', type:'url' } ] } ] },
  exhibit_packages: { label:'Exhibit & Sponsor', icon:'🏢', desc:'Booths and sponsorship packages, priced live from your Exhibits console.',
    defaults:{ source:'live', heading:'Exhibit with us', subheading:'Reach our audience on the show floor.', cta_label:'Get started', cta_url:'/exhibit' },
    fields:[
      { key:'heading', label:'Heading', type:'text' },
      { key:'subheading', label:'Subheading', type:'textarea' },
      { key:'source', label:'Where the packages come from', type:'select', options:[
        ['live','Live — from the Exhibits console (recommended)'],
        ['manual','Typed in by hand below'] ] },
      { key:'cta_label', label:'Button label', type:'text' },
      { key:'cta_url', label:'Button links to', type:'text' },
      { key:'footnote', label:'Footnote', type:'textarea' },
      { key:'packages', label:'Packages (only used when set to "typed in by hand")', type:'list', itemLabel:'Package', itemFields:[
        { key:'name', label:'Name', type:'text' },
        { key:'kind', label:'Type (booth / sponsorship / bundle)', type:'text' },
        { key:'description', label:'Description', type:'textarea' },
        { key:'price', label:'Price', type:'text' },
        { key:'currency', label:'Currency', type:'text' } ] } ] },
  pricing_tickets: { label:'Tickets & Pricing', icon:'🎟', desc:'Pricing tiers with feature lists.',
    defaults:{ label:'Registration', heading:'Tickets & Pricing', tiers:[{name:'General',price:'',currency:'$',cta_label:'Get Ticket',cta_url:'/register'}] },
    fields:[
      { key:'label', label:'Small label', type:'text' },
      { key:'heading', label:'Heading', type:'text' },
      { key:'subtitle', label:'Subtitle', type:'textarea' },
      { key:'footnote', label:'Footnote under the tiers', type:'textarea' },
      { key:'tiers', label:'Ticket tiers', type:'list', itemLabel:'Tier', itemFields:[
        { key:'name', label:'Name', type:'text' },
        { key:'price', label:'Price (blank = Free)', type:'text' },
        { key:'currency', label:'Currency symbol', type:'text' },
        { key:'period', label:'Period (e.g. "person")', type:'text' },
        { key:'description', label:'Description', type:'textarea' },
        { key:'features', label:'Features (one per line; start a line with ✗ for "not included")', type:'lines' },
        { key:'price_note', label:'Note beside the price', type:'text' },
        { key:'availability', label:'Availability line', type:'text' },
        { key:'availability_tone', label:'Availability tone', type:'select', options:[['','Available'],['out','Muted / sold out']] },
        { key:'featured', label:'Featured (most popular)', type:'checkbox' },
        { key:'badge', label:'Featured badge text (blank = "Most Popular")', type:'text' },
        { key:'cta_label', label:'Button label', type:'text' },
        { key:'cta_url', label:'Button link', type:'url' } ] } ] },
  sponsors: { label:'Sponsors', icon:'🤝', desc:'Tiered sponsor logo walls.',
    defaults:{ label:'Supported By', heading:'Our Sponsors', layout:'stacked', tiers:[{tier_name:'Platinum',logos:[]}] },
    variants:[
      { key:'stacked', label:'Stacked', desc:'Tier name above its logos' },
      { key:'rows',    label:'Rows',    desc:'Tier name in a label column beside them' } ],
    fields:[
      { key:'label', label:'Small label', type:'text' },
      { key:'heading', label:'Heading', type:'text' },
      { key:'footer_text', label:'Closing line (e.g. packages close soon)', type:'textarea' },
      { key:'footer_cta_label', label:'Closing button label', type:'text' },
      { key:'footer_cta_url', label:'Closing button link', type:'url' },
      { key:'tiers', label:'Tiers', type:'list', itemLabel:'Tier', itemFields:[
        { key:'tier_name', label:'Tier name (e.g. "Platinum")', type:'text' },
        { key:'size', label:'Logo size', type:'select', options:[['','Default'],['lg','Large'],['md','Medium'],['sm','Small']] },
        { key:'logos', label:'Logos', type:'list', itemLabel:'Logo', itemFields:[
          { key:'name', label:'Sponsor name', type:'text' },
          { key:'logo_url', label:'Logo', type:'image' },
          { key:'link_url', label:'Link URL', type:'url' } ] } ] } ] },
  testimonials: { label:'Testimonials', icon:'💬', desc:'Quotes from past attendees.',
    defaults:{ label:'What Attendees Say', heading:'Testimonials', items:[] },
    fields:[
      { key:'label', label:'Small label', type:'text' },
      { key:'heading', label:'Heading', type:'text' },
      { key:'mark', label:'Above the quote', type:'select', options:[['','Star rating'],['quote','Quote mark'],['none','Nothing']] },
      { key:'items', label:'Testimonials', type:'list', itemLabel:'Testimonial', itemFields:[
        { key:'quote', label:'Quote', type:'textarea' },
        { key:'name', label:'Name', type:'text' },
        { key:'role', label:'Role', type:'text' },
        { key:'photo_url', label:'Photo', type:'image' },
        { key:'rating', label:'Stars (1–5)', type:'number' } ] } ] },
  gallery: { label:'Gallery', icon:'🖼', desc:'Photo grid from past editions.',
    defaults:{ label:'Gallery', heading:'Event Highlights', images:[] },
    fields:[
      { key:'label', label:'Small label', type:'text' },
      { key:'heading', label:'Heading', type:'text' },
      { key:'images', label:'Images', type:'list', itemLabel:'Image', itemFields:[
        { key:'url', label:'Image', type:'image' },
        { key:'caption', label:'Caption', type:'text' },
        { key:'span', label:'Size', type:'select', options:[['','Normal'],['wide','Wide']] } ] } ] },
  venue_location: { label:'Venue & Location', icon:'📍', desc:'Venue details with an embedded map.',
    defaults:{ label:'Location', heading:'Event Venue', amenities:[] },
    note:'Venue name / address / city come from the event settings when set there.',
    fields:[
      { key:'label', label:'Small label', type:'text' },
      { key:'heading', label:'Heading', type:'text' },
      { key:'venue_name', label:'Venue name (fallback)', type:'text' },
      { key:'venue_address', label:'Address (fallback)', type:'text' },
      { key:'venue_city', label:'City (fallback)', type:'text' },
      { key:'google_maps_embed_url', label:'Google Maps embed URL (optional)', type:'url' },
      { key:'directions_url', label:'"Get directions" link', type:'url' },
      { key:'map_source', label:'Map', type:'select', options:[['','Google embed'],['image','Your own image'],['none','No map']] },
      { key:'map_image_url', label:'Map image', type:'image' },
      { key:'amenities', label:'Amenities', type:'list', itemLabel:'Amenity', itemFields:[
        { key:'label', label:'Label (e.g. "Metro"); blank uses the icon', type:'text' },
        { key:'icon', label:'Icon (emoji)', type:'text' },
        { key:'text', label:'Text', type:'text' } ] } ] },
  registration_cta: { label:'Registration CTA', icon:'⚡', desc:'Bold call-to-action banner with trust signals.',
    defaults:{ heading:'Secure Your Spot', subtitle:'Limited seats available — register now.', cta_label:'Register Now', cta_url:'/register', layout:'centred' },
    variants:[
      { key:'centred', label:'Centred', desc:'One column, centred' },
      { key:'split',   label:'Split',   desc:'Pitch beside an email box' } ],
    fields:[
      { key:'label', label:'Small label', type:'text' },
      { key:'heading', label:'Heading', type:'text' },
      { key:'subtitle', label:'Subtitle', type:'textarea' },
      { key:'cta_label', label:'Button label', type:'text' },
      { key:'cta_url', label:'Button link', type:'url' },
      { key:'trust_signals', label:'Trust signals (one per line, e.g. "Instant QR ticket")', type:'lines' },
      { key:'capture_label', label:'Email box: small label', type:'text' },
      { key:'capture_text', label:'Email box: text', type:'textarea' },
      { key:'capture_placeholder', label:'Email box: placeholder', type:'text' },
      { key:'capture_button_label', label:'Email box: button label', type:'text' },
      { key:'capture_fine_print', label:'Email box: fine print', type:'text' } ] },
  faq_accordion: { label:'FAQ', icon:'❓', desc:'Expandable questions and answers.',
    defaults:{ label:'FAQ', heading:'Frequently Asked Questions', layout:'aside', faqs:[{question:'Where is the event held?',answer:''}] },
    variants:[
      { key:'aside',   label:'Heading aside', desc:'Heading beside the list' },
      { key:'columns', label:'Two columns',   desc:'Full-width heading, two columns' } ],
    fields:[
      { key:'label', label:'Small label', type:'text' },
      { key:'heading', label:'Heading', type:'text' },
      { key:'faqs', label:'Questions', type:'list', itemLabel:'FAQ', itemFields:[
        { key:'question', label:'Question', type:'text' },
        { key:'answer', label:'Answer', type:'textarea' },
        { key:'open', label:'Open by default', type:'checkbox' } ] } ] },
  registration_form: { label:'Registration Form', icon:'📝', desc:'Embeds your live registration form — ticket types, steps and payment included.',
    defaults:{ heading:'' },
    note:'This shows your real registration form exactly as attendees see it. The fields, steps, tickets and confirmation are all managed in the Form Builder — only the optional heading above it is set here.',
    fields:[
      { key:'heading', label:'Heading above the form (optional)', type:'text' } ] },
  abstract_submission: { label:'Abstract Submission', icon:'🔬', desc:'Embeds the live abstract / clinical-case submission form for one of your calls — the committee’s own questions, the character limits and the submission fee included.',
    defaults:{ heading:'', call_slug:'' },
    note:'This shows the real submission form exactly as authors see it at /submit/<call>. The questions, deadlines, fee and who may submit are all set on the Submissions page — only the optional heading and which call to show are set here. A call set to "registered delegates only" will show a Register first panel instead of the form.',
    fields:[
      { key:'heading', label:'Heading above the form (optional)', type:'text' },
      { key:'call_slug', label:'Which call (its address, e.g. abstracts)', type:'text' } ] },
  exhibit_apply: { label:'Exhibit Application', icon:'🏢', desc:'Embeds your live exhibit application widget — package selection, booth picker and checkout included.',
    defaults:{ heading:'' },
    note:'This shows the real exhibit application flow exactly as vendors see it at /exhibit. The packages, booths and custom questions are managed in the Exhibitors and Registration Form pages — only the optional heading above it is set here.',
    fields:[
      { key:'heading', label:'Heading above the widget (optional)', type:'text' } ] },
  job_board: { label:'Job Board', icon:'💼', desc:'Embeds your career fair’s live job board — every employer, their open jobs and filters, with Apply and Leave my CV for registered candidates.',
    defaults:{ heading:'' },
    note:'This shows the real job board exactly as candidates see it at /jobs. Employers add their own jobs in their exhibitor portal; the board only appears once the event is a career fair (the Career fair fields button in the Registration Form turns that on).',
    fields:[
      { key:'heading', label:'Heading above the board (optional)', type:'text' } ] },
  staff_apply: { label:'Staff Application', icon:'🦺', desc:'Embeds your Workforce application form, for ushers, registration staff and volunteers to apply.',
    defaults:{ heading:'' },
    note:'This shows the real staff application form exactly as applicants see it at /staff-apply. Its questions are set in the Registration Form page (Staff application), and it only takes applications while "Applications open" is on in Workforce → Setup.',
    fields:[
      { key:'heading', label:'Heading above the form (optional)', type:'text' } ] },
  floor_plan: { label:'Floor Plan', icon:'🗺️', desc:'Embeds your live interactive floor plan — attendees click a booth to see who is standing there, with their logo, links and handouts.',
    defaults:{ heading:'' },
    note:'This shows the real floor plan exactly as attendees see it at /floorplan. Booths are laid out in the Exhibits page — and the plan only goes live once you switch "Show the floor plan publicly" on there.',
    fields:[
      { key:'heading', label:'Heading above the plan (optional)', type:'text' } ] },
  seating_plan: { label:'Seating Plan', icon:'🪑', desc:'Embeds your live seating plan — attendees find their table or row, and with a personal link their own seat is highlighted.',
    defaults:{ heading:'' },
    note:'This shows the real seating plan exactly as attendees see it at /seating. Rooms, tables and rows are laid out in the Seating page — and the plan only goes live once you switch "Publish the seating plan" on there. Whether names are shown publicly is a separate switch on that same page.',
    fields:[
      { key:'heading', label:'Heading above the plan (optional)', type:'text' } ] },
  venue_map: { label:'Venue Map', icon:'🧭', desc:'Embeds your live venue map — the building\'s own plan with the halls, rooms, gates and stairs marked, and walking directions between them.',
    defaults:{ heading:'' },
    note:'This shows the real venue map exactly as attendees see it at /venue. Maps, pins and walking routes are drawn in the Venue map page — and it only goes live once you switch "Publish the venue map" on there. This is not the same as the Venue & Location section, which shows your address on a street map.',
    fields:[
      { key:'heading', label:'Heading above the map (optional)', type:'text' } ] },
  my_agenda: { label:'My Agenda', icon:'⭐', desc:'Embeds the live programme with a save button on every session, so attendees build their own day and add it to their phone calendar.',
    defaults:{ heading:'' },
    note:'Sessions and tracks come from the Program page — this only wraps them. Saving needs each attendee\'s own link (the one in their confirmation email), so embedded here it shows the programme read-only and tells visitors where their link is. The full page lives at /agenda.',
    fields:[
      { key:'heading', label:'Heading above the agenda (optional)', type:'text' } ] },
  meetings: { label:'1:1 Meetings', icon:'🤝', desc:'Embeds the live meetings screen — attendees and exhibitors set their availability and book each other.',
    defaults:{ heading:'' },
    note:'Switch meetings on first (Exhibitors → Meetings), where you also set who may book whom and how long a slot is. Booking needs each attendee\'s own link (the one in their confirmation email) — embedded here it shows the directory and tells visitors where their link is. The full page lives at /meetings, and exhibitors reach it from their portal.',
    fields:[
      { key:'heading', label:'Heading above the meetings (optional)', type:'text' } ] },
  survey: { label:'Survey', icon:'📝', desc:'Embeds one of your live surveys so visitors can answer it right on the page.',
    defaults:{ heading:'', survey_id:'' },
    note:'Only anonymous surveys work embedded here — a survey that records who answered needs each attendee\'s own link, which is what the email or WhatsApp send is for. Questions, status and results all live on the Surveys page.',
    fields:[
      { key:'survey_id', label:'Which survey', type:'select', optionsFrom:'surveys' },
      { key:'heading', label:'Heading above the survey (optional)', type:'text' } ] },
  real_estate_explorer: { label:'3D Property Explorer', icon:'🏗️', desc:'Embeds your live 3D explorer — visitors click a building to walk into it, then a unit to see its model, specs and a reserve button.',
    defaults:{ heading:'', scene:'', height:'640', panel:'right', panel_width:'360', panel_open:true,
               pins:'pill', stops:'chips', stop_notes:true, panel_bg:'', panel_text:'', accent:'',
               blocks:[
                 { type:'title' }, { type:'price' }, { type:'specs' }, { type:'features' },
                 { type:'units' }, { type:'payment' }, { type:'reserve' } ] },
    note:'The compound, its scenes, the camera stops, the hotspots and the units are managed in the Real Estate page. What you set here is how the explorer is framed on this page and what the floating spec panel is made of.',
    fields:[
      { key:'heading', label:'Heading above the widget (optional)', type:'text' },
      // A page can open on one building rather than the masterplan, so a tower
      // gets its own page without a second explorer being built.
      { key:'scene', label:'Open on this scene (optional)', type:'text', hint:'The scene slug, e.g. tower-3. Leave blank to open on the compound.' },
      { key:'height', label:'Viewer height', type:'select', hint:'A 3D viewport needs a real height, so this is never automatic.',
        options:[['480','Compact — 480px'],['640','Standard — 640px'],['800','Tall — 800px'],['full','Full screen']] },
      // The panel is composed here rather than in the Real Estate console: it
      // is page furniture, and the same compound shown at two events may want
      // to say different things about it.
      { key:'blocks', label:'Spec panel', type:'list', itemLabel:'Block', seedFromDefault:true, itemFields:[
        { key:'type', label:'Block', type:'select', options:[
          ['title','Scene / unit title'], ['price','Price and status'], ['specs','Specifications table'],
          ['features','Feature list'], ['payment','Payment terms'], ['units','Unit list'],
          ['reserve','Reserve button'], ['text','Static text'], ['html','Custom HTML']] },
        { key:'label', label:'Title above it (optional)', type:'text' },
        { key:'html', label:'Content — for the Static text and Custom HTML blocks', type:'textarea' },
        // A masterplan panel has no price and nothing to reserve; a unit type
        // has both. Blank means the block shows on every scene.
        { key:'scenes', label:'Only on these scenes (optional)', type:'text', hint:'Scene names or slugs, comma separated — e.g. Tower 1, Type A. Leave blank to show on every scene.' } ] },
      { key:'panel', label:'Panel position', type:'select',
        options:[['right','Floating right'],['left','Floating left'],['hidden','No panel']] },
      { key:'panel_width', label:'Panel width (px)', type:'text' },
      { key:'panel_open', label:'Panel starts open', type:'checkbox' },
      { key:'pins', label:'Hotspot pins', type:'select', hint:'Pill shows the label; a dot is a bare marker for a busy masterplan.',
        options:[['pill','Pill with label'],['dot','Dot only']] },
      { key:'stops', label:'Camera stop buttons', type:'select',
        options:[['chips','Chips along the bottom'],['list','Stacked list'],['hidden','Hidden']] },
      { key:'stop_notes', label:'Show the note under each stop', type:'checkbox' },
      // The explorer inherits the event's branding by default. These override
      // it for this page only — they drive CSS variables the whole widget is
      // built on, so the accent reaches the pins, the active stop chip, the
      // section slider and the reserve button together.
      { key:'panel_bg', label:'Panel background', type:'text', hint:'Any CSS colour, e.g. #101018 or rgba(20,16,32,.9). Blank uses your event surface colour.' },
      { key:'panel_text', label:'Panel text colour', type:'text', hint:'Blank uses your event text colour.' },
      { key:'accent', label:'Accent — pins, active stop, slider', type:'text', hint:'Blank uses your event accent colour.' },
      // The section's own Advanced-tab CSS lands on the parent page and cannot
      // reach inside the frame, so restyling the explorer needs its own field.
      { key:'panel_css', label:'Custom CSS for the explorer', type:'textarea',
        hint:'Applied inside the 3D viewer. Useful selectors: .exp-panel (the overlay), .exp-block, .exp-cta, .evc-est-pin (hotspots), .exp-stops button, .exp-cut.' } ] },
  custom: { label:'Custom Block', icon:'</>', desc:'Free block — pair with the Advanced tab for full HTML/CSS/JS.',
    defaults:{ heading:'', body:'' },
    fields:[
      { key:'heading', label:'Heading', type:'text' },
      { key:'body', label:'Body text', type:'textarea' } ] },
  footer: { label:'Footer', icon:'▁', desc:'Brand, link columns and social icons.',
    // `links` (the old flat 4/4 split) is deliberately not seeded any more —
    // normalizeSection converts it on read for footers that still carry one.
    defaults:{ tagline:'', columns:[], social_links:[] },
    fields:[
      { key:'tagline', label:'Tagline', type:'text' },
      { key:'columns', label:'Link columns', type:'list', itemLabel:'Column', itemFields:[
        { key:'heading', label:'Heading', type:'text' },
        { key:'links', label:'Links', type:'list', itemLabel:'Link', itemFields:[
          { key:'label', label:'Label', type:'text' },
          { key:'url', label:'URL', type:'url' } ] } ] },
      { key:'legal_links', label:'Bottom bar links', type:'list', itemLabel:'Link', itemFields:[
        { key:'label', label:'Label', type:'text' },
        { key:'url', label:'URL', type:'url' } ] },
      { key:'social_links', label:'Social links', type:'list', itemLabel:'Social', itemFields:[
        { key:'platform', label:'Platform', type:'text' },
        { key:'icon', label:'Icon (emoji)', type:'text' },
        { key:'url', label:'URL', type:'url' } ] } ] },
};

// ── which style knobs each type can use ─────────────────────────────────────
// Default is all of them. These sections are an iframe of another live page, so
// the knobs that reshape cards, grids and type have nothing to act on inside
// them — showing the controls would just be a lie.
for (const k of ['registration_form', 'exhibit_apply', 'job_board', 'staff_apply', 'floor_plan', 'seating_plan',
                 'venue_map', 'my_agenda', 'meetings', 'survey', 'real_estate_explorer',
                 'abstract_submission']) {
  SECTIONS[k].knobs = ['decor'];
}
// Whole-page chrome: no card grid, no media.
SECTIONS.navbar.knobs = ['chip', 'type'];
SECTIONS.footer.knobs = ['grid', 'chip', 'type', 'decor'];
SECTIONS.custom.knobs = ['type', 'decor'];

// ── presets ─────────────────────────────────────────────────────────────────
// A named bundle of settings, applied with one click in the Style tab.
//
// This is the discoverability half of the knob work: the vocabulary is now
// expressive enough to build any of the shipped templates, but a wall of
// individual controls is not how anyone finds "the ruled stat band". Each
// preset is a look one of the templates actually uses, available to every
// event on every section — which is the whole point of the templates not
// having private CSS any more.
//
// Deliberately no colours: those belong to the event's theme, and a preset that
// quietly repainted a section would be a worse surprise than a useful shortcut.
const MONO = { font: 'mono', tracking: 0.18, case: 'upper' };
const DISPLAY = { font: 'display', tracking: -0.035 };

const PRESETS = {
  hero: [
    { key: 'midnight', label: 'Midnight', desc: 'Starfield, ground glow and horizon rings',
      settings: { type: { heading: { font: 'display', case: 'upper', tracking: -0.045, leading: 0.9, size: '4xl' }, eyebrow: MONO },
        chip: { style: 'outline', case: 'upper', tracking: 0.14, size: 11 },
        decor: [{ type: 'stars', size: 44, opacity: 0.42, fade: 'bottom' },
                { type: 'glow', at: 'bottom', color: 'primary', strength: 0.42, size: '76vw' },
                { type: 'rings', at: 'bottom', color: 'accent', strength: 0.24, gap: 62, fade: 'top' }] } },
    { key: 'luminous', label: 'Luminous', desc: 'Corner glows, faint grid, gradient wordmark',
      settings: { type: { heading: { font: 'display', fill: 'gradient', tracking: -0.02 } },
        chip: { style: 'soft', case: 'upper', tracking: 0.08 },
        decor: [{ type: 'glow', at: 'top-start', color: 'primary', strength: 0.45, size: '70vw' },
                { type: 'glow', at: 'top-end', color: 'accent', strength: 0.30, size: '62vw' },
                { type: 'grid', size: 64, color: 'text', opacity: 0.05, fade: 'bottom' }] } },
    { key: 'plain', label: 'Plain', desc: 'No decoration, theme type',
      settings: { decor: [], type: {}, chip: {} } },
  ],
  stats_social_proof: [
    { key: 'ruled', label: 'Ruled band', desc: 'Hairline rules between cells',
      settings: { variant: 'figures', grid: { columns: 4, columnsMd: 2, columnsSm: 2, divider: 'hairline' },
        card: { padding: 26 }, layout: { align: 'start' }, type: { eyebrow: MONO } } },
    { key: 'figures', label: 'Big figures', desc: 'Centred numbers, no rules',
      settings: { variant: 'figures', grid: {}, card: {}, layout: { align: 'center' } } },
    { key: 'bars', label: 'Breakdown bars', desc: 'Labelled percentage meters',
      settings: { variant: 'bars', grid: { columns: 1 }, layout: { align: 'start' }, type: { eyebrow: MONO } } },
  ],
  speakers: [
    { key: 'cards', label: 'Four-up cards', desc: 'Ghost cards, circular portraits',
      settings: { variant: 'grid', grid: { columns: 4, columnsMd: 2, gap: 14 },
        card: { style: 'ghost', padding: 20, hover: 'border' }, media: { shape: 'circle', aspect: '1/1' },
        chip: { style: 'outline' }, type: { heading: DISPLAY, eyebrow: MONO } } },
    { key: 'roster', label: 'Roster', desc: 'Typographic numbered list',
      settings: { variant: 'roster', type: { heading: DISPLAY, eyebrow: MONO } } },
    { key: 'mosaic', label: 'Mosaic', desc: 'Full-bleed image tiles',
      settings: { variant: 'mosaic', grid: { columns: 3, columnsMd: 2 }, media: { aspect: '3/4' } } },
  ],
  schedule_agenda: [
    { key: 'ruled', label: 'Ruled table', desc: 'Day pills over time / track / room',
      settings: { variant: 'grid', chip: { style: 'soft', case: 'upper', size: 10 },
        type: { heading: DISPLAY, eyebrow: MONO } } },
    { key: 'tabs', label: 'Tabs', desc: 'One day at a time', settings: { variant: 'tabs' } },
    { key: 'timeline', label: 'Timeline', desc: 'One rail, expandable', settings: { variant: 'timeline' } },
  ],
  gallery: [
    { key: 'overlay', label: 'Four-up, captions over', desc: 'Wide first tile',
      settings: { grid: { columns: 4, columnsMd: 2, gap: 12 }, media: { aspect: '4/3', captions: 'overlay' },
        type: { heading: DISPLAY, eyebrow: MONO } } },
    { key: 'simple', label: 'Three-up', desc: 'Captions below',
      settings: { grid: { columns: 3, columnsMd: 2 }, media: { captions: 'below' } } },
  ],
  pricing_tickets: [
    { key: 'outline', label: 'Four-up outline', desc: 'Bordered cards, tight gutter',
      settings: { grid: { columns: 4, columnsMd: 2, gap: 14 }, card: { style: 'outline', padding: 24 },
        type: { heading: DISPLAY, eyebrow: MONO } } },
    { key: 'raised', label: 'Raised cards', desc: 'Shadowed, three across',
      settings: { grid: { columns: 3, columnsMd: 1 }, card: { style: 'raised', padding: 28, hover: 'lift' } } },
  ],
  testimonials: [
    { key: 'quotes', label: 'Quote marks', desc: 'Three ghost cards, no stars',
      settings: { grid: { columns: 3, columnsMd: 1, gap: 14 }, card: { style: 'ghost', padding: 24 },
        type: { heading: DISPLAY, eyebrow: MONO } }, content: { mark: 'quote' } },
    { key: 'rated', label: 'Star ratings', desc: 'Default cards with stars',
      settings: { grid: {}, card: {} }, content: { mark: '' } },
  ],
  sponsors: [
    { key: 'rows', label: 'Labelled rows', desc: 'Tier name beside the logos',
      settings: { variant: 'rows', chip: { style: 'text' }, type: { heading: DISPLAY, eyebrow: MONO } } },
    { key: 'stacked', label: 'Stacked', desc: 'Tier name above the logos',
      settings: { variant: 'stacked', chip: {} } },
  ],
  about_event: [
    { key: 'split-cards', label: 'Split cards', desc: 'Copy beside the highlights',
      settings: { variant: 'split-cards', card: { style: 'fill', padding: 22 },
        type: { heading: DISPLAY, eyebrow: MONO } } },
    { key: 'visual', label: 'With visual', desc: 'Copy beside an image',
      settings: { variant: 'visual', card: {} } },
  ],
  faq_accordion: [
    { key: 'columns', label: 'Two columns', desc: 'Full-width heading',
      settings: { variant: 'columns', type: { heading: DISPLAY, eyebrow: MONO } } },
    { key: 'aside', label: 'Heading aside', desc: 'Heading beside the list', settings: { variant: 'aside' } },
  ],
  registration_cta: [
    { key: 'split', label: 'Split with email box', desc: 'Pitch beside a prefill capture',
      settings: { variant: 'split', type: { heading: DISPLAY, eyebrow: MONO },
        decor: [{ type: 'glow', at: 'top-end', color: 'accent', strength: 0.35, size: '52vw' }] } },
    { key: 'centred', label: 'Centred', desc: 'One column', settings: { variant: 'centred', decor: [] } },
  ],
  footer: [
    { key: 'four-col', label: 'Four columns', desc: 'Brand plus three link columns',
      settings: { grid: { template: '1.4fr 1fr 1fr 1fr', gap: 40 }, chip: { style: 'outline' },
        type: { eyebrow: MONO } } },
  ],
};
for (const [type, presets] of Object.entries(PRESETS)) {
  if (SECTIONS[type]) SECTIONS[type].presets = presets;
}

// ── legacy types ────────────────────────────────────────────────────────────
// Renamed years ago; old events still carry them and SECTION_RENDERERS still
// draws them through the new type's renderer. They stay valid and now finally
// get an editor UI (borrowed from what they alias), but `hidden` keeps them out
// of the Add-Section palette so nobody creates a new one.
for (const [legacy, current] of [['header','navbar'], ['cta','registration_cta'], ['exhibitors','sponsors']]) {
  SECTIONS[legacy] = { ...SECTIONS[current], label: `${SECTIONS[current].label} (legacy)`, hidden: true, aliasOf: current };
}

// Palette order — curated (page-shape order, not alphabetical), so it's spelled
// out rather than derived. test-registry.mjs asserts it covers every non-hidden
// type exactly once, which is what stops it rotting.
export const SECTION_ORDER = [
  'navbar','hero','cover','webgl_hero','countdown','about_event','stats_social_proof','speakers',
  'schedule_agenda','workshops_services','pricing_tickets','exhibit_packages','sponsors','testimonials',
  'gallery','venue_location','registration_cta','faq_accordion','registration_form','abstract_submission','exhibit_apply',
  'job_board','staff_apply','floor_plan','seating_plan','venue_map','my_agenda','meetings','survey','real_estate_explorer','custom','footer',
];

export const SECTION_TYPES = Object.keys(SECTIONS);
