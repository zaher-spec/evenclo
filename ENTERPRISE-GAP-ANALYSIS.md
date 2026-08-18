# evenclo Enterprise Gap Analysis — with verification and a phased plan

**Status:** Part I is the analysis as received. Part II checks its factual claims
against the running system and the repository. Part III is the implementation
plan, sequenced.

**Read Part II before acting on Part I.** Four of the report's claims are wrong,
including its headline P0, and two of them make the work *cheaper* than the
report assumes. One correction makes a different problem *more* urgent than
anything the report lists.

---

# Part I — The analysis as received

*(reproduced unchanged; see the original for the full competitor comparison and
citations)*

Its structure: certifications are table stakes and evenclo has none; the hosting
region is a latent catastrophe; identity is the fastest deal-blocker; reliability
posture is undocumented; integrations are shallow; Egyptian regulatory specifics
are both risk and moat. It ranks three true deal-blockers — (1) data residency,
(2) SSO + audit logging, (3) an attestation story with a signable DPA — and
judges that a solo developer can clear the MENA enterprise bar in 6–9 months.

**That judgement is sound and the prioritisation is right.** What follows
corrects the inputs, not the reasoning.

---

# Part II — Verification against the running system

Each item below was checked against the deployed infrastructure or the source,
not against documentation. Evidence is cited so it can be re-checked.

## C1. The headline P0 is wrong. Production is not in Israel — but there is probably still a database there.

The report's first recommendation is to treat `me-west1` (Tel Aviv) as a P0 and
migrate off it. **That migration has already happened.**

- `cloudbuild.yaml:114` — `--region=me-central1`. Every deploy for both
  environments targets it.
- `cloudbuild.yaml:119` — Cloud SQL is
  `evenclo-app:me-central1:evenclo-db-central`.
- Confirmed live this session: `gcloud run services describe evenclo-api
  --region=me-central1` returned the serving revision `evenclo-api-00023-56x`
  at 100% traffic, and `evenclo-api-dev` likewise. A wrong region returns an
  error, not a revision.

`me-central1` is **Doha, Qatar** — a Gulf region, which the report itself says
"likely suffices" for pan-MENA private enterprise. So the expensive part of D1
is already paid.

**The real exposure is the part nobody finished.** `cloudbuild.yaml:120-123`
says, verbatim:

> `database-url-central`, not `database-url`: the me-west1 stack still reads
> `database-url:latest` and must keep working as the rollback target until it is
> torn down.

A rollback target that still resolves a database URL is a **live Cloud SQL
instance in Tel Aviv holding a copy of production data** — plus its automated
backups, plus whatever sits in the old region's Artifact Registry and asset
bucket. For the buyer the report is describing, "we migrated but the old copy is
still running as a fallback" is materially the same answer as "we host in
Israel", and it is a worse one in a due-diligence questionnaire because it reads
as an uncontrolled copy.

**This is the correct P0, and it is a decommissioning task, not a migration.**
Definite end state, days not months. It cannot be checked from this session —
gcloud auth expired mid-analysis — so it is the first thing in Phase 0.

## C2. Staging exists. It was also never fully exercised, which is the more interesting fact.

The report states "no staging/QA". There is a complete second deployment:
`evenclo-api-dev` on `*.dev.evenclo.com`, its own database, its own secrets
(suffixed `-dev`), its own asset bucket, deployed from the `dev` branch off the
same `cloudbuild.yaml` by substitution rather than a forked config. Documented in
`docs/STAGING.md`. Three deploys went through it during this session.

**But** — found today — its asset bucket had never been granted
`storage.objects.create` for the service account. Every image upload on staging
had failed since the environment was created, and nobody had noticed, because
nobody had ever uploaded an image there.

So the report's *fact* is wrong and its *conclusion* survives intact: the
environment exists, and the discipline of exercising it does not. An enterprise
auditor will ask for evidence that staging is used, not that it exists. That
evidence does not currently exist either.

## C3. Migrations are not manual, and have not been for some time.

The report states "manual migrations applied directly to prod Cloud SQL". They
run in Cloud Build, between the image push and the deploy:

- `scripts/migrate.mjs`, ~150 lines over `pg`. `schema_migrations` records
  filename + checksum; a `pg_advisory_lock` held for the run stops two
  concurrent deploys both applying; each migration commits on its own so a
  half-failure resumes; a file edited after being applied is a hard failure;
  checksums normalise CRLF because the repo is written on Windows and built on
  Linux.
