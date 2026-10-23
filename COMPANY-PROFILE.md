# evenclo company profile

Source of truth: `docs/strategy/FEATURE_DELTA_2026-10-23.md` (code-verified changes
from v3.18.0 to v3.28.0), `FEATURES.md` and `BROCHURE.md`, `CLAUDE.md`,
`SECURITY-NOTES.md`, `cloudbuild.yaml`, and the tagged releases through v3.28.0
(23 October 2026). Content file only, no styling. The designed version is
`docs/company-profile/profile.html`, rendered to PDF by
`node docs/company-profile/build.mjs`.

**Audience.** This is neither the brochure nor the deck. The brochure says what the
platform does and the deck says why to buy it. This document is for a procurement
officer, a tender committee or a client's legal team deciding whether they can
contract with us. It is attached to an RFP and read at a desk.

**Two rules, as in the other two documents.** No customer names, logos, testimonials
or statistics appear anywhere. None are approved for use, and in this document an
invented one cannot be taken back. Every placeholder is marked
`[TO BE COMPLETED — …]` and must be filled with a verified fact, or its section
removed, before the profile goes to anyone. A placeholder that reaches a buyer does
more harm than a missing section.

**What counts as a capability here.** Only features in a tagged release (v3.28.0 or
earlier). Work in development appears once, in section 11, labelled as such.

---

## 1 · The company

> `[TO BE COMPLETED — legal entity details not supplied]`
>
> | Field | Value |
> |---|---|
> | Registered legal name | `[TO BE COMPLETED]` |
> | Trading name | evenclo |
> | Legal form | `[TO BE COMPLETED — e.g. LLC / sole establishment]` |
> | Commercial register no. | `[TO BE COMPLETED]` |
> | Tax card / TIN | `[TO BE COMPLETED]` |
> | Date of incorporation | `[TO BE COMPLETED]` |
> | Registered address | `[TO BE COMPLETED]` |
> | Country of operation | `[TO BE COMPLETED]` |
> | Bank details | `[TO BE COMPLETED — supplied on award, not in a circulated profile]` |
> | Contact | sales@evenclo.com |
> | Website | evenclo.com |
> | Knowledge base | knowledge.evenclo.com |

> **Designer:** this table is page one, and procurement turns to it first. If the
> entity details are not available yet, the profile cannot go to a tender. That is a
> company problem to solve, so do not solve it in the layout by moving the table to
> the back.

---

## 2 · What we do

evenclo is an event registration and management platform for organisers in Egypt and
the Gulf. Each person has one attendee record. They register once, and that record
prints their badge, opens the door scanner, fills the exhibitor's lead card, books
their meetings, seats them at dinner, carries their job application or abstract,
earns their certificate and appears in the report.

The platform covers the whole event: the public website and registration form,
ticketing and payment, check-in and badge printing, the programme and speakers,
scientific submissions and review, exhibitors and sponsors, attendee networking and
the attendee app, messages over WhatsApp and email, and the reports afterwards. The
organiser's own team runs it in the browser. Nothing needs a developer.

We built it for this region. WhatsApp is the main channel. Arabic and right-to-left
are part of how every page is drawn. Bank transfer is a normal way to pay and is
reconciled like a card payment. And we assume the hall wifi will fail.

---

## 3 · The platform at a glance

Full descriptions are in the service brochure. Status marks:
`●` in a release and ready to use · `◐` in a release, needs a key or setup by us
before it works · `○` parked

