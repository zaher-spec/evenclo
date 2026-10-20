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
