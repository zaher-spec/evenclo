# Steering v2: high-value people, personal bonus points, treasure hunts

Built 2026-10-21, not yet released (see Status). Extends `docs/STEERING_PLAN.md` (v1, shipped as
v3.24.0/v3.25.0). v1's rules all still hold: the permutation fence, the
never-steered holdout, nudge caps from the simulator, `roomForNudges`, no
invented counts, no guilt wording. Where this plan has to bend one of them, it
says so in §6 and the decision is put to the user. Every expected number in §7
is a **prior**, not a result. At a 1,500-person event the per-goal holdout arms
are 8–50 people (v1 P2 finding), so §8 puts the randomisation on impressions,
not on people.

## 0. Status

- [x] V0 Data — migration 104 (applied locally, idempotent).
- [x] V1 High-value people — feed cards, People for you, the `vip` coin; marks on the Steering page (People and points).
- [x] V2 Personal bonus points — frozen on the impression, paid by `BONUS_SQL`, day cap, `bonus` coin; off by default (`bonusRate` 0).
- [x] V3 Hunts without steering — `hunt.js`, `routes/hunts.js`, `hunts.html`, the `hunt` action, milestone pushes, app screen.
- [x] V4 Planner — `hunt-plan.js`, organizer "Preview a plan for…".
- [x] V5 Steering in hunts — swaps through `decide()` at the hunt weight, holdout shadows, `scripts/simulate-hunts.mjs` — PROVISIONAL (see changelog).
- [x] Released: **v3.26.0** (2026-10-21, main 0977fa8; app master 96372c2). Migration 104 applied by the build. Bonuses are off and hunts do not exist until an organizer creates them.
- [ ] First live event.

---

## 1. What the user asked for

1. **High-value people (HVP).** The organizer marks attendees, speakers and
   exhibitors as high value. Steering uses them as the reason on a card: "Dr X
   is attending Session Y", "Dr X is at Stand Z now". The same line can appear
   in People for you. Who counts as high value is worked out per viewer.
2. **Personal bonus points.** If a session is worth 10, the people being
   nudged towards it get 10 + x for doing it.
3. **Treasure hunt.** The organizer sets an ordered list of tasks. The reward is
   paid only when every task is done, in order. The app shows only the next
   task. An optional cap: only the first N finishers get the prize, and
   participants are told when someone finishes ahead of them. Steering can swap
   or reorder some of a person's tasks so that they arrive at a goal (a room,
   a stand) when the goal needs them. The tasks before a far-away goal walk
   the person towards it. Every attendee can get a different plan.

## 2. What already exists (reuse, do not rebuild)

| Need | Where | Use |
|---|---|---|
| Who is doing a goal action now or later | `steering-feed.js#steerPeople` (check-ins, bookmarks, lead scans in the last `AT_STAND_MINUTES`, confirmed meetings) | HVP lines are this query with the VIP's id added to the pool |
| The decision path | `steering-feed.js#decide` (fence, caps, room, holdout, per-day cap) | Every new surface goes through it, as the rails and People for you already do |
| Impression log | `steering_impressions` (shadow rows for the holdout) | Gains `bonus_points`, `variant`, `surface IN ('hunt')`. A bonus is derived from these rows, so there is no ledger |
| Bonus points | `leaderboard.js` `SESSION_POINTS_SQL` (goal `bonus_multiplier`, same for everyone, surprise) | Extend with a per-person LEFT JOIN on impressions |
| Ordered tasks with a reward | `progress_cards` + `progress_card_completions` (count-based, no order) | A hunt follows the same pattern, but ordered and with a personal plan, so it gets its own tables |
| Where things are | Venue package `places` (booth/room, `level_id`, x/y in metres); `venue-fixes.js#fixesFrom` (scans become "you are here") | Task locations, and the attendee's last known position |
| Walking distance and time | `wayfind.js#venueRoute`, `metres`, `eta` (5 km/h) | Edge weights for the hunt planner |
| Evidence that cannot be farmed | Staff scans: `leads`, `session_check_ins`, activity starts, `checkin_scans` | Hunt tasks complete only on these (`routes/activities.js` explains why self-asserted scans are farmable) |
| Real finishing order under a race | `scripts/test-checkout-race.mjs` pattern (one wins) | Prize slots claimed under a row lock |
| Pushes | `push.js#pushToParty`, `steering-push.js` claim-before-send | Hunt "next task" and "a prize was claimed" pushes |
| Points actions | `leaderboard.js#ACTIONS` drives the page, the CSV and the app | One new entry, `hunt` |

