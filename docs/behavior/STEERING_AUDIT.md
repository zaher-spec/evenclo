# Steering audit (2026-10-22)

An audit of attendee steering as it stands on branch `steering` after v3.26.0
(v1 P0–P5 and v2: VIPs, personal bonuses, hunts). It covers what is solid, where
we are wrong, and what to change, each with its evidence and the test that would
confirm it.

Evidence labels are the library's (`README.md`). Steering has **never run at a
live event**. Every simulated number below is **PROVISIONAL**, and so is every
effect range: these are priors deflated for publication bias (DellaVigna & Linos
2022 [meta]), not results.

Power arithmetic used throughout: 80% power, 5% two-sided, two independent
proportions. At a 1,500-person event:

| Comparison | Arms | Smallest effect it can detect |
|---|---|---|
| Key-session goal, 10% holdout (P3 sim arms) | 1,527 vs 189, base 10% | 6.5 points |
| Same, 40% holdout | 1,020 vs 680 | 4.2 points |
| Digest, 10% holdout | 2,400 vs 290 person-days, base 75% | 7.5 points |
| Digest, 50/50 coin | 1,350 vs 1,350 | 4.7 points |
| Per-card coin, 500 independent cards per arm, base 6% | 500 vs 500 | 4.2 points (×1.7 relative) |
| Per-card coin, to detect ×1.2 (6% → 7.2%) | 6,709 per arm | (before any clustering) |
| Digest, to detect 1.5 points on a 90% base | 5,847 per arm | (about 8–10 events pooled) |

---

## 1. Solid points

**S1. The permutation fence.** Steering only picks among items the organic
recommenders already approved for this person (`steering.js:7-10`,
`chooseAmong` at `steering.js:352-382`), and `composeFeed` drops any pick that
is not a candidate (`steering.js:316-324`). A steered card carries its own
organic reasons and nothing tells the phone it was steered
(`steering-feed.js:487-501`).
Evidence: explanations that are true keep trust and false persuasive ones cost
it (Herlocker et al. 2000 [study]; Tintarev & Masthoff 2007 [theory]). The
cost is small: Alibaba's full-feed traffic shaping cost about 0.9% of purchases
(S9, [field]), and ours touches one slot in about 6% of requests.
Effect: protects trust; the cost to organic engagement is likely under 1%.

**S2. A never-steered holdout with ghost-ads shadows on one decision path.**
The holdout is a stable hash (`steering.js:117-129`). Holdout members run the
same decision, including the per-day cap (`steering-feed.js:136-148`,
`412-423`), and get a shadow row instead of the card or push
(`steering-feed.js:479`, `steering-push.js:219-222`). The goal report defines
the arms at the first impression, per person (`steering-load.js:341-357`).
Evidence: Johnson, Lewis & Nubbemeyer 2017 [field]. Observational lift is
often several times wrong (Gordon et al. 2019 [field]).
This is the right design. Its analysis has flaws, covered in W2 and W5.

**S3. Small-sample honesty in the report.** It uses Newcombe's hybrid score
interval (`steering.js:226-244`) and says "too few to tell" below 30 per arm
(`steering-load.js:271`, `363`).
Evidence: Newcombe 1998 [study].

**S4. Physical limits before nudges, for rooms that scan.** Caps come from
simulating the nudges and are recomputed on every goal write. A goal item with
no stored cap gets 0, never infinity (`steering-feed.js:366-371`). There is a
hard stop at 95% of live occupancy (`steering.js:136-142`). Pushes and the
digest also check the room itself, with the conservative prior adoption
(`steering.js:414-418`, `steering-push.js:208-213`, `244`).
Evidence: Chiang et al. 2026 NYC match (S6, [field]). Guidance that ignores its
own effect moves the jam (Ben-Akiva, S27 [study]). The P3 simulation found two
of these faults and fixed them.

