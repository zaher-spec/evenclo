# Product

<!-- impeccable:product-schema 1 -->

## Platform

adaptive

## Stack

Existing codebase. Web: plain Node.js + Express (ES modules, raw `pg` SQL, no
ORM) serving static HTML pages with vanilla JS — **no build step, no bundler, no
SPA framework**. Each dashboard feature is its own `.html` file; `shell.js`
injects the shared sidebar. Deployed to Cloud Run (`evenclo-api`, `me-central1`).

The native mobile app (exhibitor lead capture and attendee-side screens, reached
through `evenclo://` deep links and FCM push) is built **outside this repo** but
is a design surface for this product; its screens follow iOS/Android convention,
not the web dashboard's patterns.

## Users

**Organizer teams (primary, and the buyer).** Event companies in Egypt and the
Gulf, buying evenclo directly for their own conferences, summits and expos —
not agencies working for client brands, and not resellers. One workspace per
organization, five roles carrying real capability differences:

- **owner** — everything, including the team. At least one required.
- **admin** — everything except managing the team. The role most people running
  an event actually hold.
- **finance** — intended for orders, refunds and reconciliation; today it is
  effectively read-only, and the Tickets page does not load for it at all.
- **checkin** — the door: check-in page and print kiosk. Temporary staff and
  volunteers, often on shared devices.
- **viewer** — read and export, change nothing. Clients, sponsors, colleagues
  who need numbers.

The sidebar deliberately shows a slightly wider set of pages than each role can
change, so "I can see it but it won't let me" is a routine, expected state.

**Attendees.** Register on the event's own subdomain, then arrive at a venue with
a QR badge on their phone. On-site they are on a phone, often on bad wifi, using
`/agenda`, `/meetings`, surveys, live polls and Q&A — all authenticated by
`?t=<qr_code>` rather than an account.

**Exhibitors.** Outside companies with their own portal and their own mobile
sign-in. Booth staff scan leads at the stand, sometimes with no connectivity.
They are an untrusted, separate principal from the organizer's team.

**evenclo's own staff.** Internal ops through `/admin/api`, a distinct principal
again.

## Product Purpose

Run an in-person event end to end in one place: landing pages and registration,
tickets and payments, invitations, badges and door check-in, the session
programme, exhibitors and their floor plan, lead capture, 1:1 meetings, surveys
and certificates, and reporting — with every event reachable at its own
`<slug>.evenclo.com`.

Success is an event that runs on the day: people get through the door, badges
print, booths capture leads, and the organizer can see what happened without
exporting to a spreadsheet first.

## Positioning

Built for how events actually run in this region and on the ground, rather than
ported from a Western SaaS assumption set:

- **Arabic and RTL are a first-class path**, not a localization layer — forms,
  public pages, badges and emails all carry it.
- **WhatsApp is a primary channel alongside email**, with its own campaign
  dispatcher, templates and connection flow.
- **Local payment rails** (Paymob, manual bank transfer with reconciliation),
  not card-only, not Stripe-shaped.
- **Venue-clock correctness**: every schedule is the venue's wall clock resolved
  in Postgres, never the browser's zone.
- **On-site reality is designed for**: offline lead-capture queue that syncs,
  badge printing that degrades to browser print, polling instead of websockets
  because Cloud Run has no sticky sessions.

## Operating Context

**How the pieces nest.** Workspace (tenant) → events → each event's own
subdomain. Two events never share attendees, tickets or forms; next year's
conference is a new event with its own everything. Team members belong to the
workspace, so one invitation works across every event.

