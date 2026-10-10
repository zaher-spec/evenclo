# evenclo — company profile

Source of truth: `FEATURES.md` and `BROCHURE.md` (code-verified), `CLAUDE.md`,
`SECURITY-NOTES.md`, `cloudbuild.yaml`, and the commit history through v3.18.0
(10 October 2026). Content file for design — no styling here. The designed version
is `docs/company-profile/profile.html`, rendered to PDF by
`node docs/company-profile/build.mjs`.

**Audience.** This document is not the brochure and not the deck. The brochure says
what the platform does; the deck says why to buy it. This is what a procurement
officer, a tender committee or a client's legal team reads to decide whether they can
contract with us. It is attached to an RFP, not presented in a room.

**Two rules, same as the other two documents.** No customer names, no logos, no
testimonials, no statistics — there are none approved for use, and this is the
document where inventing one is unrecoverable. Every placeholder below is marked
`[TO BE COMPLETED — …]` and must be either filled with a verified fact or the whole
section removed before the profile goes to anyone. A placeholder that reaches a buyer
is worse than a missing section.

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

> **Designer:** this table is page one and it is the page procurement turns to first.
> If the entity details are not yet available, the profile is not yet submittable to a
> tender — that is a company problem, not a layout one. Do not design around it by
> moving this table to the back.

---

## 2 · What we do

evenclo is an event registration and management platform for organisers in Egypt and
the Gulf. One platform, one attendee record: a person registers once, and that same
record prints their badge, opens the door scanner, fills the exhibitor's lead card,
books their meetings, seats them at dinner, carries their job application, earns their
certificate and appears in the report.

It covers the event end to end — the public website and registration form, ticketing
and payment, on-site check-in and badge printing, the programme and speakers,
exhibitors and sponsors, attendee networking, communications over WhatsApp and email,
and the reporting afterwards. It is delivered as software the organiser's own team
operates, with no build step and no developer in the loop.

It is built for this region specifically: WhatsApp as the primary channel rather than
an add-on, Arabic and right-to-left as a structural property of the rendering rather
than a translation layer, local payment rails including bank-transfer reconciliation,
and an operating assumption that the hall wifi will fail.

---

## 3 · The platform at a glance

Full descriptions in the service brochure. Status marks are editorial:
`● Available` · `◐ Built, not yet enabled on production` · `○ Parked`

| Area | Includes | Status |
|---|---|---|
| Public presence | Event website builder on its own subdomain, multi-page sites, six templates, bilingual AR/EN with RTL throughout, knowledge-base pages | ● |
| Registration & money | Form builder with conditional logic, multiple attendee types, tickets, tiers, promo codes, online payment, sale at the door, group and delegation registration, invitations, CSV export and per-person data requests | ● |
| On-site operations | QR check-in, badge designer, badge kiosk and print queue, seating plans, certificates | ● |
| Programme | Sessions, speakers, tracks, agendas, live polls and Q&A, presenter console, speaker portal, surveys and session feedback | ● |
| Exhibitors & sponsors | Applications, packages and approval, exhibitor portal, 2D and 3D floor plan, lead capture, product catalogue with enquiries and booth checkout into the exhibitor's own gateway, booth ROI reports, sponsors | ● |
| Engagement | Leaderboard, rewards store (Earn and Swap), trivia, photo wall, activity queues at stands | ● |
| Networking | 1:1 meetings (with interview tables at multi-table stands), delegate directory, connections and chat, rules-based matchmaking with AI interest tagging and ranking | ● |
| Venue | Measured venue maps (Venue Maps 2.0) with offline routing on the phone and "you are here" from sign QRs and existing scans, floor plan, seating plan | ● |
| Career fairs | CV upload on registration, employer jobs and careers pages, applications, interview tables, hiring stages, outcome report | ● |
| Communications | WhatsApp campaigns, email templates and scheduled sends, app announcements | ● |
| Share cards | "I'm attending" posts to LinkedIn and X with the attendee's own name and photo | ◐ live once the LinkedIn/X app keys are set |
| Mobile apps | Attendee app; organiser, check-in, exhibitor and reviewer app | ● |
| Integrations & administration | Reports, signed outbound webhooks, machine API for Zapier/Make, six-role team access, two-factor sign-in and SSO, multi-event workspace with attendee history, venue-clock scheduling | ● |
| Real estate vertical | 3D property explorer, reserve → register | ● |

> **Designer:** ◐ must stay visually distinguishable from ●. Nothing marked ◐ may be
> demonstrated or promised without checking first.

---

## 4 · Why this platform in this market

Five properties that are decisions in the architecture rather than features on a list.
They are what a buyer is actually choosing between when the alternative is an
international platform or a custom build.

**WhatsApp is the channel, not an add-on.** Campaigns to segments of the attendee
list, message templates, delivery tracking and opt-in consent recorded per person.
Email is there and works; it is not the assumption.