**S5. Pushes at the moment someone can act.** A session push goes 10–15 minutes
ahead, only to people seen on site today, and not to anyone in a room that runs
past the start (`steering-push.js:169-197`). There are at most two a day
(`steering-push.js:193`).
Evidence: HeartSteps, S23 [field] (+14% steps in 30 minutes, sent only when
the person was available); Bell et al. 2023, S12 [field] (opening the app 3.5×
within the hour); Luo et al. 2014, S21 [field] (short lead time for people
nearby).
Likely effect: +1 to +4 points on attending the pushed session among people
who get the push. The simulator's mid value (+5.9 points) is at the top of
this range.

**S6. Protected sessions.** This is structure, not persuasion: it removes the
meeting clash (`meetings_protected`, plan §6 P0).
Evidence: structural interventions are the category that survives most
scrutiny (Mertens et al. 2022 [meta]; Maier et al. 2022 [meta, contested]).
The effect is bounded by the number of clashes, which the Forecast tab counts
(P0 sim: 25 people). It is honest.

**S7. Your day is a plan the person confirms.** Nothing is saved without
`/api/feed/day/confirm` (`steering-feed.js:722-778`), and the plan names a
time.
Evidence: implementation intentions, Milkman et al. 2011, S22 [field] (+4.2
points).
Likely effect among people who keep the plan: +1 to +3 points on attending.

**S8. The wording is honest by construction.** `streakDays` has no "broken"
flag (`steering.js:254-259`). The digest names a streak only while it is intact
(`steering-push.js:78-86`). A wait is shown only when a queue has a clock
(`steering-feed.js:524-528`). Push text carries a time and a room, never a
count (`steering-push.js:35-46`).
Evidence: Mathur et al. 2019 [study]; Kőszegi & Rabin 2006 [theory] (a broken
promise is felt as a loss).

**S9. The steered slot's position is randomised.** It is drawn from [2, 3, 4]
(`steering-feed.js:464`), so position bias can be read without a model
(`steering.js:420-444`).
Evidence: Joachims et al. 2017 [study].

**S10. The commercial side is sold on what can be shown.** Bonuses are off by
default, frozen when offered, paid once per item (`max`) and capped per day
(`steering.js:86-89`, `304-311`). Boosts are sold on "Can reach", not on visits
(plan P4 changelog).
Evidence: per-campaign lift is not measurable at this scale (Lewis & Rao 2015
[field]), and paid reach mostly finds people who would have come anyway (Blake,
Nosko & Tadelis 2015 [field]). The P4 simulation agrees: boosts delivered 3–8%
of what was sold.

**S11. Hunts count only real evidence and keep the count honest.** A step
counts only for a staff scan made after the previous step. The payload never
holds a later step. A swap replaces a task rather than adding one, so "7 of 10"
stays true (v2 §5.2).
Evidence: goal gradient, Kivetz et al. 2006 [field]; information gap,
Loewenstein 1994 [theory].

---

## 2. Where we are wrong, ranked by how much it matters

### W1. Unscanned rooms are steered by default with a 15-point margin, but the forecast for them can miss by 2× (crowd safety)

**What the code does.** `steerUnscanned: 1` and `unscannedMargin: 0.15` mean an
unscanned room is steered up to 75% (`steering.js:21-27`, `409-412`). Such a
room has no live occupancy, so the hard stop never fires. Its price comes from
saves × 0.9 (`steering-feed.js:385-390`). Pushes trust the simulator's
`expected` (`steering-push.js:210-213`).

**Why it is wrong.** The margin has to cover the forecast's error, and here
the error is the problem. In P3, an unscanned room was forecast at about 55
people and 122 came (`docs/STEERING_REPORTS.md` P3). Pheedloop's spread puts
the 90th percentile of attendance over bookmarks at 2.2× (S2 [study, vendor]),
and the data doc says the stand-in is narrower than that, so the live error is
likely worse (`docs/STEERING_DATA.md`, "Known miss"). A 15-point margin covers
about a 1.2× miss.

