# User-experience map, by person

Written 2026-11-17. Companion to `BACKEND_MAP.md`. Same honesty rule: **Read** = I read the page or
code; **Inferred** = taken from `docs/ARCHITECTURE.md` or route names, not walked. Nothing here was run in a
browser, so the friction points are predictions from code, not observed sessions. Verify the top three with a real screen recording.

Six kinds of person touch the product. One journey each, then the cross-cutting gaps.

---

## 1. Organiser (tenant owner/admin): set up an event  — Read

```
Sign up/in (password + TOTP for owner/admin; SSO optional)
  ► dashboard.html: list of events
  ► create-event.html: 4 steps  Basics ► Design ► Team ► Done
  ► admin.html#overview: "Setup checklist", 5 items
       1 event details   2 publish landing page   3 form & ticket types
       4 first registration   5 invite team
  ► then ~50 sidebar items (shell.js SURFACES), 5 of them in groups, the rest flat
```

What the person feels
- **Good:** a linear creation wizard, and a checklist that hides itself when finished. Sidebar search exists, with deep links to a
  specific setting.
- **The checklist stops at "receive a registration".** It never asks the things that decide whether money and mail work:
  - a payment provider connected and a ticket with a price,
  - a sender address/domain verified, so the confirmation email arrives,
  - the email template reviewed in the event's language,
  - WhatsApp, if the event relies on it.
  Item 3 is ticked as soon as one *attendee type* exists, which is not "tickets configured".
- **Item 5 sends the user to `dashboard.html`**, away from the event they were configuring.
- **Navigation overload.** Around 50 items for one event. Engagement alone is 8 (Leaderboard, Rewards, Activity queues,
  Steering, Trivia, Treasure hunts, Competitions, Photo hub), plus Matchmaking, Meetings, Chat. A first-time organiser
  meets all of it at once. Real-estate and Meta Ads show to events that will never use them.
