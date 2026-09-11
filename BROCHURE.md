# evenclo — service brochure

Source of truth: `FEATURES.md` (code-verified, 2026-08-16) and `chat-kb.md`.
Content file for design — no styling here, no invented customers, no invented numbers.

**One platform, one attendee record.** A person registers once, and that same record
prints their badge, opens the door scanner, fills the exhibitor's lead card, books
their meetings, seats them at dinner, earns their certificate and appears in the
report. Everything below is a face of that one record, not a separate product.

Built for Egypt and the Gulf: WhatsApp first, Arabic and right-to-left as structure
rather than translation, and an assumption that the hall wifi will fail.

**Status key** — every service is marked:
`● Available` · `◐ Built, not yet enabled on production` · `○ Parked`
Nothing marked ◐ or ○ may be promised in a demo without checking first.

---

## 1 · The event's public presence

### Event website builder ● Available
A drag-and-drop builder that produces the event's public site on its own subdomain
(`your-event.evenclo.com`), in Arabic or English, with no build step and no developer
to book. A page is a stack of sections — hero, agenda, speakers, sponsors, tickets,
registration — and you add the types your event needs. Multi-page sites (home,
programme, exhibitors, travel and visa) live under one subdomain and one theme.
Typefaces, type scale and container width are set once for the event and every page
inherits them. Six starting templates.

**Use case** — A trade show announces dates in January and needs a live site that
week, then keeps editing it until the doors open: adding speakers as they confirm,
swapping the hero when the programme is set, publishing an Arabic mirror. No agency,
no ticket in a developer's queue.

### Bilingual Arabic / English, RTL throughout ● Available
Public pages, forms, badges, messages, certificates and reports all carry the correct
direction, typeface and numerals — and the organiser-facing builders flip too. This is
a structural property of the rendering, not a translation layer bolted over a
left-to-right product.

**Use case** — A government-backed conference must publish in Arabic for its
ministry audience and English for its international exhibitors. Both are the same
event, the same forms and the same attendee list — not two sites that drift apart.

### Knowledge base pages ● Available
Publish help and information pages under the event's own site — travel, visa, venue
instructions, FAQ — from the same builder.

**Use case** — The 40 questions the organiser's inbox gets every week become one page
they link to in every WhatsApp reply.

---

## 2 · Registration, tickets and money

### Registration form builder ● Available
Drag fields into place; add conditional logic so a question appears only when an
earlier answer calls for it. Multiple attendee types, each seeing different questions
and printing a different badge. The same validation runs on the server as in the
browser, so the form cannot be bypassed by editing the page. One field type covers
the whole chain — how it renders, how it validates, how it reads back.

**Use case** — A medical congress registers doctors, nurses, industry delegates and
press on one form. The doctor is asked for a syndicate number; the press are asked
for an outlet; nobody sees a question that does not apply to them; each type prints a
different badge.

### Tickets, tiers and promo codes ● Available
Ticket types with capacity limits, early-bird tiers and promo codes wired directly
into the registration form. Capacity is enforced at the moment of purchase, not
reconciled afterwards. Invoice numbers come from the event's own sequence.

**Use case** — Early bird closes at 200 seats. The 201st buyer sees standard price,
automatically, at 2am, without anyone watching a counter.

### Payments ● Available
Card payment through Paymob, and manual bank transfer with proof upload as a
first-class path rather than a fallback — because that is how most Egyptian
organisations actually get paid. Gateway credentials are encrypted at rest. Refunds
go through the same adapter as the charge.

**Use case** — A corporate delegation of 30 pays by one bank transfer and uploads the
receipt; a walk-in pays by card. Both end up as settled orders in the same revenue
report.

### Sale at the door ● Available
A ticket sold across the registration desk — cash, card terminal or transfer —
recorded as the same kind of order as a website sale. The registrant is created, the
order settled, the invoice numbered from the event's sequence, the promo redemption
counted. A registrant already marked paid cannot be charged twice by a desk pressing
the button on a moving queue.

**Use case** — Walk-ins on day one. The desk sells, prints the badge and moves the
queue, and the day's takings appear in the same revenue report as the online sales
rather than in a notebook.

### Invitations ● Available
Personal invitations over WhatsApp and email, each with its own registration link,
tracked from sent → opened → registered. Chase only the guests who have not replied.