This was a user decision (2026-10-21). I raise it once, because the new point
is arithmetic: the margin is roughly a tenth of the error it has to absorb.
Nobody has re-run the simulator with `steerUnscanned: 1`. The source comment
cites the uncapped 0.87 → 0.98 result, not a run at the margin.

Evidence: "physical limits first" (Still 2014 [book]; Green Guide [book]); the
project's own P3 finding [study, simulated].

**Size.** Steering adds only its followers (about adoption × issued). The harm
is not that steering fills the room. It is that steering adds people to a room
it cannot see, which may already be over capacity.

### W2. The per-card experiments are analysed on rows, not on the randomised unit

**What the code does.** The `vip` and `bonus` coins are keyed per person, item
and venue day (`steering-feed.js:449`, `460`). Every feed request logs every
card shown (`steering-feed.js:474-481`), so one card seen on ten app opens is
ten rows in the same arm. The report counts rows as independent units and runs
a Newcombe interval on them, with a `significant` flag
(`steering-load.js:418-444`).

**Why it is wrong.**
- **Too-narrow intervals.** The rows share a coin and an outcome, so the
  variance is underestimated (Deng, Lu & Litz 2017 [study]; Kohavi, Tang & Xu
  2020 [book]). With 5–10 rows per card and a modest within-person correlation,
  the design effect is about 1.4–2.8, so the printed intervals are 20–70% too
  narrow.
- **Biased rates.** "Followed within three hours of this row" counts rows logged
  after the person has acted as misses. If one arm makes people open the app
  more or less often, that bias differs between the arms.
- **The same flaw, milder, in the engagement guard.** It sums impressions
  (`steering-load.js:304-313`, `402-408`).
- **The power claim is wrong.** v2 §8 says a thousand impressions give arms of
  about 500, "enough". It is not: 500 independent cards per arm detect only a
  ×1.7 lift on a 6% base. Detecting ×1.2 needs about 6,700 per arm before
  clustering.

Evidence: Boruvka et al. 2018 [study] is the standard analysis for
micro-randomised trials.

**Why it matters.** These are the only experiments designed to be readable at
one event. As built, they will report effects that are not there.

### W3. Two social-proof lines break the honesty rules

1. "N people saved this in the last two hours" counts everyone, not the
   viewer's own type (`steering-feed.js:183-186`, `518-519`). The rule is
   ≥10 people of the viewer's own type. CLAUDE.md lists this line as a
   same-day exception, but it still sits outside the rule as written.
2. "N people registered as X saved this" counts saves OR check-ins
   (`steering-feed.js:75-80`, `517`). Someone who walked in without saving is
   counted as having saved it, so the sentence overstates.

A related point: "roomy" uses saves × 0.9, even for a session that is running
(`steering-feed.js:513-515`). An organic card can therefore show a count for a
room that is full right now. Visible popularity herds people (Salganik et al.
2006 [study]; Muchnik et al. 2013 [field]).

Evidence for the fix being better as well as honest: the nearer the reference
group, the stronger the norm (Goldstein et al. 2008 [field]).

**Size of the behaviour change:** tiny. **Why it ranks third:** honesty is not
negotiable and the fix costs a few lines.

### W4. The digest's expected effect is inflated 3–10×, and one event cannot read it

The simulator brings back 6% / 33% / 55% of day-2 non-returners (A10,
`docs/STEERING_DATA.md`). The 33% is the whole clinic-reminder effect
(Gurol-Urganci 2013, S10 [meta]: 67.8% → 78.6% attendance is 33% of no-shows
rescued). It is carried over to conference day 2, where people who stay away
mostly decided to, rather than forgot (Soman & Gourville 2001 [study], on
skipping later days of a bundle). Day-2 return is already about 90% (S3). And
organisers usually send their own day-2 email already, so our digest's effect
is on top of a reminder, not on top of nothing. Nudge-unit reminders average
about +1.4 points (DellaVigna & Linos 2022 [meta]).

