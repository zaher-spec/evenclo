# Backend map: workflows, complexity, client experience

Written 2026-11-17 from the code at `b8d76f2`. Method: route/size/query metrics over `routes/*.js`
(86 files, ~34.5k lines) and the root modules (~51k lines), the graphify god nodes, and a line-by-line read of the
money paths (`routes/public.js`, `routes/tickets.js`). Other features are mapped from route lists and
`docs/ARCHITECTURE.md`, not read end to end. Treat those rows as leads to verify.

## 1. Request skeleton

```
browser/app ──► server.js
  /admin/api, /dashboard/api  (before resolveEvent; scope = :eventId + user.tenant_id)
  /api/v1, mobile auth, /share, /_healthz  (before resolveEvent)
  /internal/cron/*, /internal/webhooks/*   (shared secret)
  resolveEvent ► /api/* (public, req.event set)  ► public pages (`/register`, `/exhibit`, ...)
```

God nodes (graphify): `t()` 161 edges, `ownRoutes()` 82, `roleGate()` 81, `resolveEvent()` 72,
`rateLimitMiddleware()` 64, `requireTenantUser()` 61. The skeleton is sound: few central gates, everything else hangs off them.

## 2. Workflow maps

### A. Free registration (`POST /api/registrants`, `routes/public.js:157`, 220 lines, one handler)
```
honeypot ► invite override ► load fields ► recover email/name ► normalizeParty ► validateSubmission
  ► lock attendee type (FOR UPDATE) ► proof-domain ► capacity ► status (approval?)
  ► INSERT registrants ► linkVisitor ► completeDraft ► saveRegistrationAnswers ► createParty
  ► linkInvitation ► COMMIT
  after commit: fireWebhooks x N ► bookFromRegistration (meetings) ► issueShareGrant ► 201
  after response: sendTicket / sendRegistrationStatusEmail per person
```

### B. Paid registration (`POST /api/checkout`, `routes/tickets.js:774`, 202 lines)
```
validate buyer ► normalizeParty ► provider enabled ► per-ticket loop (4 queries each)
  ► priceSelection ► currency vs gateway ► proof ► party size == qty ► computeOrder ► discount
  ► validateSubmission ► BEGIN ► re-price + availability under lock ► re-check discount
  ► INSERT registrants(pending) ► answers ► INSERT orders + order_items ► createParty ► COMMIT
  ► release client ► (total 0: settle now) | adapter.createCheckout ► redirect
webhook ► findWebhookOrder ► (else booth order) ► verify ► settlePaidOrder (one transaction)
return page polls /orders/:id/status
```
`settlePaidOrder` (`tickets.js:1334`) is the one settlement for four order kinds: ticket, add-on, booth
package, submission fee. It branches on `order.kind`, `exhibitor_id` and `submission_id`.

### C. Everything else (from route lists; leads, not verified)
| Feature | Entry files | Shape |
|---|---|---|
| Check-in / badges | `registrants.js` (`/checkin`, `/checkin/sync`), `badges.js` | scan ► status checks ► print queue |
| Programme / speakers | `program.js`, `speaker-*` | CRUD + link-only speaker portal |
| Exhibitors | `exhibit*.js`, `exhibitor-*.js`, `packages.js` | apply ► approve/pay ► portal ► leads |
| Submissions | `submit.js`, `review*.js`, `submissions-*.js` | file ► fee ► blind review ► programme |
| Engagement | `steering*`, `hunts`, `trivia`, `competitions`, `leaderboard` | feed ► permutation fence ► points |
| Comms | `registrants.js` (campaigns, WhatsApp), `invitations.js` | template ► schedule ► cron send |
| Venue | `venue-*.js`, `floorplan.js`, `seating*` | editor ► package ► runtime |
| Cron (8 jobs, `server.js:423`) | `process-scheduled-emails`, `expire-holds`, ... | overlap-safe via conditional UPDATE / SKIP LOCKED |

## 3. Where it is too complex (ranked by cost of a mistake)

1. **Seven files insert a registrant** (`INSERT INTO registrants` in `public.js`, `tickets.js`, `registrants.js`,
   `invitations.js`, `competitions.js`, `group-registration.js`, `packages/sales.js`). Free and paid
   registration repeat the same sequence (validate, proof, party, answers, visitor, draft) in two long handlers.
   They have already drifted once: the checkout comment says it "used to store whatever answers arrived".
   The "does not drift" rule in CLAUDE.md is not applied to the most important write.
2. **`settlePaidOrder` is a switch on order kind.** Each new sellable (add-on, booth, fee) adds a branch inside the
   transaction that moves money and issues invoice numbers. A new kind's mistake lands in the finance path.
3. **`routes/registrants.js` is five modules in one file** (1610 lines, 48 routes): registrants, import/merge/GDPR,
   email templates + campaigns, analytics, WhatsApp. `routes/tickets.js` is the same: provider credentials, tickets, orders,
   discount codes, refunds, reconciliation, door sales, public checkout, webhook, offers.