**Use case** — A VIP list of 300 ministers, sponsors and press stops being a
spreadsheet somebody colours in by hand. Two weeks out, the organiser messages only
the 74 who have not responded.

### Data export and data requests ● Available
CSV export of attendees, orders, leads, session attendance and survey responses;
per-person export and erasure for data requests.

**Use case** — The client asks for the full delegate file the morning after. It is a
download, not a support ticket.

---

## 3 · On-site operations

### QR check-in ● Available
Scan an attendee's QR from any phone and it resolves at the desk in under a second,
or look them up by name or email. When the network drops the queue is held on the
device and syncs the moment signal returns. Per-session check-in as well as event
check-in, with capacity enforcement on the room.

**Use case** — 1,400 people arriving in forty minutes at a venue whose wifi is
already saturated. Six phones on the door keep scanning; nothing is lost; the count
in the dashboard is right by the time the keynote starts.

### Badge designer, kiosk and print queue ● Available
Every attendee type has its own badge template, so a speaker and a visitor print
differently without anyone editing a file at midnight. Merge tags pull from the
attendee record; QR codes are generated per attendee. An on-site kiosk prints
silently; staff can queue a badge to the desk from a phone; two desks never print the
same badge twice. A lost badge is reissued with a new QR — the old one stops matching
anything.

**Use case** — A delegate loses their badge at lunch on day two. The desk reissues in
seconds, and the lost badge cannot be used by whoever picked it up.

### Seating plans ● Available
Rooms, tables and rows drawn over the venue's own floor drawing. Seats are assigned
against real attendee records; guests look up their own seat from their link; the
plan can change on the afternoon of the dinner. Row letters can restart their
numbering, so a hall with two "Row S" is not a naming conflict. A plan file — a PDF
or an image from the venue — can be read and proposed as rows to place, which the
organiser reviews before anything is saved.

**Use case** — A gala dinner for 600 with a seating politics problem that is still
being negotiated at 4pm. The plan is changed on a laptop, and every guest's lookup
link shows the new answer immediately.

### Certificates ● Available
Certificates gated on real per-session attendance against a qualifying rule the
organiser sets. Designed once, personalised from the attendee record, delivered over
WhatsApp and email.

**Use case** — A CME-accredited training programme where the accreditation body asks
how the organiser knows someone attended. The answer is the scans that ran the room.

---

## 4 · Programme, speakers and the room

### Sessions, speakers, tracks and agendas ● Available
The full programme — sessions, speakers, tracks, rooms — published to the site and
the app, with attendees building their own agenda. Attendance is recorded per
session, which is what makes every report after it worth reading.

**Use case** — A three-day conference with five parallel tracks. The organiser learns
which sessions filled, which emptied, and who actually sat in the room — not just who
bought a pass.

### Live polls, Q&A and the presenter console ● Available
Polls and audience Q&A run in the room, with upvoting and moderation. A presenter
console drives the session from the stage.

**Use case** — A panel takes questions from 300 phones instead of two roaming
microphones, and the chair sees the upvoted ones first with the abusive ones already
held back.

### Speaker portal ● Available
Each speaker opens their own portal from one emailed link — no password, no code.
They read their schedule, fix their own profile and photo, upload their slides
(which land where the public agenda and the app already read from), file a note
asking the organiser to correct a session, and afterwards read how it went: the Q&A
the room saw, the polls and the feedback scores.

**Use case** — 60 speakers, each of whom would otherwise send a bio and a headshot by
WhatsApp to one overloaded coordinator. Sessions stay read-only to the speaker, so
nobody moves their own talk and breaks the printed programme.

### Surveys and session feedback ● Available
Post-event and per-session surveys, sent over WhatsApp and email only to the
attendees who actually turned up. Responses are tied to the attendee record and
exported with it.

**Use case** — Sponsor renewal season. The organiser can show what the room thought
of each session, from the people who were in it.

---

## 5 · Exhibitors and sponsors

### Exhibitor applications, packages and approval ● Available
A public application form, an approval queue, and packages that decide what each
exhibitor is entitled to. Application questions are built in the same form builder as
the registration form.

**Use case** — 120 companies apply for 80 booths. Applications, approvals and what
each package includes stop living in an inbox.

### Exhibitor portal ● Available
Each exhibitor opens their own portal by magic link and finds their booth, their
package entitlements, their deadlines and their staff. Late or missing items surface
on their own.