| Area | Includes | Status |
|---|---|---|
| Public presence | Event website builder on the event's own subdomain, multi-page sites, six templates, Arabic and English with right-to-left throughout, knowledge-base pages | ● |
| Registration and money | Form builder with conditional logic, multiple attendee types, tickets, tiers, promo codes, online card payment, bank transfer, sale at the door, group and delegation registration with a coordinator's screen, invitations, CSV export, per-person data requests | ● |
| On-site operations | QR check-in, badge designer, badge kiosk and print queue, seating plans, certificates | ● |
| Programme | Sessions, speakers, tracks, agendas, live polls and Q&A, presenter console, speaker portal, surveys and session feedback | ● |
| Scientific submissions | Calls for abstracts, clinical cases and case competitions; double-blind review; reviewer allocation with conflict checks; judging on a phone that keeps working offline; submission fees; book of abstracts; e-poster hall; accepted work moves into the programme with presenter registration | `[TO BE COMPLETED — confirm migrations 066 to 076 are applied on production, then ●]` |
| Exhibitors and sponsors | Applications, packages and approval, exhibitor portal, 2D and 3D floor plan with corner, curve and island stand shapes, lead capture, product catalogue with enquiries, booth checkout into the exhibitor's own gateway, booth ROI reports, sponsors | ● |
| Engagement | Leaderboard, rewards store (Earn and Swap), trivia, treasure hunts, delegation team leaderboard, personal bonus points (off until the organiser sets a rate), photo wall, activity queues at stands | ● |
| Attendee steering | Organiser goals served through the attendee app's For You feed and up to two pushes a day, measured against a group never steered. Off for every event until the organiser switches it on. See the note below | ● feed · ◐ pushes need push notifications configured |
| Networking | 1:1 meetings (with interview tables at multi-table stands), sessions protected from meeting bookings, delegate directory, connections and chat, rules-based matchmaking | ● |
| AI assistance | Interest tagging and ranking for matchmaking, reading a seating plan from a PNG or PDF, drafting a starter category list | ◐ needs the AI service key; ranking is off by default |
| Venue | Measured venue maps (Venue Maps 2.0) with routing on the phone that works offline, "you are here" from sign QRs and existing scans, floor plan, seating plan | ● |
| Career fairs | CV upload on registration, employer jobs and careers pages, applications, interview tables, hiring stages, outcome report | ● |
| Communications | WhatsApp campaigns, email templates and scheduled sends, app announcements | ● |
| Share cards | "I'm attending" posts to LinkedIn and X with the attendee's own name and photo | ◐ needs the LinkedIn and X app keys |
| Mobile apps | Attendee app, with a home screen and bottom bar the organiser lays out; staff app for organisers, check-in staff, exhibitors, reviewers and judges | ● |
| Integrations and administration | Reports, signed outbound webhooks, machine API for Zapier and Make, six-role team access, two-factor sign-in, multi-event workspace with attendee history, scheduling in the venue's own time zone | ● |
| Single sign-on | SAML and OIDC through the organisation's own identity provider | ◐ set up by us per organisation |
| Real estate | 3D property explorer; reserving a unit is a registration | ● |

> **Designer:** ◐ must look different from ● in print as well as on screen. Nothing
> marked ◐ may be demonstrated or promised without checking first.

**Note on attendee steering.** The organiser sets goals, such as filling a session,
keeping people for day two or sending visitors to a stand. A capped share of each
attendee's feed, and at most two pushes a day, then serve those goals. The feed only
ever chooses among sessions, stands and people the platform already recommends to
that attendee, and it never steers a room past its target fill. Steered cards carry
no "steered" label, no countdowns and no invented counts. A line such as "N people
saved this" appears only when at least ten real people of the viewer's own type did
so. One in ten attendees, grouped by delegation, is never steered, and every claim of
effect is measured against that group.

Steering has not yet run at a live event. We quote no results for it, and any figure
from our simulations is provisional. Three points a buyer's legal team should hear
from us:

- Some lines say where a named person is ("At stand C14 now"). They are shown only to
  that person's connections and to people the platform recommends to them, and only
  while the person's activity setting is on. It is on by default, and each attendee
  can turn it off in the app's profile. Anyone hidden from the directory never
  appears.
- The organiser can mark people as high value, such as a keynote speaker. A viewer
  sees a line about them only when that person is relevant to the viewer. The person
  is not asked; their directory and activity settings still apply.
- An exhibitor package can include paid placement in the feed, served only after the
  organiser's own goals and only to attendees the stand is already relevant to. A
  "Featured" label for paid placement exists and is off by default.
  `[TO BE COMPLETED — owner decision: whether paid placement is labelled]`

---

## 4 · Why this platform in this market

These five properties are built into how the platform works. They are what a buyer
is really choosing when the alternative is an international platform or a custom
build.

**WhatsApp is the main channel.** Campaigns go to segments of the attendee list, with
message templates, delivery tracking and opt-in consent recorded per person. Email
is there and works.

