# Feature delta: what evenclo does that the company profile does not say

Date: 2026-10-23. Baseline: `COMPANY-PROFILE.md` (2026-10-11, "through v3.18.0").
Scope: tags v3.19.0 to v3.28.0 (`git log v3.18.0..v3.28.0`, 27 commits, last tag 2026-10-22), plus uncommitted work on branch `steering`.
Method: git tags and log, migrations 097-106, file existence, code defaults, and the repo docs. Where docs and code disagree it says so.
No customers, numbers or names are invented. Every figure from a simulation is marked PROVISIONAL.

Status key:
- Released = in a tag. This file cannot see which tag is deployed to production, only that it is tagged. Confirm with the owner before telling a buyer "live".
- Uncommitted = in the working tree only. Not released, not on staging, not on production. Migration 097 is not applied anywhere.
- Off by default / needs config = shipped but inert until an organiser or an operator switches it on.

---

## A. Released since v3.18.0 (tagged)

### A1. Attendee steering (v3.24.0 P0-P5, v3.25.0, v3.26.0 v2, v3.27.0, v3.28.0)

This is the largest block and the profile does not mention it at all.

**Plain sentence.** An organiser sets goals (fill a room, hold day 2, bring visits to a stand) and the attendee app's "For You" feed, plus at most two pushes a day, nudges people toward those goals using only things already relevant to them.

Status: Released. Off per event by default (`events.steering_enabled` default false, migration 101).
Needs: push needs FCM configured, otherwise no push is sent or recorded (CLAUDE.md, `steering-push.js`). Feed needs the attendee app.

Sub-features, each released:

| Piece | Buyer sentence | Proof |
|---|---|---|
| Forecast tab | Projected fill per session before doors, worst-first, with meeting clashes named in plain words. Learns show-up and walk-in rates from the tenant's past events with scanning on. | `steering.html`, `steering-load.js`, `routes/steering-admin.js`, mig 101 |
| Protected sessions | Mark a session so attendees cannot book 1:1 meetings over it; organisers can still override. | `sessions.meetings_protected` (101), `meetings.js` |
| Goals and caps | Caps on how many nudges a room can receive are computed by simulation and recomputed on every goal write. | `steering-sim.js`, `steering-pace.js` |
| Holdout and report | 10% of attendees (grouped by delegation) are never steered, so lift is measured against them. The report says "too few to tell" for arms under 30 people. | `steering.js` (`holdoutKey`), `routes/steering.js` |
| Honest-by-design rules | No "steered" label, no scarcity or countdowns, no invented counts, social proof only from 10 or more real people. | CLAUDE.md "Attendee steering", `scripts/test-steering-push.mjs`, `test-steering-fence.mjs` |
| Room safety | A steward marks a room full from the staff app; rooms with no scanning are steered only to a lower fill (default on since 2026-10-21). | mig 106 (`sessions.room_full`), `steering.js` (`steerUnscanned: 1`) |
| Paid boosts (P4) | An exhibitor package can carry a "steering_boost" entitlement that gets a stand shown after the organiser's goals. | `steering-boosts.js`, mig 102 |
| Steering on Home rails and "People for you" | Re-orders the Home rails and people list so those doing a goal action rise to the top, with a present-tense reason. Never adds anyone. | `steering-feed.js`, mig 103 (`registrants.activity_visible`, default on, opt-out in app profile) |
| High-value people (v2) | Organiser marks VIPs; a viewer sees a "who is here" line only when the VIP is relevant to them. The mark is the whole consent decision (user decision), with their own opt-outs still honoured. | `steering_vips`, mig 104, `steering.js#vipRelevance` |
| Personal bonus points (v2) | Offer extra leaderboard points for a specific check-in or stand scan, frozen on the offer so there is no ledger. `bonusRate` is 0 (off) by default. | mig 104, `leaderboard.js#BONUS_SQL` |
| Treasure hunts (v2) | Ordered multi-step hunts; the phone only ever receives the next step; prizes ranked by finishing scan; milestone pushes; planner walks hunters toward a goal. Needs scans to exist (stands, sessions). | `hunt.js`, `hunt-plan.js`, `hunt-load.js`, `hunts.html`, `routes/hunts.js`, mig 104 |
| Multi-action ordering | Orders the organic feed by the event's own action rates once 500 organic cards have been logged (default on since 2026-10-21). | `steering.js` (`multiAction: 1`) |
| Delegation team points | Team leaderboard for delegations only (3 or more listed members, mean points). | `leaderboard.js#teamBoard` |
| Behaviour audit fixes | Room-full, infeasible-goal flag, one named primary comparison before doors. | mig 106, `docs/behavior/STEERING_AUDIT.md` |

