# evenclo mobile apps

evenclo ships **two** mobile apps, both Expo / React Native and both built from one codebase for iOS and Android. Neither app lives in this repo:

| App | Repo | Who it is for | Store name |
|---|---|---|---|
| **Attendee app** | `../evenclo-attendee` | The people attending the event, including speakers and authors | evenclo |
| **On-site app** | `../evenclo-mobile` | Organizers, check-in staff, exhibitors, reviewers and judges | evenclo. On-site |

The split follows the people. The attendee app is a consumer app on someone's own phone. It holds one person's ticket, agenda and meetings, and it follows the phone's light/dark setting. The on-site app is a work tool used at the door and on the show floor. It is dark-only so it stays readable under hall glare, and it is built so that nothing at the venue waits on the network.

---

## Philosophy

These principles apply to both apps. Most of them are enforced in code, not just written down.

1. **The web console plans the event and the phone runs it.** Neither app tries to be a full port of the dashboard. A task stays on the laptop for one of two reasons:
   - **The server has no honest path for it** (large print artwork, logo uploads, bank-receipt images). The phone sends the user to the laptop instead of reporting a success that never happened.
   - **A phone would produce a worse result.** Deciding an abstract, notifying 400 authors, composing a WhatsApp campaign, building a seating plan or editing payment credentials all fall here. The screen states the reason. Urgent, unambiguous actions such as pausing a campaign, hiding a photo or moving someone's seat *are* on the phone.

2. **The door never waits on the network.** If a failure would show up in a queue (scanning, admitting, capturing a lead, judging a talk), the app writes it locally first and syncs it later. If the outcome would be dangerous to guess (approvals that send mail, payment settlement, booth allocation), the action is online-only and the screen says so. A queued "approved" that fails at 6pm leaves a person who was told they were in, and isn't.

3. **Never report a success the server did not confirm.** A missing capability is shown as an honest refusal or a handoff, never as a silent no-op. For example, iOS push registers nothing until FCM can actually deliver to it, because a stored token that can never be delivered would fail invisibly for months.

4. **Unsynced state is shown, not hidden.** Held scans, held leads and held judge scores always show a count. The sync chip turns ember the moment the server stops answering.

5. **No second copy of a rule.** The apps render what the server decides and do not recompute it. Examples: perk availability (`blocked`), leaderboard ties, survey aggregates, match reasons and the trivia answer reveal. Code that has to run on the phone (`wayfind.js`, `georef.js`, `locate.js`, the geometry half of `seat-layout.js`) is **vendored byte-identical** from this repo, and `scripts/test-wayfind.mjs` fails if a copy drifts.

6. **The venue's clock, never the phone's.** Every session, meeting and countdown is shown in the event's timezone. Countdowns (trivia, judging) are set by the server and corrected for each device's clock skew, so every phone in the room shows the same second.

7. **Identity is an email, never an event address.** Nobody types `<slug>.evenclo.com`. The sign-in response says which event or events the credential opens, and the app points every later call at that event's subdomain. An unknown address gets the same response as a real one, so sign-in cannot be used to check who is attending, exhibiting or reviewing.

8. **The role decides the app.** In the on-site app, one person's account determines which product they see. An organizer who is also working the door switches layouts without signing out.

9. **Built for the hall.** That means one-handed, portrait only, readable in bright light, interrupted constantly and on bad wifi. Thumb reach and contrast are treated as correctness requirements, not polish.

10. **Arabic is first-class.** RTL is applied through styles rather than `forceRTL`, so switching language takes effect on the next render with no restart. Times, stand codes and seat numbers stay LTR monospace in both languages. Maps never mirror, because a building doesn't. Copy is plain standard Arabic.

---

## The attendee app (`evenclo-attendee`)

### Use cases

