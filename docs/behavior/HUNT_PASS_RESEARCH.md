# Game passes and the hunt: when people finish, and where rewards go

Compiled 2026-10-24 to refine treasure hunts (`docs/STEERING_V2_PLAN.md` §5).
Evidence labels are the library's (`README.md`). The rule from the README still
holds: open the source before a number goes in front of an outsider.

## 1. What the battle pass literature actually has

**There is no published, peer-reviewed study of battle pass completion or
drop-off by tier.** Studios hold that telemetry and do not publish it. Every
"40–60% of players finish" figure found online is from blogs with no method,
and the same text is mirrored across several sites in different languages.
Do not cite them.

What does exist:

- **Fredriksson Friman & Zätterlund (2023), "The Dark Patterns of Battle
  Passes"**, Umeå master's thesis. [study, qualitative] They walked through 19
  passes and ran player workshops. Findings that matter here:
  - The desirable rewards sit **late** in the track and the early and middle
    tiers are **filler**. In 15 of 19 passes, only 3–8 of 50–100 tiers held
    something the authors judged "truly attractive". For example, 93 of
    Destiny 2's 149 rewards were filler currency.
  - Almost every pass shows a countdown on the main menu and sells skips. Some
    sell bundles of levels.
  - Players accept a pass when it is **completable in a reasonable time
    without paying**. They call it predatory when skips are needed to finish,
    and they named sunk cost and FOMO as the reasons they kept going.
- **Petrovskaya & Zendle (2020)**, Dota 2 battle pass, mixed methods. [study]
  The pass was not associated with a significant change in engagement, but
  spending rose. Only the abstract was readable; the full text was not
  retrieved.
- **Joseph (2021), "Battle pass capitalism"**, *Journal of Consumer Culture*.
  [theory] It reads the pass as a free/paid two-track ladder, using Apex
  Legends.
- **Design convention** (Game Developer, "Let's Talk Battle Passes"; Fortnite
  and PUBG Mobile season write-ups). [book-grade: practitioner, no data]
  - Every level yields something.
  - A headline item is given at **tier 1 the moment you buy**, for example
    Fortnite Season 9's Rox and Sentinel.
  - The **best item is the final tier**. In PUBG Mobile it is rank 100, with a
    second showpiece around rank 50.
  - Dailies are tuned so that doing them all guarantees about one level a day.
  - Post-completion bonus styles extend the pass past the last tier, for
    example Ragnarok's six looks.
- **Steam ending achievements**, public data. [study, weak] In one sample of
  19 games, a median of about 36% of owners reached the ending. Big games such
  as Elden Ring, The Witcher 3 and Red Dead Redemption 2 come in at about
  23–27%. First-level achievements are usually earned by 70–80% of owners, so
  the biggest losses come early. Length barely predicts completion: r = −0.24
  across 100 games.

So the battle pass is a **packaging of well-studied effects**. The evidence
for those effects lives in the goal-pursuit and loyalty-programme literature
below, which has field data.

## 2. When people quit and when they finish

1. **Drop-off is at the start, and right after a reward.** Kivetz, Urminsky &
   Zheng (2006), *JMR* 43. [field] The paper has two datasets: about 10,000
   coffee purchases, and a music-rating site.
   - Inter-purchase time fell 20% from the first stamp to the last.
   - People who abandoned their cards ("defectors") never accelerated at all.
   - On the music site, quitting was most likely **just after a reward was
     earned**, when the next one was furthest away: 17% of all quits.
   - Quitting kept falling as the reward got closer: 8.7% of quits came with 1
     of 51 ratings done, and 0.2% with 50 of 51.
   - Earning a reward caused a slowdown on the next card, "post-reward
     resetting".
2. **Halfway is the soft spot.** Bonezzi, Brendl & De Angelis (2011), *Psych.
   Science* 22(5). [study] Motivation is U-shaped: high near the start and
   near the end, lowest in the middle. Early on people measure from where they
   started; late they measure from the goal; in the middle both feel far away.
3. **Show whichever number is smaller.** Koo & Fishbach (2012), *JCR* 39(3),
   the small-area hypothesis. [field] The studies were loyalty cards at a
   coffee shop and a bagel store.
   - Early on, "2 done" motivates more than "8 to go".
   - Near the end, "2 to go" motivates more than "8 done".
   - Showing the larger number slows people down.
