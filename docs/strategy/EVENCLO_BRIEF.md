# evenclo business brief

What the `evenclo-strategy` agent knows about the company. Product facts come
from the repo; business facts come from the founder and carry the date they
were given. When a fact is missing, the agent asks for it. It never fills a gap
with a guess.

## Stage (from the founder)

- **Pre-revenue and pre-seed** (stated 2026-10-21).
- Solo or small-team builder who runs their own infrastructure.
- Markets: Egypt first, then the Gulf.

## Facts still needed

Ask for these before giving advice that depends on them, then record them here
with the date.

| Fact | Value | Given on |
|---|---|---|
| Team: who, roles, years in events | Zaher Asaker, founder; 4 years in event management across the GCC; built the platform, both apps and steering (from the founder's deck edits) | 2026-10-21 |
| Events run on evenclo so far (free, pilot, demo) | | |
| Organisers in active conversation, with event dates | | |
| Signed pilots, letters of intent, deposits | | |
| Cash on hand, monthly burn, runway in months | | |
| Planned raise: amount, instrument, use, milestone | | |
| Pricing tested or quoted so far | | |
| Founder's own network: which organisers, agencies, venues | Blissify, Labreez, Respect Media, named as first-ten targets, by April 2027 (deck edit; whether they agreed to be named is not yet known) | 2026-10-21 |
| Relationship to other event-tech companies (conflicts, non-competes) | | |

## What the product is (from the repo)

A multi-tenant event platform. Each event gets its own subdomain. Self-serve,
or managed by an evenclo project manager.

- **Before the event:** event website and page builder with six templates; form
  builder with conditional logic and attendee types; tickets with price phases,
  promo codes, card payment through a regional gateway, bank transfer, group
  bookings, invoices and refunds; invitations and approvals; WhatsApp campaigns
  with per-person opt-in; email; exhibitor applications, packages and portal;
  sponsors; sessions, speakers and a speaker portal.
- **On the day:** QR check-in that works offline; badge designer, kiosk and
  print queue; printed badges supplied; floor plans in 2D and 3D; seating plans;
  venue maps with offline directions; live polls and Q&A; announcements; door
  sales; lead capture for exhibitors with booth sales.
- **After:** reports and CSV exports; exhibitor ROI; certificates; surveys;
  webhooks and an API for Zapier and Make.
- **Engagement:** AI-assisted matchmaking and 1:1 meetings; connections and
  chat; leaderboard and points; trivia; treasure hunts.
- **Apps:** an attendee app and one staff app for organisers, door staff and
  exhibitors. In public copy, present the apps as available on both platforms.
- **Vertical modules:** career fairs (CVs, jobs, interview tables, hiring
  report); real-estate launches (3D property explorer, unit reservation);
  scientific congresses (abstract submission, blinded review, judging, abstract
  book, e-posters); a 3D virtual venue with proximity voice.
- **Attendee steering** (shipped v3.24 to v3.26, off by default per event): the
  organiser sets goals (fill a session, hold day two, send visitors to stands),
  and a capped share of each attendee's feed and up to two pushes a day serve
  them, only among items already relevant to that person, never past room
  capacity, measured against a never-steered holdout. **It has never run at a
  live event. Every simulated number is provisional.** Detail:
  `docs/STEERING_PLAN.md`, `docs/STEERING_REPORTS.md`, `docs/STEERING_V2_PLAN.md`.

## What only evenclo has, for this region

Arabic and right to left throughout; WhatsApp first; check-in and scanning that
keep working offline; bank transfer as a normal way to pay; one attendee list
across every module; security for enterprise and government buyers (roles, MFA,
SSO, an audit trail).

## Competitive alternatives

Spreadsheets, Google Forms, WhatsApp groups, agency-built websites and a
separate check-in vendor; global platforms (Cvent, Bizzabo, Swapcard, Eventbrite,
Swoogo, vFairs); matchmaking specialists (Grip, Brella). Regional precedent:
Eventtus (Cairo), acquired by Bevy in 2021.

## Strategic tensions the agent should keep raising

1. **Breadth versus a beachhead.** The product covers more verticals than a
   pre-revenue company can sell into. Moore, and Gans, Stern and Wu, say pick
   one. Conrad's compound-startup argument says breadth can be the advantage.
   The question to answer with evidence: which single segment pays first?
2. **Services versus software.** Managed delivery wins first customers and is
   valued like services. Track it separately.
3. **Steering is the most distinctive thing and the least proven.** It can open
   investor conversations; it cannot carry a raise until a live event measures it.
4. **Events are projects.** One-off events churn by design. Recurring annual
   events, and organisers or agencies with portfolios, are worth more.

## Rules for anything written for outsiders

- No invented customers, figures or quotes. Use the fictional names already in
  use for demos (Solara Property Show, Anwar Group, Nawara, Meridian Summit...).
- Steering results are always labelled provisional until a live event.
- Arabic: plain professional standard Arabic, never colloquial; an attendee is
  زائر.
- Never describe the apps as single-platform.

## Where else to look

- `CLAUDE.md`: architecture and the reasoning behind every module.
- `docs/company-profile/profile.html`: the current company profile.
- `../evenclo-landing`: evenclo.com, including the solution and industry articles.
- GEF Cairo playbook (6 to 8 Nov 2026): https://claude.ai/artifact/KPL3HMTC3H5CpfhYuajmhn
  It was written before the founder said evenclo is pre-revenue, so its advice to
  lead with revenue becomes "lead with team, insight and named pilots".

## Decision log

| Date | Decision | Why |
|---|---|---|
| 2026-10-21 | Drop the two-layer framing for general positioning | Founder's call |
| 2026-10-21 | Build a second pre-seed deck around steering, keeping the platform deck | Founder's thesis: the full platform plus managed services on one list wins the local market; steering is what global platforms don't have |
| 2026-10-21 | First segment: conferences and career fairs, replacing the medical congresses I had proposed | Founder's edit to the steering deck; both decks now agree. Real-estate exhibitions come next |
| 2026-10-21 | Exhibitor steering is part of steering. The organiser sells it to exhibitors in their packages and keeps that money, and evenclo charges the organiser | Founder's call. No revenue share on boosts |
| 2026-10-21 | The steering deck opens with a multi-hall real-estate exhibition, left unnamed on the slides | The founder observed it first-hand in 2025. Naming the show is a reputational risk the founder takes, out loud, knowingly |