- A failed migration fails the build step, and Cloud Build stops — so a bad
  migration produces *no deploy* rather than a schema ahead of its code.
- Asserted with no database by `scripts/test-migrate.mjs`.
- Observed today: `migrate: applied 081_venue_map.sql` / `applied 1
  migration(s)` in the production build log for `v3.6.0`.

I2 in the report therefore shrinks to its staging half, which per C2 also
already exists. **I2 is effectively done** and should be re-scoped to "produce
evidence that it is done" — which is a control narrative, not engineering.

## C4. Audit logging exists. Coverage is 5 routers out of 52.

The report states "no audit logging anywhere". There is an `audit_log` table
with exactly the right shape — `tenant_id, event_id, user_id, action,
target_type, target_id, meta` — written by `routes/exhibit-admin.js`,
`routes/invitations.js`, `routes/registrants.js` and two others, through three
near-identical private copies of an `audit()` helper.

Measured: **52 routers declare a mutating route; 5 write to `audit_log`.**

This changes D3 from "build an audit trail" to three much smaller jobs: lift the
helper into one shared module, extend it to the remaining mutating routes, and
add the two properties an auditor asks about — append-only enforcement and an
export. The schema decision, which is the part that is expensive to get wrong,
was already made correctly. **D3 is perhaps a third of the effort the report
implies.**

## C5. "Reactive security fixes, no systematic AppSec" is the wrong read.

The report infers from one stored-XSS fix that there is no systematic AppSec
practice. The codebase evidence points the other way — this project's habit is
to fix a *class* at one point and then enforce it with a test that walks the
source:

- `script-json.js` — the `</script>`-in-JSON injection class, fixed once and
  used by **17 modules**; no renderer is allowed a bare `JSON.stringify`.
- `scripts/test-review-fence.mjs` — walks `routes/review.js` and fails if any
  query names the author table, if a file query loses its kind filter, or if the
  file stream reaches for a real filename. Double-blind review enforced in SQL,
  not in a template.
- `scripts/test-payment-fence.mjs` — fails if an organizer-facing query loses
  `exhibitor_id IS NULL`, and equally if a webhook lookup gains it.
- `scripts/test-webhooks.mjs` — SSRF fence, plus fails if any declared topic has
  no `fireWebhooks` call.

That is a stronger control culture than most vendors holding a Type II. It is
also **invisible to a buyer**, which is the actual problem: none of it is
documented in a form procurement reads.

What is genuinely missing and should be named as such: **no dependency/CVE
scanning, no third-party penetration test, no published vulnerability disclosure
policy.** Those three, not "systematic AppSec".

## C6. Monitoring exists. The health check has never been reachable.

`error-reporting.js` is the single error sink, wired into the Express error
handler, `unhandledRejection`, `uncaughtException` and `sendRawEmail`. It writes
one line of JSON per error with the stack inside `message` and the
`ReportedErrorEvent` marker, because Cloud Run splits stderr on newlines and a
raw `console.error(err)` scatters a stack across a dozen ungrouped entries. It
proved itself today: the staging bucket failure came back as one readable entry
naming the permission, the bucket and the object path.

But `GET /healthz` — which runs `SELECT 1` on purpose, so a probe cannot stay
green while Postgres is unreachable — **is intercepted by Google's edge**, which
returns its own branded 404. The container never sees the request. Verified on
both environments. Any uptime check aimed at it measures Google's error page.

This is documented in `CLAUDE.md`, has a one-line fix (rename the route), and
nobody has made it. It is the cheapest item in this entire document and it is a
precondition for the status page in I1.

## C7. The queue criticism is right in substance, overstated in kind.

"No queue" is accurate: `processScheduledEmails` and `dispatchDueCampaigns` run
from `/internal/cron/*` and opportunistically from request traffic.

But the report calls it "a resilience and **correctness** risk". Correctness is
already handled: the WhatsApp dispatcher claims rows `FOR UPDATE SKIP LOCKED`
and skips already-messaged recipients, and the badge print queue does the same,
so concurrent or retried runs do not double-send. The accurate charge is
narrower and still worth fixing: **no retry with backoff, no dead-letter, no
visibility into what failed to send.** That is what makes an SLA claim
unsupportable, not double-sending.

