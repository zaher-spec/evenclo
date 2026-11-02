# evenclo investor video: sequence, script, visuals, flow

Written 2026-11-02, revised the same day after studying the reference playlist.
Length 2:30: a 2:00 platform film, then 0:30 on steering. Audience: investors.
Style chosen: "Organiser's week", a drawn 2D story with real evenclo screens set
into it.

## 1. What the reference films taught us

The playlist (117 films, all by one agency, What a Story) was sampled: 14 films
downloaded, cut into frames every 3 seconds and read alongside their transcripts.
Sampled: FCS1 hotel software, Zeliq, Sogage, Gataca, Viable (isometric and the
reaction film), Truein, Meko, Marlo for Alcon, Stadium, Kandi, the agency's own
"Why we rebuild product UIs", plus a hotel teaser and a live-action piece.

Worth taking:

- Marlo (Alcon) is the best of the set. It uses a light background and lots of
  air. Real people stand in real places. One line of type holds for three
  seconds ("14 days. One simple goal."). The UI is cropped to the single thing
  being done.
- Gataca and Stadium follow one character from the first frame to the last. The
  problem is a concrete thing on screen ("99 steps to onboard"), and the same
  frame later shows the fix ("1 step").
- The agency's own advice: rebuild or simplify the real interface for the video
  so the eye goes to one interaction and the noise drops away. For us that means
  real evenclo renderers with fixture data, cropped and dimmed around the one
  action, never a mock UI.
- Meko explains an invisible system (agents sharing memory) as a diagram that
  builds up, which is the right model for steering.

What to stay away from, because it is the template and it reads as generated
(scored against `docs/anti-ai/TELLS.md`):

- A dark purple background with glowing cards floating in space (FCS1, Meko).
  That is D1 and D6, and evenclo's own purple makes it worse.
- Round stock-photo faces orbiting the logo (FCS1, Truein, Stadium): D9.
- The "We've got more..." wall of module names in pills, and logos circling an
  "API" bubble: a feature dump and D10.
- "Trusted by 500+ customers" with five stars: D16, and for us C17.
- Generic flat corporate characters with small heads and long limbs in a
  placeless office: D18, nothing that only this product could show.
- Narration made of stock lines: "meet X", "enter X", "supercharge",
  "streamline", "say goodbye to juggling", "what else?" (C1, C5, C13).
- Library music, and a generated voice left at its default settings. A flat,
  evenly paced read is the strongest audio tell, so the voiceover is directed
  scene by scene (section 2).

## 2. Look, sound and rules

Picture

- Flat 2D drawing in one line weight, on the same off-white paper as the LinkedIn
  carousel, so the brand stays consistent. Drawn in code (Remotion, in
  `D:\dev\evenclo-linkedin`).
- Colour has one job each. Ink lines are near-black. Purple `#624185` is evenclo:
  the list, the logo, the product frame. Orange `#FFA345` means "this is where
  attention goes": a highlighted card, a nudge, a goal pin. The problem scenes
  use only ink and a muted grey-blue. No gradients, no glow, no drop shadows
  beyond one flat offset.
- The places are drawn, but specific: a hotel ballroom with a patterned carpet,
  roll-up banners with Arabic and English, a tea glass on the desk, lanyards, a
  badge printer on a folding table. The film should look as if it could only
  have been made for this region.
- Laila, the organiser, is one consistent character with clothes and a face
  drawn for her, not a library figure. She opens the film and closes it.
- Product screens are real evenclo renderers with fixture data, shown in a drawn
  laptop or phone, cropped to the one action, with the rest dimmed. They are
  shown in the local language, right to left.
- Motion follows the story. The camera moves to follow a person or a record.
  Nothing bobs, floats, pulses or bursts into particles, and type never flies in
  letter by letter.
- On-screen type holds three to seven words, sits once per scene, and stays long
  enough to read. The typeface is the one the carousel uses.

Sound

