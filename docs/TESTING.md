# Tests

Moved from CLAUDE.md. How to run each standalone test script and what it guards.

```bash
npm install         # or: npm ci
npm start            # node server.js — serves on $PORT (default 3000)
```

There is no lint script and no test runner configured in `package.json`. Tests are standalone scripts:

```bash
node scripts/test-<name>.mjs     # run a single test file
```

The builder suites need **no database** and are the ones to run after touching
the page or form builder — they take about a second each:

```bash
node scripts/test-registry.mjs       # section catalogue ↔ renderers ↔ router
node scripts/test-knobs.mjs          # settings → CSS, and "no knobs = byte-identical"
node scripts/test-variants.mjs       # every layout variant × empty/typical/overlong × en/ar
node scripts/test-classnames.mjs     # public class names may be ADDED, never removed
node scripts/test-editor-bridge.mjs  # every data-evc-field points at real content
node scripts/test-custom-code.mjs    # pasted-code sections: slot numbering, tokens, CSS scoping
node scripts/test-templates.mjs      # the six site templates
node scripts/test-form-logic.mjs     # server evaluator == the copy inlined in the page
node scripts/test-form-model.mjs     # field registry, layout, form tokens
node scripts/test-fonts.mjs          # every requested font weight really is served (network)
node scripts/test-webhooks.mjs       # URL fence, HMAC signature, topic routing, delivery log, retry schedule
node scripts/test-webhook-retries.mjs # (DB) a failed delivery is retried when due, same body, then marked sent
node scripts/test-certificate-threshold.mjs # certificate minutes from session scans: clipped, no check-out no credit
node scripts/test-whatsapp-ticket.mjs # who gets the automatic WhatsApp confirmation, and every hook calls it
node scripts/test-email-args.mjs      # every email sender that needs `pool`
                                     # (exhibitor, submission, speaker, networking)
                                     # is GIVEN one — a missing destructured
                                     # argument is invisible to every linter
node scripts/test-email-lang.mjs     # each sender family, to an Arabic recipient:
                                     # Arabic, right to left, Arabic links
node scripts/test-email-template-keys.mjs  # every editable email: in email-defaults.js
                                     # and the editor, Arabic present, same tags
node scripts/test-assistant.mjs      # (DB, scripted model) assistant reads stay in the event;
                                     # proposals change nothing and their requests work on the real routes
node scripts/test-group-registration-db.mjs # (DB) a free delegation really inserts (payment_status
                                     # 'free'); a registered colleague is a named 409, party: true;
                                     # a coordinator adds a person later; a member's first answers
node scripts/test-checkout-retry.mjs # (DB) a declined/expired payment can be retried with the
                                     # same email; in-hold is 409; reminders resume after a failure
node scripts/test-email-failures.mjs # (DB) a failed ticket email is logged, listed on the
                                     # overview until a resend succeeds; tenant-scoped
node scripts/test-invitations.mjs    # (DB) invitations end to end: CSV with types, per-type
                                     # accept flow / emails / WhatsApp pick, the form keeps the
                                     # invite's type, a type's confirmation replaces every ticket
                                     # (per language), {{field:...}} answers and permanent merge
                                     # keys, unique type names, tenant isolation
node scripts/test-registrants-columns.mjs  # no query reads a column `registrants`
                                     # does not have (it is registered_at, never
                                     # created_at)
node scripts/test-user-insert.mjs    # every INSERT INTO users names what the REAL
                                     # schema demands — `users` predates migrations/,
                                     # so docs/baseline_schema.sql is the only
                                     # statement of its shape
node scripts/test-seating-vision.mjs # plan reader: THE fence, absolute seat
                                     # numbers, the chair geometry
node scripts/test-wayfind.mjs        # the pathfinder: near-misses weld, a real
                                     # gap is reported, one-way is respected —
                                     # AND both mobile apps' vendored copies are
                                     # byte-identical to this repo's
node scripts/test-venue-map.mjs      # venue pins: where a link goes, and the
                                     # hidden-but-clickable rule
node scripts/test-georef.mjs         # Venue Maps 2.0: fits, RMSE, frame round trips
node scripts/test-navmesh.mjs        # walkable area, mesh adjacency, publish checks
node scripts/test-venue-shapes.mjs   # venue editor: shapes, transform box, image crop, pen curves
node scripts/test-venue-icons.mjs    # venue pictograms: every palette entry drawn, paths parse
node scripts/test-venue-package.mjs  # placed booths, the publish fence, stable sha
node scripts/test-locate.mjs         # particle filter; replay a walk with
                                     # scripts/replay-locate.mjs <pkg> <log.jsonl>
node scripts/test-scan-fixes.mjs     # which existing scans become "you are here"
node scripts/test-location-fence.mjs # THE location fence: k>=10, viewer-only fixes
node scripts/test-venue-viewer.mjs   # public viewer: no domain literals, RTL, kiosk, pick mode, Saved/Visited shape
node scripts/test-floorplan.mjs       # /floorplan is the viewer only: halls package, stand preview, 3D hall, three.js pins, profile validation
node scripts/test-venue-locate.mjs      # Find your venue: Google links (pin, camera, short link to Google only), merged name search, the building matching the plan, fit and control points
node scripts/test-venue-surroundings.mjs  # street basemap: bbox, the one outbound request, what ships to visitors, the credit
node scripts/test-booth-shape.mjs     # a booth's outline: the four cut corners, what reaches a style attribute, the L on the venue map
node scripts/test-floor-designer.mjs  # booth Designer rules: numbering, grid in metres, align, arrows; which routes it may call
node scripts/test-venue-studio.mjs   # authoring routes (DATABASE_URL)
node scripts/test-venue-runtime.mjs  # public/staff routes (DATABASE_URL)
node scripts/test-skin.mjs           # dashboard skin: the sheet parses, the pages load it
node scripts/test-app-home-layout.mjs # the app's home layout and dock: cleaning,
                                     # the link fence, NULL = the old rails, tile
                                     # placement — AND the attendee app's vendored
                                     # src/app-home.js is byte-identical
node scripts/test-shell-search.mjs   # Ctrl+K settings search: every label it lands on
                                     # is still on its page, and the ranking
node scripts/test-deployment.mjs     # prod/staging split: unset env == production,
                                     # and the host test is a domain test
node scripts/test-submission-model.mjs      # call schema, Arabic-aware counting, presets
node scripts/test-submission-scoring.mjs    # weighted totals, normalisation, prize ranking
node scripts/test-submission-deident.mjs    # the de-identification scanner, both scripts
node scripts/test-submission-allocation.mjs # reviewer allocation and conflict detection
node scripts/test-review-fence.mjs          # THE blinding ratchet — walks routes/review.js
node scripts/test-program-bridge.mjs        # presenter enforcement states, talk length
node scripts/test-abstract-book.mjs         # the book: affiliations, by-line, print rules
node scripts/test-submissions-flow.mjs      # submissions end to end on Postgres (DATABASE_URL):
                                     # call, author link sign-in, registered-only gate, prose
                                     # rule, filing, conflicts, allocation, blinded reviews,
                                     # decide, a rejected letter stays pending, notify, program
                                     # publish twice, book, poster hall, judging, other tenant 404,
                                     # eligibility flag, saved letters (title escaped), manual
                                     # revise → resubmit after close → round 2 only, reminders
node scripts/test-match-tagger.mjs   # AI matchmaking: THE hallucination fence, profile text
node scripts/test-match-ranker.mjs   # AI ranking: THE permutation fence — same set in, same
                                     # set out, whatever the model answers
node scripts/test-trivia.mjs         # trivia: THE answer fence, the Arabic
                                     # index rule, the per-question weight
node scripts/test-competitions.mjs   # competitions: THE attendee fence (no scores, no votes,
                                     # qualifiers only once published), ties left undecided
node scripts/test-competitions-flow.mjs  # competitions end to end on Postgres (DATABASE_URL):
                                     # live, judge, replay, close, publish, override, replace,
                                     # head to head, another tenant's 404
node scripts/test-one-identity.mjs  # one sign-in on Postgres: organizer emails refused in every
                                     # other role and the reverse, the method an email gets,
                                     # one code / one password opening every role, organizers
                                     # sent to the admin app, an old overlap no longer signs in
node scripts/test-supplier-rules.mjs  # supplier-rules.js + supplier-modules.js, no DB: task moves
                                     # (proof, dependencies, organizer-owned), payment moves per
                                     # side, the approval limit, milestones, request effects,
                                     # readiness colours and flags, the 38 default modules resolve
node scripts/test-suppliers.mjs      # Vendors on Postgres: the tenant switch, roles, another
                                     # tenant's 404, link and one-time-code sign-in, the session
                                     # pinned to its event, each vendor role's slice, tasks and
                                     # sign-off, requests moving contract and due dates, payments
                                     # under the limit, preview read-only, seat cap, revoke, the
                                     # Form Builder sets, module versions, CSV, alert sweep, audit
node scripts/test-hub-rules.mjs     # hub-rules.js, no DB: the service list in both languages, the
                                     # agency work-email rule, role fields per role and for the Gulf,
                                     # services and prices, completeness (hosts without a portfolio),
                                     # the licence rule, re-review on rename, the waitlist, CSV safety
node scripts/test-eventhub.mjs       # EventHub on Postgres: host gate, code sign-up and sign-in, one
                                     # agency per domain and member approval, cross-origin refusal,
                                     # the licence fence in search, free dates, review decisions,
                                     # shortlists, requests answered by link, the client waitlist,
                                     # audited file views, the sweep, deleting a profile
node scripts/test-outreach-rules.mjs  # outreach-rules.js + the mailer's headers, no DB: the 6-16
                                     # week window, enrol blocks, Cairo send window, merge fields
                                     # never leave a gap, opt-out replies, CSV import, header injection
node scripts/test-outreach-flow.mjs   # the outreach cron on Postgres (DATABASE_URL), Gmail and
                                     # Claude faked at fetch: enrol, one send per run, threading,
                                     # 24h hold, reply/opt-out/bounce stop it, staging redirect
node scripts/test-workforce-rules.mjs  # workforce-rules.js, no DB: breaks, labour limits on
                                     # the venue day, Ramadan caps, coverage, CSV rows and merge,
                                     # the stage gate, the onboarding checklist, Ajeer, training,
                                     # clock entries, live states, quiz marking, payroll lines
node scripts/test-workforce.mjs      # workforce routes on Postgres: the tenant switch, roles,
                                     # another tenant's 404, encrypted + audited IDs, CSV merge
                                     # all-or-nothing, blocks vs overrides, retention purge;
                                     # Phase 2: the application form (closed, consent, a known
                                     # phone never writes to that person), inbox token, read and
                                     # ack, escaped briefing, broadcast audiences, badges;
                                     # Phases 3–5: zone codes (wrong, stale, offline at the
                                     # scanned time, future), one phone, entry order, late and
                                     # no-show sweep, standby offer and accept, release,
                                     # emergency, auto-fill, tasks, incidents, equipment, meals,
                                     # gates, ratings, payroll overtime/sign-off/audited export,
                                     # agency portal and quota, Ajeer, training gate, contract,
                                     # documents and their alerts; another tenant's 404 each time
node scripts/test-group-registration.mjs  # delegations: one address per person,
                                     # tickets == people
node scripts/test-audience.mjs       # audience.js, no DB: sanitizing, placeholder
                                     # numbering, segment recursion, pasted contacts
node scripts/test-segments.mjs       # DB: answer filters, sub-segments, hand edits,
                                     # imports, in-app prompts, mandatory surveys; an
                                     # anonymous survey never picks anyone out
node scripts/test-offers.mjs         # DB: add-ons and guest tickets on an existing
                                     # registration; settlement/refund never touch the
                                     # buyer (or revive a cancelled delegate); session gate;
                                     # the add-on waitlist and its sweep
node scripts/test-site-copy.mjs      # the copy desk: the markup allowlist, and
                                     # the public read never touching a draft
node scripts/test-share-card.mjs     # "I'm attending" posts: the card, X's count,
                                     # LinkedIn escaping; with DATABASE_URL the whole
                                     # sign-in → post path against stubbed platforms
node scripts/test-national-id.mjs    # Egyptian national ID: digits read, Arabic
                                     # keypad digits, no guessed checksum
node scripts/test-meeting-tables.mjs # interview tables: capacity 1 == the old rule
node scripts/test-career-report.mjs  # the funnel is cumulative; the ID beats the dropdown
node scripts/test-vacancies.mjs       # jobs: one level vocabulary, cleaning, when
                                     # applications are open
node scripts/test-cv-fence.mjs       # THE CV fence: who may name
                                     # registration_uploads, and CV_VISIBLE's clauses
node scripts/test-chat.mjs           # site chatbot: the gates, the lead, the prompt
                                     # (live smoke only when ANTHROPIC_API_KEY is set)
node scripts/test-demo-tour.mjs      # evenclo.com tour: step keys match landing/tour.js,
                                     # both emails in both languages; with DATABASE_URL,
                                     # step recording and the once-only recap claim
node scripts/test-rate-keys.mjs      # attendee-facing limits key on the PERSON:
                                     # a hall's wifi is one IP; a forged ?t= on a
                                     # public route is still the IP's bucket
node scripts/test-robots.mjs         # which hosts answer Disallow: / (dashboard, api,
                                     # all of staging) and which never do
node scripts/test-gate-scope.mjs     # a router's role gate judges only its own
                                     # routes (auth.js#ownRoutes): the real routers
                                     # in server.js order, per role, no database
node scripts/test-public-files.mjs   # the root static handler serves only
                                     # lib/public-files.js's allowlist: everything
                                     # the browser loads is on it, the server is not
node scripts/test-checkout-race.mjs  # the last seat and a single-use code under
                                     # six simultaneous checkouts: one wins
node scripts/test-pricing.mjs        # price steps by date and count, group rate,
                                     # nothing about the buyer moves a price, a
                                     # count step under concurrency, currency per
                                     # ticket, email-domain proof, door sale price
node scripts/test-consent.mjs        # personalization off = no banner, no cookie;
                                     # equal buttons; only a yes sets evc_vid; a no
                                     # unlinks; registration after a yes links
node scripts/test-recovery.mjs       # drafts only with the opt-in; reminders at
                                     # 1h and 1 day, never a third, never twice;
                                     # registering deletes; 14-day purge; resume
node scripts/test-subject-test.mjs   # subject tests: even split, stable groups,
                                     # no winner under 10 opens, both passes with
                                     # Mandrill stubbed; webhook signature
node scripts/test-landing-variants.mjs  # variants: own text only, matched on the
                                     # visit not the person; editor/preview/holdout
                                     # get base; site opens only after a yes, only
                                     # this event's ids; "you looked at this" reason
node scripts/test-noshow.mjs         # no-show model: learns signs, calibrates to
                                     # steering's rate, range not a number, nothing
                                     # after doors counts, import fence
node scripts/test-insights.mjs       # cards: absent until true, ranges, pace needs
                                     # a real drop, in-dashboard links, tenant scope
node scripts/test-login-code-attempts.mjs  # a submission sign-in code is worth
                                     # five guesses, parallel ones included
node scripts/test-inline-js.mjs      # parses the client JS that actually reaches
                                     # the browser — node --check only reads the
                                     # outer file and cannot see a stray backtick
                                     # inside a client-script template literal
node scripts/test-steering.mjs       # attendee steering: every §5 invariant — the
                                     # feed fence, holdout, caps, PI, Newcombe lift
node scripts/test-steering-sim.mjs   # nudge caps: expectations, allocation order,
                                     # nudges never push a room past its target
node scripts/test-steering-fence.mjs # THE steering fence: every query event- or
                                     # tenant-scoped, no protected profile field
node scripts/test-steering-push.mjs  # the words on a lock screen: no pressure, no
                                     # count, a missed day never worded
node scripts/test-steering-routes.mjs # (DATABASE_URL) forecast, protected sessions,
                                     # goals, feed, holdout, pushes, cards, bonus,
                                     # paid boosts, labelPaid, multi-action, teams,
                                     # Home rails and People for you
node scripts/test-hunt.mjs           # treasure hunts: strict order, the payload
                                     # never holds a later step, milestones
node scripts/test-hunt-plan.mjs      # the hunt planner: walks toward a far goal,
                                     # locked tasks stay, a goal swaps, never adds
node scripts/test-steering-v2.mjs    # (DATABASE_URL) high-value people, personal
                                     # bonuses, hunts: the prize race, swaps, holdout
node scripts/simulate-hunts.mjs --seeds 2   # the stand-in with and without a
                                     # hunt; every number it prints is PROVISIONAL
node scripts/seed-steering-demo.mjs  # (DATABASE_URL) the stand-in event, grounded
                                     # in docs/STEERING_DATA.md; 2025 is played out
node scripts/simulate-steering-event.mjs p2 --seeds 3   # replay it minute by
                                     # minute with the real engine; p0…p5. Every
                                     # number it prints is PROVISIONAL
node scripts/preview-template.mjs --all   # eyeball the templates as HTML
```

`test-classnames` and `test-knobs` keep a checked-in snapshot; when a markup
change is *intended*, re-record with `--update` and read the diff. Everything
else asserts directly.

The older `scripts/test-*.mjs` spin up an in-process Express app (mounting only the router(s) they're testing), talk to it over `fetch(http://localhost:<port>)`, and assert against real Postgres — there are no mocks. Most connect with the hardcoded local convention:

```js
new pg.Pool({ host: '/tmp', port: 5433, user: 'postgres', database: 'evenclo' })
```

so a local Postgres reachable via that unix socket/port, seeded with the expected fixture rows (e.g. an event with `slug='payment-test'`), is required to run them. A few scripts instead honor `DATABASE_URL` if set. There's no single "run all tests" entrypoint — run the files relevant to what you changed.

