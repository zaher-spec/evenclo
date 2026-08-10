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

### Tickets and payments
Ticket types, tiers, capacity limits and promo codes wired straight into the
registration form. Card payment or manual bank transfer with proof upload.
Refunds go through the same adapter as the charge. Gateway credentials are
encrypted at rest. Paymob is the implemented card gateway; manual bank transfer
is available everywhere.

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

### Floor plan
Draw halls and aisles, generate a booth grid at real dimensions, assign
companies by dragging them onto booths, with colour following the package. The
same plan is published to visitors, so nobody maintains two versions of the
floor.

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
phone. Printing falls back to the browser rather than stopping.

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

### WhatsApp campaigns
Campaigns on the organiser's own WhatsApp number, with approved templates and a
dedicated dispatcher. Audience filters, and scheduling in the venue's clock. A
retried or overlapping run cannot message the same person twice.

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

### Surveys
Post-event and per-session surveys, sent over WhatsApp and email only to the
attendees who actually turned up. Responses are tied to the attendee record and
exported with it.

### Certificates
Event and training certificates gated on real per-session attendance, with a
qualifying rule the organiser sets. Designed once, personalised from the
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
endpoint can prove it came from us. One signed webhook instead of a connector
per vendor.

### The 3D property explorer (real estate)
A developer hands over a GLB or glTF model — one apartment, one building, or a
whole compound. It is optimised in the browser, and a visitor clicks a building
to walk into it, then a unit type, then reserves a specific apartment. The
reservation is an ordinary registration on your own form, so the visitor gets
the usual QR badge and the unit is on their record.

### Mobile apps
Two Android apps: one for attendees, and one for organisers, check-in staff and
exhibitors. Attendees sign in by email code or by redeeming their badge QR.
There is an event feed, agenda, seating, surveys, certificates and meetings.
**iOS is not currently available.** Do not promise an iPhone app.

### Team and roles
Five roles — owner, admin, finance, check-in, viewer — so the person on the door
sees the door and nothing else. Role changes and deactivation take effect
immediately, not at the next sign-in.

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

Other event types (awards dinners, corporate meetings, community events,
graduations) are served by the same tools — registration, check-in, badges,
seating, surveys — even though there is no dedicated page for them.

---

## Common questions

**How much does it cost?**
Pricing depends on the event: how many attendees, which parts of the platform
are in use, and whether it is a single event or a year of them. There is no
published price list. The honest answer is to take a few details and have the
team come back with a real number — that is what the demo is for.

**Can I try it myself / is there a free trial?**
There is no public self-serve signup today. Getting started goes through the
team — a thirty-minute demo, screen shared, in Arabic or English.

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
survey responses are posted to a URL you control as they happen. There is no
pre-built connector per vendor, and no public inbound REST API for writing data
in — if that is what someone needs, flag it for the team.

**Can we use our own domain instead of a subdomain?**
Each event is served at `your-event.evenclo.com`. For anything beyond that, take
it to the team rather than promising it.

**Do you do the on-site operation for us?**
Ask the team — that is a commercial question, not a platform one.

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

- **No iOS app.** The mobile apps are Android only right now.
- **No self-serve signup or free trial.** Getting started goes through the team.
- **No published price list.**
- **No inbound public REST API** for writing data into evenclo. Data goes out
  over signed webhooks; there is no documented write API for third parties.
- **No pre-built CRM connectors** (no Salesforce, HubSpot or Dynamics app).
  Webhooks are the integration path.
- **Not a general-purpose email marketing tool** — messaging is aimed at the
  people on an event's own attendee list.
- **Not a venue-booking, catering, travel or accommodation system.**
- **Not a livestreaming or virtual-event platform.** The programme, polls and
  Q&A run in the room; evenclo does not host video.
- **No accounting or invoicing suite** beyond order records and revenue reports.
