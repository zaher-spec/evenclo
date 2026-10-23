# Location trails: per-attendee movement for steering

Status: research + plan, 2026-10-23. Phases 0–2 built the same day in a changed shape; §11 says how. Builds on
`VENUE_MAPS_2.md` (positioning, §3.4–3.5), `STEERING_PLAN.md` and
`STEERING_V2_PLAN.md`. Facts marked *(unverified)* come from secondary sources
and must be checked before they decide anything.

## 1. The ask, and what it collides with

The ask: use the attendee app's location permission to record where each
attendee goes, build a heat map per attendee, and use it (a) live, for steering
on the day, and (b) afterwards, to make steering better.

Two things already in the repo say no to the literal version:

1. **`venue_position_samples` is unlinkable by design.** The app sends a
   `pseudo_id` that rotates daily (`evenclo-attendee/src/venue/Engage.js`), the
   table has no registrant column, and `test-location-fence.mjs` fails on any
   read without `HAVING count(DISTINCT pseudo_id) >= 10` and on any insert that
   names a registrant. A per-attendee heat map cannot be built from this table,
   and it should not be. Its consent screen promised the opposite.
2. **Positions only exist while the venue map is open.** `usePosition` runs the
   sensors in the foreground, and VENUE_MAPS_2 §5 says "There is no background
   location." An attendee who opens the map twice a day leaves two minutes of
   trail, which is not a heat map.

So this is a new, separately consented data set beside the anonymous one, with
its own fence. The anonymous table stays as it is.

## 2. What the platforms allow