4. **Per-file copies of the same guard.** About 31 local `withEvent` and 38 local `ownEvent` definitions across route files. Cross-tenant leakage is the
   named worst bug class; one fix to the guard has to be made 38 times.
5. **`events` is a wide table by accretion.** 26 migrations alter it, with 46 `ADD COLUMN` on it. Features flip on through
   per-event columns and JSON settings read in many places (`req.event.whatsapp_enabled`, `meetingSettings(ev)`, share card).
   "Why is this off for this event" has no single answer.
6. **Checkout does N+1 queries and holds validation in the middle of the transaction path.** The loop costs 3 to 4 queries
   per ticket; `fields`, `settings` and attendee type are read separately in A and B.
7. **Side effects after the response are fire-and-forget** (`sendTicket`, webhooks, meetings). Right for latency, but a failed
   confirmation email is only a log line unless `sendRawEmail`'s `{ok:false}` is read (it is a documented trap).
8. **Import cycle** `group-registration.js -> whatsapp.js -> routes/group.js -> group-registration.js`.
9. Large renderers (`section-renderer.js` 4143 lines, `renderLandingPage` 249, `renderSubmitPortalHtml` 482) are
   documented and test-held, so they are lower risk than 1 to 4.

Not a problem: the transaction discipline is good (locks on type, ticket and code rows, price re-check, client released before the
gateway, webhook idempotent, cron overlap-safe). Do not "simplify" those.

## 4. Client experience: what to optimise

Attendee
- **Registration is one step for the server but several for the person.** Show the total, the proof-domain rule and the
  capacity before submit. Today those errors (`proof`, `capacity_full`, price change) arrive after the form is filled.
- **Price changed mid-checkout** (corrected): already handled inline; the pay step re-quotes and shows the new total.
- **Payment return page** (corrected): it already gave up after 60 s. It now adds a note and the order reference after 10 s, and no longer spins forever when offline.
- **Failed payment gets no reminder** (`completeDraft` runs before the gateway, noted in the code with a `shortcut:`).
  This is the single highest-value recovery gap: a paid-intent buyer who bailed.
- **Delegations**: a duplicate address on person 17 fails the whole booking. Validate each address as it is typed.

Organiser
- **One "setup health" view per event.** Features are on/off through scattered columns and sections; show what is on, what is
  blocked (no payment provider, no sender domain, WhatsApp unconfigured) and the next missing step.
- **Registrant list/export** is one 1600-line file; the CSV exports run a query per concern. Slow exports on large events
  are the likely complaint. Stream them.
- **Failed emails are invisible** unless the organiser opens a registrant's communications. Surface a "N failed to send" banner.

Exhibitor / reviewer: same pattern. Separate principals, each fine, but no shared "what do I need to do next" list.

## 5. Status after the fix pass (2026-11-17)

Done, each with a test (`git log d6ce8d3..4bc7edb`):
- One ticket sender (`sendTicketEmail`) and logger (`logEmail`) replace three copies; every ticket email is logged.
- Checkout: a declined/expired payment can be retried with the same email (it was a 500); the buyer's own
  lapsed row is reused, not deleted. Failed orders release their people. Type capacity, event and kind are now
  enforced on the paid door (it was oversold).
- Free group registration inserted `payment_status NULL` into a NOT NULL column: every free delegation was a 500.
- A registered colleague in a party is named before the insert (paid door: was a 500).
- Cancelled registrants no longer hold an attendee-type seat.

Re-assessed and **not** done:
- Item 4 (38 `ownEvent`/`withEvent` copies): every copy scopes by `tenant_id`; three signatures. Merging is churn
  without a defect. Some copies skip the UUID check, so a malformed id from a signed-in user is a 500, not a 404.
- Item 2 (`settlePaidOrder` per-kind table) and item 3 (splitting the two big route files): no behaviour change, deferred.
- Item 8 (import cycle): harmless at runtime; breaking it means moving `normalizePhone` out of `whatsapp.js`.

## 6. Suggested order (smallest change first)

1. Extract `withEvent` / `ownEvent` into `lib/` and delete the copies (mechanical; the fence tests catch regressions).
2. Extract the shared registration prelude (validate + proof + party + answers + visitor + draft) into one function
   used by A and B. Add a test that asserts both paths reject the same inputs.
3. Split `registrants.js` and `tickets.js` by the seams listed in section 3 item 3 (no behaviour change).
4. Make `settlePaidOrder` call a per-kind settler table (`ticket`, `addon`, `booth`, `fee`) inside the same transaction.
5. Client wins: failed-payment reminder, inline price-change confirm, the setup-health view, email-failure banner.
6. Defer: reshaping `events` columns. Needs a read of every consumer first.

## 7. What this map did not check

Not read: all routes other than `public.js` and `tickets.js`, the frontend HTML, query plans, real data volumes,
or production latency. Function lengths come from a brace-counting script and are approximate (it reported a
1301-line CSV export that is really ~85 lines, so ignore that outlier).