**Use case** — The organiser stops running a WhatsApp group with forty companies in
it, chasing logos, insurance certificates and stand designs one message at a time.

### Floor plan, 2D and 3D ● Available
Draw halls and aisles, generate a booth grid at real dimensions, assign companies by
dragging them onto booths, with colour following the package. The same plan is
published to visitors — including a 3D view — so nobody maintains two versions of the
floor.

**Use case** — A visitor on the app finds the stand they came for and walks to it;
the sales team sells the remaining booths off the same map they are looking at.

### Lead capture for exhibitors ● Available
Booth staff scan an attendee badge and the lead card opens already carrying the
answers that attendee gave at registration. The organiser's own qualifier questions
appear on every card, so what comes back is one comparable file rather than forty
different ones. Works offline with an on-device queue. Per-exhibitor export and an
optional per-booth webhook into their own CRM.

**Use case** — A booth scans 190 badges over three days on a hall network that keeps
dropping. Nothing is lost, and the exhibitor leaves with a file their sales team can
actually work — job title, interest, budget question answered — not a list of names.

### Exhibitor product catalogue and enquiries ● Available
An exhibitor lists what they sell, with prices for display, on their stand's panel
and in the app directory. An attendee's enquiry becomes a lead in that booth's
existing lead list — not a second inbox.

**Use case** — A visitor who cannot get to the stand before it closes asks about a
specific product; the booth gets it as a qualified lead with the person's
registration details already attached.

> **Not yet:** money does not move on a product sale in the live product. Position
> this as a lead-generation catalogue, never a marketplace.

### Booth ROI reports ● Available
Every stand gets its own numbers — leads, enquiries, meetings, booth visits — and
cost per lead calculated against what the exhibitor actually paid, not the rate card.
The organiser reads all stands as one sortable table.

**Use case** — The renewal conversation. The organiser knows before the invoice goes
out which booths had a bad show, and the exhibitor sees their own numbers during the
event, while there is still time to do something about it.

### Sponsors ● Available
Sponsor tiers, logos and placement across the site and the app.

**Use case** — Delivering the visibility that was sold, without a designer editing
pages every time a sponsor is added.

---

## 6 · Networking and meetings

### 1:1 meetings ● Available
Attendees and exhibitor booths each keep one diary — a booth is one diary no matter
how many staff it has. Slots are derived from real availability windows rather than a
fixed grid, so a booth that is only free on Tuesday afternoon only offers Tuesday
afternoon. Meetings can be picked during registration and are confirmed before anyone
arrives; the attendee gets one summary email rather than one per meeting. Organisers
can bulk-schedule a hosted-buyer programme, and every rule the self-service booking
follows still applies.

**Use case** — A hosted-buyer programme where 40 buyers each owe 8 meetings. The
organiser schedules the grid, both sides are notified, and the day runs off a
timetable instead of a runner with a clipboard.

### Delegate directory, connections and chat ● Available
An opt-in directory of who else is at the event, connection requests, and a chat
thread that exists only once a connection is accepted. Two separate consents: "do not
book me" and "do not list me at all" are different decisions. Off by default —
publishing a delegate list is something an organiser turns on knowingly.

**Use case** — A delegate finds the three people from their sector who are in the
room today and asks for a coffee, without either of them handing out a phone number.

### Matchmaking ● Available
Recommendations built on the organiser's own shared vocabulary of interests, not free
text. Every suggestion explains itself in a sentence — *Both interested in cold
chain* — and anything that cannot be explained is never suggested. Weights are
adjustable per event. It works on day one with no history to learn from, and every
recommendation ends in the Book button that already books.

**Use case** — A 2,000-delegate trade show where the value is who you met. Delegates
get a short, justified list instead of a directory in a different order.

### AI interest tagging ● Available
The organiser presses a button and the free text people already gave — headlines,
registration answers, an exhibitor's description and product list — is read and
mapped onto that same interest vocabulary. Guessed interests are labelled as guesses
(*Likely interested in X*, never *Both interested in X*), scored lower, and replaced
the moment the person picks for themselves. It fills in the profiles nobody opened,
which is why matchmaking has anything to work with at all.

**Use case** — 80% of delegates never open the interests picker. Without this, most
of the room is unmatched — not badly matched, but absent from matching entirely.