- *"Show me my ticket at the door."* The badge opens in one tap from any screen and works with no signal.
- *"What's on now, and what have I saved?"* Home and the agenda, on the venue clock.
- *"Where is Hall B / stand C14 / my seat?"* The floor plan, the venue map with turn-by-turn routing, and the seating plan.
- *"Who should I meet, and can I book them?"* Suggestions with reasons, connections, chat and 1:1 meetings.
- *"Ask the speaker a question."* Live Q&A and polls.
- *"I'm speaking / I submitted an abstract."* The speaker tools and the submission status screen.
- *"Get my certificate."* The certificates screen, including what is still blocking one.
- *Taking part:* trivia, the leaderboard, the points store, the photo wall and activity queues.

### Getting around

- **No tab bar.** A persistent **dock** sits at the bottom of every screen. Its pill opens the **badge**, and dragging it up opens the **launcher**: every destination laid out as nodes on a constellation in three orbits (*your day / the event / you*). A node appears only when there is something behind it. Feature flags come from `GET /api/app/bootstrap` and are *derived* (for example, an agenda node exists because sessions exist).
- **Three swipeable worlds:** Home, Agenda and Explore. They are laid out in reverse order in Arabic.
- **The badge is a modal, not a screen.** It raises screen brightness, keeps the screen awake and tilts with the accelerometer, because it is held up at arm's length for a scanner.

### Sign-in

- Email → 6-digit code. One code unlocks **every** registration on that address, and the event picker doubles as the event switcher.
- The `?t=` links already in attendees' inboxes and WhatsApp open the app signed in (`/attendee/auth/redeem`), through Android App Links on `app.evenclo.com/o` with a custom-scheme fallback.
- A speaker or author who never registered is emailed the right link for their role instead of a code.

### Features