## 3. High-value people

### 3.1 Data (migration 104)

```sql
CREATE TABLE steering_vips (
  event_id     uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  party_kind   text NOT NULL CHECK (party_kind IN ('registrant','speaker','exhibitor')),
  party_id     uuid NOT NULL,
  weight       numeric NOT NULL DEFAULT 1 CHECK (weight BETWEEN 0.5 AND 3),
  marked_at    timestamptz NOT NULL DEFAULT now(),  -- Q1: the organizer's mark is the whole decision
  PRIMARY KEY (event_id, party_kind, party_id)
);
```

* A speaker's activity can only be seen through their registrant row (the
  registrant whose `lower(email)` matches the speaker, the match
  `publish-program` already makes). A speaker who never registered has no
  scans, so they can only be named on their own session ("Dr X speaks here"),
  which v1's `speaker` reason already does.
* An exhibitor marked high value means its staff registrants (`exhibitor_id`).
  The line names the company ("Acme's team is at Session Y"), never a staff
  member.

### 3.2 Who is high value to whom

The organizer's mark is a weight, not a broadcast. A VIP is shown to a viewer
only if the viewer already has a reason to care about that person:

`v(viewer, vip) = weight × r̂(viewer, vip)`

`r̂` comes from what already exists: a `matchmaking.js#scoreCandidate` reason
(shared interest or a connection), the VIP speaks at a session the viewer saved
or was recommended, or the VIP's company sells what the viewer picked. With no
reason, `v = 0` and the viewer never sees the line. Two attendees therefore see
different VIPs, and someone with no overlap sees none. This keeps the line
true: "someone you would want to meet is going".

### 3.3 Where the line appears

* **Feed cards** (`buildFeed`): a steered or organic card for item *i* gains
  `proof: { kind:'vip', name, state:'now'|'later', at }` when a marked VIP
  with `v > 0` is doing *i*. At most one VIP line per card, the one with the
  highest `v`.
* **People for you** (`steerPeople`): VIPs join the pool with their relevance,
  and are lifted with the same present-tense line as v1. The
  `peopleProofMin` (2) rule does not apply to a VIP, because one named, relevant
  person is the proof.
