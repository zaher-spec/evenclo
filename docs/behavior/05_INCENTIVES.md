# 5. Consumer incentives

Labels are explained in `README.md`.

## What the field agrees on

- People speed up as a reward gets closer, and a head start counts as progress.
- Small payments can do worse than none: they turn a social act into a
  transaction, or signal that the task is unpleasant.
- Incentives change behaviour while they run; the effect often stops when they
  stop, and sometimes reverses.
- Non-cash rewards (status, recognition, a thing rather than money) often beat
  cash of the same value.
- How a reward is framed and when it is paid matters as much as its size.

## Research papers

- **Kivetz, Urminsky & Zheng (2006).** "The goal-gradient hypothesis
  resurrected: purchase acceleration, illusionary goal progress, and customer
  retention." *JMR* 43(1). [field] Coffee-card members bought more often as they
  neared the free coffee, and then slowed down after redeeming.
- **Nunes & Drèze (2006).** "The endowed progress effect: how artificial
  advancement increases effort." *JCR* 32(4). [field] A car-wash card needing 10
  stamps with 2 already given was completed by 34% of customers, against 19% for
  a card needing 8 with none given. Same effort, more finishers.
- **Kivetz & Simonson (2002).** "Earning the right to indulge: effort as a
  determinant of customer preferences toward frequency program rewards." *JMR*
  39(2). [study] When people have worked for a reward they prefer a treat over a
  practical item.
- **Drèze & Nunes (2009).** "Feeling superior: the impact of loyalty program
  structure on consumers' perceptions of status." *JCR* 35(6). [study] Status
  tiers feel better when the top tier is small and there are levels beneath it.
- **Gneezy & Rustichini (2000).** "A fine is a price." *Journal of Legal
  Studies* 29(1). [field] Israeli day-care centres that fined late parents saw
  late pickups rise, and they stayed high after the fine was removed.
- **Gneezy & Rustichini (2000).** "Pay enough or don't pay at all." *QJE*
  115(3). [field] Students collecting donations door to door collected less when
  paid a small commission than when paid nothing.
- **Frey & Oberholzer-Gee (1997).** "The cost of price incentives: an empirical
  analysis of motivation crowding-out." *AER* 87(4). [field] Swiss residents'
  acceptance of a nuclear waste site fell by half when compensation was offered.
- **Gneezy, Meier & Rey-Biel (2011).** "When and why incentives (don't) work to
  modify behavior." *Journal of Economic Perspectives* 25(4). [theory] The review
  to start from.
- **Bowles & Polania-Reyes (2012).** "Economic incentives and social preferences:
  substitutes or complements?" *Journal of Economic Literature* 50(2). [meta]
  Across about 50 experiments, incentives more often crowded out social motives
  than crowded them in.
- **Charness & Gneezy (2009).** "Incentives to exercise." *Econometrica* 77(3).
  [field] Paying students to visit the gym eight times roughly doubled their
  visits after the payments ended, among those who were not already regulars.
  Incentives can build a habit.
- **Volpp et al. (2008).** "Financial incentive-based approaches for weight
  loss: a randomized trial." *JAMA* 300(22). [field] Daily lotteries and deposit
  contracts produced much more weight loss than control while they ran; much of
  it came back after.
- **Halpern et al. (2015).** "Randomized trial of four financial-incentive
  programs for smoking cessation." *NEJM* 372. [field] Few people accepted a
  deposit (lose your own money) scheme, but those who did quit more; across
  everyone offered, plain rewards worked better.
- **Milkman, Minson & Volpp (2014).** "Holding the Hunger Games hostage at the
  gym: an evaluation of temptation bundling." *Management Science* 60(2).
  [field] Audiobooks only available at the gym raised visits; the effect faded
  after a few weeks.
- **Ashraf, Bandiera & Jack (2014).** "No margin, no mission? A field experiment
  on incentives for public service delivery." *Journal of Public Economics* 120.
  [field] Zambian hairdressers selling condoms sold more for a public star chart
  than for a commission.
- **Kerr (1975).** "On the folly of rewarding A, while hoping for B." *Academy of
  Management Journal* 18(4). [theory] People do what is rewarded, not what is
  hoped for. Every points table is a statement of what is wanted.
- **Kamenica (2012).** "Behavioral economics and psychology of incentives."
  *Annual Review of Economics* 4. [theory] Review of when incentives backfire.

## Books

- **Gneezy & List, *The Why Axis* (2013).** [book] Field experiments on
  incentives, by two who ran many of them.
- **Gneezy, *Mixed Signals: How Incentives Really Work* (Yale, 2023).** [book]
  An incentive sends a message; make sure it is the one you meant.
- **Kohn, *Punished by Rewards* (1993).** [book] The strongest case against
  incentive schemes.
- **Thaler & Sunstein, *Nudge: The Final Edition* (2021).** [book]
- **Milkman, *How to Change* (2021).** [book] Fresh starts, temptation bundling,
  commitment; from the megastudy author.
- **Halpern, *Inside the Nudge Unit* (2015).** [book] What a government team
  learned running trials at scale.
- **Sunstein, *Sludge* (MIT Press, 2021).** [book] The opposite of a nudge:
  friction that stops people doing what they want.
- **Fogg, *Tiny Habits* (2019).** [book] Behaviour needs motivation, ability and a
  prompt at the same moment.
- **Zichermann & Cunningham, *Gamification by Design* (O'Reilly, 2011).** [book]
  Points, badges, levels and leaderboards as a practitioner builds them.
- **Laffont & Martimort, *The Theory of Incentives: The Principal-Agent Model*
  (Princeton, 2002).** [book] The formal economics.
- **Levitt & Dubner, *Freakonomics* (2005).** [book] Popular introduction; the
  day-care fine story is here.
- **Wilkinson & Klaes, *An Introduction to Behavioral Economics* (3rd ed.,
  2017).** [book] Textbook covering incentives, time preference and social
  preferences.

## For evenclo

- Treasure hunts and visit counts are goal-gradient machines. Starting a hunt
  with one step already done (endowed progress) is cheap and well evidenced;
  it is honest if the first step is something the person really did (the door
  check-in).
- Personal bonus points are a small payment for something people might do for
  its own sake. Crowding out is the risk at a scientific congress; less so at a
  trade show. The default `bonusRate: 0` is the right one.
- Leaderboards and star charts are status rewards, which beat cash in Ashraf's
  study. Small top tiers feel better (Drèze & Nunes).
- Expect the effect to stop when the points stop. That is fine for a two-day
  event and is why steering claims lift for the event only.
