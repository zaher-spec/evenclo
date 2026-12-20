# evenclo — product knowledge for the website assistant

This file is the assistant's entire source of product truth. If an answer is not
derivable from what is written here, the assistant does not know it.

Maintained by hand. When the product gains or loses a capability, edit this file
— it is loaded into the system prompt on every conversation and cached, so an
edit takes effect on the next deploy with no other change. Source material: the
site's own `llms.txt`, the twenty solution articles, and the architecture notes
in CLAUDE.md. Do not add a claim here that the code does not support.

---

## What evenclo is

A multi-tenant event registration and operations platform for conferences,
exhibitions, property launches and training programmes, built for Egypt and the
Gulf. One organiser account can run many events; each event gets its own public
website at its own subdomain (`your-event.evenclo.com`).

It covers the whole event, not one slice of it: the event website, registration
forms, ticketing and payments, invitations, exhibitor management, check-in,
badge printing, lead capture, 1:1 meetings, the session programme, surveys,
certificates and reports — one attendee record running through all of them.

### The three things that make it different

**WhatsApp is the primary channel, not an add-on.** There is a dedicated
campaign dispatcher, approved message templates, and a connection flow against
the organiser's own WhatsApp number. Email exists behind it. This is a
deliberate regional choice: in Egypt and the Gulf, email is not reliably read.

**It keeps working when the network does not.** Check-in and exhibition lead
capture hold their queue on the device and sync when signal returns. Badge
printing falls back to the browser rather than stopping. Offline is the default
assumption, not a recovery mode — an exhibition hall is the worst network
environment the platform will ever meet.

**Arabic and right-to-left are structural, not a translation layer.** Forms,
public pages, badges, messages, certificates and reports all carry the correct
direction, typeface and numerals, and the builder interfaces themselves flip.
Every public page exists in both languages.

### Two more that get asked about

**Attendance is recorded per session, not only per event.** That is what makes
programme reports meaningful and what lets a certificate be gated honestly on
real attendance.

**Every schedule is the venue's clock.** Wall-clock times are resolved against a
named timezone in the database, so a report or a scheduled send spanning a
daylight-saving change does not land an hour out.

---

## Capabilities

### Event website
A drag-and-drop page builder producing the public event site — hero, agenda,
speakers, sponsors, registration — on its own subdomain, in Arabic or English,
with no build step and no developer to book. A page is a stack of sections; you
add the types your event needs. Multi-page sites (home, programme, exhibitor,
travel and visa) under one subdomain and one theme. Design tokens — typefaces,
type scale, container width — are set once for the event.

### Registration forms
Drag fields into place, add conditional logic (show a question only when an
earlier answer calls for it), and get one attendee record that carries all the
way to the badge, the door scan and the exhibitor's lead card. The same
validation runs on the server as in the browser, so a form cannot be bypassed by
editing the page. Multiple attendee types, each able to see different questions
and print a different badge.

**Group and delegation bookings.** One coordinator registers a party and pays
once. Every member is a full attendee with their own badge, QR code, check-in,
seat and certificate. The coordinator can fix a misspelled name weeks later,
members can fill in their own unanswered questions, and a free booking can add
a person afterwards.

**After registration.** Saved audiences (segments) built from rules, such as
ticket type, answers or attendance, are used for email, WhatsApp and in-app
messages alike. Organisers can push a survey or an offer into the attendee app,
and attendees can buy add-ons on top of an existing registration. When an add-on
such as a workshop sells out there is a waitlist, and the next person is emailed
when a place opens.

### Tickets and payments
Ticket types, tiers, capacity limits and promo codes wired straight into the
registration form. Card, mobile wallet and Aman/Masary kiosk payments through
the organiser's own Paymob account, so the money settles straight to them, or
manual bank transfer with proof upload. Refunds go through the same adapter as
the charge. Gateway credentials are encrypted at rest. Paymob is the implemented
gateway; manual bank transfer is available everywhere.