Three addresses matter: `<slug>.evenclo.com` (the public attendee-facing site),
`dashboard.evenclo.com` (sign in, all events), and
`<slug>.evenclo.com/admin.html` (one event's overview, email editor, analytics).

**Before the event** the organizer works in a browser at a desk: form builder,
page editor, tickets, badge designer, exhibitor packages, floor plan, programme.

**On the day** the scene changes completely — a door with a queue, a badge
kiosk, volunteers with scanners, exhibitor staff on phones at a booth, an
attendee looking up their session on a phone in a hall with poor signal. Screens
used at the venue are handled with different constraints than the ones used at
a desk weeks earlier.

## Capabilities and Constraints

**Shipped.** Registration form builder (steps, conditional logic, attendee
types, Arabic) · tickets, phases, discounts, payments, refunds, reconciliation ·
waitlist with auto-promotion · approvals · check-in (scan, manual, stats) and
session check-in · badge designer, print kiosk, silent printing · programme
(sessions, speakers, tracks, handouts, import) · exhibitors (packages, catalog,
entitlements, payments, venues, floor plan with booths and halls) · lead capture
with offline queue and qualifiers · invitations · email and WhatsApp campaigns
with scheduling · page builder with SEO, themes and revisions · reports, exports,
GDPR · seating · surveys and certificates · attendee "my agenda" with an `.ics`
feed · live polling and Q&A · 1:1 meetings.

**Structural rules future work must not break:**

- **Four separate principals** — evenclo employees, tenant users, exhibitors,
  and attendees (QR token). Separate tables, cookies and JWT audiences.
  Cross-tenant or cross-event leakage is the most sensitive class of bug here;
  every non-global table carries `event_id`.
- **Every tenant-facing public page goes through the page editor** — a new
  public page is a new section type, never a bespoke template. Complex
  interactive widgets are standalone renderers embedded by iframe.
- **Every admin-configurable question list goes through the Form Builder** —
  registration, exhibitor application and lead qualifiers already share it.
- **Every badge is a `badge_templates` row** assigned per attendee type.
- **No frontend build step** — no React, no bundler, no npm UI dependency.
  Anything designed here ships as HTML, CSS custom properties and vanilla JS.
- **No queue system and no websockets** — scheduled work runs from cron
  endpoints plus opportunistic request traffic; live surfaces poll (5s phone,
  3s projector).
- **Migrations are applied by hand**, written to be safe to re-run.
- **Two page-rendering systems coexist** (`event_pages`/`event_sections` and the
  legacy single-blob landing page); there is no forced migration.

**Terminology.** Workspace (tenant), event, slug, registrant/attendee, attendee
type, exhibitor (the company) vs exhibitor staff (registrants attached to it),
party (either side of a 1:1 meeting), booth unit, package, entitlement.

**Undecided / in progress.** Meta (Facebook) ads integration is parked pending
Business Portfolio verification. The 3D property explorer was rebuilt off
Autodesk onto three.js + GLB — it no longer depends on anything external, but
has not yet been run against a real client's model. Exhibitor matchmaking (as
distinct from meeting scheduling) is unbuilt.

## Brand Commitments

- The name is lowercase **evenclo**, including mid-sentence.
- Default brand tokens in code: primary `#624185`, accent `#FFA345`, with the
  full themeable custom-property system documented in
  `CSS_CUSTOM_PROPERTIES.md`. **Every tenant can override the palette on their
  own event's public pages**, so evenclo's own chrome (dashboard, admin, help)
  and tenant-themed public surfaces are two different design problems: one is
  branded evenclo, the other must survive an arbitrary client palette.
- **Voice** (as established across the 130 help articles in `kb/en/`): plain,
  direct, second person, no marketing register. It names limits out loud —
  "one real gap to know about", "this is the part worth internalizing" — and
  explains why a rule exists rather than just stating it. Future copy should
  sound like that, and should not fabricate confidence the product hasn't
  earned.
- No confirmed logo or wordmark asset yet.

## Evidence on Hand

**Nothing citable exists yet.** No customers, no live events to name, no
testimonials, no case studies, no pricing, no benchmarks, no press, no
integration partners. Future work — marketing pages especially — must state
absences rather than invent them, and must not imply adoption, scale or
customer logos.

Real material that does exist in the repo, usable as content:

- `kb/en/*.md` — 130 written help articles, the largest body of real product
  copy and the reference for voice.
- `ROADMAP.md` — a genuine market scan (Cvent, Bizzabo, Swapcard, Grip,
  b2match, fielddrive, EventsAir) verified against source, last reviewed
  2026-07-31.
- `CSS_CUSTOM_PROPERTIES.md` — the design-token contract.
- `evenclo-services.pdf` (repo root, untracked) — present but **unread and
  unconfirmed**; treat its contents as unknown until the user states them.

## Product Principles

1. **The day of the event wins.** A screen used at a door, a booth or a hall with
   bad signal is designed for that scene, not for the desk where it was built.
2. **One editor per kind of thing.** Pages, question lists and badges each have a
   single authoring path; a second bespoke path is a defect, not a feature.
3. **Separation between principals is a product property, not an implementation
   detail.** An exhibitor is an outsider, an attendee holds a token, and neither
   should ever see the organizer's view of the event.
4. **Arabic and WhatsApp are defaults of the market, not options.** Anything that
   only works in English left-to-right, or only over email, is unfinished.
5. **Degrade honestly.** Offline queues, print fallbacks, polling — when a
   capability isn't available, the product says so plainly and keeps running.

## Accessibility & Inclusion

Arabic / RTL support is a hard product requirement across forms, public pages,
emails and badges. On-site surfaces are used one-handed, in a hurry, on shared
and often mid-range Android phones, sometimes in bright daylight.

No formal conformance target (WCAG level) has been established — treat that as
an open decision rather than an implied AA commitment.
