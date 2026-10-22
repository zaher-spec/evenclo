# Attendee steering: implementation plan

The single source for building steering. A fresh session should be able to
start at "Status" and implement phase by phase without the original chat.
Human-facing docs (same content, less detail): Phased Plan
`https://claude.ai/code/artifact/de9d6874-5cb5-4284-8345-336af58113da` and
Feature Spec `https://claude.ai/code/artifact/5ce2a8f9-1bf0-4a9a-89c1-ad228212ac0f`.

**What it is.** A personal "For you" feed in the attendee app that also carries
the organizer's plan: each attendee sees relevant sessions and stands; a small,
capped share of feed slots and pushes moves people toward goals (fill a room,
hold day 2, bring visits to a stand), never past a room's capacity, and every
claim of lift is measured against a never-steered holdout.

**Problems it must solve** (the user's words): an event busy for two hours then
empty for two days; a session left empty because a high-profile booth is taking
meetings at the same time.

---

## 0. Status

Tick as you go. Each phase has an exit gate; do not start the next phase's
attendee-visible work until the previous gate is met on real data (code for the
next phase may be written).

- [x] P0 Forecast, conflict report, protected sessions — PROVISIONAL (simulated on public-data-grounded seed, needs a live event); see docs/STEERING_REPORTS.md
- [x] P1 Simulator and nudge caps — PROVISIONAL (simulated on public-data-grounded seed, needs a live event); see docs/STEERING_REPORTS.md
- [x] P2 Goals, feed engine, For You feed, Your day, holdout, impressions — PROVISIONAL (simulated on public-data-grounded seed, needs a live event); lift gate met only by the "n too small" branch
- [x] P3 Live pacing, capacity price, pushes, progress cards, streaks, bonus points — PROVISIONAL (simulated on public-data-grounded seed, needs a live event); see docs/STEERING_REPORTS.md
- [x] P4 Paid boosts, lookalikes, exposure floor, delivery-skew guard — PROVISIONAL (simulated on public-data-grounded seed, needs a live event); budget gate not met as sold, see docs/STEERING_REPORTS.md
- [x] P5 Tuning from data, team points, multi-action score — PROVISIONAL (simulated on public-data-grounded seed, needs a live event); multi-action off, share stays 6%; see docs/STEERING_REPORTS.md (final report at the end)
- [x] CLAUDE.md section + test list entries added (do at end of P2, update after)
- [x] `graphify update .` after each phase
- [x] Released: **v3.24.0** (P0–P5, 2026-10-20) and **v3.25.0** (Home rails and People for you, same-day refinements, migration 103, 2026-10-20). Steering is off on every event until an organizer switches it on. App: evenclo-attendee `master` 2e4f688, preview APK built 2026-10-20.
- [ ] First live event (see the recommended setup at the end of docs/STEERING_REPORTS.md)

## 1. Decisions already taken (do not re-litigate)

| Decision | Value |
|---|---|
| Who sets goals | Organizers, and exhibitors via paid boosts |
| Labels on steered items | None by default. A hidden per-event switch `steering_settings.label_paid` adds "Featured" to paid items. OPEN: revisit before P4 ships to EU/US clients (DSA Art. 25, FTC "disguised ads") |
| Surfaces | Feed + capped pushes (2/person/day + evening digest) |
| Session door scanning | Clients usually scan; still show per-room coverage |
| Local ML model | Skipped. Everything is rules + closed-form math. P5 tunes constants from logs |
| Tone | Plain professional standard Arabic; an attendee is زائر (memory `feedback_arabic_tone`) |
| Honesty | No fake scarcity, countdowns, invented counts, guilt wording, punishments |

## 2. What already exists (reuse, do not rebuild)

| Need | Where | Notes |
|---|---|---|
| Session relevance | `session-recommendations.js`: `scoreSession(viewer, session, weights)`, `recommendSessions(viewer, sessions, {limit, now})`, `overlaps()`, `coverage()`; weights `{interest:3, interestInferred:1.5, speaker:2, highlighted:1}`; returns null when no reason | Pure; tested by `scripts/test-session-recommendations.mjs`. Already excludes saved, started, clashing-with-saved |
| Session recs endpoint | `routes/agenda.js` `GET /api/agenda/recommendations` (lines ~170-235) builds `viewerShape` + `candidates` from `registrant_interests`, `session_bookmarks`, `sessions`, `session_speakers`, `session_interests` | Copy its loading code into the feed loader |
| People/booth relevance | `matchmaking.js`: `scoreCandidate(viewer, candidate, weights)`, `rankCandidates(viewer, candidates, {weights, exclude, limit})` drops no-reason candidates; `loadSignals(pool, event)` → `forParty(kind,id)`; `weightsFor(event)` | Candidates come from `meetings.js#loadDirectory(pool, event, viewer, {withSlots, q})` |
| Dismissals | `networking_dismissals(event_id, registrant_id, target_kind 'attendee'|'exhibitor', target_id)` (099); endpoints `POST/DELETE /api/networking/suggestions/dismiss` in `routes/networking.js` | Extend `target_kind` to `'session'` for the feed's "Not for me" |
| Auth (attendee) | `attendee-auth.js#attendeeViewer(pool, event, req)` → viewer row (id, …) or null; `personalLinkToken(req)` | Used by every attendee route |
| Auth (organizer) | `auth.js`: `roleGate(pool, ruleFn)`, `ownRoutes(router, gate)` (MANDATORY wrapper, `test-gate-scope.mjs`), `requireTenantUser`, `can.admin/read` | Template: `routes/leaderboard.js` (gate + `ownEvent()` helper) |
| Meetings | `meetings.js`: `openSlots(pool, event, target, viewer)` (slot grid, ~line 221), `bookMeeting(pool, event, {requester, target, starts_at, …, organizer})` (~404; clash check inside advisory lock), `BUSY_STATUSES=['pending','confirmed','proposed']`, `listAllMeetings(pool, eventId)` | Protected sessions hook here |
| Points | `leaderboard.js`: `DEFAULT_POINTS`, `ACTIONS`, `pointsFor(event)`, `scoreOf(counts, points, fixed)`, `rank()`, `loadBoard(pool, event, {limit})`, `earnedFor()`; `sessions.points` per-session weight (071) | No ledger: derive from rows |
| Push | `push.js`: `pushConfigured()`, `sendPush(tokens,{title,body,data,collapse})`, `pushToParty(pool,{registrantIds, exhibitorUserIds}, payload)`, `pushToEvent(pool, eventId, audience, payload)`; no-op without `FCM_PROJECT_ID` | Data values must be strings |
| Queue estimates | `activity-queue.js#waitEstimate({position, capacity, roundSeconds})` returns seconds or null (089) | Reuse for stands with activity queues |
| Scheduling | `server.js` ~378-462: `__lastCronCheck`, `/internal/cron/*` endpoints gated by `X-Cron-Key` = `CRON_KEY`, opportunistic fallback every 5 min calling `dispatchDueTrivia` etc. | Add `/internal/cron/steering-pace` + one line in the fallback |
| Timezones | `tz.js`: `safeTz`, `applyLocalFields(pool, tz, body, fields)`; browser `tz-browser.js` (`window.EvenTz`) | Goal windows use `starts_at_local` / `ends_at_local` |
| Packages | `packages/spec.js#ENTITLEMENT_KINDS`; `packages/sales.js#snapshotEntitlements` copies `package_entitlements` → `exhibitor_entitlements(exhibitor_package_id, kind, quantity, config, status)`; DB CHECK `package_entitlements_kind_check` lists kinds | Paid boost = new kind `steering_boost` |
| App home | `app-home.js` (`HOME_WIDGETS`, `placeTiles`), vendored byte-identical in `../evenclo-attendee/src/app-home.js`, `scripts/test-app-home-layout.mjs`; `HomeScreen.js` renders `for_you` from `/networking/suggestions` + leaderboard + saved count | New widget type = entry in both copies + renderer |
| Dashboard nav | `shell.js` `SURFACES`: `{ key, label, href: ev => ..., roles, group: 'Engagement' }` (see `leaderboard` line ~53) | |
| Public files | `lib/public-files.js` `BROWSER_FILES` allowlist; `scripts/test-public-files.mjs` | Every new browser-loaded file must be listed |
| Dashboard skin | `dashboard-skin.css` linked last; `<body class="tx">`; `scripts/test-skin.mjs` | |
| Audit | `audit.js#auditTrail` already logs mutations under `/dashboard/api` | Nothing to add |
| k-anonymity | `K_ANON = 10` in `routes/venue-studio.js`; `DWELL_K_ANON = 10` in `routes/exhibitor-products.js` | Social-proof floor uses 10 |

Schema facts (from `docs/baseline_schema.sql` + migrations; verify before use):

- `registrants`: `id, event_id, status ('confirmed'…), attendee_type_id, registered_at` (NEVER `created_at`; `test-registrants-columns.mjs`), `checked_in_at, checked_out_at, exhibitor_id, networking_opt_out, meetings_opt_out, lead_opt_out, group_leader_id, consent_log jsonb, lang`. No company column.
- `sessions`: `id, event_id, track_id, title, starts_at, ends_at, room, capacity, hidden, check_in_enabled, highlighted, points, i18n, image_url`.
- `session_check_ins`: `event_id, session_id, registrant_id, checked_in_at, checked_out_at, gate, method`; unique (session_id, registrant_id) — one row per person per session, re-entry does not add a row. (Corrected 2026-10-20: it carries `event_id` itself.)
- `session_bookmarks(event_id, session_id, registrant_id, created_at)` unique (session, registrant).
- `session_interests(session_id, interest_id, source)`, `registrant_interests(registrant_id, interest_id, source)`, `exhibitor_interests`, `event_interests(id, event_id, label, active)`.
- `leads`: `event_id, exhibitor_id, registrant_id, captured_by, rating smallint, captured_at, deleted_at, stage ('shortlisted'|'interviewed'|'offer_made'|'offer_accepted'|'rejected'|NULL)`.
- `checkin_scans(event_id, registrant_id, action 'in'|'out'|'reentry'|…, gate, scanned_at)` = venue door.
- `meetings`: `event_id, from_/to_registrant_id, from_/to_exhibitor_id, starts_at, ends_at, status, table_no`.
- `exhibitors.meeting_capacity int default 1`; booths via `exhibitor_packages.event_booth_unit_id → event_booth_units(code, hall_id)`.
- `registration_responses(registrant_id, field_id, value)`; `event_registration_fields(id, event_id, label, field_type, options, profile_key)`; protected `profile_key`s: `gender`, `governorate`, `national_id`, plus any birth/age key.
- `events`: `starts_at, ends_at, timezone, networking_enabled, gamification_enabled, match_weights`, `career_fair`.
- Latest migration: `100_app_home.sql` → steering starts at **101**.

## 3. Rules every change must obey

- ES modules, async/await, `{ error }` JSON errors, thin routes over pure modules.
- Pure modules are import-free where the browser or app also loads them.
- Every query scoped by `event_id` (and tenant via `ownEvent`). Cross-tenant leakage is the worst bug class.
- Migrations idempotent (`IF NOT EXISTS`, drop-then-add constraints); `scripts/migrate.mjs` applies; never edit an applied file.
- Ponytail: smallest complete change; `shortcut: <limit>, <when to upgrade>` comments for known limits.
- Run after touching: `test-gate-scope`, `test-public-files`, `test-skin` (new page), `test-inline-js` (new page JS), `test-registrants-columns`, `test-migrate`, `test-app-home-layout` (widget), `test-session-recommendations`, `test-leaderboard` (if points change), plus the new steering tests.
- DB tests use the local cluster on :5433 (memory `reference_local_test_postgres`: `pg-local.mjs` preload).

---

## 4. Data model: `migrations/101_steering.sql`

One file for P0–P3; P4 adds `102_steering_boosts.sql`. Draft:

```sql
-- 101_steering.sql — attendee steering (docs/STEERING_PLAN.md)

-- P0: meetings are not offered during a protected session.
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS meetings_protected boolean NOT NULL DEFAULT false;

-- Off until an organizer turns it on; settings NULL = defaults in steering.js.
ALTER TABLE events ADD COLUMN IF NOT EXISTS steering_enabled  boolean NOT NULL DEFAULT false;
ALTER TABLE events ADD COLUMN IF NOT EXISTS steering_settings jsonb;

-- P2: one row per goal. Paid boosts are NOT rows here (derived from
-- exhibitor_entitlements in P4), so a refund or cancellation needs no sync.
CREATE TABLE IF NOT EXISTS steering_goals (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id      uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  label         text NOT NULL,
  target_kind   text NOT NULL,          -- 'session' | 'exhibitor' | 'track' | 'day'
  target_ids    uuid[] NOT NULL DEFAULT '{}', -- sessions / exhibitors / tracks; empty for 'day'
  metric        text NOT NULL,          -- 'fill_pct' | 'visits' | 'day_attendance'
  target_value  numeric NOT NULL,       -- 0.7 for 70% fill; 300 visits; 900 people
  starts_at     timestamptz NOT NULL,
  ends_at       timestamptz NOT NULL,
  curve         jsonb,                  -- [{at: iso, frac: 0..1}] cumulative; NULL = linear over open hours
  bonus_multiplier numeric,             -- P3: surprise points multiplier on goal sessions; NULL = none
  held_out      boolean NOT NULL DEFAULT false, -- measured, never served
  active        boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT steering_goals_window_chk CHECK (ends_at > starts_at)
);
ALTER TABLE steering_goals DROP CONSTRAINT IF EXISTS steering_goals_kind_chk;
ALTER TABLE steering_goals ADD CONSTRAINT steering_goals_kind_chk
  CHECK (target_kind IN ('session','exhibitor','track','day'));
ALTER TABLE steering_goals DROP CONSTRAINT IF EXISTS steering_goals_metric_chk;
ALTER TABLE steering_goals ADD CONSTRAINT steering_goals_metric_chk
  CHECK (metric IN ('fill_pct','visits','day_attendance'));
CREATE INDEX IF NOT EXISTS steering_goals_event_idx ON steering_goals(event_id) WHERE active;

-- P3: written only by the pacing loop. Key is text so paid boosts
-- ('boost:<exhibitor_entitlement_id>') share the table with goals ('goal:<id>').
CREATE TABLE IF NOT EXISTS steering_state (
  event_id   uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  key        text NOT NULL,
  urgency    double precision NOT NULL DEFAULT 1,
  integral   double precision NOT NULL DEFAULT 0,
  delivered  double precision NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (event_id, key)
);

-- P1: simulator output.
CREATE TABLE IF NOT EXISTS steering_caps (
  event_id    uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  item_kind   text NOT NULL,            -- 'session' | 'exhibitor'
  item_id     uuid NOT NULL,
  cap         int  NOT NULL,
  computed_at timestamptz NOT NULL DEFAULT now(),
  inputs      jsonb,                    -- {adoption, capacity_target, show_up, walk_in}
  PRIMARY KEY (event_id, item_kind, item_id)
);

-- P2: what was shown. shadow=true rows are holdout counterfactuals (never shown).
CREATE TABLE IF NOT EXISTS steering_impressions (
  id            bigserial PRIMARY KEY,
  event_id      uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  registrant_id uuid NOT NULL REFERENCES registrants(id) ON DELETE CASCADE,
  item_kind     text NOT NULL,          -- 'session' | 'exhibitor'
  item_id       uuid NOT NULL,
  goal_key      text,                   -- 'goal:<id>' | 'boost:<id>' | NULL for organic
  position      smallint NOT NULL,
  steered       boolean NOT NULL DEFAULT false,
  shadow        boolean NOT NULL DEFAULT false,
  surface       text NOT NULL DEFAULT 'feed', -- 'feed' | 'push' | 'day'
  shown_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS steering_impr_reg_idx  ON steering_impressions(event_id, registrant_id, shown_at DESC);
CREATE INDEX IF NOT EXISTS steering_impr_item_idx ON steering_impressions(event_id, item_kind, item_id);
CREATE INDEX IF NOT EXISTS steering_impr_goal_idx ON steering_impressions(event_id, goal_key) WHERE goal_key IS NOT NULL;

-- "Not for me" on a session card (the table already holds people and stands).
ALTER TABLE networking_dismissals DROP CONSTRAINT IF EXISTS networking_dismissals_target_kind_check;
ALTER TABLE networking_dismissals ADD CONSTRAINT networking_dismissals_target_kind_check
  CHECK (target_kind IN ('attendee','exhibitor','session'));

-- P3: progress cards.
CREATE TABLE IF NOT EXISTS progress_cards (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id      uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  title         text NOT NULL,
  i18n          jsonb,
  kind          text NOT NULL,          -- 'stands' | 'sessions' | 'meetings'
  scope_ids     uuid[] NOT NULL DEFAULT '{}', -- hall ids (stands) | track ids (sessions) | empty = all
  target        int  NOT NULL CHECK (target BETWEEN 1 AND 100),
  head_start    int  NOT NULL DEFAULT 0 CHECK (head_start BETWEEN 0 AND 10),
  reward_points int  NOT NULL DEFAULT 0,
  sort_order    int  NOT NULL DEFAULT 0,
  starts_at     timestamptz,
  ends_at       timestamptz,
  active        boolean NOT NULL DEFAULT true
);
ALTER TABLE progress_cards DROP CONSTRAINT IF EXISTS progress_cards_kind_chk;
ALTER TABLE progress_cards ADD CONSTRAINT progress_cards_kind_chk CHECK (kind IN ('stands','sessions','meetings'));
-- A completion is a fact with a timestamp; the leaderboard counts these rows.
CREATE TABLE IF NOT EXISTS progress_card_completions (
  card_id       uuid NOT NULL REFERENCES progress_cards(id) ON DELETE CASCADE,
  registrant_id uuid NOT NULL REFERENCES registrants(id) ON DELETE CASCADE,
  completed_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (card_id, registrant_id)
);
```

Check before writing: the real name of the existing CHECK on
`networking_dismissals.target_kind` (inline CHECK in 099 → Postgres names it
`networking_dismissals_target_kind_check`; confirm with `\d networking_dismissals`
on the local DB). Run `node scripts/test-migrate.mjs`.

`102_steering_boosts.sql` (P4):

```sql
ALTER TABLE package_entitlements DROP CONSTRAINT IF EXISTS package_entitlements_kind_check;
ALTER TABLE package_entitlements ADD CONSTRAINT package_entitlements_kind_check CHECK (kind IN
  ('booth_space','staff_badges','logo_placement','session_slot','attendee_passes',
   'lead_retrieval','ad_placement','bag_insert','steering_boost'));
```

(Re-list the CURRENT kinds from the DB first; a later migration may have added some.)

## 5. Modules

### `steering.js` — pure rules (no imports, no pool, no DOM)

Exports and exact behaviour:

```js
export const DEFAULTS = {
  share: 0.06,            // P(steering slot serves a goal), all goals together; range 0.04-0.10
  maxSteeredShare: 0.30,  // never steer more than 30% of attendees in one time slot
  holdout: 0.10,          // fraction never steered
  feedSize: 10,
  steeredPositions: [2, 3, 4], // 1-based; one chosen uniformly per request, logged
  thetaMin: 0.25,         // min normalised relevance for a steered item ("desirable match")
  tau: 0.15,              // softmax temperature on gain
  capacityTarget: 0.90,   // sessions: price starts here
  hardStop: 0.95,         // removed from candidates at/above
  lambdaCap: 2,           // capacity price scale (gain units)
  rhoSession: 3,          // relevance normaliser, sessions (scoreSession units)
  rhoExhibitor: 15,       // relevance normaliser, exhibitors (scoreCandidate units)
  fatigue: 0.7,           // per ignored impression today
  adoptionPrior: [1, 9],  // Beta(alpha, beta) for follow probability -> 0.10
  showUpPrior: [6, 4],    // Beta for P(check-in | bookmark) -> 0.6
  walkInPrior: 0.5,       // walk-ins per bookmarked attendee
  priorWeight: 50,        // pseudo-count when blending event data with priors
  pushesPerDay: 2,
  digestHour: 19,         // venue local time
  pushLeadMinutes: [10, 15],
  pi: { beta: 0.95, kP: 0.5, kI: 0.5, uMin: 0.1, uMax: 10 },
  socialProofMin: 10,
  socialProofMaxFill: 0.80,
  lookalikeMin: 0.30,
  floorShare: 0.5,        // small-booth exposure floor: 50% of mean impressions
  doublingTripwire: 2,
};
export function settingsFor(event)        // merge events.steering_settings over DEFAULTS, numbers only (like weightsFor)
export function inHoldout(eventId, registrantId, share) // sha-free: FNV-1a 32-bit of `${eventId}:${registrantId}` / 2^32 < share
export function normRel(score, rho)       // 1 - exp(-score / rho)
export function fatigueMul(ignoredToday, phi) // phi ** n
export function capacityPrice(occ, cap, s) // 0 below capacityTarget; lambdaCap*(occ/cap - t)/(1 - t) above; Infinity at >= hardStop; 0 when cap is null
export function goalGain({ delivered, target, follow, urgency, price }) // (min(d+f,T) - min(d,T)) * u - price
export function softmaxPick(items, key, tau, rand) // returns one item; rand injected for tests
export function pickGoal(goals, rand)      // P(g) proportional to urgency among goals with >=1 eligible item
export function piUpdate(state, error, pi) // {urgency, integral} multiplicative PI, clamped
export function targetNow(goal, now)       // goal.target_value * curveFrac(goal.curve, starts_at, ends_at, now)
export function psi(spentFrac)             // 1 - Math.exp(spentFrac - 1)
export function jaccard(a, b)              // |A∩B| / |A∪B| over Sets of string tokens; 0 when both empty
export function lookalikeScore(tokens, seedTokenSets) // max jaccard
export function betaMean([a, b], hits, n)  // (a + hits) / (a + b + n)
export function liftCI(t1, n1, t0, n0)     // {lift, lo, hi} 95% normal approx
export function goalProgress(card, done)   // {done: min(done + head_start, target + head_start), of: target + head_start, d}
export function streakDays(dateSet, eventDays) // [{date, attended}] ; never returns a "broken" flag for messaging
export function composeFeed({ organic, steeredPick, position, size }) // insert pick at position, dedupe
```

Invariants (assert in tests):
1. A steered item always has `normRel >= thetaMin` and is present in the organic
   candidate set. `composeFeed` never adds an item not in `organic ∪ {pick}` and
   `pick ∈ organicCandidates` (the permutation fence, like `match-ranker.js`).
2. Holdout members get zero steered slots and zero steering pushes.
3. Items with `capacityPrice === Infinity` or nudges issued `>= cap` are never picked.
4. `piUpdate` output stays in `[uMin, uMax]`, and on a constant error it moves monotonically without overshooting the clamp.
5. `psi(0) = 1 - 1/e ≈ 0.632`, `psi(1) = 0`, decreasing.
6. `inHoldout` is stable across calls and ≈ share over 10,000 random ids (±1.5%).

### `steering-sim.js` — pure expected-value simulator

Deterministic expectations (no Monte Carlo) so tests are exact.

Inputs: `people[{id, typeId, bookmarks:Set, rel:{[itemKey]: r̂}}]`,
`items[{key, kind, slot, capacity}]` (sessions have a slot = time window;
exhibitors use per-day slots), `params {showUp, walkIn, adoption, target}`.

Model per person u and time slot σ (revised in P1; the draft's walk-in term failed the gate, see changelog):
- Baseline attendance probability for item i in σ:
  - bookmarked i: `P_b(u,i) = showUp × slotFactor_i`
  - not bookmarked (session slot): walk-in mass `arrive × walkRate × slotFactor` spread over EVERY session in σ by `e^{r̂_i/τ0} × (1 + saves_i)`, τ0 = 0.3; zero if u has a bookmark in σ. `arrive` = P(confirmed person comes), `walkRate` = P(enters a session | present, nothing saved in σ), both learned from history (`learnRates`) with priors 0.82 / 0.25.
  - stands: one slot per venue day; mass `arrive × boothRate` (scans per arrival per day, prior 3.5) spread by `e^{r̂/τ0}`.
- Nudge to item n in σ adopted with prob `a`: `P(u,n) = a + (1 - a) * P_base(u,n)`, and every other item j in σ scaled by `(1 - a)`.
- Expected fill `E_i = Σ_u P(u,i)`.

`allocate(people, items, caps, rules)` (NYC CNA, greedy is optimal under a concave per-person objective):
1. Eligible pairs: r̂ ≥ thetaMin, not bookmarked, no own bookmark/meeting clash, item belongs to some active goal.
2. One nudge per person per slot.
3. Order: persons by (nudges so far asc, number of eligible items asc, max r̂ desc); within a person, item by gain desc.
4. Stop at each item's cap.

`computeCaps(people, items, params)` (NYC NudgeCapComputation):
```
cap_i ← number of eligible people for i   (upper bound)
repeat up to 10 rounds:
  for each item i:
    binary search largest c in [0, cap_i] such that
      E_i(allocate with cap_i = c, others fixed) <= capacityTarget * capacity_i
    cap_i ← that c
  stop when no cap changed
```
Items without capacity get `cap = eligible` (no constraint). Report
`infeasible` goals: `E_goal(at full caps) < target`.

### Loaders (I/O) — `steering-load.js`

`loadFeedContext(pool, event, viewer)` returns everything `steering.js` needs in
≤ 8 queries, all `WHERE event_id = $1`:
sessions (+ interests, speakers — copy `routes/agenda.js` recommendations
queries), viewer interests/bookmarks/meetings, directory via
`meetings.js#loadDirectory` + `matchmaking.js#loadSignals`, dismissals (all
three kinds), active goals + `steering_state`, `steering_caps`, live occupancy
(`count(*) FILTER (WHERE checked_in_at IS NOT NULL AND checked_out_at IS NULL)`
per session for sessions running now), today's impressions for viewer
(for fatigue: item shown, not saved/attended/dismissed since).

`loadForecast(pool, event)` for P0 (below). `loadSimInput(pool, event)` for P1.

Keep every loader event-scoped; `scripts/test-steering-fence.mjs` greps them.

---

## 6. Phases: step by step

### P0 — Forecast, conflict report, protected sessions

Purpose: show the organizer, before doors, which sessions will be thin and why;
stop meetings competing with key sessions. No attendee-visible steering.

1. Migration 101 (whole file; later phases use the rest).
2. `steering.js`: `betaMean`, forecast math:
   - Learn from this tenant's PAST events' sessions with `check_in_enabled`:
     `hits = Σ check-ins of people who bookmarked`, `n = Σ bookmarks`;
     `walk = Σ check-ins without bookmark / Σ check-ins with bookmark`.
   - `showUp = (6 + hits) / (10 + n)` (prior 0.6, weight 10) — but cap the prior weight at `priorWeight` pseudo-counts if you change it.
   - `walkIn = (0.5 * 50 + walkCount) / (50 + withBookmarkCount)`.
   - `projected_i = showUp * B_i * (1 + walkIn) * slotFactor(day_i, hour_i)`, `fill_i = projected_i / capacity_i` (null capacity → no fill %). `slotFactor` = (actual + k)/(predicted + k) per (day index, start hour) over past sessions, k = priorWeight; 1 when there is no history. Added after P0's simulation: a single show-up rate cannot see a thin day-2 morning.
3. Conflicts per session (window [a,b)):
   - `meeting_overlap` = meetings with `status = ANY(BUSY_STATUSES)` and `starts_at < b AND ends_at > a`.
   - `bookmarkers_in_meetings` = distinct bookmarkers of i who are a party to an overlapping meeting (the sharp number: "41 people who saved this have a meeting then").
   - top 3 exhibitors by overlapping meetings (company_name, count).
4. Protected sessions:
   - `meetings.js`: load protected windows once per call:
     `SELECT starts_at, ends_at FROM sessions WHERE event_id=$1 AND meetings_protected AND NOT hidden`.
   - `openSlots`: skip a slot overlapping any protected window (use `overlaps` semantics: touching ends allowed).
   - `bookMeeting`: when `!organizer` and the slot overlaps a protected window → `{ok:false, code:409, error:'This time is reserved for a session the organizer has protected'}`. Organizer bookings are allowed (they decided).
   - Session PATCH in `routes/program.js` accepts `meetings_protected` (find the field whitelist there).
5. Router `routes/steering-admin.js` (template `routes/leaderboard.js`; gate: owner/admin write, viewer GET):
   - `GET /dashboard/api/events/:eventId/steering/forecast` → `{show_up, walk_in, learned_from:{events, bookmarks}, sessions:[{id,title,starts_at,ends_at,room,capacity,bookmarks,projected,fill,check_in_enabled,meetings_protected,conflicts:{meetings,bookmarkers_in_meetings,top_exhibitors:[]}}]}` sorted by fill asc (nulls last).
   - Mount in `server.js` next to `leaderboardAdminRoutes`.
6. Page `steering.html` (Engagement group; `<body class="tx">`, `dashboard-skin.css` last, `tz-browser.js`): tab **Forecast**: table worst-first, a "Protect from meetings" switch per row (calls session PATCH), conflict line in plain words. Add to `shell.js` `SURFACES` (root `.html` pages need no `lib/public-files.js` entry).
7. Tests: `scripts/test-steering.mjs` (forecast math, betaMean), extend `scripts/test-meetings*.mjs` if one covers `openSlots` (check `ls scripts | grep meeting`), else add cases to the new test with a fake pool. Run gate-scope, public-files, skin, inline-js, migrate.

Exit gate: on one real event the Forecast is opened before doors and ≥1 session protected; afterwards compare projected vs actual fill (log MAE).

### P1 — Simulator and nudge caps

1. `steering-sim.js` as specified (§5). Use `scoreSession` for r on sessions and `scoreCandidate` for exhibitors; normalise with `normRel`.
2. `loadSimInput(pool, event)` builds people/items. Population: `registrants WHERE status='confirmed' AND exhibitor_id IS NULL` (exclude exhibitor staff).
3. Endpoints:
   - `POST /dashboard/api/events/:eventId/steering/caps` → runs sim, upserts `steering_caps`, returns `{caps, infeasible:[goal ids], took_ms}`. Button-triggered only; never on a request path. shortcut: synchronous in the request; move to a Cloud Run Job if an event > 20k attendees takes > 20 s.
   - `POST /dashboard/api/events/:eventId/steering/simulate` with draft goals → projected fill per item with/without steering; writes nothing.
4. Page: **Simulate** button on Goals tab; per goal "Not reachable by steering" badge when infeasible, with the suggested fix in words ("move it, or give it a bigger room"). (Built with P2's Goals tab: it needs saved goals, and a draft-only version would be built twice.)
5. (Added in P1.) The P0 Forecast tab's projection IS this simulator's no-steering baseline (`expectations(…, {})`), so the forecast and the caps cannot disagree about a room.
5. Tests `scripts/test-steering-sim.mjs`: expectations sum correctly; adoption 0 ⇒ fills equal baseline; caps never let E_i exceed target; allocation gives everyone 1 nudge before anyone gets 2; a person whose only eligible item is X is served before a person with 3 options; fixed seed → identical caps.

Exit gate: on a past event's data, simulated baseline fill vs actual fill MAE ≤ 15 percentage points across sessions with ≥ 20 check-ins. (Added after P0: report it at two bookmark-participation levels, 60% and 12% of attendees saving anything — docs/STEERING_DATA.md S8 vs A6. Fills above 100% compare at 100%, because a full room cannot scan more than its seats in the stand-in.)

### P2 — Goals, feed engine, For You feed, Your day, holdout, impressions

Organizer:
1. Goals CRUD in `routes/steering-admin.js`: `GET/POST /events/:eventId/steering/goals`, `PATCH/DELETE /steering/goals/:id` (verify `event_id` on every write; ids in `target_ids` must belong to the event — same check style as `venue-admin.js`). Times via `applyLocalFields(pool, tz, body, ['starts_at','ends_at'])`.
2. Switch `steering_enabled` rides the normal `PATCH /dashboard/api/events/:id` — confirm the field whitelist there accepts it (and `steering_settings`).
3. Page tabs: **Goals** (list, add, simulate), **Live** (placeholder until P3), **Report**.

Engine — `GET /api/feed` in `routes/steering.js` (behind `attendeeViewer`, mounted after `resolveEvent` with the other `/api` routers):

```
ctx = loadFeedContext(pool, event, viewer)
S   = settingsFor(event)
organicSessions = recommendSessions(viewerShape, sessions, {limit: 50})         // already drops saved/started/clashing
organicBooths   = rankCandidates(viewerParty, directory.filter(kind='exhibitor'), {exclude: dismissed+met, limit: 50})
for each candidate: r̂ = normRel(score, rho_kind) * fatigueMul(ignoredToday, S.fatigue)
drop dismissed (networking_dismissals incl. 'session')
organic = merge by r̂ desc, interleave sessions/booths 2:1 (shortcut: fixed ratio; P5 calibrates)
steer = event.steering_enabled && !inHoldout(event.id, viewer.id, S.holdout) && rand() < S.share
        && steeredToday(viewer) < S.pushesPerDay + 3      // per-person cap on steered slots/day
if eligible goals exist (active, now in [starts_at, ends_at), not held_out):
   g    = pickGoal(goals with ≥1 eligible item, rand)
   cand = goal items ∩ organic candidates with r̂ >= thetaMin, nudges(i) < cap_i, price(i) < Infinity
   gain_i = goalGain({delivered: state.delivered, target: targetNow(g, now), follow: a * r̂_i, urgency: state.urgency, price: capacityPrice(occ_i, cap_i, S)})
   pick = softmaxPick(cand, 'gain', S.tau, rand)
pos = random from S.steeredPositions
feed = composeFeed({organic, steeredPick: pick, position: pos, size: S.feedSize})
if inHoldout and would have steered: log a shadow impression of what pick would have been (steered=false, shadow=true), NOT shown
log impressions for every shown item (position, steered, goal_key)
return feed items with reasons (no "steered" flag sent to client)
```

`a` (follow probability) = `betaMean(S.adoptionPrior, conversions, steeredImpressions)`
over this event's steered impressions, where a conversion = saved, checked in,
scanned, or booked the item within 3 h of the impression.

Social proof (attached to an item's reasons, never on steered-only grounds):
`n = count of same attendee_type who saved/attended the item`; show
`"${n} ${typePlural} saved this"` only when `n >= 10` and projected fill `< 0.80`.

Your day:
- `GET /api/feed/day?date=YYYY-MM-DD` (venue date): greedy over the day's
  time slots in start order: in each slot choose the max of `r̂ + (steering
  bonus 0.2 if the item is a non-held-out goal item and viewer not in holdout)`
  among items not clashing with saved items or the viewer's meetings; max 6
  sessions; then top 4 booths by r̂. Log impressions with `surface='day'`.
- `POST /api/feed/day/confirm {session_ids:[…]}` → insert `session_bookmarks`
  `ON CONFLICT DO NOTHING`; ids validated against the event. Nothing is saved
  without this call.

"Not for me": `POST /api/feed/dismiss {kind:'session'|'exhibitor', id}` →
`networking_dismissals` (same handler shape as networking's).

App (`../evenclo-attendee`, separate repo, Android-first but both platforms):
- New widget type `feed` in `app-home.js` `HOME_WIDGETS` (copy byte-identical
  to the app; `test-app-home-layout.mjs`): a rail of cards (title, time/room or
  booth code, first reason, Save / Route / Not for me).
- "Your day" screen reachable from the widget; Keep / Swap / Clear.
- Do not show anything different for steered cards.

Day goals (changed in P2): a `day` goal serves the sessions on the venue day its window ENDS on, before its end; the window's start is only when steering may begin (holding day 2 has to start on day 1).

Report — `GET /dashboard/api/events/:eventId/steering/report(.csv)`:
per goal and per boost: treated = non-holdout viewers with a real steered
impression for the goal; control = holdout viewers with a shadow impression for
the goal; outcome = attended/visited a goal item within the goal window after
the first impression. `liftCI(t1,n1,t0,n0)`; incremental = lift × n1. Also
feed engagement for holdout vs treated (saves per 100 impressions). Aggregates
only; never per person.

Tests:
- `scripts/test-steering.mjs`: all §5 invariants; feed composition never
  inserts a non-candidate; holdout gets none; dismissed never returns; fatigue
  demotes; shadow impressions only for holdout.
- `scripts/test-steering-fence.mjs`: walk `steering-load.js`,
  `routes/steering.js`, `routes/steering-admin.js`: every `FROM`/`JOIN` of an
  event table carries `event_id`; no query names `registrants.created_at`; no
  read of protected `profile_key`s.
- DB smoke (DATABASE_URL, optional): `scripts/test-steering-routes.mjs` mounts
  the two routers on an in-process Express app like the older tests.

Exit gate: one live event with goals; treated vs holdout shows positive lift on
≥1 goal with CI excluding 0 OR the report explains why (n too small); feed
saves/100 impressions within 1% of holdout; no steered item over its cap.

### P3 — Live loop, capacity price, pushes, bonus points, progress, streaks

1. `steering-pace.js#runSteeringPace(pool)`: for every event with
   `steering_enabled` and `now` within `[starts_at - 1 day, ends_at + 1 day]`:
   for each active goal and each active boost:
   ```
   T_now = targetNow(goal, now)                     // cumulative target by now
   A_now = actual(goal)                             // see metrics below
   e     = (T_now - A_now) / max(goal.target_value, 1)
   {urgency, integral} = piUpdate(state, e, S.pi)    // I = beta*I + e; u = clamp(u*exp(kP*e + kI*I))
   upsert steering_state (delivered = A_now)
   ```
   Metrics: `fill_pct` → before start: projected fill × capacity; during: live
   occupancy; target = value × capacity. `visits` → distinct registrants with a
   lead scan or confirmed meeting at the exhibitor in window. `day_attendance` →
   distinct `checkin_scans` action in ('in','reentry') or session check-ins on
   that venue date.
   Wire: `/internal/cron/steering-pace` (same shape as `dispatch-trivia`) and one
   line in the opportunistic fallback.
2. Capacity price live: occupancy for running sessions from `session_check_ins`
   (in, not out); items ≥ `hardStop` leave the candidate set immediately.
   (Added in P3.) **Rooms that do not scan people in are not steered at all**
   (`roomTarget` = 0; `steerUnscanned: 1` allows them at `capacityTarget −
   unscannedMargin`): they cannot be watched live and have no scanned history
   to calibrate their forecast. **Every push and bonus also checks the room**:
   `roomForNudges` = how many more may be nudged so that the simulator's
   expected crowd plus followers stays under target; the digest's and Your
   day's +0.2 only go to rooms still under target.
   Coverage per room on the Live tab: rooms with `check_in_enabled=false` or
   zero scans show "No data", never "Empty".
3. Booth saturation: saturated now when all `meeting_capacity` tables have a
   confirmed meeting overlapping now, or the stand's activity queue (089)
   `waitEstimate` > 20 min. Saturated stands get price `lambdaCap` (not Infinity).
4. Pushes `steering-push.js#dispatchSteeringPushes(pool)` (called by the same
   cron): for each non-holdout attendee with a device token: at most
   `pushesPerDay` steering pushes per venue day; a push goes 10–15 min before a
   goal session starts if the attendee's top steered pick is that session and
   they have nothing saved in that slot. (P3: a digest's impression row names
   its first session only as a reference; it is never counted as a nudge —
   excluded from issued counts, caps and follow rates.) Evening digest at `digestHour`:
   "Tomorrow, for you: 3 sessions" (+ streak line if intact). Claim with a row
   in `steering_impressions(surface='push')` before sending, so a retried cron
   never double-sends (`WHERE NOT EXISTS` on registrant + item + day).
5. Bonus points: `steering_goals.bonus_multiplier` applies to check-ins of goal
   sessions inside the goal window. In `leaderboard.js#loadBoard`, extend the
   session sum (the `fixed` path used by `sessions.points`) with
   `* COALESCE(goal multiplier, 1)` via a LEFT JOIN on active goals whose window
   covers `checked_in_at`. Never announced before; after check-in the app shows
   "Bonus: 2× points for this session". Update `test-leaderboard.mjs`.
6. Progress cards: organizer CRUD on the Steering page (or `leaderboard.html` —
   pick Steering). `GET /api/progress` returns each active card with
   `goalProgress(card, done)`; `done` = distinct stands scanned in scope halls
   (`leads` ⨝ `exhibitor_packages` ⨝ `event_booth_units.hall_id`), distinct
   session check-ins in scope tracks, or confirmed past meetings. On reading a
   completed card, `INSERT … ON CONFLICT DO NOTHING` into
   `progress_card_completions`; the leaderboard adds an `ACTIONS` entry `card`
   worth `card.reward_points` via the `fixed` path. The feed lifts items that
   advance a card by `+0.1 × (1 - d)` (goal-gradient: stronger as d → 0). After
   completion the next card (sort_order) is offered.
7. Streaks: `GET /api/me/days` → `streakDays(dates attended, event days)`.
   Shown only in the digest and on the Me screen when intact; a missed day is
   never mentioned. Any check-in on a day counts (this is the repair rule).
8. Wait: sessions at ≥ 95% show "Full now"; stands with an activity queue show
   `waitEstimate`; otherwise nothing (no invented minutes).

Tests: `piUpdate` stability on a step change (urgency rises then settles,
never leaves clamp); push claim idempotent; digest never contains the words for
a broken streak (template test); bonus multiplier only inside the window.

Exit gate: on a live event no steered session > 95%; urgency settles; push
opt-out not higher than for announcements.

### P4 — Paid boosts, lookalikes, floor, skew guard

(Notes from P3 for whoever builds P4.) Already committed: migration 102, the
`steering_boost` entitlement and its wording, `steering-boosts.js`
(activeBoosts, lookalikeTokens with the protected-key fence, boostReport with
k-floor folding and the doubling tripwire), the portal Boost card and
`/api/exhibitor/boost`, the boosts table in the organizer report. Prepared,
not applied: the engine (boosts in `chooseSteered` after organizer goals,
lookalike relaxing the floor, exposure floor, boost pacing) and the P4 sim
phase. Parked tests: `docs/steering-p4-pending-tests.md`. Stands have no seat
capacity: their guard is the saturation price (P3 step 3). Boosts must
exclude digest rows like every other nudge count.

1. `102_steering_boosts.sql`; `packages/spec.js` add
   `steering_boost: { label: 'Visit boost', fields: ['visits'] }` and validate
   `config.visits` integer 10–100000; budget = `quantity` × `config.visits`.
   Renderers listing entitlement kinds (`exhibit-renderer.js` ~121,
   `section-renderer.js` ~3960) get a phrase.
2. Active boosts are derived: `exhibitor_entitlements e JOIN exhibitor_packages xp`
   with `e.kind='steering_boost' AND xp.status <> 'cancelled'`, key
   `boost:<e.id>`, window = event dates. No goal rows.
3. Precedence in `pickGoal`: capacity (hard) → organizer goals → boosts. A
   steering slot picks an organizer goal with prob `u_g / Σu`; if none eligible,
   a boost. Among boosts: priority
   `bid × f̄_e × psi(spent/budget)` with `bid = package price / budget visits`,
   `f̄_e` = exhibitor follow rate (betaMean), spent = incremental visits so far.
4. Lookalike seeds = that exhibitor's `leads` with `rating >= 4` or
   `stage IN ('interviewed','offer_made','offer_accepted')`, not deleted.
   Tokens per person: `i:<interest_id>`, `t:<attendee_type_id>`,
   `a:<field_id>=<value>` for choice-type registration answers only, EXCLUDING
   fields with protected `profile_key` (gender, governorate, national_id, any
   birth/age key). `lookalikeScore ≥ 0.30` widens the boost's eligible set; all
   other fences still apply. The exhibitor never receives the list.
5. Career-fair guard: when `events.career_fair`, boosts and lookalikes must not
   read protected fields (fence test), and the booth report shows audience
   composition by attendee type and interest (not by sex/region).
6. Exposure floor: in organic ranking, an exhibitor whose impressions today are
   below `floorShare × mean impressions per exhibitor` gets `+0.1` r̂ (only if
   it already has a reason).
7. Exhibitor portal Boost tile (`exhibitor-portal-renderer.js`): budget,
   incremental visits (lift × n), by day, audience composition. Star on a lead
   = existing `rating`; label "More like this".
8. Doubling tripwire: in the report, flag a boost when treated uptake / control
   uptake > 2 with ≥ 30 in each arm.

Exit gate: budgets delivered within ±20%; floor held; no protected field read
(fence test green).

(Added in P4.) A boost's reach is bounded by the fence: `boostReach` =
adoption × `boostExposure` × people the stand is relevant to, shown as "Can
reach" beside each budget. Lookalikes need `lookalikeSeedsMin` rated leads.
`labelPaid` (decision 1's hidden switch) labels a paid pick "Featured".

### P5 — Tune, team points, multi-action score

- Re-fit `showUp`, `walkIn`, `share`, `tau`, PI gains, fatigue in the simulator
  against logged events; store per event type in `steering_settings` defaults.
- Position bias: `b(s) = CTR(s) / CTR(1)` from non-steered impressions; corrected
  follow rate `f = conversions / Σ b(s_k)`.
- Multi-action score: `r = Σ_k w_k p_k − w_− p_dismiss`, `w_k ∝ 1/mean(p_k)`,
  actions = attend, save, book, rate well; p_k = per-item historical rates by
  attendee type (betaMean). Replaces the fixed 2:1 interleave.
- Team points: pool by `group_leader_id` (delegations) and `exhibitor_id`
  (stand staff) on the leaderboard.
- Optional: AI-written reasons via `match-ranker.js`'s permutation fence.

## 7. Math reference

| Name | Formula | Source |
|---|---|---|
| Normalised relevance | `r̂ = 1 − e^{−r/ρ}` | ours |
| Fatigue | `r̂ ← r̂ · φ^n`, φ = 0.7 | YouTube impression features |
| Goal gain | `gain_i = (min(d+f_i,T) − min(d,T))·u − c_i` | Alibaba guaranteed-delivery objective `min(Σ, C)` |
| Sampling | `P(i) = e^{(gain_i/gain_max − 1)/τ} / Σ_j …` (scale-free; changed in P2 — raw gains are ~0.01–0.1, so τ on them was near uniform) | Balseiro et al. entropy-regularised allocation |
| Capacity price | `c = λ·max(0, occ/cap − τc)/(1 − τc)`; ∞ at ≥ 0.95 | Christakopoulou hinge; NYC 95% |
| Pacing | `I_t = βI_{t−1} + e_t`; `u_{t+1} = clamp(u_t·exp(k_P e_t + k_I I_t))`; no D term | Balseiro et al. PID: PI best (0.949 vs 0.919), D never helped |
| Paid share | `ψ(x) = 1 − e^{x−1}`; priority = bid × f × ψ | Mehta et al. AdWords (pay-per-click extension) |
| Follow / show-up | `(α + hits)/(α + β + n)` | Beta–binomial |
| Lookalike | `max_{s∈S} |F_u∩F_s| / |F_u∪F_s|` | Yahoo lookalike, similarity method |
| Lift | Newcombe hybrid score interval (method 10) on `p1 − p0`; arms under 30 reported as "too few to tell" (changed in P2: the normal interval is degenerate at 0/n) | Newcombe 1998 |
| Holdout hash | FNV-1a 32-bit of `event:registrant` / 2^32 < share | ours |
| Goal gradient | `d = (target − done)/target`; head start h → card of target+h with h done | Kivetz et al. |

## 8. Evidence behind the numbers (one line each)

- NYC school match (Chiang, Kleinberg, Tardos, Garg 2026, arXiv 2610.08275): nudge caps by simulate + binary search; concave allocation; assumed 40% adoption, observed take-up 16.4% vs 10.5% control; 95% acceptance target.
- Alibaba traffic shaping (AAAI 2021): per-slot split p = 0.96/0.02/0.02 → −0.1% CTR, 3× less under-delivery, +15.6% target items sold.
- Balseiro, Lu, Mirrokni (dual mirror descent; PID 2022): dual price per resource, gradient = target rate − consumption; PI with decaying integral best; D useless.
- Mehta, Saberi, Vazirani (AdWords): ψ trade-off, 1 − 1/e; Balance spreads across advertisers, NOT time (time spreading = target curve).
- Stackelberg routing (Bonifaci, Harks, Schäfer; Roughgarden LLF): steer toward what the optimum needs and the crowd avoids; LLF on parallel links PoA ≤ 4/(3+α); expect partial correction.
- Das, Kamenica, Mirka: public signals never beat no information; per-person recommendations do.
- Theme-park simulation (Cheng et al., WSC 2013): guidance ignoring its own effect hurts guided users past ~35% adoption.
- YouTube 2016/2019: rank by expected time not clicks; impression fatigue; position bias correction.
- X heavy ranker: weighted sum, reply 13.5, like 0.5, negative feedback −74, report −369.
- Meta clicks (He et al. 2014): calibration ratio; top 10 features all historical; freshness.
- Ali et al. 2019: delivery optimisation skews audiences (cosmetics >90% women, bodybuilding >75% men, neutral targeting).
- Mertens et al. 2022 (d = 0.45; structure > information > assistance); Maier et al. 2022 (after bias correction only structure undecided).
- Loewenstein et al. 2015: disclosed defaults keep their effect.
- Luguri & Strahilevitz: mild dark patterns 11.3% → 25.8%, aggressive 41.9% with anger; doubling = presumptively unfair.
- Goldstein et al. 2008: descriptive norm 35.1% → 44.1%; same-room norm 49.3%.
- Kivetz et al. 2006: 20% shorter gaps near goal; head-start cards finish faster; post-reward slowdown.
- Silverman & Barasch 2023: broken streaks reduce continuation; repair attenuates.
- Deci et al. 1999: expected rewards −0.40…−0.28 on free choice; positive feedback +0.33; unexpected no harm.
- Sailer & Homner 2020: behavioural g = 0.25; competitive-collaborative > none.
- Maister: occupied, explained, fair, started waits feel shorter.
- DSA Art. 25: no interface that deceives, manipulates, or materially distorts free and informed decisions.

Full source list with links: the Phased Plan doc, "Research basis" section.

## 9. Open decisions (ask the user when reached, not before)

- Labels for paid boosts (before P4 ships to EU/US).
- `steering_impressions` retention (proposal: delete 90 days after event end; add to `/internal/cron/venue-retention`'s sweep).
- Holdout 10% vs 5%.
- "Why am I seeing this" line on cards.
- Boost pricing: per incremental visit or flat per day.
- Your day for everyone vs only app users before doors.
- First progress cards: stands per hall, sessions per track, or meetings.
- Team points: company, delegation, or both.

## 10. Done means

For each phase: migration applied locally, pure tests green, fence test green,
existing suites in §3 green, CLAUDE.md "Attendee steering" section updated
(design decisions + the new test lines in the Commands block), `graphify update .`,
and the human docs' Status reflects it.

## Changelog

- **2026-10-20 — verification pass (before P0).** Checked against the code and the local DB (:5433, migrated to 100):
  - Correct as written: the `networking_dismissals_target_kind_check` name and its `('attendee','exhibitor')` values; the 8 current `package_entitlements` kinds (102 re-lists them with `steering_boost` added); the signatures of `session-recommendations.js`, `matchmaking.js`, `meetings.js` (`openSlots` ~221, `bookMeeting` ~404, advisory lock), `leaderboard.js` (`fixed` path), and `routes/leaderboard.js` as the gate template; the cron shape in `server.js` (~416 and the ~453 fallback).
  - **Fix:** `steering_enabled` / `steering_settings` are NOT in the `PATCH /events/:id` whitelist. Add both to the list in `routes/tenant.js` (~537, next to `gamification_enabled`).
  - **Fix:** `steering.html` does not go in `lib/public-files.js`: root `*.html` pages are allowed by pattern. Only a browser-loaded JS module needs listing.
  - **Fix:** `meetings_protected` needs adding to the session PATCH `map` in `routes/program.js` (~263), as `meetings_protected: 'meetings_protected'`.
  - Baseline before any steering code (do not count these against steering): `test-meetings.mjs` has 4 failing bulk-schedule/registration cases; `test-public-files.mjs` fails `listed virtual-venue.js exists` because that file is still untracked. Everything else in §3 is green.
  - The data stand-in's sources and parameters are in `docs/STEERING_DATA.md`. Field adoption is 0.014–0.087, below the 0.10 `adoptionPrior` mean, so simulate caps at the sweep values.

- **2026-10-20 — P0 done (PROVISIONAL).** Built as planned, with these deviations:
  - The forecast gained a learned day/hour factor (`slotFactors`). Simulated MAE went from 0.151 to 0.135; the misses were all day-2 mornings.
  - `respondToMeeting`'s counter-proposal also respects protected sessions, because a proposal into one is the same leak.
  - The forecast returns `actual`, `actual_fill` and `accuracy.mae_fill` once sessions have run, so the "compare afterwards" step of the exit gate lives on the page rather than in a script.
  - The stand-in event (seed, world model, simulator) is in `scripts/`; its sources are in `docs/STEERING_DATA.md`.
- **2026-10-20 — P1 done (PROVISIONAL).**
  - The plan's draft baseline failed the P1 gate: warm MAE 0.174 at 60% savers and 0.468 at 12%. Its `walkIn × showUp` treats an event-wide ratio (walk-ins per checked-in bookmarker) as a per-person probability, and it drops anyone with no stated interest.
  - Replaced with per-person rates (`arrive`, `walkRate`, `boothRate`, learned with priors), spread over every session weighted by relevance × (1 + saves). Gate now passes: warm MAE 0.105 / 0.100, cold (priors only) 0.098 / 0.134.
  - The Forecast tab now uses the same baseline (MAE 0.114 vs 0.135).
  - `projectSession` was deleted. `computeCaps` caches baselines, so caps for 1,500 people take ~1.3 s.
  - The Simulate button moves to P2's Goals tab.
- **2026-10-20 — P2 done (PROVISIONAL).**
  - Sampling is scale-free (gain / best gain).
  - The lift interval is Newcombe's, and an arm under 30 is "too few to tell".
  - Day goals are separated from their steering window.
  - Shadows count toward the per-day cap, so the holdout runs the same decision path (ghost ads).
  - Caps are recomputed on every goal write.
  - The report shows arm balance.
  - Impression retention is 90 days (the §9 proposal, as a default).
  - Finding: at a 1,500-person event, 6% share and a 10% holdout give per-goal arms of 8–50, so no single-event per-goal lift is readable. The simulated whole-event effect of the feed alone is about +1 fill point on the target session. P3's pushes and digest are the next lever. Holdout size is put to the user (§9).
- **2026-10-20 — P3 done (PROVISIONAL).** Built as planned. Three fixes came out of the simulation:
  (1) pushes respected each item's nudge cap but not the room → `roomForNudges` guard on pushes and on the digest/Your-day bonus;
  (2) an unscanned day-2 room went 0.87 → 0.98: the simulator had expected ~55 people there and 122 came, because a room that never scans has no history to learn from → unscanned rooms are not steered by default (`steerUnscanned`);
  (3) digest impressions were counted as nudges toward their first session → excluded from issued counts, caps and follow rates.
  Finding: urgency settles at its clamps — 10 for the two fill goals (55% and 35% are above what steering can deliver), 0.1 for the stand goal (met early). Correct behaviour for an infeasible or met goal; the Simulate button's "Not reachable by steering" badge is the organizer's signal. The evening digest (A10) is the largest lever in the simulation and the least evidenced.
- **2026-10-20 — P4 done (PROVISIONAL).** Built as planned, plus:
  (1) the budget gate failed as sold: boosts delivered 3–8% of a 30-visit budget, and about the same with no organizer goals, so the limit is the fence and the share, not precedence → `boostReach` ("Can reach") on the report and in the portal, with `boostExposure` 0.05 fitted on the runs (A13);
  (2) lookalikes need 5 rated leads (`lookalikeSeedsMin`, Ma et al.);
  (3) `labelPaid` built, off (decision 1 unchanged);
  (4) a boost is paced over the event's dates, so it serves nothing before doors;
  (5) the boost's window is read from the event, not from the 60-second cache.
  Recommended to the user (§9): price boosts per person shown, not per incremental visit — a single event cannot measure the latter (holdout arms 0–8 per boost).
- **2026-10-20 — P5 done (PROVISIONAL).** Built, with these departures:
  (1) position bias is measured on steered cards (randomised positions; Joachims et al.), anchored at the highest measured position, shown on the report and NOT used to correct follow: randomisation already leaves it unbiased, so `correctedFollow` was dropped;
  (2) multi-action order built behind `multiAction`, off: the stand-in's world cannot judge it;
  (3) team points = delegations only (§9 default), the mean of the listed members, three or more;
  (4) re-fit: the share sweep keeps 6% (20% adds 0.6–1.6 key-panel points, nothing on day 2, organic saves fall at every step); τ, PI gains and fatigue were not re-fitted against the world, because that would fit its assumptions;
  (5) AI-written reasons (optional) not built.
- **2026-10-20 — After release (user request).** Steering reaches two more surfaces, both through the same decision as the feed (`steering-feed.js#decide`: fence, caps, rooms, holdout, per-day cap; no share draw):
  (1) the Home rails Highlighted sessions and Exhibitors (`POST /api/feed/promote`): the rail sends its ids and gets back at most one of them to show first, never a new item; Partners is not steered, because a sponsor has no link to a stand;
  (2) People for you (`steerPeople`, in `/networking/suggestions`): when at least `peopleProofMin` (3) of the people already suggested are in a goal session now, attending one later today, at a goal stand now (scanned in the last 20 minutes) or meeting it today, those people move to the top with that activity in the present tense. User decision: shown by default with an opt-out (`registrants.activity_visible`, migration 103, a switch in the app's profile); only people in the directory; the holdout gets a shadow.
  Each of these surfaces keeps one highlight per person per day and logs it once, so Home opens do not use up the per-day steering cap shared with the feed and pushes.
- **2026-10-20 — Same-day refinement (user request + research, docs/STEERING_REPORTS.md).** People for you: the pool is the viewer's ties (connections, delegation) plus anyone with a reason across the directory, threshold 2, ties first (Bond 2012, Centola 2010); everyone doing it is lifted, no cap (user decision, after a first build that capped it at 4). `soonness` weights goal sessions starting soon (Luo 2014, Milkman 2011). Session pushes only to people here today and not in a room running past the target's start (HeartSteps, JITAI; door scans required to filter). Cards may show saves in the last two hours (≥ 10, under the fill limit).
- **2026-10-20 — User decisions on the same-day refinement.** No cap on the people lifted; ties without shared interests confirmed; people not at the event get no same-day session pushes (they get the digest).
- **2026-10-22 — Behaviour audit fixes (docs/behavior/STEERING_AUDIT.md, migration 106).**
  (W1) An unscanned room's target is also divided by `forecastErrHigh` (2.2, S2's p90 miss), so it is steered only while the high end of its forecast stays under 75%; a steward can mark any room full from the staff app (`POST /sessions/:id/room-full`, `sessions.room_full`), which sets its target to 0 everywhere.
  (W2) The per-card tests are analysed one unit per person, item, day and surface, with intervals that resample people (`clusterLiftCI`); the engagement guard likewise. An A/A check in `test-steering.mjs` holds it.
  (W3) Both social-proof lines count the viewer's own type; the type line says "saved or attended"; a running room is judged on who is inside.
  (W4) The digest has its own 50/50 coin (`digestHoldout`); A10 is 0.02 / 0.05 / 0.10.
  (W5) The holdout is keyed on the delegation (`holdoutKey`): a delegation shares one arm, and intervals resample delegations.
  (W6) A goal Simulate calls unreachable (`steering_goals.infeasible`, written with the caps) is held at `uMaxInfeasible` (2).
  (W7) Multi-action rates are debiased by position, and the order is a per-person coin (`multiActionShare`), reported as `feed_order`.
  (W8) Boost priority uses the event-wide follow rate, not the stand's own.
  (W9) A lookalike lowers a paid stand's floor by `lookalikeFloorRelax` (0.1), not to any r̂ > 0; `labelPaidTest` (off) can label a share of paid cards to measure the label's cost.
  (W10) "X is at this stand now" is not offered at a saturated stand. Telling a marked person they are featured is still open (v2 §12).
  (I11) A hunter scanned in at the door starts with that scan as step 1 of a one-longer hunt, by a per-hunter coin (`huntHeadStart`, `hunt_runs.head_start`).
  (I12) The Goals tab shows each goal's expected arms and smallest detectable effect after Simulate; one goal may be named the main result (`is_primary`), and the report states how many comparisons it shows.