* **Pushes**: a session push may carry the VIP line as its body ("Dr X is
  attending, 14:00, Hall B"). The push is still capped at 2 a day.

### 3.4 The fence

v1's fence: steering only picks items the organic rules already approved for
this person (r̂ ≥ `thetaMin`). A VIP line can make an item eligible that was
just below the floor. Like the P4 lookalike rule, it relaxes the floor, never
the candidate set: an item enters only if it has an organic reason **and** a
relevant VIP is doing it. `vipFloorRelax` defaults to 0.1. The fence test is
extended to prove that no item without an organic reason is ever served.

### 3.5 Truth rules

* "Now" means a scan in the last 20 minutes (`AT_STAND_MINUTES`) or a session
  check-in with no check-out. "Later" means a bookmark or confirmed meeting
  today. Nothing is inferred from a location sample.
* **Q1 decision: the organizer's mark is enough.** No request goes to the VIP.
  The VIP's own opt-outs still win, and that is the whole consent model:
  `networking_opt_out` and `activity_visible = false` (the app's profile
  switch, migration 103) remove them from every line. The Steering page says
  this next to the mark ("They can hide this from their profile in the app").
  "Now" is shown as for anyone else.

## 4. Personal bonus points (10 + x)

### 4.1 Rule

When steering serves a goal item to a person (feed, push, People for you, hunt),
the impression row carries `bonus_points` = x, frozen at that moment:

`x = round(base × bonusRate × min(urgency, uCap))`, then clamped to
`[0, bonusMax]` (defaults `bonusRate` 0.5, `uCap` 2, `bonusMax` = base).

The person earns base + x when the qualifying scan (session check-in, lead
scan, activity start, confirmed meeting) happens within `bonusWindow` of the
impression (the session's own window, or 4 h for a stand). It is stored at
offer time so it can be checked by hand later, the same reason trivia stores
`correct`. An organizer who changes a goal later cannot take back points
already offered.

### 4.2 Derivation, no ledger

`SESSION_POINTS_SQL` (and the booth/meeting sums) gain:

```sql
LEFT JOIN LATERAL (
  SELECT max(i.bonus_points) AS x FROM steering_impressions i
   WHERE i.event_id = $1 AND i.registrant_id = c.registrant_id
     AND i.item_kind = 'session' AND i.item_id = c.session_id
     AND i.steered AND NOT i.shadow AND i.bonus_points > 0
     AND i.shown_at <= c.checked_in_at
     AND c.checked_in_at < i.shown_at + make_interval(hours => 4)) bx ON true
```

`max`, not `sum`: being shown the same session three times is one offer.
v1's `bonus_multiplier` (everyone in the goal window) stays and stacks before
x is added.

### 4.3 Caps (abuse and fairness)

* Bonus points per person per day ≤ `bonusDayShare` (25%) of the event's
  median daily score. This stops steering from deciding the leaderboard.
* Holdout members never get offers (it is the treatment). If the leaderboard
  carries a prize, this is 10% of people, picked at random, who cannot earn
  bonuses. See Q2.
* Rooms that are not scanned give no bonus, because nothing can be checked.

### 4.4 Shown or surprise

v1's rule is "never announced before a check-in" (Deci et al. 1999: an
expected reward lowers free choice by d ≈ 0.3–0.4; an unexpected one does no
harm). The user's request reads as shown: "+5 bonus for you" on the card.
Shown is the stronger nudge and the weaker one for interest. **Q2 decision:
shown, randomised, capped.** A random half of eligible steered impressions show
"+x for you" and the other half pay x as a surprise (§8). The holdout earns no
bonuses, and the §4.3 cap is what keeps that from deciding a prize.

## 5. Treasure hunts

### 5.1 Data (migration 104)

```sql
CREATE TABLE hunts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  title text NOT NULL, i18n jsonb,
  starts_at timestamptz NOT NULL, ends_at timestamptz NOT NULL,
  reward_points int NOT NULL DEFAULT 0,
  prize text,                         -- "Noise-cancelling headphones"; NULL = points only
  winners_cap int,                    -- NULL = everyone who finishes wins
  steering_swaps int NOT NULL DEFAULT 0 CHECK (steering_swaps BETWEEN 0 AND 5),
  active boolean NOT NULL DEFAULT true,
  CHECK (ends_at > starts_at)
);
CREATE TABLE hunt_tasks (               -- the organizer's default sequence
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hunt_id uuid NOT NULL REFERENCES hunts(id) ON DELETE CASCADE,
  sort_order int NOT NULL,
  kind text NOT NULL CHECK (kind IN ('session','stand','activity','meeting','gate')),
  target_ids uuid[] NOT NULL DEFAULT '{}',   -- one id = fixed; several = "any of these"; empty = any of the kind
  min_minutes int,                    -- session dwell (needs check-out scans or a later scan)
  hint text, i18n jsonb,              -- what the attendee reads
  locked boolean NOT NULL DEFAULT false      -- steering may never move or swap it (first/last desk)
);
CREATE TABLE hunt_runs (                -- one per person who started
  hunt_id uuid NOT NULL REFERENCES hunts(id) ON DELETE CASCADE,
  registrant_id uuid NOT NULL REFERENCES registrants(id) ON DELETE CASCADE,
  started_at timestamptz NOT NULL DEFAULT now(),
  plan jsonb NOT NULL,                -- [{task_id|goal_key, kind, target_id, window}] the personal order
  revealed int NOT NULL DEFAULT 1,    -- steps 1..revealed are fixed forever
  completed_at timestamptz,
  prize_rank int,                     -- 1..winners_cap, NULL = no prize
  PRIMARY KEY (hunt_id, registrant_id)
);
CREATE UNIQUE INDEX hunt_prize_rank_uq ON hunt_runs(hunt_id, prize_rank) WHERE prize_rank IS NOT NULL;
CREATE TABLE hunt_steps (               -- a step done is a fact with a timestamp
  hunt_id uuid NOT NULL, registrant_id uuid NOT NULL,
  idx int NOT NULL, done_at timestamptz NOT NULL, evidence text NOT NULL,  -- 'lead:<id>' etc.
  PRIMARY KEY (hunt_id, registrant_id, idx),
  FOREIGN KEY (hunt_id, registrant_id) REFERENCES hunt_runs ON DELETE CASCADE
);
```

The plan has to be stored, unlike points, because it is personal and changes.
Step completion could be derived, but `hunt_steps` records which scan
counted. Without it, a deleted lead would silently undo step 4 of 10.

### 5.2 Rules (pure, `hunt.js`)

* **Order is strict.** Step k counts only for evidence dated after step k−1's
  `done_at`. A scan done earlier does not count in advance. This is what
  "start to finish" means, and it stops people pre-farming the list.
* **Only the next task is visible.** `GET /api/hunts/:id` returns the steps
  done (with their task text), the current task, and `total`. Nothing about
  later steps leaves the server, and the fence test checks that. This is
  `shapeQuestion`'s rule from trivia: the secret is held in one function.
* **Evidence is staff-asserted.** `session` is a session check-in, `stand` a
  lead scan, `activity` an activity start, `meeting` a confirmed meeting held,
  `gate` a door scan. A sign QR the attendee scans is not evidence, because a
  photo of it works from anywhere.
* **Checked when read and when a scan arrives.** Like progress cards, on
  `GET`, plus the steering cron. No trigger, no queue.
* **A missed timed task is swapped out, never failed.** If a session in the
  plan has ended, the planner replaces it (step not yet revealed) or offers the
  organizer's fallback (step already revealed). No punishment wording.
* **Reward.** `reward_points` is a new `ACTIONS` entry `hunt` on the `fixed`
  path, counted from `completed_at`. The prize is claimed with a rank under a
  row lock (`SELECT … FOR UPDATE` on the hunt, next free rank ≤ `winners_cap`),
  the pattern `test-checkout-race.mjs` proves.
* **"Someone finished before you."** A real count only: "3 of 10 prizes
  claimed". **Q4 decision: milestones plus in-app.** The hunt screen always
  shows the live count. Pushes go to people with a run open at four milestones
  only (first finisher, half claimed, last three, all gone), at most 4 per
  hunt, outside the 2-a-day steering cap, claimed before sending as
  `steering-push.js` does. After the last prize: "All prizes are claimed.
  Finishing still earns 50 points." The literature (§9) says a race with only a terminal
  prize discourages people who are far behind, and intermediate rewards remove
  that. So points stay available after the prizes run out.

### 5.3 The planner (pure, `hunt-plan.js`)

This is a small orienteering problem with time windows (Vansteenwegen et al.
2009). There are at most 15 tasks, so it can be solved exactly with Held–Karp
dynamic programming (2^15 × 15² ≈ 7M steps, about 50 ms in Node; `n ≤ 12` in
the app). No heuristic library is needed.

Inputs: the base tasks; each task's candidate targets (one, a pool, or any of a
kind); locations from the venue package; the person's position (the last fix
from `fixesFrom`, else the last step's place, else the entrance anchor); now;
and up to `steering_swaps` goal tasks chosen by `decide()`.

