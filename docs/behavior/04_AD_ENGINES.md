# 4. Ad engines: auctions, budgets, prediction, measurement

Labels are explained in `README.md`.

## What the field agrees on

- Sponsored slots are sold by auction; the price is set by the next bidder and
  the order by bid × predicted response.
- Budgets have to be spent across time and across advertisers. Spending
  greedily runs out early and is beaten by pacing.
- Click prediction must be calibrated, not just well-ordered, because the
  auction multiplies it by money.
- Ad effects are tiny next to the noise. Only randomised holdouts measure them,
  and observational methods are often wrong by a lot.
- Targeting that feels intrusive backfires; giving people control helps.

## Research papers

- **Edelman, Ostrovsky & Schwarz (2007).** "Internet advertising and the
  generalized second-price auction: selling billions of dollars worth of
  keywords." *AER* 97(1). [theory] GSP is not truthful, but its stable outcome
  matches the VCG one.
- **Varian (2007).** "Position auctions." *International Journal of Industrial
  Organization* 25(6). [theory] Same result from a different angle, with
  Google's data.
- **Myerson (1981).** "Optimal auction design." *Mathematics of Operations
  Research* 6(1). [theory] Reserve prices and the revenue-maximising auction.
- **Mehta, Saberi, Vazirani & Vazirani (2007).** "AdWords and generalized online
  matching." *JACM* 54(5). [theory] Weight bids by ψ(spent fraction) = 1 − e^(x−1)
  to get 1 − 1/e of the best offline revenue. Used in steering's
  `boostPriority`.
- **Balseiro, Besbes & Weintraub (2015).** "Repeated auctions with budgets in
  ad exchanges: approximations and design." *Management Science* 61(4). [theory]
  Budget-constrained bidders shade bids by a multiplier; the fluid model
  predicts the market.
- **Balseiro & Gur (2019).** "Learning in repeated auctions with budgets: regret
  minimization and equilibrium." *Management Science* 65(9). [theory] A simple
  adaptive pacing rule (adjust a multiplier from spend versus target) is close
  to optimal. Same shape as steering's PI pacer.
- **Conitzer, Kroer, Sodomka & Stier-Moses (2022).** "Multiplicative pacing
  equilibria in auction markets." *Operations Research* 70(2). [theory] Pacing
  multipliers reach an equilibrium; what Facebook-style pacing converges to.
- **McMahan et al. (2013).** "Ad click prediction: a view from the trenches."
  *KDD.* [study] Google's production lessons: online learning (FTRL), sparse
  features, calibration checks.
- **He et al. (2014).** "Practical lessons from predicting clicks on ads at
  Facebook." *ADKDD.* [study] Trees for features plus logistic regression; data
  freshness matters more than model choice.
- **Bottou et al. (2013).** "Counterfactual reasoning and learning systems: the
  example of computational advertising." *JMLR* 14. [study] Estimate what a
  different policy would have done from logs with known randomisation.
- **Lewis & Rao (2015).** "The unfavorable economics of measuring the returns to
  advertising." *QJE* 130(4). [field] Across 25 large experiments, ad effects
  were so small next to sales noise that even million-person tests could barely
  tell a profitable campaign from a waste.
- **Johnson, Lewis & Nubbemeyer (2017).** "Ghost ads: improving the economics of
  measuring online ad effectiveness." *JMR* 54(6). [field] Log the ad the
  control person would have seen; compare only those. Steering's shadow
  impressions follow this.
- **Gordon, Zettelmeyer, Bhargava & Chapsky (2019).** "A comparison of
  approaches to advertising measurement: evidence from big field experiments at
  Facebook." *Marketing Science* 38(2). [field] Matching and regression on
  observational data often overstated lift, sometimes several-fold.
- **Blake, Nosko & Tadelis (2015).** "Consumer heterogeneity and paid search
  effectiveness: a large-scale field experiment." *Econometrica* 83(1). [field]
  eBay switched off brand-keyword ads and lost almost nothing; paid search
  helped only people who did not already know eBay. Ads mostly reach people who
  would have come anyway.
- **Goldfarb & Tucker (2011).** "Online display advertising: targeting and
  obtrusiveness." *Marketing Science* 30(3). [field] Targeted ads and
  eye-catching ads each worked; together they lowered purchase intent, worst
  for privacy-sensitive products.
- **Tucker (2014).** "Social networks, personalized advertising, and privacy
  controls." *JMR* 51(5). [field] After users got more privacy control, clicks
  on personalised ads roughly doubled.
- **Lambrecht & Tucker (2013).** "When does retargeting work? Information
  specificity in online advertising." *JMR* 50(5). [field] Showing the exact
  product someone looked at did worse than a generic ad, unless they had
  already narrowed their choice.