**Arabic is built in.** Public pages, forms, badges, messages, certificates and
reports use the right direction, typeface and numerals, and the organiser's builders
flip too. Character counts and validation handle Arabic correctly, so a 2,000
character limit means the same thing to an author and to the system. A bilingual
event is one event with one attendee list.

**The door keeps working when the network drops.** Check-in, exhibitor lead capture
and judges' scores queue on the device and sync when the connection returns. Badge
printing falls back to a second print path. Directions on the venue map are worked
out on the phone. Features that are live by nature, such as pushes and chat, still
need a connection.

**Local money, reconciled.** Cards go through a regional gateway, and bank transfer
is a normal path with its own reconciliation, because many exhibitors and sponsors
in this market pay that way. A cash, card or transfer sale at the desk settles into
the same order record as a sale made online at midnight.

**On-site is included.** Check-in, badges, badge printing and exhibitor lead capture
are part of the platform, with no separate services line. Ask a comparable quote
what it included.

---

## 5 · Who it is built for

- **Exhibitions and trade shows.** Exhibitor applications, packages, floor plan, lead
  capture and booth ROI reports. Exhibitors get their own portal and their own app.
- **Conferences and corporate events.** Programme, speakers, sessions, badges,
  certificates, delegate networking and reports after the event.
- **Medical and scientific congresses.** Abstract and clinical case calls, blinded
  review, judging in the room, the book of abstracts, e-posters, and presenters who
  arrive on the programme with a badge.
- **Government and ministry events.** Bilingual publishing, delegation registration
  under one coordinator and one invoice, staff access separated by role, and a full
  audit trail.
- **Career fairs and job expos.** Candidates register with a CV, employers post jobs
  and run interview tables, and the organiser reports who came, applied, was
  interviewed, offered and hired, split by sex, governorate, university, career level
  and age.
- **Real estate launches.** A 3D property explorer where reserving a unit is an
  ordinary registration on the developer's own form, so the launch guests and the
  sales leads are one list.

---

## 6 · How an engagement runs

**Two ways to work.** In self-serve, the organiser's own team builds and runs the
event in the browser. In managed, an evenclo project manager sets up the site, form,
tickets and payment, onboards exhibitors and speakers, designs and supplies the
printed badges, and supports the team through event day.

**Setup.** The organiser's team builds the event site, registration form, ticket
types and badge designs in the browser. There is no implementation project and no
developer to book. A simple event can be live the same week. What decides the date
is how much the organiser has settled: ticket types, attendee types, the programme.

**What we need from you.** The event's name, dates, venue and time zone; the ticket
and attendee types; the registration questions; branding files; and, if cards are
being taken, a payment gateway account in the organiser's own name. Single sign-on,
if wanted, also needs the organisation's identity provider details.

**Training and documentation.** Step-by-step guides at knowledge.evenclo.com, in
English and Arabic, for every screen the organiser's team uses.

**On the day.** The organiser's staff run the platform. The door, the badge desk and
the exhibitor stands each see only what their role needs, and check-in and lead
capture keep working through a network failure.

**On-site attendance and support hours.**
> `[TO BE COMPLETED — support model and any on-site attendance not defined]`
>
> This is a commercial commitment, not a platform capability. Do not answer it with
> an invented SLA or an aspiration.

---

## 7 · Security and data protection

The measures below are in released code and covered by regression tests in the
repository. An internal security review was carried out in July 2026, and its notes
are available to a buyer's security team on request.

**Access control**
- Six staff roles: owner, admin, finance, check-in, viewer and scientific (for
  submission and review work).
- The role is re-read from the database on every request, so a role change or a
  deactivation takes effect on the next click, not at the next sign-in.
- Two-factor authentication (TOTP, RFC 6238) is required for owners and admins. They
  enrol at sign-in by scanning a QR code. There are no recovery codes: an owner resets
  a staff member's authenticator, evenclo staff reset an owner's, and nobody can reset
  their own from the same session.
- Single sign-on over SAML and OIDC is set up by evenclo for each organisation that
  asks for it. It creates no accounts: a person must already have been invited.
  Password sign-in can then be switched off for the organisation's email domain,
  except for owners, who keep it in case the identity provider is down.
- Organiser sign-in is rate-limited per account, so an attack spread across many
  addresses still cannot concentrate on one account.
- A lost badge can be cancelled. Reissuing an attendee's QR code invalidates the old
  one and the app sessions opened with it.