## C8–C9. Confirmed as reported.

- **No SSO, no MFA.** Zero occurrences of SAML, OIDC, OpenID, TOTP or
  `authenticator` in the source. Tenant auth is password + JWT with
  `roleGate` re-reading the role and `is_active` from the database per request —
  a good RBAC foundation, as the report says, and no second factor on top of it.
- **iOS absent.** Both Expo apps are Android-APK-only; there is no Apple
  Developer account, so iOS is not merely unbuilt but unverifiable.
- **No SOC 2, no ISO 27001, no pen test, no VDP, no DPA pack, no SLA, no status
  page, no named CRM connector.** All correct.

## Net effect on the report's estimate

| Report item | Verified state | Effect on plan |
|---|---|---|
| D1 residency | Already in Doha; old Israel stack likely still live | **Re-scoped** — decommission, not migrate. Cheaper, still P0 |
| D2 SSO/MFA | Absent, as stated | Unchanged |
| D3 audit log | Table + shape exist; 5/52 coverage | **~⅓ the effort** |
| D4 DPA/policies | Absent, as stated | Unchanged |
| D5 attestation | Absent; controls stronger than assumed | Unchanged cost, **shorter remediation** |
| I1 reliability | `/healthz` unreachable — blocks status page | One-line unblock first |
| I2 staging/migrations | **Both already exist** | Re-scope to evidence |
| I4 queue | Right, but correctness already handled | Narrow to retry/DLQ/visibility |

The report's 6–9 month estimate stands. The savings in D1/D3/I2 are roughly
offset by the decommissioning work C1 uncovers and by pen-test remediation.

---

# Part III — Phased implementation plan

Sequenced so that each phase ends in something a buyer can be *shown*, and so
that nothing blocks on a thing not yet done. Effort is solo-developer weeks of
focused work, not elapsed time; the attestation phases are gated by calendar,
not by effort.

---

## Phase 0 — Stop the bleeding (this week, ~2 days)

Everything here is hours of work and removes exposure that exists right now.
None of it needs a decision.

**Status as of 18 Aug 2026: Phase 0 is COMPLETE.** me-west1 is empty and
verified so; the subprocessors page and the fully-filled privacy policy are
live; the dependency gate is proven in CI. One forward reference: the privacy
page names "evenclo, Cairo, Egypt" as operator — a trading name to be replaced
with the registered entity when Phase 4.1 produces one.

| # | Action | Status |
|---|---|---|
| 0.1 | **Inventory the `me-west1` footprint.** | ✅ **Done (18 Aug), and the news is good: there is no Tel Aviv database.** The only Cloud SQL instance in the project is `evenclo-db-central` (me-central1, backups + PITR on); the old instance was already deleted, and Cloud SQL backups die with their instance. Both Cloud Run services: me-central1. All four data buckets: ME-CENTRAL1. The `cloudbuild.yaml` "rollback target" comment was stale and has been rewritten. **The entire remaining footprint is two items with no customer data in them:** ① Artifact Registry repo `evenclo` in me-west1 — 2.7 GB of pre-migration Docker images; ② Secret Manager secret `database-url`, whose last version names the deleted `me-west1:evenclo-db` instance. Verified unreferenced: prod mounts `database-url-central`, staging `database-url-dev`, scheduler jobs hit HTTP endpoints |
| 0.2 | **Decommission it.** | ✅ **Done (18 Aug).** Both deletes run by the owner and verified: the me-west1 registry and the `database-url` secret return NOT_FOUND, and a region-wide listing of me-west1 is empty. **The residency answer is now one word: Doha** |
| 0.3 | **Rename `/healthz`.** | ✅ **Was already done** — `server.js:262` serves `/_healthz`; verified live returning `{"ok":true}` on `dashboard.evenclo.com` and staging. `CLAUDE.md`'s "currently unreachable" section was stale and has been rewritten. Still open: point an actual uptime monitor at it (needs gcloud → Phase 2.1) |
| 0.4 | **Write the subprocessor list.** | ✅ **Live (18 Aug)** — `evenclo.com/subprocessors.html` returns 200: GCP (Doha, named), Firebase, Paymob (with the "card numbers never touch evenclo" statement), Mandrill, Meta, **Anthropic** (the chatbot and both AI features, honestly described), CDNs. Linked from privacy §7; the privacy page's `[PRIMARY REGION]` placeholder and missing-Anthropic row are fixed and deployed with it |
| 0.5 | **Enable dependency scanning.** | ✅ **Done** — `npm audit fix` cleared the 1 high (`fast-xml-parser`) and 1 low; a new Cloud Build step runs `npm ci && npm audit --omit=dev --audit-level=high` and fails the build on high/critical (verified passing on the current lockfile, and it *would* have failed an hour earlier on the fast-xml-parser advisory); `.github/dependabot.yml` added, weekly, grouped minor/patch. Accepted risk, documented in the build step itself: 5 moderates, all the `uuid <11.1.1` buffer-bounds advisory inside `@google-cloud/storage`'s chain, not exploitable here and "fixable" only by a two-major downgrade |
| 0.6 | **(Found during execution) Fix the live privacy policy.** The published page showed literal `[PRIMARY REGION]`, `[LEGAL ENTITY NAME]`, `[REGISTERED ADDRESS]`, `[DPO OR RESPONSIBLE PERSON]` placeholders, and its provider table omitted Anthropic — a real accuracy gap, since the chatbot and AI features do send data there. | ✅ **All placeholders gone from the live page (18 Aug):** region `me-central1` (Doha), Anthropic row, entity "evenclo, Cairo, Egypt", DPO Zaher Asaker / privacy@evenclo.com. **Note for Phase 4.1:** "evenclo" is a trading name pending the legal entity — when the company registers, the operator line and postal address on this page must be updated to the registered name and address, and the DPO formally appointed per PDPC rules (4.2) |