**Limits a procurement reader must know.**
- Every effectiveness number is from a simulated stand-in event and is PROVISIONAL (`docs/STEERING_REPORTS.md`). There is no live-event result. Do not quote any lift, fill-point or return figure externally.
- The docs themselves state that at a 1,500-person event per-goal and per-boost lift is not readable (holdout arms of 0 to 50 people). The simulated whole-event effect of the feed alone is about +1 fill point with a confidence interval that includes zero.
- Paid boosts: what can be delivered is bounded by relevance (simulated 3 to 8% of a 30-visit budget). The product therefore shows "Can reach" beside the budget and the docs recommend pricing per person shown, not per visit. Open commercial decision.
- `labelPaid` ("Featured" label on paid cards) is off by default. Decision for the owner: unlabelled paid placement is a disclosure risk with some buyers and regulators.
- Open decisions remain in `docs/STEERING_PLAN.md` section 9.
- It publishes where a named person is (VIP and "In X now" lines). That is a knowing user decision; buyers with strict privacy rules should hear it from us.
- Needs the attendee app; web-only attendees get no feed.

### A2. Organiser-designed attendee app home screen and dock (v3.21.0, v3.22.0, v3.23.0)

**Plain sentence.** The organiser lays out the attendee app's home screen (ordered widgets, 1 to 3 columns wide, square or rectangular, optional colour) and picks the five bottom-bar slots, with a live phone preview.

Status: Released. Until a layout is saved, the old defaults apply (NULL = unchanged).
Limits: link targets are cleaned to http(s) only; at most 24 widgets; Menu is always among the dock slots.
Also in v3.21.0: session cover images (`sessions.image_url`) and a "not for me" dismissal on networking suggestions.
Proof: `app-home.js`, `app-settings.html`, `scripts/test-app-home-layout.mjs`, migrations 099, 100.

### A3. New 3D stand shapes (v3.20.0)