**Audit**
- Every successful change made by an organiser's staff or by evenclo staff writes an
  audit row: who, what, when, and on which record. The database refuses edits and
  deletions to that table. Request bodies are never recorded, so a password never
  lands in the log.
- The account owner and admins can read and export it.

**Data separation**
- Every record belongs to an event and its organiser account, and the queries
  themselves carry that scope. Access across organiser accounts is not something any
  setting can grant.
- Where a screen must not show something, such as a delegate who opted out of the
  directory or an author's name at a double-blind review, the rule sits in the query
  that fetches the data. Tests fail the build if one is weakened.

**Personal data with extra rules**
- CVs are kept in private storage. An employer sees one only when the candidate is
  their own lead, the candidate's form shared that field and gave consent, and the
  candidate has not turned off sharing. Every time a CV is opened, by an employer or
  by the organiser, it is logged.
- Egyptian national ID numbers can never be shared with exhibitors.
- Location features on the venue map (analytics, nearby alerts, sharing with a
  contact) are off by default and also need the attendee's own consent. Location
  data is only ever read in groups of at least ten people, and sharing a location
  needs an accepted connection or a confirmed meeting.

**Credentials and secrets**
- Payment gateway credentials are encrypted at rest (AES-256-GCM) and are never
  returned or logged in plain text.
- Application secrets are kept in Google Secret Manager and injected at deploy. None
  are in source control.

**The organiser's data is theirs**
- CSV export of attendees, orders, leads, session attendance and survey responses, at
  any time, without a support ticket.
- Export and erasure for one person, for data-subject requests. Erasure deletes
  uploaded files as well as the answers that point to them.
- Signed webhooks and a machine API, so the organiser's own systems can hold the data
  as it is created.

**Data protection compliance**
> `[TO BE COMPLETED — no certification or formal compliance attestation is held.
> State the technical measures above and the applicable law; claim no certification,
> no ISO, no audit report that does not exist.]`

---

## 8 · Hosting and operations

**Where it runs.** Google Cloud. The application (Cloud Run) and the database (Cloud
SQL, PostgreSQL) are in region me-central1, Doha.
`[TO BE COMPLETED — confirm the storage location of the asset buckets, and the
backup schedule, retention period and last restore test]`

**How releases reach production.** Production deploys only from a tagged release.
Each release is first rehearsed on a separate staging environment that has its own
database, secrets and file storage and holds no client data. Database changes are
applied by the build before the new version goes live. If one fails, the deploy
stops, and a change already applied that has since been edited is refused.

**Knowing when something breaks.** Errors are reported to Google Cloud Error
Reporting with the event and organiser account attached, and a health check confirms
the application can reach its database.

**Third-party services the platform uses.** Google Cloud (hosting, database, file
storage, secrets, push notifications through Firebase Cloud Messaging), Meta
(WhatsApp messages), Mailchimp Transactional (email), the regional card gateway the
organiser connects, Anthropic (the AI features in section 3, only when an organiser
uses them), WorkOS (single sign-on, only where set up), and LinkedIn and X (share
cards, only when an attendee chooses to post).
`[TO BE COMPLETED — owner to confirm this list is complete before it is used as a
sub-processor list]`

---

## 9 · Integration and interoperability

- **Signed outbound webhooks.** Registrations, check-ins, booth leads, job
  applications, survey answers and exhibitor confirmations are posted to an HTTPS
  address the organiser controls as they happen. Each is signed, so the receiving
  system can prove it came from us.
- **Machine API.** API keys per organiser account, with subscribe and unsubscribe
  endpoints built for automation tools, so a Zapier or Make automation connects
  itself, and revoking a key disconnects every integration it created. Sample
  payloads are published, so a field mapping built against a test keeps working on
  live data.
- **CSV** across attendees, orders, leads, attendance and survey responses.

> **Note, and it belongs in the document:** there are no named CRM connectors, and no
> Salesforce, HubSpot or Dynamics application. The accurate claim is "connects over
> signed webhooks and through Zapier or Make", and that is the one to make.

---

## 10 · What we do not do

A profile that only lists capabilities reads as marketing. These limits are stated on
purpose.

- **No video streaming and, in the current release, no virtual event hosting.** The
  programme, polls and Q&A run in the room.