Cost of a plan = walking time (`eta(venueRoute(a,b).metres)`, plus a
level-change penalty) + dwell + waiting, subject to:

1. **Locked tasks stay put** (first desk, prize desk last).
2. **Time windows.** A session task must be reached in
   `[starts_at − 10 min, starts_at + 5 min]`, using the estimated time of
   arrival from the steps before it (walk + 5 min per stand + session length).
   A goal session "in 10 minutes" therefore lands at the first slot whose
   arrival time fits, or is not inserted.
3. **Walk towards the goal.** With a goal at step g, steps before g pick pool
   members and an order so that distance to the goal's place does not
   increase (soft penalty `walkTowardWeight` per metre of backtracking). The
   DP's cost already prefers this. The penalty only breaks ties in its favour.
   The 500 m example: steps 2–7 are chosen from their pools along the corridor
   to the goal.
4. **Swap, not add.** A goal task replaces a non-locked base task. The plan's
   length stays at the organizer's number (10 stays 10), so "7 of 10" is still
   true.
5. **Only the unrevealed tail can change.** Steps 1..`revealed` are fixed. The
   planner re-runs on each step done, on each goal change (cron), and when a
   timed task becomes impossible.
6. **Capped races run as-is** (Q3 decision). The first N finishers win
   whatever plan they got, and a swapped-in 16:00 session can cost someone a
   prize that goes at 11:00. The planner still records each plan's earliest
   possible finish (`plan_eta`), and the organizer's Live view shows the spread
   across hunters, so the cost is visible. `raceSlack` exists in the code,
   unset (off), as the switch if a client complains.