### Leaderboard and gamification ● Available
Points for the things attendees already do — attending a session, visiting a stand,
making a connection, answering a survey — with the organiser setting what each is
worth and which sessions count for more. Ties share a place. Off by default, its own
switch.

**Use case** — Driving footfall to the quiet end of the hall on day two, and giving
sponsors something to attach a prize to.

---

## 7 · Scientific submissions (medical and academic congresses) ◐

Built and tested; **not yet enabled on production**. Confirm before demonstrating.

### Calls for abstracts, cases and awards ◐
One engine running any number of parallel calls — abstracts, challenging cases, a
junior award, a named prize, a technicians' call — each with its own form, rubric and
deadline. Section presets (ESC/EHRA, ICOM/CardioAlex, IMRaD) ship as starting points
a committee edits. Per-field character caps that count correctly in Arabic, and
prose-only enforcement where the society's rules demand it.

**Use case** — A cardiology congress that runs five streams at once and currently
does it in email and a shared drive.

### Blinded peer review ◐
Author identity is removed at the level of the database query, not hidden in the
interface — a reviewer's screen cannot leak what the reviewer's data never contained.
Per-field blinding, consent and ethics documents kept out of the review file, and
even original filenames withheld (a real one is routinely
`author-hospital-case3.jpg`).

**Use case** — A double-blind call where the committee's credibility depends on the
blinding actually holding.

### Scoring, allocation and decisions ◐
Reviewer allocation that refuses rather than compromises on a conflict of interest,
and reports what it could not fill and why. Per-reviewer normalisation so a hard
marker does not sink a paper. Blank criteria are dropped, never scored zero. Prize
ranking breaks ties, because five prizes means five envelopes. Deciding and notifying
are separate steps, so nobody emails four hundred authors by mis-click.

**Use case** — A prize worth EGP 10,000 where every number has to be reproducible by
hand if a losing author asks.

### De-identification scanner ◐
Scans submissions for hospital names, facility words, brand drug names and other
identifiers, in Arabic and English, and reports them to the author. Advisory by
default — a false positive that blocks a cardiologist at 2am on deadline night costs
more than an identifier the committee would have caught.

**Use case** — Cutting the desk-rejection rate on the most common reason abstracts
get bounced.

### Live judging ◐
Judges score presentations from their phones on a server-side clock, so every phone
in the room shows the same countdown. Scores are written on the device first and
replayed safely if the wifi drops. Live scores are hidden from judges unless the
chair opts in.

**Use case** — A case competition final where the third judge must not anchor on what
the first two gave.

### The programme bridge ◐
The step every other platform stops short of. An accepted-and-notified submission
becomes a session, a speaker record, an invitation to register as a Presenter, and a
registration clock — automatically, repeatably, and only for authors who have been
told. Sessions are created hidden until the running order is real.

**Use case** — The two weeks an organiser normally loses between "accepted" and a
presenter standing in a room with a badge.

### Book of abstracts and e-poster gallery ◐
The accepted body of work as one document that is simultaneously print-ready and a
web gallery, plus a browsable e-poster hall filtered to what the authors have been
notified about. Nothing is published before its author has been told.

**Use case** — The PDF the society posts after the congress, and the poster wall
delegates browse during it, from the same data.

---

## 8 · Communications

### WhatsApp campaigns ● Available
Campaigns sent from the organiser's own WhatsApp number, with approved templates, a
dedicated dispatcher, audience filters and scheduling in the venue's clock. A retried
or overlapping run cannot message the same person twice.

**Use case** — A reminder the night before that people actually read. This is the
channel in this region; email sits behind it.

### Email templates and scheduled sends ● Available
Templates, campaigns, scheduled sends and merge tags from the attendee record.

**Use case** — The confirmation, the joining instructions, the certificate — sent on
a schedule, in the venue's clock, without anyone awake at 6am.

### Announcements to the apps ● Available
One broadcast everybody in the app reads, with the audience set to all, attendees
only or exhibitors only. Creating it sends it — no scheduling, no per-recipient
state.

**Use case** — "Hall 2 opens at 10:30, not 10:00." One message, on every phone in the
building, in thirty seconds.

---

## 9 · Mobile apps ● Available (Android)

Two Android apps. **No iOS app** — never imply otherwise.