- English voiceover, generated (founder's decision, 2026-11-02). Generated
  voices give themselves away through flat, even pacing, so the script is fed in
  one scene at a time with the pauses written in. Pick one of the expressive
  voices (Google Cloud Text-to-Speech Chirp 3 HD on the existing GCP project, or
  ElevenLabs), use a warm, low, unhurried read, and re-generate any line that
  stresses the wrong word. Laila's problem scene is read slower and the product
  scenes a little quicker.
- Music: one quiet, warm bed with an actual instrument (oud or piano would both
  suit), commissioned or licensed. Avoid the upbeat stock "corporate" track.
- Real room sounds take the place of whooshes: a venue murmur, a badge printer
  feeding a card, a scanner beep, a phone buzzing on a desk. The buzzing stops
  when evenclo arrives.

Rules for claims (from `docs/strategy/EVENCLO_BRIEF.md` and `evenclo-linkedin/CLAIMS.md`)

- No customers, logos, testimonials, ratings or results. Any number on a drawn
  screen belongs to the invented event.
- Invented names only: Meridian Summit, Laila, Omar Haddad.
- "Local language" and "local currency" throughout. The demo data uses one
  currency, and nothing is presented as one country's price.
- The apps are never described as running on one platform only.
- Steering is explained as a mechanism, with no figures and no claim of lift.
- The film never says a feature is unfinished, unreleased or partly built. Where a
  screen isn't ready to capture, the scene is drawn instead, in the film's own
  style (founder's instruction, 2026-11-02).

## 3. Flow at a glance

| Time | Part | What the viewer takes away |
|---|---|---|
| 0:00 to 0:25 | The idea | Events run on half a dozen disconnected tools; evenclo is one list of people with every tool on top of it |
| 0:25 to 1:05 | Easy to run | The site, the form, the campaign and the rest are quick to set up yourself |
| 1:05 to 1:35 | Everyone in one place | Exhibitors, speakers, staff and vendors work from the same list |
| 1:35 to 2:00 | Made for the region | Local language, local currency, WhatsApp, offline use, regional pricing |
| 2:00 to 2:30 | Steering | Why event floors are uneven, and how evenclo moves people across them |

Pace: slow and quiet in the problem, quicker through the product, slow again for
steering.

## 4. Platform film (0:00 to 2:00)

### Part 1: the idea (0:00 to 0:25)

S1. The desk, three days out (0:00 to 0:08)
- Picture: Laila at her desk late at night, drawn from above. The laptop has six
  windows overlapping: a site builder, a Google Form, a spreadsheet, a payment
  link, a check-in app, and four WhatsApp groups with unread counts climbing. A
  printed agenda has a coffee ring on it. The wall calendar says "Meridian
  Summit" with three days left.
- Sound: phone buzzing on the desk, the hum of a laptop fan.
- On screen: nothing.
- VO: "Three days before her conference, Laila is running it from a site builder,
  a Google Form, a spreadsheet, a payment link, a check-in app and four WhatsApp
  groups."

S2. One person, six versions (0:08 to 0:17)
- Picture: the camera finds "Omar Haddad" in each window. He is "Omar Hadad" in
  one and "O. Haddad" in another. The spreadsheet says paid; the payment link says
  pending. Cut to registration morning: a badge comes off the printer with the
  wrong name, and a queue builds behind him.
- Sound: printer feed, then the murmur of a queue.
- VO: "The same person lives in six places. One of them is wrong, and she finds
  out at the door."

S3. One list (0:17 to 0:25)
- Picture: the six windows slide together and fold into one purple frame. Inside
  it is a single list of names, Omar spelled once. Thin purple lines run out to
  small drawn objects around it: a web page, a form, a ticket, a phone message, a
  badge, a door. The phone stops buzzing.
- On screen: Every tool reads one list.
- VO: "evenclo puts the whole event in one place: one list of people, and every
  tool built on it."

### Part 2: easy to run (0:25 to 1:05)

Real screens inside a drawn laptop or phone. A drawn cursor does the work, and the
camera moves in to the one action and back out.

S4. The landing page (0:25 to 0:37)
- Picture: the page editor. Laila picks a template, clicks the headline and
  types "Meridian Summit 2027", then drags in a speaker photo. She presses
  publish, and a drawn browser bar shows `meridian.evenclo.com`. She switches the
  language, and the whole page turns over to right to left.
- On screen: Edit it like a document.
- VO: "She picks a template, types her own headline, and the site is live at its
  own address. One switch, and the page is in the local language, right to left."

S5. The form and tickets (0:37 to 0:47)
- Picture: the form builder. She drags in "Company", then a question that only
  appears when "Delegate" is chosen, and the preview updates beside it. She
  attaches two ticket types with an early-bird price in local currency. On the
  checkout there are two ways to pay: card, and bank transfer with a receipt
  upload.
- On screen: Card or bank transfer.
- VO: "The registration form works the same way. She adds a question only
  delegates see and attaches the tickets. People pay by card in local currency,
  or by bank transfer, which is still how much of the region pays."

S6. The campaign (0:47 to 0:57)
- Picture: the WhatsApp campaign screen. She picks an approved template, filters
  to "Delegates, not checked in", sets 9:00 venue time and sends. The camera pulls
  back to a drawn row of phones lighting up one after another, the messages in the
  local language.
- On screen: From her own WhatsApp number.
- VO: "Then she reaches people where they actually read: WhatsApp, from her own
  number, to exactly the list she picked, sent at nine o'clock venue time. Email
  works the same way."

S7. Everything after (0:57 to 1:05)
- Picture: about a second each, and every screen keeps a thin line back to the
  list. A badge designer, then a card feeding out of the printer. A phone scanning
  a QR code at a door while the Wi-Fi icon goes grey, and the scan still turns
  green. A floor plan, a live poll, a certificate, a report.
- Sound: printer feed, scanner beep.
- VO: "Badges, a door that keeps scanning when the venue Wi-Fi drops, floor
  plans, live polls, certificates and the report afterwards all read that same
  list."

### Part 3: everyone in one place (1:05 to 1:35)

The list from S3 sits in the centre. Each group below lights its own line to it
while it is on screen.

S8. Exhibitors (1:05 to 1:15)
- Picture: an exhibitor applies in their portal (real screen, phone frame), picks
  a stand package and fills in the stand details. On the day they scan a
  visitor's badge at the stand, and a lead card appears with the visitor's name
  and company.
- On screen: Exhibitors run their own stand.
- VO: "Exhibitors apply, pay for their package and set up their stand in their
  own portal. On the day, every badge they scan becomes a lead."

S9. Speakers (1:15 to 1:22)
- Picture: a speaker opens a link from an email, lands on their own page, adds a
  bio, uploads slides and sees their slot. The slot appears on the public agenda.
- On screen: One link, no password.
- VO: "Speakers get a link to their own page. They add their bio and slides and
  see exactly when they're on."

S10. Staff and vendors (1:22 to 1:35)
- Picture: the staff app. A temporary staff member is set to "Door only" and sees
  just a scanner. The organiser turns the role off, and the next scan is refused
  on the spot. Then a vendor at a booth sells from a product catalogue, and a
  drawn line carries the payment into the vendor's own account.
- On screen: Each person sees their own job.
- VO: "Door staff get the door and nothing else, and you can switch them off
  mid-shift. Vendors sell from a catalogue at their booth, and the money goes
  into their own account."

### Part 4: made for the region (1:35 to 2:00)

S11. The region (1:35 to 2:00)
- Picture: a fine-line map of the Middle East and Africa with a dot on Cairo. Four
  small drawn scenes rise from the map in turn:
  1. A badge with an Arabic name above a Latin one, both printed correctly.
  2. A bank-transfer receipt that becomes a confirmed ticket.
  3. The row of phones from S6.
  4. A door with the Wi-Fi icon greyed out, still letting people in.
  Then Laila again, back at her desk, now with one window open and the phone
  quiet.
- On screen: Built in Cairo. Priced for the region.
- VO: "evenclo was built in Cairo for the Middle East and Africa. It works in the
  local language and currency, takes bank transfers, sends on WhatsApp and keeps
  the door open without a signal. It's priced for event budgets in the region."

## 5. Steering (2:00 to 2:30)

Everything is drawn on one top-down map of the venue, with attendees as small ink
dots. There are no dashboard or backend screens.

S12. Why: the uneven floor (2:00 to 2:09)
- Picture: an entrance, Hall A, Hall B at the back, and a session room. Dots
  stream in and bunch around the entrance and one large stand, which is drawn
  bigger and busier than the rest. In Hall B the exhibitors stand at empty stands.
  In the session room a speaker talks to half-empty rows while the big stand next
  door holds meetings. The day marker turns to Day 2, and the dots thin out
  everywhere.
- Sound: crowd murmur concentrated on one side of the stereo field, then fading.
- On screen: Busy for two hours. Empty for two days.
- VO: "Every organiser knows this floor. Everyone crowds one famous stand, the
  back hall waits, a good session plays to half a room, and day two goes quiet."

S13. How: goals, a personal feed, a limit (2:09 to 2:22)
- Picture:
  1. Three orange pins drop onto the map, the organiser's goals: "Fill this
     session", "Visitors to Hall B", "Hold day two".
  2. The camera moves into one dot until it is a person holding a phone. The
     phone shows a "For you" feed of four cards picked for this person's
     interests. One of them has an orange edge: a Hall B stand that also matches
     what they came for. A notification arrives: "A session on supply chains
     starts in 15 minutes. Seats free."
  3. The camera pulls back. A thin stream of dots leaves the crowd for Hall B and
     the session room. The session room fills up to a dashed capacity line, and
     the next dots are sent somewhere else.
- On screen: Only what suits the visitor. Never past capacity.
- VO: "With steering, the organiser sets goals. Each visitor's feed stays about
  them, but a small share points to what the event needs, only where it suits
  them, and never past a room's capacity."

S14. Measured, and paid for (2:22 to 2:27)
- Picture: the map splits in two. On the left are the dots that were steered, in
  colour. On the right is a group nobody steered, in grey. A Hall B exhibitor taps
  "Boost" on their package card, and their stand's orange edge appears in a few
  more feeds.
- On screen: A group nobody steers shows what changed.
- VO: "A group nobody steers shows what changed. Exhibitors buy extra reach in
  their package."

S15. End (2:27 to 2:30)
- Picture: the dots spread evenly across the whole floor, and the map folds back
  into the evenclo logo on paper.
- On screen: evenclo / evenclo.com
- VO: "evenclo."

## 6. Production notes

- Build: a new composition in `D:\dev\evenclo-linkedin` at 1920 × 1080 and 30
  fps. One component per scene, with all copy in a single data file like
  `slides.ts`.
- Screens: `npm run shots` covers the page, form, badge and floor plan. Still
  needed: page editor, form builder, WhatsApp campaign, exhibitor portal, speaker
  page, staff app and vendor catalogue. These come either as fixture renders or as
  screen recordings of the local demo event with the local language switched on.
- Captured (2026-11-02), at 2x, from the local summit copy into
  `D:\dev\evenclo-linkedin\public\captures\`: `site`, `page-editor`, `form-editor`,
  `attendees`, `exhibitor-portal` (phone and wide) and `speaker` (phone). The
  registration form, its side panel and the pass thank-you can be captured from
  `/register` the same way.
- Drawn rather than captured: the WhatsApp campaign (S6), the staff app's
  door-only role (S10) and the vendor's payment line (S10). They are drawn in the
  film's style, with nothing on screen saying why.
- Generate the VO first, one file per scene, and cut the picture to it. The narration is about 300 words
  for the first two minutes and about 70 for steering, at an unhurried pace.
- Burn in subtitles, because investors often watch on mute.
- Before release, have the `anti-ai` agent score the finished cut, picture and
  sound, against `docs/anti-ai/TELLS.md`.

## 7. Decisions (founder, 2026-11-02)

1. Narration is in English, and the product appears on screen in the local language.
2. The voiceover is generated, directed scene by scene (section 2). Voice: ElevenLabs
   "George" (`JBFqnCBsd6RMkjVDRZzb`), eleven_multilingual_v2. Files are in
   `D:\dev\evenclo-linkedin\out\vo\S1.mp3` to `S15.mp3`, made by `scripts/vo.mjs`.
   First takes run 1:41 for S1 to S11 and 0:27 for S12 to S15.
3. "Priced for the region" stays in S11, with no figure.
4. "Vendors" means booth sellers with a catalogue paid into their own account.
5. The end card has no round and no contact, just the logo and `evenclo.com`.