- **We never hold an exhibitor's sales money.** A booth's checkout settles into the
  exhibitor's own payment gateway. Refunds are recorded with us and carried out in
  their gateway.
- **No venue sourcing, hotel room blocks, catering, travel or accounting.**
- **No self-service sign-up.** Accounts are opened with us.

---

## 11 · Roadmap

**In development, not released.** A 3D virtual venue: attendees walk a lobby as a
character and enter exhibit halls, meeting rooms and webinar rooms. Voice will need a
media server, and webinar rooms will not stream video. It is not available and should
not be offered.

**Parked.** Facebook and Instagram advertising integration.

> `[TO BE COMPLETED — no dates are committed here. A dated roadmap in a circulated
> document becomes a contractual expectation. If a specific buyer needs dates, they
> belong in that buyer's proposal, not in the profile.]`

---

## 12 · The team

evenclo is built by its founder, Zaher Asaker, who has four years in event management
across the GCC. He designed and built the platform described here, the web
application, both mobile apps and the infrastructure they run on, and he remains the
person responsible for it.

> `[TO BE COMPLETED — confirm the wording above with the founder; add relevant prior
> work and the languages clients will be supported in. Do not pad this into an
> organisation chart, and do not list roles that no named person fills.]`

> **Designer:** if this section cannot be filled with true facts, delete it. An empty
> team page reads as an absent team, while no team page reads as a focused document.
> For a buyer weighing a custom build, "the person who built it is the person you deal
> with" is a strong position, as long as it is said plainly and once.

---

## 13 · Commercial terms

> `[TO BE COMPLETED — pricing model not set]`
>
> Shape to fill in: per event, per attendee, per exhibitor, annual platform, or a mix.
> State what is included that is often billed separately: on-site operations, badges,
> check-in and exhibitor lead capture are in the platform.

> **Designer:** leave this section visibly incomplete. Do not design a convincing
> price table around placeholder figures; one will end up in front of a customer.

---

## 14 · Contact

**sales@evenclo.com** · evenclo.com · knowledge.evenclo.com

Thirty minutes, screen shared, on your own event, in Arabic or English.

> `[TO BE COMPLETED — telephone, physical address and any WhatsApp business number.
> Leave blank rather than approximate.]`

---

# Pre-flight checklist, before this profile is sent to anyone

1. **Section 1.** Every legal field is filled from the registration documents, or the
   profile does not go to a tender.
2. **Sections 3, 6, 7, 8, 11, 12, 13 and 14.** Every `[TO BE COMPLETED]` is filled
   with a verified fact or its section is deleted. None reaches a reader.
3. **Release on production.** Confirm v3.28.0 (or the tag the profile describes) is
   what production runs on the day it is sent.
4. **Section 3 status marks.** Each ◐ row matches production that day: push
   notifications configured, AI service key set, LinkedIn and X keys, single sign-on.
   Scientific submissions are marked ● only once their database changes are confirmed
   on production.
5. **Steering.** No result, percentage or simulated figure appears anywhere. It has
   not run at a live event.
6. **Nothing unreleased has crept in.** No virtual venue outside section 11, and no
   security change that is not in a deployed release.
7. **Nothing parked has crept in.** No Meta advertising and no named CRM connector,
   anywhere in the designed document.
8. **Apps.** Which phone platforms the apps run on is not raised at all (positioning
   decision, October 2026).
9. **No customer name, logo, testimonial or statistic appears anywhere.** None are
   approved. Do not add placeholders for them either; a greyed-out logo wall is still
   a claim.
10. **Every number has a source.** An unsourced number becomes a liability as soon as
    procurement reads it.

---

# For the designer

- This is a reference document. It will be read on a screen in a procurement office
  and printed to PDF, so design for scanning and for a black-and-white print: tables
  over panels, and headings that mean something in a contents list.
- Sections 1, 7, 8 and 9 are the ones procurement reads closely. Give them room.
  Sections 2 to 5 can be compressed.
- Arabic version: the whole document mirrors to right-to-left. A ministry will read
  sections 1 and 13 in Arabic first.
- The `[TO BE COMPLETED]` blocks are instructions to whoever finishes the document,
  not content. None may survive into a designed version: either the fact arrives or
  the section goes.