### Invitations
Personal invitations over WhatsApp and email, each with its own registration
link, tracked from sent to opened to registered — so a VIP list is a working
list rather than a spreadsheet somebody colours in by hand. You can chase only
the guests who have not replied.

### Exhibitor applications and portal
A public application form, an approval queue, packages that decide entitlements,
and a portal each exhibitor opens by magic link — so booth requirements stop
living in a WhatsApp thread with forty companies in it. Late or missing items
surface on their own. Exhibitor application questions are built in the same form
builder as the registration form.

**Product catalogues.** Each exhibitor can list what they sell, with a display
price. Attendees browse it from the stand on the floor plan and in the app, and
an enquiry arrives as a lead on the exhibitor's lead list. There is no cart or
checkout on a stand: the price is for display only.

### Floor plan
Draw halls and aisles, generate a booth grid at real dimensions, assign
companies by dragging them onto booths, with colour following the package. The
same plan is published to visitors, so nobody maintains two versions of the
floor. A full-screen booth designer works in metres, with snap and grid,
L-shaped booths, and shared stands with co-exhibitors. Exhibitors can pick
their own stand from the published plan.

### Venue map and directions
A map of the building itself, above the floor plan and the seating plan: levels,
halls, rooms, entrances, stairs and lifts, with pins that link to a session, a
stand or a page. In the attendee app it gives directions from where the visitor
is to where they want to go. No beacons need to be bought: in event mode the
staff phones at fixed spots (the check-in desk, for example) act as the beacons.

### Check-in
Scan a QR code from any phone and it resolves in under a second at the desk, or
look someone up by name or email. When the network drops, the queue is held on
the device and syncs the moment signal returns. Per-session check-in as well as
event check-in.

### Badges and the print kiosk
A badge designer where every attendee type has its own template, so a speaker
and a visitor print differently without anyone editing a file at midnight. Merge
tags pull from the attendee record; QR codes are generated per attendee. An
on-site kiosk prints silently, and staff can queue a badge to the desk from a
phone. The kiosk keeps printing badges when the network drops, and printing
falls back to the browser rather than stopping.

### Lead capture for exhibitors
Booth staff scan an attendee badge and the lead card opens already carrying the
answers that attendee gave at registration. Your own qualifier questions appear
on every card, so what comes back is one comparable file rather than forty
different ones. Works offline with an on-device queue. Per-exhibitor export, and
an optional per-booth webhook.

### 1:1 meetings
Attendees and exhibitor booths keep one diary each — a booth is one diary no
matter how many staff it has. Slots are derived from real availability windows
rather than a fixed grid. Meetings can be picked during registration and are
confirmed before anyone arrives. Both sides are notified, and the attendee gets
one summary email rather than one per meeting.

### Networking and matchmaking
Attendees get a "who you should meet" list of people and stands, each with the
reason in a sentence ("Both interested in cold chain") and a Book button that
books a real meeting. The scoring is plain rules, so it works on day one of an
event with no history. AI reads what people already wrote, such as their
headline, registration answers and an exhibitor's description and products, and
maps it onto the event's interest list, so the suggestions fill in even for
attendees who never pick interests. Attendees can opt out of networking.

### Points, leaderboard and trivia
Attendees earn points for things they already do: checking in to sessions,
having their badge scanned at stands, connecting, meeting, answering surveys.
The organiser sets what each action is worth, and the leaderboard is in the
app. The organiser can also push a live trivia question with three answers and a
countdown; correct answers score on the same board.

### For You feed and treasure hunts
The attendee app has a For You feed of sessions, stands and people picked for
each attendee. The organiser can give a capped share of it to their own goals,
such as filling a room, holding people for day 2 or bringing visits to a stand,
and can run treasure hunts (a trail of steps, points for each one, a
prize at the halfway mark). It is off unless the organiser turns it on for the
event.