4. **A head start raises completion.** Nunes & Drèze (2006), *JCR*, car wash.
   [field] The design was 300 cards, each needing 8 washes.
   - Completion was 34% for a 10-stamp card with 2 stamps already on it,
     against 19% for a blank 8-stamp card.
   - The effect needs a reason for the head start, even a thin one.
5. **Success breeds the next attempt, if it was hard.** Drèze & Nunes (2011),
   *JMR* 48(2), frequent-flier data. [field] Finishing once raises effort on
   the next goal. A lab study found this only when the goal was challenging.
6. **Short windows get finished; long ones get put off.** Shu & Gneezy (2010),
   *JMR*. [field] Bakery gift certificates valid for about two weeks were
   redeemed by more than 30%; certificates valid for about two months by under
   10%. The figures come from secondary coverage; check them in the paper.
7. **Markers help only when distance is unclear.** Amir & Ariely (2008),
   *JEP:LMC*. [study] Discrete progress markers help when people can't tell
   how far they have to go. When distance is already obvious, markers cause
   "resting on laurels" and performance drops.

## 3. Where rewards go

- **Spread out and equal beats one big reward.** Anderson, Huttenlocher,
  Kleinberg & Leskovec (2013), "Steering user behavior with badges", WWW.
  [study: model fitted to Stack Overflow data]
  - Activity on the targeted action rises as a badge threshold approaches and
    falls back once the badge is earned.
  - For a single badge, the best threshold is an interior optimum set
    "surprisingly high". Too high, and few survive to reach it.
  - For two badges, total yield is highest when they are **evenly spaced and
    of equal value**, and better than combining them into one large badge.
    The later badge also pulls on the stretch before the earlier one.
- **An uncertain reward pulls harder during the work.** Shen, Fishbach & Hsee
  (2015), *JCR* 41(5). [field and lab]
  - People worked harder for "50% chance of $2, else $1" than for a sure $2.
  - In a running club, an uncertain reward got about 14 laps, against about
    7.5 for a known one.
  - This holds only while people focus on the process, not the outcome.
- **One big prize, or many?** The contest literature splits on the aim.
  [study and theory]
  - Winner-take-all maximises total effort from the strong (Sheremeta 2009;
    Cason, Masters & Sheremeta 2020).
  - Multiple prizes win when the aim is **participation** or effort costs are
    convex (Moldovanu & Sela 2001; Azmat & Möller). An event wants
    participation.
  - Lotteries weighted by performance are a middle ground.