Several goals per person (the "user z" case): `decide()` already returns one
goal per call. The planner calls it up to `steering_swaps` times with the
earlier picks excluded, and each pick counts against that goal's nudge cap.
Who is likely to do which goal is v1's `r̂ × follow × urgency` score,
unchanged. That is why user x and user y get different swaps.

### 5.4 Steering's view of a hunt task

* **It is a nudge with a high follow rate.** A hunter has to do the task to
  continue. `hunt_follow` (prior 0.6, learned per event) replaces the feed's
  follow rate when the simulator works out caps and `roomForNudges`. Without
  that, 200 hunters sent to one 80-seat room breaks v1's 95% rule.
* **Holdout.** A holdout hunter gets the base plan, still ordered by the
  planner for walking, and the swaps steering would have made are logged as
  shadow `surface='hunt'` impressions. This is the ghost-ads design again.
  Lift = hunters (not held out) at goal vs hunters (held out) at the same item.
* **No label.** A swapped task reads like any other task. This is consistent
  with v1 decision 1 and is listed again in §6.
* **Paid boosts** are not allowed in hunts in v2 (see §10).

### 5.5 Screens

* Organizer: `hunts.html` (Engagement group in `shell.js` `SURFACES`, `tx`
  skin). Tasks are a drag list (`Sortable`, as `page-editor.html` uses), with
  a pool picker per task. **Preview a plan for…** picks an attendee and shows
  the plan they would get today and why each swap was made, using the same
  `hunt-plan.js`. Live: started, per-step funnel, finished, prizes claimed.
* App (`../evenclo-attendee`): a Hunt card on Home (widget entry in
  `app-home.js` and its vendored copy) and a hunt screen: "Step 4 of 10",
  the task, a route button into the venue map, steps done. `hunt-plan.js` is
  not vendored: the plan comes from the server, and the app only routes to
  the current task.

## 6. Rules this bends, put to the user

| v1 rule | What changes | Decision (2026-10-21) |
|---|---|---|
| Social proof only from ≥10 people of the viewer's type | One named VIP is the proof | Accepted |
| `activity_visible` default on, an opt-out | A VIP's activity, "now" included, reaches every relevant viewer | Q1: organizer mark is enough; the opt-outs are the consent |
| Bonus points never announced before | Shown on a random half of steered impressions, capped | Q2 |
| No scarcity or countdowns | A real prize cap and real "N of 10 claimed" | Q4: in-app count plus 4 milestone pushes |
| Equal treatment in a contest | Personal plans race for one capped prize | Q3: race as-is; spread shown to the organizer |
| Nothing says it was steered | A swapped hunt task is not labelled | Decision 1 stands |

## 7. Expected outcomes (priors, PROVISIONAL)