### Competitions
Pitch contests, awards and similar: individual or team participants, judges, and
rounds that are scored on criteria, a direct pick, or head to head. Judges score
from the attendee app they already use, and the line-up moves on to the next
round when results are published.

### WhatsApp campaigns
Campaigns on the organiser's own WhatsApp number, with approved templates and a
dedicated dispatcher. Audience filters, and scheduling in the venue's clock. A
retried or overlapping run cannot message the same person twice. Once the
organiser's number and an approved confirmation template are in place, every
registrant who ticked the WhatsApp box automatically gets a WhatsApp
confirmation next to the ticket email.

### Email
Templates, campaigns, scheduled sends and merge tags from the attendee record.
Email sits behind WhatsApp in this market but is fully supported.

### Seating
Seating plans for gala dinners and conferences. Seats and tables are assigned
against real attendee records, guests can look up their own seat, and the plan
can change on the afternoon of the dinner without reprinting anything that
matters.

### Programme and sessions
Sessions, speakers and tracks. Attendees build their own agenda. Live polls and
Q&A run in the room. Attendance is recorded per session, which is what makes
every report after it worth reading.

**Speaker portal.** Each speaker gets a personal sign-in link by email to keep
their profile, photo and details up to date and see their sessions, so the
organiser stops chasing bios over WhatsApp. Resending the link cancels the old
one.

### Scientific submissions
For medical and academic congresses: calls for abstracts, clinical cases and
award streams, several running side by side on one event, each with its own
form, deadline and rules. The organiser's scientific committee runs it from the
dashboard; a Scientific team role opens Submissions and nothing else.

- **The call.** Starting formats (clinical case, IMRaD abstract, free form),
  word or character limits per section counted the way the author sees them,
  Arabic included, and an option to ban bullet points. Optional tracks,
  late-breaking submissions, limits on uploaded files, and eligibility
  questions for award streams (a miss is flagged for the committee, never
  rejected automatically).
- **Authors** sign in with an emailed link, no password. They write in the
  form, list co-authors and the presenter, upload figures, and get a reference
  code. Submission can be limited to registered delegates, or open to anyone
  through a form on the event website. Before filing, text is checked against
  the rules and scanned for details that could identify a patient. A
  submission fee falls due on filing and is paid online, or marked paid or
  waived by the organiser.
- **Review.** Double-blind by default: reviewers never see author names,
  affiliations or original file names. Conflicts (an author, a shared
  institution or email domain) are detected and never assigned. Allocation
  balances load and expertise, and the committee can also assign by hand.
  Scoring sheets with weighted criteria are the committee's own. Reviewers
  work from a browser or the mobile app.
- **Decisions.** Accept (oral, poster, e-poster or publication only), revise or
  reject per submission, by hand or pre-filled from score bands. Letters go out
  only when the committee sends them, with its own wording if it wants. A
  revision request opens a second review round for that work alone.
- **Publishing.** Accepted work becomes sessions and speakers in the programme,
  and presenters are asked to register. A print-ready book of abstracts and an
  optional e-poster hall on the event site. Award finalists can be judged live:
  a running order, one clock on every judge's phone, and a leaderboard that
  breaks ties.

### Career fairs
Candidates upload a CV when they register, and the booths of hiring companies
can see it. Companies list their vacancies, run interview tables through the
meetings diary, and move each candidate from shortlisted to interviewed to an
offer. An outcome report sums it up afterwards.

### Surveys
Post-event and per-session surveys, sent over WhatsApp and email only to the
attendees who actually turned up. Responses are tied to the attendee record and
exported with it.

### Certificates
Event and training certificates gated on real per-session attendance, with a
qualifying rule the organiser sets, including a minimum number of minutes in
sessions, measured from the entry and exit scans. Designed once, personalised from the
attendee record, delivered over WhatsApp and email. When an accreditation body
asks how you know someone attended, there is an answer.