- **Three editors for what feels like "my event's public face":** Page editor, Form builder, Email editor (the last lives inside
  `admin.html`, not in the sidebar's own page). The user has to learn which one owns which words.

Fix, smallest first: add 3 checklist items (payment + priced ticket, sender verified, test email received); hide whole groups until the
organiser enables them ("What will your event include?" at creation, which is also the place to pick career fair / conference / expo);
point item 5 at the event's Team page.

## 2. Attendee: register and attend — Read (web) / Inferred (app)

```
Invitation email / link / social share / site
  ► <slug>.evenclo.com landing page (section-rendered)
  ► /register  (iframe form; single page or multi-step with progress bar)
       pick type ► fill fields (conditional logic) ► [delegation: add colleagues] ► submit
  ├ free  ► thank-you (message or "pass" card + share buttons) ► ticket email (QR)
  ├ needs approval ► "received" email ► later "approved" email
  └ paid  ► gateway redirect ► /payment/return (polls) ► thank-you + share + group upsell
  ► confirmation email: QR + agenda link ► (day-of) badge/QR at the door
  ► optional app: email + 6-digit code, or tap the ticket link
       app: For You feed, agenda, meetings, map, trivia, hunts, points
```

What the person feels
- **Errors come late.** Proof-domain ("use your university email"), capacity-full, and price-changed all arrive after the form is
  filled. The first two are known from the chosen type before they type a field.
- **Group of 20:** one bad address rejects the whole booking.
- **Payment return waits on a webhook.** If the gateway is slow they stare at a spinner with no order number and no "we'll email you".
- **Abandoned and failed payments:** the draft is marked finished once they reach the gateway, so a failed card gets no reminder.
- **Ticket delivery is email only on the first touch.** A missed email (spam, typo) leaves them with no way back
  other than the sign-in code, and that code is also an email.
- **The app is a second thing to install and sign into.** Inferred: it is optional, but the best features (meetings, steering,
  hunts) live there. A web "my ticket" page that offers the same entry points would catch people who never install.
- Arabic is first class (`.ar` defaults, RTL); keep the "no English fallback" rule when adding the fixes above.

## 3. Door staff (check-in) — Read (page) / Inferred (scanning)

```
checkin.html or the staff app ► scan QR / search name ► valid? already in? wrong type? ► badge prints (QZ Tray or print agent)
offline: /checkin/sync batches scans when the connection returns
```
- Pain points to check on a real device: the printer is a separate install (QZ Tray, certificates, `print-agent`); unpaid/pending
  and "already checked in" need a clear, loud, different screen; a queue of 200 people needs the result in under a second.
- Fix: a pre-event "door test" button (print a sample badge, scan a sample QR) in the check-in page.

## 4. Exhibitor — Inferred (route names + ARCHITECTURE)

```
public /exhibit page ► choose package ► pay or await approval ► magic link / password / OTP
  ► portal: requirements & deadlines ► booth/products ► staff accounts ► lead capture (scan badges) ► leads export
```
- Friction candidates: many requirements with reminder emails (good) but no single "what is left" screen; booth selection happens
  across the booth Designer, packages and the floor plan; sign-in mode is an organiser setting, so the exhibitor's experience differs per event
  (password vs OTP), which support will have to explain.

## 5. Speaker, submitter, reviewer — Inferred

- **Speaker:** link-only, read-only sessions, change requests. Good for trust, but a "request change" with no visible status is a
  wait-and-email loop; show state (requested, seen, applied).
- **Submitter:** file abstract ► pay fee (optional) ► status ► decision. **Reviewer:** blinded queue ► score. These are the longest-lived
  journeys (weeks); the common failures are "did my upload work?" and "what stage is my paper in?", so a timeline on the submitter portal
  pays for itself.

## 6. Evenclo staff (employee) — Inferred

`/admin/api`: tenants, events, audit, beacon fleet, copy desk. Low volume; leave alone.

---

## Cross-cutting UX problems (ranked)

1. **No money-readiness check.** The most expensive silent failure is "event is live, payment/email not set up". Checklist additions above.
2. **Feature overload for the organiser.** Progressive disclosure by event type.
3. **Late validation for attendees** (proof, capacity, price). Surface early.
4. **Three recovery gaps:** failed payment, missed ticket email, slow webhook screen.
5. **Seven different "sign-in" experiences** (organiser password+TOTP+SSO, attendee code, exhibitor password/OTP, speaker link,
   submitter, reviewer, app). Each is justified, but support must know all seven. A single "Where do I sign in?" page per event
   that routes by role would remove the most common "I can't log in" question. Inferred, check support tickets.
6. **Email is the only channel for the critical moments** (ticket, approval, code). `sendRawEmail` failing is logged, not shown to anyone.

## Status after the fix pass (2026-11-17)

| Finding | Now |
|---|---|
| Checklist stops at "first registration" | Asks for a payment method when a paid ticket is on sale; sits above the numbers; team link fixed (it opened the marketing site) |
| Navigation overload | 25 top-level rows to 15 by grouping; nothing hidden |
| Late validation (proof, capacity) | Type cards show Full / N left / the email domains; email checked as typed |
| Price changed mid-checkout | Was already inline (map was wrong) |
| Group: one bad address rejects all | Each row checked as typed; a server refusal reopens the names with them kept |
| Failed payment, no reminder | Draft kept until paid; reminders resume after a failure, none during a live hold |
| Failed payment, can't retry | Was a 500 for the same email; now reused |
| Slow webhook screen | Was already bounded at 60 s; now says it is safe to close and gives the order reference |
| Email failures invisible | Overview banner lists them, one-click resend |
| Sender verification | Not applicable: one platform sender, no per-tenant domain |

Not done: progressive disclosure by event type (needs a stored setting and a decision on what each type
includes), the door test, the exhibitor "what is left" screen, speaker request status, the submitter timeline,
and the one sign-in page. Those are product decisions or need device testing.

## Suggested next step

Record one organiser and one attendee screen-walkthrough on the staging site (`*.dev.evenclo.com`), follow this map, and note
where *you* hesitate. Then pick: checklist additions (a day), organiser progressive disclosure (a week), attendee early validation
(a few days). I have not tested any of this in a browser.