### Measurement (added 2026-10-22, steering audit; citations checked on the web)

- **Blake & Coey (2014).** "Why marketplace experimentation is harder than it
  seems: the role of test-control interference." *Proceedings of the 15th ACM
  Conference on Economics and Computation (EC '14)*, 567–582. [study] An eBay
  email experiment: test and control users bid in the same auctions, so the
  treatment moved sales between arms instead of creating them; ignoring that
  overstated the effect by about a factor of two (as reported by later work,
  e.g. Holtz & Aral, arXiv 2004.12162). → A room has a fixed number of seats:
  a treated attendee who takes one can push a holdout attendee out, and the
  holdout lift then overstates steering. (dblp.org/pid/147/5864)
- **Deng, Lu & Litz (2017).** "Trustworthy analysis of online A/B tests:
  pitfalls, challenges and solutions." *WSDM '17*, 641–649,
  doi:10.1145/3018661.3018677. [study] When the unit analysed is not the unit
  randomised (page views from users randomised as users), treating the rows as
  independent underestimates the variance. → Steering's per-card experiments
  log a row per feed refresh while the coin is per person, item and day; the
  analysis must be on the randomised unit, clustered by person.
- **Boruvka, Almirall, Witkiewitz & Murphy (2018).** "Assessing time-varying
  causal effect moderation in mobile health." *JASA* 113(523), 1112–1121,
  doi:10.1080/01621459.2017.1305274. [study] The analysis method for
  micro-randomised trials (weighted, centred least squares with standard errors
  robust to repeated measures on the same person). → How steering's `vip` and
  `bonus` coins should be read. (arXiv 1601.00237)
- **Hudgens & Halloran (2008).** "Toward causal inference with interference."
  *JASA* 103(482), 832–842, doi:10.1198/016214508000000292. [theory] When
  people in a group affect each other, randomise groups first (then people
  within them) to separate direct from spillover effects. → Randomise the
  holdout by delegation (`group_leader_id`), not by person.
- **Newcombe (1998).** "Interval estimation for the difference between
  independent proportions: comparison of eleven methods." *Statistics in
  Medicine* 17, 873–890. [study] The hybrid score interval (method 10) keeps
  its coverage at small n, where the normal (Wald) interval does not. → The
  interval steering's report uses; it assumes independent units.

## Books

- **Krishna, *Auction Theory* (2nd ed., 2009).** [book]
- **Milgrom, *Putting Auction Theory to Work* (Cambridge, 2004).** [book]
- **Roughgarden, *Twenty Lectures on Algorithmic Game Theory* (Cambridge,
  2016).** [book]
- **Nisan, Roughgarden, Tardos & Vazirani (eds), *Algorithmic Game Theory*
  (Cambridge, 2007).** [book] Chapter 28 covers sponsored search.
- **Roth, *Who Gets What and Why* (2015).** [book] Market design: thickness,
  congestion, safety. The NYC school match that steering's caps borrow from.
- **Evans & Schmalensee, *Matchmakers: The New Economics of Multisided
  Platforms* (2016).** [book] An event is a two-sided market of attendees and
  exhibitors.
- **Shapiro & Varian, *Information Rules* (1998).** [book] Pricing and
  versioning information goods.
- **Imbens & Rubin, *Causal Inference for Statistics, Social, and Biomedical
  Sciences* (Cambridge, 2015).** [book] The potential-outcomes basis of every
  holdout.
- **Wu, *The Attention Merchants* (2016).** [book] History of selling attention,
  and the revolts it caused.
- **Hwang, *Subprime Attention Crisis* (2020).** [book] The case that
  programmatic ad value is overstated.
- **Zuboff, *The Age of Surveillance Capitalism* (2019).** [book] The critique an
  organiser's attendees may already believe.
- **Binet & Field, *The Long and the Short of It* (IPA, 2013).** [book] From the
  IPA effectiveness database: brand building and short-term activation do
  different jobs.
- **Ogilvy, *Ogilvy on Advertising* (1983)** and **Hopkins, *Scientific
  Advertising* (1923).** [book] Test everything; the origin of direct-response
  measurement.

## For evenclo

- A paid boost is an ad slot inside a recommender. Mehta's ψ and Balseiro's
  pacing are already in the design; the open risk is measurement, not pricing.
- Lewis & Rao and Blake et al. predict what steering's P4 report found: per-boost
  lift is unreadable at one event, and boosts mostly reach people who would
  have visited anyway. Sell reach ("Can reach"), not visits, and say so.
- Goldfarb & Tucker: a featured card that is also very targeted can feel
  creepy. The `labelPaid` switch and the relevance fence both reduce that.