Realistic effect: +0.5 to +2 points of day-2 return, about 6–25 people at a
1,500-person event. The simulator's mid value is +63.

Detectability: at a 10% holdout the smallest detectable effect is about 7.5
points; even a 50/50 coin at one event detects about 4.7. The recommended first
live event says "read the digest row first" (`docs/STEERING_REPORTS.md`, final
report). It will most likely say "no detectable effect", and that should be
expected rather than read as failure.

### W5. Holdout and treated people interfere with each other

Treated and holdout attendees compete for the same seats and walk the halls
together. A treated person who fills a seat can keep a holdout person out
(negative spillover, which inflates lift: Blake & Coey 2014 [study] found a
naive estimate about 2× too large). A treated person can also bring their
holdout colleague along (positive spillover, which hides lift).

Delegations are the worst case. They travel together, and the holdout hashes
each person on their own (`steering.js:127-129`). So one delegation is usually
split across both arms.

Evidence: Hudgens & Halloran 2008 [theory] (randomise groups to separate direct
and spillover effects); Bond et al. 2012 [field] (the effect travels through
close ties).

Size: the bias in one event's lift is unknown and could be large relative to
effects of a few points.

### W6. An infeasible goal at maximum urgency takes about 10× the traffic of a goal on pace

The goal is chosen in proportion to urgency (`steering.js:163-170`), and
urgency is clamped to [0.1, 10] (`steering.js:44`). P3 found that the two fill
goals steering could not reach sat at 10 all event
(`docs/STEERING_REPORTS.md` P3). A goal on pace sits near 1, so the unreachable
goal gets about 10 of every 11 steered slots. The reachable goal gets help only
once it falls behind.

The report leaves this to a human ("stop pushing it"). The engine could act on
the simulator's own "Not reachable" verdict instead.

Evidence: arithmetic. Pacing literature shades a budget that cannot be spent
rather than maximising it (Balseiro & Gur 2019 [theory]).

Size: depends on the goal mix. It matters most at exactly the events where the
organiser asks for too much.

### W7. `multiAction` is on by default, learns from position-confounded rates, and has no A/B

**What the code does.** The rates are per kind, from organic feed rows
(`steering-load.js:275-297`). The 2:1 interleave puts sessions at positions 1–2
and stands at 3 (`steering-feed.js:290-293`).

**Why it is wrong.** Sessions get more actions partly because they sit higher.
Once 500 cards are logged, `multiAction` ranks by those rates
(`steering-feed.js:285-288`), which lifts sessions further: a feedback loop
(Chaney et al. 2018 [study]; Joachims et al. 2017 [study]). P5 recommended
switching it on only after a live event had logged rates
(`docs/STEERING_REPORTS.md` P5). It is now on by default (`steering.js:63-69`)
and switches itself on mid-event without a comparison.

Size: small. It only reorders across kinds, and the order within a kind is
still r̂. But nobody will know whether it helped.

### W8. "Follow rate" counts people who would have acted anyway, and boost priority rewards that

A conversion is a save, attendance or scan within three hours of being shown
(`steering-feed.js:45-66`). Boost priority multiplies by the stand's raw
conversion rate (`steering-feed.js:94-110`, `358`), and boost pacing counts
attributed visits (`steering-pace.js:128-138`). So the stands that most people
visit anyway rank highest. That is Blake, Nosko & Tadelis's finding
[field]: paid reach mostly lands on people who would have come.

For room caps this inflation is harmless, because it errs toward protecting the
room. For allocating paid slots it is the wrong signal.

### W9. Paid lookalike boosts drop the relevance floor to any positive score, unlabelled

`kind === 'boost' && g.lookalike && c.r > 0` (`steering.js:355`) lets a paid
stand reach someone whose relevance is barely above zero. VIPs relax the floor
by only 0.1 (`steering.js:356`). With `labelPaid` off (`steering.js:62`), that
person sees an unlabelled paid card carrying a weak but true organic reason.

