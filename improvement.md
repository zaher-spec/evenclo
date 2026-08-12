# evenclo Product & Engineering Roadmap — Decision-Ready Assessment (August 2026)

## TL;DR
> **Read the corrections at "Recommendations (staged)" first.** This report was
> written against a stale picture of the codebase: the region migration, rate
> limiting, per-tenant WhatsApp WABAs and match ranking were already built, and
> the seats table was a decision rather than a gap. The queue below is the
> corrected one.

- **The region move is done** (`cloudbuild.yaml` deploys to me-central1/Doha against a me-central1 Cloud SQL instance). What remains is tearing down the me-west1 stack so no Egyptian or Gulf attendee PII is left resident in Israel and there is one region to answer for in a tender. Egypt's PDPL cross-border licensing is enforceable at the end of the grace period on 31 October 2026, and that is a paperwork track, not an engineering one.
- **The cheapest wins are first and they are reliability, not features:** production error tracking (there is none at all today), Cloud Scheduler in front of the three `/internal/cron/*` endpoints that already exist, and a migration runner in CI. That is under two dev-weeks combined and it is what stands between you and a silent failure on check-in day.
- **Then build two things:** exhibitor product checkout on its own table with a per-booth/direct-credential, manual-settlement-first model (unblocks stated open item #1 and avoids a payment-facilitator license), and ETA e-invoicing structured data once ETA API access exists. **Not a job queue** — the opportunistic dispatcher is already fire-and-forget and never blocks a request, so Scheduler plus a kill-switch buys the same reliability for a day instead of three weeks.
- **Compete on what a global vendor structurally will not do for Egypt:** EGP-priced local rails (Paymob live; add Fawry + Meeza/InstaPay), WhatsApp-native comms, Arabic-first scientific submissions with CME/Egyptian Health Council reporting, and offline-first onsite. Chase AI ranking (not just tagging) and Arabic captioning as the defensible AI plays; treat generic "AI copilot" as table stakes to fake cheaply.

## Key Findings
1. **me-west1 is Tel Aviv.** Confirmed by Google Cloud's own launch materials ("The Google Cloud region in Tel Aviv (me-west1)"). For a platform whose pitch is PDPL data residency and MENA-friendliness, hosting Egyptian and Gulf attendee data in Israel is indefensible in a tender and a political risk with Gulf clients. GCP offers two non-Israel Middle East regions: me-central1 (Doha, Qatar) and me-central2 (Dammam, Saudi Arabia, live since 15 November 2023 but reseller-gated via CNTXT for KSA-billing customers). Doha is the pragmatic default.
2. **Egypt's PDPL is now real and enforceable.** Executive Regulations issued by Ministerial/PM Decree No. 816 of 2025, published in the Official Gazette and in force from 2 November 2025, with a one-year grace period to 31 October 2026 before full enforcement. Cross-border transfer requires a separate license from the Personal Data Protection Centre (PDPC) plus data-subject consent plus destination-country adequacy. Foreign controllers/processors must appoint a local representative in Egypt. Per Consortio Law Firm: "The PDPL attaches imprisonment of not less than three months and/or a fine of EGP 500,000 to EGP 5,000,000 to cross-border transfer in breach of Articles 14 to 16. Repeat offences are doubled."
3. **ETA e-invoicing/e-receipt is a live obligation.** ETA Resolution No. 281 of 2025 cut the registration threshold from EGP 500,000 to EGP 250,000 in annual revenue, with registration required by 31 March 2026; per DataValue Solutions (2026), non-compliance triggers "an immediate EGP 20,000 fine plus EGP 1,000 daily penalty." B2B e-invoicing is mandatory for VAT-registered entities and B2C e-receipts are rolling out in waves. A platform issuing invoices on behalf of organizers must decide whether it clears invoices to ETA or hands structured data back to the organizer's own ETA integration.
4. **Payments:** Paymob (live) is the right anchor. Fawry — with over 300,000 service points reaching 54.1 million users as of Q2 2025 (TechCabal, Apr 2026: "expanded its network to over 300,000 service points, reaching 54.1 million users as of Q2 2025") — is the highest-value next adapter for cash-preferring segments. Meeza (Egypt's domestic card scheme with "More than 35 million cardholders," per the Egyptian Banks Company) and InstaPay (which per Transfi "charges 0.1% for each transfer, which is at least 50 piasters and no more than EGP 20"; the IPN processed ~1.5 billion transactions worth ~EGP 2.9 trillion in 2024) are strategically important and increasingly exposed through local processors. The unbuilt exhibitor checkout must NOT make evenclo a merchant of record holding other parties' funds — that triggers CBE payment-facilitator licensing.
5. **WhatsApp** moved to per-message pricing on 1 July 2025; per Meta developer documentation and Charles (hello-charles.com), Meta announced on 1 July 2026 that from 1 October 2026 service messages "are billed per message, at the same per-message rate Meta already charges for utility and authentication template messages," while the 72-hour Click-to-WhatsApp ad entry-point window stays free. A compliant multi-tenant architecture requires the Tech Provider embedded-signup flow so each tenant owns its own WABA. WhatsApp Flows and click-to-WhatsApp ads open real event surface (registration inside WhatsApp; the free window from ad entry points).
6. **AI in competitor products (2026):** Swapcard graph-based smart matchmaking; Grip 16 ML algorithms + AI Assistant; Cvent CventIQ (Agenda Review Agent, session recommendations, Snapshots, AI feedback summarization); Bizzabo Bizzy attendee copilot + agentic sponsor matchmaking. evenclo's tagger tags but never ranks — closing that gap (ranking) is the highest-value AI move.
7. **Scientific:** incumbents (Oxford Abstracts, Ex Ordo, Morressier) offer ORCID, DOI minting, plagiarism/similarity checking, journal-supplement export, e-poster galleries. For Egyptian/Gulf medical societies the genuinely-asked-for items are CME/CPD credit tracking and Egyptian Health Council / EACMED reporting, peer-review with proceedings, and e-posters — not DOI minting.
8. **Architecture:** the no-queue, opportunistic-dispatch design is the biggest reliability risk for onsite check-in day. graphile-worker or pg-boss (both Postgres SKIP LOCKED, already the pattern evenclo uses for print jobs) is the right-sized fix — no new infrastructure.

## Details

### Area 1 — Gap analysis vs the competitive set and RFP asks

The competitive set splits three ways: global suites (Cvent, Swapcard, Grip, vFairs, EventsAir), scientific specialists (Oxford Abstracts, Ex Ordo, Morressier), and the true incumbent — local/bespoke in-house builds and PCO-run EventsAir (ICOM Group at icomgroup.eventsair.com). evenclo already beats the local incumbent on the stated gaps (English-only, Stripe-only, manual WhatsApp, no self-serve, PowerPoint clinical cases).

Features evenclo lacks that competitors ship, with a verdict for each:

- **AI ranking of matches (not just tagging).** Swapcard/Grip ship this as core. evenclo tags onto a shared vocabulary but never ranks. **BUILD** — it maps directly onto existing `scoreCandidate()` and the tagger.
- **Attendee-facing AI assistant/copilot.** Cvent (CventIQ), Bizzabo (Bizzy). **FAKE CHEAPLY** — evenclo already has one gated LLM call in the chatbot; extend it with event-data grounding. Table stakes, not defensible.
- **Session recommendations / personalized agenda.** Cvent Agenda Review Agent. **BUILD (light)** — collaborative filtering on existing registration + session rows; low effort, high demo value.
- **Smart badges / wearables (Klik-style).** Bizzabo. **IGNORE** at this price point — hardware economics don't work at EGP 30k–50k/event.
- **Venue sourcing / RFP marketplace.** Cvent's moat. **IGNORE** — irrelevant to the MENA PCO model.
- **Native e-invoicing/tax compliance.** Largely absent from global suites for Egypt. **BUILD** — this is a differentiator a global vendor won't localize.
- **Real-time translation / Arabic captioning.** **BUILD (later)** — genuinely differentiating for MENA.

RFP/tender prerequisites in this market (things that block a deal, not nice-to-haves): data residency in an acceptable jurisdiction; PDPL compliance posture; ETA e-invoicing; WCAG 2.1 AA for any government/multinational tender; Arabic/RTL; local payment rails. evenclo has Arabic/RTL and local rails; it is exposed on residency, ETA, and WCAG.

### Area 2 — Improvements to existing Live features (risk + fix + effort)

- **No queue / opportunistic dispatch (HIGH risk).** On onsite check-in day, request-traffic-driven dispatch means background work (emails, webhooks, push) competes with the check-in path and can stall or drop under load. **Fix:** adopt graphile-worker (Postgres-backed, SKIP LOCKED — the same primitive already used for print jobs; can run in-process on Cloud Run to keep devops flat). **Effort: 2–3 dev-weeks.** This is the highest-leverage reliability fix.
- **Seating with no seats table (MEDIUM).** Slots derived on the fly cannot represent held/blocked/accessible seats or survive concurrent booking cleanly. **Fix:** materialize a `seats` table with row-level locking for assignment. **Effort: 1–2 weeks.** Defer unless a client needs reserved seating.
- **Leaderboard with no points ledger (LOW/MEDIUM).** Derived-from-rows scoring cannot audit or correct disputes and recomputes expensively. **Fix:** append-only `points_ledger`. **Effort: 1 week.** Do it when gamification is actually sold.
- **Bare-payload lead webhooks, no envelope (MEDIUM).** Works because receivers parse it that way, but blocks versioning, signing parity, and multi-topic routing. **Fix:** wrap in the same signed envelope as outbound webhooks, with a compatibility flag for existing receivers. **Effort: 3–5 days.**
- **Manual migrations (MEDIUM/HIGH).** Human-applied migrations to Cloud SQL are a Friday-night-outage waiting to happen and don't match the tag-driven CI. **Fix:** add a migration runner to the deploy pipeline (node-pg-migrate or graphile-migrate) gated on a version check. **Effort: 3–5 days.** High risk-reduction per unit effort.
- **QZ Tray dependency for badge printing (MEDIUM).** Java + local install + certificate friction on rented onsite laptops. **Fix:** keep QZ Tray as fallback but add a lightweight local REST agent (PrintBridge-style: POST ZPL to localhost, no Java, no WebSocket/cert dance) or WebUSB path (WebZLP) for Zebra ZPL; long-term, direct ZPL over TCP to networked printers removes the desktop entirely. **Effort: 1–2 weeks** for the agent path.
- **Passwordless principals answering 200 always (LOW, by design).** This is correct anti-enumeration behavior; keep it. Add rate limiting on the "email me a link" endpoints to prevent abuse as a spam relay. **Effort: 1–2 days.**
- **Single LLM call in chatbot (LOW).** Fine as-is; the six-gate, server-owns-transcript design is sound. Extend rather than rearchitect.

### Area 3 — Regulatory & compliance

**Egypt PDPL 151/2020.** Executive Regulations issued by Ministerial/PM Decree No. 816 of 2025, in force from 2 November 2025, with a one-year grace period to 31 October 2026 before full enforcement. Key obligations relevant to evenclo: (1) most processing requires prior PDPC authorization/licensing — an unusual pre-authorization regime, unlike the EU/UK self-assessment model; (2) mandatory DPO appointment in applicable cases (failures carry EGP 200,000–2,000,000 fines); (3) 72-hour breach notification to the PDPC; (4) cross-border transfer needs a separate PDPC license + data-subject consent + destination adequacy (Baker McKenzie: "controllers or processors [must] obtain a license/permit from the Center and the consent of data subjects for cross-border data transfers"), with the Center empowered to publish an adequacy list and to decide within 90 working days; (5) foreign controllers/processors outside Egypt must appoint a local representative through a branch/office approved by the Center. Penalties for unlawful cross-border transfer: imprisonment ≥3 months and/or fine EGP 500,000–5,000,000, doubled for repeat offences. There is no absolute data-localization mandate — hosting abroad is permitted conditionally (adequacy + license + consent). The PDPC's electronic licensing portal was expected to open around mid-June 2026.

**The me-west1 problem.** Because evenclo hosts in Tel Aviv, every processing operation is a cross-border transfer to Israel — a country unlikely to appear on the PDPC's adequacy list and politically toxic to Gulf clients. This converts a routine compliance step into an unwinnable tender question. **Recommendation: migrate to me-central1 (Doha, Qatar).** It is live — Google Cloud announced it open on 30 March 2023 with an official launch event on 22 May 2023 (Google Cloud blog: "Hayyakom, Doha! New Google Cloud region now open in Qatar," launching with three zones and Compute Engine, Cloud Run, Cloud SQL, GKE and Spanner) — full-service, and ~192 km from Dammam for low Gulf latency. Dammam (me-central2) is the alternative if serving Saudi clients under NCA sovereignty rules, but its access is reseller-gated via CNTXT for KSA-billing customers, adding commercial friction. Egypt itself has no live hyperscaler cloud region (Khazna/Benya and GPX are colocation, not AWS/Azure/GCP/Oracle regions), so in-country hosting is not an option; some cross-border transfer is unavoidable, which makes the choice of a Gulf-friendly region plus proper PDPC licensing the correct posture.

**ETA e-invoicing/e-receipt.** B2B e-invoicing is mandatory for VAT-registered entities (XML/JSON, digitally signed, UUID via ETA portal/API); B2C e-receipts roll out in waves; Resolution 281/2025 cut the registration threshold to EGP 250,000 with a 31 March 2026 registration deadline and penalties (EGP 20,000 fine + EGP 1,000/day). For a SaaS platform issuing invoices on behalf of organizers: the cleanest model is to generate ETA-compliant structured invoice data and let the organizer's own ETA credentials clear it (the organizer is the taxpayer of record), OR offer an optional managed-clearance add-on. **Do not become the taxpayer of record.** Build the structured-data export first; managed clearance second.

**Saudi ZATCA Fatoora.** Phase 2 integration is live and rolling in waves: Wave 23 (turnover > SAR 750,000) deadline 31 March 2026; Wave 24 (turnover > SAR 375,000, per ZATCA Governor Decision 287-99-1447 gazetted 26 September 2025) deadline 30 June 2026. Standard B2B/B2G invoices are cleared in real time; simplified B2C reported within 24 hours. Relevant only if evenclo signs Saudi organizers; if so, ZATCA is a bigger integration than ETA (cryptographic stamps, PIH/ICV chaining).

**UAE e-invoicing.** Peppol-based 5-corner model; pilot from 1 July 2026, mandatory for large businesses (≥ AED 50M) from 1 January 2027, remaining VAT-registered businesses from 1 July 2027, B2G from 1 October 2027. Large businesses must appoint an Accredited Service Provider (ASP) by 30 October 2026 (extended from 31 July 2026 per Ministerial Decision No. 56 of 2026). Not urgent unless expanding to UAE; when needed, integrate via an ASP rather than building Peppol.

**Accessibility (WCAG).** UAE government digital services align to WCAG 2.1 AA (TDRA guidelines; UAE Design System 3.0 instructs federal entities to comply at AA level), and the Dubai Universal Design Code mandates 2.1 AA with penalties up to AED 200,000; inaccessible platforms can be disqualified from government contracts. **Recommendation: target WCAG 2.1 AA on the attendee-facing portal and registration flows.** The vanilla-JS admin can lag, but public pages, forms, and the page-builder output must pass. Budget an accessibility audit before any government tender.

### Area 4 — Payments

State of play (Egypt/MENA): Paymob and Fawry dominate Egypt; Kashier and Stripe cover international; Meeza is the domestic card scheme (35M+ cardholders); InstaPay is the fast-growing A2A rail. Tap, Moyasar, HyperPay, PayTabs, Telr, Geidea are Gulf-oriented (Tap/Moyasar Saudi-strong; PayTabs/Telr UAE). Stripe has limited direct Egypt acquiring. Paymob settles weekly to the merchant's bank account and its published card rate starts around 2.75% + EGP 3.

**Adapter priority:** (1) **Fawry** — unlocks cash-preferring and unbanked segments via its 300,000+ service points reaching 54.1M users; highest incremental conversion in Egypt. (2) **Meeza + InstaPay** via a local processor — cheap, trusted, government-aligned, and InstaPay's 0.1% (capped EGP 20) fee is low enough that consumers absorb it. (3) **Tap or HyperPay** — only when signing Gulf clients. Deprioritize Stripe Connect (the local incumbent's weakness; not worth matching).

**Exhibitor product checkout (open item #1) — the critical design decision.** If evenclo collects exhibitor product payments into its own account and remits to exhibitors, it becomes a payment facilitator under CBE rules — requiring a physical Egyptian office, a separate customer-funds account, settlement within 3 working days, EGP-only settlement, a bank partnership, and (for a full PSP license) EGP 10–30M capital and an Egyptian joint-stock company dedicated to payment services. That is out of scope for a solo founder. **Recommendation: use the per-booth direct credentials already in schema (migration 063).** Each exhibitor connects their own Paymob/Fawry account; evenclo routes the buyer straight to the exhibitor's gateway; the exhibitor is merchant of record and owns settlement, refunds, and chargebacks. evenclo only records the order and its status via webhook. Build a dedicated `exhibitor_orders` table (NOT `orders`, which confirms registration and draws from the organizer's invoice run) with its own settlement/refund state machine. Ship a manual-mark-paid path first (mirrors the submission-fees pattern), then wire the per-booth webhook. **Effort: 3–4 dev-weeks.**

### Area 5 — WhatsApp Business Platform

Pricing: per-message since 1 July 2025 (marketing/utility/authentication/service categories, priced by recipient country); from 1 October 2026 service messages become billable at the utility/authentication per-message rate, ending the free-form window — but the 72-hour Click-to-WhatsApp ad entry-point window stays free. Template approval by category still applies. For multi-tenancy: the **Tech Provider embedded-signup flow** (offered by BSPs such as Twilio, Telnyx, Vonage) lets each tenant create and own its own WABA and phone number, with evenclo's backend receiving the WABA/phone IDs — this is the compliant architecture (each organizer's messaging is isolated, billed, and quality-rated separately) and avoids evenclo's number carrying every tenant's spam risk. evenclo's current campaigns feature likely runs through one number/BSP; migrating to per-tenant WABAs is the right medium-term move.

Product surface worth building: **WhatsApp Flows** for registration and lead capture inside WhatsApp (native form completion); **click-to-WhatsApp ads** to open the free window for event acquisition; utility templates for check-in reminders and agenda changes (cheapest category). The Business Calling API is not yet worth it for events. **Effort: embedded signup + per-tenant WABA 2–3 weeks; Flows 1–2 weeks.**

### Area 6 — AI/LLM opportunities

Mapping to evenclo's shape:
- **Match ranking (DEFENSIBLE, BUILD FIRST).** The tagger already produces a shared vocabulary; add a ranking layer on top of `scoreCandidate()` so the system recommends and orders matches, not just tags. This is the feature Swapcard/Grip sell and evenclo is one layer away from.
- **Abstract screening / reviewer matching (DEFENSIBLE for the scientific vertical).** Use the interest tagger to auto-suggest reviewer allocations and flag likely-desk-reject abstracts (advisory, like the de-identification scanner). Fits the "refuses rather than compromises" allocation engine.
- **Lead summarization + natural-language reporting (TABLE STAKES, FAKE CHEAPLY).** One LLM call over lead rows / report buckets; extends the existing chatbot's single-call pattern.
- **Session recommendations (LIGHT BUILD).** Collaborative filtering on registration/session data.
- **Real-time Arabic captioning/translation (DEFENSIBLE, LATER).** Genuinely differentiating for MENA; heavier lift, do after the queue and residency work.

Keep every AI feature on the existing "gated, server-owns-transcript, never on a request path" discipline.

### Area 7 — Scientific/medical specifics

What incumbents offer that evenclo lacks, ranked by actual Egyptian/Gulf demand:
- **CME/CPD credit tracking + Egyptian Health Council / EACMED reporting (HIGH demand, BUILD).** Egyptian medical conferences are accredited (EACMED/Egyptian Health Council) and must report; physicians renew via CME hours (typically 30–50 hours per cycle under EMS/EKB). This is asked for and a global vendor won't localize it. Structured attendance → CME hours → society-format export.
- **E-poster galleries / poster hall (HIGH demand, BUILD).** Standard expectation; evenclo has the pieces (submissions, book of abstracts).
- **Peer-review with proceedings/abstract book (HAVE — improve).** Already strong; the Egyptian Health Council requires abstracts in proceedings, which the book-of-abstracts feature covers.
- **ORCID integration (MEDIUM, BUILD light).** Increasingly expected; low effort (OAuth + import).
- **Plagiarism/similarity checking (MEDIUM, PARTNER).** Integrate a third-party (iThenticate / CrossRef Similarity Check) rather than build.
- **DOI minting / journal-supplement export (LOW demand locally, DEFER/IGNORE).** Matters to Oxford Abstracts' Western journal customers; rarely asked by Egyptian societies.
- **COI/publication-ethics declarations (LOW effort, BUILD).** A form field + gate; cheap credibility.

### Area 8 — Architecture & reliability (solo team on Cloud Run + Cloud SQL)

- **Queue: adopt graphile-worker (or pg-boss).** Both use Postgres SKIP LOCKED — the exact pattern evenclo already trusts for print jobs — so no Redis/Pub-Sub operational burden. graphile-worker can run in the same Node process as the server to keep costs and devops flat, or as a separate Cloud Run job. **Prefer graphile-worker.** Cloud Tasks is a viable alternative if you want managed retries without a worker process, but it adds GCP coupling and loses the "jobs live in the DB you already back up" simplicity. **Effort: 2–3 weeks.**
- **Migration automation:** add to CI, gated on version tag (see Area 2). **3–5 days.**
- **Observability/error tracking:** add Sentry (or GCP Error Reporting) + structured logs + uptime checks. **2–3 days.** Non-negotiable before a large onsite event.
- **Backup/restore + DR:** verify Cloud SQL automated backups + PITR are on; rehearse a restore; document RTO/RPO. **2–3 days.**
- **Load/scale test before large onsite events:** script a check-in-day load profile (burst QR scans + badge prints + push). **3–5 days per major event.**
- **Rate limiting/abuse protection:** add per-IP and per-principal limits on public endpoints (bootstrap, magic-link, chatbot). **3–5 days.**
- **Multi-region/failover for check-in day:** full active-active is overkill. **Recommendation:** a documented warm-standby (read replica in a second region + a runbook to promote) and, critically, offline-first check-in in the mobile app so a network/region blip does not stop the door. The judge-mode local-SQLite-first pattern is the model — extend it to check-in.

### Area 9 — Offline & onsite hardware

- **Badge printing beyond QZ Tray:** the modern path is a local REST agent (PrintBridge-style: POST ZPL to localhost, no Java, no WebSocket/cert dance) or WebUSB (WebZLP) for Zebra; for networked printers, send ZPL/CPCL directly over TCP from a local helper, removing the desktop dependency entirely. Keep QZ Tray as fallback for older printers. **Recommendation: build the local REST agent path.**
- **Kiosk hardware:** self-service check-in in the region typically pairs an Android tablet + a Zebra/Brother thermal badge printer; the Zebra ZC10L is the notable full-color on-site badge printer (3.5"×5.5"). evenclo's kiosk + print-queue already fits this.
- **RFID/NFC:** NFC badges cost from ~USD 1/chip; RFID readers from ~USD 500; per-unit cost drops at 1,000+ and 5,000+ volumes. **Verdict: support NFC opportunistically (tap-to-connect and access control) but do not require it.** For most EGP 30k–50k events, QR is sufficient; offer NFC as a premium add-on for large trade shows.
- **Rental economics in Egypt:** [FLAG — specific Egyptian rental pricing could not be verified from available sources; treat as a research gap and price against local AV/IT rental vendors before quoting].

### Area 10 — Genuinely differentiating features (not parity-chasing)

Things a global vendor structurally cannot or will not do for Egypt/MENA:
1. **EGP-native, local-rail-first checkout with Fawry cash and InstaPay** — global vendors default to Stripe/cards; this wins on conversion for real Egyptian audiences.
2. **ETA e-invoicing built in** — turns a compliance headache into a selling point; no global suite localizes this.
3. **Arabic-first scientific submissions with Egyptian Health Council / EACMED CME reporting** — a vertical wedge into medical societies (CardioAlex, ESNT-type events) that incumbents serve only in English with PowerPoint clinical cases.
4. **WhatsApp-native everything** (registration via Flows, reminders, lead capture) — the actual comms channel in MENA, not email.
5. **Gulf-hosted data residency (Doha) with a PDPL compliance pack** (DPO template, cross-border license support, local representative) — sell the compliance posture as a product.
6. **Offline-first onsite** included, not an add-on — the local incumbent's weakness and a global vendor's upsell.
7. **Real-estate 3D vertical** — already built; a genuinely unusual differentiator for property-launch events, which are big in Egypt/Gulf.

## Recommendations (staged)

> **Corrected against the repo, August 2026.** Five items below were already
> built when this report was written; they are struck from the queue with the
> evidence, not silently dropped. Migrations 066–071 are applied to production.

**Already done — removed from the queue:**
- ~~Migrate me-west1 → me-central1~~ — `cloudbuild.yaml:43` deploys to me-central1 against Cloud SQL `evenclo-app:me-central1:evenclo-db-central`; `scripts/region-move-buckets.sh` moves the GCS buckets. **Only the me-west1 teardown is left** (`cloudbuild.yaml:52` still reads "once me-west1 is gone").
- ~~Rate limiting on public endpoints~~ — `bot-protection.js` (`rateLimit`, `rateLimitMiddleware`, honeypot) is wired into 17 routers including the chatbot, every magic-link endpoint and all three mobile sign-ins.
- ~~Per-tenant WhatsApp WABAs~~ — `routes/whatsapp-connect.js` is the full Tech Provider embedded-signup flow; `tenant_whatsapp_connections` holds per-tenant creds and `whatsapp.js:426` routes inbound webhooks by `waba_id`.
- ~~Match ranking~~ — `matchmaking.js:136 rankCandidates()` already ranks with weights and reasons. The AI is a tagger *by design*: rules explain themselves in a sentence and work on day one with no history. An LLM ranker is a different proposal, not a missing layer.
- ~~Seats table~~ — rejected on the record in `migrations/032_seating.sql:8`: derived seats make resizing a table a validation check instead of a row reconciliation. Revisit only if held/blocked/accessible seating is actually sold.

**Stage 0 — Do before any tender (blockers):**
- Decommission the me-west1 stack (Cloud Run service, Cloud SQL instance, `database-url` secret version) and drop the dual-secret note in `cloudbuild.yaml`. Benchmark: no Egyptian/Gulf attendee PII resident in Israel, and one region left to reason about.
- Stand up PDPL compliance pack: appoint/plan a local Egyptian representative, DPO where applicable, cross-border transfer license application when the PDPC portal opens, 72-hour breach process. Benchmark: able to answer a tender's data-protection section truthfully.
- ETA e-invoicing structured-data export. Benchmark: an organizer can file evenclo-issued invoices with ETA.
- WCAG 2.1 AA on attendee-facing portal/registration. Benchmark: passes an external audit.

**Stage 1 — Reliability first, then revenue (next 1–2 quarters):**
- Error tracking + backup rehearsal + uptime checks. Nothing exists today — `package.json` has no error reporter at all. This is hours of work and it is the difference between knowing and not knowing on check-in day.
- Provision Cloud Scheduler for the three `/internal/cron/*` endpoints and make the opportunistic fallback self-disabling. **Not a queue library.** The fallback at `server.js:299` is already fire-and-forget and calls `next()` immediately, so it never blocks a request — the real cost is DB/CPU contention on the serving instance. Scheduler + a kill-switch removes that for an afternoon's work; graphile-worker is what you buy *after* that measurably fails, and it wants a second process, which is the devops the original recommendation claimed to avoid.
- Migration runner in CI, gated on a version check.
- Exhibitor product checkout on `exhibitor_orders` with per-booth direct credentials + manual-mark-paid first.
- Fawry adapter; then Meeza/InstaPay via local processor.

**Stage 2 — Differentiation (following quarter):**
- WhatsApp Flows for registration and lead capture (per-tenant WABAs already ship, so this is the whole remaining item).
- CME/CPD tracking + Egyptian Health Council/EACMED reporting; e-poster gallery; ORCID.
- Local REST agent for badge printing; extend offline-first to check-in.

**Stage 3 — Expansion (when clients pull):**
- ZATCA (Saudi) and UAE ASP integrations; Gulf payment adapters (Tap/HyperPay).
- Arabic real-time captioning/translation.
- Meta Ads token refresh (open item #2 — trivial once one /internal/cron endpoint is added); iOS (open item #3 — needs an Apple developer account).

**Dropped — these argue against decisions the codebase makes deliberately:**
- **Lead webhook envelope.** Receivers parse the bare payload today (`lead-retrieval.js`), so this breaks live integrations to buy versioning parity nobody has asked for. Add it when a receiver asks.
- **Points ledger.** Every scored action is already a timestamped row; a ledger is a second copy needing a backfill per running event and drifting the first time a row is deleted. Add it when a scoring dispute actually needs auditing.

**#8, resolved 2026-08-12: Puppeteer.** The agent takes raw printer bytes and
nothing on the server produced any, because `htmlToPdf` threw `NO_PDF` without
Puppeteer. Now installed, using Debian's `chromium` rather than Puppeteer's own
download (apt resolves the shared libraries slim needs, and the image carries
one browser instead of two), with `fonts-noto-core` because `node:20-slim` ships
no fonts and Arabic would otherwise print as tofu. Cloud Run moved to 2Gi/2vCPU
— Chromium does not fit in the 512Mi default, and an OOM there kills the
instance rather than just the PDF.

Cost: a much larger container. Benefit: every existing badge template prints
unchanged, and the agent is useful immediately.

The kiosk now prints through the agent when one is configured, and falls back to
QZ Tray otherwise — opt-in per machine, because a desk that already works must
not be broken by a deploy. The ZPL path stays available later for high-volume
desks that want the desktop gone entirely; it is no longer on the critical path.

**Unverified:** there is no Docker on the dev machine and no printer, so the
image build, the first real PDF and the first real print are checked onsite.
Setup on a desk machine is:

```
node tools/print-agent.mjs --token=<secret>
```
then *Local printer…* in the kiosk, giving `http://127.0.0.1:17777`, the same
token, and `tcp://<printer-ip>:9100` (or `printer:<name>` for a USB queue).

**Thresholds that change the plan:** if a Saudi client signs → ZATCA + Dammam region move up. If a large (>3,000) onsite event is booked → load testing, warm standby, and NFC become Stage 1. If exhibitor-product GMV grows enough that exhibitors demand consolidated settlement → revisit the CBE payment-facilitator license (major undertaking; likely partner with a licensed PSP rather than build).

## Roadmap Table (ranked by commercial impact per unit of effort)

Work top-down. Everything above the blocked line is codeable today with no
external account, partner or vendor; everything below waits on somebody else.

| # | Recommendation | Why now | Effort (solo dev-weeks) | Dependency / blocker | Tier |
|---|---|---|---|---|---|
| ~~1~~ | ~~Error tracking + backups rehearsal + uptime checks~~ | **DONE 2026-08-12.** `error-reporting.js` on all three handlers; `/healthz` + uptime check; PITR enabled (7d) and a restore rehearsed to a throwaway clone — **RTO 8m11s**, 133 tables, data intact | — | — | ✅ |
| ~~2~~ | ~~Cloud Scheduler + self-disabling fallback~~ | **DONE 2026-08-12.** The Scheduler API had **never been enabled** — the opportunistic fallback was the only thing sending scheduled email and campaigns in production. 3 jobs live against `api.evenclo.com`, verified 200 | — | — | ✅ |
| ~~3~~ | ~~Migration automation in CI~~ | **DONE 2026-08-12.** `scripts/migrate.mjs` + a Cloud Build step between push and deploy; production baselined at 53 recorded migrations | — | — | ✅ |
| 4 | Decommission the me-west1 stack | Israel hosting is a deal-blocker; the move is done, the teardown is not. `evenclo-db` (me-west1) is still RUNNABLE | 0.25 | confirm no traffic on the old service | **Deal prerequisite** |
| 4b | Rotate `cron-key` | The value was echoed to a terminal on 2026-08-12 during setup | trivial | none | P1 |
| ~~5~~ | ~~Exhibitor checkout~~ | **DONE 2026-08-12.** `exhibitor_orders` (072) + `exhibitor-orders.js`; per-booth gateway, manual-mark-paid first, refunds recorded not executed. Closes open item #1 | — | — | ✅ |
| ~~7~~ | ~~E-poster gallery~~ | **DONE 2026-08-12.** Migration 073 + `routes/posters.js` + `poster-gallery.js`; visibility is a query rule, off by default, attendees-only by default | — | — | ✅ |
| ~~8~~ | ~~Local REST agent badge printing~~ | **DONE 2026-08-12.** `tools/print-agent.mjs`, Puppeteer + chromium in the image, a single-badge `badge.pdf` route, and `badge-kiosk.html` printing through the agent with QZ Tray as fallback. Opt-in per machine | — | — | ✅ |
| ~~6~~ | ~~Offline-first check-in~~ | **DONE 2026-08-12** (in `../evenclo-mobile`, uncommitted — see below). The front door was already offline-first; the gap was SESSION check-in, which called the API directly. Now queued, drained per room, and pushed automatically on reconnect | — | — | ✅ |
| ~~9~~ | ~~Session recommendations~~ | **DONE 2026-08-12.** Migration 074 + `session-recommendations.js` + an organiser picker in the session editor. Rules on the shared interest vocabulary, not collaborative filtering | — | — | ✅ |
| — | **↓ blocked on an external party ↓** | | | | |
| 10 | ETA e-invoicing structured export | Live legal obligation; tender ask | 3–4 | ETA API access + legal call on taxpayer-of-record | **Deal prerequisite** |
| 11 | WCAG 2.1 AA on attendee portal | Government/multinational tender gate | 2–3 | external audit (self-assessment doesn't answer a tender) | **Deal prerequisite (gov)** |
| 12 | PDPL compliance pack | Enforceable 31 Oct 2026 | n/a — not code | Egyptian counsel + PDPC portal | **Deal prerequisite** |
| 13 | Fawry payment adapter | Highest conversion lift in Egypt | 2 | Fawry merchant onboarding | P1 |
| 14 | CME/CPD + EHC/EACMED reporting | Medical-society wedge; un-localizable by globals | 2–3 | society format specs from a real client | P1 |
| 15 | WhatsApp Flows registration | Native MENA acquisition | 1–2 | Meta Flows approval | P2 |
| 16 | Meeza + InstaPay via local processor | Trusted domestic rails | 2–3 | processor partner | P2 |
| 17 | ORCID integration | Expected in scientific | 0.5–1 | ORCID OAuth registration | P3 |
| 18 | Meta Ads token refresh (open item #2) | One cron endpoint from working | 0.25 | Business Portfolio verification | P3 |
| 19 | NFC/RFID support | Premium onsite for large trade shows | 2–3 | hardware | P3 (nice-to-have) |
| 20 | Arabic real-time captioning | Differentiating, heavier lift | 4+ | ASR/MT vendor | P3 |
| 21 | ZATCA / UAE ASP / Gulf gateways | Only when Gulf clients sign | 4+ each | client demand | P3 |
| 22 | iOS builds (open item #3) | Gated on Apple account | 1–2 | Apple developer account | P3 |

## Caveats
- **Egyptian onsite hardware rental economics** could not be verified from available sources — price against local vendors before quoting.
- **PDPC licensing portal timing** (expected ~mid-June 2026) and exact fee tiers are from secondary legal summaries; confirm with Egyptian counsel before relying on dates. Sources vary by a day on the Regulations' in-force date (1 vs 2 November 2025) and grace-period end (31 October vs 1 November 2026) — the same window either way.
- **evenclo's current WhatsApp architecture** (single number vs per-tenant) is inferred from the inventory, not confirmed; validate before scoping #13.
- Effort estimates are order-of-magnitude for one experienced developer and assume no major refactors surface.
- ZATCA/UAE timelines and thresholds are current as of the sources' 2026 dates but e-invoicing deadlines in the region have historically slipped (UAE's large-business ASP deadline already moved from 31 July to 30 October 2026); reconfirm before committing.
- vFairs is treated purely as a public competitor per the constraint; no vFairs-internal knowledge is used anywhere in this report.