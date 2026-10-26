# Behaviour library

The research library behind the `evenclo-behavior` agent. It holds nine topics,
each in its own file, and each file lists at least ten research papers and ten
books with the finding, how solid it is, and what it means for evenclo.
Compiled 2026-10-22.

| File | Topic |
|---|---|
| `01_CROWD_DYNAMICS.md` | How crowds move: density, flow, bottlenecks, queues, disasters |
| `02_CONSUMER_BEHAVIOUR.md` | How people choose, pay and remember |
| `03_RECOMMENDERS.md` | Recommendation engines: filtering, ranking, bias, bandits, explanations |
| `04_AD_ENGINES.md` | Ad auctions, budgets and pacing, click prediction, measuring lift |
| `05_INCENTIVES.md` | Consumer incentives: loyalty, progress, money, fines, crowding out |
| `06_RECIPROCITY.md` | The drive to return a favour, and how it fails |
| `07_LOSS_AVERSION.md` | Prospect theory, framing, defaults, endowment, scarcity |
| `08_REWARD_MOTIVATION.md` | Dopamine, reinforcement, intrinsic motivation, gamification |
| `09_EVENT_CROWD_PSYCHOLOGY.md` | Social identity in crowds, herding, social proof, collective joy |
| `HUNT_PASS_RESEARCH.md` | Game passes (battle passes) and goal pursuit: when people finish, where rewards go, applied to hunts |

Evidence labels:
- **[meta]** a meta-analysis or a replication across many labs or countries
- **[field]** a randomised field experiment with real people doing real things
- **[study]** a peer-reviewed lab study, model or observational dataset
- **[theory]** a formal model or a conceptual paper
- **[book]** a book; the label says nothing about how solid it is, the note does
- **[contested]** later work failed to replicate it or shrank it a lot

Every entry was written from the published record without re-reading the paper
on 2026-10-22. Before a figure goes into anything an outsider reads, open the
source and check the number.

---

## Rules that cut across every topic

**Most behavioural effects are small, and published ones are inflated.**
DellaVigna & Linos, "RCTs to scale: comprehensive evidence from two nudge units"
(*Econometrica* 90(1), 2022): 126 trials run by government nudge units moved
take-up by about 1.4 percentage points on average, against about 8.7 in the
academic papers on the same kind of nudge; most of the gap is publication bias.
[meta] Mertens et al. (*PNAS* 2022) reported a mean nudge effect of d = 0.43;
Maier et al. (*PNAS* 2022, letter) found no evidence of an effect after
correcting that same set for publication bias. [meta, contested]
→ Plan for a few points of lift, not tens. Size every holdout for that.

**Experts cannot predict which nudge will work.** Milkman et al., "Megastudies
improve the impact of applied behavioural science" (*Nature* 600, 2021): 54
interventions to raise gym visits, tested on 61,000 members at once. Scientists
and lay people alike ranked them no better than chance. [field]
→ Ship two or three versions against a holdout instead of arguing about one.

**Dark patterns work in the short run and are now regulated.** Mathur et al.,
"Dark patterns at scale: findings from a crawl of 11K shopping websites"
(*CSCW* 2019) found fake countdowns, fake low-stock and fake activity messages on
about 11% of shopping sites. [study] The EU Digital Services Act (Art. 25) and
consumer-protection authorities now act against them.
→ evenclo's steering rules already forbid invented scarcity, countdowns and
counts (see `docs/STEERING_PLAN.md` §1). Every recommendation from this library
has to fit inside those rules.

**Measure against a holdout, never against before-and-after.** Gordon et al.
(*Marketing Science* 2019) showed observational ad-lift methods at Facebook
missing the randomised answer by large and unpredictable margins. [field]
See `04_AD_ENGINES.md`.
