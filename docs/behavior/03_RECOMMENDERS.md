# 3. Recommendation engines

Labels are explained in `README.md`.

## What the field agrees on

- Two stages: generate a few hundred candidates cheaply, then rank them with a
  richer model. evenclo's organic recommenders are the first stage; steering
  re-orders within them.
- Logged clicks are biased by position and by what the system chose to show.
  Learning from them without correcting for that teaches the system its own
  past choices.
- Accuracy on held-out ratings is a poor guide to whether people find a list
  useful. Diversity, novelty and explanations matter.
- Events are always cold-start: every session is a new item with no history, so
  content and context features carry the weight.

## Research papers

- **Resnick, Iacovou, Suchak, Bergstrom & Riedl (1994).** "GroupLens: an open
  architecture for collaborative filtering of netnews." *CSCW.* [study] The
  first user-based collaborative filter.
- **Sarwar, Karypis, Konstan & Riedl (2001).** "Item-based collaborative
  filtering recommendation algorithms." *WWW.* [study] Item-to-item similarity
  is more stable and cheaper than user-to-user.
- **Linden, Smith & York (2003).** "Amazon.com recommendations: item-to-item
  collaborative filtering." *IEEE Internet Computing* 7(1). [study] The
  production version of item-based filtering.
- **Koren, Bell & Volinsky (2009).** "Matrix factorization techniques for
  recommender systems." *IEEE Computer* 42(8). [study] Latent factors with
  biases and time, from the Netflix Prize.
- **Hu, Koren & Volinsky (2008).** "Collaborative filtering for implicit feedback
  datasets." *ICDM.* [study] Clicks and visits are confidence, not ratings; not
  clicking is weak evidence of dislike.
- **Rendle, Freudenthaler, Gantner & Schmidt-Thieme (2009).** "BPR: Bayesian
  personalized ranking from implicit feedback." *UAI.* [study] Train on pairs
  (shown-and-taken beats shown-and-ignored) rather than predicting a score.
- **Covington, Adams & Sargin (2016).** "Deep neural networks for YouTube
  recommendations." *RecSys.* [study] The two-stage design at scale; predicts
  watch time rather than clicks, and feeds item age so fresh items are not
  buried.
- **Gomez-Uribe & Hunt (2015).** "The Netflix recommender system: algorithms,
  business value, and innovation." *ACM TMIS* 6(4). [study] Most hours streamed
  started from a recommendation; the company valued the system by retention, not
  by clicks.
- **Li, Chu, Langford & Schapire (2010).** "A contextual-bandit approach to
  personalized news article recommendation." *WWW.* [field] LinUCB on Yahoo's
  front page: explore and exploit at once; it beat a context-free bandit on
  clicks, and the paper shows how to evaluate offline from logged random traffic.
- **Craswell, Zoeter, Taylor & Ramsey (2008).** "An experimental comparison of
  click position-bias models." *WSDM.* [study] The cascade model: people scan
  down and stop; the first good result takes the click.
- **Joachims, Swaminathan & Schnabel (2017).** "Unbiased learning-to-rank with
  biased feedback." *WSDM.* [study] Weight each click by the inverse of the
  chance its position was looked at. Needs position randomisation to estimate,
  which is what steering does with `steeredPositions`.
- **Schnabel, Swaminathan, Singh, Chandak & Joachims (2016).** "Recommendations
  as treatments: debiasing learning and evaluation." *ICML.* [study] Treat a
  recommendation as a treatment and correct with propensity scores.
- **McNee, Riedl & Konstan (2006).** "Being accurate is not enough: how accuracy
  metrics have hurt recommender systems." *CHI Extended Abstracts.* [theory]
- **Fleder & Hosanagar (2009).** "Blockbuster culture's next rise or fall: the
  impact of recommender systems on sales diversity." *Management Science* 55(5).
  [study] Common recommenders raise each person's variety and lower the whole
  market's: everyone is pushed to the same hits.
- **Chaney, Stewart & Engelhardt (2018).** "How algorithmic confounding in
  recommendation systems increases homogeneity and decreases utility."
  *RecSys.* [study] Retraining on your own logged output narrows what people see
  and lowers their utility.
- **Steck (2018).** "Calibrated recommendations." *RecSys.* [study] A list
  should reflect a person's mix of interests in proportion, not just their
  strongest one.
- **Herlocker, Konstan & Riedl (2000).** "Explaining collaborative filtering
  recommendations." *CSCW.* [study] Explanations raise acceptance; the simplest
  (how similar people rated it) did best.
- **Tintarev & Masthoff (2007).** "A survey of explanations in recommender
  systems." *ICDE workshops.* [theory] Seven aims of an explanation:
  transparency, scrutability, trust, effectiveness, persuasiveness, efficiency,
  satisfaction. Persuasive ones can hurt trust.
- **Minkov, Charrow, Ledlie, Teller & Jaakkola (2010).** "Collaborative future
  event recommendation." *CIKM.* [study] Recommending events that have not
  happened yet: no ratings exist, so content features do the work.
- **Pizzato, Rej, Chung, Koprinska & Kay (2010).** "RECON: a reciprocal
  recommender for online dating." *RecSys.* [study] When both sides must say
  yes, score by both people's preferences. Applies to people-to-people
  networking and meetings.

## Books

- **Ricci, Rokach & Shapira (eds), *Recommender Systems Handbook* (3rd ed.,
  Springer, 2022).** [book] The reference.
- **Aggarwal, *Recommender Systems: The Textbook* (Springer, 2016).** [book]
- **Jannach, Zanker, Felfernig & Friedrich, *Recommender Systems: An
  Introduction* (Cambridge, 2010).** [book] Includes knowledge-based and
  constraint recommenders, which suit small event catalogues.
- **Falk, *Practical Recommender Systems* (Manning, 2019).** [book] Build-it
  guide with implicit feedback and evaluation.
- **Leskovec, Rajaraman & Ullman, *Mining of Massive Datasets* (3rd ed., 2020),
  ch. 9.** [book] Recommendation and similarity at scale.
- **Manning, Raghavan & Schütze, *Introduction to Information Retrieval*
  (Cambridge, 2008).** [book] Ranking and evaluation metrics.
- **Lattimore & Szepesvári, *Bandit Algorithms* (Cambridge, 2020).** [book]
- **Sutton & Barto, *Reinforcement Learning: An Introduction* (2nd ed., 2018).**
  [book]
- **Kohavi, Tang & Xu, *Trustworthy Online Controlled Experiments* (Cambridge,
  2020).** [book] How to run and read A/B tests without fooling yourself.
- **Anderson, *The Long Tail* (2006).** [book] The optimistic view; read with
  Fleder & Hosanagar.
- **Pariser, *The Filter Bubble* (2011).** [book] The pessimistic view.
- **Kearns & Roth, *The Ethical Algorithm* (Oxford, 2019).** [book] Fairness,
  privacy and feedback loops in algorithms.

## For evenclo

- The organic recommenders already give a reason per item, which is the best
  explanation type in Herlocker's results. Keep reasons factual; a persuasive
  reason that turns out false costs trust (Tintarev & Masthoff).
- Steering trains on its own logs. Without the position randomisation and the
  holdout it would drift into Chaney's feedback loop.
- Popular-room steering and Fleder's result pull the same way. A goal to fill an
  under-attended room is the counterweight; keep it.
- Meeting and connection suggestions are reciprocal: rank by the chance both
  sides accept, not by what the viewer wants.