### Attendee app ● Available
Sign in by email code or by redeeming the badge QR. Event feed, agenda and personal
schedule, seating, surveys, certificates, meetings, the delegate directory, chat and
the leaderboard. Speakers get their own screens inside this same app rather than a
separate download.

**Use case** — The delegate who would otherwise be carrying a paper programme and
asking the desk where room 3 is.

### Organiser, check-in, exhibitor and reviewer app ● Available
One app, four doors. Check-in staff scan the door. Exhibitors scan leads and read
their booth's numbers. Organisers run announcements, tickets, invitations, WhatsApp,
seating, reports, the running order, the floor table, matchmaking coverage and the
leaderboard — and sell a ticket at the door, reissue a lost badge or queue a badge to
the print desk from their phone. Judges score from it.

**Use case** — The organiser walking the floor on day two, doing from their phone
what would otherwise mean walking back to a laptop in the office.

---

## 10 · Integrations, reporting and administration

### Reports ● Available
Registration, attendance, revenue and lead reports, bucketed in the venue's own clock
so the numbers mean the same thing to whoever opens the chart. Read in the dashboard
or exported in full.

**Use case** — The post-event report to the client or the board, built from what
happened rather than from three exports pasted together.

### Signed outbound webhooks ● Available
Point evenclo at an HTTPS URL you control and every registration, check-in, booth
lead, survey answer and exhibitor confirmation is posted to it as it happens, signed
so your endpoint can prove it came from us.

**Use case** — A large organiser whose CRM is the system of record. Registrations
land there as they happen instead of by weekly CSV.

### Machine API and Zapier / Make ● Available
API keys per organiser account, with subscribe/unsubscribe endpoints shaped for
automation tools — so a Zap connects itself and a revoked key disconnects its
integrations with it. Sample payloads are provided so a mapping built against the
test keeps working against the real thing.

**Use case** — Connecting to whatever the client already runs, without waiting for a
purpose-built connector to be written for their vendor.

> **Note:** there are no named CRM connectors (no Salesforce, HubSpot or Dynamics
> app). "Connects via Zapier and signed webhooks" is the accurate claim.

### Team and roles ● Available
Five roles — owner, admin, finance, check-in, viewer — so the person on the door sees
the door and nothing else. Role changes and deactivation take effect immediately, not
at the next sign-in.

**Use case** — Fifteen temporary staff hired for three days. They get the door and
nothing else, and their access ends when the event does.

### Multi-event workspace and attendee history ● Available
One organiser account runs many events, and the attendee record carries what happened
last time — registered, attended, bought.

**Use case** — The third edition of an annual show starts from a real audience rather
than an empty form.

### Venue-clock scheduling ● Available
Every schedule, every scheduled send and every report bucket is resolved against the
event's own named timezone in the database — so nothing lands an hour out across a
daylight-saving change, and a chart means the same thing to the organiser in Cairo
and the client in London.

**Use case** — Invisible when it works. Expensive on the one morning it does not.

---

## 11 · Vertical: real estate

### 3D property explorer ● Available
A developer hands over a GLB or glTF model — one apartment, one building or a whole
compound — and it is optimised in the browser, no pipeline and no waiting. A visitor
clicks a building to walk into it, then a unit type, then reserves a specific
apartment. Camera shots are captured by orbiting to the view and pressing a button.
One "Type A" model is linked from six towers rather than copied into each.

**Use case** — A property launch weekend where the alternative is a printed
masterplan and a salesperson with an iPad.

### Reserve → register ● Available
Reserving a unit is an ordinary registration on the developer's own form, prefilled
with the unit. The visitor gets the usual QR badge, and the unit is on their record
and in the sales team's export.

**Use case** — The launch event and the sales pipeline are the same list, not two.

---

## For the designer

- The status marks (● ◐ ○) are editorial, not decorative — ◐ and ○ items must stay
  visually distinguishable from ● in any layout, and the closing "Currently
  unavailable" table must survive the design pass intact.
- Every "Use case" line is the payload of its section. If a layout has to compress,
  compress the description, never the use case.
- Sections 1–10 are horizontal (any event). Section 7 is a medical/academic vertical
  and section 11 a real-estate one — they can be pulled out as separate leaflets.
- No customer names, no logos, no testimonials, no statistics anywhere in this
  document. Do not add placeholders for them; there are none to fill.