Corner, curve and island stand models in the booth package picker, with an empty logo slot. Proof: `booth-3d.js`, `booths/*.glb`, commit 517368b. Small. (The commit message says the models were drawn for the profile's booth illustration; confirm they are not a placeholder for the profile design before describing them as a catalogue.)

### A4. Backend redesign "Tactile" skin, dark mode, Ctrl+K settings search (v3.19.0 and earlier passes)

**Plain sentence.** The organiser dashboard has a redesigned look, light and dark (follows the OS by default), and a keyboard settings search.
Status: Released. Includes `portal-skin.css` for the exhibitor portal, lead scanner and meetings screen.
Limits: kiosk and tenant-facing public pages are deliberately not skinned. Pure UX; low weight in a procurement profile.
Proof: `dashboard-skin.css`, `portal-skin.css`, `shell.js`, `scripts/test-skin.mjs`, `test-shell-search.mjs`.

---

## B. Uncommitted (NOT released, NOT on staging or production)

State of the working tree on branch `steering` at 2026-10-23. Do not describe any of these as available.

### B1. Virtual venue (3D lobby with rooms)

**Plain sentence.** Attendees walk a 3D lobby as a character, see each other, and enter exhibit halls, meeting rooms and webinar rooms; voice and camera when the operator wires a media server.

Status: Uncommitted. Migration 097 (`virtual_venues`, `virtual_rooms`, `virtual_room_people`, `registrants.virtual_avatar`) is not applied on staging or production. Off per event until the organiser enables it (`enabled` default false). Not wired into either mobile app (web page only, works on phones).
Proof: `virtual-venue.js`, `virtual-scene.js`, `virtual-client.js`, `virtual-renderer.js`, `virtual-realtime.js`, `virtual-config.js`, `routes/virtual.js`, `routes/virtual-admin.js`, `virtual-venue.html`, `scripts/test-virtual-venue.mjs`, `docs/VIRTUAL_VENUE.md`.

What a buyer would get once released:
- Fixed room types: one regular and one VIP exhibit hall, small meeting rooms (5 tables of 4), large (12 of 5), one webinar room per programme track.
- Per-room access: everyone, or restricted by attendee type, exhibitor staff or a named list. Revoking access moves people out immediately.
- Dropping a business card at a virtual stand creates an ordinary lead (`upsertInboundLead`).
- Opt-out respected: people hidden from the directory walk in as "Guest".

Limits:
- **Single instance only.** Presence lives in memory. Until a shared bus (Redis pub/sub) exists, the gateway must run as one Cloud Run instance, ideally its own service with max-instances=1. Two people on different instances never see each other. This caps scale and availability.
- Positions, presence and chat are not stored. Event chat is memory only (last 50 lines per event), with no moderation.
- **Voice and camera are inert** until `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` are set. The hosting choice (LiveKit Cloud vs self-hosted vs peer-to-peer) is undecided. Voice has never been tested with real keys.
- **No video streaming for webinars.** The webinar screen shows title, speakers and time, and embeds Q&A and polls. It is not a streaming product.
- Frame rate on real phones and laptops is unmeasured (headless test was software-rendered).
- Stand logos need CORS on their host or fall back to an initial.
- One of 3 to 4 planned templates built; ad slots are organiser-uploaded only (no sponsor self-booking or metrics). One character (young woman) has only a front view.
- `ws` added as a real dependency; `/virtual` route and `lib/public-files.js` allowlist changes are in the same uncommitted set. `test-public-files` fails until the new files are tracked (per `docs/STEERING_REPORTS.md`).

### B2. Security hardening and race-condition fixes (uncommitted)

Verified in the diff. Each is a fix, not a headline feature, but a security questionnaire may ask.

| Change | Effect | Proof |
|---|---|---|
| Sign-in code attempt limit | A 6-digit code for authors and reviewers is worth five guesses; a new code resets it. | mig 098, `submission-auth.js`, `scripts/test-login-code-attempts.mjs` |
| Trusted proxy hops | `trust proxy` changed from `true` to 2 hops, so a forged `X-Forwarded-For` no longer gives each request a fresh rate-limit bucket. `bot-protection.js#clientIp` now uses Express's resolved IP. | `server.js`, `bot-protection.js` |
| Last-seat and single-use-code races | Ticket capacity and discount redemption caps are counted under a row lock, and unpaid holds count against a code's cap. | `routes/tickets.js`, `discounts.js`, `scripts/test-checkout-race.mjs`, `test-discount-codes.mjs` |
| Attendee-type capacity lock | Registration locks the attendee-type row before counting capacity. | `routes/public.js` |
| Removed legacy unauthenticated-by-role routes | The old `/registrants` list, patch and delete under the event-scoped public router (JWT-only guard) were removed; the roleGate'd dashboard routes remain. | `routes/public.js` diff |
| `requireEmployee` legacy 3-arg form removed | Employee routes can no longer be mounted without the deactivation check. | `auth.js` |
| DB connection released before gateway call | Slow payment gateway no longer starves the pool, which had stalled check-in. | `routes/tickets.js` |

Status: Uncommitted, not deployed. Until released, the profile's security section (rate limiting, "closed" July 2026 review) must not imply these are live. The profile's sentence "sign-in endpoints are rate-limited per IP and per account" is about tenant sign-in; the author/reviewer sign-in code fence is new here.

### B3. Other uncommitted

`docs/MOBILE_APPS.md` (new doc, see mobile note below), `scripts/seed-demo-steering.mjs`, `scripts/cut-characters.py`, `docs/strategy/`. No buyer-facing capability.

---

## C. Existing profile features whose substance has changed or deepened

Checked against code and CLAUDE.md. The profile lists these correctly at headline level; these are the material points it omits.

| Feature | What the profile misses | Proof |
|---|---|---|
| Roles | There are six: `owner, admin, finance, checkin, viewer, scientific`. The profile section 3 says "six-role" but section 7 lists five. Make them agree and name the sixth (scientific, for abstract and review work). | `auth.js` line 156 (`TENANT_ROLES`) |
| MFA | Enrolment happens at login for owner and admin (QR code), so nobody is thrown out of a live session. Employee resets an owner; owner resets staff. No recovery codes (stated limit). | `totp.js`, `scripts/test-totp.mjs`; CLAUDE.md |
| SSO | WorkOS (SAML and OIDC), mounted only when `WORKOS_API_KEY` and `WORKOS_CLIENT_ID` are set. Connections are created by evenclo staff, not self-serve. "Enforce" blocks password login for that domain except owners (break-glass). So the profile's row "two-factor sign-in and SSO" is **needs config per tenant**, not unconditional. | `routes/sso.js`, mig 082 |
| Audit trail | Middleware-level, so new routes are covered automatically; append-only by database trigger. Matches profile. | `audit.js`, `scripts/test-audit-coverage.mjs` |
| Group registration | Delegation uses a single `group_leader_id` column; every member is a real registrant with their own email, badge, QR and confirmation; coordinator has a `/group` screen to fix names; paid parties settle together. Booked-by shown in CSV. | mig 083, `group-registration.js`, `routes/group.js` |
| Share cards | Live only when platform keys exist and `PAYMENT_ENC_KEY` is set. The profile marks this correctly. Facebook and Instagram are deliberately not supported. Sharing also works from the confirmation email. | `routes/share.js`, mig 093, `docs/SOCIAL_SHARING_KEYS.md` |
| Career fairs | Also includes: CV stored in a private bucket, a booth sees it only through a consent-and-share-field fence with every open logged; Egyptian national ID parsing (never shared with booths); jobs board; interview tables; outcome report with aggregates only. The `file` field type now truly uploads (it did not before). | mig 094-096, `scripts/test-cv-fence.mjs` |
| Trivia | Server-stamped countdown, answer withheld until answered or closed, per-question points. Matches profile ("trivia"). | mig 090, `routes/trivia.js` |
| Venue Maps 2.0 | Offline routing and "you are here" computed on the phone from a cached package, no location log; analytics, proximity and sharing are off by default and need attendee consent; DWG/PDF import runs as a separate Cloud Run job. | mig 091, `docs/VENUE_MAPS_2.md` |
| Submissions | Abstracts, clinical cases, case competitions; double-blind enforced in queries; reviewer allocation; judging mode that works offline; book of abstracts; e-poster hall (off by default); public submission door plus fee reuse of orders; program bridge from accepted abstract to session and presenter registration. The profile lists "reviewer app" but never names scientific submissions as a product area. Strong for medical congresses. | mig 066-076, `routes/review.js`, `routes/submit.js`, `routes/submissions-program.js` |
| Copy desk | Internal tool for evenclo's own marketing site, not a tenant feature. Do not list as a product capability. | mig 086 |
| Site chatbot | evenclo.com sales assistant; the only LLM call in the codebase besides AI matchmaking, seating plan reading and form-adjacent helpers. Internal. | `routes/chat.js` |
| AI features overall | AI matchmaking tagger and ranker, seating plan reader (PNG/PDF), starter-category drafter. All use Anthropic; each is fenced (model can only pick from or reorder an approved list). Ranker (`match_ai_rerank`) is off by default because it spends per attendee. Profile says "AI interest tagging and ranking" but not that it requires `ANTHROPIC_API_KEY`. | `match-tagger.js`, `match-ranker.js`, `seating-vision.js` |
| Staging | A separate staging environment on `*.dev.evenclo.com`, schema only, no client data, own secrets. Useful as a procurement answer ("do you test releases?"). | `docs/STAGING.md`, `lib/deployment.js` |
| Error reporting and uptime | One-line JSON errors to Cloud Error Reporting; `/_healthz` uptime target. | `error-reporting.js` |
| Migrations pipeline | Cloud Build applies numbered migrations before deploy, refuses to treat an existing database as fresh, hard-fails on an edited applied file. | `scripts/migrate.mjs`, `scripts/test-migrate.mjs` |
| Mobile apps | Profile says "attendee app; organiser, check-in, exhibitor and reviewer app". Both apps now add: offline-first scan/lead/judge queues, dock and launcher navigation, speaker tools in the attendee app, phone-side venue routing. | `docs/MOBILE_APPS.md` (uncommitted doc; apps are in sibling repos) |

---

## D. Claims in the current profile that are now wrong or stale

1. **Section 10, "No video streaming or virtual event hosting."** Still true of released code (no streaming; webinar rooms do not stream), but a virtual venue now exists uncommitted. The sentence "virtual event hosting" becomes false the day B1 ships. Rewrite as: no video streaming; a 3D virtual venue with proximity voice exists but is [released / not released] and depends on a media server the operator provides. Do not delete the no-streaming limit.
2. **Source line "commit history through v3.18.0 (10 October 2026)".** Tags now run to v3.28.0 (2026-10-22). Update the date and tag range.
3. **Section 3 table has no row for steering, the app home designer, or scientific submissions.** The "Engagement" row lists leaderboard, rewards store, trivia, photo wall and queues but not treasure hunts, bonuses or the steering feed. "Mobile apps" does not mention the organiser-designed home.
4. **Roles inconsistency:** section 3 says "six-role team access", section 7 lists five. Code has six (A.C table).
5. **Section 3 marks "two-factor sign-in and SSO" as plain ●.** SSO is available only where WorkOS is configured and an evenclo employee has created the tenant's connection. Mark it ◐ or word it "on request".
6. **Section 7 "findings are closed" (July 2026 review).** Unverified here, and the uncommitted work shows a later hardening pass (trust-proxy fix, code-attempt limit, checkout race fixes, removed legacy registrant routes). Those are not released. Do not say the later items are fixed in production until they are tagged and deployed. Also reconsider "forged X-Forwarded-For" language: before the uncommitted fix, the per-IP rate limits could be bypassed by a forged header. The profile's "an attack spread across many addresses still cannot concentrate on one account" rests on per-account limits, which is still fair, but the per-IP limit wording should wait for the release.
7. **Numbering:** the document has no section 8 although the checklist (items 2 and 7) refers to sections "6, 7, 8, 13" and the designer note to "1, 7, 8 and 9". Either a section was removed or the numbers need fixing.
8. **Checklist item 5: "Platform availability of the apps is not raised at all (positioning decision, October 2026)."** Consistent with the owner's rule that public copy never says Android-only. Keep it. Note the internal conflict below.
9. **"Roadmap: Parked, Facebook and Instagram advertising"** still accurate (Meta integration is mounted only with secrets; token health job has no cron). Add nothing here beyond that.
10. **Section 4, "On-site is included" and "hall wifi will fail".** Still accurate; the new steering pushes depend on connectivity, and the virtual venue needs a live connection by design. Keep the offline claim scoped to check-in, lead capture and judging, not to every feature.

Internal inconsistency to resolve before anyone quotes the apps: `docs/MOBILE_APPS.md` says both apps are "built from one codebase for iOS and Android". The owner's memory records that iOS is unbuildable (no Apple account) and that Android is APK-only. The doc's own text also describes Android App Links only. Public copy must follow the owner's rule (say neither "Android-only" nor list iOS as a limitation), and nothing may claim a store listing or an iOS build exists. That doc is uncommitted; fix the sentence before it is committed.

---

## E. Things this check did not do

- Did not confirm which tag is deployed to production or staging; only that tags exist.
- Did not run any test suite. Test counts above come from docs, not from this run.
- Did not read the apps in `../evenclo-attendee` and `../evenclo-mobile`; app capability statements come from `docs/MOBILE_APPS.md` and CLAUDE.md.
- Did not verify that every migration listed is applied on production (CLAUDE.md says 066-068 were not applied at the time it was written; status of later ones unknown). Ask before treating any migration-dependent feature as live.