**Google Play** ([location policy](https://support.google.com/googleplay/android-developer/answer/9799150?hl=en)):

- "You should never request location permissions from users for the sole
  purpose of advertising or analytics." **A heat map for our analytics is not a
  reason Play accepts.** The attendee has to get a feature that needs it.
- "Personalized content" and "turn-by-turn navigation" are listed as
  higher-risk reasons for *background* access, because they work in the
  foreground.
- A foreground service (FGS) with location must start "as a continuation of an
  in-app, user-initiated action" and stop "immediately after the application
  completes the intended use case". If it amounts to background access, the
  background rules apply: a declaration form, a video, a prominent in-app
  disclosure before the prompt (it must say "location" and "when the app is
  closed" or "when the app is not in use"), and a privacy policy.
- A policy update effective **28 October 2026** makes the location button the
  recommended minimum for precise location *(unverified detail;
  [preview](https://support.google.com/googleplay/android-developer/answer/17033915?hl=en))*.
  VENUE_MAPS_2 §8 already says the fine-location declaration must be filed
  before any fine-location code ships.

**Android runtime limits:**

- Wi-Fi scans: four per two minutes in the foreground, and one per 30 minutes
  shared by **all** background apps
  ([docs](https://developer.android.com/develop/connectivity/wifi/wifi-scan)).
  Wi-Fi RTT ranging is ignored in the background
  ([MIT notes](https://people.csail.mit.edu/bkph/ftmrtt_issues)). So Wi-Fi
  positioning only works while the app is in the foreground or running an FGS.
- Background BLE scanning is throttled to minutes between detections unless an
  FGS runs *(vendor docs, 2018-era;
  [Radius](https://developer.radiusnetworks.com/proximitykit/android/docs/0.14.0/overview-summary.html))*.
  Android 14 requires a declared FGS type plus its matching permission
  ([docs](https://developer.android.com/about/versions/14/changes/fgs-types-required)).
- Steps need `ACTIVITY_RECOGNITION` (already in `sensors.js`).

**iOS** (unbuildable today, see memory: no Apple account; plan for it anyway,
and never say "Android only" in public copy):

- Beacon *ranging* is a foreground activity. Region *monitoring* survives
  backgrounding but needs Always permission, which can be asked once, and its
  events are delayed when the phone is locked
  ([forum](https://developer.apple.com/forums/thread/710688)).
- An app granted "When In Use" can keep receiving location after backgrounding
  if a session was started in the foreground, with the blue status-bar
  indicator *(from general knowledge; verify against Core Location docs)*.
- Guideline 5.1.1: location only where "directly relevant to the features", and
  purpose strings must say exactly what the data does
  ([coverage](https://betanews.com/article/apple-location-sharing-apps)).

**Conclusion:** the only defensible shape on both stores is an **"event mode"
the attendee switches on themselves** for features they get back (navigation,
find my meeting or friend, treasure hunts that stamp themselves, a "my day"
recap). It runs as an Android FGS with a persistent notification, ends by itself
at the end of the venue day or on leaving the building, and the trail is a
by-product the attendee also consents to separately.

## 3. The law

- **Egypt PDPL (Law 151/2020).** The Executive Regulations (Decree 816/2025)
  came into force in early November 2025 with a one-year grace period
  ([Al Tamimi](https://www.tamimi.com/law_update_articles/from-policy-to-practice-egypt-issues-executive-regulations-of-the-personal-data-protection-law/),
  [CMS](https://cms.law/en/are/legal-updates/egypt-s-pdpl-executive-regulations-issued-one-year-compliance-countdown-begins)).
  **That grace period ends now.** The regulations require prior informed
  consent, a stated purpose, a retention period, an inspectable register of
  consents, and a **licence from the Data Protection Center** for controllers
  and processors. Location is not on the statute's sensitive list (health,
  biometric, financial, religious, political, criminal, children)
  *(secondary summary)*, but **children's data is**, so minors stay out
  entirely. Counsel has to answer two things before phase 2: is a linked
  location trail within our licence category, and are we the controller or the
  organizer's processor for it.
- **GDPR**, for EU attendees or tenants: a linked movement trail used to change
  what a person is shown is profiling. Consent is the only realistic basis, and
  it has to be separate from registration and as easy to withdraw as to give. I
  found no EDPB guidance written for event attendee tracking.

## 4. What the research says it buys

- **Movement data predicts flow.** The Louvre Bluetooth studies (Yoshimura,
  Ratti et al., 2014–2019) tracked about 8% of visitors with passive sensors and
  still measured dwell, hot spots and congestion
  ([2019 paper](https://www.isi.it/wp-content/uploads/2024/01/analysis-of-visitors-mobility-patterns-through-random-walk-in-the-louvre-museum_Yoshimura2019_Article_AnalysisOfVisitorsMobilityPatt.pdf)).
  Short-stay visitors followed stronger, more selective paths than long-stay
  ones. **A minority sample is enough for crowd estimates if it is reweighted**,
  and that matters here because opt-in will be a minority too.
- **No peer-reviewed study of real trade-show trajectories turned up.** The
  closest is a synthetic 5,000-person conference dataset
  ([arXiv 2109.01091](https://arxiv.org/pdf/2109.01091)), useful for testing
  the pipeline but not as evidence of behaviour. Our own events would be the
  data.
- **Accuracy:** BLE plus pedestrian dead reckoning reaches about 0.6–1.5 m in
  lab studies and about 2.6 m at the 95th percentile in Faragher and Harle's
  work *(numbers from different testbeds, not comparable)*. Our Tier-0 (PDR plus
  scan fixes, no beacons) drifts between fixes. **Without beacons, trust the
  trail at hall and room level, not at booth level.**

## 5. What steering would do with it

Ordered by value, and every item is an input to `decide()`: none of them
changes the fence (§ Attendee steering in CLAUDE.md).

1. **Occupancy for rooms with no scanning.** This is steering's known blind
   spot (`roomTarget` derates unscanned rooms to 75% / 2.2 because the forecast
   once expected 55 and got 122). Phones inside, divided by the measured opt-in
   share for that attendee type, gives a live estimate. It is the biggest win,
   and it needs counts only, not identities: **the anonymous k ≥ 10 table could
   already serve it if the app sent samples during event mode.**
2. **Where a person is now**, which drives the walk time to the target
   (`wayfind.js` distance → `soonness`), "push only to people in today"
   (currently scan-based), and the "never push someone sitting in a room that
   runs past the target's start" rule, judged on position, not on their last
   scan.
3. **Dwell as implicit feedback.** 90 s at a stand with no scan is interest the
   stand never recorded. It feeds the organic recommenders as a weak signal,
   below a scan, and **gives a second outcome for lift** (visits measured by
   dwell, not only by scans that undercount).
4. **Post-event learning:** zone-to-zone transition rates for
   `steering-sim.js` (replacing the flat `walkRate` / `boothRate`), per-type
   arrival and leave curves, and corridor load for hunt plans
   (`hunt-plan.js`'s cost per metre).
5. **Attendee-facing "My day"**: their own heat map and timeline after the
   event. It is the feature that justifies the trail on the store, and the
   reason the per-attendee heat map exists at all.

Only items 2, 3 and 5 need the trail linked to a person. Item 1 and most of 4
work on the anonymous table.

## 6. Design

### 6.1 Two data sets, two consents

| | Anonymous (exists) | Linked trail (new) |
|---|---|---|
| Table | `venue_position_samples` | `venue_visits` |
| Key | `pseudo_id`, rotates daily | `registrant_id` |
| Consent scope | `analytics` | `trail` (new), its own toggle and its own text version |
| Granularity | 5 m cell, every 5 s | **dwell segments** (zone, entered, left), not points |
| Who reads it | k ≥ 10 aggregates only | the attendee; the steering engine in code; evenclo analysis pseudonymised after the event |
| Retention | 30 days after the event | 30 days linked, then the registrant id is replaced by a per-event random id (post-event learning keeps working) |

**Segments, not points.** Steering asks "was this person at stand C14 for 90 s"
and "is this person in Hall 2 now". A segment row answers both, is about 100
times smaller than 5 s points, and does not hold a minute-by-minute track
nobody needs. The per-attendee heat map is drawn from segments (dwell per zone),
plus, for "My day", 5 m cells summed **on the phone**, uploaded once at the end
of the day as a cell → seconds map in the attendee's own row.

```sql
-- 105_location_trails.sql (sketch)
CREATE TABLE IF NOT EXISTS venue_visits (
  id            bigserial PRIMARY KEY,
  event_id      uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  registrant_id uuid REFERENCES registrants(id) ON DELETE CASCADE,  -- NULLed at day 30
  trail_key     text NOT NULL,          -- per-event random, survives de-linking
  zone          text NOT NULL,          -- 'booth:<id>' | 'room:<id>' | 'feature:<id>' | 'level:<id>'
  entered_at    timestamptz NOT NULL,
  left_at       timestamptz,            -- NULL = still there (live)
  confidence    text NOT NULL,          -- locked | approximate; 'lost' is never written
  source        text NOT NULL           -- 'beacon' | 'pdr' | 'scan'
);
CREATE INDEX IF NOT EXISTS venue_visits_live_idx ON venue_visits(event_id, zone) WHERE left_at IS NULL;
ALTER TABLE events ADD COLUMN IF NOT EXISTS venue_trails_enabled boolean NOT NULL DEFAULT false;
```

Booth-level zones are written only from `locked` in a beaconed hall. Without
beacons the phone rounds a booth up to its hall.

### 6.2 Fences (tests, as everywhere else)

Extend `scripts/test-location-fence.mjs`:

- `venue_visits` is written only by `POST /api/me/visits` behind
  `attendeeViewer`, and the handler checks the `trail` scope in
  `registrants.consent_log` **and** `venue_trails_enabled`. No consent, no row,
  so withdrawal stops collection on the next request.
- No dashboard or organizer route selects `venue_visits` without the k ≥ 10
  `HAVING` (on `registrant_id`). **Organizers never see one person's trail.**
  (Open decision D1.)
- `GET /api/me/trail` takes no id parameter, the same rule as `/api/me/fixes`.
- The steering files may read it; `test-steering-fence.mjs` already requires
  every statement to be event-scoped, and `venue_visits` joins the list of
  tables it checks.
- Withdrawing consent deletes that person's rows for the event, not just stops
  new ones.

### 6.3 On the phone

- **Event mode** = a toggle on the venue screen, and the hunt start button turns
  it on. Android: an FGS of type `location` (plus `connectedDevice` if BLE scans
  need it, to be confirmed on an Android 14 device), a persistent notification
  with a Stop action, auto-stop at the venue day's end or 20 minutes after the
  last in-building fix.
- The prominent disclosure screen appears before the system prompt, with Play's
  required words, and lists the features that use it. `trail` is asked
  separately on that screen, unticked.
- `locate.js` already produces the estimate; a pure `segmentsOf(estimates,
  pkg)` (zone hysteresis: enter after 20 s, leave after 30 s) turns it into
  segments, vendored and tested like `wayfind.js`. The app POSTs a segment when
  it opens and when it closes, batched, lossy on failure like samples.
- While event mode is on, the app also sends the anonymous samples it already
  knows how to send, which is what feeds §5 item 1.

## 7. Phases

| Phase | What | Needs | Gate to continue |
|---|---|---|---|
| **0. Scans first** (~3 days) | Per-person trails from what already exists: `venue-fixes.js#fixesFrom` over leads, session scans, door scans, perks. Measure on the last two real events how many attendees have ≥ 3 fixes a day, and add them as `source='scan'` segments | Nothing new: no permission, no consent beyond today's | If scans already give most of §5 item 2 for most people, phase 2 is worth less than it looks |
| **1. Anonymous occupancy** (~1 week) | Send samples during event mode as well as on the map screen; a k ≥ 10 live count per room; feed it to `roomTarget` as a measured value with the opt-in share as the scale factor, only where the room has ≥ 10 phones | Event-mode FGS (phase 2's Android work, started here), the `analytics` scope already exists | Room count vs scanned rooms' real count within ±25% at the pilot |
| **2. Linked trail** (~2 weeks) | 105 migration, `trail` scope, segments, `/api/me/visits`, `/api/me/trail`, the fences, de-linking cron at day 30, "My day" screen | **Counsel sign-off (PDPL licence category, controller/processor)**; Play declaration filed with the build | Opt-in rate and battery measured at one pilot |
| **3. Steering live** (~1 week) | Position-aware walk time and push gating; dwell as a weak organic signal; dwell-based visit outcome in the report next to the scan-based one | Phase 2 data at one event | Validation below passes |
| **4. Learning** (~1 week) | Transition matrix and per-type curves from de-linked trails into `steering-sim.js`; replay the pilot event with them and compare forecasts | Two events of trails | Forecast error on unscanned rooms beats today's 2.2 derate |

**Validation before phase 3 trusts anything:** in rooms that *do* scan, compare
trail-derived "in room at minute t" with session scans. Report precision and
recall per confidence level. Booth-level segments are used for steering only if
precision ≥ 0.85 in that hall; otherwise steering keeps scans for booths and
uses trails at room/hall level.

**Bias that will not go away:** the trail covers people who installed the app,
opted in and kept event mode on: likely younger, more engaged and more often on
Android. Every number from trails carries its coverage, reweighted by attendee
type the way the Louvre work did, and the holdout comparison stays within
trail-consenting people only, or the arms differ by who opted in.

## 8. Honest by design (additions to steering §1)

- Never word a card or push from the trail ("You were at C14…", "You spent 40
  minutes…"). The trail changes order and timing, never words. "My day" is the
  only place the attendee reads it, and only their own.
- Event mode is never switched on by steering, a push or a bonus. Points are
  never paid for having it on: an incentive to be tracked makes the consent
  less free.
- Off by default for the event (`venue_trails_enabled`) and for the person.
  Minors (under 18 for this scope, stricter than analytics' 15) never see the
  prompt.

## 9. Open decisions (yours)

- **D1. Can organizers see an individual's trail?** Recommended: no. They get
  k ≥ 10 aggregates; the engine and the attendee get the individual one. Saying
  yes makes this a surveillance feature to the attendee, the store reviewer and
  the regulator, and it is the decision most likely to come back as a
  complaint.
- **D2. Retention of the linked trail:** 30 days then de-link (recommended), or
  de-link at the end of the event day.
- **D3. Beacons:** booth-level dwell needs Tier-1 beacons (~$2–3k fleet,
  VENUE_MAPS_2 §8). Recommended: run phases 0–2 at room/hall level first and buy
  beacons only if the validation shows booth dwell is what steering is missing.
- **D4. iOS:** phases are written to work there, but nothing can be tested until
  there is an Apple developer account.

## 10. Risks

- **Play rejects the FGS declaration.** Then event mode becomes "while the map
  or hunt screen is open". Phases 0 and 1 still work; phase 2's trail becomes
  sparse.
- **Battery.** BLE plus sensors over an 8-hour day is unmeasured on our module.
  Measure at the pilot and cap scan duty cycle; a dead phone at 3 pm loses the
  attendee their ticket QR, which is worse than a missing trail.
- **Opt-in may be tiny.** Phase 0 and the anonymous phase 1 do not depend on it,
  which is why they come first.
- **PDPL timing.** The grace period ends about now; no linked collection ships
  before counsel answers §3.

## 11. What was built (2026-10-23), and where it departs from the plan

Decisions made in conversation, after the plan above:

- **No dedicated beacons, ever (D3 answered).** Staff phones are the only
  infrastructure. A desk phone broadcasts from the desk picker on the scan
  screen; any other phone from the staff app's *staff phones* mode
  (`staff_beacons`, `src/staff-beacon.js`, the native `advertise()`).
- **Fingerprinting, not distance maths.** Staff stand at each place and record
  six one-second BLE batches (`POST /events/:id/fingerprints`), stored in
  `venue_radio_observations` under `ble:<major>:<minor>` keys, so the existing
  radio map and `locate.js#wifi` k-NN match them. Path-loss on the staff
  phones' positions still runs too (they are in the package's `beacons`); the
  two are partly the same evidence, which makes the filter somewhat
  overconfident. A badge scan at a stand under a minute old is a labelled
  sample from the attendee's own phone.
- **One consent sheet with the record toggle inside it**, used by every
  prompt. Replaces the three per-permission explainers (deleted). Copy is the
  approved mock with two corrections: "Directions to your next hunt step"
  instead of self-counting hunt steps (VENUE_MAPS_2 keeps position-based
  stamps off the leaderboard until anti-cheat exists), and "step counter" in
  the list of sensors, because Android asks for physical activity too.
- **Gating by need only.** Live dot and directions-from-here open the sheet;
  "Not now" still navigates from signs and scans. Hunts, points and the rest
  are untouched.
- **Organizers never see one person's visits (D1 answered as recommended).**
  30-day de-link (D2 as recommended).
- **No Terms of service link:** evenclo.com has no terms page. The sheet
  links the privacy policy, which said "No location or GPS data" and has been
  updated in `../evenclo-landing/privacy.html` (not deployed).

Not built, in order of what to do next:

1. Steering reading `venue_visits` (phase 3), after the validation in §7.
2. The minors rule. No age is known for most attendees, so nothing enforces
   it; the sheet is shown to anyone.
3. A staff phone keeps broadcasting only while the staff app's process lives;
   it has no foreground service of its own.
4. iOS: none of this runs there (the module is Android only).
5. A first compile of the Kotlin: the local NDK is broken, so it was not built
   on this machine.