**Unblocks:** every residency question in a questionnaire; the status page (I1);
the "do you scan dependencies" question that appears in every SIG.

> 0.2 remains the one item with a hard deadline attached to nothing but risk.
> Until it is done, the honest answer to "where is our data" is "Doha, and
> possibly also Tel Aviv".

---

## Phase 1 — Identity and the trail (weeks 1–6, ~4 weeks effort)

**Status as of 18 Aug 2026: built, tested dry, on staging pending device-free
verification.** What shipped, against the plan:

- **1.1 SSO** — WorkOS SAML/OIDC via native fetch (no SDK), mounted only when
  `WORKOS_API_KEY`/`WORKOS_CLIENT_ID` exist, so the deploy is inert until the
  account is created and the keys land in Secret Manager. No JIT provisioning;
  `enforce` exempts owners as break-glass; connection-mapping UI in the
  employee console. `scripts/test-sso.mjs`: 9 assertions, no network.
  **Open: create the WorkOS account, paste keys, add to cloudbuild secrets.**
- **1.2 MFA** — stdlib RFC 6238 TOTP (`totp.js`, pinned to the RFC's own test
  vectors), enrol-on-next-login for owner/admin via a 5-minute half-ticket,
  QR from the existing qrcode dep, seed AES-enveloped under PAYMENT_ENC_KEY.
  Break-glass: owner resets staff, employee resets owners. Self-serve optional
  enrolment for other roles. Zero new dependencies.
- **1.3 Audit** — re-scoped per C4 and then re-scoped again during build:
  coverage became a **middleware** (`audit.js#auditTrail` on both admin
  prefixes, one row per successful mutating request, bodies never captured)
  rather than ~330 hand edits, so a route added next year is covered the day
  it lands. The five private helpers collapsed onto one writer; team.js and
  admin.js (the two privilege-granting routers that wrote nothing) now write
  rich entries; the table is append-only via trigger; the reader is admin-only
  with CSV export. `scripts/test-audit-coverage.mjs`: 12 assertions holding
  the mounting order, the skip list and the one-writer rule.
- **Riding along:** the case-sensitive-login lockout bug fixed; dead
  `accept-invite.html` deleted; tenant JWTs now carry an `aud` claim (issued,
  not yet verified — tightening waits for the 30-day token rotation).


The two engineering deal-blockers, plus the audit work that C4 made cheap.