| Lever | Expected effect | Basis | Confidence |
|---|---|---|---|
| VIP line on a steered card | Follow rate × 1.2–1.5 | Goldstein et al. 2008 (descriptive norm +9 pts, more from a closer reference group); prestige bias (observational: influencer reposts) | Low. Measured by the §8 micro-randomisation |
| VIP in People for you | Taps on the lifted card × 1.3 | Bond et al. 2012 (close ties carry the effect) | Low |
| Shown bonus x = 50% of base | Follow rate +10–30% relative | Incentive studies; Shen et al. 2015 on uncertain bonuses as a variant | Low to medium |
| Hunt uptake | 15–30% of app users start, 30–50% of starters finish 10 steps | Passport programs (vendor data only, no audited study); Kivetz et al. 2006: drop-off is early, speed-up near the end | Low |
| Hunt goal task | 60–80% of the hunters who reach that step do it, against ~6% of feed impressions | It is required to continue | Medium |
| Hunt reach for one goal | With 300 hunters and 2 swaps, ~100–150 extra people at the goal, against ~+1 fill point from the feed alone (v1 P2) | Uptake × reach-step × follow | Low (uptake is the unknown) |
| **Simulated (V5, 3 seeds, mid adoption, PROVISIONAL)** | Goal stands **+67 visits** (95% CI 43–91, about +26%). The key panel −0.3 fill points (−2.8 to +2.2) and day 2 morning 0.0: **no effect on timed sessions**. No goal room over 95% (peaks 0.69–0.80). 198–224 hunters (25% of app users), 13–20% finished six tasks. About 20% of swapped-in goal steps were done (33–53 of 185–244) | `scripts/simulate-hunts.mjs` on the stand-in | Assumptions H1 uptake 0.25, H2 follow 0.6 |
| Walking | +20–25% steps for active hunters | Althoff et al. 2016 (Pokémon Go, +1,473 steps/day for engaged players) | Low (different context) |
| Prize cap | Faster early finishes; dropout from people far behind once the prizes go | Discouragement effect (biathlon, Davis Cup); intermediate prizes remove it | Medium |

The hunt is the largest lever in the plan, and it is also the one that can
overfill a room fastest. That is why §5.4 puts it through the caps before
anything else.

## 8. Measuring it at one event

Per-person holdout arms are too small (v1 P2). Two of the three levers are
therefore **micro-randomised per impression** (Klasnja et al. 2015, HeartSteps):
each eligible steered impression flips a coin, stored in
`steering_impressions.variant`:

* `vip`: VIP line shown / withheld (the item and position are the same).
* `bonus`: x shown / x surprise / x = 0.

~~A thousand impressions give arms of about 500, enough for a Newcombe interval
on follow rate at one event.~~ Wrong (docs/behavior/STEERING_AUDIT.md W2, fixed
2026-10-22). The unit is the card as randomised, one per person, item and day,
not each logged row, and the interval resamples people. Even then 500 cards
per arm detect only about ×1.7 on a 6% follow rate; ×1.2 needs about 6,700 per
arm before clustering. What one 1,500-person event can show (80% power, 5%
two-sided):

| Comparison | Arms | Smallest effect |
|---|---|---|
| Goal, 10% holdout | 1,527 vs 189, base 10% | 6.5 points |
| Digest, 50/50 coin | 1,350 vs 1,350, base 75% | 4.7 points |
| Per-card coin | 500 vs 500 cards, base 6% | 4.2 points (×1.7) |

So per-card results are pooled across events. The hunt's lift uses the
holdout (§5.4), and the report says "too few to tell" under 30 people per
side, as v1 does.

## 9. Research basis (one line each)