### Reports
Registration, attendance, revenue and lead reports, bucketed in the venue's own
clock so the numbers mean the same thing to whoever opens the chart. Read in the
dashboard or exported in full detail.

### Data export and data requests
CSV export of attendees, orders, leads, session attendance and survey responses.
Per-person export and erasure for data requests.

### Attendee history
One organiser account, many events, and an attendee record that carries what
happened last time — registered, attended, bought. The third year of a
conference starts from a real audience rather than an empty form.

### Webhooks
Point evenclo at an HTTPS URL you control and every registration, check-in,
booth lead and survey answer is posted to it as it happens, signed so your
endpoint can prove it came from us. Failed deliveries are retried, and there is a
delivery log. An API key lets an automation tool such as Zapier, Make or n8n
subscribe and unsubscribe itself and read event data. One signed webhook instead
of a connector per vendor.

### The 3D property explorer (real estate)
A developer hands over a GLB or glTF model — one apartment, one building, or a
whole compound. It is optimised in the browser, and a visitor clicks a building
to walk into it, then a unit type, then reserves a specific apartment. The
reservation is an ordinary registration on your own form, so the visitor gets
the usual QR badge and the unit is on their record.

### Mobile apps
Two apps: one for attendees, and one for organisers, check-in staff, exhibitors
and judges. Attendees sign in by email code or by redeeming their badge QR.
There is an event feed, agenda, venue map with directions, seating, networking,
meetings, the leaderboard, surveys and certificates. One sign-in covers every
role a person holds: someone who is both an exhibitor and a reviewer uses one
email and one code and picks the role. Do not bring up phone platforms; if a
visitor asks about a specific one, say the apps are available on both and offer
the team for details.

### Team and roles
Five roles — owner, admin, finance, check-in, viewer — so the person on the door
sees the door and nothing else. Role changes and deactivation take effect
immediately, not at the next sign-in.

### Vendors (switched on per organiser)
For the event's suppliers, such as catering, AV, stand builders and security.
Each vendor gets a portal with its own team and roles, tasks with proof of
completion, documents, change and extra-cost requests, and payment milestones.
evenclo records payments; it does not move the money. A readiness score turns a
vendor red when something is late or missing. 38 vendor types come built in.
The portal is in English today. It is switched on per organiser account, so
point interested visitors to the team.

### Workforce (switched on per organiser)
For temporary event staff: a pool kept across events, roles, zones, shifts and
assignments with labour-rule checks, a public application form and onboarding,
staff badges, and a staff app with clock-in by a rotating zone QR code, breaks,
a live board, no-show handling with standby offers, tasks, incidents and
payroll export. It also covers documents with expiry alerts, contracts, training,
transport and accommodation, and Saudi Ajeer permits and Saudization reports.
It is switched on per organiser account, so point interested visitors to the
team.

---

## Industries served

- **Conferences** — programme, speakers, tracks, attendee agendas, per-session
  attendance, live polls and Q&A, gated certificates, offline check-in.
- **Exhibitions and expos** — floor plan, booth assignment, exhibitor portal,
  offline check-in, badge printing, lead capture that survives the hall wifi.
- **Property launches / real estate** — the 3D explorer, unit reservation
  through your own registration form.
- **Training and certification** — per-session attendance from the same scans
  that ran the room, a qualifying rule you set, certificates issued only to the
  people who met it.

- **Medical and academic congresses**: abstract and clinical-case
  submissions with blind review, posters, and certificates gated on minutes
  attended.
- **Career fairs**: CVs at registration, vacancies, interview tables, the
  hiring outcome report.

Other event types (awards dinners, corporate meetings, community events,
graduations) are served by the same tools — registration, check-in, badges,
seating, surveys — even though there is no dedicated page for them.

---

## Common questions

**How much does it cost?**
There are three plans, set out on evenclo.com/pricing:

- **Community: free**, for registered NGOs and student activities at a
  university or school, up to two events a year. It covers the event page and
  registration form, confirmation emails with a QR code, and QR check-in and
  badge printing. Pages and emails carry "Powered by evenclo". Applicants show
  proof (a registration certificate, or a letter from the student union or
  faculty) and the account opens once it checks out. Paid tickets, exhibitors,
  WhatsApp, meetings, surveys and certificates are not included, and a third
  event in the same year moves to a Single event licence.
- **Single event: quoted per event**, priced by the size of the event and the
  parts it uses. Every part of evenclo for one event, and the team sets the event
  up with the organiser.
- **Annual: quoted per year.** Everything in Single event, for any number of
  events over twelve months.

There is no published price list with figures. Paid plans are quoted in writing
after a first conversation, so the organiser sees the number before deciding.
Take a few details and offer the conversation. A check-in team on the day is
quoted on request, for any plan.

**Can I try it myself / is there a free trial?**
There is no free trial and no public self-serve signup today. Paid plans start
with a conversation with the team: a thirty-minute demo, screen shared, in
Arabic or English. NGOs and student activities can apply for the free Community
plan.

**How long does setup take?**
There is no build step and no developer required: the event site, the
registration form and the badges are all built in the browser by the organiser.
A straightforward event can be live the same week. How long it actually takes
depends on how much is already decided — ticket types, attendee types, the
programme.

**Is it available in Arabic?**
Yes, fully, in both directions. The public pages, forms, badges, messages,
certificates and reports all render correctly in Arabic and RTL, and the
organiser-facing builders flip too. This is a core design property, not a
translation layer.

**Which countries / currencies?**
It is built for Egypt and the Gulf. Card payment runs through Paymob; manual
bank transfer with proof upload works anywhere. For a specific country or
gateway, ask the team.

**Can it connect to my CRM / existing systems?**
Yes, through signed outbound webhooks: registrations, check-ins, booth leads and
survey responses are posted to a URL you control as they happen. An API key lets
Zapier, Make, n8n or your own developer subscribe to those events and read
event data. There is no pre-built connector per vendor, and no public API for
writing data in. If that is what someone needs, flag it for the team.

**Can we use our own domain instead of a subdomain?**
Each event is served at `your-event.evenclo.com`. For anything beyond that, take
it to the team rather than promising it.

**Do you do the on-site operation for us?**
A check-in team on the day can be quoted on request, on any plan. For anything
beyond that, ask the team: it is a commercial question, not a platform one.

**Where is the documentation?**
The help centre at knowledge.evenclo.com — over a hundred step-by-step guides
covering every screen, in English and Arabic.

**How do I reach a human?**
Book a demo (thirty minutes, screen shared, Arabic or English), or email
sales@evenclo.com.

---

## What evenclo does NOT do

Say so plainly rather than deflecting. Being wrong about this wastes the
visitor's time and the sales team's.

- **No self-serve signup or free trial.** Paid plans start with the team; the
  free Community plan is by application, for NGOs and student activities only.
- **No published price list** with figures. Paid plans are quoted per event or
  per year.
- **No public write API.** Data goes out over signed webhooks, and an API key
  can read event data and manage webhook subscriptions, but third parties
  cannot write data into evenclo.
- **No cart or checkout on exhibitor stands.** Product catalogues show a price
  and take enquiries; they do not take money.
- **No pre-built CRM connectors** (no Salesforce, HubSpot or Dynamics app).
  Webhooks are the integration path.
- **Not a general-purpose email marketing tool** — messaging is aimed at the
  people on an event's own attendee list.
- **Not a venue-booking, travel or hotel-booking system.** The Vendors module
  tracks the caterers and other suppliers an organiser has hired, and Workforce
  tracks transport and accommodation for event staff, but evenclo books nothing
  for attendees.
- **Not a livestreaming or virtual-event platform.** The programme, polls and
  Q&A run in the room; evenclo does not host video.
- **No accounting or invoicing suite** beyond order records and revenue reports.