| Area | What it does |
|---|---|
| **Home** | Now/next on the "now-spine", announcements, sponsors and today's meetings. |
| **Agenda / Session** | The programme by day and track. Save and unsave are separate verbs, so a retried tap lands on the intended state. Session detail shows speakers, bios, handouts and the route into Q&A. |
| **Badge** | QR ticket, cached to disk on first view so it works offline. |
| **Explore / Exhibitor** | A native floor plan (halls, booths, pan/zoom) and the exhibitor directory. An exhibitor page has two main actions: **book them** or **walk to them**, which lights their stand on the plan. Shows product catalogues and enquiries (an enquiry becomes the booth's lead). |
| **Venue map (Maps 2.0)** | Full-screen MapLibre map of each level, with routing and positioning run **on the phone** off a cached package. "You are here" comes from scanning sign QRs and from scans that already happen; a particle filter (`locate.js`) does the positioning. Sensor permissions are requested only when the user presses Start. Events without a 2.0 package fall back to the older 081 map. |
| **Seating** | A native plan of the room, showing which chair is yours. |
| **Speakers / Sponsors** | Speaker grid; sponsor wall in tier order, deliberately the quietest screen. |
| **People (networking)** | *Suggested* (ranked, each row shows its reasons) and *Everyone* (server-side search). Connect by tapping or by scanning a badge. Only shown when the organizer turned networking on; respects opt-out. |
| **Connections / Chat** | People you have met. A chat thread exists only after an accepted connection, and that is the entire authorization model. Chat polls every 5s only while the thread is open, and redraws only when the message count changes. |
| **Meetings** | Book 1:1s with attendees or exhibitors, accept/decline, and set availability. |
| **Live Q&A** | Ask, upvote and see answered questions for a session; native, no webview. |
| **Surveys** | Answered natively, with a stable `client_ref` so a retry after a dropped connection is not counted twice. |
| **Trivia** | The organizer pushes a question; the countdown is server-stamped, and the answer is revealed only after you answer or the clock closes. |
| **Leaderboard** | "Where am I", ranked against the whole field. Ties share a place. |
| **Store (earn & swap)** | Spend points on perks. Balance and score are shown separately and labelled. Swaps are not optimistic (first come, first served). Greyed-out states come from the server. |
| **Queues** | Join an activity's line remotely and see your position. An estimate is shown only when one is honest. A push notification tells you when it is your turn. |
| **Photo wall / Compose** | Shoot a photo or video, decorate photos with stickers and post. What uploads is exactly what was drawn, downscaled on the phone. One video player at a time. Visibility is a server-side SQL rule. |
| **Announcements** | The organizer's broadcast feed. Unread state is tracked locally on purpose. |
| **Posters** | The e-poster hall, a browsable wall of accepted posters. |
| **Speaker tools** | *"I am also speaking here"*: my sessions, profile, slide upload, notes to the organizer and how the session went (Q&A, polls, feedback). Uses the app session only, never the `?t=` link. |
| **My submissions** | Has a decision arrived; accept or decline the offered format in one tap; register as presenter. |
| **Certificates** | Each one is either earned or shows why not, with a tap-through to fix it (e.g. an unanswered feedback survey). Opens in the system browser for printing. |
| **Me / Profile** | Profile editing (fields you cannot change are shown, with the reason), language, theme and event switching. |

**Handoffs to the web:** things you browse and come back from open in an origin-locked in-app WebView. Anything that needs the OS opens in the system browser: printing, and **any payment**, which must never run inside an app webview.

**Offline:** a read-through JSON cache (programme, `/me`, surveys, directory) falls back to the last good copy and labels it as stale. It falls back only on a *network* failure. A 401 or 404 is a real answer, so the app shows it instead of serving a stale agenda over "your registration was cancelled."

---

## The on-site app (`evenclo-mobile`)

### Use cases

- *"Admit the right person fast, with no signal."* Scan, check, admit, next.
- *"Is the door moving?"* Pulse and the velocity ribbon, which keep working offline.
- *"Clear what's waiting on me."* Approvals, transfers, booth applications and meetings in one inbox.
- *"Hall B is now open."* Send a broadcast from inside Hall B.
- *"Is my stand working?"* (exhibitor) Capture, rate and qualify leads with no signal; four ROI numbers on top.
- *"Score this talk."* (judge) Offline-first scoring on a shared clock.

### Roles and navigation

The role comes from the account, and the sign-in segment offers **admin · exhibitor · reviewer**. Each role gets three tabs, one floating primary action, and a launcher holding everything else with pending counts. No feature is hidden under Settings.

| Role | Tab 1 | Tab 2 | Tab 3 | Floating action |
|---|---|---|---|---|
| Owner / admin | Pulse | Queue | People | Scan |
| Check-in staff | Door | People | Stats | Scan |
| Exhibitor | Leads | Booth | Diary | Capture |
| Reviewer / judge | Review | Judge | — | — (nothing to scan) |

### Door and check-in (admin + staff)

| Feature | What it does |
|---|---|
| **Event picker** | Choosing an event downloads the whole attendee list into SQLite before the tabs open. |
| **Scan** | Inspect, then act. A scan never commits anything; **Admit** is a separate 64px press. Lookup runs against the local mirror, so it behaves the same offline. |
| **People / Attendee detail** | Search-first, with filters for *everyone, inside, not arrived, unsynced*, plus custom-field filters. Door status and **Print badge** sit at the top; the editable record is below. |
| **Stats** | Arrival ring, velocity ribbon and drill-down rows. Drains the scan queue before reading so totals are honest. |
| **Session check-in** | The same scanner in session mode. |
| **Kiosk** | Hand the phone to attendees. It is locked behind a PIN so nobody can reach the attendee list. |
| **Badge printer** | The phone leaves a print job and the desk running the badge kiosk prints it. This screen shows whether the desk is actually draining the queue. |
| **Activity queue** | Run the line at your own activity: call the next people, scan them in, end the round. |
| **Seating** | Find a seat and move somebody. Building a plan stays on the web. |
| **Venue** | Walk a visitor to a place, with routing computed on the phone. Staff tools for Maps 2.0: **walk-test** (flag a wrong route, attaching a sensor log), **sign check** (scan each posted sign), **beacon installer** (owner/admin). |
| **Sync** | What is held on this phone, and the standing rule about what will never be queued. |

### Running the event (admin)

| Feature | What it does |
|---|---|
| **Pulse** | One hero number (checked in out of registered), the velocity ribbon, queue CTA, offline card, registrations sparkline, conversion, what's on stage now. **Share** exports a plain-text snapshot for the group chat. |
| **The Queue** | One inbox for approvals, bank transfers, booth applications and meeting requests, resolved in place. Approvals use the server's `approve` action so the confirmation email goes out. Transfers show a match score but never act on it automatically. Booth cards show the competing count *before* the approve button. |
| **Announcements** | Broadcast; creating one sends it. |
| **Program** | The running order on the day: shift a late session, change a room, read speakers' change notes. |
| **Live Q&A** | Moderate from the side of the stage: approve, answer, hide (stays in the table) and delete (removed). |
| **Meetings** | Every 1:1 at the event, with organizer cancel (both sides are told). |
| **Tickets** | Toggle on-sale per tier. Creating tiers and anything to do with gateways stays on the web. |
| **Invitations** | Resend to the VIP standing next to you. |
| **Exhibitors / Org leads** | The floor sorted by "who is at the bottom" (the renewal conversation), and every lead on the floor, with scans and walk-ins kept distinct. |
| **Sponsors, Reports, Survey results, Leaderboard, Matchmaking** | Read-only views built from the same server definitions as the web console. Matchmaking leads with coverage and can trigger AI tagging. |
| **Photo moderation** | Approve, hide, pin or delete what attendees posted, from the floor. |
| **WhatsApp** | Watch a campaign send, and pause it. Composing stays on the web. |
| **Submissions (chair)** | The state of a call and where it is stuck. Deciding and notifying stay on the web. |
| **Team & roles** | Invite, change roles, deactivate. Enforced on the server. |
| **Work the door** | Switch to the check-in layout without signing out. |

### Exhibitors

| Feature | What it does |
|---|---|
| **Capture** | Scan, rate and move to the next badge in one loop. The rating is entered inline because it is worthless an hour later. Works offline. |
| **Leads / Lead detail** | Quality spread at the top and unsynced count always visible. Rating, temperature, the event's qualifier questions and notes (dictation works). At career fairs the wording changes to candidates and hiring stages. |
| **Booth** | The exhibitor portal: packages *as sold*, payments, organizer requirements (text answers here; artwork goes to the laptop), stand staff (each one becomes a registrant with their own badge), company details. |
| **Send a receipt** | Photograph a bank transfer and claim it against your order. The screen says twice that *received is not accepted*. |
| **Shop** | Catalogue and orders on one screen. **Mark paid** for cash and bank transfer is a first-class path. |
| **Diary** | The booth's meetings, accept/decline and availability, all on the venue clock. |

Sign-in is two steps (email → password *or* a mailed code, chosen per event by the organizer), and set-password links can be pasted when a mail app opens them in a browser.

### Reviewers and judges

| Feature | What it does |
|---|---|
| **Review pile** | Triage, not a full review desk. Accept, decline or declare a conflict in three taps, because a review round stalls on reviewers who never start. A short rubric can be scored on the phone. |
| **Judge mode** | The running order, the server's clock and the score sheet. Scores are written to local SQLite first and replayed safely: unique per (slot, judge), stamped with `scored_at`. Live scores are hidden unless the chair opts in. |

### Offline model

SQLite (`evenclo.db`) holds the attendee mirror, the scan queue, exhibitor leads and judge scores, and sync drains every 20s. Tokens live in `expo-secure-store`: staff JWT under `evc_token`, exhibitor session under `evc_x_session`.

---

## What lives only in the apps' server routes

Most of what the apps call already existed on the web. The pieces added for the apps:

- `routes/attendee-mobile.js`, `routes/exhibitor-mobile.js` and `routes/submissions-mobile.js`: sign-in, mounted above `resolveEvent`.
- `GET /api/app/bootstrap`: event, theme, derived feature flags and `app.min_version`, the only lever over a build that is already installed.
- `POST /api/devices`: push registration (FCM HTTP v1; a no-op until `FCM_PROJECT_ID` is set).
- `badge_print_jobs`: the phone → desk print queue.
- Venue Maps 2.0 packages, fetched by ETag, plus the vendored routing and positioning code.
