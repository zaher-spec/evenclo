# 1. Crowd dynamics: how crowds move

Labels are explained in `README.md`.

## What the field agrees on

- A crowd's flow rises with density up to a point, then falls. Past that point
  more people means fewer get through (the fundamental diagram).
- Bottlenecks decide everything: a door, a stair, a badge desk. Widening the
  narrowest point is worth more than anything upstream.
- Most people walk in small groups, and groups slow a corridor down.
- Disasters come from density, not panic. At very high density people are
  pushed by forces nobody chooses (crowd turbulence).
- A small informed minority can guide a crowd without anyone announcing it.

## Research papers

- **Helbing & Molnár (1995).** "Social force model for pedestrian dynamics."
  *Physical Review E* 51(5). [theory] Each pedestrian is pushed toward a goal and
  away from walls and other people. Reproduces lanes in counter-flow and
  oscillating flow at doors. The base model of most crowd simulators.
- **Helbing, Farkas & Vicsek (2000).** "Simulating dynamical features of escape
  panic." *Nature* 407. [theory] When people push to leave faster, a door's
  outflow drops ("faster is slower"), and a column placed just before an exit
  can raise outflow.
- **Helbing, Johansson & Al-Abideen (2007).** "Dynamics of crowd disasters: an
  empirical study." *Physical Review E* 75. [study] Video of the 2006 Hajj
  Jamarat disaster: smooth flow turned to stop-and-go waves, then to turbulence,
  minutes before the crush. The warning signs are visible on camera.
- **Johansson, Helbing, Al-Abideen & Al-Bosta (2008).** "From crowd dynamics to
  crowd safety: a video-based analysis." *Advances in Complex Systems* 11(4).
  [study] Proposes "crowd pressure" (density × variance of speed) as the early
  warning measure, read automatically from video.
- **Moussaïd, Helbing & Theraulaz (2011).** "How simple rules determine
  pedestrian behavior and crowd disasters." *PNAS* 108(17). [study] Two rules,
  steer toward the clearest line of sight and keep a time gap to whoever is
  ahead, reproduce real walking data and the onset of turbulence.
- **Moussaïd, Perozo, Garnier, Helbing & Theraulaz (2010).** "The walking
  behaviour of pedestrian social groups and its impact on crowd dynamics." *PLoS
  ONE* 5(4). [study] Up to about 70% of pedestrians in a commercial street walk
  in groups. Groups walk abreast, bend into a V as density rises, and lower the
  flow of the whole corridor.
- **Seyfried, Steffen, Klingsch & Boltes (2005).** "The fundamental diagram of
  pedestrian movement revisited." *Journal of Statistical Mechanics.* [study]
  Measured speed against density in controlled single-file experiments; speed
  falls with density along a curve that does not depend much on culture.
- **Kretz, Grünebohm & Schreckenberg (2006).** "Experimental study of pedestrian
  flow through a bottleneck." *Journal of Statistical Mechanics.* [study] Flow
  through a bottleneck grows roughly linearly with its width; there are no
  "lanes" that jump in steps.
- **Hughes (2002).** "A continuum theory for the flow of pedestrians."
  *Transportation Research Part B* 36. [theory] Treats a dense crowd as a fluid
  that minimises travel time while avoiding density. Useful for whole-venue
  flows rather than individuals.
- **Dyer, Johansson, Helbing, Couzin & Krause (2009).** "Leadership, consensus
  decision making and collective motion in humans." *Phil. Trans. R. Soc. B*
  364. [study] People told not to talk followed a few who had a target; about 5%
  informed individuals were enough to guide a large group, and the share needed
  fell as the group grew.
- **Couzin, Krause, Franks & Levin (2005).** "Effective leadership and
  decision-making in animal groups on the move." *Nature* 433. [theory] The
  model behind Dyer: a small informed minority steers a group with no signalling
  and no recognised leader.
- **Milgram, Bickman & Berkowitz (1969).** "Note on the drawing power of crowds
  of different size." *JPSP* 13(2). [field] One person staring up at a window
  made 42% of passers-by look up and 4% stop; fifteen people made 86% look up
  and 40% stop. A visible crowd attracts a crowd.
- **Larson (1987).** "Perspectives on queues: social justice and the psychology
  of queueing." *Operations Research* 35(6). [theory] People judge a queue by
  fairness (first in, first out) as much as by wait; a queue jump costs more
  goodwill than minutes.

## Books

- **Fruin, *Pedestrian Planning and Design* (1971).** [book] Levels of service
  (A to F) by space per person, still the language of venue design.
- **Still, *Introduction to Crowd Science* (CRC, 2014).** [book] The standard
  practitioner text: design, information, management (the DIM-ICE model), with
  flow rates and densities to plan by.
- **Still, *Applied Crowd Science* (CRC, 2021).** [book] Worked examples and
  risk analysis for real events; the companion to the first.
- **Sports Grounds Safety Authority, *Guide to Safety at Sports Grounds* ("Green
  Guide"), 6th ed. (2018).** [book] Statutory UK guidance. Its design egress rates
  (about 82 people per metre of width per minute on the level, lower on stairs)
  are what most venue capacity sums use.
- **Events Industry Forum, *The Purple Guide to Health, Safety and Welfare at
  Music and Other Events* (online, updated).** [book] UK event-safety guidance,
  including crowd management plans and stewarding ratios.
- **Pushkarev & Zupan, *Urban Space for Pedestrians* (MIT Press, 1975).** [book]
  Measured walkway capacities and the comfort of different densities.
- **Whyte, *The Social Life of Small Urban Spaces* (1980).** [book] Time-lapse
  film of plazas: people sit where others are, and gather at the busiest edges,
  not in open space.
- **Gehl, *Life Between Buildings* (1971; English 1987).** [book] What makes
  people stay in a space: places to sit, things to watch, edges.
- **Ball, *Critical Mass: How One Thing Leads to Another* (2004).** [book] A
  science writer's survey of crowd and traffic physics; a good first read.
- **Sumpter, *Collective Animal Behavior* (Princeton, 2010).** [book] Positive
  feedback, quorum thresholds and leadership in groups, with the maths.
- **Schreckenberg & Sharma (eds), *Pedestrian and Evacuation Dynamics*
  (Springer, 2002).** [book] The first volume of the PED conference series,
  where most of the empirical work above was presented.

## For evenclo

- Steering a session fills a room, which makes its door and corridor a
  bottleneck. A room "under target" can still have a door that cannot take the
  arrivals in the minutes before it starts. Stagger nudges in time, not only in
  number.
- The visible queue at a stand is itself an attractor (Milgram), which is why
  showing a real wait only with a round clock matters: a number that looks like
  a crowd draws a crowd.
- The 5% leadership result means a few well-placed people (staff, speakers,
  marked high-value people) move flows more than broadcast messages do.
- Wayfinding and the venue package carry corridor widths; door-flow sums from
  the Green Guide can sit beside the room forecast.