**Arabic is structural.** Public pages, forms, badges, messages, certificates and
reports carry the correct direction, typeface and numerals, and the organiser-facing
builders flip too. Character counting and validation are Arabic-aware. A bilingual
event is one event with one attendee list, not two sites that drift.

**It works when the network does not.** Check-in and exhibitor lead capture queue on
the device and sync when the connection returns; badge printing falls back rather than
stopping. This is the difference between a queue at the door and a stopped door.

**Local money, reconciled.** Card payment through a regional gateway, and bank
transfer treated as a first-class path rather than a fallback — because that is how a
large share of exhibitors and sponsors in this market actually pay. A sale at the desk
in cash, card or transfer settles into the same order record as a sale made online at
midnight.

**On-site is included.** Check-in, badges, badge printing and exhibitor lead capture
are part of the platform, not a separately billed services line. Ask a comparable
quote what it included.

---

## 5 · Who it is built for

- **Exhibitions and trade shows** — exhibitor applications, packages, floor plan, lead
  capture and booth ROI reporting; the exhibitor is treated as a second customer with
  their own portal and their own app, not as a row in the organiser's spreadsheet.
- **Conferences and corporate events** — programme, speakers, sessions, badges,
  certificates, delegate networking and post-event reporting.
- **Government and ministry events** — bilingual publishing, delegation registration
  under a single coordinator and a single invoice, role-separated staff access, and a
  full audit trail.
- **Career fairs and job expos** — candidates register with a CV, employers post jobs
  and run interview tables, and the organiser reports who came, applied, was
  interviewed, offered and hired, split by sex, governorate, university, career level
  and age.
- **Real estate launches** — a 3D property explorer where reserving a unit is an
  ordinary registration on the developer's own form, so the launch event and the sales
  pipeline are one list.

---

## 6 · How an engagement runs

**Two ways to work.** *Self-serve:* the organiser's own team builds and runs the event in
the browser. *Managed:* we assign an evenclo project manager who sets up the site, form,
tickets and payment, onboards exhibitors and speakers, designs and supplies the printed
badges, and supports the team through event day.

**Setup.** The event site, the registration form, the ticket types and the badge
designs are built in the browser by the organiser's own team. There is no build step,
no developer to book and no implementation project. A straightforward event can be
live the same week — the real variable is how much the organiser has decided: ticket
types, attendee types, the programme.

**What we need from you.** The event's name, dates, venue and timezone; the ticket and
attendee types; the registration questions; branding assets; and a payment gateway
account in the organiser's own name if cards are being taken. Nothing else is blocking.

**Training and documentation.** Step-by-step guides at knowledge.evenclo.com, in
English and Arabic, covering every screen the organiser's team uses.

**On the day.** The platform is operated by the organiser's staff — the door, the badge
desk and the exhibitor stands each see only what their role needs. Check-in and lead
capture keep working through a network failure.

**On-site attendance and support hours.**
> `[TO BE COMPLETED — support model and any on-site attendance not defined]`
>
> This is a commercial commitment, not a platform capability. Do not answer it with an
> invented SLA, and do not let this section be filled with an aspiration.

---

## 7 · Security and data protection

The properties below are implemented in code and covered by regression tests in the
repository. A July 2026 internal security review is documented and its findings are
closed; the review notes are available to a buyer's security team on request.

**Access control**
- Two-factor authentication (TOTP, RFC 6238) required for owner and admin accounts.
- Single sign-on over SAML and OIDC for organisations that run their own identity
  provider, with no just-in-time account creation — an account must already exist, so
  the invitation flow stays the only door accounts are created through.
- Roles for owner, admin, finance, check-in and viewer. Role changes and deactivation
  take effect on the next request, not at the next sign-in, because the role is re-read
  from the database on every request rather than trusted from the session.
- Break-glass resets for a lost authenticator are never self-serve on the same session.

**Audit**
- Every successful state-changing action by an organiser's staff or by ours writes an
  audit row — who, what, when, on which record. The table is append-only, enforced in
  the database rather than by convention. Request bodies are never recorded.
- Readable and exportable by the account owner and admins.

**Data separation**
- Every record is scoped to the event and its owning organiser account. Cross-account
  access is not a permission that can be granted; the scoping is in the queries.
- Where a screen must not reveal something — a delegate who has opted out of the directory — the restriction is
  enforced in the query that fetches the data, not in the page that renders it, and
  tests fail the build if that is ever weakened.

**Credentials and secrets**
- Payment gateway credentials are encrypted at rest (AES-256-GCM) and are never
  returned or logged in plaintext.
- All application secrets are held in a managed secret store and injected at deploy;
  none are in source control.
- Sign-in endpoints are rate-limited per IP address and per account, so an attack
  spread across many addresses still cannot concentrate on one account.
- A lost badge can be killed: reissuing an attendee's QR invalidates the old code and
  the app sessions opened with it.

**The organiser's data is theirs**
- CSV export of attendees, orders, leads, session attendance and survey responses, at
  any time, without a support ticket.
- Per-person export and erasure for data-subject requests.
- Signed outbound webhooks and a machine API, so the organiser's own systems can hold
  the data as it is created rather than waiting for an export.