- **Gamification effects are small.** Sailer & Homner (2020), *Ed. Psych.
  Review*. [meta] The meta-analysis found g = 0.25 on behaviour, and the
  effect was less stable in rigorous studies. Plan for small lifts (see the
  README's DellaVigna & Linos rule).

## 4. What this means for the hunt

How it works now (`hunt.js`, `hunt-load.js`, `HuntScreen.js`):

- Up to 12 strictly ordered tasks, with only the next one shown.
- "Step 4 of 10" and "3 of 10 steps done".
- One reward, at the end: `reward_points` or the event default, plus a capped
  first-N prize race.
- No head start yet (audit I11).
- The stand-in simulation had 13–20% of hunters finishing six tasks.

Proposals, cheapest first. Each one is a test, not a claim. **Built
2026-10-24 (migration 108), by user decision:** H3 as points per step plus a
halfway prize every hunter can claim (not a split of the finishing points),
and H5 (goals spread from the halfway step on). The rest are not built.

| # | Change | Why | Size |
|---|---|---|---|
| H1 | **Small-area wording.** Below halfway, show what is done ("3 steps done"). From halfway on, show what is left ("2 steps to go"). Drop "Step 4 of 10" | Koo & Fishbach 2012 [field] | App copy only |
| H2 | **Endowed first step.** Make the door scan step 1, already ticked, with its reason shown ("You checked in") | Nunes & Drèze 2006 [field]; this is audit I11 | Default task on hunt create |
| H3 | **A midpoint reward.** Split the points into two equal halves, paid at the step nearest halfway and at the finish. The prize stays at the finish | Bonezzi 2011 (the middle sag); Anderson 2013 (equal and evenly spaced); battle passes' second showpiece | `BONUS`-style SQL in `leaderboard.js` plus one line on the screen |
| H4 | **Shorter default, shorter window.** Default 6 tasks and a one-day window; keep the 12-task maximum | Kivetz 2006 (early drop-off), Shu & Gneezy 2010 (short windows), Steam data (length matters little, early loss matters most); the simulation's finish rate | Editor defaults |
| H5 | **Steered steps in the back half.** Have the planner prefer positions past halfway for swapped-in goal steps, where people stop least | Kivetz 2006: quitting falls steeply near the goal | Position cost in `hunt-plan.js`; trades against reach, so simulate first |
| H6 | **Something after the finish.** On finishing, offer the next hunt, or a "bonus round" of one or two extra stands for a small fixed reward, so the post-reward slowdown lands on something | Kivetz 2006 post-reward resetting; Drèze & Nunes 2011; battle-pass prestige styles | Organizer links a follow-on hunt |
| H7 | **Several prizes, or a draw among finishers, instead of a first-N race.** For example, every finisher enters a draw, or there are prize tiers | Contest theory: multiple prizes serve participation; it also removes the unequal race the planner creates | **Needs a user decision**: the race was chosen knowingly (plan §5.3) |
| H8 | **A disclosed uncertain midpoint bonus** ("20–50 points"), drawn honestly per person | Shen et al. 2015 [field] | **Needs a user decision**: the library's "never build the slot machine" rule is close. Disclosed odds with no near-miss is defensible but borderline |

Keep, because battle passes show the cost of the alternative:

- **No filler.** Every step is a real stand, session or meeting. Filler is the
  main thing players resent.
- **No sold skips, no countdown clock.** Show the hunt's end time as a fact,
  never as a ticking clock (steering §1 already bans countdowns).
- **Finishable by everyone on the day without paying.** This is the
  "reasonable completion time" players asked for, and it already holds.

**How to test.** Each change gets a per-hunter coin with completion as the
outcome, the shape audit I11 proposes. At about 200 hunters per event, only
effects of about 20 points are visible, so pool results across events. The
on-screen changes (H1, H3) can also be read per step: plot quits by step
index, and the midpoint dip should flatten.

## Sources

- Fredriksson Friman & Zätterlund 2023 — https://www.diva-portal.org/smash/get/diva2:1776593/FULLTEXT01.pdf
- Petrovskaya & Zendle 2020 — https://www.researchgate.net/publication/345185169
- Joseph 2021 — https://journals.sagepub.com/doi/full/10.1177/1469540521993930
- Game Developer, Let's Talk Battle Passes — https://www.gamedeveloper.com/game-platforms/let-s-talk-battle-passes-part-1
- Kivetz, Urminsky & Zheng 2006 — https://business.columbia.edu/sites/default/files-efs/pubfiles/1200/goalgradient.pdf
- Bonezzi, Brendl & De Angelis 2011 — https://www.kellogg.northwestern.edu/faculty/research/detail/2011/stuck-in-the-middle-the-psychophysics-of-goal-pursuit
- Koo & Fishbach 2012 — https://ideas.repec.org/a/oup/jconrs/doi10.1086-663827.html
- Nunes & Drèze 2006 — https://knowledge.wharton.upenn.edu/podcast/knowledge-at-wharton-podcast/the-lowdown-on-customer-loyalty-programs-which-are-the-most-effective-and-why/
- Drèze & Nunes 2011 — https://scinapse.io/papers/2312454631
- Shu & Gneezy 2010 — https://online225.psych.wisc.edu/wp-content/uploads/225-Master/225-UnitPages/Unit-01/Berman_ScientificAmerican_2016.pdf (secondary)
- Amir & Ariely 2008 — https://scholars.duke.edu/publication/810355
- Anderson et al. 2013 — https://archives.iw3c2.org/www2013/proceedings/p95.pdf
- Shen, Fishbach & Hsee 2015 — https://ideas.repec.org/a/oup/jconrs/doi10.1086-679418.html
- Sheremeta 2009 — https://mpra.ub.uni-muenchen.de/52101 ; Azmat & Möller — https://econ-papers.upf.edu/papers/1072.pdf
- Sailer & Homner 2020 — https://opus.bibliothek.uni-augsburg.de/opus4/files/109056/109056.pdf
- Steam completion data — https://www.twoaveragegamers.com/game-completion-rates/ ; https://www.galaxus.fr/en/page/hardly-anyone-finishes-games-so-why-are-they-so-long-37002
