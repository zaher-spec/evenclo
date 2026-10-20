# Attendee steering: phase reports

One report per phase, appended in order. The plan is `docs/STEERING_PLAN.md`; the data behind the stand-in event is `docs/STEERING_DATA.md`.

## Provisional results — validate at the first live event

Every number below comes from the simulated event (`scripts/simulate-steering-event.mjs` on the seed from `scripts/seed-steering-demo.mjs`). **PROVISIONAL — simulated on public-data-grounded seed, needs a live event.** A live event should confirm or overturn each one in a single pass.

| # | Phase | Result (provisional) | What the live event must measure |
|---|---|---|---|
| V1 | P0 | Forecast error: 13.5 fill points MAE (95% CI 13.3–13.7) over scanned sessions, after adding day/hour factors (it was 15.1 without them) | Projected fill before doors vs scanned fill afterwards (`accuracy.mae_fill` on the Forecast tab). Needs a past edition with scanning on |
| V2 | P0 | Learned show-up 0.36 and walk-in 1.57 per bookmarker, far from the 0.6 / 0.5 priors | The same two numbers from a real past event's rows. The split in the stand-in is an assumption (A4) |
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