This is within the rules as set. It is also the combination the evidence warns
about: very targeted, undisclosed ads (Goldfarb & Tucker 2011 [field]; DSA Art.
26, S16). It is the first thing an EU client would query.

### W10. A VIP's "now" location is broadcast without telling the VIP

"Dr X is at this stand now" reaches every viewer with a reason
(`steering-feed.js:502-509`). The VIP gets no notice; that is open decision
v2 §12. Two risks:
- **Crowd.** A celebrity at a stand draws a crowd (Milgram et al. 1969 [field]),
  and the line is not gated on the stand's saturation the way steering is
  (`steering-feed.js:398-400` prices only steered picks).
- **Reactance.** The VIP may object when they find out. People respond better to
  personalisation when they have control over it (Tucker 2014 [field]).

---

## 3. Improvements, each with its test

Code changes go to `evenclo-sw`. Each spec is short enough to hand over as is.

### I1. An error-aware target for unscanned rooms, plus a staff "Room full" switch (fixes W1)

**Change.**
- Steer an unscanned room only while the forecast at its high end stays under
  target: `expected × errHigh ≤ roomTarget × capacity`. Take `errHigh` from the
  tenant's own forecast accuracy (`accuracy.mae_fill`), or 2.2 (S2's p90) when
  there is no history.
- Add a one-tap "Room full" in the staff app that sets the session to the hard
  stop. A steward is a sensor for a room that has none.

**Test.**
- Simulator: `simulate-steering-event.mjs` p3 and p5 with `steerUnscanned: 1`,
  3 seeds × 3 adoption levels. Report the peak fill of every unscanned room
  with and without the change.
- Pass: no unscanned room above 95% in any run.
- Drop the margin rule (and go back to `steerUnscanned: 0`) if any run exceeds
  95% with it.
- Live: count steered impressions toward unscanned rooms, and the "Room full"
  taps.

### I2. Analyse per-card coins on the randomised unit (fixes W2)

**Change.**
- Collapse rows to one unit per (person, item, venue day, surface): the first
  `shown_at`, the arm, and whether they followed within three hours of that
  first showing.
- Compute the interval with person-clustered standard errors. A simple, valid
  option is a person-level bootstrap: resample people, recompute the
  difference.
- Print the number of people as well as the number of cards.
- Apply the same collapse to the engagement guard (one unit = person × day).
- In v2 §8, replace "enough" with the table at the top of this file.

**Test (an A/A check, runnable on existing logs).**
- On a simulator run's impressions, assign a fake arm with
  `coin('aa:' + person + item + day, 0.5)` and run both analyses 200 times
  with different salts.
- Pass: the new analysis flags `significant` about 5% of the time (±3).
- The row-level analysis is expected to flag well above 5%. If it does not, W2
  is smaller than claimed; say so and keep the simpler code.

### I3. Make social proof honest (fixes W3)

**Change.**
- Count the two-hour line by the viewer's attendee type (≥10 of that type), or
  remove it.
- Word the type line "saved or attended", or count saves only.
- While a session is running, use live occupancy rather than saves for the
  "roomy" check.

Copy (if counted by type):
- EN: "14 people registered as Physicians saved this in the last two hours"
- AR: "حفظ 14 زائراً مسجّلاً بصفة أطباء هذه الجلسة خلال الساعتين الماضيتين"

**Test.**
- Unit cases in `test-steering-routes.mjs`: 9 of the viewer's type plus 30
  others gives no line; a running room at 85% shows no count.
- No behaviour test is needed: the change is about truth, not effect.

### I4. Randomise the holdout by delegation (reduces W5)

**Change.** Hash `coalesce(group_leader_id, id)` instead of `id` in
`inHoldout` callers. Everyone in a delegation then shares an arm. This is
cluster randomisation at the level where spillover is strongest (Hudgens &
Halloran 2008).