- Goldstein, Cialdini & Griskevicius 2008: descriptive norms 35.1% → 44.1%; same-room norm 49.3%. A closer reference group is stronger.
- Prestige bias: high-influence accounts' content is reposted more (arXiv 2411.05448, observational); online lab: people copy prestige when success is not directly visible (Sci. Rep. 2020).
- Bond et al. 2012: the effect travels through close ties. This is why a VIP needs a reason for the viewer (§3.2).
- Deci, Koestner & Ryan 1999: expected rewards undermine free choice, unexpected ones do not.
- Pade & Feurer 2022; IMD on Swiss grocery coupons: personalised terms are judged unfair once discovered. Tiered rules people understand fare better (Colliander et al. 2016). This is why §4.3 caps x.
- Shen, Fishbach & Hsee 2015: an uncertain reward ($1 or $2) motivates more than a sure $2. This is a candidate bonus variant.
- Loewenstein 1994 (information gap): a partial reveal raises curiosity. This supports "only the next task".
- Kivetz, Urminsky & Zheng 2006: goal gradient, head starts, slowdown after the reward. This shapes the hunt's points and the "Step 4 of 10" display.
- Discouragement effect: trailing contestants ease off when the gap is large (biathlon mass starts; Davis Cup). Intermediate prizes remove it (Davis Cup ranking points). Displaced leaders try harder (Gutierrez et al. 2021).
- Vansteenwegen et al. 2009: tourist trip design as an orienteering problem with time windows. At n ≤ 15 the exact DP is cheaper than their heuristics.
- Althoff, White & Horvitz 2016: Pokémon Go, +1,473 steps/day (+25%) for engaged users, fading after about 30 days.
- Klasnja et al. 2015: micro-randomised trials for just-in-time nudges.
- Passport and bingo programs (Whova, GES, IAPD): widely sold, no audited traffic data found.

## 10. Not in v2

Paid boosts inside hunts (the label question, DSA Art. 25); team hunts;
cross-map routing through a stairs pin (wayfinding v1 gap); hunts without the
app (no way to show the next task); AI-written task hints; self-scanned sign
QRs as evidence.

## 11. Phases

Each phase: migration applied locally, pure tests green, fence tests green,
v1 suites green, CLAUDE.md section updated, `graphify update .`.

- **V0 Data.** `104_steering_v2.sql` (vips, impressions columns `bonus_points`/`variant`, hunts ×4, `surface` adds `'hunt'`). Organizer marks VIPs on the Steering page (people picker over registrants, speakers and exhibitors). No accept flow (Q1).
- **V1 High-value people.** `steering-vip.js` (pure `vipRelevance`, `vipLine`). Wire into `buildFeed`, `steerPeople` and session pushes, with the `vip` micro-randomisation. Tests: `test-steering-vip.mjs` (no line without a reason, `activity_visible=false` or `networking_opt_out` is never named, now = 20 min); fence test extended. App: proof line on cards.
- **V2 Bonus points.** Freeze x on the impression; leaderboard SQL; daily cap; `bonus` variant; "+x for you" chip (if Q2 = shown). Tests: `test-leaderboard.mjs` (max not sum, window, cap, shadow earns nothing), `test-steering-push.mjs` wording.
- **V3 Hunts, no steering.** `hunt.js` (order, reveal, evidence, prize claim), `routes/hunts.js` + `routes/hunts-admin.js` (`ownRoutes` gate), `hunts.html`, the `hunt` `ACTIONS` entry, milestone pushes, app screen. Tests: `test-hunt.mjs` (strict order, scan before the step does not count, the payload never contains later steps), `test-hunt-race.mjs` (six simultaneous finishers, cap 3: ranks 1–3 exactly once).
- **V4 Planner.** `hunt-plan.js` (Held–Karp with windows, pools, locked tasks, walk-towards penalty, race slack); organizer "Preview a plan for…". Tests: `test-hunt-plan.mjs` (the 500 m case approaches monotonically, a window that cannot be met is not inserted, locked tasks never move, the revealed prefix never changes, 15 tasks under 100 ms).
- **V5 Steering in hunts.** Swaps through `decide()`, `hunt_follow` in caps and `roomForNudges`, holdout shadow plans, the simulator (`simulate-steering-event.mjs` gains hunters), report rows. Exit gate on the stand-in: no steered room over 95% with 300 hunters; goal lift readable or "too few to tell".

## Changelog