**1.1 SSO — SAML 2.0 + OIDC for organizer/team accounts.** Buy, do not build:
WorkOS or Scalekit against Okta/Entra/Google. Scope to `users` (tenant staff)
only — the exhibitor, speaker, submitter, reviewer and attendee principals stay
on their existing magic-link/OTP flows, which are *better* than passwords and
are not what procurement is asking about. Existing `roleGate` role mapping is
kept; SSO supplies identity, not authorisation.
*Exit:* a test Okta tenant signs in to a real dashboard account; SSO can be
forced per tenant.

**1.2 MFA for password accounts.** TOTP, enforced for `owner` and `admin`.
Needed even with SSO, because not every tenant will federate.
*Exit:* an admin without a second factor cannot reach `/dashboard/api`.

**1.3 Audit logging to full coverage.** Lift the three private `audit()` copies
into one module. Extend to every mutating route across the 52 routers —
mechanically, and enforced the way this codebase already enforces things: a
`scripts/test-audit-coverage.mjs` that walks `routes/` and fails when a mutating
route has no audit call, exactly as `test-webhooks.mjs` fails on a topic nobody
fires.
*Exit:* the coverage test passes at 52/52; `REVOKE UPDATE, DELETE` on
`audit_log` for the application role; a CSV export endpoint behind `can.admin`.

**Unblocks:** the majority of enterprise security questionnaires. Combined with
Phase 0, this is the point at which evenclo can *enter* a procurement process
rather than be screened out of it.

---

## Phase 2 — Provable operations (weeks 4–12, ~4 weeks effort, overlaps Phase 1)

Nothing here is hard; all of it is currently unclaimable because it is
undocumented or unmeasured.

**2.1 Reliability posture.** Publish a **99.5%** SLA with service credits — not
99.9%, and explicitly not 99.99%, which needs multi-region active/active this
stack does not have. Public status page (Better Stack / Instatus, ~$20/mo)
driven by the renamed health check from 0.3. Uptime alerting to a phone.
*Exit:* a published SLA page, a public status page with 30 days of history.

**2.2 RPO/RTO, tested.** Cloud SQL automated backups plus PITR gives RPO ≤5
minutes; state RTO ≤4 hours. The number that matters is not the setting, it is
the **restore drill**: restore to a scratch instance, point staging at it, prove
it works, write down how long it took.
*Exit:* a dated restore-drill record. Repeat quarterly — auditors ask for the
second one.

**2.3 Queue.** Cloud Tasks for scheduled email, campaign dispatch, webhook
delivery and badge print jobs. Per C7 the correctness properties already exist;
what this adds is **retry with backoff, a dead-letter queue, and a failure you
can see**. Without it, 2.1's SLA is not defensible.
*Exit:* a poisoned webhook target lands in the DLQ and is visible, rather than
disappearing into a fire-and-forget call.

**2.4 Third-party penetration test.** ~$5k–$20k. Book it *after* Phase 1, so
SSO and audit logging are in scope, and *before* the Type I window opens so
remediation lands inside it.
*Exit:* a report, a remediation log, and a published VDP with a contact address.

**2.5 The control narrative for what already exists.** Write down C3, C5 and the
staging environment as controls: automated migrations with checksums and a lock,
source-walking fence tests, a separate pre-production environment. This is
documentation of work already done and is the cheapest evidence in the programme
— but per C2, also start actually *using* staging in a way that leaves a trail.

---

## Phase 3 — Attestation (weeks 8–30, calendar-gated)

**3.1 Compliance automation platform on day one of this phase** (Vanta / Drata /
Sprinto, ~$5k–$15k/yr). The report is right that this is the highest-leverage
spend for a solo team; it turns the evidence programme from a project into a
dashboard.

**3.2 The policy pack** — InfoSec, Access Control, Incident Response, BCDR,
Change Management, Vendor Management, Risk Assessment, plus SDLC and Data
Retention. Templates from the platform, edited to describe what is actually
done. ~1 week.

**3.3 DPA + Egypt/GDPR-aligned terms**, signable within two weeks of a buyer
asking. Pairs with the 0.4 subprocessor list.

**3.4 SOC 2 Type I** — 3–4 months from engagement. Then the **Type II
observation window** (6 months minimum) runs in the background while Phase 4 and
5 proceed. Budget $25k–$80k all-in for year one.

**3.5 ISO 27001 track in parallel** *only if* the pipeline contains a Gulf
sovereign or multinational buyer. For Egyptian domestic deals it is not the
constraint — see the decision table below.