**Data protection compliance**
> `[TO BE COMPLETED — no certification or formal compliance attestation is held.
> State the technical measures above and the applicable law; claim no certification,
> no ISO, no audit report that does not exist.]`

---

## 9 · Integration and interoperability

- **Signed outbound webhooks.** Registrations, check-ins, booth leads, survey answers
  and exhibitor confirmations are posted to an HTTPS endpoint the organiser controls as
  they happen, signed so the receiving system can prove the message came from us.
- **Machine API.** API keys per organiser account, with subscribe and unsubscribe
  endpoints shaped for automation tools — so a Zapier or Make automation connects
  itself, and revoking a key disconnects the integrations it created. Sample payloads
  are published, so a field mapping built against a test keeps working against live
  data.
- **CSV** across attendees, orders, leads, attendance and survey responses.

> **Note, and it belongs in the document:** there are no named CRM connectors — no
> Salesforce, HubSpot or Dynamics application. "Connects over signed webhooks and via
> Zapier or Make" is the accurate claim and the one to make.

---

## 10 · What we do not do

Stated here deliberately. A profile that only lists capabilities is read as marketing;
this section is what makes the rest of it credible.

- **No video streaming or virtual event hosting.** The programme, polls and Q&A run in
  the room.
- **We never hold an exhibitor's sales money.** A booth's checkout settles into the
  exhibitor's own payment gateway; refunds are recorded, executed in their gateway.
- **No venue sourcing, hotel room blocks, catering, travel or accounting.**
- **No self-service sign-up.** Accounts are opened with us.

---

## 11 · Roadmap

**Parked, and named as parked.** Facebook and Instagram advertising integration.

> `[TO BE COMPLETED — no dates are committed here. A dated roadmap in a circulated
> document becomes a contractual expectation. If a specific buyer needs dates, they
> belong in that buyer's proposal, not in the profile.]`

---

## 12 · The team

> `[TO BE COMPLETED — founder biography not supplied]`
>
> The verifiable claim, and the one worth making: evenclo is founder-built. The
> platform described in this document — the web application, both mobile applications
> and the infrastructure they run on — was designed and built by its founder,
> `[NAME]`, who remains the person responsible for it.
>
> Fill in: background, relevant prior work, and the languages the client will be
> supported in. Do not pad this into an organisation chart, and do not list roles that
> are not filled by a named person.

> **Designer:** if this section cannot be filled with true facts, delete it. An empty
> team page reads as an absent team; no team page at all reads as a focused document.
> For a buyer weighing a custom build, "the person who built it is the person you deal
> with" is a stronger position than a fabricated department list — but only if it is
> said plainly and once.

---

## 13 · Commercial terms

> `[TO BE COMPLETED — pricing model not set]`
>
> Shape to fill in: per event · per attendee · per exhibitor · annual platform · or a
> mix. State what is included that is commonly billed separately — on-site operations,
> badges, check-in and exhibitor lead capture are in the platform, not a services line.

> **Designer:** leave this section obviously incomplete. Do not design a convincing
> price table around placeholder figures; one will end up in front of a customer.

---

## 14 · Contact

**sales@evenclo.com** · evenclo.com · knowledge.evenclo.com

Thirty minutes, screen shared, on your own event — in Arabic or English.

> `[TO BE COMPLETED — telephone, physical address and any WhatsApp business number.
> Leave blank rather than approximate.]`

---

# Pre-flight checklist — before this profile is sent to anyone

1. **Section 1** — every legal field is filled from the actual registration documents,
   or the profile is not sent to a tender.
2. **Sections 6, 7, 8, 13** — every `[TO BE COMPLETED]` is either filled with a
   verified fact or its section is deleted. None reaches a reader.
3. **Section 3** — the ◐ row matches production reality on the day it is sent.
4. **Section 12** — filled with true facts, or deleted entirely.
5. **Nothing parked has crept in** — no Meta advertising, no named CRM connector,
   anywhere in the designed document. Platform availability of the apps is not
   raised at all (positioning decision, October 2026).
6. **No customer name, logo, testimonial or statistic appears anywhere.** There are
   none approved. Do not add placeholders for them either; a greyed-out logo wall is a
   claim.
7. **Every number has a source.** A number without one is a liability the moment
   procurement reads it.

---

# For the designer

- This is a reference document, not a pitch. It will be read on a screen in a
  procurement office and printed to PDF. Optimise for scanning and for surviving a
  black-and-white print: tables over panels, headings that mean something in a
  contents list.
- Sections 1, 7, 8 and 9 are the ones procurement actually reads. Give them room.
  Sections 2–5 can compress.
- Arabic version: the whole document mirrors to RTL. Sections 1 and 13 are the ones a
  ministry will read in Arabic first.
- The `[TO BE COMPLETED]` blocks are editorial instructions to whoever finishes the
  document. They are not content. None may survive into a designed version — either
  the fact arrives, or the section goes.