Keep two things in mind:
- Switching the key changes membership. Do it before an event's doors open,
  never during one.
- The variance then needs clustering by delegation. Most clusters are size 1,
  so the cost is small.

**Test.** The report's arm balance gains "delegations split across arms",
which must read 0.

To size the spillover at one event:
- Before the change: compare holdout members whose delegation-mates were
  treated with holdout members who travel alone.
- After the change: compare the holdout lift against the pre-change estimate
  from pooled events.
- Expect a wide interval. Treat it as a direction, not a number.

### I5. Run the digest as its own 50/50 coin, set a realistic prior, and pool across events (fixes W4)

**Change.**
- Add a separate stable coin, `coin('digest:' + event + person)`, at 0.5,
  independent of the steering holdout. A withheld digest costs little.
- Set A10 to 0.02 / 0.05 / 0.10 of non-returners, and re-run P3 to see what
  steering is worth without the inflated digest.

**Test.**
- Hypothesis: the digest raises next-day attendance (a door scan or session
  check-in on that venue date).
- Arms: digest vs none, person-level coin. Primary metric: came next day.
- Smallest detectable effect: about 4.7 points at one 1,500-person event, about
  1.5 points pooled over 8–10 events.
- Stop and drop the digest if, after 5 events, the pooled 95% upper bound is
  below +1 point.
- Read the push opt-out rate beside it: the digest must not raise opt-outs
  above announcements.

### I6. Stop infeasible goals from taking the traffic (fixes W6)

**Change.** When Simulate marks a goal infeasible, cap its urgency at 2 (a
setting, `uMaxInfeasible`). Its gain still counts, so it keeps receiving people
at the margin; it just stops starving the other goals.

**Test.**
- Simulator: on the stand-in, set one infeasible goal (the 55% panel) and one
  reachable goal (a stand group at 80% of its simulated maximum). 3 seeds × 3
  adoption levels, with and without the cap.
- Pass: the reachable goal's delivered/target rises, and total incremental fill
  across goals does not fall by more than 1 point.
- Drop it if total fill falls by more.

### I7. Put `multiAction` behind a coin, and debias its rates (fixes W7)

**Change.**
- Compute kind rates only from rows at positions 2–4, where the steered card is
  randomised, or divide each organic rate by `positionBias` at its position.
- Assign the order per person by coin (50/50) until a pooled readout exists.

**Test.**
- Hypothesis: the multi-action order raises organic actions (attend, save,
  book) per person per day.
- Unit: person-day, clustered by person.
- At one event, about 1,000 app users per arm detect about +20% relative on
  actions per person.
- Drop it if the pooled interval's upper bound is below +5%.

### I8. Rank boosts by stand relevance and bid, not by raw conversion (fixes W8)

**Change.**
- In `boostPriority`, replace the stand's raw follow rate with the event-wide
  adoption, or with incremental follow (shown minus shadow) pooled by stand
  category once there is enough of it.
- Keep the pacing count as "attributed", and label it that way in the portal.

**Test.**
- Simulator P4: incremental visits per boost card (shown vs paired off) before
  and after the change.
- Expect at most a small change. The point is to stop paying a premium for
  traffic that would have come anyway.

### I9. Bound the lookalike relaxation, and measure what the paid label costs (fixes W9)

**Change.**
- Lookalike floor: `thetaMin − 0.1`, the same as VIPs, instead of `r > 0`.
- For EU-bound events, turn `labelPaid` on as a per-card coin on paid cards:
  "Sponsored · <stand>" vs no label.

**Test.**
- Follow rate on paid cards, labelled vs unlabelled, at the card unit (I2's
  analysis).
- Expect a small cost to the label, probably under ×0.8; one event cannot
  detect it.
- Pool across events. The point is to know the price of the honest default,
  not to choose between them.

### I10. Tell the VIP, and gate a stand's "now" line on its saturation (fixes W10)

