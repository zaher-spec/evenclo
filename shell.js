/* evenclo unified navigation — left sidebar edition.
   Injected on page-editor / form-editor / attendees / checkin.
   admin.html has its own sidebar and is skipped here. */
(function () {
  'use strict';

  // Appearance: Light, Dark or System, from the user menu. Applied the moment
  // this file runs (it is the first script in <body>) so a dark page never
  // flashes white. Unset means System: follow the OS, the way the rest of the
  // person's machine already does. That default is only safe because every
  // page draws from tokens — a page that hardcodes #fff shows a white patch here.
  const THEME_KEY = 'evenclo-theme';
  const themePref = () => { try { return localStorage.getItem(THEME_KEY) || 'system'; } catch (e) { return 'system'; } };
  const darkMq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  function applyTheme() {
    const p = themePref();
    const dark = p === 'dark' || (p === 'system' && !!darkMq && darkMq.matches);
    document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
  }
  function setTheme(t) { try { localStorage.setItem(THEME_KEY, t); } catch (e) {} applyTheme(); }
  applyTheme();
  if (darkMq && darkMq.addEventListener) darkMq.addEventListener('change', applyTheme);
  // The shell is THE navigation everywhere — including admin.html, whose
  // Overview / Email editor panels are addressed via #hash. Analytics lives in
  // reports.html; badge-kiosk.html is still reachable by URL (it drains the
  // print queue) but is off the nav.
  const DASH = '/dashboard/api';
  // The browser's half of lib/deployment.js. This file is served from
  // dashboard.<base>, so the base domain is this host minus its first label —
  // which is what makes staging link to staging instead of sending an
  // organizer back to production mid-session. Falls back to the current host
  // on localhost, where there is no label to strip.
  const BASE_DOMAIN = location.hostname.split('.').slice(1).join('.') || location.host;
  // The event's admin page. The server sends the address with the event
  // (GET /events), because on a client's own domain it is not <slug>.<this host>.
  const adminUrl = (ev) => ev.admin_url || `${location.protocol}//${ev.slug}.${BASE_DOMAIN}/admin`;
  // The dashboard pages live on dashboard.<base>. Admin is on the event's own
  // site, where /program or /venue may be the organizer's public page, so from
  // there every relative dashboard link goes to the dashboard host instead.
  const ON_EVENT_SITE = location.hostname.includes('.') && !/^dashboard\./.test(location.hostname)
    && /^\/admin(\.html)?$/.test(location.pathname) && !new URLSearchParams(location.search).get('event');
  const dash = (h) => (ON_EVENT_SITE && h.startsWith('/') ? `${location.protocol}//dashboard.${BASE_DOMAIN}${location.port ? ':' + location.port : ''}${h}` : h);
  const params = new URLSearchParams(location.search);
  let eventId = params.get('event');
  let eventObj = null;
  let me = null;

  const SURFACES = [
    { key: 'overview',  label: 'Overview',     href: ev => adminUrl(ev) + '#overview',  roles: ['owner','admin'] },
    { key: 'insights',  label: 'Insights',     href: ev => `/insights?event=${ev.id}`,                       roles: ['owner','admin','finance','viewer'] },
    { key: 'page',      label: 'Page editor',  href: ev => `/page-editor?event=${ev.id}`,                    roles: ['owner','admin'] },
    { key: 'form',      label: 'Form builder', href: ev => `/form-editor?event=${ev.id}`,                    roles: ['owner','admin'], group: 'Registration' },
    { key: 'tickets',   label: 'Tickets',      href: ev => `/tickets?event=${ev.id}`,                        roles: ['owner','admin','finance','viewer'], group: 'Registration' },
    { key: 'share',     label: 'Share card',   href: ev => `/share-card?event=${ev.id}`,                     roles: ['owner','admin'], group: 'Registration' },
    { key: 'personalize', label: 'Personalization', href: ev => `/personalize?event=${ev.id}`,            roles: ['owner','admin','finance','viewer'], group: 'Registration' },
    { key: 'attendees',   label: 'Attendees',   href: ev => `/attendees?event=${ev.id}`,                      roles: ['owner','admin','finance','viewer'], group: 'Attendee Management' },
    { key: 'invitations', label: 'Invitations', href: ev => `/invitations?event=${ev.id}`,                    roles: ['owner','admin'], group: 'Attendee Management' },
    // `career` is the label at a career fair: the same page, the same tables,
    // the word the organizer and their employers actually use there.
    { key: 'exhibits',  label: 'Exhibitors',   career: 'Employers', href: ev => `/exhibits?event=${ev.id}`,                       roles: ['owner','admin'], group: 'Exhibitors' },
    { key: 'sponsors',  label: 'Sponsors',     href: ev => `/sponsors?event=${ev.id}`,                       roles: ['owner','admin','finance','viewer'], group: 'Exhibitors' },
    { key: 'leads',     label: 'Leads',        career: 'Candidates', href: ev => `/leads?event=${ev.id}`,                          roles: ['owner','admin','finance','viewer'], group: 'Exhibitors' },
    { key: 'leaderboard', label: 'Leaderboard', href: ev => `/leaderboard?event=${ev.id}`,                   roles: ['owner','admin','viewer'], group: 'Engagement' },
    { key: 'store',       label: 'Rewards',     href: ev => `/store?event=${ev.id}`,                          roles: ['owner','admin','viewer'], group: 'Engagement' },
    { key: 'activities',  label: 'Activity queues', href: ev => `/activities?event=${ev.id}`,              roles: ['owner','admin','viewer'], group: 'Engagement' },
    { key: 'steering',    label: 'Steering',    href: ev => `/steering?event=${ev.id}`,                       roles: ['owner','admin','viewer'], group: 'Engagement' },
    { key: 'trivia',      label: 'Trivia',      href: ev => `/trivia?event=${ev.id}`,                         roles: ['owner','admin','viewer'], group: 'Engagement' },
    { key: 'hunts',       label: 'Treasure hunts', href: ev => `/hunts?event=${ev.id}`,                     roles: ['owner','admin','viewer'], group: 'Engagement' },
    { key: 'competitions', label: 'Competitions', href: ev => `/competitions?event=${ev.id}`,                roles: ['owner','admin','viewer'], group: 'Engagement' },
    { key: 'photo_hub', label: 'Photo hub',   href: ev => `/photo-hub?event=${ev.id}`,                     roles: ['owner','admin'], group: 'Engagement' },
    { key: 'matchmaking', label: 'Matchmaking', href: ev => `/matchmaking?event=${ev.id}`,                   roles: ['owner','admin','viewer'], group: 'Networking' },
    { key: 'meetings',    label: 'Meetings',    href: ev => `/meetings?event=${ev.id}`,                       roles: ['owner','admin'], group: 'Networking' },
    { key: 'chat',        label: 'Chat',        href: ev => `/chat?event=${ev.id}`,                           roles: ['owner','admin'], group: 'Networking' },
    { key: 'program',   label: 'Program',      href: ev => `/program?event=${ev.id}`,                        roles: ['owner','admin'], group: 'Program' },
    // The only surface `scientific` can reach. That role exists so a congress
    // can hand the abstract call to a professor without handing them refunds.
    { key: 'submissions', label: 'Submissions', href: ev => `/submissions?event=${ev.id}`,                   roles: ['owner','admin','scientific'], group: 'Program' },
    { key: 'presenter', label: 'Live session', href: ev => `/presenter?event=${ev.id}`,                      roles: ['owner','admin','viewer'], group: 'Program' },
    // Where things ARE. The venue map is the building; the floor plan is the
    // booths inside a hall; seating is the chairs inside a room. They were three
    // unrelated places to click before this group existed, and the floor plan
    // was only reachable by knowing it was a tab on Exhibits.
    { key: 'venue',       label: 'Venue map',   href: ev => `/venue?event=${ev.id}`,                          roles: ['owner','admin'], group: 'Venue' },
    { key: 'floor',       label: 'Floor plan',  href: ev => `/exhibits?event=${ev.id}&tab=floor`,             roles: ['owner','admin'], group: 'Venue' },
    { key: 'seating',     label: 'Seating',     href: ev => `/seating?event=${ev.id}`,                        roles: ['owner','admin'], group: 'Venue' },
    { key: 'surveys',     label: 'Surveys',     href: ev => `/surveys?event=${ev.id}`,                        roles: ['owner','admin','finance','viewer'], group: 'Attendee Management' },
    // After registration (docs/FOLLOW_UPS.md): who is who, and what to sell them.
    { key: 'segments',    label: 'Segments',    href: ev => `/segments?event=${ev.id}`,                       roles: ['owner','admin','finance','viewer'], group: 'Attendee Management' },
    { key: 'offers',      label: 'Offers',      href: ev => `/offers?event=${ev.id}`,                         roles: ['owner','admin','finance','viewer'], group: 'Attendee Management' },
    { key: 'checkin',   label: 'Check-in',     href: ev => `/checkin?event=${ev.id}`,                        roles: ['owner','admin','checkin'], group: 'On site' },
    { key: 'badges',       label: 'Badges',      href: ev => `/badge-designer?event=${ev.id}`,                roles: ['owner','admin'], group: 'On site' },
    { key: 'vendors',      label: 'Vendors',     href: ev => `/vendors?event=${ev.id}`,                       roles: ['owner','admin','finance','viewer','checkin'], group: 'On site', when: (ev, me) => !!(me && me.suppliers_enabled) },
    // Per tenant (tenants.workforce_enabled, read off /me), not per event.
    { key: 'workforce',    label: 'Workforce',   href: ev => `/workforce?event=${ev.id}`,                     roles: ['owner','admin','staff_manager','supervisor','viewer'], group: 'On site', when: (ev, me) => !!(me && me.workforce_enabled) },
    { key: 'email',     label: 'Email editor', href: ev => adminUrl(ev) + '#email',     roles: ['owner','admin'], group: 'Messages' },
    { key: 'whatsapp',  label: 'WhatsApp',     href: ev => `/whatsapp?event=${ev.id}`,                        roles: ['owner','admin'], group: 'Messages' },
    { key: 'announcements', label: 'App alerts', href: ev => `/announcements?event=${ev.id}`,                 roles: ['owner','admin'], group: 'Messages' },
    { key: 'app',       label: 'Mobile app',   href: ev => `/app-settings?event=${ev.id}`,                    roles: ['owner','admin'] },
    { key: 'reports',   label: 'Reports',      href: ev => `/reports?event=${ev.id}`,                        roles: ['owner','admin','finance','viewer'] },
    // `when` hides a surface the event does not use. Only career fairs have
    // hiring outcomes to report (migration 094).
    { key: 'career',    label: 'Career report', href: ev => `/career-report?event=${ev.id}`,                 roles: ['owner','admin','finance','viewer'], when: ev => !!ev.career_fair },
    { key: 'team',      label: 'Team',         href: ev => `/team?event=${ev.id}`,                           roles: ['owner','admin'], group: 'Settings' },
    { key: 'white-label', label: 'Your domain', href: ev => `/white-label?event=${ev.id}`,                  roles: ['owner','admin'], group: 'Settings', when: (ev, me) => !!(me && me.white_label) },
    { key: 'webhooks',  label: 'Webhooks',     href: ev => `/webhooks?event=${ev.id}`,                       roles: ['owner','admin'], group: 'Settings' },
    { key: 'meta-ads',  label: 'Meta Ads',     href: ev => `/meta-ads?event=${ev.id}`,                       roles: ['owner','admin'], group: 'Settings' },
    { key: 'real-estate', label: 'Real Estate', href: ev => `/real-estate?event=${ev.id}`,                   roles: ['owner','admin'], group: 'Settings' },
  ];
  // The section heading each top-level row sits under (groups as 'g:<name>').
  const SECTION_OF = {
    overview: 'Main', insights: 'Main', page: 'Main',
    'g:Registration': 'People', 'g:Attendee Management': 'People', 'g:Exhibitors': 'People',
    'g:Engagement': 'Event', 'g:Networking': 'Event', 'g:Program': 'Event', 'g:Venue': 'Event', 'g:On site': 'Event',
    'g:Messages': 'More', app: 'More', reports: 'More', career: 'More', 'g:Settings': 'More',
  };
  function currentKey() {
    const p = location.pathname.replace(/^(\/[\w-]+)$/, '$1.html'); // /x and /x.html are the same page
    if (/page-editor\.html/.test(p)) return 'page';
    if (/form-editor\.html/.test(p)) return 'form';
    if (/tickets\.html/.test(p)) return 'tickets';
    if (/share-card\.html/.test(p)) return 'share';
    // The floor plan is a tab on Exhibits, and the Venue group links straight to
    // it. Without this the child would never highlight and the group would never
    // spring open on arrival.
    if (/exhibits\.html/.test(p)) {
      try { if (new URLSearchParams(location.search).get('tab') === 'floor') return 'floor'; } catch (e) {}
      return 'exhibits';
    }
    if (/venue(-legacy)?\.html/.test(p)) return 'venue';
    if (/sponsors\.html/.test(p)) return 'sponsors';
    if (/leads\.html/.test(p)) return 'leads';
    if (/matchmaking\.html/.test(p)) return 'matchmaking';
    if (/meetings\.html/.test(p)) return 'meetings';
    if (/chat\.html/.test(p)) return 'chat';
    if (/leaderboard\.html/.test(p)) return 'leaderboard';
    if (/personalize\.html/.test(p)) return 'personalize';
    if (/insights\.html/.test(p)) return 'insights';
    if (/steering\.html/.test(p)) return 'steering';
    if (/store\.html/.test(p)) return 'store';
    if (/activities\.html/.test(p)) return 'activities';
    if (/trivia\.html/.test(p)) return 'trivia';
    if (/hunts\.html/.test(p)) return 'hunts';
    if (/competitions\.html/.test(p)) return 'competitions';
    if (/whatsapp\.html/.test(p)) return 'whatsapp';
    if (/announcements\.html/.test(p)) return 'announcements';
    if (/workforce\.html/.test(p)) return 'workforce';
    if (/vendors(\.html)?$/.test(p)) return 'vendors';
    if (/photo-hub\.html/.test(p)) return 'photo_hub';
    if (/app-settings\.html/.test(p)) return 'app';
    if (/attendees\.html/.test(p)) return 'attendees';
    if (/invitations\.html/.test(p)) return 'invitations';
    if (/program\.html/.test(p)) return 'program';
    if (/submissions\.html/.test(p)) return 'submissions';
    if (/presenter\.html/.test(p)) return 'presenter';
    if (/surveys\.html/.test(p)) return 'surveys';
    if (/segments\.html/.test(p)) return 'segments';
    if (/offers\.html/.test(p)) return 'offers';
    if (/seating\.html/.test(p)) return 'seating';
    if (/checkin\.html/.test(p)) return 'checkin';
    if (/badge-designer\.html/.test(p)) return 'badges';
    if (/reports\.html/.test(p)) return 'reports';
    if (/career-report\.html/.test(p)) return 'career';
    if (/team\.html/.test(p)) return 'team';
    if (/webhooks\.html/.test(p)) return 'webhooks';
    if (/white-label\.html/.test(p)) return 'white-label';
    if (/meta-ads\.html/.test(p)) return 'meta-ads';
    if (/real-estate\.html/.test(p)) return 'real-estate';
    if (/(dashboard|create-event)\.html/.test(p)) return 'events';
    if (/admin\.html/.test(p)) {
      if (location.hash === '#email') return 'email';
      return 'overview';
    }
    return null;
  }

  // ── the settings search ────────────────────────────────────
  // Ctrl+K (or "/") opens it. It finds SETTINGS, not records: typing "ai
  // match" lands on the switch that turns AI ranking on, not on an attendee.
  // Each entry names its surface (so the role filter and the href come from
  // SURFACES, never a second copy) and `find` — the exact words of the label on
  // that page. Arriving there, the shell scrolls to that label and lights it up.
  // scripts/test-shell-search.mjs fails if a `find` stops appearing in its
  // page, so renaming a label in a page without updating this list is caught
  // rather than shipped as a search that lands on nothing.
  // `k` is what people call the setting when they do not know our word for it.
  const SETTINGS = [
    { s: 'matchmaking', find: 'Let AI order the suggestions', t: 'AI ranking', k: 'ai rerank ranking model suggestions recommendations matchmaking' },
    { s: 'matchmaking', find: 'Fill in the gaps with AI', t: 'AI interest tagging', k: 'ai tag tagging infer interests profiles matchmaking' },
    { s: 'matchmaking', find: 'Suggest with AI', t: 'Suggest interest categories with AI', k: 'ai categories interests topics vocabulary' },
    { s: 'matchmaking', find: 'Weights', t: 'Match weights', k: 'weights scoring score matchmaking' },
    { s: 'matchmaking', find: 'Categories', t: 'Interest categories', k: 'interests topics tags vocabulary matchmaking' },
    { s: 'matchmaking', find: 'Who can be matched', t: 'Who can be matched', k: 'matchmaking eligibility attendee types' },
    { s: 'chat', find: 'Turn networking on', t: 'Networking and chat', k: 'networking directory delegate list people chat messaging connections privacy' },
    { s: 'meetings', find: 'Run 1:1 meetings at this event', t: '1:1 meetings', k: 'meetings one to one booking appointments b2b' },
    { s: 'meetings', find: 'Attendees can book other attendees', t: 'Meetings between attendees', k: 'meetings booking networking' },
    { s: 'meetings', find: 'Attendees can book exhibitors', t: 'Meetings with exhibitors', k: 'meetings booth booking b2b hosted buyer' },
    { s: 'meetings', find: 'Force my slot length on everyone', t: 'Meeting slot length', k: 'slot duration length minutes interval meetings' },
    { s: 'meetings', find: 'Schedule meetings', t: 'Schedule meetings in bulk', k: 'bulk organizer schedule hosted buyer meetings' },
    { s: 'steering', find: 'Which sessions will be thin', t: 'Session forecast', k: 'forecast attendance thin empty room fill steering' },
    { s: 'steering', find: 'Protect from meetings', t: 'Protect a session from meetings', k: 'meetings clash conflict protect session steering' },
    { s: 'steering', find: 'Steer attendees toward your goals', t: 'Steering goals', k: 'steering goals fill room nudge holdout feed for you' },
    { s: 'steering', find: 'Progress cards', t: 'Progress cards', k: 'progress card stands sessions meetings head start reward steering' },
    { s: 'steering', find: 'High-value people', t: 'High-value people', k: 'vip featured guest speaker influencer steering social proof' },
    { s: 'steering', find: 'Bonus points for steered attendees', t: 'Bonus points for steered attendees', k: 'bonus points steering nudge reward extra' },
    { s: 'hunts', find: 'Treasure hunts', t: 'Treasure hunts', k: 'treasure hunt scavenger passport quest trail game prize' },
    { s: 'insights', find: 'Insights', t: 'Insights: forecasts and next steps', k: 'insights forecast attendance no-show noshow pace price steps offers recovery' },
    { s: 'personalize', find: "Personalize this event's site", t: 'Personalization and consent', k: 'personalize personalization consent cookie banner gdpr privacy visitors' },
    { s: 'leaderboard', find: 'Score attendees and show a leaderboard', t: 'Leaderboard', k: 'gamification points game competition score' },
    { s: 'leaderboard', find: 'What earns points', t: 'Point values', k: 'points weights gamification' },
    { s: 'leaderboard', find: 'Sessions worth more', t: 'Points per session', k: 'points session keynote gamification' },
    { s: 'trivia', find: 'Points for a right answer', t: 'Trivia points', k: 'trivia quiz points game' },
    { s: 'trivia', find: 'Ask a trivia question', t: 'Trivia questions', k: 'trivia quiz question game push' },
    { s: 'store', find: 'Add a perk', t: 'Rewards and perks', k: 'rewards store perks prizes points redeem' },
    { s: 'activities', find: 'Add an activity', t: 'Activity queues', k: 'queue activities stand games' },
    { s: 'photo_hub', find: 'Who can post', t: 'Who can post to the photo wall', k: 'photos photo wall moderation gallery uploads' },
    { s: 'announcements', find: 'Send an announcement', t: 'App announcements', k: 'announcement push notification broadcast alert' },
    { s: 'app', find: 'Your brand in the app', t: 'App branding', k: 'mobile app logo colours colors brand theme' },
    { s: 'app', find: 'Splash screen', t: 'App splash screen', k: 'mobile app splash launch' },
    { s: 'app', find: 'Getting help on the day', t: 'Help contacts in the app', k: 'help desk phone support email' },
    { s: 'app', find: 'What the menu shows', t: 'App menu', k: 'mobile app features tabs menu' },
    { s: 'share', find: 'Offer sharing on the thank-you page', t: '“I’m attending” share card', k: 'linkedin x twitter social share post card' },
    { s: 'tickets', find: 'Payment methods', t: 'Payment methods', k: 'payments gateway paymob card bank transfer checkout cash' },
    { s: 'tickets', find: 'Discount codes', t: 'Discount codes', k: 'promo coupon voucher discount codes' },
    { s: 'tickets', find: 'Invoice number prefix', t: 'Invoice numbering', k: 'invoice prefix numbering receipts' },
    { s: 'tickets', find: 'Tax name', t: 'Tax', k: 'tax vat rate' },
    { s: 'tickets', find: 'Allow buying several at once (group purchase)', t: 'Group registration', k: 'group delegation party bulk corporate coordinator' },
    { s: 'tickets', find: 'Currency', t: 'Currency', k: 'currency egp usd money' },
    { s: 'overview', find: 'Event details', t: 'Event details', k: 'event name venue dates address' },
    { s: 'overview', find: 'Timezone', t: 'Event timezone', k: 'timezone time zone clock gmt utc' },
    { s: 'overview', find: 'How exhibitors sign in', t: 'Exhibitor sign-in', k: 'exhibitor login password otp code portal' },
    { s: 'overview', find: 'Attendee types', t: 'Attendee types', k: 'categories delegate vip speaker press types' },
    { s: 'overview', find: 'Finish setup', t: 'Setup checklist', k: 'setup onboarding checklist getting started' },
    { s: 'email', find: 'Scheduled emails', t: 'Scheduled emails', k: 'reminder schedule email automation' },
    { s: 'email', find: 'Email editor', t: 'Email templates', k: 'email template confirmation qr ticket design' },
    { s: 'form', find: 'Form settings', t: 'Registration form settings', k: 'form success message redirect' },
    { s: 'form', find: 'Career fair fields', t: 'Career fair mode', k: 'career jobs cv resume employers hiring recruitment' },
    { s: 'form', find: 'Exhibitor application', t: 'Exhibitor application questions', k: 'exhibitor application form questions' },
    { s: 'form', find: 'Lead capture questions', t: 'Lead qualifier questions', k: 'lead capture qualification questions' },
    { s: 'leads', find: 'Capture settings', t: 'Lead capture settings', k: 'lead retrieval scanner scan capture' },
    { s: 'leads', find: 'Share with exhibitors', t: 'What exhibitors see when they scan', k: 'leads share fields privacy data' },
    { s: 'floor', find: 'Show the floor plan to attendees', t: 'Publish the floor plan', k: 'floor plan map booths publish' },
    { s: 'floor', find: 'Let vendors pick their booth on the plan', t: 'Booth self-selection', k: 'booth pick choose self service' },
    { s: 'floor', find: 'Offer a 3D view of the hall', t: '3D hall view', k: '3d three hall view' },
    { s: 'exhibits', find: 'Booths and packages', t: 'Exhibitor packages', k: 'packages booths pricing sponsorship' },
    { s: 'exhibits', find: 'Requirements', t: 'Exhibitor requirements', k: 'requirements documents uploads deadlines' },
    { s: 'attendees', find: 'Registration approval', t: 'Registration approval', k: 'approve approval pending moderation review' },
    { s: 'attendees', find: 'Possible duplicates', t: 'Duplicate attendees', k: 'duplicates merge dedupe' },
    { s: 'invitations', find: 'Invitation emails', t: 'Invitation emails', k: 'invite invitation template' },
    { s: 'surveys', find: 'Session ratings', t: 'Session ratings', k: 'feedback ratings survey session' },
    { s: 'submissions', find: 'Blinding', t: 'Blind review', k: 'blind double anonymous review' },
    { s: 'submissions', find: 'De-identification', t: 'De-identification check', k: 'deidentification anonymize identifiers' },
    { s: 'submissions', find: 'Submission fee', t: 'Submission fee', k: 'fee payment abstract submission' },
    { s: 'submissions', find: 'Reviewers per submission', t: 'Reviewers per submission', k: 'reviewers allocation assign' },
    { s: 'submissions', find: 'Who can submit', t: 'Who can submit', k: 'public call registered submit abstract access' },
    { s: 'submissions', find: 'E-poster hall', t: 'E-poster gallery', k: 'poster posters gallery eposter' },
    { s: 'submissions', find: 'Book of abstracts', t: 'Book of abstracts', k: 'abstract book pdf print' },
    { s: 'badges', find: 'Who can download it', t: 'Badge download', k: 'badge download pdf attendee' },
    { s: 'badges', find: 'Require a survey first', t: 'Survey before the badge', k: 'survey badge gate' },
    { s: 'badges', find: 'Category assignment', t: 'Badge per attendee type', k: 'badge template attendee type category' },
    { s: 'seating', find: 'What the public sees', t: 'Seating plan visibility', k: 'seating seats publish public names' },
    { s: 'seating', find: 'Read a plan file', t: 'Import a seating plan', k: 'import plan pdf ai seating read' },
    { s: 'venue', find: 'Publish event package', t: 'Publish the venue map', k: 'venue map wayfinding publish directions' },
    { s: 'whatsapp', find: 'Your WhatsApp number', t: 'WhatsApp number', k: 'whatsapp sender number meta business' },
    { s: 'whatsapp', find: 'Message templates', t: 'WhatsApp templates', k: 'whatsapp templates meta approval' },
    { s: 'webhooks', find: 'Your webhooks', t: 'Webhooks', k: 'webhook crm integration hubspot salesforce' },
    { s: 'webhooks', find: 'Create a key', t: 'API keys', k: 'api key zapier make n8n integration token' },
    { s: 'team', find: 'Invite a team member', t: 'Team members and roles', k: 'team users staff roles permissions invite' },
    { s: 'sponsors', find: 'Tiers', t: 'Sponsor tiers', k: 'sponsor tiers gold silver levels' },
    { s: 'program', find: 'Speakers', t: 'Speakers', k: 'speakers portal bio photo' },
  ];

  const words = (s) => String(s).toLowerCase().split(/[^a-z0-9؀-ۿ:]+/).filter(Boolean);
  // Every word typed has to land somewhere, and where it lands sets the score:
  // the setting's own name beats what people call it, which beats where it
  // lives. Two-letter words ("ai", "qr") only match a word's start, so "ai" is
  // not found inside "email".
  function scoreEntry(e, toks) {
    const tw = words(e.t), kw = words(e.k || ''), pw = words(e.where);
    let total = 0; const via = [];
    for (const t of toks) {
      let b = 0;
      if (tw.includes(t)) b = 5; else if (tw.some(w => w.startsWith(t))) b = 4;
      if (!b) { const k = kw.find(w => w.startsWith(t)); if (k) { b = 2.5; if (!pw.some(w => w.startsWith(t))) via.push(k); } }
      if (!b && pw.some(w => w.startsWith(t))) b = 1.5;
      if (!b) return null;
      total += b;
    }
    return { e, total, via };
  }
  function searchable() {
    if (!eventObj) return [];
    const role = me ? me.role : 'admin';
    const vis = {};
    for (const s of SURFACES) if (s.roles.includes(role) && (!s.when || s.when(eventObj, me))) vis[s.key] = s;
    const label = (s) => (s.career && eventObj.career_fair ? s.career : s.label);
    const where = (s) => (s.group ? s.group + ' / ' : '') + label(s);
    // the pages themselves, so "tickets" goes to Tickets
    const out = Object.values(vis).map(s => ({ s: s.key, t: label(s), k: s.group || '', where: where(s), page: true }));
    for (const e of SETTINGS) if (vis[e.s]) out.push({ ...e, where: where(vis[e.s]) });
    return out;
  }
  function searchSettings(q) {
    const toks = words(q);
    if (!toks.length) return [];
    return searchable().map(e => scoreEntry(e, toks)).filter(Boolean)
      .sort((a, b) => (b.total - a.total) || (a.e.page - b.e.page) || (a.e.t.length - b.e.t.length))
      .slice(0, 8).map(h => ({ ...h, toks }));
  }

  const ICON = {"insights": "<path d=\"M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5\"/><path d=\"M9 18h6\"/><path d=\"M10 22h4\"/>", "overview": "<rect width=\"7\" height=\"9\" x=\"3\" y=\"3\" rx=\"1\"/><rect width=\"7\" height=\"5\" x=\"14\" y=\"3\" rx=\"1\"/><rect width=\"7\" height=\"9\" x=\"14\" y=\"12\" rx=\"1\"/><rect width=\"7\" height=\"5\" x=\"3\" y=\"16\" rx=\"1\"/>", "page": "<rect width=\"18\" height=\"18\" x=\"3\" y=\"3\" rx=\"2\"/><path d=\"M3 9h18\"/><path d=\"M9 21V9\"/>", "exhibits": "<path d=\"m2 7 4.41-4.41A2 2 0 0 1 7.83 2h8.34a2 2 0 0 1 1.42.59L22 7\"/><path d=\"M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8\"/><path d=\"M15 22v-4a2 2 0 0 0-2-2h-2a2 2 0 0 0-2 2v4\"/><path d=\"M2 7h20\"/><path d=\"M22 7v3a2 2 0 0 1-2 2a2.7 2.7 0 0 1-1.59-.63.7.7 0 0 0-.82 0A2.7 2.7 0 0 1 16 12a2.7 2.7 0 0 1-1.59-.63.7.7 0 0 0-.82 0A2.7 2.7 0 0 1 12 12a2.7 2.7 0 0 1-1.59-.63.7.7 0 0 0-.82 0A2.7 2.7 0 0 1 8 12a2.7 2.7 0 0 1-1.59-.63.7.7 0 0 0-.82 0A2.7 2.7 0 0 1 4 12a2 2 0 0 1-2-2V7\"/>", "sponsors": "<path d=\"m15.477 12.89 1.515 8.526a.5.5 0 0 1-.81.47l-3.58-2.687a1 1 0 0 0-1.197 0l-3.586 2.686a.5.5 0 0 1-.81-.469l1.514-8.526\"/><circle cx=\"12\" cy=\"8\" r=\"6\"/>", "leads": "<circle cx=\"12\" cy=\"12\" r=\"10\"/><circle cx=\"12\" cy=\"12\" r=\"6\"/><circle cx=\"12\" cy=\"12\" r=\"2\"/>", "program": "<path d=\"M8 2v4\"/><path d=\"M16 2v4\"/><rect width=\"18\" height=\"18\" x=\"3\" y=\"4\" rx=\"2\"/><path d=\"M3 10h18\"/><path d=\"M8 14h.01\"/><path d=\"M12 14h.01\"/><path d=\"M16 14h.01\"/><path d=\"M8 18h.01\"/><path d=\"M12 18h.01\"/><path d=\"M16 18h.01\"/>", "submissions": "<path d=\"M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z\"/><path d=\"M14 2v4a2 2 0 0 0 2 2h4\"/><path d=\"M10 9H8\"/><path d=\"M16 13H8\"/><path d=\"M16 17H8\"/>", "presenter": "<path d=\"M2 3h20\"/><path d=\"M21 3v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V3\"/><path d=\"m7 21 5-5 5 5\"/>", "checkin": "<path d=\"M3 7V5a2 2 0 0 1 2-2h2\"/><path d=\"M17 3h2a2 2 0 0 1 2 2v2\"/><path d=\"M21 17v2a2 2 0 0 1-2 2h-2\"/><path d=\"M7 21H5a2 2 0 0 1-2-2v-2\"/><path d=\"M7 12h10\"/>", "badges": "<path d=\"M16 10h2\"/><path d=\"M16 14h2\"/><path d=\"M6.17 15a3 3 0 0 1 5.66 0\"/><circle cx=\"9\" cy=\"11\" r=\"2\"/><rect x=\"2\" y=\"5\" width=\"20\" height=\"14\" rx=\"2\"/>", "email": "<rect width=\"20\" height=\"16\" x=\"2\" y=\"4\" rx=\"2\"/><path d=\"m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7\"/>", "whatsapp": "<path d=\"M7.9 20A9 9 0 1 0 4 16.1L2 22Z\"/>", "announcements": "<path d=\"m3 11 18-5v12L3 14v-3z\"/><path d=\"M11.6 16.8a3 3 0 1 1-5.8-1.6\"/>", "app": "<rect width=\"14\" height=\"20\" x=\"5\" y=\"2\" rx=\"2\" ry=\"2\"/><path d=\"M12 18h.01\"/>", "reports": "<path d=\"M3 3v16a2 2 0 0 0 2 2h16\"/><path d=\"M18 17V9\"/><path d=\"M13 17V5\"/><path d=\"M8 17v-3\"/>", "career": "<path d=\"M16 20V4a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16\"/><rect width=\"20\" height=\"14\" x=\"2\" y=\"6\" rx=\"2\"/>", "team": "<circle cx=\"18\" cy=\"15\" r=\"3\"/><circle cx=\"9\" cy=\"7\" r=\"4\"/><path d=\"M10 15H6a4 4 0 0 0-4 4v2\"/><path d=\"m21.7 16.4-.9-.3\"/><path d=\"m15.2 13.9-.9-.3\"/><path d=\"m16.6 18.7.3-.9\"/><path d=\"m19.1 12.2.3-.9\"/><path d=\"m19.6 18.7-.4-1\"/><path d=\"m16.8 12.3-.4-1\"/><path d=\"m14.3 16.6 1-.4\"/><path d=\"m20.7 13.8 1-.4\"/>", "webhooks": "<path d=\"M18 16.98h-5.99c-1.1 0-1.95.94-2.48 1.9A4 4 0 0 1 2 17c.01-.7.2-1.4.57-2\"/><path d=\"m6 17 3.13-5.78c.53-.97.1-2.18-.5-3.1a4 4 0 1 1 6.89-4.06\"/><path d=\"m12 6 3.13 5.73C15.66 12.7 16.9 13 18 13a4 4 0 0 1 0 8\"/>", "meta-ads": "<rect width=\"18\" height=\"18\" x=\"3\" y=\"3\" rx=\"2\" ry=\"2\"/><circle cx=\"9\" cy=\"9\" r=\"2\"/><path d=\"m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21\"/>", "real-estate": "<path d=\"M6 22V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v18Z\"/><path d=\"M6 12H4a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h2\"/><path d=\"M18 9h2a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-2\"/><path d=\"M10 6h4\"/><path d=\"M10 10h4\"/><path d=\"M10 14h4\"/><path d=\"M10 18h4\"/>", "g:Registration": "<rect width=\"8\" height=\"4\" x=\"8\" y=\"2\" rx=\"1\" ry=\"1\"/><path d=\"M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2\"/><path d=\"M12 11h4\"/><path d=\"M12 16h4\"/><path d=\"M8 11h.01\"/><path d=\"M8 16h.01\"/>", "g:Attendee Management": "<path d=\"M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2\"/><circle cx=\"9\" cy=\"7\" r=\"4\"/><path d=\"M22 21v-2a4 4 0 0 0-3-3.87\"/><path d=\"M16 3.13a4 4 0 0 1 0 7.75\"/>", "g:Engagement": "<path d=\"M6 9H4.5a2.5 2.5 0 0 1 0-5H6\"/><path d=\"M18 9h1.5a2.5 2.5 0 0 0 0-5H18\"/><path d=\"M4 22h16\"/><path d=\"M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22\"/><path d=\"M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22\"/><path d=\"M18 2H6v7a6 6 0 0 0 12 0V2Z\"/>", "g:Networking": "<path d=\"m11 17 2 2a1 1 0 1 0 3-3\"/><path d=\"m14 14 2.5 2.5a1 1 0 1 0 3-3l-3.88-3.88a3 3 0 0 0-4.24 0l-.88.88a1 1 0 1 1-3-3l2.81-2.81a5.79 5.79 0 0 1 7.06-.87l.47.28a2 2 0 0 0 1.42.25L21 4\"/><path d=\"m21 3 1 11h-2\"/><path d=\"M3 3 2 14l6.5 6.5a1 1 0 1 0 3-3\"/><path d=\"M3 4h8\"/>", "g:Venue": "<path d=\"M14.106 5.553a2 2 0 0 0 1.788 0l3.659-1.83A1 1 0 0 1 21 4.619v12.764a1 1 0 0 1-.553.894l-4.553 2.277a2 2 0 0 1-1.788 0l-4.212-2.106a2 2 0 0 0-1.788 0l-3.659 1.83A1 1 0 0 1 3 19.381V6.618a1 1 0 0 1 .553-.894l4.553-2.277a2 2 0 0 1 1.788 0z\"/><path d=\"M15 5.764v15\"/><path d=\"M9 3.236v15\"/>", "search": "<circle cx=\"11\" cy=\"11\" r=\"8\"/><path d=\"m21 21-4.3-4.3\"/>", "sun": "<circle cx=\"12\" cy=\"12\" r=\"4\"/><path d=\"M12 2v2\"/><path d=\"M12 20v2\"/><path d=\"m4.93 4.93 1.41 1.41\"/><path d=\"m17.66 17.66 1.41 1.41\"/><path d=\"M2 12h2\"/><path d=\"M20 12h2\"/><path d=\"m6.34 17.66-1.41 1.41\"/><path d=\"m19.07 4.93-1.41 1.41\"/>", "moon": "<path d=\"M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z\"/>", "system": "<rect width=\"20\" height=\"14\" x=\"2\" y=\"3\" rx=\"2\"/><line x1=\"8\" x2=\"16\" y1=\"21\" y2=\"21\"/><line x1=\"12\" x2=\"12\" y1=\"17\" y2=\"21\"/>", "out": "<path d=\"M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4\"/><polyline points=\"16 17 21 12 16 7\"/><line x1=\"21\" x2=\"9\" y1=\"12\" y2=\"12\"/>", "chev": "<path d=\"m9 18 6-6-6-6\"/>", "enter": "<polyline points=\"9 10 4 15 9 20\"/><path d=\"M20 4v7a4 4 0 0 1-4 4H4\"/>", "back": "<path d=\"m12 19-7-7 7-7\"/><path d=\"M19 12H5\"/>", "cog": "<path d=\"M20 7h-9\"/><path d=\"M14 17H5\"/><circle cx=\"17\" cy=\"17\" r=\"3\"/><circle cx=\"7\" cy=\"7\" r=\"3\"/>"};
  // The newer groups wear their main page's icon.
  Object.assign(ICON, { 'g:Exhibitors': ICON.exhibits, 'g:Program': ICON.program, 'g:On site': ICON.checkin,
    'g:Messages': ICON.email, 'g:Settings': ICON.cog });
  const svg = (k, cls) => ICON[k] ? `<svg class="${cls || 'es-i'}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[k]}</svg>` : '';
  const esc = (s) => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const hl = (s, toks) => esc(s).replace(/[A-Za-z0-9؀-ۿ]+/g, w => {
    const t = toks.find(t => w.toLowerCase().startsWith(t));
    return t ? `<mark>${w.slice(0, t.length)}</mark>${w.slice(t.length)}` : w;
  });

  const css = document.createElement('style');
  css.textContent = `
    /* The sidebar's size, for the few pages that lay themselves out with
       position:fixed (venue.html, checkin.html) and so cannot lean on the padding. */
    :root { --es-w: 248px; --es-h: 50px; }
    @media (max-width: 760px) { :root { --es-w: 0px; } }
    body.evenshell-on { padding-inline-start: var(--es-w); }
    #evenshell { position: fixed; top: 0; bottom: 0; inset-inline-start: 0; width: 248px; z-index: 500;
      display: flex; flex-direction: column; gap: 2px; padding: 18px 14px 12px; box-sizing: border-box;
      background: var(--cd, #fff); border-inline-end: 1px solid var(--bd2, rgba(40,28,70,.06));
      font: 400 14px/1.2 var(--sans, 'Geist', 'IBM Plex Sans Arabic', -apple-system, 'Segoe UI', Roboto, sans-serif);
      color: var(--tx2, #5B5470); overflow-y: auto; scrollbar-width: none; }
    #evenshell::-webkit-scrollbar { display: none; }
    #evenshell a, #evenshell button { color: inherit; text-decoration: none;
      display: flex; align-items: center; gap: 12px; height: 38px; padding: 0 12px; flex: none;
      border-radius: 10px; white-space: nowrap; background: none; border: 0;
      font: inherit; text-align: start; cursor: pointer; position: relative;
      transition: color .15s cubic-bezier(.22,1,.36,1), background .15s cubic-bezier(.22,1,.36,1); }
    #evenshell a:hover, #evenshell button:hover { color: var(--tx, #1B1626); background: var(--wl, #F4F2F8); }
    #evenshell a:focus-visible, #evenshell button:focus-visible { outline: 2px solid var(--pu, #624185); outline-offset: -2px; }
    #evenshell .es-i { width: 18px; height: 18px; flex: none; opacity: .9; }
    /* the page you are on: purple on a purple tint, no raised box */
    #evenshell a.es-active { color: var(--pu, #624185); font-weight: 500; background: var(--tint, #F1ECF8); }
    #evenshell a.es-active .es-i { color: var(--pu, #624185); opacity: 1; }
    html[data-theme=dark] #evenshell a.es-active { color: #E3D2F5; }
    html[data-theme=dark] #evenshell a.es-active .es-i { color: #C9AEE8; }
    /* a group holding the page you are on says so too, more quietly */
    #evenshell .es-group.es-has .es-group-head { color: var(--tx, #1B1626); font-weight: 500; }
    #evenshell .es-group.es-has .es-group-head .es-i { color: var(--pu, #624185); opacity: 1; }
    html[data-theme=dark] #evenshell .es-group.es-has .es-group-head .es-i { color: #C9AEE8; }
    #evenshell .es-brand { gap: 0; font-weight: 600; font-size: 22px; letter-spacing: -.045em; height: auto;
      color: var(--tx, #1B1626); padding: 2px 12px 14px; }
    #evenshell .es-brand:hover { background: none; }
    #evenshell .es-brand span { color: var(--em, #FFA345); }
    /* the event you are in, and the way back to all of them */
    #evenshell .es-event { height: auto; min-height: 36px; color: var(--tx, #1B1626); font-size: 14.5px; font-weight: 600;
      letter-spacing: -.01em; padding: 0 8px 0 12px; margin-bottom: 10px; }
    #evenshell .es-event .es-ev-t { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    #evenshell .es-event .es-i { width: 16px; height: 16px; opacity: .55; }
    #evenshell .es-event:empty { display: none; }
    #evenshell .es-find { height: 40px; margin: 0 0 8px; padding: 0 8px 0 12px; color: var(--tx3, #8A8399);
      background: var(--cd, #fff); border: 1px solid var(--bd3, rgba(40,28,70,.15)); }
    #evenshell .es-find:hover { background: var(--cd2, #FBFAFD); color: var(--tx2, #5B5470); }
    #evenshell .es-find kbd { margin-inline-start: auto; }
    /* MAIN / PEOPLE / EVENT / MORE */
    #evenshell .es-sec { flex: none; padding: 18px 12px 6px; font-size: 11px; font-weight: 600; letter-spacing: .08em;
      text-transform: uppercase; color: var(--tx3, #8A8399); }
    #evenshell .es-spacer { flex: 1; min-height: 12px; }
    #evenshell .es-group-head { width: 100%; }
    #evenshell .es-caret { width: 14px; height: 14px; margin-inline-start: auto; opacity: .5; transition: transform .15s; }
    html[dir=rtl] #evenshell .es-caret { transform: scaleX(-1); }
    #evenshell .es-group.es-open .es-caret { transform: rotate(90deg); }
    #evenshell .es-group-body { display: none; margin: 2px 0 6px; padding-inline-start: 30px; }
    #evenshell .es-group.es-open .es-group-body { display: block; }
    #evenshell a.es-child { height: 34px; font-size: 13.5px; }
    #evenshell .es-me { height: auto; padding: 12px 8px 4px; gap: 12px; border-top: 1px solid var(--bd2, rgba(40,28,70,.06));
      border-radius: 0; margin-top: 8px; width: 100%;
      position: sticky; bottom: -12px; background: var(--cd, #fff); }
    #evenshell .es-me:hover { background: var(--cd, #fff); }
    #evenshell .es-me .es-caret { opacity: .45; }
    #evenshell .es-av { width: 38px; height: 38px; border-radius: 50%; flex: none; display: grid; place-items: center;
      background: var(--pu, #624185); color: #fff; font-size: 13px; font-weight: 600; letter-spacing: .02em; }
    #evenshell .es-who { min-width: 0; display: flex; flex-direction: column; gap: 3px; }
    #evenshell .es-who b { font-weight: 600; color: var(--tx, #1B1626); overflow: hidden; text-overflow: ellipsis; }
    #evenshell .es-who small { font-size: 12.5px; color: var(--tx3, #8A8399); text-transform: capitalize; }

    /* the user menu */
    #es-menu { position: fixed; z-index: 520; bottom: 64px; inset-inline-start: 12px; width: 216px; box-sizing: border-box;
      padding: 6px; border-radius: 12px; background: var(--cd, #fff); border: 1px solid var(--bd, rgba(26,21,35,.1));
      box-shadow: var(--sh2, 0 16px 40px rgba(26,21,35,.16)); font: 400 13px/1.2 var(--sans, sans-serif); color: var(--tx, #18141F); }
    #es-menu[hidden] { display: none; }
    #es-menu .es-m-h { font-size: 12px; color: var(--tx3, #857E94); padding: 8px 8px 6px; }
    #es-menu .es-seg { display: flex; gap: 2px; padding: 3px; margin: 0 4px 6px; border-radius: 9px;
      background: var(--wl, #F6F5F8); border: 1px solid var(--bd2, rgba(26,21,35,.07)); }
    #es-menu .es-seg button { flex: 1; display: flex; flex-direction: column; align-items: center; gap: 3px; padding: 6px 0;
      border: 0; border-radius: 6px; background: none; color: var(--tx2, #575069); font: inherit; font-size: 11.5px; cursor: pointer; }
    #es-menu .es-seg button .es-i { width: 16px; height: 16px; }
    #es-menu .es-seg button[aria-pressed=true] { background: var(--cd, #fff); color: var(--tx, #18141F); font-weight: 500;
      box-shadow: 0 1px 2px rgba(26,21,35,.14), 0 0 0 .5px var(--bd3, rgba(26,21,35,.17)); }
    #es-menu .es-m-a { display: flex; align-items: center; gap: 10px; width: 100%; height: 34px; padding: 0 8px; border: 0;
      border-radius: 7px; background: none; color: inherit; font: inherit; cursor: pointer; border-top: 1px solid transparent; }
    #es-menu .es-m-a:hover { background: var(--wl, #F6F5F8); }
    #es-menu .es-i { width: 16px; height: 16px; }

    /* the palette */
    #es-pal { position: fixed; inset: 0; z-index: 600; display: flex; justify-content: center; align-items: flex-start;
      padding: 12vh 16px 16px; background: rgba(20,16,27,.32); font: 400 13.5px/1.4 var(--sans, sans-serif); }
    html[data-theme=dark] #es-pal { background: rgba(0,0,0,.55); }
    #es-pal[hidden] { display: none; }
    #es-pal .es-box { width: min(620px, 100%); border-radius: 14px; overflow: hidden; color: var(--tx, #18141F);
      background: var(--cd, #fff); border: 1px solid var(--bd, rgba(26,21,35,.1)); box-shadow: var(--sh2, 0 16px 40px rgba(26,21,35,.16)); }
    #es-pal .es-q { display: flex; align-items: center; gap: 10px; padding: 0 16px; height: 54px; border-bottom: 1px solid var(--bd2, rgba(26,21,35,.07)); }
    #es-pal .es-q .es-i { width: 18px; height: 18px; color: var(--tx3, #857E94); }
    #es-pal .es-q input { flex: 1; min-width: 0; height: 100%; border: 0; background: none; box-shadow: none; padding: 0;
      font: inherit; font-size: 16px; color: inherit; outline: 0; }
    #es-pal ul { list-style: none; margin: 0; padding: 6px; max-height: min(420px, 56vh); overflow-y: auto; }
    #es-pal li { display: grid; grid-template-columns: minmax(0,1fr) auto; column-gap: 12px; padding: 9px 10px; border-radius: 8px; cursor: pointer; }
    #es-pal li.es-sel { background: var(--tint, #F1ECF8); }
    #es-pal li b { font-weight: 500; }
    #es-pal li small { grid-column: 1; font-size: 12px; color: var(--tx3, #857E94); }
    #es-pal li .es-go { grid-column: 2; grid-row: 1 / span 2; align-self: center; opacity: 0; color: var(--pu, #624185); }
    html[data-theme=dark] #es-pal li .es-go { color: #C9AEE8; }
    #es-pal li.es-sel .es-go { opacity: 1; }
    #es-pal li .es-tag { font-size: 11px; font-weight: 500; color: var(--tx3, #857E94); border: 1px solid var(--bd3, rgba(26,21,35,.17));
      border-radius: 5px; padding: 0 5px; margin-inline-start: 6px; vertical-align: 1px; }
    #es-pal mark { background: rgba(255,163,69,.32); color: inherit; border-radius: 3px; padding: 0 1px; }
    #es-pal .es-none { padding: 18px 12px; color: var(--tx2, #575069); }
    #es-pal .es-foot { display: flex; align-items: center; gap: 6px; padding: 9px 14px; font-size: 12px; color: var(--tx3, #857E94);
      border-top: 1px solid var(--bd2, rgba(26,21,35,.07)); background: var(--cd2, #FAFAFB); }
    #es-pal .es-foot span { margin-inline-end: 10px; }
    #es-pal kbd, #evenshell kbd { font-family: var(--mono, ui-monospace, monospace); font-size: 11px; font-weight: 500; line-height: 17px;
      color: var(--tx2, #575069); background: var(--cd, #fff); border: 1px solid var(--bd3, rgba(26,21,35,.17)); border-bottom-width: 2px;
      border-radius: 5px; padding: 0 5px; }

    body.evenshell-on .topbar .brand, body.evenshell-on #back-link, body.evenshell-on .top > a { display: none !important; }
    @media (max-width: 760px) {
      body.evenshell-on { padding-inline-start: 0; padding-top: var(--es-h); }
      #evenshell { flex-direction: row; align-items: center; width: auto; height: 50px; bottom: auto;
        inset-inline-end: 0; padding: 0 8px; overflow-x: auto; overflow-y: hidden;
        border-inline-end: 0; border-bottom: 1px solid var(--bd, rgba(26,21,35,.1)); }
      #evenshell .es-brand { padding: 0 8px; font-size: 16px; }
      #evenshell .es-event, #evenshell .es-spacer, #evenshell .es-who, #evenshell .es-sec, #evenshell .es-me .es-caret { display: none; }
      #evenshell .es-find { margin: 0; width: 36px; padding: 0; justify-content: center; }
      #evenshell .es-find span, #evenshell .es-find kbd { display: none; }
      #evenshell .es-me { border: 0; margin: 0; width: auto; padding: 0 4px; }
      #evenshell .es-i { display: none; }
      #evenshell .es-find .es-i, #evenshell .es-me .es-i { display: block; }
      #es-menu { bottom: auto; top: 56px; inset-inline-start: auto; inset-inline-end: 8px; }
      /* The bar scrolls horizontally, so an inline dropdown would be clipped —
         position:fixed escapes the ancestor's overflow. */
      #evenshell .es-group.es-open .es-group-body {
        display: flex; gap: 4px; position: fixed; top: 50px; inset-inline-start: 0; inset-inline-end: 0;
        margin: 0; padding: 6px 8px; background: var(--cd, #fff);
        border-bottom: 1px solid var(--bd, rgba(26,21,35,.1)); box-shadow: 0 10px 24px rgba(26,21,35,.12);
        overflow-x: auto; z-index: 501; }
    }
  `;
  document.head.appendChild(css);

  const bar = document.createElement('nav');
  bar.id = 'evenshell';
  bar.setAttribute('aria-label', 'Dashboard');
  // Hidden until boot() confirms a session — otherwise the login screens
  // flash the sidebar indent before the nav decides it shouldn't be there.
  bar.style.display = 'none';
  bar.innerHTML = `<a class="es-brand" href="#" id="es-home">evenclo<span>.</span></a>
    <a class="es-event" id="es-event" href="${dash('/dashboard')}" title="All events"></a>
    <button class="es-find" id="es-find" type="button" aria-label="Search settings" style="display:none;">${svg('search')}<span>Search settings</span><kbd>${/Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? '⌘ K' : 'Ctrl K'}</kbd></button>
    <div id="es-links" style="display:contents;"></div>
    <div class="es-spacer"></div>
    <button class="es-me" id="es-me" type="button" aria-haspopup="menu" aria-expanded="false"><span class="es-av" id="es-av"></span><span class="es-who"><b id="es-name"></b><small id="es-role"></small></span>${svg('chev', 'es-caret')}</button>`;

  const menu = document.createElement('div');
  menu.id = 'es-menu'; menu.hidden = true; menu.setAttribute('role', 'menu');
  menu.innerHTML = `<div class="es-m-h">Appearance</div>
    <div class="es-seg" role="group" aria-label="Appearance">
      <button type="button" data-theme="light">${svg('sun')}Light</button>
      <button type="button" data-theme="dark">${svg('moon')}Dark</button>
      <button type="button" data-theme="system">${svg('system')}System</button>
    </div>
    <button class="es-m-a" type="button" id="es-logout" role="menuitem">${svg('out')}Sign out</button>`;

  const pal = document.createElement('div');
  pal.id = 'es-pal'; pal.hidden = true;
  pal.innerHTML = `<div class="es-box" role="dialog" aria-modal="true" aria-label="Search settings">
      <div class="es-q">${svg('search')}<input id="es-q" type="text" placeholder="Search settings, like “AI matchmaking” or “discount codes”" autocomplete="off" spellcheck="false" role="combobox" aria-expanded="true" aria-controls="es-res"></div>
      <ul id="es-res" role="listbox"></ul>
      <div class="es-foot"><kbd>↑</kbd><kbd>↓</kbd><span>move</span><kbd>Enter</kbd><span>open</span><kbd>Esc</kbd><span>close</span></div>
    </div>`;

  // ── theme ──
  function paintThemeMenu() {
    const t = themePref();
    menu.querySelectorAll('.es-seg button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.theme === t)));
  }

  // ── the palette ──
  let hits = [], sel = 0;
  function drawResults() {
    const q = document.getElementById('es-q').value;
    hits = searchSettings(q);
    sel = Math.min(sel, Math.max(0, hits.length - 1));
    const ul = document.getElementById('es-res');
    if (!q.trim()) { ul.innerHTML = `<li class="es-none" role="presentation">Type what you want to change. Try “ai match”, “qr”, “coupon” or “2fa”.</li>`; return; }
    ul.innerHTML = hits.length ? hits.map((h, i) => `<li role="option" id="es-o${i}" aria-selected="${i === sel}" class="${i === sel ? 'es-sel' : ''}" data-i="${i}">
        <b>${hl(h.e.t, h.toks)}${h.e.page ? '<span class="es-tag">Page</span>' : ''}</b>
        <small>${esc(h.e.where)}${h.via.length ? ` &nbsp;·&nbsp; matched “${esc(h.via[0])}”` : ''}</small>
        <span class="es-go">${svg('enter')}</span></li>`).join('')
      : `<li class="es-none" role="presentation">No setting matches “${esc(q.trim())}”. Try the feature’s name, like badges or payments.</li>`;
    document.getElementById('es-q').setAttribute('aria-activedescendant', hits.length ? 'es-o' + sel : '');
    const cur = ul.querySelector('.es-sel'); if (cur) cur.scrollIntoView({ block: 'nearest' });
  }
  function openPalette() {
    if (!eventObj) return;
    pal.hidden = false; sel = 0;
    const q = document.getElementById('es-q'); q.value = ''; drawResults(); q.focus();
  }
  function closePalette() { pal.hidden = true; }
  function go(h) {
    if (!h) return;
    const s = SURFACES.find(x => x.key === h.e.s); if (!s) return;
    const url = new URL(dash(s.href(eventObj)), location.href);
    closePalette();
    if (h.e.find) { try { sessionStorage.setItem('es-find', JSON.stringify({ text: h.e.find, at: Date.now() })); } catch (e) {} }
    const here = url.origin === location.origin && url.pathname === location.pathname && url.search === location.search;
    if (here) { if (url.hash !== location.hash) location.hash = url.hash; findOnArrival(); }
    else location.href = url.href;
  }

  // Arriving from a search: find the label, bring it into view, light it up.
  // Pages draw their settings after a fetch, so this keeps looking for a few
  // seconds rather than giving up on the first paint.
  function findOnArrival() {
    let job; try { job = JSON.parse(sessionStorage.getItem('es-find') || 'null'); } catch (e) {}
    if (!job || Date.now() - job.at > 30000) return;
    const want = job.text.trim().toLowerCase();
    const started = Date.now();
    (function look() {
      const all = [...document.querySelectorAll('body *')].filter(el =>
        !el.closest('#evenshell, #es-pal, #es-menu') && el.children.length <= 2 &&
        el.textContent.replace(/\s+/g, ' ').trim().toLowerCase().replace(/^\+\s*/, '') === want);
      const el = all.find(x => x.offsetParent !== null) || null;
      if (!el) { if (Date.now() - started < 6000) setTimeout(look, 250); return; }
      try { sessionStorage.removeItem('es-find'); } catch (e) {}
      // A label's text is small; the row that holds its control is what reads.
      let target = el.closest('label') || el;
      const p = target.parentElement;
      if (p && p.querySelector('input, select, button, textarea') && p.getBoundingClientRect().height < 160) target = p;
      target.scrollIntoView({ block: 'center', behavior: 'smooth' });
      target.classList.remove('es-found'); void target.offsetWidth; target.classList.add('es-found');
      setTimeout(() => target.classList.remove('es-found'), 2600);
    })();
  }

  function mount() {
    document.body.prepend(bar);
    document.body.appendChild(menu);
    document.body.appendChild(pal);
    document.getElementById('es-home').addEventListener('click', (e) => {
      e.preventDefault();
      if (eventObj) location.href = adminUrl(eventObj);
      else location.href = dash('/dashboard');
    });
    document.getElementById('es-logout').addEventListener('click', async () => {
      try { await fetch(DASH + '/logout', { method: 'POST', credentials: 'include' }); } catch (e) {}
      // On admin, return to admin's own login; elsewhere, to the dashboard.
      location.href = /admin\.html/.test(location.pathname) ? '/admin' : '/dashboard';
    });
    const meBtn = document.getElementById('es-me');
    meBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      menu.hidden = !menu.hidden; meBtn.setAttribute('aria-expanded', String(!menu.hidden));
      if (!menu.hidden) paintThemeMenu();
    });
    document.addEventListener('click', (e) => { if (!menu.hidden && !menu.contains(e.target)) { menu.hidden = true; meBtn.setAttribute('aria-expanded', 'false'); } });
    menu.querySelectorAll('.es-seg button').forEach(b => b.addEventListener('click', () => { setTheme(b.dataset.theme); paintThemeMenu(); }));

    document.addEventListener('click', (e) => {
      document.querySelectorAll('details.tx-more[open]').forEach(d => { if (!d.contains(e.target) || e.target.closest('.tx-menu .btn')) d.open = false; });
    });
    document.getElementById('es-find').addEventListener('click', openPalette);
    pal.addEventListener('mousedown', (e) => { if (e.target === pal) closePalette(); });
    const q = document.getElementById('es-q');
    q.addEventListener('input', () => { sel = 0; drawResults(); });
    q.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') { sel = Math.min(sel + 1, hits.length - 1); drawResults(); e.preventDefault(); }
      else if (e.key === 'ArrowUp') { sel = Math.max(sel - 1, 0); drawResults(); e.preventDefault(); }
      else if (e.key === 'Enter') { go(hits[sel]); e.preventDefault(); }
      else if (e.key === 'Escape') { closePalette(); e.preventDefault(); }
    });
    document.getElementById('es-res').addEventListener('click', (e) => { const li = e.target.closest('li[data-i]'); if (li) go(hits[+li.dataset.i]); });
    document.addEventListener('keydown', (e) => {
      if (bar.style.display === 'none') return;
      if ((e.key === 'k' || e.key === 'K') && (e.ctrlKey || e.metaKey)) { e.preventDefault(); pal.hidden ? openPalette() : closePalette(); return; }
      if (e.key === 'Escape' && !menu.hidden) { menu.hidden = true; meBtn.setAttribute('aria-expanded', 'false'); }
      const typing = /^(input|textarea|select)$/i.test(e.target.tagName) || e.target.isContentEditable;
      if (e.key === '/' && !typing && pal.hidden) { e.preventDefault(); openPalette(); }
    });
    render();
  }

  function render() {
    if (me) {
      const name = [me.first_name, me.last_name].filter(Boolean).join(' ') || me.email || '';
      document.getElementById('es-name').textContent = name;
      document.getElementById('es-role').textContent = me.role || '';
      document.getElementById('es-av').textContent = (name.split(/\s+/).map(w => w[0]).join('').slice(0, 2) || '?').toUpperCase();
    }
    document.getElementById('es-event').innerHTML = eventObj ? `<span class="es-ev-t">${esc(eventObj.title)}</span>${svg('chev', 'es-i')}` : '';
    document.getElementById('es-find').style.display = eventObj ? '' : 'none';
    const links = document.getElementById('es-links');
    const role = me ? me.role : 'admin';
    const cur = currentKey();
    // Tenant-level pages (e.g. team.html) have no event in scope. Rather than a
    // blank panel, show the surfaces that make sense without one.
    if (!eventObj) {
      const tenantItems = [`<a href="${dash('/dashboard')}" class="${cur === 'events' ? 'es-active' : ''}">${svg('program')}Events</a>`];
      if (role === 'owner' || role === 'admin') {
        tenantItems.push(`<a href="${dash('/team')}" class="${cur === 'team' ? 'es-active' : ''}">${svg('team')}Team</a>`);
      }
      links.innerHTML = tenantItems.join('');
      return;
    }
    const list = SURFACES.filter(s => s.roles.includes(role) && (!s.when || s.when(eventObj, me)))
      .map(s => (s.career && eventObj.career_fair ? { ...s, label: s.career } : s));
    const nodes = []; const groups = {};
    for (const s of list) {
      if (s.group) {
        if (!groups[s.group]) { groups[s.group] = { group: s.group, children: [] }; nodes.push(groups[s.group]); }
        groups[s.group].children.push(s);
      } else nodes.push(s);
    }
    // The nav reads in four sections. A node not listed keeps the section of
    // the one before it, so a surface added to SURFACES lands somewhere sane.
    let section = '';
    links.innerHTML = nodes.map(n => {
      const sec = SECTION_OF[n.children ? 'g:' + n.group : n.key] || section;
      const headHtml = sec !== section ? `<div class="es-sec" role="presentation">${sec}</div>` : '';
      section = sec;
      if (n.children) {
        const open = n.children.some(c => c.key === cur);
        const kids = n.children.map(c => `<a href="${dash(c.href(eventObj))}" class="es-child ${cur === c.key ? 'es-active' : ''}">${c.label}</a>`).join('');
        // At a career fair the exhibitors are employers, as their pages say.
        const head = n.group === 'Exhibitors' && eventObj.career_fair ? 'Employers' : n.group;
        return headHtml + `<div class="es-group ${open ? 'es-open es-has' : ''}"><button class="es-group-head" type="button" aria-expanded="${open}">${svg('g:' + n.group)}${head}${svg('chev', 'es-caret')}</button><div class="es-group-body">${kids}</div></div>`;
      }
      return headHtml + `<a href="${dash(n.href(eventObj))}" class="${cur === n.key ? 'es-active' : ''}">${svg(n.key)}${n.label}</a>`;
    }).join('');
    links.querySelectorAll('.es-group-head').forEach(h => h.addEventListener('click', () => {
      h.parentElement.classList.toggle('es-open');
      h.setAttribute('aria-expanded', String(h.parentElement.classList.contains('es-open')));
    }));
  }

  function setVisible(on) {
    bar.style.display = on ? '' : 'none';
    document.body.classList.toggle('evenshell-on', on);
  }
  async function boot() {
    try {
      const r = await fetch(DASH + '/me2', { credentials: 'include' });
      if (r.ok) me = await r.json();
    } catch (e) {}
    // No session -> no nav (the admin login page must not show Sign out).
    if (!me) { setVisible(false); return; }
    setVisible(true);
    if (eventId && !eventObj) {
      try {
        const cached = sessionStorage.getItem('es-ev-' + eventId);
        if (cached) eventObj = JSON.parse(cached);
        else {
          const r = await fetch(DASH + '/events', { credentials: 'include' });
          if (r.ok) {
            const all = await r.json();
            eventObj = (all || []).find(e => e.id === eventId) || null;
            if (eventObj) sessionStorage.setItem('es-ev-' + eventId, JSON.stringify({ id: eventObj.id, title: eventObj.title, slug: eventObj.slug, career_fair: !!eventObj.career_fair, admin_url: eventObj.admin_url }));
          }
        }
      } catch (e) {}
    }
    render();
    findOnArrival();
    if (eventObj) loadAssistant(eventObj.id, currentKey());
  }
  // The assistant panel (assistant-panel.js), loaded once a user and an event
  // are known. admin.html mounts it itself for the overview.
  function loadAssistant(id, key) {
    if (window.EvencloAssistant) return window.EvencloAssistant.mount(id, key);
    const sc = document.createElement('script');
    sc.src = '/assistant-panel.js';
    sc.onload = () => window.EvencloAssistant && window.EvencloAssistant.mount(id, key);
    document.head.appendChild(sc);
  }
  window.evencloLoadAssistant = loadAssistant;

  window.EvenShell = {
    // dashboard.html signs in without a reload; this is how the sidebar finds out.
    refresh() { boot(); },
    setEvent(ev) {
      if (!ev) return;
      eventObj = { id: ev.id, title: ev.title, slug: ev.slug, career_fair: !!ev.career_fair, admin_url: ev.admin_url };
      eventId = ev.id;
      sessionStorage.setItem('es-ev-' + ev.id, JSON.stringify(eventObj));
      // Called right after a successful in-page login (admin.html) — the
      // shell may have hidden itself for the logged-out state; re-boot it.
      if (!me) boot(); else render();
    },
  };

  window.addEventListener('hashchange', render);   // admin panel switches update the highlight

  if (document.body) { mount(); boot(); }
  else document.addEventListener('DOMContentLoaded', () => { mount(); boot(); });
})();
