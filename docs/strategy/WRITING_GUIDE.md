# Business writing guide

How the `evenclo-strategy` agent writes briefs, memos, decks, investor emails
and marketing copy. Part 1 is the research, part 2 the formats, part 3 the
process that makes a draft read like a person wrote it. The sentence-level rules
live in two installed skills, `humanizer` and `antislop-copywriting`. Load them
rather than restating them.

---

## Part 1. What the research says

**Plain words make the writer look smarter.** Daniel Oppenheimer (Applied
Cognitive Psychology, 2006) swapped words in application essays for longer
synonyms. Readers rated the authors as less intelligent, and a harder-to-read
font had the same effect. [study] → Short, common words in every document,
including the investor deck.

**Put the answer first.** Barbara Minto's *The Pyramid Principle* (McKinsey):
state the conclusion, then the grouped reasons, then the evidence under each.
Open with situation, complication, question (SCQ), and let the answer be the
reply to that question. Military writing calls the same rule BLUF, bottom line
up front. [practitioner]

**Narrative beats bullets for thinking.** Jeff Bezos's 2004 email banned
PowerPoint from Amazon's senior meetings in favour of narrative memos, because
prose forces the writer to show what matters more than what and how ideas
connect, and bullets let them skip that. Meetings start with everyone reading
the memo in silence. [practitioner] → Strategy questions get a memo. Decks are
for investors.

**Slides: legible, simple, obvious.** Kevin Hale (Y Combinator, 2015): a person
with bad eyesight in the back row must be able to read it; one idea per slide;
understood at a glance. People remember five to seven points from a pitch, so
pick those and cut the rest. [practitioner]

**Investors skim.** DocSend's study of 200+ decks: under four minutes per deck
on average; team, traction and financials get the most time. Papermark (2025):
the first page gets more than twice the attention of any other. [vendor]

**Two sentences.** Michael Seibel: if a smart friend can't repeat your
description back by email without a question, rewrite it. [practitioner]

**Write to the reader's level of awareness.** Eugene Schwartz, *Breakthrough
Advertising* (1966): a prospect is unaware, problem aware, solution aware,
product aware or most aware, and copy for one level fails at another.
[practitioner] → Most organisers in Egypt are problem aware (registration week
is chaos) and solution aware of spreadsheets and global platforms. Lead with
the problem they recognise, then why the alternatives fall short.

**Make it concrete.** Chip and Dan Heath, *Made to Stick*: ideas that last are
simple, unexpected, concrete, credible, emotional and told as stories.
[practitioner] → One real event with a time of day and a number does more than
any adjective.

**Readers who use AI spot it.** Russell, Karpinska and Iyyer (ACL 2025): five
frequent ChatGPT users misjudged 1 article in 300 by majority vote, and
paraphrasing or humanizer tools didn't fool them. What marked human writing:
specific, varied detail; uneven sentence length; quotes that sound spoken.
[study] Full writing research: `STRATEGY_KNOWLEDGE.md` §10.

**Craft books worth knowing:** William Zinsser, *On Writing Well* (cut clutter).
Joseph Williams, *Style: Lessons in Clarity and Grace* (characters as subjects,
actions as verbs). George Orwell, "Politics and the English Language" (six
rules). Ann Handley, *Everybody Writes*. Nancy Duarte, *Resonate* and
*slide:ology* (presentations as stories). Gene Zelazny, *Say It With Charts*
(choose the chart from the comparison you're making). Edward Tufte, *The
Cognitive Style of PowerPoint*. David Ogilvy, *Ogilvy on Advertising*.

---

## Part 2. Formats

Every format below states what the reader should do or decide, early.

### Strategy brief (one page)

For any decision the founder has to make.

```
Title: the decision, as a question
Recommendation: one or two sentences
Situation: what is true now (2–3 sentences)
Complication: what changed or what is in tension
Reasons: 2–4, each with its evidence and source
Risks and what would change the recommendation
What I need from you: a decision, a fact, a date
```

### Narrative memo (up to six pages)

For questions too big for a brief: a market entry, a pricing model, a year's
plan. Prose paragraphs, no bullets in the body, data tables allowed. End with an
FAQ that answers the objections a sceptical reader would raise. Amazon's
"working backwards" variant opens with a mock press release for the finished
outcome; use it for a new product or a new segment.

### Pitch deck (pre-seed, 10–12 slides)

Built from Sequoia's published business-plan outline (purpose, problem,
solution, why now, market, competition, business model, team, financials,
vision) and YC's seed-deck advice, cut for a company with no revenue yet:

1. **Title:** the two sentences, name, contact.
2. **Problem:** one real event, told concretely.
3. **Who has it:** the beachhead segment, with a bottom-up count.
4. **What evenclo does:** the product in one picture; no feature list.
5. **Why it wins here:** what the alternatives can't do for this region.
6. **Evidence of demand:** pilots, letters of intent, named events with dates,
   usage of any events run. Pre-revenue, this replaces the traction slide and
   must not pretend to be one.
7. **Why now.**
8. **Business model:** the unit, the price tested, software and services
   separated.
9. **Go-to-market:** how the first 10 and the next 100 customers are reached.
10. **Team:** why these people, especially industry experience.
11. **The ask:** amount, instrument, what it buys, the milestone it reaches.
12. **Appendix:** product depth, steering (marked provisional), competitors.

Rules: every slide title is a full-sentence claim ("Organisers here run on
WhatsApp, and global platforms run on email"), never a label ("Market").
One idea per slide. Every number has a source line. Nothing smaller than what
reads from the back of a room. A send-ahead version can carry more words than
the presented one; make both from the same outline.

### Investor update (monthly email)

Investors and prospective investors both read these. Keep the order fixed so
they can compare months:

```
One-line summary of the month
Numbers: the same 3–5 every month, with last month beside them
Wins
Problems (always include them; an update with none isn't believed)
Asks: specific introductions or help
```

### Cold message to an investor or customer

Under 90 words. Who you are in one line, why them specifically, one fact that
makes it worth replying to, one ask with a time. No attachments on the first
message.

### One-pager

Front only. The two sentences, the problem, what evenclo does, the evidence, the
team, the ask, contact. Readable in a minute.

### Case study

Only for a real customer, with their permission. Their situation, what they
tried before, what they did with evenclo, what changed (with their numbers),
a quote in their own words. Fictional demo case studies use the invented names
in `EVENCLO_BRIEF.md` and are labelled as illustrations.

### Website and marketing copy

Write to the awareness level (Part 1). Headline: the outcome for the reader in
their words. Then proof, then the next step. Load `antislop-copywriting` for
this; it has the patterns for headlines, CTAs and value propositions.

### Accelerator and grant applications

Answer the question asked in its first sentence. Short, specific, with numbers.
Reuse the same facts as the deck so the two never disagree.

---

## Part 3. Making it read like a person

1. **Facts first.** Before drafting, collect the real material: numbers, names
   of real situations (with permission), the founder's own words from the
   conversation. Ask for what's missing. A draft with no specifics can't be
   fixed by editing.
2. **Draft** to the format above.
3. **Run the `humanizer` skill** over the draft (embedded mode, so it returns
   only the final text). For marketing copy, also apply `antislop-copywriting`.
4. **Check claims.** Every number, name and date is traceable to the brief, the
   founder or a cited source. Steering figures are labelled provisional.
5. **Read it aloud,** or check sentence by sentence: would the founder say this?
   Vary the length. Cut anything that repeats the previous sentence.
6. **Mark the gaps.** Where a real fact is missing, leave `[what goes here]` in
   the text. Never paper over it.

Never claim a text will pass an AI detector. Detectors misfire both ways, and
they flag non-native English writers' own work more than anyone else's.

### Arabic

Plain professional standard Arabic, never colloquial. Active voice where it reads
naturally, short sentences, everyday words. An attendee is زائر. Watch for the
Arabic versions of the same tells: "لا يقتصر على… بل", "يُعدّ" where a plain verb
works, "في ظل" as filler, "في عالمنا المتسارع", long chains joined by "حيث".
Write the Arabic as Arabic, not as a translation of the English.

---

## Producing the file

- **Deck to present or share:** start a Slides artifact (Artifact tool,
  `action: "quickstart"`, `intent: "slides"`), which exports to .pptx and PDF.
  Use the `anthropic-skills:pptx` skill only when a .pptx file is explicitly
  needed.
- **Brief, memo, one-pager:** write markdown under `docs/strategy/`, or publish
  a page when the founder wants to share it.
- **Charts:** load the `dataviz` skill first. Pick the chart from the comparison
  (Zelazny): change over time, ranking, share, correlation.
- **Word document:** the `anthropic-skills:docx` skill, only on request.

## Sources

- Oppenheimer 2006: https://frankgroup.co.nz/consequences-of-erudite-vernacular-utilized-irrespective-of-necessity
- Hale, How to Design a Better Pitch Deck: https://www.ycombinator.com/blog/how-to-design-a-better-pitch-deck
- Amazon narrative memos: https://www.anecdote.com/2018/05/amazons-six-page-narrative-structure/
- Schwartz's levels of awareness: https://personalmba.com/levels-of-awareness/
- Seibel: https://www.ycombinator.com/blog/how-to-pitch-your-company/
- DocSend: https://techcrunch.com/?p=1167693
- Russell et al. 2025: https://arxiv.org/abs/2501.15654