**Exit:** a Type I report, and a dated Type II commitment that can be put in
writing.

---

## Phase 4 — The local moat (parallel, legal-led, weeks 4–24)

Runs alongside Phases 2–3 because it is mostly not engineering, and it is where
evenclo has an advantage no Western incumbent can copy quickly.

- **4.1 Egyptian legal entity.** Required for CAPT tenders under Law 182/2018
  and for local-content preference. Long lead time — start early.
- **4.2 PDPC licensing + appointed DPO.** Both controller and processor must be
  licensed. Portal expected ~mid-June 2026; enforcement 31 Oct 2026. Entities
  under 100k records are exempt from licence fees.
- **4.3 ETA e-invoicing.** JSON/XML with UUID and e-seal, real-time submission,
  5-year archive. The threshold drop to EGP 250k from 1 Jan 2026 widens who
  needs it. ~3 weeks engineering.
- **4.4 Egypt-local hosting option.** Only if the pipeline actually contains
  Egyptian government. PDPL does **not** mandate in-country hosting — Doha plus
  a transfer-safeguards story may be sufficient for private-sector buyers.
  Decide against a named deal, not speculatively.
- **4.5 Bus-factor pack.** Source-code escrow, a named backup engineer on
  retainer, a business-continuity statement, cyber/tech E&O insurance. Cheap,
  and per the report this is the objection most likely to kill a solo-vendor
  deal regardless of features.

---

## Phase 5 — Deferred, in the order they should be picked up

1. **Named Salesforce connector**, then HubSpot. The `/api/v1` tenant-key API
   and signed webhooks are already the right substrate; what is missing is a
   vendor-maintained connector, because buyers discount "available via Zapier".
2. **SCIM 2.0.** Follows SSO naturally; needed only for large multinationals.
3. **iOS.** Apple Developer account, then both apps. Credibility for VIP
   attendee apps; not a gate in MENA.
4. **Virtual/hybrid** — integrate Zoom/Teams, do not build streaming.
5. **BI/warehouse export** — scheduled CSV to GCS, then BigQuery.
6. **WCAG 2.2 AA + VPAT** — pull forward immediately if a government or
   education tender appears; otherwise deferred.
7. Portfolio/budgeting/venue sourcing, French localisation, Marketo/Dynamics.

---

## What changes the plan

| If the first enterprise target is… | Then |
|---|---|
| **Mid-market MENA corporate / PCO** | Phases 0–2 plus a DPA are usually enough to enter procurement. Type I is a nice-to-have. |
| **Egyptian government** | Phase 4 outranks Phase 3. Local entity + PDPC licensing + Egypt hosting beat SOC 2 every time. Add WCAG/VPAT. |
| **Gulf sovereign / multinational** | Pull **ISO 27001 and SCIM into deal-blocker status**, expect a 99.9% SLA demand — which means revisiting 2.1 and probably a multi-region posture. |
| **A buyer who asks for a Type II today** | Answer with Type I + dated commitment. Do not promise a Type II date shorter than the observation window; the observation window cannot be compressed. |

## Sequencing rationale, in one line each

- **Phase 0 before everything** because it removes live exposure and costs days.
- **Identity before attestation** because SSO and audit logging are in the Type I
  scope; doing them after means auditing controls you are about to replace.
- **Pen test after Phase 1, before Phase 3** so remediation lands inside the
  observation window rather than reopening it.
- **Queue before SLA** because an SLA over fire-and-forget delivery is a claim
  you cannot support.
- **Phase 4 in parallel** because its long poles are legal lead times, not
  engineering, and they do not compete for the same hours.

## Two honest caveats

1. **This plan assumes the pipeline is MENA.** Every trade-off above — 99.5%
   over 99.9%, Type I over ISO 27001, deferring WCAG — inverts for a US or EU
   buyer. Do not run this plan against a US pipeline.
2. ~~Phase 0 item 0.2 is unverified.~~ **Resolved 18 Aug by the live
   inventory:** the inference from `cloudbuild.yaml` was wrong in the right
   direction — the Tel Aviv database was already deleted, not still live. What
   remains in me-west1 is an old image registry and a dead secret, neither
   holding customer data. Once the two deletes in 0.2 run, the residency answer
   is clean and this document's C1 correction can be cited as evidence of it.
