# Steering: public data behind the seed and the simulator

Everything the steering seed (`scripts/seed-steering-demo.mjs`) and time
simulator (`scripts/simulate-steering-event.mjs`) take from outside comes from
this page. Only aggregate shapes and rates are used here. No row, name or ID
from any source goes into the seed, and every person and company in it is
invented.

**Status (2026-10-20):** seed (`scripts/seed-steering-demo.mjs`), world model (`scripts/steering-world.mjs`) and simulator (`scripts/simulate-steering-event.mjs`) written and calibrated; see "Calibration" below.

## Sources

| # | Source | Licence | Taken | Limits |
|---|---|---|---|---|
| S1 | Pheedloop Event Data Lab #05, [One in five registered attendees won't show up](https://pheedloop.com/blog/event-data-lab-report-5) | Vendor blog; only factual figures are used | No-show median 20% (1,070+ events); paid 17%, free 28%; 500–999 attendees 18%, 1,000+ 19%; large paid (500+) 18% | Vendor dataset. Cancellations are not separated from no-shows |
| S2 | Pheedloop Event Data Lab #08, [Attendees attend 5.5 sessions, one in four attend none](https://pheedloop.com/blog/event-data-lab-report-08-attendees-attend-5-5-sessions-and-one-in-four-attend-none) | Same as S1 | Session reach median 75%. Sessions per person: 7.2 when 31–60 sessions are offered, 5.4–5.9 at 2–4 day events. Attendance÷agenda-adds per session: p10 37%, p25 58%, median 90%, p75 134%, p90 220%; 40% of sessions draw more than their bookmark count. Top 20% of sessions hold 38% of attendance. Time-of-day index 8am 1.05 → 4pm 0.91; single-track slot 1.12; day index day2 1.03, day3 0.88 | Vendor data. Rooms with no check-in are excluded, which is the "No data ≠ empty" rule |
| S3 | SocioPatterns, [SFHH conference data set](https://www.sociopatterns.org/datasets/sfhh-conference-data-set/) (Génois & Barrat, EPJ Data Science 7, 11, 2018), file `SFHH_tij.dat.gz` | **CC Public Domain Dedication** | 403 badge-wearers over 2 days. 360 of 402 day-1 people returned on day 2 (**89.6%**). Day 2 ramps up slowly: hourly active counts 60, 134, 183, then a peak of 333 in hour 4. Last-day afternoon falls to 148 (44% of peak) and then 30. Contacts: median 20 s, p90 100 s; 33.8% of pairs meet more than once, 2.72 episodes per pair | One medical conference in 2009. Only people wearing a badge are counted |
| S4 | SocioPatterns, [Hypertext 2009 dynamic contact network](https://www.sociopatterns.org/datasets/hypertext-2009-dynamic-contact-network/) | Licence line not confirmed on the page, so it is a cross-check only and **not an input** | 3-day shape: the day-3 peak is close to day 1, but day 3 ends about 6 h earlier. 52.8% of pairs repeat | Small (113 people) |
| S5 | DellaVigna & Linos, [RCTs to Scale](https://eml.berkeley.edu/~sdellavi/wp/NudgeToScale2020-07-06.pdf) (Econometrica 2022) | Working paper, cited | Nudge-unit trials (126 RCTs, 23M people) average +1.4 pp take-up; academic-journal nudges +8.7 pp, which publication bias explains | Mostly letters and email, not in-app feeds |
| S6 | Chiang et al., [Personalized Recommendations Without Inducing Congestion](https://arxiv.org/abs/2610.08275) (NYC HS match RCT, 2026) | arXiv, cited | 16.4% of treated applicants applied to a recommended programme vs 10.5% of control (+5.9 pp, 57% relative). Caps were computed for ≥95% acceptance at up to 40% assumed adoption | One deployment, sent by email, high-stakes choice |
| S7 | CEIR via ATS 2022 exhibitor guide, [Discover and deliver](https://conference.thoracic.org/exhibitors/resources/2022/discover-and-deliver.pdf) | Cited figure | An attendee visits about 26 exhibits per show; half of the stops are pre-planned | Second-hand and undated |

| S8 | Bhardwaj, Kim, Dow, Karger, Madden, Miller, Zhang, [Attendee-Sourcing: Exploring the Design Space of Community-Informed Conference Scheduling](https://arxiv.org/abs/1409.6680) (HCOMP 2014) | arXiv, cited | CHI 2014: 347 of 3,000+ attendees (~12%) marked papers in Confer four months ahead; median 14 marks per participant (mean 20.8); a paper was marked by a median of 10 people | Academic conference; marking was months before the schedule existed. It is a **lower bound** on how many people save, so A6 (60%) is now tested against 12% |

| S9 | Alibaba, [A General Traffic Shaping Protocol in E-Commerce](https://arxiv.org/abs/2112.14941) (2021), online A/B test | arXiv, cited | Steering exposure toward target items cost **−0.89%** purchase rate and −0.70% GMV, against −2.53% / −2.51% for the PID + bandit baseline. Constraint satisfaction rose from 66.1% to 82.7% | E-commerce feed at huge scale. It is the field anchor for P2's "organic engagement within 1% of holdout" gate |

| S10 | Gurol-Urganci et al., [Mobile phone messaging reminders for attendance at healthcare appointments](https://www.cochranelibrary.com/cdsr/doi/10.1002/14651858.CD007458.pub3/full) (Cochrane 2013) | Abstract, cited | Text reminders: attendance 67.8% → 78.6%, RR 1.14 (1.03–1.26), 7 RCTs, 5,841 people | Clinic appointments, not conferences (A10) |
| S11 | Johnson, Lewis & Nubbemeyer, [Ghost Ads](https://conference.nber.org/conf_papers/f84173.pdf) (JMR 2017; NBER working version) | Cited | Logging the would-be exposure in the control group; both arms on one decision path ("predicted ghost ads"); an even split maximises precision | Ad platforms at huge scale |
| S13 | Mehta, Saberi, Vazirani & Vazirani, [AdWords and Generalized Online Matching](https://people.eecs.berkeley.edu/~vazirani/pubs/adwords.pdf) (JACM 2007) | Full text read | Allocate to the bidder maximising bid × ψ(spent fraction), ψ(x) = 1 − e^(x−1); 1 − 1/e competitive | Budgets spent over many queries; a stand's boost is a handful of visits |
| S14 | Ma, Wen, Xia & Chen, [A Sub-linear, Massive-scale Look-alike Audience Extension System](https://proceedings.mlr.press/v53/ma16.pdf) (BigMine/KDD 2016, Yahoo) | Full text read | Max-over-seeds Jaccard is their "simple similarity" baseline; with few seeds "noise is stronger than signal"; their base seed set is 1,000 | Ad audiences of millions; a stand has tens of rated leads |
| S15 | Apparaju, Niu & Qi, [Feedback Control for Small Budget Campaigns in Advertising](https://arxiv.org/pdf/2509.25429) (WWW Companion 2026, Snap) | Full text read | Small budgets are the hard case for pacing: high gain oscillates, low gain takes ~12 h to converge; slowed bands cut pacing error 13% | Auction pacing by bid multiplier, not slot allocation |
| S16 | [Digital Services Act, Article 26](https://www.eu-digital-services-act.com/Digital_Services_Act_Article_26.html) (Regulation (EU) 2022/2065) | Legal text read | Each ad must be identifiable as an ad "in real time", with who it is for, who paid, and the main targeting parameters; no ads based on profiling with special-category data | Applies to "online platforms"; whether an event app is one is a legal question |
| S17 | Joachims, Swaminathan & Schnabel, [Unbiased Learning-to-Rank with Biased Feedback](https://arxiv.org/pdf/1608.04468) (WSDM 2017) | Full text read | Clicks are biased by position; randomising what is shown removes the bias "in a principled manner", at a cost in ranking quality; otherwise propensity weighting | Web search clicks |
| S18 | Sailer & Homner, [The Gamification of Learning: a Meta-analysis](https://link.springer.com/content/pdf/10.1007/s10648-019-09498-w.pdf) (Educ. Psychol. Rev. 2020) | Open access, read | Behavioural outcomes g = 0.25 (0.04–0.46); for behaviour, competition combined with collaboration beat no social interaction | Learning settings, not events |
| S19 | Bond et al., [A 61-million-person experiment in social influence and political mobilization](https://sparq.stanford.edu/sites/g/files/sbiybj19021/files/media/file/bond_et_al._2012_-_a_61-million-person_experiment_in_social_influence_political_mobilization.pdf) (Nature 2012) | Full text read | Election-day message with faces of friends who had voted: +2.08 points in "I voted" clicks and +0.39 points validated turnout vs the same message without faces, which did no better than nothing; the spread ran through close friends | One day, one action, Facebook friends |
| S20 | Centola, [The spread of behavior in an online social network experiment](https://faculty.cs.byu.edu/%7Emike/mikeg/papers/SpreadofBehaviorinSocialNetworkExperimentScience.pdf) (Science 2010) | Full text read | A second signal from a different contact raised adoption significantly (P < 0.001), a third less (P < 0.05), more did nothing measurable; return visits 15% after one signal, 30% after two | Health forum sign-up, 1,528 people |
| S21 | Luo, Andrews, Fang & Phang, Mobile Targeting (Management Science 2014), read through [Andrews 2017, GfK MIR](https://www.nim.org/fileadmin/PUBLIC/12_NIM_MIR_Issues/MIR_Der_vernetzte_Konsument/MIR_Der_vernetzte_Konsument_EN/andrews_vol_9_no_2_english.pdf) (full text) and the published abstract | Practitioner full text + abstract | 12,265 people, SMS for a 4 p.m. film: for people within 200 m, the shorter the lead the better (same day beat two days ahead); for people 0.5–2 km away, one day ahead beat same day. Crowded trains: purchase likelihood +16% at 4 pax/m², +47% at 5 | Cinema tickets, half price |
| S22 | Milkman, Beshears, Choi, Laibson & Madrian, [Using implementation intentions prompts to enhance influenza vaccination rates](https://pmc.ncbi.nlm.nih.gov/articles/PMC3127912/) (PNAS 2011) | Open access, read | Writing down a date and time: 33.1% → +4.2 points; larger where the clinic ran on a single day | Workplace flu clinics |
| S23 | Klasnja et al., [Efficacy of contextually tailored suggestions for physical activity (HeartSteps)](https://pmc.ncbi.nlm.nih.gov/articles/PMC6401341/) (Ann Behav Med 2018, micro-randomized trial) | Open access, read | A suggestion raised steps in the next 30 minutes by 14% on average, 66% at the start of the study, fading over weeks; sent only when the person was "available" | 44 adults, six weeks |
| S24 | Nahum-Shani et al., [Just-in-time adaptive interventions in mobile health](https://pmc.ncbi.nlm.nih.gov/articles/PMC5364076/) (Ann Behav Med 2018) | Open access, read | Decision points, tailoring variables, states of opportunity and receptivity: act when the person can act and will take it in | A design framework, not a trial |
| S25 | Salganik, Dodds & Watts, [Experimental study of inequality and unpredictability in an artificial cultural market](https://pdodds.w3.uvm.edu/research/papers/years/2006/salganik2006a.pdf) (Science 2006) | Full text read | Showing what others chose raised both the inequality and the unpredictability of success (14,341 people): visible popularity herds | Song downloads |
| S26 | Li, Chu, Langford & Schapire, [A contextual-bandit approach to personalized news article recommendation](https://arxiv.org/pdf/1003.0146) (WWW 2010) | Full text read | An hourly-refreshed pool learned online: +12.5% clicks over a context-free bandit, more when data are scarce | Yahoo! front page |
| S27 | Ben-Akiva et al. on traffic information (overreaction, concentration) and anticipatory guidance, via [DynaMIT](https://wctrs-society.com/wp-content/uploads/abstracts/istanbul/1188.pdf) and [route-guidance non-compliance](https://arxiv.org/pdf/2304.00248) (2023, full text) | Secondary + full text | Guidance that ignores its own effect moves the jam; guidance on a forecast that includes the followers reduces it; low compliance can destabilise routing | Road traffic |
| S12 | Bell et al., [How notifications affect engagement with a behavior change app](https://www.ncbi.nlm.nih.gov/pmc/articles/PMC10337295/) (JMIR mHealth 2023, micro-randomised trial) | Open access (PMC) | A notification raises opening the app within the hour 3.5× (2.91–4.25); no difference in time to disengagement | One health app; app opens, not physical attendance |

Sources looked at and **not** used: a Pitt independent-study report on Conference Navigator (no uptake figures); the 2024 JORS paper "Scheduling conferences using data on attendees' preferences" (paywalled, 403); the SocioPatterns "Infectious" exhibition data (CC BY-NC-SA, and evenclo is commercial); vendor B2B meeting no-show figures (6.5%–25%, methods unclear); the Isle of Man government conference (one anecdote: 75% of registrants attended day 2).

## Parameters the seed and simulator will use

| Parameter | Value | From |
|---|---|---|
| Door no-show, paid event of 1,500 | 18% (82% arrive day 1) | S1 |
| Day-2 return among day-1 arrivals | 0.90 | S3 (Pheedloop's day-2 session index of 1.03 is a session measure, so it is not used for doors) |
| Day-2 morning ramp | hourly presence 0.18 / 0.40 / 0.55 / 1.0 of peak | S3 |
| Last-day afternoon | 0.45 of peak by mid-afternoon | S3 |
| Session reach (attended ≥1 session) | 0.75 | S2 |
| Sessions per reached attendee (40 sessions, 2 days) | ≈6 | S2 |
| Attendance ÷ bookmarks per session | lognormal, median 0.9, p10 0.37, p90 2.2 | S2 |
| showUp × (1 + walkIn) | = 0.9 at the median, so the prior 0.6 × 1.5 is consistent | S2 (the split between the two is an **assumption**) |
| Time-of-day multiplier | 1.05 at 8am, falling linearly to 0.91 at 4pm | S2 |
| Plenary (single-track) multiplier | 1.12 | S2 |
| Concentration | top 20% of sessions ≈ 38% of attendance (seed popularity calibrated to this) | S2 |
| Exhibits visited per attendee per show | 26 | S7 |
| Adoption sweep (follow a steered card, beyond baseline) | **low 0.014, mid 0.059, high 0.087** | S5 low, S6 mid, S5 academic high |

## Assumptions (no public figure found)

- A1: share of exhibit visits that produce a badge scan: 0.4.
- A2: share of confirmed meetings that are missed: 0.15 (vendor figures run 6.5%–25%).
- A3: share of present attendees who open the app in a given slot: 0.5.
- A4: how showUp and walkIn split (0.6 and 0.5), beyond their product, which S2 supports.
- A5: whether in-feed adoption behaves like email adoption. S5 and S6 are both email/letter, so the sweep brackets this rather than settling it.

## What this already says about the plan

The plan's `adoptionPrior` Beta(1,9) has a mean of 0.10. That is above every field figure here (0.014–0.087). It is still a usable prior, because event data replaces it after about 50 impressions, but the cap simulation should be run at the sweep values, not at 0.10. NYC sized its caps at up to 40% adoption; that is conservative for capacity safety and pessimistic for reach.

## Calibration (no steering, PROVISIONAL)

A no-steering replay of each edition, against the targets above:

| Measure | Target | 2026 | 2025 (played out in the seed) |
|---|---|---|---|
| Door no-show | 0.18 (S1) | 0.174 | 0.185 |
| Day-2 return | 0.90 (S3) | 0.903 | 0.904 |
| Session reach | 0.75 (S2) | 0.80 | 0.80 |
| Sessions per reached attendee | ~6 (S2: 5.4–7.2) | 6.07 | 6.16 |
| Attendance ÷ bookmarks, median | 0.90 (S2) | 0.91 | 0.90 |
| … p10 / p90 | 0.37 / 2.20 (S2) | 0.32 / 1.31 | 0.34 / 1.34 |
| Top 20% of sessions' share of attendance | 0.38 (S2) | 0.40 | 0.37 |
| Day-2 first slot ÷ day-1 second slot | thin (S3: 0.18 of peak at opening) | 0.26 | 0.21 |

**Known miss:** the top of the attendance-per-bookmark spread is too narrow (p90 1.3 against 2.2). In the world, real sessions that draw twice their bookmarks (walk-in magnets) are rarer than in Pheedloop's data. So the forecast's error in the simulation is probably **optimistic**: a live event will have more surprise sessions than the stand-in.

Knobs tuned to hit those targets. All of them are assumptions, not sources:
- A6 changed to "5–13 saves per bookmarker". Before that, attendance per bookmark came out at 1.36.
- 25% of people almost never enter a session (S2's reach) and almost never bookmark.
- Session popularity is log-normal with σ 0.45, which sets the top-20% share.

## Adjustments after P0

- **S8 vs A6.** A6 (60% of attendees save something) has no source. S8 shows ~12% at an academic conference months ahead. P1 runs the forecast at both.

## Simulator priors (added in P1)

The simulator learns per-person rates from the tenant's history. With no history, it uses these priors:

| Prior | Value | From |
|---|---|---|
| `arrivePrior`, P(a confirmed attendee comes at all) | 0.82 | S1 (paid, 500+: 18% no-show) |
| `walkRatePrior`, P(present, with nothing saved in that slot, enters a session) | 0.25 | Derived from S2: reach 0.75 × ~6 sessions over ~13 slots ≈ 0.33 attendance per present person-slot, minus the share that comes from saved sessions. **Derived assumption** |
| `boothRatePrior`, stand scans per arrival per day | 3.5 | S7 (26 stands per show) × A1 (0.4 scanned) ÷ an assumed 3-day show. **Assumption** |

On the stand-in, the learned `walkRate` was **0.259 at 60% savers and 0.267 at 12% savers**: nearly invariant to how many people save. The plan's walk-in ratio is not; it grows roughly fivefold when savers drop to 12%. That invariance is why the simulator now uses `walkRate`.

## Added in P2–P3

- A7: save probability of a shown organic session card = 0.06 × r̂ (first three cards only).
- A8: share of app users who open Your day before doors = 0.25; A9: share who keep its suggestions = 0.35.
- A10: a received evening digest brings back a person who was not coming the next day with probability 0.02 / 0.05 / 0.10. Until 2026-10-22 this was 0.06 / 0.33 / 0.55, S10's whole clinic no-show reduction; the audit (`docs/behavior/STEERING_AUDIT.md` W4) found that 3–10× too high for conference day 2, where staying away is mostly a decision, organizers already send a day-2 email, and nudge-unit reminders average +1.4 points (DellaVigna & Linos 2022). **Assumption.**
- A11: a session push is followed like a steered card, at the adoption sweep's value. S12 supports a near-term effect on opening the app, not on walking into a room: **assumption**.
- A14 (same-day refinement): `soonMinutes` 90 and `soonFloor` 0.3 shape the time pull (S21, S22). The shape is from the literature; the numbers are ours.
- A12 (P4 simulator): a boosted stand rates 30% of its scanned leads 4 stars, once an hour, which is what seeds its lookalikes. **Assumption.**
- A13 (P4): `boostExposure` = 0.05: the share of the people a boosted stand suits who ever get a steered card for it over the event, with organizer goals on (0.08 with none). **Fitted on the P4 runs themselves**, so the "can reach" estimate it sizes is calibrated in-sample.
- Each simulator seed now gets its own event id, so the holdout (a hash of event and person) is drawn afresh per replication.