**Change.**
- Show the VIP "You are featured: people with shared interests can see when you
  attend a session or visit a stand. Change this in your profile."
  AR: "أنت ضمن الأشخاص المميَّزين: يرى الزوّار ذوو الاهتمامات المشتركة حضورك
  الجلسات وزيارتك الأجنحة. يمكنك تغيير ذلك من ملفك الشخصي."
- Hide the "at this stand now" line while the stand is saturated (the existing
  check at `steering-feed.js:398-400`).

**Test.**
- `activity_visible` opt-out rate among marked VIPs vs other attendees.
- Watch the stand's queue clock while a VIP line is live.
- If more than about 20% of VIPs opt out once told, the mark needs a request
  step. Ask the user then, not before.

### I11. Endowed progress for hunts

**Change.** Hunts have no head start (`hunt.js:18`, no `head_start`). Default a
new hunt's first task to a locked `gate` step (the door scan the person has
already made). This is honest: it is something they really did.

**Evidence.** Nunes & Drèze 2006 [field] (completion 34% vs 19%). Expect much
less here, +3 to +8 points of completion.

**Test.**
- Per-hunter coin: head start vs none, with completion as the outcome.
- At about 200 hunters per event the smallest detectable effect is about 20
  points, so pool across events.
- Drop it if the pooled effect is under 2 points.

### I12. Pre-register one primary result per event, and show the smallest detectable effect before doors

**Change.**
- On the Goals tab, show each goal's expected arm sizes and the smallest effect
  it can detect (the arithmetic at the top of this file, using
  `liftCI`-compatible inputs).
- Ask the organiser to choose one primary comparison before doors. The report
  prints how many intervals it shows, so one excluding zero out of a dozen is
  read as chance.

**Evidence.** Kohavi, Tang & Xu 2020 [book]; Milkman et al. 2021 [field]
(experts cannot predict which nudge works).

**Test.**
- None for behaviour. Check that the report's significant flags across the
  first 3 events land near 5% on the held-out goals (`held_out = true`),
  which are measured but never served.

---

## Not checked

- The app screens: they have never run on a device (`docs/STEERING_REPORTS.md`
  final report).
- `hunt-plan.js` and `hunt-load.js` beyond their docs.
- `steering-sim.js` internals.
- Whether door flow (Green Guide rates) can take a push-driven surge into one
  room. At about 82 people per metre per minute, it should be fine for rooms
  under about 300 seats with normal doors.

## Sources added to the library for this audit

These are in `04_AD_ENGINES.md`, "Measurement":
- Blake & Coey 2014 ([dblp](https://dblp.org/pid/147/5864); the ~2× figure as
  reported by [Holtz & Aral](https://arxiv.org/pdf/2004.12162))
- Deng, Lu & Litz 2017 ([Microsoft Research](https://www.microsoft.com/en-us/research/?p=691422))
- Boruvka et al. 2018 ([arXiv 1601.00237](https://arxiv.org/pdf/1601.00237))
- Hudgens & Halloran 2008 ([PMC](https://pmc.ncbi.nlm.nih.gov/articles/PMC4216807))
- Newcombe 1998 (verified through [R documentation](https://search.r-project.org/CRAN/refmans/Epi/html/ci.pd.html), not the paper itself)

Every other citation here is already in `docs/behavior/` or in
`docs/STEERING_DATA.md` (S-numbers, with links).

---

## Status (2026-10-22)

Every W and I item above is built (migration 106; changelog entry in
`docs/STEERING_PLAN.md`), except one part of W10/I10: telling a marked person
they are featured. That is open decision v2 §12 and waits for the founder.

Defaults chosen while building, all reversible in `steering_settings`:
`forecastErrHigh` 2.2, `uMaxInfeasible` 2, `digestHoldout` 0.5,
`lookalikeFloorRelax` 0.1, `labelPaidTest` 0 (off), `multiActionShare` 0.5,
`huntHeadStart` 0.5.