- **2026-10-21: built (V0–V5).** Departures from the plan above:
  - The VIP mark has no accept step (user, Q1). The table has `marked_at`, not `status`/`share_now`, and the person's own opt-outs are the consent.
  - The bonus day cap is an absolute `bonusDayCap` (30 points), not 25% of the median daily score. It caps OFFERS at write time, so earnings are capped with no SQL per day. `bonusRate` defaults to 0 (off). An event already steering must not start paying points on deploy.
  - The bonus is paid on the feed (shown or surprise), the Home rails and People for you (surprise only: they cannot show "+x"). It is not paid on Your day or pushes; neither goes through `decide()`.
  - The coins (§8) are a stable hash per person, item and venue day, not a draw. A refresh does not flip the line, and the simulator stays reproducible. The bonus has two arms (shown, surprise), not three. The user chose "shown, randomised".
  - Tasks per hunt: 12 at most, not 15. The planner is a beam DP (400 partial plans per step, 5 nearest pool members), not exact Held–Karp: 40 ms for 6 tasks, 180 ms for 12.
  - Distances are straight lines × 1.3 plus 90 s per level change, not `wayfind.js#venueRoute` (shortcut noted in `hunt-plan.js`).
  - Prize ranks go by `completed_at` (the finishing scan) after recording every open run, not by who opened the app first. `advanceRun({ replan: false })` keeps that pass cheap.
  - A goal swapped into the hidden tail is kept on the next re-plan rather than asked again, and dropped if the organizer switches that goal or steering off.
  - Found in the first simulation run: steering picks the planner could not fit were logged as nudges (308 impressions for 204 placed steps). Now only placed picks, plus holdout shadows, are logged. The planner also learns the hunt's real step pace (median gap between steps, after 20 of them). It had assumed 5 minutes per stand while simulated hunters took far longer, so session goals came due before anyone reached them. That fix did not change the session result, below.
  - **Finding:** hunts move stands, not timed sessions. In the stand-in a hunter advances only when they open the app and get scanned. A session goal at a fixed time is rarely their current step when its slot starts, so it expires and is replaced. A session goal is better served by the feed and pushes (v1). For hunts, steer toward stands, or toward sessions that run long or repeat. Not built: a "go now" push when a hunter's goal session is about to start.
  - Not built: hunts in the organizer app.
- **2026-10-21, after release (user decisions):** the VIP line is on session pushes (same scoring and coin as the card, arm recorded on the push row); the app shows earned personal bonuses on the session and stand screens and as a line under the leaderboard breakdown; `multiAction` is on by default once 500 organic cards are logged; unscanned rooms are steered to 0.75 by default; a hunt with no points of its own uses the event default for hunts, which the organizer sets on the hunts page.

- **2026-10-24 (user decisions, migration 108):** the organizer sets the hunt's length (its tasks) and the points for each step (`step_points`, paid per scan); a halfway prize every hunter can claim once after `midwayAt(total)` steps; steering's goals are spread over the hunt from the halfway step on (`hunt-plan.js` aim positions, soft). Research: `docs/behavior/HUNT_PASS_RESEARCH.md`. Found while testing: the beam pruned every plan that placed a goal session early (a session costs its whole length), so such goals were dropped; the beam now keeps the best 20 per set of goals placed. Re-simulated (`simulate-hunts.mjs --seeds 2`, PROVISIONAL): goal stands +66 visits (2–130), key panel +0.6 fill points (−12 to +13), no goal room over 95% (peaks 0.69–0.79), 14–17% finished; 242–250 goal steps placed (was 185–244), 43–56 done, the same ~20% follow. The simulated hunter quits regardless of position, so it cannot show the back-half or halfway-prize effect: that needs the live per-step funnel.

## 12. Open decisions

Decided 2026-10-21: Q1 organizer mark is enough; Q2 shown, randomised,
capped; Q3 race as-is; Q4 milestone pushes plus in-app count. Still open, to
ask when reached: the default hunt reward; retention of `hunt_runs.plan`
(proposal: 90 days, with impressions); whether a VIP mark should be visible to
the VIP themselves in the app (a "You are featured" line), given Q1 sends them
no request.
