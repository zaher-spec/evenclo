# Follow-ups: asking and selling after registration

Registration is phase one. After it, an organizer asks more (a survey, an RSVP,
a dietary question), or sells more (a workshop, the gala dinner, a ticket for a
colleague). This spec covers sending either one by email, WhatsApp or the app,
to exactly the people it is meant for.

Decisions taken with the user, 2026-11-04:

- Sales after registration cover both **add-ons for yourself** and **tickets for
  a guest** (the guest becomes a registrant under you, the way a delegation does).
- An add-on can **gate sessions**: scanning into a gated session refuses a person
  who has not bought an add-on that unlocks it.
- Surveys in the app are **mandatory** (the app is unusable until answered) or
  **voluntary** (pops up once; "Later" leaves it in the list with a badge).
- An audience can be picked by **registration-form answers**, by **answers to
  earlier surveys**, **by hand**, or by **importing a list**, on top of the
  filters that exist today.

## P1: one audience, three channels

`audience.js` is the only place an audience becomes SQL. It is pure (no pool),
so it is tested without a database. Today email (`email-templates.js`) and
WhatsApp (`whatsapp.js#campaignAudienceWhere`) each build their own, with
different key names; both now call `audienceWhere()`, and the app channel uses it too.

Keys (all optional, all ANDed):

| key | meaning |
|---|---|
| `statuses` / legacy `status` | registrant status. WhatsApp still defaults to "not cancelled", email keeps its old default |
| `attendee_type_ids` / legacy `type` | attendee types |
| `checked_in` `'1'`/`'0'` | event check-in |
| `session_id` | checked into that session |
| `only_unanswered` | has not answered the survey being sent (needs the send's survey) |
| `answers: [{field_id, values}]` | registration-form answer is one of `values`. Multi-answer fields store a JSON array string; any overlap matches |
| `survey_answers: [{question_id, values}]` | answer to an earlier survey is one of `values` |
| `registrant_ids` | hand-picked or imported. Capped at 20,000 |

**Anonymous surveys can never be an audience filter.** Their responses store no
`registrant_id`, and the join is on `registrant_id` only, so an anonymous answer
matches nobody. A send also refuses a `survey_answers` filter on an anonymous
survey's question with a 400, so the organizer learns why the count is zero.

Import: `POST /dashboard/api/events/:eventId/audience/import` takes pasted text
or a CSV body, pulls every email and phone out of it, matches them against this
event's registrants, and returns `{ registrant_ids, matched, unmatched }`. Nothing
is stored; the ids go into the send's `audience`.

## P2: the app as a channel

`outreach` holds one row per person a survey or offer was sent to, on any channel.
It is what makes "sent to you" exist; before it, the app showed every open survey
to everyone.

- `surveys.mandatory boolean`. A mandatory survey cannot be dismissed (the server
  refuses), and the app's root shows it full-screen over everything until it is
  answered or closes.
- A send with `in_app: true` writes `outreach` rows for the audience (reusing
  `audienceWhere`) and pushes through `push.js#pushToParty`.
- `GET /api/prompts` returns what this attendee should see now: mandatory first,
  then voluntary ones not yet shown. `POST /api/prompts/:id/seen` and `/dismiss`.
- Answering a survey or buying from an offer closes its row (`done_at`).

## P3: add-ons and guest tickets

- `tickets.kind`: `'registration'` (today's tickets) or `'addon'`. Add-ons never
  appear on the registration form; they are sold only to someone already
  registered and confirmed.
- `ticket_sessions (ticket_id, session_id)`: what an add-on unlocks. A session
  with any row there is gated. `routes/program.js` session check-in answers
  `{ blocked: true, needs_addon: [...] }` for a person without a paid one.
- `offers`: title, message and a list of tickets (add-ons and/or registration
  tickets for guests). `offers.restricted` makes them buyable only by people the
  offer was sent to (an `outreach` row).
- `/offer/:id?t=` is a standalone renderer, `?embed=1` for the page editor and
  the app, like `/register`. Its checkout (`POST /api/offers/:id/checkout`)
  reuses `priceSelection`, the ticket lock and the payment providers, and creates
  an order with `orders.kind = 'addon'` on the **existing** registrant. A guest
  ticket line creates the guest as a registrant with `group_leader_id` set.
- `settlePaidOrder` must not touch the buyer's registration for an `addon` order:
  its `status='confirmed'` update covers `group_leader_id = $1`, and on an add-on
  order that would bring back a cancelled delegate. Guest registrants made by the
  order are confirmed by `order_id` instead.

## P4: the attendee record

Answers from every survey that is not anonymous, and paid add-ons, appear on the
attendee profile, in the attendee export and on the check-in scan result. They
are read with a join each time, not copied.

## Out of scope

Recurring sends, an offer that expires per person, refunding a single add-on line
(refunds stay per order), and selling add-ons at the door (door sale stays registration only).
