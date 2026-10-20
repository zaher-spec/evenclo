# Attendee steering: phase reports

One report per phase, appended in order. The plan is `docs/STEERING_PLAN.md`; the data behind the stand-in event is `docs/STEERING_DATA.md`.

## Provisional results — validate at the first live event

Every number below comes from the simulated event (`scripts/simulate-steering-event.mjs` on the seed from `scripts/seed-steering-demo.mjs`). **PROVISIONAL — simulated on public-data-grounded seed, needs a live event.** A live event should confirm or overturn each one in a single pass.

| # | Phase | Result (provisional) | What the live event must measure |
|---|---|---|---|
| V1 | P0→P1 | Forecast error: 11.4 fill points MAE (CI 10.8–12.0) since P1 put the forecast on the simulator's baseline (13.5 with P0's formula plus day/hour factors, 15.1 with the plan's formula) | Projected fill before doors vs scanned fill afterwards (`accuracy.mae_fill` on the Forecast tab). Needs a past edition with scanning on |
| V2 | P0 | Learned show-up 0.36 and walk-in 1.57 per bookmarker, far from the 0.6 / 0.5 priors | The same two numbers from a real past event's rows. The split in the stand-in is an assumption (A4) |
| V4 | P1 | The simulator's no-steering baseline reproduces fill at MAE 0.10–0.13 (≤0.15 gate), at 60% and at 12% of attendees saving sessions | Run Simulate before doors, then compare with scanned fill (the Forecast tab's `accuracy.mae_fill` now measures exactly this) |
| V5 | P1 | `walkRate` (P(enter a session \| present, nothing saved)) ≈ 0.26 and stable whatever the share of savers | Learned from a real past event's rows |
| V6 | P1 | Caps for 1,500 attendees and 3 goals compute in ~1.3 s | Time `POST /steering/caps` on the real event; the shortcut threshold is 20 s |
| V7 | P2 | Feed engagement unaffected by steering: 0.25 vs 0.23 saves per 100 session cards, difference +0.02 (CI −0.13 to +0.12) | Report tab, "Sessions saved per 100 For You cards", steered vs holdout |
| V8 | P2 | No steered item over its cap; busiest goal room peaked at 80% | Report tab `over_cap`, and scanned fill of goal rooms |
| V9 | P2 | Whole-event effect of the feed alone at 6% share: about +1 point of fill on the key panel (CI includes 0); nothing measurable on day-2 morning or the small stands | Goal fill on a steered event vs its own forecast (the holdout cannot measure an effect this size at 1,500 people) |
| V10 | P2 | Per-goal holdout arms of 8–50 people: no goal lift is detectable at one 1,500-person event | Arm sizes in the report; decide holdout size and pooling (see open questions) |
| V11 | P3 | Evening digest raises next-day return: +0.055 / +0.120 / +0.179 (CIs above 0); +11 / +63 / +109 day-2 attendees | Report "digests" row: came on day 2, sent vs holdout. **Rests on A10** |
| V12 | P3 | With pushes, key-panel lift is readable: +0.07 to +0.10 (CIs above 0), whole-event +1.4 to +5.5 fill points | Goal row in the report, and scanned fill vs forecast |
| V13 | P3 | No goal room above 95% once unscanned rooms are excluded and pushes check the room | Scanned peak fill of every goal room, and that unscanned rooms got no steered impressions |
| V14 | P3 | Push opt-out no higher than for announcements: untested | Opt-out rate per push type on the live event |
| V15 | P4 | A paid boost delivers what the steered slots allow, not what was sold: 3–8% of a 30-visit budget per stand; ~5% of the people a stand suits ever get a boost card (A13) | Report "Visit boosts": budget vs "can reach" vs shown, and stand scans vs the stand's own forecast |
| V16 | P4 | Per-boost incremental visits are never readable at 1,500 people: holdout arms 0–8 | Pool boosts across events, or price on what is observable (people shown) |
| V17 | P4 | The exposure floor lifts the quietest stands: stands under half the mean impressions 10–12 → 0–1 | Impressions per stand per day in the report |
| V18 | P4 | Lookalike relaxation, `labelPaid` and the doubling tripwire were never exercised in the world | Rated leads per stand, labelled-card follow rate, tripwire flags |
| V19 | P5 | Raising the share from 6% to 20% adds 1–2 fill points on the key session, nothing on day 2, and organic saves fall with every step (CIs include 0) | Organic saves per 100 cards, steered vs holdout, at the event's share |
| V20 | P5 | Position bias: untestable on the stand-in (the world's follow does not depend on position) | `positions` on the Report tab, from randomised steered cards |
| V21 | P5 | Multi-action order: untested (off) | Organic action rates per kind; then an A/B of `multiAction` |
| V22 | P5 | Delegation team points: effect untested | Delegations' members' points vs individuals' |
| V23 | Same day | People for you with ties first and a threshold of two: untested by the simulator (it does not model people) | Follow rate of steered People highlights, shown vs holdout, and whether ties beat strangers |
| V24 | Same day | Pushes only to people here today and free | Push follow rate on site vs the P3 baseline; complaints about pushes during a session |
| V3 | P0 | Protecting the key session: people who saved it and had a clashing meeting went from 25 to 0; its audience +15.2 (95% CI +8.1 to +22.3, paired over 5 seeds) | Protect one session whose saved-by list overlaps a busy stand's meetings; compare its scanned audience with the forecast and with a comparable unprotected session |

---

## P0 — Forecast, conflict report, protected sessions (2026-10-20)

### What was built
- **Migration** `migrations/101_steering.sql`: the whole P0–P3 schema, as drafted in the plan. It applies twice cleanly, and `test-migrate` is green.
- **`steering.js`** (pure, no imports): every §5 export, plus `learnRates`, `projectSession`, `slotFactors` and `slotKey` for the forecast.
- **`steering-load.js`**: `learnFromHistory` (the tenant's past events, scanned sessions only) and `loadForecast` (projection, actuals once a session has run, meeting conflicts).
- **`meetings.js`**: `protectedWindows` and `inProtected`. A protected session is skipped in `openSlots`. `bookMeeting` refuses a booking into it with a 409 unless the organizer makes it. A **counter-proposal** into it is refused too, a path the plan did not list.
- **`routes/program.js`**: the session PATCH accepts `meetings_protected`. **`routes/tenant.js`**: the event PATCH accepts `steering_enabled` and `steering_settings`, cleaned down to the known keys.
- **`routes/steering-admin.js`**: `GET /dashboard/api/events/:eventId/steering/forecast`. Owner and admin can write; viewer can read; check-in and finance get 403. Mounted in `server.js` after the leaderboard router.
- **`steering.html`** (Engagement → Steering): the Forecast tab lists sessions worst-first, with the clash in plain words, a "Protect from meetings" switch per row, and a "No data on the day" warning where scanning is off. Added to `shell.js` SURFACES, `currentKey`, and two Ctrl+K entries.
- **Stand-in event:** `scripts/steering-world.mjs` (world model and minute-by-minute replay), `scripts/seed-steering-demo.mjs` (two editions; 2025 played out with no steering), `scripts/simulate-steering-event.mjs`.

### Tests
- `scripts/test-steering.mjs`: **27 passed**. It covers all six §5 invariants plus the forecast math and slot factors.
- `scripts/test-steering-routes.mjs` (DB): **11 passed**. It covers the forecast on the seed, the role gate, a 404 for another tenant, and protected sessions through slots, bookings, organizer bookings, counter-proposals, touching ends, and another event's session.
- Fixed on the way:
  - one wrong test assumption: the 30-minute meeting grid never touches 14:45;
  - a float equality in a test;
  - `bulk()` in the seed wrote explicit NULLs when rows had different key sets.
- Existing suites:
  - Green: `test-gate-scope` (158), `test-skin` (13), `test-inline-js` (24), `test-registrants-columns`, `test-migrate`, `test-meeting-tables` (10), `test-session-recommendations`, `test-leaderboard`.
  - Failing before steering existed, unchanged by it:
    - `test-meetings`: 4 bulk-schedule and registration-pick cases.
    - `test-public-files`: `virtual-venue.js` is untracked.
    - `test-shell-search`: "App tabs" on `app-settings.html`.
  - The new steering search entries pass.

### Simulation (PROVISIONAL — simulated on public-data-grounded seed, needs a live event)
Five seeds. Each reseeds `demo-steering-2026`, replays both days with no steering, then reads the forecast as it stood before doors and compares it with what happened.

| Measure | Plan's formula | With day/hour factors |
|---|---|---|
| Forecast MAE, all scanned sessions | 0.151 (CI 0.142–0.160) | **0.135 (CI 0.133–0.137)** |
| Forecast MAE, sessions with ≥20 check-ins (P1's gate set) | 0.150 | **0.136** |
| Mean bias (forecast − actual) | +0.009 | +0.038 |

What the history learned: show-up **0.361** and walk-in **1.57** from 4,528 saved sessions at the 2025 edition.

The protected key session ("Panel: buying technology clinicians actually use", day 1, 14:45), PROVISIONAL:

| | Unprotected | Protected |
|---|---|---|
| People who saved it and have a meeting then | 25 | **0** |
| Audience | 194.4 (CI 180.5–208.3) | 209.6 (CI 198.8–220.4) |
| Paired gain | | **+15.2 (CI +8.1 to +22.3)** |

**Exit gate.** On the stand-in, the forecast is available before doors and one session was protected. MAE is logged at 13.5 points. The plan sets no threshold for P0; P1's ≤15 points is already met. PROVISIONAL.

### Assumptions checked
| Assumption | Result | Evidence or only the simulator? |
|---|---|---|
| §6 P0 forecast `showUp × B × (1 + walkIn)` | **Contradicted in part.** It misses day-2 mornings: people saved those sessions but had not arrived. The worst errors (over-forecast by 30–50 points) were all day-2 morning sessions | Depends on the simulator, but the day-2 ramp comes from SFHH (S3). The fix is learned from the tenant's own history, so it costs nothing where the effect is absent |
| Prior show-up 0.6 and walk-in 0.5 | **Contradicted** on the stand-in: 0.36 and 1.57 | Depends on the simulator: the product matches S2 (median 0.9), but the split is A4. Only a real past event can settle it |
| Prior weight 50 and the 10-pseudo-count show-up prior | Could not test: the stand-in has 4.5k bookmarks of history, so the priors barely matter | A first event with no history is the case to watch |
| A protected session gains audience | **Supported** (+15, CI excludes 0) | Depends on the simulator: the model says a person with a meeting skips the session (85% keep the meeting, A2) |
| Bookmarks are a usable forecast base at all | Supported when 60% of attendees save (A6) | A6 is unsourced. S8 suggests ~12% save at an academic conference, so P1 runs both |

### Research
- **Pheedloop Event Data Lab #08** (S2): its day index (day 2 = 1.03, day 3 = 0.88) and time-of-day index already sit in the world model. Its warning that per-session bookmark forecasts miss both ways (p10 37%, p90 220%) is why the forecast now reports its own error.
- **Bhardwaj et al., Attendee-Sourcing (CHI 2014)** ([arXiv 1409.6680](https://arxiv.org/abs/1409.6680), read in full): ~12% of attendees marked papers, median 14 marks each, months ahead. This contradicts A6's 60% savers. Added as S8.
- **Vangerven et al., Conference scheduling: a personalized approach**: full text not reachable. Its abstract confirms session-hopping is the norm, which the world model ignores (one room per slot). This is recorded as a simulator limit, not built.
- **Scheduling conferences using data on attendees' preferences** (JORS 2024): paywalled, not used.

### What changed for the next phase
- The plan's P0 formula gains `× slotFactor(day, hour)`, learned from history (changelog entry below).
- P1 must report its gate MAE at both A6 = 60% and A6 = 12% savers.
- The plan said `session_check_ins` reaches its event through `sessions`. It actually carries `event_id`, and the loaders now use it directly.

### Open questions for you
- None that block. One worth knowing now: the forecast reads **0.36 show-up per saved session** on the stand-in. If your past events have scanning on, run the Forecast on one of them; the real number will tell us whether the world model's split (A4) is right.

---

## P1 — Simulator and nudge caps (2026-10-20)

### What was built
- **`steering-sim.js`** (pure): `baseline`, `expectations`, `eligiblePairs`, `allocate` (round by round, fewest options first), `computeCaps` (binary search per capacitated goal item, ≤10 rounds, baselines cached), `goalReached`.
- **`steering-load.js`**:
  - `loadCatalog`, the event-wide sessions and stands with their topics; the P2 feed shares it.
  - `relevanceFor`, normalised relevance from the existing `scoreSession` and `scoreCandidate`, so steering's notion of "relevant" is the organic recommenders' own.
  - `goalItemKeys` and `loadSimInput`.
  - `learnFromHistory` now also learns `arrive`, `walkRate` and `boothRate`.
- **Endpoints**, both owner/admin only:
  - `POST /dashboard/api/events/:eventId/steering/caps` replaces `steering_caps` in one transaction and returns caps, infeasible goals and `took_ms`.
  - `POST …/steering/simulate` takes draft goals and writes nothing.
- **Forecast tab:** the projection is now the simulator's baseline. The tiles show: share who come at all, share who come to what they saved, share who walk into a session.

### Tests
- `scripts/test-steering-sim.mjs` (new): **14 passed**. It covers all five cases in the plan (sums, adoption 0 = baseline, caps never push past target, one each before two, scarce options first, determinism), plus walk-in spread, stand slots, eligibility, infeasible goals, and cap 0 when a room is already over target.
- `scripts/test-steering.mjs`: **27 passed**. A `learnRates` test for the new rates was added; `projectSession` and its tests were deleted with the function.
- `scripts/test-steering-routes.mjs`: **15 passed**, with 4 new: simulate writes nothing and never exceeds target; a bad draft is a 400 naming it; a viewer cannot simulate or write caps; caps replace the last run.
- Fixed on the way: two wrong expectations in my own tests, and a bash heredoc quoting failure (edits now go through script files).

### Simulation against the exit gate (PROVISIONAL — simulated on public-data-grounded seed, needs a live event)
Gate: simulated no-steering fill vs actual fill, MAE ≤ 0.15 over sessions with ≥20 check-ins. 3 seeds per row.

| Model | Savers | Cold (2025, priors only) | Warm (2026, learned from 2025) | Gate |
|---|---|---|---|---|
| Plan's draft | 60% | 0.109 | 0.174 (CI 0.165–0.183) | **fail** |
| Plan's draft | 12% | 0.178 | 0.468 (CI 0.457–0.479) | **fail** |
| Revised (per-person rates) | 60% | 0.098 | **0.105 (CI 0.092–0.117)** | pass |
| Revised (per-person rates) | 12% | 0.134 | **0.100 (CI 0.080–0.120)** | pass |

How the revision was chosen. On one replay, prototype A (learned per-person walk-in rate only) scored 0.153 / 0.223. B (spread over every room) scored 0.122 / 0.149. C (B weighted by how often each room was saved) scored 0.108 / 0.108. C shipped.

- **Caps:** 3 demo goals (the key panel at 55% fill, the day-2 morning at 35%, six Bronze stands at 240 visits) on 1,500 attendees took **1.27–1.33 s**. 10 capacitated items were capped, and no goal was infeasible at the default adoption (0.10).
- **Sensitivity sweep and holdout:** not applicable in P1, which is the no-steering baseline. They start in P2.

### Assumptions checked
| Assumption | Result | Evidence or only the simulator? |
|---|---|---|
| §5 walk-in mass `walkIn × showUp` over relevant items only | **Contradicted** (gate failed) | The failure is structural: a ratio used as a probability. That conclusion does not depend on the simulator; the size of the error does |
| Per-person walk-in rate is a stable quantity | **Supported** (0.259 vs 0.267 across a fivefold change in savers) | Depends on the simulator: the world model's walk-in behaviour does not depend on bookmarks by construction. A live event must confirm it (V5) |
| Greedy round-robin allocation is fair | **Supported** by the tests (one each before two, scarce first) | Pure logic, no simulator dependency |
| Caps keep expected fill ≤ 90% | **Supported** in expectation | Whether it holds for *realised* fill is P2's gate ("no steered item over its cap", "no steered session > 95%") |
| `adoptionPrior` mean 0.10 | **Kept**, on purpose: it sits above every field figure (0.014–0.087), so caps err toward protecting rooms, as NYC's did at 40% | S5/S6. The engine replaces it with the event's own follow rate after ~50 steered impressions |
| A6, 60% of attendees save sessions | **Untestable**, but no longer load-bearing: the gate passes at 12% too | S8 |

### Research
- **Alibaba traffic shaping** ([arXiv 2112.14941](https://arxiv.org/abs/2112.14941), read in full). Deployed A/B test: −0.89% purchase rate (−2.53% for the PID baseline) for a large gain in target delivery. It sets the expectation for P2's 1% engagement gate: a full-feed shaping system paid about 1%, and ours touches one slot in ~6% of requests. Added as S9.
- **DellaVigna & Linos** and **Chiang et al.** (already S5/S6) reread for the adoption prior: kept at 0.10 as a conservative cap input.
- **Conference Navigator / TalkExplorer** (Brusilovsky group): only abstracts and a student report were reachable; no uptake figures. Not used.

### What changed for the next phase
- P2's feed engine uses `relevanceFor` and `loadCatalog`, the same relevance the simulator uses, so caps and the feed agree on who is eligible.
- P2 builds the Simulate button and the "Not reachable by steering" badge on the Goals tab.
- The demo goals are fixed in `simulate-steering-event.mjs#demoGoals`. P2's gate is measured on them.

### Open questions for you
- None blocking.

---

## P2 — Goals, feed engine, For You feed, Your day, holdout, impressions (2026-10-20)

### What was built
- **Organizer side:**
  - goals CRUD (`/events/:eventId/steering/goals`), with ids checked against the event, the measure matched to the kind, and the window taken on the venue clock;
  - **caps recomputed on every goal write**, so a goal is never served uncapped;
  - `steering_enabled` and `steering_settings` on the event PATCH;
  - the report (`/steering/report` and `.csv`): treated vs holdout per goal with Newcombe intervals, an arm-size note, arm balance (app share, arrivals), and over-cap items;
  - Goals and Report tabs on `steering.html`, with Simulate and a "Not reachable by steering" badge.
- **Engine:** `steering-feed.js#buildFeed` / `buildDay`, and `steering.js#chooseSteered`, the pure decision covering caps, hard stop, slot limit, met goals, and the permutation fence.
- **Attendee router** `routes/steering.js`: `GET /api/feed`, `GET /api/feed/day` (with `exclude=` for Swap), `POST /api/feed/day/confirm`, and `POST`/`DELETE /api/feed/dismiss`. The phone never receives a steering flag.
- **App** (`../evenclo-attendee`, branch `steering`):
  - the `feed` home widget (rail of cards with Save, Walk there, Not for me);
  - the `YourDayScreen` (Keep, Swap, Clear);
  - `app-home.js` vendored byte-identical;
  - Arabic for every new string.
- **Retention:** steering impressions are deleted 90 days after the event ends, in the venue-retention sweep. This is the plan's own §9 proposal, applied as a reversible default.

### Tests
- `test-steering.mjs` **33** (added: `chooseSteered` invariants, Newcombe's published example, the tiny-arm case, a PI step change); `test-steering-sim.mjs` **14**; `test-steering-fence.mjs` **130 checks**, including that it catches each bad statement shape; `test-steering-routes.mjs` **35** (P2 adds goals, feed, holdout shadows, dismissals, fatigue, Your day, the report and CSV).
- Existing suites green: `test-gate-scope` 159, `test-skin`, `test-inline-js` 24, `test-registrants-columns` (91 statements), `test-migrate`, `test-app-home-layout` 14, `test-session-recommendations`, `test-leaderboard`, `test-earn-swap`. App: `test-parses` (87 files) and `test-i18n` (672 Arabic entries).
- Unchanged pre-existing failures: `test-meetings` (4), `test-public-files` (untracked `virtual-venue.js`), `test-shell-search` ("App tabs").
- **Bugs found by the tests and simulation, and fixed:**

| Bug | Fix |
|---|---|
| The softmax temperature was larger than the gains, so the choice was almost uniform (a heavily priced item still won 37%) | Scale-free softmax |
| The normal-approximation interval called 0/10 against 15/135 significant | Newcombe score interval |
| A day goal could not steer until its day had begun | A day goal's sessions are separated from its steering window |
| The per-day cap ignored shadows, so the holdout got shadows on occasions a treated attendee would have been capped out | Ghost-ads symmetry: shadows count toward the cap |
| The report query had a leftover `$6` parameter | Fixed |
| `toCsv` was called with one argument instead of two | Fixed |
| Social proof could not work: `attendeeViewer` returns no attendee type | The route loads the type |

### Simulation against the exit gate (PROVISIONAL — simulated on public-data-grounded seed, needs a live event)
Three seeds per row, **each seed with its own event id so its holdout is drawn afresh**. My first sweep reused one holdout across seeds; its intervals were too narrow, and it produced a spurious negative lift (12/17 vs 108/273). Goals:
- the key panel at 55% fill;
- the day-2 morning at 35% fill, steering from the event start;
- six Bronze stands, 240 visits.

| Share | Adoption | Key panel: shown vs holdout (lift, CI) | Day-2 morning | Bronze stands | Saves/100 cards: steered vs holdout (diff, CI) |
|---|---|---|---|---|---|
| 6% | low 0.014 | 18/101 vs 0/8: +0.18 (−0.15, +0.26) | 67/159 vs 4/14: +0.14 (−0.14, +0.32) | 22/268 vs 2/24: 0.00 (−0.18, +0.07) | 0.251 vs 0.232: +0.02 (−0.14, +0.12) |
| 6% | mid 0.059 | 20/101 vs 0/8: +0.20 (−0.13, +0.29) | 67/159 vs 4/14: +0.14 (−0.14, +0.32) | 28/268 vs 2/24: +0.02 (−0.16, +0.10) | 0.252 vs 0.232: +0.02 (−0.13, +0.12) |
| 6% | high 0.087 | 22/101 vs 0/8: +0.22 (−0.11, +0.31) | 66/159 vs 4/14: +0.13 (−0.14, +0.32) | 30/268 vs 2/24: +0.03 (−0.15, +0.10) | 0.256 vs 0.232: +0.03 (−0.13, +0.13) |
| 10% | mid | 29/142 vs 0/15: +0.20 (−0.01, +0.28) | 107/262 vs 11/27: 0.00 (−0.19, +0.17) | 48/418 vs 4/50: +0.04 (−0.08, +0.09) | 0.247 vs 0.232: +0.02 (−0.14, +0.12) |

**Whole-event effect** (paired against the same seed with steering off, which the simulator can see and a live event cannot):

| Goal | At 6% share | At 10% share |
|---|---|---|
| Key panel fill | +0.7 / +0.9 / +1.1 points (low / mid / high adoption), all CIs include 0 | +1.3 points |
| Day-2 morning fill | ±0.1 point | ±0.1 point |
| Bronze visits | −3 to −0 (noise; CI ±12) | +4 (CI ±21) |

- **No item over its cap** in any of 12 steered runs.
- **Busiest goal room peaked at 80%** of capacity (the limit is 95%).

**Exit gate (PROVISIONAL):**
1. Positive lift with CI excluding 0 on ≥1 goal: **not met**. The report explains why, which is the gate's alternative branch: no holdout arm reaches 30 people, so every row says "too few to tell".
2. Feed saves per 100 within 1 of the holdout: **met** (+0.02, CI −0.13 to +0.12, read as absolute saves per 100; the relative difference is +9% and pure noise at this n).
3. No steered item over its cap: **met**.

### Assumptions checked
| Assumption | Result | Evidence or only the simulator? |
|---|---|---|
| §5 softmax at τ = 0.15 on raw gain | **Contradicted:** gains are ~0.01–0.1, so the choice was near uniform | Arithmetic, no simulator needed. Fixed with scale-free relative gain |
| §7 lift interval, normal approximation | **Contradicted** for event-sized arms (degenerate at 0/n) | Arithmetic. Fixed with Newcombe; the published example is in the test |
| A 10% holdout gives a readable lift per goal at one event | **Contradicted.** At 1,500 attendees and a 6% share, each goal's holdout arm is 8–50 people. Detecting a +6-point lift on a 20% base needs about 770 per arm | Power arithmetic plus simulated arm sizes. The arm sizes depend on the simulator's app-open rate (A3) and the share |
| `share` 0.06 is enough to move a goal | **Contradicted on the stand-in.** About 1 point of fill on the key panel; 10% adds little | Depends on the simulator: the world's adoption comes from S5/S6 email field trials (A5). Whether an in-feed card behaves like an email is untested |
| Steering does not hurt organic engagement | **Supported**: +0.02 per 100, CI ±0.13 | Depends on the simulator: the save model (A7) values steered and organic cards by r̂ alike |
| Day goals | **Contradicted as specified**: window and items conflated | Design logic. Fixed (see changelog) |
| Shadow impressions as the control (the plan's design) | **Supported in principle** by Ghost Ads, **with one asymmetry fixed** (the cap) | Literature (S11) |
| Social proof threshold ≥10 of one's own type | **Untestable** here: the world does not respond to social proof | Simulator limit |

### Research
- **Johnson, Lewis & Nubbemeyer, "Ghost Ads"** ([NBER working version](https://conference.nber.org/conf_papers/f84173.pdf), read in full; JMR 54(6) 2017).
  - Shadow impressions are ghost ads. Their "predicted ghost ads" rule is that both arms run through one decision path, which **found and fixed the cap asymmetry**.
  - They note that an even split maximises precision and that platforms use small controls to save cost. That is the trade-off behind the holdout-size question below.
- **Bell et al. 2023, Drink Less micro-randomised trial** ([JMIR mHealth, PMC10337295](https://www.ncbi.nlm.nih.gov/pmc/articles/PMC10337295/), read). A notification makes opening the app in the next hour 3.5× as likely (CI 2.91–4.25), with no effect on time to disengagement. This supports **short-lead pushes** (P3's 10–15 minutes) and argues against counting on retention effects. Added as S12.
- **Gurol-Urganci et al. 2013, Cochrane CD007458** ([abstract](https://www.cochranelibrary.com/cdsr/doi/10.1002/14651858.CD007458.pub3/full), read). Text reminders: attendance 67.8% to 78.6%, RR 1.14 (1.03–1.26). This becomes P3's digest effect on day-2 return (A10 transfers it from clinics to conferences). Added as S10.
- **Free et al. 2013, PLoS Medicine** (via [DOAJ](https://doaj.org/article/ec8bd443e42040e79ee9b9beb32785bd), abstract only): SMS reminder RR 1.06 (1.05–1.07). A lower anchor, recorded.
- **Alibaba traffic shaping** (S9, from P1) holds for the engagement gate: our cost sits inside their −0.9%.

### What changed for the next phase
- P3's simulator gets the two channels the research supports: session pushes followed at the adoption sweep (A11), and the digest rescuing day-2 non-returners at S10's 6% / 33% / 55% (A10).
- P3 report rows add digest lift (sent vs shadow), measured by "came that day".
- Plan changes are in the changelog (softmax, Newcombe, day goals, ghost-ads cap, report balance).

### Open questions for you (§9, reached in P2)
I built each on its reversible default rather than stop. Each is one setting or one line to change.
1. **Holdout size** (10% vs 5%). The evidence argues against 5%, and 10% is already too small to read a goal at a 1,500-person event. Options:
   - (a) keep 10% and read lift **pooled across goals and events**, which the report can add;
   - (b) run a **measurement event at 30–50%** to calibrate, then go back to 10%;
   - (c) keep 10% and accept per-event reports saying "too few to tell".

   I recommend (b) for the first live event.
2. **"Why am I seeing this" line.** Default built: every card shows its organic reasons ("About Digital health"), which are true for steered cards too, and nothing says steered. Tell me if you want an explicit line.
3. **Your day for everyone or app users only.** Default built: anyone with the app session or their personal `?t=` link.
4. **Impression retention.** Default built: 90 days after the event ends (the plan's proposal).

---

## P3 — Live loop, pushes, digest, bonus points, progress, streaks (2026-10-20)

### What was built
- **`steering-pace.js#runSteeringPace`**: a multiplicative PI controller per goal on cumulative progress.
  - Delivered is measured in the goal's own units: check-ins once a session has started and the simulator's projection before; distinct visitors for a stand goal; distinct people seen that day for a day goal.
  - Wired to `/internal/cron/steering-pace` and the opportunistic sweep.
- **`steering-push.js#dispatchSteeringPushes`**:
  - Session pushes go 10–15 minutes ahead of a goal session, at most two per person per day, to people with nothing saved then.
  - An evening digest goes out in the digest hour about tomorrow.
  - Each push is claimed by its impression row before it is sent, so a retried cron sends nothing twice. Holdout members get shadows, never a push. Nothing is claimed without FCM.
  - The wording is pure, tested, and never mentions a missed day.
- **Room safety**, all added from this phase's simulation (below):
  - `steering.js#roomForNudges` and `roomTarget`;
  - unscanned rooms are never steered (`steerUnscanned` defaults to off);
  - the digest is never counted as a nudge.
- **Points:** a bonus multiplier on goal sessions inside the goal window (`leaderboard.js`; the board and `earnedFor` share one SQL fragment); `card` points for completed progress cards.
- **Progress cards:** CRUD with halls and tracks checked against the event, `GET /api/progress` (counted from real rows, recorded once, next card offered), and a goal-gradient lift in the feed.
- **Days and waits:** `GET /api/me/days`; a stand saturation price; an honest `wait_minutes` only where a queue has a clock.
- **Pages:** the Live tab (urgency, due-by-now; "No data", never "Empty") and the Progress tab.
- **App:** the progress card and the every-day line on Me; the after-check-in bonus line on a session.
- **Retention:** impressions are deleted 90 days after the event (venue-retention sweep).

### Tests
- `test-steering.mjs` **35**: adds the PI step change, `roomForNudges` and `roomTarget`.
- `test-steering-sim.mjs` **16**: adds an item target, and target 0 giving cap 0.
- `test-steering-push.mjs` **10**: no missed-day, pressure or count wording; plain standard Arabic.
- `test-steering-fence.mjs` **131 checks**: adds a cron tag that covers the events table alone, and registration answers only with the protected keys excluded.
- `test-steering-routes.mjs` **36**:
  - the room guard stops pushes toward a room already expected to fill;
  - a claim is idempotent, the holdout is never sent anything, nothing is claimed without FCM;
  - the digest goes once, in its hour, about tomorrow;
  - pacing writes state;
  - the bonus applies only inside the window, and the board agrees with the wallet;
  - cards are validated and counted from real rows;
  - days attended;
  - Live.
- **Existing suites:** green for `test-leaderboard` 14, `test-earn-swap`, `test-gate-scope` 159, `test-skin` 13, `test-inline-js` 24, `test-registrants-columns` (92), `test-migrate`, `test-session-recommendations` and `test-app-home-layout` 14. App: parses (87 files) and the Arabic ratchet (672 entries). Unchanged pre-existing failures: `test-public-files`, `test-shell-search`, `test-meetings`.
- **Bugs found and fixed:**
  - a 30-second cache made a test read a stale capacity; the test now clears the cache;
  - P4 tests had been committed before the P4 engine existed; they are parked in `docs/steering-p4-pending-tests.md`;
  - the three room-safety faults below.

### Simulation against the exit gate (PROVISIONAL — simulated on public-data-grounded seed, needs a live event)
Three seeds per level, each with its own holdout. A session push is followed at the sweep's adoption (A11). A digest brings back a day-2 non-returner at S10's no-show reduction (A10: 6% / 33% / 55%).

| | low (a 0.014, rescue 0.06) | mid (a 0.059, rescue 0.33) | high (a 0.087, rescue 0.55) |
|---|---|---|---|
| Pushes per run | ~2,180 | ~2,190 | ~2,160 |
| **Key panel**, shown vs holdout | 217/1527 vs 14/189: **+0.068 (0.019, 0.103)** | 246/1527 vs 14/189: **+0.087 (0.037, 0.122)** | 272/1527 vs 14/189: **+0.104 (0.054, 0.140)** |
| Key panel, whole event vs steering off | +1.4 points (−0.9, +3.7) | **+3.6 points (+2.9, +4.2)** | **+5.5 points (+3.2, +7.8)** |
| **Day-2 morning**, shown vs holdout | +0.009 (−0.06, +0.07) | +0.052 (−0.02, +0.11) | **+0.077 (0.008, 0.14)** |
| Day-2 morning, whole event | +0.5 points (ns) | **+2.5 points (+0.6, +4.4)** | **+4.3 points (+1.6, +7.1)** |
| **Digest**, came next day, sent vs holdout | 1835/2388 vs 204/286: **+0.055 (0.003, 0.113)** | 1990/2388 vs 204/286: **+0.120 (0.068, 0.177)** | 2108/2368 vs 202/284: **+0.179 (0.128, 0.235)** |
| Day-2 attendees vs steering off | **+11 (3, 19)** | **+63 (50, 76)** | **+109 (94, 124)** |
| Bronze stands (no stand pushes in P3) | arms 76 vs 10: too few to tell | same | same |
| Highest goal-room fill, per seed | 0.77 / 0.76 / 0.81 | 0.80 / 0.81 / 0.86 | 0.85 / 0.82 / 0.89 |
| Goal rooms over 95% | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 |
| Items over their cap | 0 | 0 | 0 |

**Before the room-safety fixes**, one seed at high adoption reached **0.98 in Room C on day 2**: an unscanned room where the simulator expected ~55 people and 122 came. Also, 167 digest recipients had been counted as nudges toward that room.

**Exit gate (PROVISIONAL):**
1. **No steered session over 95%: met**, after the fixes.
2. **Urgency settles: met, but at the clamps.** The two fill goals sit at 10 because 55% and 35% are above what steering can deliver; the stand goal sits at 0.1 because it was met early. That is correct for an infeasible or met goal, and the step-change test shows it settles in between on a reachable one. The organizer's signal is the Simulate badge, "Not reachable by steering".
3. **Push opt-out not higher than for announcements: untestable** in simulation (there is no opt-out model). It stays on the provisional list for the first live event.

### Assumptions checked
| Assumption | Result | Evidence or only the simulator? |
|---|---|---|
| A nudge cap is enough to protect a room | **Contradicted.** Pushes and bonuses need a live room check (`roomForNudges`) | The mechanism is arithmetic; its size depends on the simulator |
| A margin protects an unscanned room | **Contradicted.** Its forecast was half the real crowd, because it has no scanned history | Depends on the simulator (the world's Room C is popular and unscanned), but the logic stands on its own: no observation, no calibration |
| The digest holds day 2 | **Supported if A10 holds**: +11 to +109 day-2 attendees | **Simulator-only.** A10 transfers clinic reminders (S10) to conference days. The most important thing a live event must measure |
| Pushes make the holdout readable | **Supported**: arms of ~190 on the key panel | Depends on the simulator's app-install rate (A3b) and the per-day cap |
| PI urgency, β 0.95, kP 0.5, kI 0.5 | Settles on a reachable goal (test); pins at the clamps on infeasible or met ones | The test is arithmetic; the pinning follows from the demo goal targets |
| Bonus points do no harm when unannounced (Deci et al.) | **Untestable**: the world does not model points | — |
| Progress cards and the goal gradient (Kivetz et al.) | **Untestable**: no card behaviour in the world model | — |
| Streak line shown only when intact (Silverman & Barasch) | Wording tested; effect **untestable** | — |

### Research
- **Gurol-Urganci et al. 2013 (Cochrane, S10)**, read: text reminders raise attendance from 67.8% to 78.6%, RR 1.14 (1.03–1.26). It became A10. The transfer to conferences is the weakest link in P3's results, so the first live event should hold out digests.
- **Bell et al. 2023 (Drink Less MRT, S12)**, read: a notification makes opening the app within the hour 3.5× as likely, with no effect on disengagement. This supports short-lead session pushes over long-range ones, which is the plan's 10–15 minute design.
- **Johnson, Lewis & Nubbemeyer (Ghost Ads, S11)**: the same-decision-path rule extends to pushes. Holdout members are chosen by the same ranking and get shadow rows; shadows count toward the per-person daily limit, never toward a room's cap.
- **Free et al. 2013 (PLoS Medicine)**: SMS reminders RR 1.06 (1.05–1.07). This is lower than S10, and it is why the sweep's low end sits near zero.

### What changed for the next phase
- P4's boosts must use the same room and digest rules. Stands have no seat capacity; their guard is the saturation price.
- The plan's P3 steps now name the room guard, the unscanned rule and digest exclusion (changelog).
- CLAUDE.md (local) gained the "A room steering cannot see is not steered" paragraph.

### Open questions for you
1. **Unscanned rooms.** Built: they are never steered (`steerUnscanned` off). If clients usually leave some rooms unscanned, those rooms will get no steering. Say if you would rather allow it at a lowered target (the setting is there).
2. **First progress cards** (§9): nothing is created by default. Organizers add cards on the Progress tab, and the form defaults to "visit five stands" with a head start of one.
3. **The digest is the biggest lever and the least proven.** I recommend the first live event runs it with the holdout and reads "came next day" before anything else.

---

## P4 — Paid boosts, lookalikes, exposure floor, skew guard (2026-10-20)

### What was built
- **Boosts in the chooser** (`steering.js#chooseSteered`): an organizer goal with anything eligible always wins. Only then is a boost chosen, with probability ∝ `boostPriority` = bid × the stand's follow rate × ψ(spent / budget) (S13).
- **Lookalikes**: someone who resembles a stand's 4–5-star leads may be shown that stand below the relevance floor, but only if it is already one of their organic candidates.
  - Resemblance is Jaccard ≥ 0.30 on interests, attendee type and choice answers; gender, governorate, ID and age are never read.
  - A stand needs `lookalikeSeedsMin` = 5 rated leads first (S14: with few seeds, noise outweighs signal).
- **Exposure floor**: a stand shown less than half the mean today gets +0.1 relevance, and only if it already has a reason to be shown.
- **Boost pacing** (`steering-pace.js`): visits within three hours of a boost card are attributed to it and paced against the budget across the event's dates.
- **"Can reach"** (`steering-sim.js#boostReach`): adoption × `boostExposure` × the number of people the stand is relevant to.
  - The organizer's report shows it next to each budget.
  - The stand's portal shows it when the budget is larger, saying part of the budget may go unused.
- **`labelPaid`**: the hidden switch from decision 1. When it is on, a paid pick carries `featured` and the app labels it "Featured" (مميّز). Off by default.
- **Already committed in P2/P3:** migration 102, the `steering_boost` entitlement, the portal Boost card, and the boosts table with k-floor folding and the doubling tripwire.

### Tests
- `test-steering.mjs` **40**: the five parked boost tests are back: an organizer goal beats a boost; a boost is served when no goal is eligible; a lookalike relaxes the floor only for candidates; priority; the priority ratio. The ratio test built a fresh LCG on every iteration, whose first draw barely moves with the seed; it now uses one stream.
- `test-steering-sim.mjs` **17**: `boostReach`.
- `test-steering-routes.mjs` **41**: the parked boost route tests, plus a check that `labelPaid` marks only the paid pick. The boost test now moves the event's start into the past: a boost is paced over the event's dates, so nothing is due before doors.
- `test-steering-fence.mjs`: **135 checks**, green. Existing suites green, as in P3.

### Simulation against the exit gate (PROVISIONAL — simulated on public-data-grounded seed, needs a live event)
Three Silver stands buy a 30-visit boost each (90 in all). Each seed runs two scenarios, each against its own paired run without boosts:
- **With goals**: the P3 organizer goals on, as built.
- **Boosts only**: no organizer goals, which is the most boosts can get.

Three seeds per level.

| | low (a 0.014) | mid (a 0.059) | high (a 0.087) |
|---|---|---|---|
| Steered feed cards per run, with goals: organizer / boost | ~1,510 / ~90 | ~1,510 / ~90 | ~1,490 / ~93 |
| Boost cards per run, boosts only | ~131 | ~135 | ~138 |
| **Visits the boosts added**, with goals (of 90) | 3 (−2, 8) | 5.3 (−0.9, 11.6) | 7.3 (−0.6, 15.3) |
| Visits added, boosts only | 2 (2, 2) | 3.7 (−0.1, 7.5) | 6 (1.0, 11.0) |
| "Can reach" at exposure 1 (ceiling) / 0.05 (A13) | 25 / 1.2 | 104 / 5.2 | 153 / 7.6 |
| Per-boost report, shown vs holdout | 15–56 vs 0–8: too few to tell | same | same |
| Visits attributed by pacing (3 h window) | 0.7 | 1.7 | 3 |
| Doubling tripwires | 0 | 0 | 0 |

Exposure floor (mid adoption, with vs without the floor):
- stands under half the mean impressions: **10–12 → 0–1**;
- the least-shown stand: **32–36 → 131–134** impressions.

**Exit gate (PROVISIONAL):**
1. **Budgets delivered within ±20%: not met as sold.** The boosts delivered 3–8% of their budget.
   - Precedence is not the main cause: with no organizer goals at all, they delivered about the same.
   - The cause is the fence. A boost can only be shown to people the stand already suits, and only in the 6% of feed slots steering may use. About 5% of those people ever get a boost card.
   - Against the "can reach" estimate instead, delivery is 1.02× at mid and 0.96× at high. That estimate was fitted on these same runs (A13), so this is a consistency check, not independent evidence.
   - At low adoption the numbers are about one visit, too small to read.
2. **Floor held: met.**
3. **No protected field read: met.** The fence is green, and lookalike tokens are tested to exclude gender and governorate.

### Assumptions checked
| Assumption | Result | Evidence or only the simulator? |
|---|---|---|
| Organizer-first precedence is what limits a boost | **Contradicted.** Boosts-only delivered no more | Simulator. The bound is structural: the permutation fence plus the share |
| A boost's budget can be promised in visits | **Contradicted** at this scale. Visits sold must be bounded by "can reach" | Simulator for the size; the bound is arithmetic |
| A boost's incremental visits can be measured per boost | **Contradicted**: holdout arms of 0–8 per boost | Arithmetic: ~90 people shown × 10% holdout |
| Lookalikes widen reach | **Untested.** About 30% of a boosted stand's leads are rated in the world, but the logs do not separate shows made through the relaxed floor | — |
| The floor costs organic quality | Not measured. It lifts only stands with a reason, by 0.1 | — |
| ψ trade-off spreads spend (S13) | Not exercised: no boost came near its budget | — |

### Research
- **Mehta et al. (S13)**, read: bid × ψ(spent fraction) is the allocation rule, built as written.
- **Ma et al. (S14)**, read: max-over-seeds Jaccard is their baseline method, and small seed sets are noise. This is why a stand now needs five rated leads before lookalikes switch on.
- **Apparaju et al. (S15)**, read: small budgets are the hard case for pacing, and high gains oscillate. Here the budget is never what limits a boost, so pacing never matters. That is another reason to sell boosts on what can be delivered.
- **DSA Art. 26 (S16)**, read: an EU online platform must mark each ad as an ad in real time, and say who it is for, who paid, and the main targeting parameters.
  - `labelPaid` covers the first requirement with "Featured".
  - The rest would need "Sponsored by <stand>" and a "why am I seeing this" line.
  - This is your decision (§9). The switch is built and off.
- **Ali et al. 2019** (from P2): delivery optimisation skews audiences. The boost report therefore breaks the audience down by attendee type and interest only, folding any group under 10.

### What changed for the next phase
- Boost budgets should be set at or below "can reach".
- The pricing decision (§9) now has evidence. A price per incremental visit cannot be billed, because no single event can measure it. The honest unit is a price per person shown, which is observable, with "can reach" as an estimate.
- `boostExposure` (A13) is the first number a live event must re-fit.

### Open questions for you
1. **Boost pricing (§9).** Built: a visit budget, with "can reach" shown and a portal warning when the budget is bigger. Recommended: sell per person shown.
2. **Labels (§9, DSA Art. 26).** Built: `labelPaid`, off. If any client is in the EU, I recommend turning it on and changing the text to "Sponsored · <stand>".

---

## P5 — Tuning, position bias, multi-action, team points (2026-10-20)

### What was built
- **Position bias** (`steering.js#positionBias`), shown on the Report tab.
  - It is measured on **steered** cards, because their position is drawn uniformly from `steeredPositions`. Organic logs mostly measure that the first card is also the best match (S17).
  - It is anchored at the highest position with ≥ 200 cards.
  - It does not correct the follow rate: randomised positions already leave that unbiased across items. So `correctedFollow`, drafted for this phase, was not built.
- **Multi-action order** (`kindRates`, `actionWeights`, `multiActionValue`; `steering-load.js#feedActions`), behind `multiAction`, off by default.
  - Each organic card gets one value: r̂ × the weighted chance it is attended, saved or booked, minus the weighted chance it is dismissed.
  - Weights are ∝ 1 / mean rate, and the rates are Beta means from the event's own organic cards.
  - When on, this order replaces the 2:1 interleave.
- **Team points**, delegations only (`leaderboard.js#teamBoard`):
  - a coordinator and the people they registered (`group_leader_id`);
  - scored on the mean of the members who are on the board, three or more;
  - shown on the organizer's page (`leaderboard.html`), in the app's leaderboard ("Your delegation is #n of m"), and on `GET /api/networking/leaderboard` as `teams`, `teams_total` and `my_team`.

  Company is not a team: it is free text, and matching on free text is matching on spelling.
- **The share sweep** (`simulate-steering-event.mjs p5`).
- **Not built:** AI-written reasons (optional in the plan); a re-fit of τ, the PI gains or fatigue (see below).

### Tests
- `test-steering.mjs` **43**: position bias (anchor, thin positions, kinds summed), kind rates read the prior, and action weights (equal average contribution; dismissal subtracts).
- `test-leaderboard.mjs` **16**: the mean, `TEAM_MIN`, and an unlisted leader leaves the team unnamed.
- `test-steering-routes.mjs` **43**: multi-action feed still fenced, the report carries `positions`, and a delegation of three ranked on its mean.
- Fence **136 checks**. Existing suites green. App: parses and the Arabic ratchet.

### Simulation (PROVISIONAL — simulated on public-data-grounded seed, needs a live event)
The full P3 system (feed, pushes, digest), two seeds per cell, against the same seeds with steering off. Shares are 6% (the default), 12% and 20%.

| | share | Key panel vs off (fill points) | Day-2 morning vs off | Organic saves per 100 cards, steered vs holdout | Stand-goal arms (treated / holdout) |
|---|---|---|---|---|---|
| low (0.014) | 6% | +1.3 | +0.7 | 0.221 vs 0.279 | 11–46 / 1–6 |
| | 12% | +1.7 | +0.9 | 0.212 vs 0.279 | 34–94 / 1–16 |
| | 20% | +1.9 | +1.1 | 0.199 vs 0.279 | 58–119 / 3–16 |
| mid (0.059) | 6% | +3.5 | +2.8 | 0.237 vs 0.279 | 12–46 / 1–6 |
| | 12% | +4.3 | +2.9 | 0.221 vs 0.279 | 35–82 / 1–12 |
| | 20% | +4.4 | +3.1 | 0.206 vs 0.279 | 61–130 / 3–16 |
| high (0.087) | 6% | +5.7 | +5.0 | 0.248 vs 0.279 | 12–48 / 1–6 |
| | 12% | +6.9 | +5.0 | 0.235 vs 0.279 | 36–88 / 1–12 |
| | 20% | +7.3 | +5.2 | 0.220 vs 0.279 | 64–139 / 3–16 |

- No goal room passed 95% (peak 0.73–0.86).
- Every engagement interval includes 0: the widest is −0.29 to +0.05 per 100.
- The key-panel and day-2 holdout arms (~460–620 vs ~56–75) do not depend on the share, because pushes fill them.

**Result:**
- Most of the effect comes from the pushes and the digest, not the feed share.
- Tripling the share buys 0.6–1.6 fill points on the key panel and nothing on day 2.
- Organic saves fall at every step up, at every adoption level. No single interval excludes 0, but the direction is the same in all nine cells.
- **The default stays at 6%.**
- With two seeds a cell these are directions, not estimates.

### Re-fitting the other constants
- **Rates** (`arrive`, `walkRate`, `boothRate`) are already learned from the tenant's past events (P1).
- **τ, the PI gains and fatigue** were not re-fitted. τ only chooses among a goal's items. The PI gains settle on a reachable goal (P3 test) and sit at their clamps on unreachable ones. Fatigue has no effect in a world without per-card memory. Re-fitting any of them against the stand-in would fit the world's assumptions, not attendees.
- **Position bias** in the world is fixed by construction (A7 saves only from the first three organic cards; steered follow ignores position). So the organic slope logged in the sweep (1, ~0.85, ~0.35, ~0.55…) describes A7 plus the relevance confound, not people.

### Assumptions checked
| Assumption | Result | Evidence or only the simulator? |
|---|---|---|
| More share, more goal | **Weakly supported**: +0.6 to +1.6 points from 6% → 20% | Simulator |
| Steering does not hurt the organic feed | **Not contradicted, trending down**: −0.03 to −0.08 saves per 100, all intervals include 0 | Simulator; A7 makes a steered card displace an organic one in the top three |
| Organic position bias can correct follow | **Contradicted in design**: organic position is confounded with relevance; steered positions are randomised (S17) | Literature |
| Teams help (S18) | **Untestable** here. S18's behavioural effect is g = 0.25, with competitive-collaborative best | Literature only |

### Research
- **Joachims et al. 2017 (S17)**, read: randomising presentation removes position bias without a model. This is the property our steered slot already has, so position bias is measured there.
- **Sailer & Homner 2020 (S18)**, read: g = 0.25 on behaviour; competition with collaboration beats none. This supports delegations competing as teams. A mean rather than a sum keeps it collaborative, not a headcount race.
- **YouTube (Covington 2016, Zhao 2019; plan §8)** and **X's heavy ranker (plan §8)**: the multi-action shape is theirs, without a model. It is built off because no live rates exist.

### Open questions for you
1. **Team points (§9)**: built as delegations only. Say if you want company teams; that needs a structured company field first.
2. **Multi-action order**: off. I recommend turning it on only after a live event has logged its own organic rates.

---

## Final report: P0–P5 (2026-10-20)

Everything in this section that comes from the simulator is **PROVISIONAL — simulated on public-data-grounded seed, needs a live event**.

### What shipped
Built on branch `steering`, one commit per phase, in evenclo and evenclo-attendee. **Released 2026-10-20:**
- **`v3.24.0`:** P0–P5.
- **`v3.25.0`:** steering on the Home rails and People for you, the same-day refinements, and migration 103.
- **The app:** `master` 2e4f688, as a preview APK. On top of steering, it fixes the badge leaving the screen at full brightness and gives coloured Home tiles a lit finish.

Steering is off on every event until an organizer switches it on.

| Phase | Shipped | Exit gate on the stand-in |
|---|---|---|
| P0 | Forecast tab; conflict report; protected sessions (`meetings_protected`) that meetings cannot book over | Met. Forecast MAE 0.114 once P1 put it on the simulator's baseline |
| P1 | Expected-value simulator; nudge caps by binary search (recomputed on every goal write); Simulate button | Met after replacing the plan's walk-in term with per-person rates |
| P2 | Goals; the For You feed with one capped steered slot; Your day; 10% never-steered holdout with shadow impressions; report with Newcombe intervals | Met only by the "too few to tell" branch: arms of 8–50 per goal |
| P3 | PI pacing; capacity price; session pushes and the evening digest; bonus points; progress cards; days attended; room guard on every push and bonus; unscanned rooms not steered | Met (no goal room over 95%); urgency settles at its clamps; opt-out untestable |
| P4 | Paid boosts after organizer goals; lookalikes; exposure floor; "Can reach"; `labelPaid` | Floor and fence met; **budget gate not met as sold** |
| P5 | Position bias (from randomised steered positions) on the report; multi-action order behind `multiAction`; delegation team points; the share sweep | See P5 |

### What was not verified at all
- **Any behaviour of a real person.** The world model is built from published aggregates (S1–S16) and twelve assumptions (A1–A13). Adoption, digest rescue and push follow-through are swept, not known.
- Push opt-out, bonus points, progress cards, streak wording, lookalikes, multi-action order and team points: the world does not model them, so their effect is untested.
- The app screens were checked by the parse and Arabic ratchets only, never run on a device.
- Whether the attendee app is an "online platform" under the DSA (S16) is a legal question, not answered here.

### Provisional list
The table at the top of this file (V1–V22) is the full list. Each row's last column says what the first live event must measure. In order of importance:
1. **The digest's day-2 effect (V11, A10).** It is the largest lever in the simulation and the least evidenced.
2. **Adoption** (the follow rate of a steered card) and **`boostExposure` (A13)**. Every cap, every "Can reach" and every whole-event effect scales with them.
3. **Forecast accuracy (V1, V4)**: `accuracy.mae_fill` on the Forecast tab, after the event.
4. **Room safety (V13)**: scanned peak fill of every goal room.
5. **Push opt-out by push type (V14).**

### Recommended first live-event setup
- **Event**: one event with 1,000+ confirmed attendees, the attendee app promoted at registration, and FCM configured (no push is recorded without it).
- **Holdout**: **30–50%** for this event only (a §9 decision; the default stays 10%). At 10%, per-goal arms were 8–50 and nothing could be read. At 40%, the holdout costs some effect and buys a readable answer.
- **Share**: keep the default 6%. In the P5 sweep, 12–20% added only 0.6–1.6 fill points on the key session, nothing on day 2, and organic saves fell at every step.
- **Goals (three)**:
  1. one key session to fill, in a room that scans people in;
  2. day-2 morning, with the evening digest on (the A10 test);
  3. one group of small stands.
- **Paid boosts**: none sold on a visit guarantee. If any are sold, price them per person shown, keep the budget at or under "Can reach", and turn `labelPaid` on for EU clients.
- **Scanning**:
  - every goal room scans people in (an unscanned room is never steered);
  - two or three similar non-goal rooms scan too, as comparisons;
  - the door scans every day (day-2 return is counted from it).
- **What to watch on the day**:
  - the Live tab: urgency pinned at 10 means the goal is not reachable by steering, so stop pushing it rather than raise anything;
  - each goal room's fill against 95%;
  - `over_cap` on the Report tab, which should stay empty;
  - push opt-outs;
  - the help desk.
- **Afterwards**:
  - re-fit adoption, `boostExposure`, `arrive`, `walkRate` and `boothRate` from the event's rows;
  - read the digest row first;
  - compare the forecast with scanned fill.

### Decisions still yours (§9)
| Decision | Built as (reversible default) | Recommendation |
|---|---|---|
| Holdout size | 10% | 30–50% for the first measured event |
| Labels for paid boosts | `labelPaid` off; "Featured" when on | On for EU clients, worded "Sponsored · <stand>" (DSA Art. 26) |
| Boost pricing | Visit budget, with "Can reach" and a warning | Per person shown |
| "Why am I seeing this" line | Not built; cards show their organic reasons | Needed with labels in the EU (Art. 26(1)(d)) |
| Your day scope | Everyone with the app | Keep |
| Impression retention | 90 days after the event | Keep |
| First progress cards | None created; form defaults to "visit five stands" | Stands per hall |
| Team points | Delegations only (`group_leader_id`) | Keep; company needs a structured field first |
| Unscanned rooms | Not steered (`steerUnscanned` off) | Keep |
| Multi-action order | Off (`multiAction`) | Turn on only after a live event has logged rates |

---

## Same-day steering: research and refinements (2026-10-20)

### The question
Social-media and marketing algorithms take weeks to move behaviour: they learn from many exposures across many days. An event has hours. Which mechanisms move people within the same day, and what should steering change because of them?

### What moves people within hours
| Lever | Evidence | Size | Time to effect | What steering does now |
|---|---|---|---|---|
| **Seeing people you know doing it** | Bond et al. 2012 (S19), full text | Faces of friends who had voted: +0.39 points real turnout; the same message without faces did nothing | Same day | People for you lifts the viewer's **connections and delegation first** |
| **More than one person doing it** | Centola 2010 (S20), full text | The second signal is the big jump; a third adds less; more did nothing measurable | Days, but per-signal | Threshold lowered **from 3 to 2**; everyone doing it is lifted (your decision: no cap) |
| **Near in time, when nearby** | Luo et al. 2014 (S21) | For people close by, the shorter the lead the better; for people far away, a day ahead | Hours | Goal sessions starting soon **outweigh** later ones (`soonness`); same-day pushes **only to people here today**; the digest covers the day before |
| **When the person can act** | HeartSteps (S23), JITAI (S24) | +14% steps within 30 minutes of a suggestion, sent only when "available" | 30 minutes | No push to someone in a session that **runs past** the target's start |
| **A plan with a time** | Milkman et al. 2011 (S22) | +4.2 points; largest when the chance is one day only | Same day | Already there: Your day and the session push name the time; People shows "Attending X at 14:00" |
| **What is popular right now** | Salganik et al. 2006 (S25); time-decayed ranking (Reddit, Lemmy) | Herding: raises inequality and unpredictability | Minutes | A card may say **"N people saved this in the last two hours"** (≥ 10, only while the room is under 80%) |
| **Learning within hours** | Li et al. 2010 (S26) | +12.5% clicks from online learning on an hourly pool | Hours | Not built: see below |
| **Guidance that moves the crowd it describes** | Ben-Akiva (S27); theme-park simulation (Cheng et al. 2013) | Information ignoring its own effect shifts the queue elsewhere | Minutes | Already there: caps and `roomForNudges` count the followers before they move |

The pattern across all of them: a same-day nudge works when it reaches the right person **at the moment they can act**, **close to the place**, and shows **people they know** doing it. Optimisation over weeks is what feeds and ad systems do; it is not available in one day, so steering leans on these instead.

### What changed
1. **People for you: relaxed criteria** (your request). Before, a goal action was highlighted only when 3 of the 20 already suggested people were doing it. Now the pool is:
   - the viewer's ties (accepted connections, their delegation), even with no shared interest, because S19's effect ran through people they knew;
   - anyone the recommender gives a reason for, across the whole directory, not only its top 20.

   Two of them doing it is enough (S20). Everyone doing it is lifted, ties first, with "Your connection" or "In your delegation" under the activity. Everything else holds: only directory-listed people with `activity_visible` on, the same decision path, the holdout gets a shadow.
2. **Time pull.** Within a goal, a session starting within the next hour or two outweighs one later today or tomorrow: weight e^(−minutes/90), never below 0.3 (A14).
3. **Pushes at the moment of opportunity.**
   - Session pushes go only to people scanned in at the door or into a session today, and never to someone in a room that runs past the goal session's start.
   - An event that scans nobody at the door is not filtered.
4. **"In the last two hours."** A card that has no type-based count can show the two-hour save count instead, under the same ≥ 10 and fill rules.

### What was not done, and why
- **Scarcity, countdowns, "only N seats left".** They work fast (Luguri & Strahilevitz), but plan §1 rules them out, and S25 says visible popularity also herds people into the room that is already full.
- **Per-surface online learning** (S26). Choosing between feed, push, rail and People by what has worked in the last hours needs real follow data per surface. It is the next step once a live event logs it, not something to tune on the stand-in.
- **Crowdedness as a trigger** (S21, +16–47% on crowded trains). Halls between sessions are crowded, but the app cannot tell a crowded hall from an empty one without positions, which the location fence keeps off by default.

### Simulation (PROVISIONAL — simulated on public-data-grounded seed, needs a live event)
The P3 system with these refinements, mid adoption (a 0.059, digest rescue 0.33), two seeds, against the same seeds with steering off. P3's own mid-adoption result (three seeds) is beside it.

| Mid adoption | P3 | Same-day refinement |
|---|---|---|
| Pushes per run | ~2,190 | **~1,585** (−28%: none to people not here, none into a running session) |
| Key panel, whole event vs steering off | +3.6 points (2.9, 4.2) | **+4.0 points** (both seeds +4.0) |
| Day-2 morning, whole event | +2.5 points (0.6, 4.4) | **+3.0 points** (2.3, 3.6) |
| Day-2 attendees vs steering off | +63 (50, 76) | +62 (two seeds: 57 and 67) |
| Key panel, shown vs holdout | +0.087 (0.037, 0.122) | +0.055 (−0.03, 0.12): fewer people shown, so a wider interval |
| Goal rooms over 95% / items over cap | 0 / 0 | 0 / 0 (peak 0.80–0.81) |

**Reading it:**
- With about a quarter fewer pushes, the goals moved slightly more. That is consistent with pushes reaching people who can act, though two seeds cannot separate +3.6 from +4.0.
- The per-person lift is less readable because fewer people were shown.
- The simulated attendees do not react to the People for you line, the rails or the "last two hours" line. A follow in the world does not depend on how soon the session starts. So the simulator measures only the push and feed parts of this change. Ties, the threshold of two and the time pull on behaviour are all **untested** here (V23).


### Open questions for you
Both answered: ties are shown without a shared interest, and people not at the event get no same-day session pushes. You also asked for no cap on the people lifted, which is now built.

---

## After release (2026-10-20)

**Decided by you after release:**
- **People for you** shows what named attendees are doing, in the present tense ("In X now", "Attending X at 14:00", "At X now", "Meeting X at 15:00"). It is on by default, with an opt-out in My profile (`activity_visible`).
- **Who is lifted:** everyone doing the goal action, with no cap, once at least two are. Connections and delegation-mates come first and need no shared interest.
- **Pushes:** people not at the event get no same-day session pushes; the digest is their plan.

**Also changed in the app:**
- The badge hands brightness back to the phone on close and has a dimmer button.
- The progress card moved from Settings to the top of For you on Home.
- Coloured Home tiles have a gradient, a corner glow, a sheen and a shadow taken from their own colour.

**Not yet seen on a device:** all of the above. Everything simulated stays PROVISIONAL.
