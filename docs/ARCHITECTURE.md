# Architecture

Moved from CLAUDE.md, which keeps a short index of these sections. Read the section for the feature you are touching before changing it.

## Multi-tenancy: tenants -> events -> subdomain resolution

`tenants` own one or more `events`. Almost everything else (`registrants`, `orders`, `landing_pages`/`event_pages`, `badge_templates`, etc.) hangs off `event_id`, not `tenant_id` directly.

`resolveEvent()` in `auth.js` is the subdomain-to-event middleware, mounted in `server.js` after the `/admin/api` and `/dashboard/api` routers (those don't need an event in scope). It resolves, in order: an `X-Event-ID` header override, then `<slug>.evenclo.com` against `events.slug`, then falls back to `EVENT_ID` env var for the bare domain / `*.run.app` URL / localhost. A small reserved-subdomain set (`dashboard`, `admin`, `api`, `www`, ...) is excluded from slug matching so platform subdomains never collide with a tenant's event slug. It attaches `req.event` (full event row, including theme/branding fields) and `req.tenant`, and sets `req.isEventSubdomain` so route handlers can tell a real event subdomain apart from the fallback.

## Two-tier auth

There are two separate principal types sharing one JWT cookie (`evenclo_session`) / Bearer-token scheme (`auth.js`):
- **`employee`** — evenclo's own staff, table `employees`, guarded by `requireEmployee`, routes under `/admin/api` (`routes/admin.js`). This is internal ops, not tenant-facing.
- **`tenant_user`** — a tenant's own staff, table `users`, scoped to `tenant_id`, routes under `/dashboard/api`. Role is one of `TENANT_ROLES` (`owner, admin, finance, checkin, viewer`); `roleGate(pool, ruleFn)` re-checks the role and `is_active` from the DB on every request (not just the JWT) so deactivation/role changes take effect immediately. The `can.*` helpers in `auth.js` are the single source of truth for what each role may do — compose new routes with `roleGate`/`adminOrReadOnly` rather than hand-rolling role checks.

Exhibitors are a third, separate session type (`exhibitor-auth.js`, magic-link token redeemed at `/exhibitor?t=...` into its own cookie) — not a `tenant_user` and not in the `employees`/`users` tables. **Speakers are a fourth** (`speaker-auth.js`, `/speaker?t=...`) — see The speaker portal below.

**MFA and SSO (Phase 1 of the enterprise gap analysis).** Tenant login is
two-phase for `owner`/`admin`: a right password answers `{mfa|enroll,
mfa_token}` — a 5-minute `mfa_pending` JWT that opens ONLY `/login/mfa` and
`/login/mfa/enroll` — and the TOTP code finishes it. Enrolment happens at
login (QR from the existing `qrcode` dep), so nobody is thrown out of a live
session by a deploy. `totp.js` is RFC 6238 in stdlib, pinned to the RFC's own
test vectors by `scripts/test-totp.mjs`; the seed is AES-enveloped via
`crypto-util.js` when `PAYMENT_ENC_KEY` is set. Break-glass: an owner resets
staff (`POST /team/:id/reset-mfa`), an employee resets an owner
(`/admin/api/tenant-users/:id/reset-mfa`) — deliberately never self-serve on
the same session, and there are no recovery codes.

SSO is WorkOS (SAML+OIDC), `routes/sso.js`, mounted **only when
`WORKOS_API_KEY`/`WORKOS_CLIENT_ID` are set** and spoken to with native
`fetch`, no SDK. `tenant_sso_connections` (082) maps a WorkOS connection to a
tenant + email domain; rows are created by employees in `admin-dashboard.html`,
never tenant-self-serve. **No JIT provisioning** — the profile must match an
existing `users` row of the connection's own tenant, so the invitation flow
stays the only door accounts are created through; SSO satisfies MFA. `enforce`
refuses password login for that domain **except owners** (break-glass for IdP
outages). `scripts/test-sso.mjs` pins the state token, the connection-match
check, the no-JIT refusal and the unknown-domain-is-indistinguishable rule.

**The audit trail is a middleware, not a convention.** `audit.js#auditTrail`
is mounted on `/dashboard/api` and `/admin/api` BEFORE the routers, writing
one row per successful mutating request (route template as action, params as
target, never the body — a login body is a password). Explicit
`auditLog(pool, req.user, {...})` calls are the richer entries on top
(`team.invite` with before/after role, `auth.login_failed`, and the 44
pre-existing call sites, now shimmed onto the one writer). The table is
append-only via a trigger (082) — a REVOKE would not bind the table's owner.
`scripts/test-audit-coverage.mjs` holds all of it: mounting order, skip list,
body exclusion, and INSERT-in-exactly-one-file. Reading it is `can.admin` only
(`/audit`, `/audit.csv`, and the per-event pair in `routes/registrants.js`).

## Route mounting (`server.js`)

- `/admin/api/*` — internal employee routes, mounted before `resolveEvent`.
- `/dashboard/api/*` — tenant admin routes (one router per feature area: `pages`, `forms`, `registrants`, `team`, `program`, `tickets`, `packages`, `exhibit-admin`, `whatsapp-campaigns`, `invitations`, `leads`, `badges`), also mounted before `resolveEvent`, so they never depend on subdomain-based event resolution — event scoping there comes from `:eventId` path params + the authenticated user's `tenant_id`.
- `/api/*` — public/event-facing endpoints (registration, payments, exhibit, exhibitor portal/leads), mounted *after* `resolveEvent`, so `req.event`/`req.tenant` are available.
- `/internal/cron/*` and `/internal/webhooks/*` — Cloud Scheduler / Meta webhook targets, gated by a shared-secret header rather than user auth. There's also an opportunistic fallback: any incoming request triggers a scheduled-email/campaign check if 5+ minutes have passed since the last one, so due sends still go out before Cloud Scheduler is provisioned. **It switches itself off once Scheduler is live** — the three cron endpoints stamp the same clock the fallback reads, so a healthy Scheduler keeps it permanently quiet and a Scheduler that stops re-arms it within the same five minutes. That means no env var to set on deploy and no flag to remember, and on check-in day the background work isn't competing with the door for the serving instance.
- Everything else (`/`, `/register`, `/exhibit`, `/:pageSlug`, ...) is public, subdomain-aware page rendering guarded by `req.isEventSubdomain`.

## Page rendering: two systems coexist

An event's public pages render via `section-renderer.js` (`event_pages` + `event_sections`, structured multi-page/multi-section JSONB model, used if the event has any `event_pages` rows) or fall back to `landing-template.js` (single `events.landing_page` JSONB blob) for events never migrated to the new system. `hasSectionPages()` decides per-request which path an event uses — there's no forced migration. `form-renderer.js` renders the registration form itself, shared by the public `/register` page, the editor's live preview, and server-side validation on submit.

**How a section is styled.** `wrapSectionShell()` is the *only* place that reads
`settings`, and it turns them into CSS custom properties plus a few utility
classes — so one knob works on every section rather than needing 26
implementations. The vocabulary: `variant` (per-type layout), `grid`, `card`,
`chip`, `media`, `type`, `decor` (parameterised starfield/glow/rings/grid/noise
layers), on top of the older `background`/`spacing`/`layout`/`colors`/`corners`/
`anims`. **A knob that isn't set emits nothing at all**, and every rule in
`KNOB_CSS` is gated on a class `applyKnobs` only adds when the knob is present —
that's what makes an untouched page render byte-identical, and
`scripts/test-knobs.mjs` asserts it. Design tokens above the section level
(display/body/mono faces, type scale, tracking, hairlines, container width) live
in `events.theme` and are emitted by `themeVars()`; `theme = NULL` reproduces the
values that used to be hardcoded.

Because all six site templates are built from those knobs, **no template carries
`override_css`** — `test-templates.mjs` enforces that as a ratchet. If a template
needs something the vocabulary can't express, add the knob rather than the CSS,
or every other event stays locked out of it.

**Pasted code** (`override_html`, usually a whole page from Lovable or Claude
Design) goes through `custom-code.js`, shared by the renderer and the editor. On
render the page shell (`<html>`, `<head>`, metas) is dropped and every rule in
its stylesheets, plus that section's `override_css`, is scoped to
`.evc-cc[data-cc="<section id>"]`, so a pasted `body {}` or `:root {}` no longer
restyles the site. `override_css` on a built-in section stays unscoped. In the
editor the code's leaf text elements and `<img>` tags are **numbered slots**:
the canvas tags slot N, and the editor rewrites slot N in the stored code. Edits
only change a slot's inside, so the numbering holds; blank text is never written
because an empty element would drop out and shift every slot after it. The
Style tab lists the colour/font/size variables on the code's top-level `:root`
(not the ones inside `@media`) and rewrites them in place.

Old rows and old published snapshots are brought up to the current section shape
on read by `normalizeSection()` (no JSONB migration — that's the one that could
take every live site down at once). `event_pages.snapshot_version` marks what has
already been written in the new shape; `scripts/republish-all.mjs` re-runs the
real `buildPageSnapshot` over live pages when you want them refreshed.

## Frontend

No SPA/bundler — each dashboard feature is its own static HTML file (`attendees.html`, `tickets.html`, `form-editor.html`, etc.) plus vanilla JS, calling `/dashboard/api`. `shell.js` injects the shared left-nav sidebar into these pages, `admin.html` included (its Overview and Email editor panels are addressed by `#hash`); its `SURFACES` list is the authoritative map of feature -> URL -> required roles and is the place to register a new dashboard page in nav. Every page but Overview, Insights, Page editor, Mobile app and Reports sits in a `group` (Registration, Attendee Management, Exhibitors, Engagement, Networking, Program, Venue, On site, Messages, Settings): fifteen rows instead of twenty-five, and a group springs open when one of its pages is current. A new page joins a group; a new group needs a `g:<name>` icon. The rows sit under four headings, Main / People / Event / More, from `shell.js#SECTION_OF` (keyed by surface key, or `g:<group>` for a group); a row it does not list keeps the heading of the row before it, so add a new top-level row there or it lands under whatever precedes it. Branding/design tokens (CSS custom properties for the tenant-themeable color/spacing/typography system) are documented in `CSS_CUSTOM_PROPERTIES.md`; default brand is primary `#624185`, accent `#FFA345`.

**The backend's own look is `dashboard-skin.css`**, linked last in the `<head>`
of every dashboard page so it lands after that page's inline `<style>`. Each
page still carries its own copy-pasted `:root` block; the skin redefines those
same names (`--purple`, `--bg`, `--surface`, `--border`, `--text`, ...) against
the real palette, which is why one file re-skins twenty-five pages without
touching their layout. Put **tokens, type, radius, borders, focus rings** there;
leave `display`/`position`/`width` to the page, or you will break a page nobody
re-opened. Settings checkboxes are rendered as switches by that sheet alone —
no markup, no JS — and checkboxes inside a `table` are reverted to real
checkboxes because those are row selection. The sidebar lives in
`shell.js`'s injected CSS, not here. `scripts/test-skin.mjs` asserts the sheet
parses and that no page has quietly stopped loading it. The kiosk/touch tools
(`checkin`, `badge-kiosk`, `presenter`) and every tenant-facing page are
deliberately **not** skinned.

The look (v3.44.0, refined from the earlier "Tactile" pass against the
organiser's two reference screens, `sample 1.png` / `sample 2.png` beside the
repos): white cards with a soft shadow on a pale lavender canvas (`--pg`), flat
buttons (solid brand purple or white; `.btn-soft` for a quiet row action), open
white fields, status as a rounded pill with a dot, and the knob switch kept;
Geist with IBM Plex Sans Arabic. Status hues come as pairs: the hue
(`--ok-c`, `--wn`, `--er`, `--in`, `--pu`) and its tint (`--t-ok`, `--t-wn`,
`--t-er`, `--t-in`, `--t-pu`, `--t-mu`); use the pair, never a literal, so dark
mode follows. Dark mode is `html[data-theme=dark]`, a token swap
set by `shell.js` from the user menu — so a page that hardcodes `#fff` shows a
white patch in the dark; fix the page to use a token. **A page reworked onto
the new layout opts in with `<body class="tx">`**: its `.topbar` becomes a title
row (`.tx-head` > `.tx-title` + `.tx-sub` or `.tx-meta` with `.tx-chip`s, then
`.tx-actions`), its `.tabs` a segmented control, its `.wrap` the content column.

The shared pieces, all in the skin and all usable on any page (Overview and
Invitations are the reference uses):

- `.tx-kpis` / `.tx-kpi`: a KPI card; give it a `.tx-ico` first child for the
  icon-tile layout. As a `<button class="tx-kpi" aria-pressed>` it is a filter
  card (Invitations' status cards). `.hero` is still accepted but no longer
  draws a purple slab.
- `.tx-ico` (`.ok/.wn/.er/.in/.mu`): an icon in a tinted square.
- `.tx-banner` (`.er/.wn`): one line of news, its action, and a `.tx-x` close;
  `.tx-progress` for a bar inside one.
- `.tx-choices` / `.tx-choice[role=radio][aria-checked]`: a radio group drawn as
  cards, with `.c-tx` and the `.c-mk` check.
- `.tx-steps` / `.tx-step(.on|.done)` with `.s-line`: a stepper.
- `.tx-utabs` / `.tx-utab[aria-selected]`: underline tabs inside a card (the
  page-level `.tabs` stay a segmented control).
- `.tx-status` (`.ok/.wn/.er/.in/.pu`): a status pill for new markup. The old
  `.chip.confirmed/.pending/...` classes get the same dot.
- `.tx-av` (`.h1`–`.h4` hues) and `.tx-who`: initials in a circle, beside a name.
- `.tx-selbar`: the "3 selected · action · action" bar over a table.
- `.tx-search`: a search field with its magnifier drawn in.
- `.tx-meter`, `.tx-chart` (an `.area.fade` path uses the chart's own
  `<linearGradient id="txAreaFade">`), `.tx-more` / `.tx-menu`, `.tx-tablecard`.

These components set their own `display`, so the skin makes `[hidden]` win for
the banner, selection bar, steps, choices and KPI row. Anything new that sets
`display` needs the same line, or `hidden` stops hiding it. The full-screen
editors (page, form, badge, seating, venue, real estate) use the lighter
`<body class="tx-tool">` instead: their bar stays a toolbar, and their canvases
keep the tenant's own colours. Those two gates are the only places the skin
touches layout. Every dashboard page is on one of them except `photo-hub.html`.
The theme defaults to System (follow the OS). A page that lays itself out with
`position:fixed` reads the sidebar's size from `--es-w` / `--es-h` (set by
`shell.js`), never a literal width. `shell.js` also carries the Ctrl+K settings
search (`SETTINGS`), and `scripts/test-shell-search.mjs` holds it.
`dashboard.html` and `create-event.html` load the shell too (Events and Team in
the nav).

**`portal-skin.css` is the same trick for the exhibitor's screens** — the portal
and its sign-in gate (`exhibitor-portal-renderer.js`), the lead scanner
(`lead-capture.html`) and the exhibitor's meetings screen
(`meetings-renderer.js`). Same palette and faces as the dashboard, but touch
metrics and no switch conversion, because these are held one-handed in a hall;
that's why they don't just link `dashboard-skin.css`. It is gated on
`!token && !pick` in the meetings renderer: an attendee's `/meetings?t=` page
and the card iframed into the registration form stay on the **event's** own
branding. `test-skin.mjs` covers both sheets.

## Payments

`payments/index.js` is a provider registry (`paymob`, deprecated `paymob_legacy`, `manual_transfer`, plus unimplemented stubs) behind a common adapter interface (`validateConfig`, `testConnection`, `createCheckout`, `verifyWebhook`, `refund`) so checkout/UI code never special-cases a provider. Gateway credentials are stored encrypted (`crypto-util.js`, AES-256-GCM keyed by `PAYMENT_ENC_KEY`) — never log or return plaintext credentials, use `maskSecret()` for display.

**The event currency is `event_payment_settings.currency`** (`lib/currency.js`, 2026-11-23): picked on event
setup from EGP, SAR, AED, USD in that order (EGP the default, SAR second), the settings row is
created with the event, and a clone keeps the source's. Tickets, exhibit packages (blank = the
event's) and workforce (`workforce_currency` NULL = the event's, migration 138) price in it unless
they set their own; a ticket may also use EUR (`PRICE_CURRENCIES`).

**The type picker says what will be refused before anyone types.** `/register` counts each
capped attendee type with `routes/public.js#typeSeatsTaken`, the same `HOLDS_TYPE_SEAT` rule
the free registration endpoint enforces (cancelled people no longer hold a seat): a full type
is greyed out, a nearly full one says how many places are left, and a type with
`proof_email_domains` names its domains. The form checks the domain as the address is typed and
again before submit, with a client copy of `emailMeetsProof`; the server still decides.
`capacity_full` from the endpoint is now a sentence, not the raw code.

**A failed payment never locks the address out.** `registrants` is `UNIQUE (event_id, email)`
and checkout writes a pending registrant before the gateway, so a retry used to hit the
constraint and 500. Checkout now looks for that row first: the buyer's own attempt whose order
`failed`, `expired` or outlived its hold is **reused** (same row, new order, old answers and old
unpaid guests replaced); a payment still inside its hold is a 409 "still in progress"; anything
else is a 409 "already registered". Reused rather than deleted because a gateway can still
report "paid" on the old order, and settlement must find the person. `expireHolds` cancels a
failed order's people as well as an expired one's, so neither holds an attendee-type capacity
seat. Checkout also checks the attendee type the way the free door does: this event's, not the
exhibitor-staff type, and within capacity for the whole party under a row lock. It checked none
of that, so a capped paid type could be oversold. `scripts/test-checkout-retry.mjs` holds all of it.

**Every price is explainable on the page** (migration 109). `payments/pricing.js#resolvePrice`
is the one function that prices a ticket line, and it takes only the ticket, its price steps,
the time, the count taken and the quantity: nothing about the buyer, so two people buying the
same ticket at the same moment pay the same (`scripts/test-pricing.mjs` holds it). A step
(`ticket_price_phases`) ends on its date or at `ends_after_sold`, whichever first; the public
ticket list says its name, end date and seats left. A group rate (`tickets.group_min_qty` /
`group_unit_price`) applies only when cheaper than the step in force: the better of the two,
never both. A code still comes off the total, as before. `routes/tickets.js#priceSelection`
is called by `/quote`, `/apply-code`, checkout and the door sale, and checkout calls it twice:
once to show, once under the ticket row locks, answering 409 `price_changed` if a step ended
in between, so "the first 100" never sells a 101st. The lines go on `orders.price_breakdown`.

A ticket may carry its own `currency` (a price list sold abroad, typically an "International"
attendee type); only payment methods whose adapter lists that currency are offered, one order
is one currency, and reconciliation shows one currency at a time. Member and student rates are
an attendee-type-restricted ticket plus `event_attendee_types.proof_email_domains`, checked for
the buyer and every delegation member on both doors; an ID card is a required file field in
the form builder, not a new mechanism. An offer link is `/register?code=X&utm_campaign=X`;
the form applies it on the pay step.

**A sale at the door reuses `orders`, and that is the opposite call from an
exhibitor's product sale** — for exactly the reason given in the exhibitor
section: whose money is it. `POST /events/:eventId/door-sale` creates the order
and settles it through `settlePaidOrderManually`, so the registrant is
confirmed, the invoice number comes from the EVENT's sequence and a promo
redemption counts. All four behaviours are wrong for a booth's sale and right
here, because a door sale IS the organizer's money. One definition of a ticket
sale, whether it happened on the website at midnight or across a desk.

No gateway is called: the money is already in the drawer or on a terminal that
is not ours, and `method` (`cash` | `card` | `transfer`) records which. The
registrant must exist first — the app creates the walk-in, then sells to them —
because somebody already registered and simply unpaid is the same sale. A
registrant whose order is already `paid` is refused with a 409 rather than
charged twice, which is what a desk pressing the button twice on a moving queue
would otherwise do.

## Invitations

`invitations.js` (data and flow), `routes/invitations.js` (admin API),
`invitations.html`. An invitee is someone not yet registered; they get an email
or WhatsApp with Accept and Decline, and Accept either confirms them on the spot
(`auto_confirm`) or sends them to `/register?invite=<token>` with name and email
locked (`redirect_form`).

**By attendee type** (migration 127). An invitation carries `attendee_type_id`,
one of the registration form's types (never the exhibitor-staff type). Each
type may set its own:

- accept flow, `event_attendee_types.invitation_mode`; NULL follows
  `events.invitation_mode`. `invitations.js#inviteModeFor` is the one place
  that decides, and a stored event value outside the two modes (old seeds wrote
  `'open'`) reads as `auto_confirm`, in the API as well;
- invitation email, `email_templates` key `invitation:<type id>`;
- confirmation email, key `invited_confirmation:<type id>` (see the email
  section: it replaces the ticket email for that type everywhere);
- WhatsApp template, `invitation_wa_template_id`; it must be approved, and an
  unapproved pick fails the send by name rather than falling back silently.

Per-type copy falls back per language: `inviteTemplateFor(key, typeId, lang)`
reads the type's row in that language, then the event's, then the built-in.
The type is enforced, not suggested: an invited registrant is created with the
invite's type, `/register` offers only that type, and `POST /api/registrants`
overrides whatever type the browser posts.

**Adding people.** One at a time, or a CSV upload (`csv` in the POST body,
parsed by `csv-util.js#parseCsv`) against a header-only template the page
downloads: `full_name, email, phone, attendee_type`. The type is matched by
name, case-insensitively; a row naming a type the event does not have, or a
name two types share, is skipped with its reason, never filed untyped. The old
`bulk` paste text is still accepted by the API (tests, scripts) but the page no
longer offers it.

**Type names are unique per event**, case and outer spaces ignored, because
CSV rows and reports find a type by name. `routes/forms.js` refuses a
duplicate on create and rename (409). It is a route check, not an index:
events from before the rule may hold duplicates, and the CSV refuses to guess
between them. The types the system makes itself (`attendee-types.js`) are not
checked.

The page: stepper (add, settle, send), status cards that filter the list, a
failure banner whose Retry all resends each failed invite on the channel it
last used, choice cards for the event's accept flow, the per-type table
(flow, emails, WhatsApp), Single / Upload CSV tabs, and the people table with
search and a selection bar (send by email or WhatsApp, remove). The form
builder's per-type "Confirmation email" button lands here as `#type=<id>` and
opens that type's editor. `scripts/test-invitations.mjs` holds all of it.

## Group / delegation registration

Migration 083. One coordinator registers a party, pays once, and fixes a
misspelled name three weeks later — the standard government and corporate
booking in this market.

**It is ONE column, and a member is an ordinary registrant.** `group_leader_id`
on `registrants` points at the coordinator; that is the entire schema. It has to
be a registrant or it has no badge, no QR, no check-in row, no certificate and
no seat, because every one of those hangs off `registrants.id` — a
`group_members` table would have meant teaching all of them about a second kind
of attendee.

The link is a **self-reference rather than the order**, because a free event has
no order and a delegation to a free conference is exactly the booking this
exists for. Paid parties get `order_id` on every member as well, which is why
settlement, refunds and the `expire-holds` sweep act on the whole party with the
clause they **already had**: those three now say `id = $1 OR group_leader_id =
$1`, and with a NULL `registrant_id` (a submission fee, a booth) neither side
matches and they no-op exactly as before.

`group-registration.js` owns the rules and `normalizeParty()`/`partySizeError()`
are pure, so `scripts/test-group-registration.mjs` asserts them with no
database. Two are load-bearing:

- **Every member needs their own email.** Not a preference — `registrants`
  carries the event's uniqueness on addresses, the confirmation mail and the
  `?t=` link are how a QR reaches a human, and the app signs in by address.
  Twenty delegates sharing `procurement@ministry.gov.eg` is one attendee who can
  check in and nineteen who cannot. The party is deduped in that pure function,
  **naming the row**, rather than left to a 23505 that can only say "this email
  is already registered" and not which of twenty.
- **Tickets and people are the same number.** The quantity picker and the names
  typed in are two statements of one number and a mismatch means one is wrong.
  Stated once in `partySizeError()`, because two callers disagreeing about it is
  a delegation of twenty that paid for one.

The party is created **inside the caller's transaction**: a duplicate address on
person 17 takes persons 1–16 and the coordinator back with it. Half a delegation
is not a smaller delegation, it is a support ticket.

**No new organizer UI at all.** Group registration rides the ticket's existing
`group_enabled` / `per_order_max`, so the quantity stepper the form already
draws is the group size — free tickets included, since `proceedToPayOrRegister`
already routes a free ticket to plain registration. `consent_log` is empty and
`whatsapp_opt_in` false for every member: a coordinator can tick a box for their
own phone, not a colleague's.

Everyone gets their **own** confirmation at their **own** address — a QR is a
credential for one person at one turnstile, and twenty of them in the
coordinator's inbox is twenty forwards done by hand. Only the coordinator is
pointed at `/group`; `{{group_link}}` resolves for everyone the way
`{{agenda_link}}` does. `routes/group.js` + `group-renderer.js` are that screen,
on the same `attendeeViewer` rail as `/agenda`, and **the permission is the
query** — `id = $leader OR group_leader_id = $leader` scopes every read and
write, so a guessed id touches zero rows and there is no "may I edit this
person" rule to forget. A member opening their own link sees a party of one and
can fix their own details; that is not a special case and must not become one.
Status, attendee type and ticket are deliberately not editable there — a
coordinator who could set them would be a way past approval and payment.

The organizer sees it as **`registered_by`** in the attendee CSV and a "Booked
by" line in the list, which is the column a ministry asks for when reconciling
one invoice against twenty badges.

**Every refusal about a person in the party carries `party: true`** (both doors), and the form
answers it by reopening the names step with what was typed, the server's message on top. It used
to land on the pay step, where `partyCache` stopped the names step ever reopening: a delegation
with one bad address had no way forward but a reload. `partyTaken()` names the first colleague
already registered before `createParty` inserts, which on the paid door was a 500. The step also
checks each address as it is left (format, duplicates, the type's email domains).

**Adding a person later** (`group-registration.js#addMember`, `POST /api/group`): only
the coordinator of a **free** booking, under the same rules as registration (own
address, the ticket's group limit, the type's proof domains, capacity and approval). A
paid booking is refused: an offer selling a guest ticket already adds a paid place to
the buyer's party. **A member's own answers**: a member never saw the form, so
`routes/attendee.js#MEMBER_FIRST_ANSWER_SQL` lets them give a first answer to any
question left blank for them, once; after that only `attendee_editable` fields stay
open. The `/group` page shows the viewer's own questions and WhatsApp choice, never a
colleague's. Still not built: mixed ticket types in one party.

`createParty`'s `paymentStatus` defaults to `'free'`, the column's own default. It was `null`
against a `NOT NULL` column, so every free group registration answered 500 and wrote nobody;
`scripts/test-group-registration-db.mjs` now drives the real insert.

## Timezones

**Every schedule and timing in an event is the venue's clock**, never the
browser's. Two files own this and nothing else may reimplement either half:

- **`tz.js`** (server) is the only place wall-clock time becomes an instant, and
  it does it in Postgres (`timestamp AT TIME ZONE '<named zone>'`). Browser JS
  cannot: the offset-by-`toLocaleString` trick it would have to use lands an
  hour out across a DST changeover, and a copy per client drifts.
  `applyLocalFields(pool, tz, body, ['starts_at','ends_at'])` is the write path
  every schedule endpoint calls — one line per endpoint, one round trip, and a
  key present-but-null clears the column. `safeTz()` guards every read,
  `isValidTimezone()` guards the write.
- **`tz-browser.js`** (`window.EvenTz`, loaded by every dashboard page that
  shows a time) only ever converts the display direction: `toInput`,
  `toDateInput`, `fmt`, plus `zoneOptions` for the pickers and `load(eventId)`
  for pages that don't already hold the event row.

So **browsers send the string the human typed** as `<field>_local`
(`starts_at_local`, `send_at_local`, `scheduled_at_local`, availability windows
as `{date, from, to}`) and the server resolves it. Pages set `TZ` from the event
before their first render.

SQL time buckets get the same treatment: `date_trunc` on a timestamptz truncates
in the *server's* zone, so `routes/reports.js` (via its `DAY()`/`HOUR()` helpers
and a bound `$TZ` placeholder) and the analytics queries in
`routes/registrants.js` all convert `AT TIME ZONE` first. A chart key is
therefore already venue wall-clock text — `bucketLabel()` in `reports.html`
parses it as literal parts rather than re-zoning it.

The timezone is picked on `create-event.html` and editable in `admin.html`'s
overview, both from `Intl.supportedValuesOf('timeZone')` rather than a list
checked into the repo.

## 1:1 meetings

`meetings.js` holds every rule (who may book whom, whose slot length wins, slot
derivation, the booking transaction, notifications); `routes/meetings.js` is a
thin shell over it, and `meetings-renderer.js` is the widget at `/meetings`. A
**party** is an attendee (`registrants` row) or an exhibitor **company**
(`exhibitors` row) — exhibitor staff are registrants with `exhibitor_id` set and
`loadParty()` resolves them to their company, so a booth has one diary. There is
no slots table: slots are derived from `meeting_availability` windows and the
party's interval on every read, the same way seating derives seat numbers.

One router serves four clients because only the credential differs: an exhibitor
sends their portal session (cookie or Bearer), an attendee sends `?t=<qr_code>`.
`/meetings?pick=1` is the same widget in collect-only mode, iframed by the
registration form's `meetings` field type, which postMessages picks that
`routes/public.js` books after the registration commits (then one summary email
back to the attendee, never one per meeting). `bulkSchedule()` is the
organizer's loop over `bookMeeting({ organizer: true })` — confirmed on arrival,
both sides notified — so it inherits every rule rather than restating them.
Settings are event
columns (`meetings_*`), edited on `meetings.html` (Networking → Meetings) through
the normal `PATCH /dashboard/api/events/:id`. Push lives in `push.js` (FCM HTTP
v1, token from the Cloud Run metadata server, a no-op unless `FCM_PROJECT_ID` is
set); email always goes out regardless.

## Networking and matchmaking

The recommendation layer sits **on top of** `meetings.js`, never beside it. A
suggestion is a directory entry `loadDirectory()` already returned, with `score`
and `reasons` added and the order changed — so the meetings widget renders it
with the card it already has and the button on a recommendation is the Book
button that already books. A "who you should meet" list that dead-ends in a name
is worse than no list, and that constraint is what keeps this from becoming a
second product.

**`matchmaking.js` is rules, not a model**, and `scoreCandidate()` is pure — no
pool, no DOM — which is why `scripts/test-matchmaking.mjs` can assert the whole
ranking with no database. Rules win here for three reasons: they work on day one
of an event with no history to train on, every score explains itself in a
sentence the attendee reads (`Both interested in Cold chain`), and
`events.match_weights` lets an organizer re-weight their show without a deploy.
Counts are capped so one keen delegate cannot dominate; a candidate with **no
reason is never suggested**, because being merely bookable is not a
recommendation — that rule is the only thing stopping the suggestions tab
quietly becoming the directory in a different order.

Matching runs on a **shared vocabulary** (`event_interests`, migration 061), not
free text — matching on free text is matching on spelling. Attendees pick what
they want, exhibitors pick what they sell, both from the organizer's one list,
edited on the Categories card of `matchmaking.html`.

**Two separate consents.** `meetings_opt_out` (038) means "do not book me";
`networking_opt_out` (061) means "do not list me to other attendees at all".
Folding them together would mean switching meetings off silently published the
delegate list. `events.networking_enabled` is **off by default** — unlike most
flags here — because turning it on publishes a delegate list to every confirmed
attendee, and that is a decision an organizer makes once, knowingly.

**A connection is the authorisation for a thread.** `routes/networking.js` has no
"may I message this person" rule anywhere, because there is no thread without an
accepted `connections` row; `myThread()` resolves the thread and the permission
in one query. Connections are person-to-person only — a booth does not connect,
you book it. The pair uniqueness index is `LEAST/GREATEST` on the two ids, so two
people requesting each other at the same moment get one row, not two threads.
Chat polls at 5s and **only while a thread is open**, and only redraws when the
message count changed — rebuilding the body under someone's fingers empties the
box they are typing in.

**Notifications are asymmetric on purpose.** A connection request gets push *and*
email (`networking-emails.js`), because the pair index caps it at one per pair
for all time, so it cannot become a channel — and it is the thing that brings
someone back into the app. A chat message gets push only; an email per message
is how a networking feature turns into a reason to mute the event. Neither is
awaited and neither throws. The request email lands on `/meetings?tab=people`
via the attendee's own `?t=` link; that param is whitelisted against the four
real tabs in `meetings-renderer.js`.

**Both sides of a match need a picker or there is nothing to match on.**
Exhibitors set what they sell in their own portal (`PATCH
/api/exhibitor/interests`), and the organizer can set it *for* them from the
exhibitor dossier (`PATCH /dashboard/api/exhibitors/:id/interests`) — same
columns, two doors, like the public listing. That second door matters: an
exhibitor who never opens their portal is exactly the one who would otherwise
never be recommended to anybody.

## AI matchmaking

Migration 070. **The AI is a tagger, not a ranker**, and that is the whole
design decision. `rankCandidates()` refuses to suggest anybody with no reason,
and reasons come almost entirely from a picked interest — a picker most
attendees never open. So the list is empty long before it is badly ordered, and
re-ranking an empty list is worth nothing. `match-tagger.js` reads the free text
a party already gave us (headline, registration answers, an exhibitor's
description and `exhibitor_products`) and maps it onto the SAME `event_interests`
vocabulary. Everything downstream — weights, reasons, the Book button, the
leaderboard — is untouched, because the output is a row in a table that already
existed.

**The model picks by NUMBER from a numbered catalogue** and `pickValid()` drops
anything out of range, so it cannot invent a category. That keeps matching on
the shared vocabulary rather than on spelling, which is the rule 061 exists to
enforce, and it makes the fence a property of the code instead of the prompt —
`scripts/test-match-tagger.mjs` asserts it with no database and no API key, the
same pure split `matchmaking.js` and `leaderboard.js` use.

`source` on both interest tables ('picked' | 'inferred') is the safety property.
A run only ever deletes and rewrites its **own** rows, skips anyone who picked
anything themselves, scores a guessed overlap at half (`interestInferred`) and
says so to the attendee — *Likely interested in X* is a different sentence from
*Both interested in X*, and stated and guessed are never mixed into one. Opening
the picker and saving converts the guesses somebody kept into their own picks,
which is how a person takes the tagger's hand off their profile.

`tagged_hash` is a "has anything changed" hash of the profile text, not a done
flag: a re-run over an unchanged event makes no model calls, and an edited
headline is re-read. It runs from a button on `matchmaking.html` in capped
batches, **never on a request path** — there is no queue here and this is not
the feature that should invent one. `suggestInterests()` drafts a starter
vocabulary from the event description into the add box and inserts nothing,
because an event with no categories gets no matching at all and that is the
cheapest thing AI fixes here.

**Ranking is the second half, and it is the deliberate opposite** (migration
084). The tagger's header says why it came first: with an empty suggestions list
there is nothing to re-order. 070 filled it; `match-ranker.js` orders it.

**The model re-orders, it never selects.** That is the whole safety property and
it is enforced by construction rather than by the prompt: `applyRanking()` is
handed the list `rankCandidates()` already approved and can only permute it. So
every fence upstream still holds without this file knowing they exist —
`meetings_opt_out`, `networking_opt_out`, the already-met exclude set, and "a
candidate with no reason is never suggested" — because **none of those decisions
is reachable from a permutation**. A number outside the list produces nothing, a
repeat lists nobody twice, and anyone the model omits keeps their rule order.
`scripts/test-match-ranker.mjs` asserts the set is invariant under every shape of
broken answer, the same pure split the tagger uses.

It runs on a request path, which the tagger deliberately does not — but never on
the **paint** path. `/networking/suggestions` serves the rule order, the page
draws it, and `?ai=1` is a second call that repaints when it lands and is silent
when it does not; only that pass is rate-limited, because only that pass costs
money. `match_ai_rerank` is **off by default** — not because it publishes
anything, but because it spends money per attendee who opens the tab, and this
codebase does not start model calls nobody asked for.

The model reads a name, a headline or a booth description, and the rules' own
reasons. Not registration answers: the tagger reads those because its output is
a category from the organizer's list, and this one's output is a sentence an
attendee reads about a stranger. The note is rendered apart from the rule chips
— "Both interested in Cold chain" is a fact about two saved answers and the note
is a judgement, and typography that conflated them would be a lie.

The organizer's screen is its own page (`matchmaking.html`,
`routes/matchmaking.js`) — coverage first, because "how many people can be
matched at all" is the only number that decides whether any of this works. It
adds only coverage, weights, tagging and preview; the category list itself is
still the four endpoints in `routes/meetings.js`, and the preview's attendee
list is `/meetings/parties`. Two doors onto one table is the pattern here, two
implementations of one table is not.

## Exhibitor product catalogues

An exhibitor lists what they sell (`exhibitor_products`, migration 062) and
attendees browse it on the stand's floor-plan panel and in the app directory —
both of which already open a booth, so the catalogue rides along in the query
that was being made anyway rather than costing a second call.

**v1 takes no money, and the schema says so**: there is a price for display and
no order, no cart, no stock. `tenant_payment_providers` scopes gateway
credentials to the TENANT, so a sale on a stand would settle into the
organizer's account and make them a payment intermediary owing payouts —
regulated in Egypt, not a schema change. When checkout comes it arrives as
per-exhibitor provider credentials, and nothing in this table has to move.

**An enquiry is a `leads` row, not a new inbox.** That one decision is why it
lands in the exhibitor's lead list, the organizer's CSV, the booth's own
`lead_webhook_url`, the `lead.created` webhook and the stand's ROI scoreboard on
the day it ships, with none of them learning a new shape. `captured_by` stays
NULL — nobody scanned anything, which is exactly what "they came to us" means,
and it is how the organizer's list tells a walk-in from a badge scan. Asking
about a second product appends to the existing lead rather than creating a
duplicate contact the stand has to merge by hand. The contact snapshot is built
with the same share fields, registration answers and labels a scan uses, or a
booth would get two different contact shapes for one person; `lead_opt_out` is
honoured here as everywhere else, so someone who turned off sharing cannot
enquire.

Enquiring needs a real attendee (`attendeeViewer`), so the floor plan only shows
the button on a personal `?t=` link — the catalogue still renders without one. A
shop window nobody can knock on is still a shop window.

**A booth connects its own gateway** (migration 063), which is the answer to
"whose money is it": nobody's but the exhibitor's. It reuses
`tenant_payment_providers` with a nullable `exhibitor_id` rather than a parallel
table, and the decisive reason is that the gateway webhook already resolves its
provider from `orders.provider_id` — so a booth's order verifies against a
booth's credentials with **no change to that path at all**.

Sharing the table costs exactly one thing: every ORGANIZER-facing query must say
`exhibitor_id IS NULL`. There are four, all in `routes/tickets.js`, and
`scripts/test-payment-fence.mjs` fails if one loses it — including the one that
matters most, the check deciding which provider may be attached to an event's
ticket checkout. Without that clause an organizer could point ticket money at a
booth's bank account. The mirror rule is asserted too: lookups by
`order.provider_id` must **not** be fenced, or booth sales cannot settle.

**Checkout is `exhibitor_orders` (migration 072), never `orders`.**
`settlePaidOrder()` sets `registrants.status='confirmed'`, draws an invoice
number from the EVENT's sequence, counts a promo redemption and confirms
`exhibitor_packages` — and `orders.exhibitor_id` already means "this order buys
a booth". Reusing it would confirm someone's registration when they buy a mug
and number a stand's sale in the organizer's invoice run. All four behaviours
are right for the organizer's money and wrong for the vendor's, so product sales
got their own table and their own settlement rather than four "unless it is a
product sale" branches in the one function that must never be subtly wrong.

`exhibitor-orders.js` holds every rule; the routes in
`routes/exhibitor-products.js` are a thin shell over it, the same split
`meetings.js` uses. Money is summed in integer cents and converted back once, so
the total always equals the sum of the printed lines — the one arithmetic error
a vendor always spots. **One currency per order**, because there is no rate to
convert at and inventing one misstates a price. A product with no price is "ask
the stand", never free.

**A booth with no gateway connected still takes the order** — it becomes one
they settle by hand, and so does an order whose gateway call fails. Cash and
bank transfer are how most Egyptian stands are actually paid, so mark-paid is a
first-class path (the call submission fees made), and refusing a sale because no
gateway is wired would simply lose it.

**Refunds are recorded, never executed.** The money never touched evenclo, so a
refund happens in the vendor's own gateway and `record-refund` is bookkeeping.
Claiming otherwise would be a lie about who holds the funds.

One webhook URL serves both tables: a vendor configures their own gateway to
point at `/api/payments/webhook/:provider` and cannot be asked to know which of
our tables they are in, so `findWebhookOrder` falls through to
`findExhibitorOrderForWebhook`. Verification resolves the provider from the
order's own `provider_id`, which is why `test-payment-fence.mjs` asserts those
lookups stay **unfenced**. That file now sweeps the booth side too, where the
failure is the mirror image — a query reaching for the tenant's gateway instead
of the booth's would settle a vendor's sale into the organizer's bank account —
and it asserts `exhibitor-orders.js` never calls `settlePaidOrder`, never draws
an invoice number and never updates `registrants`.

The `reference` is random, not sequential: a per-booth counter needs a row lock
on every sale, and the event's invoice sequence is the thing this table exists
to stay out of. Its alphabet omits `0/O` and `1/I` because it is read aloud
across a counter. Abandoned checkouts expire on the same `expire-holds` cron the
ticket holds use rather than adding a second one.

**Reports** come from one definition. `boothReport()` in
`routes/exhibitor-products.js` is exported and used by both the booth's own
`/api/exhibitor/report` and the organizer's `/exhibitors/:id/report`, so the two
can never disagree about what an enquiry is. The floor-wide aggregate
(`/events/:eventId/exhibitor-report`) re-states the same arithmetic as one
grouped query rather than calling `boothReport()` 200 times. It reports whether
a booth has *connected* a gateway, never how much it took — the money never
touches evenclo and the reports do not pretend otherwise.

The organizer reads it as a sortable table at the top of the Exhibitors tab, and
a row opens that stand's dossier: the number is the question, the dossier is the
answer. It is sortable because the only question anyone asks of this table is
"who is at the bottom" — that is the renewal conversation, and it is worth having
before the invoice goes out. The exhibitor reads the same numbers as four tiles
at the top of their portal, above the catalogue, because a vendor opens that page
during a show to find out whether it is working, not to add another product.

## Points and the leaderboard

**There is no points ledger, and that is the design.** Every action worth a
point is already a row with a timestamp — a session check-in, a badge scanned at
a stand, an accepted connection, a confirmed meeting, a survey answered. A
ledger would be a second copy of those facts needing a backfill for every
running event, drifting the first time a row is deleted, and answering nothing
the derivation cannot. So `leaderboard.js#loadBoard` derives the score from a
handful of grouped reads, and the only stored state is what an action is *worth*
(`events.point_values`, migration 065; NULL means the defaults).

**`ACTIONS` is the list of everything that can be scored**, and it is next to
the counting on purpose: the organizer's page is built from it, the attendee
app labels a breakdown from it, and `test-leaderboard.mjs` fails if it ever
drifts from `DEFAULT_POINTS`. A signal earns a place on it only if a sentence
can be written that an attendee would accept as the reason they got the points
— that is the `earned` field, and it is why a pending or moderated-away Q&A
question scores nothing while an approved one does.

**One weight is per-row, and only one**: `sessions.points` (migration 071) makes
a keynote worth more than a coffee-break roundtable, NULL meaning "whatever the
event says". It is a column on the session rather than a rules table because
"which sessions does this apply to" is answered by the session carrying its own
number — a rules engine here would be a second copy of the programme to keep in
step. `scoreOf`'s third argument is what carries it: a `fixed` total *replaces*
count × weight for that key rather than adding to it, because the sum happened
in SQL next to the rows.

The organizer's screen is its own page (`leaderboard.html`,
`routes/leaderboard.js`) — the switch, the weights, the per-session overrides,
the live standing and the CSV. It re-implements nothing: `gamification_enabled`
rides the normal `PATCH /dashboard/api/events/:id`, a session's points ride the
session PATCH in `routes/program.js`, and the standing is the SAME `loadBoard()`
the attendee's app calls, so the two can never show different orders. Emails are
joined on in the CSV endpoint and never inside `loadBoard`, because those rows
also go to attendees.

`scoreOf`, `pointsFor` and `rank` are pure — no pool, no DOM — so
`scripts/test-leaderboard.mjs` asserts the whole thing with no database, the
same split `matchmaking.js` uses. What it guards is what an attendee notices and
a reviewer does not: **ties share a place** (1, 2, 2, 4 — telling one of two
equal scores they are third is a complaint at the desk), **zero is a real
weight** rather than a missing one, and re-weighting actually re-orders.

Two rules worth keeping. Everyone is ranked *before* the board is cut, so "you
are 41st" is true against the field rather than against the visible top 25. And
a booth visit counts **distinct stands, not scans** — being scanned twice at one
booth is one visit, and counting both rewards a queue.

`gamification_enabled` is its own switch, separate from `networking_enabled`: a
delegate directory is not a competition and an organizer may want either. It
honours `networking_opt_out` regardless — a published list of names in rank
order is not something a person hidden from the directory opted into.

**Exhibitor ROI** uses `charged_price`, never `list_price`: a comped or approved
stand paid nothing, and a cost-per-lead off the rate card is a number the
exhibitor would not recognise. Cost per lead is `null` — never `0`, never
`Infinity` — when either side of the division is missing, because printing 0
reads as "free leads", which is the opposite of what it means. The floor-wide
average is total spend over total leads, never the mean of the per-booth
averages.

## Attendee steering

Migration 101 (P4 adds 102). `docs/STEERING_PLAN.md` is the spec, and its changelog
records every place the build departed from it and why.
`docs/STEERING_DATA.md` lists the published data behind the stand-in event.
`docs/STEERING_REPORTS.md` holds each phase's results, and every simulated
number in it is **PROVISIONAL** until a live event confirms it.

**What it is.** A For You feed in the attendee app (`GET /api/feed`, widget
`feed`, Your day). It is built from the organic recommenders that already
existed (`session-recommendations.js`, `matchmaking.js`). A capped share of
its slots, plus up to two pushes a day, serves the organizer's goals: fill a
room, hold day 2, bring visits to a stand.

**The fence is a permutation, as in `match-ranker.js`.**
`steering.js#chooseSteered` only ever picks among items the organic rules
already approved for this person with r̂ ≥ `thetaMin`. `composeFeed` drops a
pick that is not an organic candidate. A steered card carries its own organic
reasons, and **nothing sent to the phone says it was steered**.
`scripts/test-steering-fence.mjs` walks every steering file: each statement is
event- or tenant-scoped, and no statement reads a protected profile field.

**Every claim of lift is against a never-steered holdout.** The holdout is
10% of attendees, chosen by an FNV-1a hash of event and **delegation**
(`holdoutKey`: `group_leader_id`, else the registrant), so a delegation that
travels together is never split across arms. For a
holdout member the engine makes the same decision and logs it as a
**shadow** impression instead of showing it, the "predicted ghost ads" design
(Johnson, Lewis & Nubbemeyer). The shadow goes through the same decision path,
including the per-day cap: an asymmetry there is a biased control group.
The report's intervals are Newcombe score intervals, because a holdout arm at
one event is small and the normal approximation calls 0 of 10 significant.
An arm under 30 people is reported as "too few to tell", never as a number.
Every interval resamples whole people or delegations (`clusterLiftCI`), and a
per-card test counts a card once per person, item and day: counting logged rows
made the intervals 20–70% too narrow. The report says how many comparisons it
shows, and only the goal named `is_primary` before doors is the event's result.
The evening digest has its own 50/50 coin (`digestHoldout`), not the holdout.

**Caps come from simulating the nudges** (`steering-sim.js`, after Chiang et
al.'s NYC match). Caps are recomputed on every goal write, so a goal is never
served uncapped. The simulator's baseline uses per-person rates learned from
the tenant's past events (`arrive`, `walkRate`, `boothRate`). That baseline is
also the Forecast tab's projection, so the forecast and the caps can never
disagree about a room. The plan's draft walk-in term failed P1's gate (a ratio
used as a probability); the changelog has the numbers.

**Protected sessions** (`sessions.meetings_protected`) are skipped by
`openSlots` and refused by `bookMeeting` and by a counter-proposal. Organizers
can still book over one: they decided.

**The live loop** is `steering-pace.js`, a multiplicative PI controller on
each goal's progress against its curve, plus `steering-push.js`. Both run from
`/internal/cron/steering-pace` and the opportunistic sweep. A push is claimed
by its impression row before it is sent, so a retried cron never double-sends.
Nothing is claimed when FCM is not configured: a recorded push nobody received
would make the report lie. A day goal's sessions are the ones on the venue
day its window ends on, while its window may start earlier, because holding
day 2 has to start on day 1.

**A room steering cannot see is steered to a lower fill.** A session with scanning off has no live occupancy and no
scanned history to calibrate its forecast (on the stand-in the simulator expected ~55 in one and 122
came), so `roomTarget` is `(capacityTarget − unscannedMargin) / forecastErrHigh` (0.75 / 2.2) for it:
steered only while the forecast's high end stays under 75%. `steerUnscanned: 0`
keeps such rooms out (on by default since 2026-10-21, user decision). A steward marks any
room full from the staff app (`POST /sessions/:id/room-full`); `room_full` makes its target 0. Stored caps change only when
they are recomputed (a goal write or Simulate). Every push and every +0.2 bonus
checks `roomForNudges` (expected crowd plus followers under target), not just the nudge cap. A digest's
impression row only references its first session and is never counted as a nudge.

**Honest by design** (§1 of the plan):
- no labels on steered items;
- no scarcity, countdowns or invented counts;
- a missed day is never worded (`streakDays` has no "broken" field to word
  it with, and `test-steering-push.mjs` checks the words);
- social proof only from real counts of ≥10 people of the viewer's own type
  (both the "saved or attended" line and the two-hour line), and a running
  room is judged on who is inside;
- bonus points are never announced before a check-in;
- a stand's wait is shown only when its queue has a round clock.

**Paid boosts come after the organizer** (P4). A `steering_boost` entitlement on
an exhibitor package is a boost (`steering-boosts.js#activeBoosts`); no goal row.
`chooseSteered` serves a boost only when no organizer goal has an eligible item,
and picks among boosts by `boostPriority` = bid × the event's follow rate ×
ψ(spent/budget) (Mehta et al.); a stand's own rate rewarded visits that would
have happened anyway. The fence still holds: a boost can only reach
people the stand is already relevant to. A lookalike (Jaccard ≥ 0.30 to the
stand's 4–5-star leads, never on gender, governorate, ID or age, and only once
the stand has 5 such leads) lowers the relevance floor for that stand by `lookalikeFloorRelax`
(0.1), never the candidate set. That bound is why a boost sold in visits mostly cannot be
delivered (3–8% of a 30-visit budget on the stand-in), so the report and the
portal show **"Can reach"** (`steering-sim.js#boostReach`, adoption ×
`boostExposure` × relevant people) beside the budget. Per-boost lift is never
readable at one event (holdout arms of 0–8). `labelPaid` (off) is decision 1's
hidden switch: the paid pick carries `featured` and the app says "Featured". An
exposure floor gives a stand shown under half the mean today +0.1, only if it
already has a reason.

**Steering also re-orders two other surfaces, never adds to them** (after release). The Home rails
(Highlighted sessions, Exhibitors) send their ids to `POST /api/feed/promote` and get at most one of
them back to show first. People for you (`steering-feed.js#steerPeople`) lifts everyone
doing a goal action to the top, with that action in the present tense ("In X now", "Attending X
at 14:00", "At X now", "Meeting X at 15:00"), when at least `peopleProofMin` (2) are. The pool is the
viewer's ties (connections, delegation, shown first even with no shared interest: Bond et al. 2012)
plus anyone the recommender gives a reason for across the whole directory, only people in the
directory with `registrants.activity_visible` on (migration 103, default on, an opt-out in the app's
profile).

**Same-day rules** (research in `docs/STEERING_REPORTS.md`): `soonness` weights a goal session starting
soon over one later (e^(−min/90), floor 0.3); session pushes go only to people scanned in today (door
or session; unfiltered where nobody is) and never to someone in a room that runs past the target's
start; a card may say "N people saved this in the last two hours" (≥ 10, under the fill limit). This publishes where a named person is: the user's decision, made
knowingly. Both go through `decide()`, the feed's own decision path, and keep one highlight per
person per day so Home opens do not use up the per-day steering cap.

**P5 learns only what the logs can say.** Position bias is measured on steered
cards, whose position is randomised over `steeredPositions` (organic logs mostly
measure that the first card is the best match), and is shown on the report; it
does not correct the follow rate, which randomisation already leaves unbiased.
`multiAction` (on since 2026-10-21, user decision) orders the organic feed by one value from the event's own
action rates (attend, save, book, minus dismiss, weights ∝ 1/mean rate) instead
of the 2:1 interleave, once the event has logged `actionMinShown` (500) organic
cards; until then the interleave, because on priors alone the value is r̂ alone
and session and stand r̂ are on different scales. Its rates are debiased by
position, and it applies to a per-person `multiActionShare` (half) so the
report's `feed_order` test can say whether it helps. Team points are **delegations only** (`leaderboard.js#teamBoard`,
`group_leader_id`): the mean of the listed members, three or more; company is
free text, and matching on free text is matching on spelling.

## Steering v2: high-value people, personal bonuses, treasure hunts

Migration 104. `docs/STEERING_V2_PLAN.md` is the spec and its changelog the
departures. Every rule of v1 above still holds; the three additions go
through `steering-feed.js#decide`, so the fence, caps, rooms and holdout are
the same code.

**A high-value person is a reason, never a candidate.** `steering_vips` is the
organizer's mark (registrant, speaker through the registrant with their email,
or a stand's staff). The mark is the whole decision: the person is not asked,
and their own `networking_opt_out` / `activity_visible` are the consent
(user decision). `steering.js#vipRelevance` scores a marked person for THIS
viewer from a shared interest, a tie, or a session/stand already in the
viewer's organic list; no reason, no line. `vipOn` attaches the best one to a
card already in the list, and `vipFloorRelax` lets that card be steered a
little below `thetaMin`, the lookalike rule's shape: the floor moves, the
candidate set never does. One marked person is proof enough in People for you.

**A personal bonus is frozen on the impression that offered it**
(`steering_impressions.bonus_points`), so there is still no ledger:
`leaderboard.js#BONUS_SQL` pays it when the check-in or stand scan happens
after the offer, `max` per item, never for a shadow row, never for a paid
boost. `bonusRate` is 0 (off) by default: turning steering on must not start
paying points. `bonusDayCap` caps offers, so earnings are capped too.

**What the card says is randomised per card, not per person**
(`steering_impressions.variant`): the VIP line shown or withheld, "+x for
you" shown or paid as a surprise, each a stable `coin()` per person, item and
day. A holdout arm at one event is 8–50 people; a card arm is hundreds, which
is the only way either question gets an answer at one event. The report's
`experiments` block reads it.

**A treasure hunt is ordered evidence that already exists.** `hunt.js` (pure):
step k counts only for a staff-asserted scan after step k−1 (`walkSteps`), a
place is never used twice, and `shapeRun()` is the one place a run becomes a
payload — it never carries a later step, the call trivia's `shapeQuestion`
makes. `hunt-plan.js` (pure, import-free) orders the unrevealed tail: a beam
DP over task orders with session time windows, "any of these" pools, locked
positions, goal swaps that REPLACE base tasks (the length stays the
organizer's), and a cost per metre walked away from a pending goal, which is
how the steps before a far goal walk the person toward it. `hunt-load.js` does
the I/O; steps shown never change, except a session step whose start passed,
which is replaced, never failed.

**The prize race is ranked by the finishing scan, not by who opened the app.**
`claimPrizes` first records every open run (no re-plan; that is the slow
part), then under a row lock on the hunt hands ranks out in `completed_at`
order; the partial unique index on `(hunt_id, prize_rank)` is the backstop.
Plans differ per person, so a capped race is not equal for everyone; that is
the user's decision, and the organizer's live view shows the spread of
finishing estimates. Milestone pushes ("3 of 10 prizes claimed") are four per
hunt at most, claimed by a `hunt_milestones` row before sending.
A hunt with no points of its own is worth the event's `point_values.hunt`
(`hunt-load.js#huntPoints`, the rule `HUNT_POINTS_SQL` pays by); the organizer
sets it on `hunts.html` or the leaderboard page.

**Steps pay, halfway has a prize, goals go late** (migration 108, from
`docs/behavior/HUNT_PASS_RESEARCH.md`). `hunts.step_points` pays every step
as its scan happens, finished or not, in the same `HUNT_POINTS_SQL`; a
head-start step earns nothing, or that coin's arm would be paid for being in
the experiment. `hunts.midway_prize` is claimable by EVERY hunter once
`hunt.js#midwayAt(total)` steps are done (5 of 10): no race, one
`hunt_runs.midway_claimed_at`, set when the desk taps Given on the hunter's
phone (a shortcut, not a staff scan). The planner aims steering's goals over
the back half: goal j at `half + j × (total − half) / goals`, a cost per step
early and per step the next goal is overdue (charged as it passes, or the beam
keeps the plans that put goals off). The beam also keeps the best plans per
set of goals placed: without that, a goal session that only fit early was
pruned every time and silently dropped.

**Session pushes carry the VIP line too** (`steering-push.js#pushVipsFor`): the
same `scoreVips` the feed uses and the same coin key as that day's card, so the
person sees the line on a push exactly when they would on the card, and the
arm is written to the push's `variant`.

**A hunt step weighs as several feed nudges.** A hunter must do it to go on,
so `limitsFor` counts a 'hunt' impression at `huntFollowPrior / adoption`
feed nudges against the item's cap; `huntGoals` picks swaps through `decide`
with that weight and logs shadows for the holdout, whose plans keep the base
tasks. The sweep (`advanceHunts`) rides `/internal/cron/steering-pace`.

## Trivia

Migration 090. The organizer pushes a question with three answers; whoever
answers it correctly before the countdown runs out earns points on the same
leaderboard everything else feeds.

**It is an announcement with a right answer, and that is the whole build.** The
audience, the best-effort push and "the row is the message" are 041's, copied
into `routes/trivia.js` as two routers in one file. The question with three
options and an Arabic list matched **by index** is `survey_questions`' (033),
read back through the same `localize()` + `options_display` block
`routes/surveys.js` uses. The points are one more grouped count in
`leaderboard.js`. Nothing about the organizer's page, the CSV or the attendee's
board changed, because all three are driven off `ACTIONS`.

**It is not a poll, and that is the one reason it is not a `surveys` row.** A
live poll has no right answer, and its whole job is to be rendered to the room —
putting `correct_index` in that table would have put a secret in the one place
designed to be published. So the secret lives here, and **`shapeQuestion()` is
the only place a row becomes an attendee payload**: `correct_index` is in it
once this viewer has answered or the countdown has closed, and never before. It
is pure, both callers use it, and `scripts/test-trivia.mjs` asserts the
open-and-unanswered case directly — the same call `routes/review.js` makes about
blinding in SQL rather than in a template.

**The countdown is server-stamped.** `closes_at` is written when the question
goes out, never by a client, so three hundred phones count down to the same
second and one that reconnects mid-question lands on the right one; the feed
carries the server's `now` so a phone can correct its own skew. Same rule 089's
rounds and `judging_slots` follow.

**One answer per person, and the PRIMARY KEY is what enforces it.** A retry off
bad hall wifi gets its own first answer back (`ON CONFLICT DO NOTHING`, then
read it) rather than an error or a second score — the property `judge_scores`
has, for the same reason. `correct` is **stored**, graded once against the
`correct_index` in force at the time: an organizer fixing a typo in the answers
a week later must not silently revoke points that have been on the board since.

**A question may be worth its own number**, which is the `fixed` path
`sessions.points` (071) already built — `sum(coalesce(q.points, $2))` in SQL,
passed to `scoreOf` as a replacement for count × weight. NULL means the event's
`trivia` weight. Only correct answers are counted at all.

Sending has two doors and one implementation: the Send button and a `send_at`
sweep both call `sendQuestion()`, whose `WHERE sent_at IS NULL` is the claim, so
a Scheduler run racing an organizer's click still sends once.
`dispatchDueTrivia` rides the existing opportunistic sweep and
`/internal/cron/dispatch-trivia` — which means a **scheduled** question is only
as punctual as that sweep, and a drop timed to a keynote should use the button.
Once a question has been asked, its answers, its correct index, its clock and
its points are frozen; the wording and the Arabic stay editable, because a typo
everyone is reading is worth fixing.

The organizer's page is `trivia.html`; the app's tab is derived like every other
one — it exists once a question has actually been sent.

## The seating plan

Rooms, the tables and rows in them, and who sits where (032, extended by 080).
Geometry is `{x,y,w,h,rot}` as PERCENTAGES of the canvas, the same contract the
floor plan uses, so what an organizer drags is what an attendee sees.

**Seat numbers are ABSOLUTE, not 1..n.** `seating_groups.seat_start` (080) is
what lets a hall have two "Row S" — the first 1..20, the second starting at 21 —
and it is a column on the group rather than a rendering rule because
`SEAT_LABEL_SQL` is `label || seat_no` and that string is printed on badges and
in emails. Absolute numbering means those three queries did not change at all.
`firstSeat()`/`hasSeat()` in `seat-layout.js` are the only place the arithmetic
lives. The rule that makes it safe is a **constraint, not a check**: an
`EXCLUDE USING gist` refuses two groups whose label AND seat range overlap, so
"S21" can never name two chairs, and two organizers adding Row S at the same
moment cannot both compute 21.

**`seat-layout.js` is where a seat IS and what it LOOKS like**, and
`seat-decor.js` is everything on the plan that is not a seat. Both are
import-free, served to the browser over `express.static`, imported by the editor
(`seating.html`, a module for exactly this reason) and by
`seating-renderer.js` on the server. Same rule as "there is ONE plan renderer":
a chair drawn twice is an editor that lies about the room. The per-group knobs
(`style` jsonb: `gap`, `curve`, `seatSize`) emit nothing when unset, so an
untouched plan renders as it always did — the same ratchet `KNOB_CSS` keeps.
A curved row needs the box's pixel aspect, because x% and y% are measured
against different edges; both renderers compute it, nobody else has to care.

**A face is gated on exactly the decision a name is.** `loadSeatingPlan` blanks
`photo` and `name` together, so `lookup` mode shows a taken chair and nothing
else, and the only person on the board is the one holding the `?t=` link. The
avatar markup is built server-side so `initialsOf()` has one caller per renderer
rather than a copy inlined in the client string.

**`hide_layout` publishes the venue's own drawing with the people on it.** An
organizer lays seats over their background, then switches the layout off: boxes,
labels, decor and empty chairs go, occupied chairs stay. The editor applies the
same `sp-bare` class the public page will, with a local "show it while I edit"
override — the column is what gets published, so the switch cannot mean one
thing in the editor and another on the plan.

**Reading a plan file proposes, never inserts.** `seating-vision.js` reads a PNG
or a PDF (one Anthropic call, PDFs as a `document` block so nothing has to
rasterise) and answers with rows drawn on the canvas in outline; `detect` and
`import` are two endpoints because what lands in the database has to be what the
organizer looked at, and `import` re-validates exactly as a manual create does.
`sanitizePlan()` is the fence and is pure — a kind that is not in `DECOR_KINDS`
is dropped, a seat count is clamped, the answer is capped — so
`scripts/test-seating-vision.mjs` asserts it with no database and no API key,
the same split `match-tagger.js` uses. The upload is multipart because
`express.json()` is mounted globally at its 100kb default.

**Bulk creation needs bulk deletion, and the undo is the selection.** `import`
returns the ids it made and the editor leaves them selected, so the answer to a
bad read is the Delete button already on screen. One `bulk-delete` endpoint
takes groups and decor together because a canvas selection is a mix of both,
matches ids against `room_id` so a guessed id from another event deletes
nothing, and asks the same "someone is seated here" question a single delete
does — once for the batch instead of 240 times. A plain click never clears a
selection; only the Clear button does.

## The booth Designer

`floor-designer.js`, opened from the Floor plan tab of `exhibits.html`. A
full-screen editor laid out like the floor plan designers organizers already
know (`docs/FLOORPLAN_PARITY_PLAN.md` section 4): tools down the left, actions
across the top, properties on the right, zoom bottom-left, grid and snap
bottom-right.

**It is a second pair of hands on the same booths, not a second editor.** A
classic script that reads the page's own `state`, `api`, `loadEvent` and
`boothModal`; every change is a PATCH to `/booth-units/:id`, and geometry stays
`{x,y,w,h,rot}` in percent of the hall. No new endpoint, no new column. The
inline plan and the 3D view are untouched and redraw when it closes.

- **Metres on screen, percent in the row.** `fdScale(hall)` is the only
  conversion, because x% and y% measure against different edges. The grid, the
  size fields and the snap are all in metres off `plan_width_m`.
- **A new booth is born with a throwaway code.** The bulk route can only name
  `prefix + number`, so a booth is created as `new-<n>` and renamed in the PATCH
  that places it; `fdNextCode` continues the neighbour's own series and keeps
  its zero padding.
- **The arrows do not snap.** They make a same-sized stand that TOUCHES its
  neighbour, which a snap to the grid would pull away.
- **Undo covers geometry only.** Deleting clears the history, and the delete
  confirm says it cannot be undone. The server still refuses to delete a booth
  that is held or sold; the Designer filters to available/blocked first.
- **Bulk rename stops at a taken number** rather than swapping two booths.
- The dashboard nav is hidden while it is open (`shell.js` sits at z-index 500,
  above the page's modals at 60; the Designer sits under the modals at 50).

**An L-shaped stand is a box with a corner cut out** (`booth-shape.js`,
import-free, served to the browser and imported by the server):
`geometry.cut = { corner: 'ne'|'nw'|'se'|'sw', w, h }`, fractions of the
booth's own width and depth. The bounding box never changes, so everything that
only knows `{x,y,w,h}` keeps working: `booth-3d.js` and the apps' own plan draw
the box. Everything that can draw an outline asks `boothOutline()`: the venue
package (so the navmesh lets people walk through the notch, and the feature
carries `properties.box` for label sizing), the Designer and the inline plan
(`clipPath()` on the box), and the old public plan (`loadFloorPlan` sends the
ready CSS as `clip`, built from clamped numbers by `cleanCut()`, never from the
row as stored). One cut corner, not a free polygon. Set from the Designer's
Shape field.

Not in it, on purpose: shapes, text, icons, layers and the opening view belong
to the building and live in the venue editor (`venue.html`).

**The venue editor's editing verbs** (`venue.html`): undo/redo, copy/paste,
rotate 15°, flip, align, nudge with the arrows (0.5 m, Shift 0.1 m), select all,
lock, and "Set as opening view", on the toolbar and as Ctrl+Z/Y/C/V/A. Undo is
a snapshot of `S.features` per step (60 kept); on undo, every level whose shapes
differ is marked unsaved, so Save writes what is on screen. A drag of vertices
is one step, not one per vertex. A locked shape (`props.locked`) selects but
takes no handles, and is skipped by delete, nudge and every arrange verb. Save
reloads the level from the server and clears the selection, as it always did.

**Drawing by hand** (2026-11-17, `venue-shapes.js`, import-free, held by
`test-venue-shapes`). Everything it makes is stored as a plain GeoJSON
geometry, so the navmesh, the package and the apps never learn that a polygon
was once a circle or a curve.

- **The transform box.** A selection gets eight scale handles and a rotate
  knob (Shift: proportional / 15° steps). One shape keeps its own angle in
  `props.rot`, so a turned rectangle keeps a tight box; that is the only thing
  `rot` is for. Terra Draw still owns the vertices (reshape) and the drag of a
  single shape; the box's handles sit a few pixels outside it so the two never
  overlap. Halls and seating rooms keep their own move/turn handles, now with
  a scale knob on every corner.
- **Shapes** (circle, ellipse, half/quarter circle, leaf, …) are dragged out
  as a box; **the pen** is the desktop pen tool: click a corner, drag a smooth
  point, click the first point to close (a shape) or Enter (a wall). Curves are
  sampled into points on finish; they are not re-editable as curves.
- **Colours**: `props.fill` / `props.text_color` on a shape, `venue_levels.background`
  (128) for the floor, all `#rrggbb` (the server drops anything else) and drawn
  by the public viewer too.
- **Images** are `feature_type 'image'`: a 4-corner ring in the picture's own
  order plus `props.crop` fractions. The URL must be one of ours
  (`POST /venue-levels/:id/images`, checked against `assetUrlBase()`), because
  every visitor's browser fetches it. A crop is a canvas copy made in the
  browser; nothing is re-uploaded. Images do not block routes.
- **Test a route** (venue mode): `POST /venue-levels/:id/navmesh` builds the
  mesh from the shapes on screen, saved or not, with the publish code; A* and
  the funnel run in the page through `wayfind.js#meshRoute`, and the route
  redraws as shapes move.

**The level is the floor** (same day, the organizer's call): `walkableArea`
starts from the level's whole rectangle; walls, obstacles, booths, seat groups,
closures and units of a non-walkable category are carved out. Units no longer
bound where people can walk, so a level needs no traced corridors to route. A
venue that relied on units as its outline routes across untraced space after
its next publish unless walls or obstacles close it.

**Rooms are entered through doors** (2026-11-18): a walkable unit's outline is
a 0.2 m wall in `walkableArea`, with a gap wherever an opening (a door line,
or a door point, 1.2 m) crosses it, so routes go round rooms and in at a door.
A unit with no door is solid (the route stops at its edge) unless a booth, seat
group or another unit sits inside it: that is a hall drawn without doors and
stays open floor. `buildNavmesh(area, features)` tags each triangle with the
walled room its centre is in (`mesh.r`, innermost; `mesh.rp` is each room's
enclosing room), and `meshRoute` crosses only the rooms the walk starts or
ends in and their enclosing rooms: never another room, door or not. When that
finds nothing (a room reachable only through another), it falls back to the
unrestricted route. The mesh also splits T-junctions, so a doorway in a wall
always connects to the corridor triangle beside it. The viewer's Amenities menu lists amenities and rooms whose
category or icon is one (a toilets room with the WC icon), never plain rooms.

## The venue map and wayfinding

Migration 081. The building itself, above the two plans that were already here:
the **floor plan** is booths inside a hall, **seating** is chairs inside a room,
and neither answered the question somebody standing in the lobby actually asks.
All three now sit under one **Venue** group in `shell.js`'s `SURFACES`, and Floor
plan is a deep link to `exhibits.html?tab=floor` — `currentKey()` reads that
param, or the child could never highlight.

**A pin is drawn by `seat-decor.js`, not by a second catalogue.** `venue-map.js`
is `DECOR_KINDS` plus one kind, and `stairs_up`/`stairs_down`/`lift` were added
to `seat-decor.js` itself so the seating plan gets them too. What the venue map
adds is the `link` column: `{to, id}` over five targets, resolved to an href by
**one** `pinHref()` so the editor's picker, the public page and the app cannot
disagree. `url` drops anything that is not plainly `http(s)` or a path on this
site — a pin is authored content, and `javascript:` in an href is the one way a
link becomes an injection.

**A corridor is a pin, not a third table.** `kind='aisle'` with
`{points:[{x,y}…]}` in the same jsonb `geometry` column — the reason 080 gave
for `seating_groups.style`, and it means a corridor inherits the selection, the
bulk delete and the undo a label already has. The cost is one branch in
`cleanGeometry` and a `kind === 'aisle'` filter where the two draw differently;
neither is a privacy fence.

**Two new tables rather than `seating_rooms.kind='venue'`,** for the reason
`exhibitor_orders` is not `orders`: `loadSeatingPlan()` decides whose name and
face get published, and it must never grow an "unless it is a venue map" branch.
Sharing would have put a `kind <> 'venue'` fence in six queries including that
one, forever.

**`hide_layout` here means something different from seating's.** There, the
drawing and the empty chairs go and the people stay. Here the drawing goes and
the **link stays**: `.vm-bare` blanks a pin's glyph and keeps its hit box, so an
organizer lays pins over the venue's own plan, switches the layout off, and
publishes something that looks untouched and is entirely clickable.
`test-venue-map.mjs` asserts that by parsing `PIN_CSS` rule by rule — matching a
substring would let the `.vm-pin > *` rule satisfy a test written about
`.vm-pin`, and telling those two apart IS the feature.

**`wayfind.js` is the pathfinder and it is pure** — no imports, no pool, no DOM,
the same split `matchmaking.js` and `leaderboard.js` use, so
`scripts/test-wayfind.mjs` asserts every route with no database. The model is
[ExpoFP](https://expofp.com/pages/wayfinding)'s, which is the category standard:
lines drawn along the corridors become a graph, and a destination joins it by
dropping a perpendicular onto its nearest line — which is why nobody draws a
stub to each booth. Two departures, both deliberate:

- **Near-misses weld.** ExpoFP *requires* the drawn lines to overlap so their
  ends stick out past whatever they cross, and a network that merely nearly
  touches is broken. Here an endpoint within `EPS` of another line splits it and
  joins there, and `audit()` reports whatever is still not connected — on the
  organizer's screen, rather than on the day.
- **No GPS and no indoor positioning.** A start point is picked, or arrives as
  `?from=<pin id>` — a QR taped by a door, or the URL a kiosk is frozen on. A
  wrong blue dot is worse than an honest picker.

Everything is a percentage of the canvas, so **x% and y% measure against
different edges** and every length is aspect-corrected before it becomes a
weight — the same trap `seat-layout.js` documents for a curved row. Lengths come
out in % of canvas width, which `plan_width_m` turns into metres and `WALK_MPS`
(5 km/h, ExpoFP's figure) into a time.

**A map bound to a hall or a seating room is what routes to a chair.**
`venue_maps.hall_id` / `seating_room_id` make the map an OVERLAY: it borrows that
plan's drawing and lives in the same percentage space, so a corridor drawn over
it ends at booth `C14` or row `S` with no coordinate translation at all. It
never owns those rows. The public loader gates those destinations on that plan's
OWN publish switch — binding a map to a hall is a drawing decision, not a
decision to publish the hall.

`routes/venue.js#loadVenueMap` is the one loader behind the JSON API, the
`/venue` page and the app. It **resolves a link's label from the row it points
at**, never from what was typed when the pin was made, so a renamed ballroom
renames every pin, and a deleted target drops the link rather than leaving a
button that goes nowhere. `routes/venue-admin.js` is the fence: an id naming a
seating room, a hall or another map must belong to THIS event, the same check
`real-estate-admin.js#validateHotspots` makes.

`venue.html` is the editor. Its **Check the network** button runs the same
`audit()` the routing runs on and names the islands and the destinations that
are off the network; **Test a route** draws the real answer with the real
distance. A wayfinding network that is wrong is invisible until somebody is lost
in it, and those two buttons are what make it visible. A PDF background is
converted to page 1 as a PNG **in the browser** (pdf.js from a CDN, as
`page-editor.html` loads Sortable): architects send PDFs, the asset pipeline
stores images, and there is no queue here — the same call `estate-optimize.js`
makes about where minutes of CPU belong.

Not in v1: turn-by-turn text; step-free route variants; routing *across* two
maps through a stairs pin (`link.to='map'` already carries the edge — only the
two-graph join is missing); per-corridor walking speeds.

## Venue Maps 2.0

Migration 091. `docs/VENUE_MAPS_2.md` is the plan and `docs/VENUE_MAPS_2_SPEC.md`
the contract (frames, package shape, module signatures, endpoints). An event
with a built package (`event_venues.package`) gets the new viewer at `/venue`;
anything else keeps the 081 maps above — two systems coexist, decided per
request, like `hasSectionPages()`.

**One frame: level metres**, origin top-left of the level's plan, y DOWN — the
percent canvas × `width_m`. A tenant venue owns buildings → levels → features
(the draft). Halls and seating rooms are **placed** on a level with a
similarity transform, so `event_booth_units` stays the only booth table and
`exhibits.html`/`seating.html` never changed. Lng/lat is derived through a
6-coefficient affine per level (`georef.js`); an unanchored level still routes.
**No PostGIS**: geometry is jsonb and every operation is pure JS, because
`CREATE EXTENSION` could not be verified against the production migrate user.

Publish snapshots a venue into `venue_versions`; an event pins a version and
`venue-build.js#rebuildEventPackage` (the ONE loader) builds the fenced event
package — base + placed booths/seat groups + closures + anchors + beacons +
navmesh (`navmesh.js`, earcut over polygon-clipping). Phones fetch it by ETag.
Every writer that changes what a package carries calls the rebuild; the three
publish switches on `PATCH /events/:id` do too.

Phones route and position **on the device**: `wayfind.js` v2 (navmesh A* +
funnel + connectors), `georef.js` and `locate.js` (particle filter) are
vendored byte-identical into both apps, as is the native `evenclo-sensors`
Expo module — `test-wayfind.mjs` holds all of it. "You are here" comes from
sign QRs (`/venue?from=<anchor code>`) and from scans that already happen,
derived by `venue-fixes.js` (leads, activity starts, perks, session scans, and
a door desk whose anchor code is written into `checkin_scans.gate`) — no
location log. A data-only push (`sendPush` with no title/body) wakes the app.

Privacy is a query rule: `venue_position_samples` is only read behind
`HAVING count(DISTINCT pseudo_id) >= K_ANON`, `/api/me/fixes` is keyed on the
viewer alone, and a location share needs an accepted connection or a
confirmed meeting — `test-location-fence.mjs`. Analytics, proximity and sharing
are off by default and each also needs the attendee's own consent in
`registrants.consent_log`.

**The viewer is also the exhibitor directory** (migration 121,
`docs/FLOORPLAN_PARITY_PLAN.md`). The layout is the one trade-show visitors know
from other floor plans: a full-screen map with a floating search pill, a row of
chips with counts, and a card that is a left panel on a desktop and the bottom
sheet on a phone. Who is on each stand is **not in the package**: the viewer
fetches `/api/floorplan` (`routes/floorplan.js#loadFloorPlan`, the loader the
floor plan and the app already share) and joins it to the package's booths by
id. A profile edit therefore never rebuilds a package or wakes a phone, and with
the directory missing (offline, or `floorplan_public` off) the map still draws
and routes. Fences worth knowing:

- **Categories are names, not rows.** `events.exhibitor_categories` is the
  organizer's list (`[{name, colour}]`, `Group/Name` groups them);
  `exhibitors.categories` holds the names picked. The portal PATCH filters to
  the offered list; the organizer's PATCH does not.
- **`featured` and `advertise` are the organizer's alone.** Only
  `PATCH /dashboard/api/exhibitors/:id` sets them; `normalizeProfile()` does not
  return them, so the portal cannot.
- **Booth labels carry their own zoom.** Each booth is two points in the `blab`
  source with `mzc` (its number fits) and `mzl` (a logo or name fits), computed
  from its size in metres, so a big stand is named before a small one. Logos are
  canvas-drawn map images; a bucket without CORS leaves the name instead.
- **Dimming is a mask with a hole,** not an overlay: the selected stand is cut
  out of the `dim` polygon so its own logo stays at full strength.
- **Saved and Visited are `localStorage`, ids only.** No time, no position, no
  request: a shortlist, which is why it sits outside `test-location-fence`.
  `test-venue-viewer` holds that shape.
- **Never pass `padding` to `easeTo`.** It stays on the map and every later
  `fitBounds` adds its own on top; `focusOn` uses `offset`.

**The viewer's layout** (2026-11-17, after a reference screen the organizer
supplied): a navigation bar with the event, one search box (exhibitors, booths
and product names) and a level picker; four filters (Exhibitors, Sessions,
Saved, an Amenities menu) with the count inside each; level, zoom and "Find
me" together bottom-right. "Find me" goes to the visitor's chosen or scanned
start, or asks for one: the map still never guesses a position.

- **Opening a place never zooms.** The map slides only if the place is off
  screen or under the panel. A tap on empty floor closes the card.
- **The open place** is filled in the event colour under a flag naming it
  ("Hall 1 · Booth A2"); the rest fades towards the page colour.
- **Contact rows** are `exhibitors.public_contact` (migration 129: email,
  phone, website, address, each checked for shape in `normalizeProfile`), then
  the profile's links. Entered for the public by the exhibitor (portal) or the
  organizer (listing modal). The applicant's `contact_email`/`contact_phone`
  stay private and are never copied into it.
- **Sharing a stand** gives `/venue?to=booth:<id>` (or `/floorplan?to=`, plus
  `&co=` on a shared stand): the map opens framed on it with its card open,
  the one time the map zooms by itself. A sheet offers Copy and the usual
  networks; nothing is fetched from those networks until the visitor clicks.
  The server answers the same URL with a preview card
  (`routes/floorplan.js#boothShareMeta`, same reveal rule as `loadFloorPlan`),
  and `/floorplan?to=` skips the CMS wrapper, which would drop `to`.
- **Sizes follow the floor.** Logos are always drawn, in metres; text and
  point icons scale from the fit zoom and drop out when too small to read.
- **Point icons** come from `venue-icons.js` (import-free, drawn by us), the
  same set the venue editor's point tool offers as a palette.

**One map everywhere** (2026-11-17). Wherever a booth is shown it is this
viewer or the apps' drawing of the same package, never a second plan:

- **Attendee app:** the Venue tab exists and draws the new map whenever there
  is a package to draw: a published venue, or a published floor plan's halls
  (`routes/attendee.js#loadBootstrap` sets `venue.v2`; the app falls back from
  `/api/venue/package` to `/api/floorplan/package`). The exhibitor screen's
  "Find them" opens that map on the stand; its small embedded plan is gone, as
  is Explore's. The 081 screen remains only for an event with an 081 map and
  neither of those.
- **Staff app:** `GET /events/:id/venue-staff` answers the halls package when
  no venue is pinned (unfenced, for build-up), so the hub draws the new map.
- **`/floorplan` draws the whole venue** (2026-11-22) whenever one is pinned,
  browsing and picking alike: `/api/floorplan/package` serves the stored
  package, or builds one per request with the booths shown while
  `floorplan_public` is off and a vendor is picking. It needs only the floor
  plan's own switch; `venue_map_public` still gates `/venue` and
  `/api/venue/package`. No venue pinned: the halls on their own, as before.
- **Selling a booth:** the apply form's picker (`/floorplan?pick=`) and stand
  preview (`?booth=`) were already this viewer. The exhibitor portal now shows
  each booked stand in the preview and links the full map opened on it, each
  behind `/floorplan`'s own gate. The organizer's Floor plan tab is the layout
  tool (inline plan, 3D, Designer) and is not a viewer.
- **The stand preview frames its stand** (`frameOn`) and draws no flag: a tap
  never zooms, but a page that is about one stand should.

**The programme is on the map too.** The viewer reads `/api/agenda` (the loader
the agenda page and the app share) and matches each session's free-text `room`
to a room drawn on the map by name, through search's own `norm()`, in either
language. A session whose room is not on the map is left out: a row that cannot
be walked to has no business in a map's list. Times use the event's timezone,
never the phone's. Not in pick mode.

The organizer picks them in the venue editor (opened from an event): a named
room's inspector lists the event's tracks and sessions, any session type, and
ticking one PATCHes that session's `room` to the room's name through the
normal `/sessions/:id` route. There is deliberately no second table: `room` is
what the agenda, the apps, the room card and `venue-fixes.js` already read. A
track is a shortcut for its sessions as they are now, not a standing rule.
Renaming the room offers to move its sessions to the new name, because the
match is by name.

**Several exhibitors on one stand** (migration 124, `booth_co_exhibitors`): a
pavilion, a distributor and its brands. Its own table, never a second
`exhibitor_packages` row: that table is the SALE (one per booth, by a unique
index) and every sales query reads it, so sharing a stand can never sell it,
hold it or change its status. The holder still comes from `exhibitor_packages`;
the others are listed by the organizer in the Designer ("Also on this stand",
`PUT /dashboard/api/booth-units/:id/co-exhibitors`, every id checked to be an
active exhibitor at that booth's event). `loadFloorPlan` sends them as
`co_exhibitors`, shown whatever the stand's status because listing them is an
explicit choice (a pavilion is often a blocked stand). The viewer gives each
company its own list row and card; a stand's card links to the others.
`/venue-staff` sends their names so the staff app's search finds them. The
attendee app's own exhibitor directory (`/directory`) does not list a
co-exhibitor's stand yet.

**The opening view** (migration 125, `venue_levels.viewbox`, `[x0,y0,x1,y1]`
level metres): set in the venue editor from what is on screen, carried into the
package by `buildVenueVersion`, and used by the viewer and the attendee app as
the first fit and the fit button. Like everything on a level, visitors see it
only after a version is published and pinned.

**Map label fonts are ours** (`glyphs/`, the `/glyphs/:stack/:range.pbf` route
in `server.js`, `glyphs/README.md`): Noto Sans Regular and Bold, only the
ranges the viewer draws. A range we do not ship is answered with an empty,
valid PBF, never a 404: MapLibre fails a label tile on a missing range. Both
the viewer and the venue editor use it; nothing is fetched from MapLibre's demo
server any more.

**`/floorplan` is the venue viewer, always.** `floorplan-renderer.js` is gone;
`test-floorplan` fails if it comes back. Same URL, so the Floor Plan section,
old links and a CMS page keep working. Which package it draws:

- the event's published venue package (`/api/venue/package`) when it has one
  and both `venue_map_public` and `floorplan_public` are on;
- otherwise its halls on their own (`/api/floorplan/package`,
  `venue-package.js#hallsPackage`): each hall an unanchored level of its own
  width, built per request from `loadFloorPlan`, so the reveal rule is the one
  `/api/floorplan` applies. Gated like `/api/floorplan` (`?pick=1` on
  `floorplan_in_apply`). Not `/api/venue/package`: the apps read that one, and
  their venue screen stays a venue's. A stand with no geometry is not on it
  (the old plan listed those as chips).

Its modes: browsing; **pick** (`?pick=`, below); the **single-stand preview**
(`?booth=<id>`, iframed above the application form): `body.vv-solo` hides the
chrome, the stand is framed with its neighbours dimmed, nothing is clickable,
and with `floorplan_3d` it is that stand alone in 3D; and the **3D hall**
(`floorplan_3d`): a Map / 3D switch that mounts `booth-scene.js` over the map
with the directory's rows for the hall on screen (one hall at a time); a click
opens the same card. No WebGL falls back to the map.

**Picking a stand happens on the same map.** `/floorplan?pick=...` (the URL the
apply widget iframes, unchanged) serves the viewer in pick mode. The viewer
posts the same `evc-booth-pick` message and never calls a sales endpoint;
`/exhibit/apply` and `/exhibit/checkout` still re-check everything.

**Booth logos in the attendee app**: once a view is close enough for company
names, a stand whose company has an http(s) logo shows it on a white plate
(`src/venue/model.js#logoOf`, the directory from `GET /floorplan`). The staff
app keeps booth codes: staff find stands by number.

**Booths change under a built package** (migration 123). The booth routes in
`routes/packages.js` never rebuilt the package, so a moved booth stayed where it
was on the map until someone pressed "Publish event package". They now call
`venue-build.js#markEventPackageStale`: one UPDATE stamping
`event_venues.stale_since`, only for geometry, code, hall, create and delete
(price, specs and notes are not in the package). The package and meta endpoints
read through `freshEventVenue`, which rebuilds once when the mark is older than
`STALE_QUIET_MS` (30 s) and clears it. A mark, not a rebuild per write, because
laying out a hall is hundreds of PATCHes and each rebuild re-cuts the navmesh
and can push to every phone; in the row, not a timer, because a Cloud Run
instance cannot be trusted to keep one. The rebuild reads the mark before it
builds and clears it only if unchanged (compared as text: a timestamptz has
microseconds a JS Date drops), so a write landing mid-build is not lost. Who is
ON a stand never needed this: that comes from the directory, live.

**The streets around the building** (migration 122, `venue-surroundings.js`)
are our own copy of an OpenStreetMap extract, one row per tenant venue in
`venue_surroundings`. The organizer's "Street map" button in `venue.html` is
the ONLY thing that makes this server ask OpenStreetMap for anything: a
bounding box goes out (georeferenced levels plus 600 m, refused past 6 km),
the answer is reduced to roads, buildings, water, green, parking, rail and
stops with names only, and visitors are served that copy by
`/api/venue/surroundings`. It is not in the package, so refreshing it changes
no sha and wakes no phone. The viewer shows "© OpenStreetMap" whenever it
draws any of it; that credit is the licence's one condition and
`test-venue-surroundings` holds the two together. Ways only, no multipolygon
relations. An unanchored venue has no surroundings.

**Find your venue** (`venue-locate.js`) replaces control points for most
venues. The organizer types a name or address, or pastes a Google Maps link.
A link is read for its own coordinates (the dropped pin first, then the
camera); a `maps.app.goo.gl` short link is expanded by following its redirect,
to Google hosts only, and nothing is sent to a Google API. A name goes to
Nominatim and Photon side by side, merged, and the organizer picks from the
list: neither alone is reliable for venue names. `POST .../place` then fetches
the street map around the point and lays the plan on the building in it whose
floor area is closest to the plan's (within 150 m, within 4x), turned to the
outline's long side and, of the two ways round, the one nearer north-up. A
plan with a real scale keeps it; only an unscaled one takes its size from the
outline. With no outline the plan sits north-up on the point. Every level of
the building gets the same three control points, so floors stay stacked;
nudge buttons move and turn them together. Building relations are now in the
street map (closed outer rings only), because big venues are mapped that way.
Overpass falls back across three public hosts on 5xx; `OVERPASS_URL` pins one.

After **Publish version** the editor offers to pin the new version when this
event shows an older one of the same venue: publishing alone never moves a
live event, and that is how a georeference sat unseen on version 6.

**Styling, floor shape and chairs** (2026-11-18, migration 130):

- **Every shape, line, picture and icon has its own look** in `venue_features.props`:
  `stroke` (outline or line colour), `stroke_width` (px, 0–20), `stroke_opacity`,
  `opacity` (fill, picture or icon), and on a point `fill` (disc colour) and
  `size` (×0.3–6). `cleanStyleProps` keeps hex colours and clamped numbers only,
  because each lands in a paint expression. Unset means the map's own default,
  so an untouched venue draws byte-for-byte as before. The viewer reads an icon's
  look from its feature through the place's `feature_id`.
- **A level's floor can be any shape** (`venue_levels.outline`, a closed ring in
  level metres). It is made by drawing the shape with any tool and pressing "Use
  the selected shape" in the Level tab, and that shape stops being a feature. The
  navmesh walks inside it (`walkableArea`'s `outline`), the viewer fills it, and
  rescaling a level scales it. The apps still draw the rectangle.
- **A seating room is 20 m wide before its placement's scale**, in both the editor
  (`roomWidth`) and the package (`ROOM_LOCAL_WIDTH`). The package said 100, so every
  room's seats came out five times the size of the box the organizer had placed.
  Each placed group also brings its chairs, one `feature_type:'chairs'` MultiPoint
  per group from `seat-layout.js#seatPositions` (the seating plan's own positions),
  behind `seating_public` like the group. They are drawn but never route targets.
- **Seating rooms show in both tabs.** They belong to the event, but an organizer
  laying out the building wants them in view, so the Venue tab offers the same
  Seating panel when it is opened from an event.
- **A room can carry its own icon** (`props.icon`, a `venue-icons.js` key; the
  server keeps a plain word only). The viewer and the app draw it on the room's
  area centre with the name under it, a third of the room's short side across
  (0.5–6 m, times `size`), so it zooms with the room. The disc wears the room's
  `stroke`, else the event colour. The app's rule is `model.js#roomIcon`.
- **The editor works in screen axes** (`screenRot()`: the screen's "right" as an angle
  in the level). A selection's box, new rectangles, shapes and images, flip, align,
  nudge, paste offset and Shift-snapping follow what the organizer sees, because
  the map may be turned (streets) and the plan's own axes, or north, are not "up".
  The rectangle tool is our own shape drag, not Terra Draw's, which is upright to
  north. A new shape on a turned screen stores that angle as `props.rot`, so its
  box stays tight. A shape that has its own `rot` keeps it.
- **Alignment guides** (`venue-shapes.js#alignGuides`, like Canva's): while a
  selection or a placed hall/room is dragged, its screen-axis box's edges and
  centres line up with every other shape's, every other placement's and the
  level's own, and a magenta line spans the boxes that line up. The magnet
  button turns the snapping off (on by default, not saved); with it off, a guide
  shows only where things already line up. A single shape's body is dragged by
  our own loop (`beginMove`), not Terra Draw's (`feature.draggable:false`), so it
  gets the guides; its vertices and midpoints stay Terra Draw's (`onVertex`).
  Points still drag through Terra Draw and get no guides.
- **The grid** (toolbar toggle, off by default, `S.layers.grid`) is drawn over the
  level square to the screen, above the plan image and under the shapes. Its step
  follows the zoom (0.5 m up to 100 m, at least 14 px apart, at most 2000 lines),
  every fifth line bolder. It is only a visual aid: nothing snaps to it.
- **`background`** is a polygon kind in both tabs. It is drawn above the plan and
  under everything else. The navmesh doesn't carve it out, so it is walkable, and
  the public map and the app never take a tap on it (in the app it's a separate
  source with no press handler). In the editor it's picked only where nothing
  above it is hit.
- **An icon with no name is still drawn.** Only a named amenity becomes a place,
  so the viewer and the app also draw every amenity or opening point that has no
  place, as an icon you cannot open.

Routers: `venue-studio.js` (authoring, owner/admin), `venue-staff.js` (staff
app: walk-test reports, sign posting, beacon installs; checkin role too),
`venue-runtime.js` (public/attendee), `beacon-fleet-admin.js` (employees,
`admin-dashboard.html`). Plan import: `jobs/venue-import` is a Cloud Run JOB
(ezdxf, LibreDWG and poppler as subprocesses; never MuPDF — AGPL) that writes
its result to GCS, never the database; its Cloud Build steps are
`allowFailure` so an importer can never block an API deploy.

## Event mode and location trails

Migration 107. `docs/LOCATION_TRAILS_PLAN.md` is the plan and its §11 the
record of what was built. **No beacons to buy: staff phones are the
beacons.** A phone that stays in one place (the check-in desk, from the
desk picker; any spot, from the staff app's *staff phones* mode) broadcasts
an iBeacon under `venue-build.js#STAFF_BEACON_UUID`, gets a major/minor from
`staff_beacons`, and rides in the package's one `beacons` list beside the
fleet's. Staff then stand at each stand and record what they hear: those go
into **`venue_radio_observations`, the table the Wi-Fi self-calibration
already used**, keyed `ble:<major>:<minor>`, so `/venue/radio-map` and
`locate.js#wifi` match a place's fingerprint with no new code. A badge scanned
at a stand in the last minute makes the attendee's phone send what it hears
there, so the fingerprints follow the crowd through the day.

**Event mode is the attendee's switch, never the organizer's.** One consent
sheet (`evenclo-attendee/src/venue/EventMode.js`) is the only way it turns
on, from any prompt (the map's Start, a hunt's Walk there, the Me screen,
Your visits), and it carries the "Keep a record of my visits" toggle inside
it, never pre-ticked. It runs under the location foreground service with a
Stop action, and turns itself off after 12 hours or 30 minutes with nothing
placing the phone. Points, hunts, the leaderboard and everything else that
runs on scans stay open to people who say no: gating them on location would
make the consent bought.

**`venue_visits` is the one location table that names a person**, and
`scripts/test-location-fence.mjs` holds it: written only by `POST /me/visits`
behind `venue_trails_enabled` AND both the `event_mode` and `trail` consents;
read raw only by `/me/trail` (the viewer's own rows, no parameter); anywhere
else only through `HAVING count(DISTINCT registrant_id) >= 10`. Withdrawing
`trail` deletes the rows. `runVenueRetention` de-links 30 days after the event
ends by NULLing `registrant_id` and the registrant's `trail_key` together,
because a key left on the registrant would re-link the sequence. The anonymous
`venue_position_samples` table is unchanged and still cannot name anyone.

The organizer's four switches (busy areas, visit records, offers nearby,
location sharing) are on the venue editor's Event package panel and in the
events PATCH allowlist; before 107 the first three existed only as columns.
Steering does not read `venue_visits` yet: plan §7 says validate trail
presence against session scans first.

## The 3D property explorer

For real-estate events. A developer hands over GLB/glTF — one apartment, one
building, or a whole compound — and a visitor clicks a building to walk into it,
then a unit type, then reserves a specific apartment.

**Navigation is a graph, not a tree** (migration 056). A `real_estate_scenes`
row is one GLB plus everything authored against it: camera `stops`, `hotspots`,
`specs`, copy. There is no `parent_id` — hotspots are the edges, and the
breadcrumb is navigation history. That is what lets one "Type A" scene be linked
from six towers instead of copied per tower; the hotspot's optional
`filter` (`{"building":"Tower 3"}`) narrows the unit list on arrival. A
single-apartment client is one scene with no edges, same code path.

**Camera stops are world coordinates**, captured by orbiting to the shot and
pressing a button in `real-estate.html`. The Python kit this replaced derived a
unit-local PCA frame so hand-written JSON cameras could survive a re-export;
capture-by-orbit removes the reason for it, and the PCA, the SVD sign bug and
the Python dependency went with it.

Three files, and nothing else may reimplement any of them:
- **`estate-model.js`** — what a scene SHOWS, with no three.js and no DOM. The
  server renders the first panel and the browser renders every later one from
  this same file (served over `express.static`), so the preview cannot drift
  from the page. Keep it import-free.
- **`estate-scene.js`** — the three.js scene, mounted by both the public page
  and the console. Separate from `booth-scene.js` on purpose: a hall wants flat
  Lambert boxes, an apartment wants IBL, tone mapping, shadows, a crane-arc
  camera flight and a section-cut clipping plane. Same pinned three version.
- **`estate-optimize.js`** — a Web Worker that reads the GLB header for a
  verdict *before* doing any work (a 26M-triangle archviz scene is rejected with
  the numbers), then runs `flatten → dedup → instance → join → weld → meshopt`.
  **Do not reorder that pipeline** — `join` before `instance` de-instances
  shared geometry and raises the triangle count. Textures are then capped at
  2048px and re-encoded to WebP through an `OffscreenCanvas`, before meshopt so
  the image buffers are final. That step was left out at first on the grounds
  that it caused every texture failure in the Python kit — but those were
  libvips faults and a canvas only decodes what the browser can already show, so
  they are not reachable here. Leaving it out shipped a real model with 2.7 MB
  of geometry and 28 MB of PNG that `GLTFLoader` could not open. Optimization
  runs in the browser because there is no queue system here and this is minutes
  of CPU.

Models go to GCS by signed URL (`glb-upload.js`), named by content hash, so the
server never sees the bytes and six towers sharing a model upload it once.

**Reserve is not a new flow.** Binding a project to an event provisions a hidden
`interested_unit` registration field; the explorer's CTA is
`/register?unit=<id>`; `form-renderer.js` prefills any field whose key matches a
query param; `routes/registrants.js` swaps the uuid for the unit code in the
attendee list and the CSV. The attendee registers normally and gets the usual QR.

## The mobile apps

**They are not in this repo.** Two Expo (React Native) projects sit beside it:
`../evenclo-attendee` (the attendee app) and `../evenclo-mobile` (one app for
organizers, check-in staff and exhibitors). Each has its own `package.json` and
its own git history; nothing here builds them.

**A door holds a scan only when the server could not answer.** The staff app
admits from its local copy of the list and queues the scan on no signal, a
timeout, or a 5xx (`src/checkin.js#holdScanOnError`, used by the front door and
session check-in). A 4xx is the server's answer (no such ticket, access removed)
and reaches the operator. Before 2026-12-05 the front door admitted on any
error, so a refused scan still let someone in.

Two apps, two principals, no new auth stack for either. Sign-in is
`routes/attendee-mobile.js` (email + 6-digit code, or redeeming a `?t=` /
badge QR) and `routes/exhibitor-mobile.js` (password or OTP per the event's
`exhibitor_signin_mode`) — both mounted **above** `resolveEvent` because an app
never asks for an event address, so every response carries `event_slug` for the
app to aim its remaining, event-scoped calls at. From there the app is just a
second client of endpoints the web already had: `attendee-auth.js#attendeeViewer`
resolves the `?t=` link and the app's Bearer session to the same viewer for
agenda/seating/surveys/live/certificates/meetings, and `readExhibitorToken`
accepts the portal cookie or the same JWT as a Bearer header.

Three things exist only for the apps:

- **`GET /api/app/bootstrap`** (`routes/attendee.js#loadBootstrap`) — the event,
  its theme, its **derived** feature flags (an agenda tab because sessions
  exist, not because a box was ticked; `meetings` is the one real switch) and
  `app.min_version`, which is the only lever over a build already installed.
  Public on purpose: it paints the sign-in screen.
- **`announcements`** (`routes/announcements.js`, page `announcements.html`) —
  the organizer's broadcast. Deliberately not a campaign: one row everybody
  reads, no scheduling, no per-recipient state, creating it sends it. The feed
  is durable, the push is best-effort, and the audience (`all` / `attendees` /
  `exhibitors`) is enforced on read as well as on send.
- **`POST /api/devices`** (in `routes/meetings.js`, where the four-credential
  `viewerFor` lives; `/api/meetings/devices` is the alias it shipped under) —
  push registration. `push.js` sends to one party (`pushToParty`) or to a whole
  event (`pushToEvent`), and is a no-op unless `FCM_PROJECT_ID` is set. Only
  attendees and exhibitor users can register: `device_tokens` has exactly those
  two owner columns, and nothing sends to organizer staff.
- **the badge print queue** (`badge_print_jobs`, migration 042, endpoints in
  `routes/badges.js`) — "print this at the desk", asked for from the organizer
  app. The printer is on the machine running `badge-kiosk.html` behind QZ Tray
  and a phone cannot reach it, so the phone leaves a row and the kiosk drains it
  on the same 8-second timer it already used for its own offline queue. Claimed
  with `FOR UPDATE SKIP LOCKED` so two badge desks never print one badge twice.

**`tools/print-agent.mjs` is the way off QZ Tray**, and it is a tool rather than
part of the server. QZ costs a Java runtime, an installer, a WebSocket handshake
and a code-signing certificate on every rented onsite laptop, and the
certificate dance is what actually fails at 8am on day one. The agent is one
dependency-free file: loopback-only HTTP, `GET /health` for discovery and
`POST /print` that writes **raw bytes** to `tcp://host:9100` or an OS queue.

Raw bytes, not HTML — so the badge comes down as a **PDF** from
`GET /dashboard/api/events/:id/registrants/:regId/badge.pdf`, which is a mirror
of the existing `badge.html` route rather than the batch `badge-pdf` export
(that one takes a selection, logs `method='pdf'` and sends an attachment; a desk
printing one badge is not an export). That route needs Puppeteer, which is why
it is now a real dependency with Debian's `chromium` in the image.

`badge-kiosk.html` uses it through **one** `printBadge(regId, templateId)` — the
single place that decides which path a badge takes, so the scan handler, the
offline queue drain and the app-requested print queue all inherit it. The agent
is **opt-in and QZ stays loaded**: a desk that already works must not be broken
by a deploy, so the agent is used only once someone has configured it on that
machine, and any failure (including a 501 when the server has no Puppeteer)
falls back to QZ rather than failing the scan. `printerReady()` is
`agentReady || qzReady`, and QZ never steals the status chip from the agent.

**The kiosk prints with no connection.** Neither printer path survives a lost
connection: QZ asks the server to sign every print (`/badge/sign`) and the agent
needs the server's PDF. So the rendering moved to `badge-render.js`, import-free
and served to the browser, with `badges.js` a wrapper that adds the `qrcode`
package; the kiosk draws the same badge from the same file. While online it
keeps `GET badge/offline-pack` in IndexedDB (refreshed every 5 minutes): the
settings, the templates in use, and per attendee only the values their template
prints (`valueKeysUsed`, so no stray emails) plus each QR as a packed module
matrix, because the browser has no QR encoder (`qrMatrixSvg` draws it). A
fetch that fails is tagged `offline` by `srv()`; only then does a scan resolve
locally (`localResolve`, kiosk-resolve's rules: cancelled, dedupe, reprint
policy and override) and print through a hidden iframe's `print()`. Start Chrome
with `--kiosk-printing` and there is no dialog. The print record queues in
localStorage and replays with `printed_at`, which `badge-prints` trusts within
48 hours and never in the future, so check-in time is when the badge printed.
One drain at a time (`flushingRecs`), or the timer and the `online` event send a
record twice. Limits: no service worker, so the page must be open before the
connection drops; web fonts fall back to the local stack; images are only there
if the browser cached them (`usePack` warms template images).

Its gates are the interesting part, and `scripts/test-print-agent.mjs` is mostly
about them: a localhost server that prints is reachable by any page the desk
machine visits. It binds 127.0.0.1 only, requires a bearer token, checks Origin
against an allowlist (the token lives in the kiosk's JS, so a token alone is not
a secret), and requires a **literal loopback `Host`** — which is what defeats DNS
rebinding, where a remote name resolves to 127.0.0.1 but the browser still sends
that name in `Host`. The suffix check is a real hostname test, not a substring
one, or `evenclo.com.evil.com` would pass.

`app-links.js` is inert until `APP_LINK_HOST` / `ANDROID_CERT_SHA256` /
`IOS_APP_ID` are set — every link builder returns the direct URL until then, so
deploying it changes nothing.

**Three files are VENDORED into the apps, and one test guards all three.** The
venue map is drawn natively in both apps (`src/ui/PlanCanvas.js` +
`VenuePlan.js`, and `SeatingPlan.js` in the attendee app, which is what replaced
the last plan-shaped WebView). Drawing it needs no server code, but ROUTING does
— and a route has to be computable in a hall with no signal, which is exactly
where somebody is lost. So `wayfind.js` is copied **byte-identical** into each
app's `src/`, and `seat-layout.js`'s geometry half into the attendee app's.

`scripts/test-wayfind.mjs` is where that is held. It compares both copies
against this repo's, normalising line endings, and skips silently when a sibling
repo is not checked out. **Never edit the copy** — change `wayfind.js` here and
copy it over, or the test fails on the next run, which is the point.

The apps' `src/venue-pins.js` is the one thing that cannot be byte-copied:
React Native cannot render `decorHtml()`'s markup, so the twelve `DECOR_KINDS`
are re-expressed there as SVG path strings on the same 0..100 box. The
*catalogue* is what must not drift — a kind the server can store and an app has
never heard of draws as a blank square on somebody's phone — so the same test
asserts every `DECOR_KINDS` kind appears in both apps' copies, and that the two
apps' copies are identical to each other. Adding a decor kind therefore means
adding a path in two files, and the test says so.

## The speaker portal

A fourth principal. `speaker-auth.js` mirrors `exhibitor-auth.js` — its own
cookie (`evenclo_speaker`), its own JWT audience, its own `requireSpeaker` that
re-reads the row every request — but deliberately smaller: **no password, no
one-time codes, one emailed link**. The organizer sends it from the Speakers tab
of `program.html` (`POST /dashboard/api/speakers/:id/portal-link`); issuing
replaces the previous token, so resending is also how you revoke a link that
went to the wrong address.

The unlock was one column. `speakers` had a name, a bio and a photo and nothing
that could be authenticated (migration 059 adds `email` + the token, **on the
speaker row** — a speaker is one person with one link, so there is no
`speaker_tokens` table to mirror `exhibitor_tokens`). `portal_token_hash` is the
credential: `stripToken()` in `routes/program.js` keeps `SELECT sp.*` and
`RETURNING *` from ever putting it in a dashboard payload.

**v1 is read-the-schedule, fix-your-profile, upload-your-slides.** Sessions are
read-only on purpose — a speaker renaming a session or moving its time breaks
the printed programme, the agenda page and the badge. Slides go into
`session_handouts`, the table the public agenda and the attendee app already
read, so an uploaded deck is live on arrival and nobody re-uploads it on the
organizer's behalf. The profile writes the same `speakers` columns the organizer
edits: one profile, two doors, last write wins — same as the exhibitor's public
listing. Not in v1: CFP/abstract review, travel and honoraria, a requirements
engine with deadlines and review, speaker↔attendee meetings, mobile screens.

`speaker-portal-renderer.js` carries no speaker data in the HTML (fetched from
`/api/speaker/me` after the cookie is set) and is themed by `portal-skin.css`,
reusing the exhibitor portal's class names so the sheet already covers it.

**v2 added three things and held that line.** The gate now has a self-serve
"email me a link" box; the endpoint behind it **always answers 200** whether or
not the address is on the programme, and is rate-limited, because anything else
makes it a probe for who is speaking. A speaker can file a **note** asking the
organizer to fix a session (`session_change_requests`, migration 060) — never a
structured proposal with an Apply button, because that would be a second copy of
a session to drift and would put a speaker's hand on the schedule by the back
door; the organizer reads it on the Agenda tab of `program.html`, opens the
session, fixes it, marks the note done. And a speaker can read **how it went**:
the Q&A the room saw (`loadQuestions`'s default `QA_PUBLIC`, never the
moderation queue) plus polls and feedback aggregated through the same
`survey-model.js#aggregateQuestion` the organizer's results screen uses, so the
two cannot report different averages for one talk.

A filed note **emails the tenant's owners and admins** — the same set `can.admin`
gates the dashboard on, resolved from `users` at send time so a deactivated
account stops hearing about it. Fire-and-forget and never awaited, the rule
`webhooks.js#fireWebhooks` follows: a mail outage must not fail a speaker's note.
Rate-limited by the row it replaces — re-filing within an hour updates what the
organizer will read without ringing the bell again, so someone rewording their
note five times is one email. This is the **only** thing in the product that
emails tenant staff; if a second one appears, the recipient query in
`routes/speaker-portal.js#notifyOrganizers` is what to lift out.

**The speaker's screens live in the ATTENDEE app, not a fourth door in the staff
app.** `publish-program` already invites every accepted author to register as a
Presenter and already matches speakers on the event's `lower(email)` index, so
most speakers are holding that app before anyone builds them anything.
`requireSpeakerOrAttendee` widens the ONE gate the nine routes above already sit
behind — no route was rewritten, and a real speaker token still takes the
original path untouched.

Two narrowings make that safe, and both are load-bearing. It accepts the app
session **only, never the `?t=` link**: that link is the attendee's `qr_code`,
printed on a badge anybody at a congress can photograph, which is a fine
credential for reading an agenda and a bad one for replacing a professor's
slides. And the speaker row must belong to `req.event`, exactly as the token
path pins the event from the session. `scripts/test-speaker-app-gate.mjs`
asserts both with no database — the `?t=` case twice, on the status and on
`next()` never being reached.

`GET /api/me` carries `is_speaker` so the app knows whether to draw the tab, and
it is computed against exactly what the gate will accept — the token check is
repeated there deliberately, because a row that opens a screen which then 403s
is worse than no row.

**A speaker who never registered has no attendee account at all**, so the app's
email-plus-code sign-in can never issue them a code. `request-code` therefore
checks `speakers` when an address has no registration and emails that person
their portal link instead. The response is unchanged — still 200, still
identical for an unknown address — but the human who typed it gets the right
thing for who they are.

## Scientific submissions

Abstracts, clinical cases and case competitions, for medical congresses.
Migrations 066–068; **not yet applied to production**.

**One engine, not two modules.** An "abstract" and a "clinical case" are two
`submission_calls` rows with different `form_schema`, rubric and terminal state
— not two code paths. A single congress routinely runs five parallel streams
(CardioAlex 2026: abstracts, challenging cases, a junior award, a named prize,
a technicians' call), so a two-module build fails on the first real account.

**The form is bespoke, and that is a deliberate exception** to the Form Builder
rule above. `submission-model.js` owns the schema, and it buys what a
registration field has no vocabulary for: per-field character caps, prose-only
enforcement (ESC forbids bullet points outright), per-field blinding, and the
section presets — ESC/EHRA five-section, ICOM/CardioAlex five-part, IMRaD —
shipped as **data** so a committee picks one and then edits it.

That file is **import-free with top-level `function` exports**, same contract as
`form-logic.js`: the author page inlines its source, so the character counter
under a case section and the check that refuses the submit are the same code.
This matters more than it looks. Counting with `.length` is wrong in Arabic —
`'بَ'.length` is 2 and the author sees 1 — so counting goes through
`Intl.Segmenter`, and a committee that prints "2,000 characters" in its rules
gets that number in both places.

**Blinding is a QUERY rule, not a view rule.** The most expensive failure in
this category is a blinded interface backed by an unblinded API response. So
author columns live in `submission_authors`, and **no query in `routes/review.js`
names that table** — `scripts/test-review-fence.mjs` walks the source and fails
if one appears, if a `submission_files` query loses its kind filter (consent and
ethics documents are admin-only), or if the file stream reaches for
`original_filename` — a real filename is routinely `author-hospital-case3.jpg`.
A scrub function over a loaded row would be a rule that has to be remembered;
this one is enforced.

**Two new principals, no passwords.** `submission-auth.js` serves both the
author (`submitters`, TENANT-scoped — one account across a society's congresses)
and the reviewer (`reviewers`, EVENT-scoped — a committee is re-formed yearly).
One file because the two are mechanically identical and written twice they would
drift; the half that drifts is always the credential half. Sign-in is an emailed
link plus a 6-digit code for the app, so there is no reset flow, no lockout and
no password to leak. Both "email me a link" endpoints **always answer 200** —
a reviewer panel is exactly the list a double-blind congress must not leak.

**Decide and notify are separate endpoints.** A congress decides over an
afternoon and sends on a chosen morning; one endpoint doing both means the first
mis-click emails four hundred people. Notify is idempotent: a letter that fails
to send leaves `notified_at` NULL and the retry picks it up.

**The scoring rules are pure** (`submission-scoring.js`) for the same reason
`matchmaking.js` and `leaderboard.js` are — these numbers decide who presents
and who takes EGP 10,000, and every one has to be reproducible by hand. A blank
criterion is **dropped**, never scored zero (that punishes a submission for a
reviewer's omission). Per-reviewer normalisation is an additive shift, not a
z-score, so a reviewer who scored everything 7,7,8 does not have their noise
amplified. The chair's table shares places on a tie; `prizeRank` does **not** —
five prizes means five envelopes, so it breaks ties on the top-weighted
criterion, then on judge agreement.

**Allocation refuses rather than compromises** (`submission-allocation.js`): a
conflict is never traded off against coverage, and the run reports what it could
not fill and why. It runs scarcest-submission-first, or the easy ones eat the
pool. Every assignment carries a sentence a chair can read, because an
assignment nobody can explain is one they override by hand.

**The de-identification scanner** (`submission-deident.js`) is a report, not a
verdict — `submission_calls.deident_mode` decides whether it blocks, and it is
`advisory` by default because a false positive that blocks a cardiologist at 2am
on deadline night costs more than an identifier a committee would have caught.
It matches on facility WORDS rather than a list of hospital names (a list is
permanently out of date), in Arabic and English, with lookarounds instead of
`\b` because `\b` does not work in Arabic. Brand drug names carry the generic in
the suggestion — that is the most common ESC desk rejection. It does not OCR,
and nothing anywhere may imply it guarantees anything.

**Eligibility failures FLAG, they never reject.** An award stream gates on age,
degree and where the procedure was performed; a rule misread by software and
applied silently is how a congress loses the case it wanted.

**The program bridge is the moat, and it is a foreign key.** Every platform in
this category stops at "accepted"; the hours an organiser loses are between an
acceptance and a presenter standing in a room with a badge, and closing that
elsewhere is an integration project between two vendors.
`publish-program` in `routes/submissions-program.js` turns each accepted-AND-
NOTIFIED submission into a `sessions` row, a `speakers` row for the presenting
author (matched on the event's `lower(email)` index, so a presenter with two
abstracts is one speaker), an invitation to register as a **Presenter**
(`ensurePresenterAttendeeType`), and a `submission_program_links` row carrying
the registration clock. It only touches submissions whose author has been told —
publishing an acceptance the author has not received would put a talk on a
public agenda before its presenter knew. Sessions are created **hidden**: the
committee sets times in Program and publishes when the running order is real.

It is **idempotent** and must stay that way — an organiser publishes, fixes one
decision, publishes again. A re-run never overwrites a human's `waived`.

`'lapsed'` is only ever set by a human pressing the button, never by a job:
dropping a professor's accepted case at midnight is a phone call no organiser
wants to take. `presenterState()` is pure and tested for exactly the rude cases —
telling someone they are overdue a month early, or chasing someone who
registered last week.

**Judging is not in `routes/review.js`.** A judge watches someone present on a
stage, so there is nothing to blind; putting it in the blinded router would mean
the fence grew an exception, which is how a fence stops meaning anything.
`routes/judging.js` is its own router for the same reviewer principal
(`requireJudge`). Its write path is built to be **replayed**: `judge_scores` is
unique on (slot, reviewer), every submit upserts, and the phone sends
`scored_at` — when it captured the score, not when the server got it — so a
queue that drains four minutes later is an update, never a second vote. The
clock is server-side (`judging_slots.started_at`), so every phone in the room
shows the same countdown and one that reconnects mid-talk lands on the right
second. Live scores are hidden from judges unless the chair opts in: a room's
third judge anchoring on the first two is a complaint attached to a prize.

**The book of abstracts is streamed HTML, not a built PDF.** A large congress is
thousands of abstracts of up to five 2,000-character sections; assembling that in
memory to hand to a renderer is how the endpoint falls over on the one day of the
year it is used. `abstract-book.js` emits a head, one entry per row as they are
read, then a foot. The HTML carries `@media print` rules and page breaks, so it
is simultaneously the print-ready book (the browser's own print-to-PDF) and the
web gallery an organiser posts afterwards — one document, no second template.
`?format=pdf` renders the same thing through the badge Puppeteer path and is
**capped**, because that path loads the whole page into a headless browser.

**The e-poster hall is a filter, not a feature** (migration 073). A poster is a
`submission_files` row of kind `'poster'` like a figure is, and the gallery is a
query over submissions that already have a decision — 066 built the submission,
067 built the decision, so "show the accepted posters" needed one column and one
route. `routes/posters.js` serves the JSON and the file; `poster-gallery.js`
streams the page head → cards → foot for the same reason `abstract-book.js`
does. It is not the book with pictures: the book is a document you print and
cite, this is a wall you browse, so it is a grid with lazy thumbnails and a
client-side filter, and it carries no `@media print`.

Visibility is a QUERY rule, the same call `routes/review.js` makes about
blinding — a gallery filtered in the template and backed by an unfenced API is
the expensive failure here. One `PUBLISHED` fragment carries all of it, kept as
**one constant rather than a FROM and a WHERE**, because split in two a query is
assembled from pieces that each look harmless and the sweep in
`test-poster-gallery.mjs` can no longer see a statement's joins and its filters
together. `kind = 'poster'` is load-bearing: consent and ethics documents live
in that table, and selecting by submission would publish them. The decision is
joined **laterally on the newest round** — `decisions` is unique on
(submission_id, round), so a revised-then-accepted paper would otherwise appear
twice and, worse, an old round's `notified_at` could satisfy the check.

`poster_gallery` is off by default like `networking_enabled`, because turning it
on publishes named authors' work; `poster_gallery_audience` defaults to
`attendees`, because many societies embargo an unpublished abstract until the
congress. Nothing is published until the author has been **notified** — the same
rule `publish-program` follows, and for the same reason.

**Submission fees reuse `orders`**, and that is the opposite call from exhibitor
product sales for the reason CLAUDE.md gives there: whose money is it. A booth's
sale settles into the vendor's account, so `orders` would confirm a registration
and draw a number from the ORGANIZER's invoice run for a sale that was not
theirs. A submission fee IS the organizer's money, so both behaviours are
correct. `settlePaidOrder`'s registrant confirmation no-ops because a fee order
has `registrant_id` NULL — paying to submit is not registering to attend, and
that must stay true. The fee falls due **on** submission, never before: blocking
the submit button on a gateway means an outage at 11pm on deadline night costs a
congress its abstracts, whereas an unpaid submission is a row a committee can
chase. Marking it paid by hand is a first-class path, not a fallback — Egyptian
societies are mostly paid by bank transfer.

**There are two doors onto a call, and one filing transaction** (migration 076).
`submission_calls.access_mode` is `'registered'` — today's flow, and the DEFAULT
so no live call changes — or `'public'`, which publishes the call's own form at
`/submit/<slug>` (`submit-public-renderer.js`, embedded into the event's site by
the `abstract_submission` section) and lets a stranger identify themselves, file
and pay in one request. Congresses run both: a society whose call is only open
to delegates, and the far more common one advertising "submit your abstract" on
its home page.

The gate is asked inside `fileSubmission()` in `routes/submit.js`, not at the
page — a public form backed by an endpoint that does not check is the expensive
failure here, the same one `routes/review.js` blinds in SQL to avoid. That
function is also why there is one filing transaction rather than two: the
reference code, the immutable version, the de-identification verdict and the fee
falling due are the same code whichever door was used, and
`test-submit-public.mjs` fails if a second `next_reference_no` claim or a second
`INSERT INTO orders` ever appears. `accessBlock()` is pure and lives in
`submission-model.js` so the panel that says *register first* and the check that
refuses are one rule; it treats anything that is not explicitly `'public'` as
gated, because reading an unset column as public would publish the form of every
call that predates the migration.

**The public form never signs in an existing author.** Typing a colleague's
address would otherwise hand over their drafts and — at a double-blind call —
the fact that they submitted at all. An account created by that very request has
nothing to steal and is signed in so the author lands in the portal to add
figures; everybody else is emailed their link exactly as `request-link` does.
Files are not part of the one-shot form for the same reason: there is no
submission to attach them to until the POST returns.

**The committee screen decides by hand; score bands only pre-fill it.**
`submissions.html` → Decisions is one row per submission with an outcome and a
format the chair picks; "Fill from score bands" runs `decide` as a dry run and
fills the selects, so every decision applied is one a person saw. `decide`
refuses an unknown outcome or format with a 400 and drops a format from
anything that is not an acceptance. Scoring sheets (rubrics), tracks,
eligibility questions, per-kind file limits, decision letters, judges,
conflicts and one-off assignments all have screens there; letters are stored
as plain text in `submission_calls.config.letters` and `letterTemplates()` in
`routes/review-admin.js` escapes them into paragraphs, blank = the standard
letter. Eligibility questions are asked on both author doors (portal and public
form) under `data-elig`, so they never mix into `form_data`.

**Round 2 is a re-review, and 'revise' is not a terminal state.** Marking it one
is how an author is told to make changes and then given nothing to change, so a
revise decision leaves the submission `under_review`, and `editBlock()` in
routes/submit.js reopens editing for THAT author only — deadline or no deadline,
because the committee asked for the change after the deadline by definition.
Resubmitting closes the decision, which is what puts it back in the queue and
what stops the reopened window staying open forever. A reviewer in round 2 is
shown their OWN first-round comments; what the other reviewers said stays the
chair's business.

Allocation and `decide` are per round: round 2+ offers only submissions whose
round-1 decision was revise AND whose author resubmitted, a reviewer counts as
already assigned only within the round (so the original reviewers can take it
again), and a round's mean is computed from that round's reviews only. The book
counts a submission only once an ACCEPT letter has gone out — a notified revise
letter is not an acceptance.

**The apps are not in this repo** (`../evenclo-mobile`, `../evenclo-attendee`),
and submissions adds a principal to each. `routes/submissions-mobile.js` is
their door, mounted ABOVE resolveEvent like the exhibitor and attendee ones: an
app never asks for an event address, so the response says which events the
credential opens. A reviewer is event-scoped and an author tenant-scoped, so one
6-digit code is issued to every row that address owns and verification returns
the list — a professor on two societies' panels was sent one email and can only
choose once they can see the event names.

**Judge mode writes locally first.** `judge_queue` in the app's SQLite is
written before the request is made, the same order the lead scanner uses, and
the phone sends `scored_at` — when it captured the score, not when the server
got it. A ballroom drops wifi, and a judge who loses a score to that goes back
to paper. Replay is safe because `judge_scores` is unique on (slot, reviewer).
The countdown runs off the slot's server-side `started_at` corrected by a clock
skew measured once on load, so five phones show the same number and one that
reconnects mid-talk lands on the right second.

## The copy desk

Migration 086. Content specialists edit evenclo.com's own copy in the browser,
in both languages, and press Publish per string. `copy-desk.html` is the screen
(employee-authed, same origin as `/admin/api`, so the session cookie is the
whole auth story and there is no fifth principal here).

**The deployed landing files stay the source of truth, and this table holds only
the difference.** `site_copy` is empty on a fresh environment and the site
renders exactly as it shipped; a `DELETE` is a clean revert. That is what makes
a browser editor safe against a static site: evenclo.com is on Firebase, a
string cannot become a file without a deploy, and the alternative — publishing
from the desk by rebuilding and redeploying the site — puts a deploy pipeline
behind a typo fix.

**Draft and live are two column pairs, because a publish is per segment.**
Typing autosaves into `draft_*` and can never change what a visitor sees;
`POST /site-copy/:key/publish` copies that one string across. `GET
/api/site-copy` is the public read and serves `live_*` only —
`scripts/test-site-copy.mjs` walks that router and fails if the word `draft_`
ever appears in it, because a response is no way to notice a fence is gone.

**`sanitizeCopy()` is the other fence and it is not optional.** This copy has
always carried markup (the hero is `<em> in one place.</em>`, the estate
paragraph names a field in `<code>`), so the site writes it with `innerHTML`.
That makes it the one place in the product where authored HTML typed into a
form lands on a page with no session at all, and an employee login is not a
substitute for an allowlist. Disallowed tags are **escaped, not dropped** — a
specialist who pastes a `<div>` should see it and delete it, not watch half a
sentence vanish on publish. `data-i18n` is the only attribute that survives,
because the copy nests one.

**The catalogue is derived, never maintained.** `scripts/build-home.mjs` in
`../evenclo-landing` writes `copy-catalogue.json` on every build from the same
`[data-i18n]` markup and the same `SOLUTIONS` records it already reads to
produce `/ar/`, and the desk fetches that file off the live site. So a string
added to the landing page is in the desk as soon as the site is built, with no
second list to update — `scripts/test-copy-catalogue.mjs` over there asserts
both halves (every bilingual string is a row, and the committed file is what the
current sources build).

Each row carries `?copy=<key>`, read by `landing/copy-live.js`, which scrolls
the live page to that exact string and flashes it — opening the card dialog
first when the string lives in one. An anchor could not do that: most of the
page's copy sits in sections with no id.

`copy-live.js` applies the overrides by handing them to `setLang`, so an edited
string travels the path a translated one already does, and it runs last and
unawaited: the page is correct without it, and a marketing site must not wait on
our own API to paint. The cost is a brief flash of the deployed text on the
first paint after a publish, which is the price of a static site plus a runtime
override.

Not covered: the mock-UI labels inside the bento's demo graphics (`3 selected`,
`last sync 10:58`) are inline `${a ? … : …}` ternaries in `solutions.js` rather
than dictionary entries, so they are screenshot chrome rather than copy and a
desk row for them would need that file refactored first. The `<title>` and meta
description of `/ar/` are build-time constants in `build-home.mjs`; a runtime
override would not reach a crawler, so they stay a deploy.

## The site chatbot

The sales assistant on evenclo.com. `routes/chat.js` is the whole server side;
`chat-kb.md` is the only product truth it has, and
`../evenclo-landing/landing/chat.js` is the widget. It is the one place in this
codebase that calls an LLM.

**It answers questions and files leads into the table that already exists.** The
bot's single tool is `submit_demo_request`, and it writes a `demo_requests` row
through the same `demo-requests.js` the marketing form uses — same shape, same
notification to sales, same admin queue. A lead that arrived through the bot is
not a second kind of lead. One per conversation: the tool refuses once
`site_chats.demo_request_id` is set, or a visitor who keeps talking produces a
row every few turns.

**The server owns the transcript, not the browser** (migration 058). The history
*is* the prompt, so a client that carries it can forge assistant turns, replay
half a megabyte per request, or drop the instructions out of its own context.
The browser sends one message plus a chat id; `site_chat_messages` only ever
holds `user` and `assistant` rows, so nothing a visitor types can become a
system turn. Reading the transcripts is the point — what people asked is the
list of gaps in `chat-kb.md`, and `GET /admin/api/site-chats` is how you read
them.

**Every other public route costs a database round trip; this one spends money.**
Six gates run cheapest-first so an abusive request dies before the model: origin
(CORS is a browser control and stops nothing scripted), a global per-day fuse,
per-IP burst and hourly windows, the same honeypot as the demo form, a message
length cap, and a turn cap. The global fuse is the one a botnet spread across a
thousand addresses cannot walk around by changing IP — `CHAT_DAILY_CAP` sets it.

**Do not disable thinking** to save latency. With `thinking: {type:'disabled'}`
this model occasionally writes the tool call into its visible text instead of
emitting a `tool_use` block: the turn succeeds, nothing errors, and the lead is
silently never filed. `effort: 'low'` is the cost and latency lever.

`ANTHROPIC_API_KEY` comes from Secret Manager like every other secret; without
it the endpoint answers "unavailable" and the rest of the API is unaffected.

## The evenclo.com tour

`../evenclo-landing/landing/tour.js` is a modal that walks a visitor through four
tracks of eight steps (site, forms and tickets; event day; exhibitors and venue;
engagement and messaging). It loads on demand from any `[data-tour]` control or
`#tour`. The screens live in `landing/tour-screens.js`: copies of the real pages
(the shell.js sidebar, page heads, cards, dashboard-skin.css tokens, the app's
theme.js colours) drawn at full size and scaled to the stage, so they reflow on a
phone. The dashboard is English-only, so its screens stay English in the Arabic
tour; the site, app, WhatsApp and badge follow the visitor's language. When a
dashboard page changes shape, its tour screen should change with it. Each step is
one control marked `[data-act]`; clicking it adds `.done` to the stage.

**A tour lead is an ordinary demo request** with `source = 'tour'`, filed through
`/api/demo-request` like the form, so it lands in the same admin queue. Its gate
asks for name, email and company. `createDemoRequest` also sends the visitor a
welcome email with a link back to the tour. The returned row id is kept in the
browser's localStorage and acts as the credential for
`POST /api/demo-request/tour-step` (a text/plain beacon, always 204).
`recordTourStep` accepts only keys in `demo-tour.js#TRACKS`, only on tour leads
under a week old, and only until the recap goes out.

**Recap:** the `tour-recaps` cron job sends one email about 30 minutes after the
last step (migration 132). Setting `tour_recap_sent_at` is the claim, so two
sweeps that race still send it once. The emails go in the lead's language, with
links to the solution page for each track. The step keys live in two repos;
`test-demo-tour` fails when they drift.

## The dashboard assistant

`routes/assistant.js` (server), `assistant-tools.js` (what it can see and suggest),
`assistant-panel.js` (the panel shell.js loads on every dashboard page with an event
open, and admin.html mounts for the overview), migration 126. The site chatbot is the
other LLM caller; this one follows its shape (server-owned transcript, spend gates,
thinking left on, one error sink) for a signed-in organiser instead of a stranger.

**It never changes anything itself.** Read tools run on the server and are scoped to
the event the request was authorised for: the model picks ids, never the event. A
`propose_` tool validates its arguments against that event and returns the exact
dashboard request (method, path, body) with a one-line description; the panel shows a
card, and **Confirm makes that request from the browser with the user's own session**.
So the role check, validation, timezone handling and audit line are the page's own,
and a model mistake costs a click on Cancel. Talking to it is excluded from the audit
log (`audit.js` SKIP); the confirmed request is not. The outcome (confirmed, cancelled,
the route's answer) goes back into the transcript as the user's note.

Today it proposes two things: sending an existing campaign template to an audience
(the same three filters the campaign route takes, count shown) and changing a session's
start, end or room in venue time. Design help (site, emails, badges) is advice on what
exists plus a link to the editor. A new action is a `propose_` tool whose `path` is an
existing dashboard route; `scripts/test-assistant.mjs` sends each proposal's request to
the real route, which is the check that keeps the two from drifting.

**Cost.** Opus 5.5 at effort `low` by default (`ASSISTANT_MODEL`, `ASSISTANT_EFFORT`),
server-side refusal fallbacks on. The cached prefix is the tool list plus the
instructions and the help-centre index (titles only; articles are read on demand);
the event, venue clock and current page go in a second system block after the
breakpoint. Automatic caching covers the conversation across tool rounds. Gates: 12
messages a minute per user, `ASSISTANT_TENANT_DAILY` (300) per tenant,
`ASSISTANT_DAILY_CAP` (3000) overall, 2,000 characters, 40 turns, 8 model calls per
message, the last 30 transcript rows replayed. Every chat row carries input, output,
cache-read and cache-write tokens, so the real cost per tenant is a query.

## "I'm attending" share cards

Migration 093. After registering, an attendee presses **Share on LinkedIn** or
**Share on X**, signs in with that platform, sees the organizer's card with
**their own name and profile photo** drawn on it, edits the caption and we post
it for them. Facebook and Instagram are deliberately absent: neither lets an app
post to a personal profile or pre-fill a caption, and Instagram exposes no
personal profile at all. The organizer designs the card on `share-card.html`
(Registration → Share card).

**A platform is live only when its keys exist** — `LINKEDIN_CLIENT_ID` /
`LINKEDIN_CLIENT_SECRET`, `X_CLIENT_ID` / `X_CLIENT_SECRET` — **and**
`PAYMENT_ENC_KEY` is set, because the platform's token has to be encrypted.
Without them the thank-you page draws no button, so deploying the code is inert.
`shareOffer(event)` in `routes/share.js` is the one answer to "is this on", and
both thank-you screens and the endpoint behind them ask it. Adding the keys means
creating the secrets and adding them to the `--set-secrets` line in
`cloudbuild.yaml` (never `gcloud run services update` alone: the next deploy's
`--set-secrets` replaces the whole set). Each platform's app must list
`https://dashboard.<base>/share/callback/<linkedin|x>` as its redirect URL, and
`share-card.html` prints the exact string. LinkedIn needs two products on its app,
*Sign In with LinkedIn using OpenID Connect* and *Share on LinkedIn*; X needs an
OAuth 2.0 "Web App" client with `tweet.write` and `media.write`.
`LINKEDIN_API_VERSION` overrides the versioned-API header when LinkedIn retires
the default.

**Every sign-in returns to the dashboard host**, not the event's subdomain,
because a platform only redirects to a URL registered in advance
(`lib/deployment.js#dashboardOrigin`). The popup therefore runs entirely on that
host: `/share/start` → the platform → `/share/callback` → `/share/compose` →
`POST /share/post`, mounted above `resolveEvent`.

Four trust boundaries, each held in one place in `routes/share.js`:
- **The grant** is what makes someone an attendee here: a 24-hour signed token
  returned by registration (`routes/public.js`) and by a paid order's status poll
  (`routes/tickets.js`). Never the `qr_code`, which is the door credential.
- **`state`** is bound to a nonce cookie on this browser (login CSRF), and X's
  PKCE verifier lives in that cookie, never in a URL.
- **The platform token is never stored.** It sits in a 20-minute session cookie,
  encrypted with `crypto-util`, and is cleared when the post goes out.
  `social_shares` records only that a post happened and its URL.
- **We always draw the image.** The caption is the attendee's; the picture is the
  organizer's card with the name and photo the platform itself returned, so our
  app keys cannot be used to post arbitrary images. Chromium renders with the
  network shut except Google Fonts. The photo (platform hosts only) and the
  background (our asset bucket only; the PUT refuses anything else) are fetched
  by us and inlined.

**Sharing from the confirmation email** is a link to `/share?t=<qr_code>` on the
EVENT's own site (`shareLinkFor`), printed by the built-in confirmation mail and
available to custom templates as `{{share_link}}` (blank when sharing is off).
It carries the attendee's `?t=` link the way `{{agenda_link}}` does, and that
page swaps it for a fresh grant and draws the same buttons. A grant cannot go
in the mail itself: it lasts 24 hours, and a mail is read for weeks. The ticket
code never leaves the event host. Every door (the thank-you page, the paid
return page, the email) gives buttons only to a **confirmed** registration.

`share-card.js` is import-free and pure: the editor's live preview and the
server's Puppeteer screenshot are the same `cardHtml()`, so the preview cannot
drift from the post, the rule `seat-layout.js` keeps. Geometry is percentages
from the element's centre. A long name is shrunk to fit by a script inside the
card, which runs in both places. `xLength()` is X's own weighting (URLs 23,
emoji 2), shared by the composer's counter and the server's refusal.
`linkedinText()` escapes LinkedIn's "little text" markup and turns `#word` into
a real hashtag. Five posts per attendee per platform per day.

## Competitions

Migration 120. An organizer runs a competition at an event: participants (a
person under their own name, or a team under a team name), judges, and rounds
that are **scored** (z criteria, each a whole number 0..t), a **direct pick**
(the organizer ticks who goes through) or **head to head** (pairs; the judges
pick each winner). Rules in `competition.js` (pure, no imports), routes in
`routes/competitions.js` (app at `/api`, console at `/dashboard/api`), the
dashboard page `competitions.html`, the organizer screen in evenclo-mobile
(`CompetitionsScreen`) and the attendee screen in evenclo-attendee
(`CompetitionScreen`). The dashboard and the organizer app call the same endpoints.

**Judges and participants are registrants.** A judge scores from the attendee
app they already signed in to, with no separate principal and no reviewer link.
A participant typed in on the dashboard or the organizer app is registered
first, with no email, so they are on the attendee list like anyone else. A
person is in at most one entry per competition (PRIMARY KEY), and a
participant cannot judge it.

**`shapeCompetition()` is the attendee fence.** It is the only place a
competition becomes an app payload, and scores, totals, votes and match
winners are not even arguments to it. Attendees see a round's line-up once the
round before it is **published** (round 1's once the competition is live), and
who went through once **this** round is published. They never see a score or
what a judge did. A judge additionally gets `shapeJudging()`: the open rounds
and their **own** marks only (068's rule: a third judge anchoring on the first
two is a complaint attached to a prize). `scripts/test-competitions.mjs`
asserts both.

**A round is pending → open → closed → published.** Closing drafts the result
(`draftResults()`): a scored round's total is the mean of the judges' totals
and the top `advance_count` go through; entries **tied across the cut are left
undecided**, never dropped; a match's winner is the judges' majority, a tie is
undecided, a bye goes through. Publishing refuses while anything is undecided
(in a direct round an unticked row means "out"), marks the rest `eliminated`,
writes the next round's line-up from who went through, pushes "results are out"
to every attendee and "you are through" to the qualifiers. Publishing the last
round sets the competition `done`. The organizer can override at any point:
change who goes through (on a published round the next line-up and the entry's
status follow), override a match winner, take someone out of a round (their
opponent gets a bye), replace them (the newcomer takes their match; marks
given to the one replaced are dropped), or withdraw an entry (out of every
unpublished round).

**A judge's write path is replayable.** One row per (round, entry, judge) and
(match, judge); every submit upserts; the phone sends `scored_at`. The
attendee app queues the mark in its file cache before sending
(`api.js#judgeMark`), drops it on a server refusal and keeps it while there is
no signal.

## Career fairs

Migration 094, part one: the candidate's CV and the booth's verdict.
`events.career_fair` is the switch (off by default); the form editor's
**Career fair fields** button (`POST /fields/preset/career`, `CAREER_PRESET` in
`routes/forms.js`) adds the fields, turns the switch on and shares the CV field
with booths. Preset fields carry `profile_key` (gender, governorate, cv, ...) —
**not** `field_key`, which is CHECK-constrained to the three identity built-ins
— so the hiring report can find them whatever the organizer relabels them to.

**The `file` field type now actually uploads.** It used to submit the browser's
`C:\fakepath\…` string and store no file at all. The file goes to the PRIVATE
bucket when picked (`POST /api/registration-files`), the answer is the
`registration_uploads` id, and `registration-answers.js` claims it inside the
registration transaction — event AND field matched, unclaimed only — for both
doors, free (`routes/public.js`) and paid checkout (`routes/tickets.js`, which
also now runs `validateSubmission`; it never did). The stored answer becomes the
file name. Erasure deletes the object, not just the answer.

**A booth sees a CV only through `CV_VISIBLE`** in `routes/exhibitor-leads.js`:
a live lead of its own, the field in `share_fields`, no `lead_opt_out`, and the
`cv_consent` answer ticked when the form asks it. Every open is logged in
`registration_upload_views` (organizer opens too). `test-cv-fence.mjs` fails if
any other file names the table. A `national_id` field can never be shared with
booths and is stored as ASCII digits (`national-id.js` reads birth date,
governorate and sex out of it; the check digit is deliberately not verified).

`leads.stage` (shortlisted → interviewed → offer_made → offer_accepted |
rejected) is the hiring verdict; NULL for every trade-show lead. `stage_at`
moves only when the stage does.

**Part two (migration 095): jobs.** `exhibitor_vacancies` is its own table, not
`exhibitor_products` rows — a product can be bought through the booth's
checkout and a job must never be reachable from a path that takes money. A
job's category is an `event_interests` id (the organizer's one vocabulary) and
its level uses the career preset's `career_level` values, so a candidate and a
job compare directly; `vacancies.js` holds those rules, pure.

**An application is a lead**, written by the same `upsertInboundLead` a
product enquiry uses (exported from `routes/exhibitor-products.js` with
`loadInboundContact`), so it reaches the booth's list, CSV, CRM webhook, ROI
and — through `CV_VISIBLE` — the CV with no new shape. `job_applications` only
records which job (NULL = a CV left with no job in mind), unique per person per
job so a retry is `already: true`, never a second row. A job anybody applied to
is hidden, never deleted. Applications are taken from creation until
`ends_at + applications_open_days`. `application.submitted` is the webhook; it
never carries the CV.

Booths edit jobs and a careers page in the exhibitor portal (career fairs
only); candidates browse and apply at `/jobs` (`jobs-renderer.js`, public,
filters in the browser), which the `job_board` section iframes and passes the
page's `?t=` into.

**Part three (096): interview tables are meeting capacity**, not a new
feature. `exhibitors.meeting_capacity` is how many meetings a stand holds at
once; `meeting-tables.js` (pure) is the only arithmetic and capacity 1 is
exactly the old any-overlap rule, so every non-career booth is unchanged.
`bookMeeting` picks `meetings.table_no` inside the lock it already took, and
the location reads "Booth C14 · Table 2" only at a multi-table stand. An
attendee is always capacity 1. Accepting a counter-offer now runs the same
clash check under the same lock — it used to move the meeting unchecked.

**The outcome report** is `career-report.html` (nav item shown only when
`events.career_fair`, via the `when` predicate on a `shell.js` surface),
`routes/career-report.js` (aggregates only — no name, email, CV or ID leaves
it) and `career-report.js` (pure). The funnel is cumulative per person, so
offers can never exceed interviews; an interview is a lead stage of
Interviewed or later, or a confirmed past meeting with an employer the
candidate was checked in for. A valid national ID beats the dropdown for sex,
governorate and age. Hires are only as complete as the employers' stages.

**At a career fair the words change, not the tables.** Exhibitors read as
Employers and leads as Candidates in the nav (`career:` label on a `shell.js`
surface), the booth scanner (`W()` in `lead-capture.html`) and the exhibitor
portal (`W()` over `PORTAL_STRINGS`). Same rows, same endpoints, same CSV
column names — an integrator's mapping must not depend on the event type.

## Personalization and consent

Migration 110 onward. `events.personalization` is the event's switch (`personalize.js#settingsOf`),
**off by default, and off means nothing at all**: no banner, no cookie, no record. Asking for
consent to something the site does not do is noise.

Once on, every public HTML page the event serves gets the banner, appended by one wrapper in
`server.js` around `res.send` rather than a line in twenty renderers (`?embed=1` frames and
crawlers are skipped; a crawler gets the base page). The banner asks one question with two
buttons of identical markup. Only `personalize.js#recordConsent` sets `evc_vid`, and only under a
yes (`scripts/test-consent.mjs` walks the source for any other `res.cookie` of it). A no, or a
later withdrawal from the "Privacy choices" link, clears the cookie, unlinks the registrant and
deletes that visitor's page events. The answer is `evc_consent=<policy_version>:yes|no`; changing
the privacy link bumps the version and asks everyone again, because the organizer is the
controller and the link is theirs. `consent_records` stores no IP and no user agent.

At registration (both doors) `linkVisitor` copies a consented visitor id onto
`registrants.visitor_id` and appends `{type:'analytics'}` to `consent_log`. That id is the only
road from what someone read on the site to their first For You feed.

**Landing variants change words, not offers** (`landing-variants.js`, pure and import-free). A
variant lives on the section's own content (`content.variants`, beside `content.i18n`, so it rides
snapshots and revisions) and may set only the section's text and textarea fields, read from the
registry. It is matched on where the visit came from: `utm_source`, `utm_campaign`, and the
referring site's channel. Nothing about who the visitor is; no geo, no device, no company. A
variant with no condition never matches. `server.js` puts `visitor_ctx` on `req.event`, and
`renderPageHtml` applies it after `mergeI18n` and notes the applied ids; the editor, `preview`,
crawlers and the holdout get the base page, and an unset context renders byte-identically
(`test-knobs`). Saving a variant (`personalize.html`) writes the row and the page's published
snapshot: a variant is a choice of words per audience, not a design change. Without consent the
context lasts one request; with a yes it is kept in a session cookie (`evc_ctx`).

**Measurement is among consenting visitors only**, because only they can be traced from what
they saw to a registration. The holdout (`holdout_pct`, default 5%) is drawn by a hash of event
and visitor id among them; `visitor_events` records one exposure row per page view and variant,
and `variantResults` reports visitors and registrations per variant with steering's rule: an arm
under 30 people is "too few to tell". Rows go after 180 days or on withdrawal.

**The steering connection.** With a yes, opening a session's or a speaker's details on the site
(`data-evc-ref`, live program only) is recorded, ids checked against the event. After
registration, `siteInterestOf` hands those to `session-recommendations.js#scoreSession` as one
weak organic signal (`siteLook: 1`, "You looked at this on the event site"). It is a reason inside
the organic list that steering already permutes, never a goal or a candidate of its own, so the
permutation fence is untouched. Country, region and device never reach steering.

**Abandoned-registration recovery** (migration 111, `recovery.js`) is the organizer's
`personalization.recovery` switch, separate from the site switch above. The form then offers an
unticked "email me a link to finish" box under the email field; with recovery off the form does
not even carry its code. Only a ticked box creates a `registration_drafts` row (short scalar
answers by field id; never a file). Two reminders at most, an hour and a day after the last save,
each claimed by a conditional UPDATE before it is sent; the email has the event's name and a
`/register?resume=<token>` link and nothing else: no discount, no countdown. A registration under
that address, on either door, deletes the draft and leaves an address-free row in
`registration_recoveries`; the sweep also deletes drafts whose address registered some other way
and every draft 14 days after its last save. A checkout finishes the draft only when its order
is **paid** (`settlePaidOrder`): an unpaid checkout row is not "registered" for any of the
above (`REGISTERED` in recovery.js), and no reminder goes out while that payment is still
inside its hold, so a declined card or an abandoned gateway gets the same two reminders.

**Subject-line tests** (migration 112, `subject-test.js`) ride a scheduled email: up to three extra
subjects, a test group of `test_pct` (20%) picked by a stable hash and split evenly, then after
`test_hours` the rest get the subject with the best open rate. Deliberately not a bandit: a
scheduled email goes out once, so there is one moment to learn. Under 10 opens there is no
winner and the rest get the template's own subject; the organizer sees "too few opens to tell",
never a coin flip dressed as a result. Arabic recipients get the Arabic sibling and sit outside
the test. Opens come from Mandrill's webhook (`mandrill-webhook.js`, `/internal/webhooks/mandrill`),
signature-checked and recording nothing until `MANDRILL_WEBHOOK_KEY` and `MANDRILL_WEBHOOK_URL` are set (it answers 200 meanwhile, because Mandrill test-posts the URL before it shows the key);
without it every test ends with no winner. `sendRawEmail` now returns Mandrill's message id, which
`communications_log.provider_message_id` keeps. Send-time optimization and WhatsApp template tests
were not built: they need the open history this starts collecting.

**Microsoft Clarity (the organizer's own).** `personalization.clarity_id` holds the organizer's
Clarity project ID (Personalization screen). `personalize.js#withClarity` puts the tag before `</head>` of
every public HTML page through one `res.send` wrapper in `server.js`, `?embed=1` frames included, never
`?kiosk=1` and never for a crawler. With the banner on, the tag waits for a yes (cookie or click) and the
banner text names Clarity; switching Clarity on bumps `policy_version`, so earlier answers are asked again.
The organizer is the controller of those recordings. evenclo's own Clarity (evenclo.com, both apps) is a
separate project per surface; the app IDs are `CLARITY_PROJECT_ID` in each app's `src/config.js`.

## No-show forecast and the Insights panel

`noshow.js` (pure) scores each confirmed attendee's chance of coming from eight things they did
**before the event began** (paid, free, weeks between registering and the event, saved a
session, booked a meeting, signed into the app, opened an email, in a delegation). The "before"
is in the SQL (`noshow-load.js`, `< LEAST(e.starts_at, $asOf)`): a bookmark made at the event is a
symptom of having come, and learning from it would score everyone who came as certain.

Two modes. **Default**: fixed weights, with the intercept calibrated so the population's average
equals the arrival rate steering already learned (`learnRates`, same `settingsFor`), so the
forecast and steering's rooms start from one figure. **Learned**: once the tenant has two past
events with check-ins and 200 people, an L2 logistic fit on standardised features, judged on the
latest past event (out of sample) and refitted on all. Only a learned model's mean replaces
steering's `arrive` in `loadSimInput` (`learnedArrive`, cached 10 min); the default model would
change nothing by construction. Attendance is always a P10–P90 range (who comes, plus how sure the
rate is) and hidden below 30 registrants.

**Organizer-only, by fence**: `scripts/test-noshow.mjs` fails if anything but `noshow-load.js`,
`steering-load.js` and `routes/insights.js` imports it, and checks pricing, auth, attendee and
badge code never mention it. The at-risk list leaves only as the organizer's own CSV.

**The Insights panel** (`insights.html`, `routes/insights.js`, pure `insights-cards.js`) is one
GET that loads what the event already records and turns it into cards: thin rooms ahead (steering's
own `loadForecast`, linking to a fill goal), expected attendance, registration pace, count-based
price steps selling early, offer codes, recovery, landing variants. The rules each card keeps: it
is absent until it can say something true; a forecast is a range (a step's sell-out day is a
window of dates, the weekly rate taken ±40%); a pace drop needs 30% AND a binomial test at 0.05, so
7 against 14 is not news; it names its source and window; its link stays inside the dashboard
(the page refuses any other); it changes nothing. A loader that fails drops its card, never the
panel. Not built: the weekly digest email and a target curve for registrations.

## Outbound webhooks

`webhooks.js` is the only place anything leaves this system for a customer's
URL, and it owns both halves: the SSRF fence (`validateWebhookUrl` — https
only, no credentials in the host, nothing on a private range) and the
fire-and-forget POST. The exhibitor's per-booth `lead_webhook_url` predates it
and `lead-retrieval.js` now re-exports from here rather than keeping a second
copy of the fence — but that hook still sends a **bare** lead object with no
envelope and no signature, because receivers already parse it that way.

`fireWebhooks(pool, eventId, topic, payload)` is the one call an event source
makes. It is never awaited by a route handler and never throws — a customer's
CRM being down must not fail a registration, a scan at the door or a survey
submit. Add a topic = add a `TOPICS` entry plus a `fireWebhooks` call where the
thing actually happens; there is no trigger and no poller, so a new
registration path that skips the call is silently invisible to integrators.
`registrantPayload()` exists because seven places create a registrant and a
receiver parsing seven shapes is a receiver that breaks.

**`/api/v1` is the machine API** (`routes/integrations.js`, migration 064),
mounted **above** `resolveEvent` for the same reason the mobile auth routes are:
an automation tool authenticates as the tenant and names the event by id, never
by subdomain. Auth is `Bearer <key>` against `tenant_api_keys`, stored as a
SHA-256 hash with a clear prefix so a human can tell two keys apart and we can
reconstruct neither.

It exists because Zapier and Make do not want a settings page — they want to
subscribe and unsubscribe themselves. **A subscription is a row in `webhooks`**,
so machine-made hooks fire through the same signed, SSRF-fenced, never-awaited
dispatcher and appear in the same list; `webhooks.api_key_id` is the only new
column, and its `ON DELETE CASCADE` is what makes "revoke the key" mean
"disconnect the integration" rather than leaving hooks firing into a Zap nobody
owns. Building that shape once answers "how many native connectors" for Zapier,
Make, n8n and any customer's own integrator — which is why there are no
per-vendor HubSpot or Salesforce adapters here and should not be.

API keys are created on `webhooks.html`, alongside the hooks they will make.
The key is shown once at creation and never again, the same way a webhook
signing secret is, because in both cases the server keeps only a hash. Revoking
warns that the tool's own subscriptions go with it — an organizer who thinks
revoking merely stops future calls would be surprised by the cascade.

`GET /api/v1/samples/:topic` is the endpoint that decides whether an integration
ever gets finished: without it Zapier's test-trigger step has nothing to map
fields against until the event produces a real delivery. It is built by
`envelope()` rather than hand-written to look like one, because hand-copying the
key names is exactly how "a field mapped against the sample keeps working
against the real thing" quietly stops being true.

**Every delivery is logged and a failure is retried** (migration 145,
`webhook_deliveries`). `fireWebhooks` writes one row per hook; the `webhook-retries`
cron job (`retryWebhooks`) resends due failures with the **same body**, so the envelope
id repeats and a receiver can drop duplicates by it, after 1, 5, 30, 120 and 360
minutes, then gives up. A paused or removed hook ends its retries. Rows older than 30
days are deleted. `webhooks.html` shows the last 50 under "Deliveries".

**A topic nobody fires is worse than a missing topic** — an organizer builds the
integration, tests it, and waits forever. `test-webhooks.mjs` walks the whole
source and fails if any `TOPICS` entry has no `fireWebhooks` call, and if any
lacks a sample. `exhibitor.confirmed` fires from both places a booth is
confirmed (a paid order settling, and an application approved) for that reason.
`session.checkin` fires only on a real first scan — a re-entry is not a new fact
and would give an integrator duplicates from every door.

## Email language and the email editor

Every email goes out in its recipient's language, and every link in it opens
the pages in that language (`?lang=ar`, which server.js keeps in a cookie).
`i18n.js#emailLang(event, lang)` decides: the recipient's recorded language
wins, otherwise the event's `locale`, and an event with `arabic_enabled = false`
never sends Arabic. What is recorded where:

- registrants: `lang`, the form they registered in (030). Paid checkout and
  accepted invitations write it too; a group's members inherit the buyer's.
- exhibitors: `exhibitors.lang` and `package_applications.lang` (114), the
  apply/buy page's language. `exhibitor-emails.js#exhibitorLang` looks it up
  by the address being written to, so no caller carries it. NULL = unknown.
- authors and reviewers: `preferred_language` (066/067).
- speakers and invitees: nothing, so the event's language.

Staff emails (team invites, password resets, demo requests, a speaker's change
request to the organizer) stay English: the dashboard is English.

**Templates.** Every keyed default carries its Arabic copy as `.ar`, and
`getEventTemplate(pool, eventId, key, fallback, lang)` falls back to it when the
event has no row in that language. There is no English fallback for an Arabic
recipient: a tenant who customised only English sends Arabic readers the
built-in Arabic. `email-defaults.js` is the one map of every editable key with
both languages; the save route accepts only its keys and the editor reads its
text from `GET email-templates`, so admin.html's `BUILTIN_TEMPLATES` holds only
name, category, hint and tags. The editor's English/Arabic tab edits the row
for that language. A tenant's own (campaign) template pairs languages by
**name**, and both send paths pick the Arabic sibling for Arabic registrants.
`test-email-template-keys` holds that every key is in both lists, has Arabic,
uses the same merge tags in both languages, and that every tag is documented.

Fixed chrome (headings, buttons, footnotes) is not editable and goes through the
`i18n.js` dictionary; `emailShell` takes `lang` for direction, font and dates.

**A type's own confirmation.** `email-templates.js#sendTicketEmail` is the one
ticket sender (free form, paid settlement, approval, resend, ticket desk), and
it checks first whether the registrant's attendee type has its own
`invited_confirmation:<type id>` row **in the recipient's language**
(`typeHasOwnCopy`). If so that email goes instead, through
`invitations.js#sendInvitedConfirmation`, with the same group and share links
the usual ticket carries and every registrant merge tag. Otherwise: the event's
`confirmation` override, then the built-in. A failed lookup falls through to
the usual ticket, never to no email. The import between `email-templates.js`
and `invitations.js` is circular on purpose; both only call each other at send
time, so keep it that way (no top-level use of the other's exports).

**Form answers as merge tags.** `{{field:<merge_key>}}` puts a registration
answer in any registrant email (ticket, override, status emails, campaigns,
scheduled sends, the type confirmations). `event_registration_fields.merge_key`
(127, unique per event) is set once from the label by
`email-templates.js#ensureMergeKeys` (suffixed `_2`, `_3` on a clash) and never
changed by a rename, so a template keeps working when the question is
relabelled. It is filled when a field is created through the form builder and,
for fields from anywhere else, the first time the builder, the tag list or a
send needs it — so a field made by a page template and renamed before then gets
its key from the new name. The field PATCH route does not accept `merge_key`.
The lookup normalises what was typed with `fieldTagKey`, so
`{{field:Company Name}}` finds `company_name`. Answers load only when a
template uses a field tag, in one query per batch (`attachAnswers`), and lose
`<` and `>` on the way in, because they are the attendee's own typing going
into HTML. `GET /events/:id/merge-tags` lists the tags, so the editors show
exactly what resolves; the form builder shows each field's tag.

**The editor.** The category dropdown has no "All" and opens on Registration;
the list keeps one height and scrolls. Besides `BUILTIN_TEMPLATES` it lists two
rows per attendee type (`Invitation: <type>` under Invitations,
`Confirmation: <type>` under Registration), built from the event's types and
starting from the event's own copy until saved; Reset deletes the row and the
type goes back to the event's email. The save route accepts those keys only
for a non-exhibitor type of the same event. Registrant emails list
`REGISTRANT_TAGS` plus the field tags.

**Status emails.** `registration_pending` goes out when a public registration
needs approval; `registration_waitlisted` and `registration_rejected` when the
organizer moves someone there (single edit or bulk). Approval and promotion off
the waitlist send the confirmation, as before.

**The WhatsApp confirmation goes out automatically** next to the ticket email
(`whatsapp.js#sendWhatsAppTicket`): free registration, paid settlement, approval,
promotion off the waitlist and an accepted invitation. It needs the event's WhatsApp on
and an approved `confirmation` template, and the person either ticked the WhatsApp box
or was invited on WhatsApp (`whatsappTicketEligible`, tested without a database). It
never blocks or fails the email. An organizer's "resend confirmation" stays email only.

## After registration: segments, in-app prompts, offers

Spec and decisions: `docs/FOLLOW_UPS.md`. The fences that matter:

- **One audience builder.** `audience.js` (pure) is the only place an audience
  becomes SQL; email (`email-templates.js`), WhatsApp (`whatsapp.js`) and the app
  channel (`segments.js#audienceIds`) all go through it, and `audience-picker.js`
  is the one picker on every send screen. Don't add a key to one channel only.
- **Anonymous answers never pick anyone.** Survey-answer filters join on
  `registrant_id` and check the survey's current `anonymous` flag.
- **Segments are rules, evaluated live.** `segment_members` holds only hand edits
  (`excluded` = taken out). A rule-less segment is hand-picked only, never everyone.
- **`outreach` is "sent to you in the app".** A mandatory survey cannot be
  dismissed (the server refuses); answering anywhere closes the row.
- **An add-on order (`orders.kind = 'addon'`) sits on an existing registration.**
  `settlePaidOrder`, the confirmation emails and `refundOrder` branch on it, so the
  buyer is never re-confirmed, re-emailed or cancelled, and a cancelled delegate is
  never revived. Guests it creates carry its `order_id`.
- **Add-ons never reach the registration form**: `/api/tickets` filters
  `sold_as = 'registration'` and `/api/checkout` refuses an add-on.
- **Session gate**: `addons.js#sessionGate`, asked at every first session entry;
  offline sync records the scan and flags it.
- **Waitlist for a sold-out add-on** (migration 144, `addon_waitlist`). The offer page
  shows "Join the waitlist" on a sold-out add-on; `POST /api/offers/:id/waitlist` takes
  only the buyer the link names. The `addon-waitlist` cron job
  (`routes/tickets.js#runAddonWaitlist`) emails the next person per free place, marks
  the row `offered`, `done` once they hold it and `lapsed` after 24 hours. **No place is
  reserved**: the email says first come, first served, and anyone can still buy it.
- **Certificates can require minutes in sessions** (migration 143,
  `badge_templates.min_attended_minutes`). `routes/certificates.js#measuredMinutes`
  sums scan-in to scan-out per session, clipped to the session's times; no check-out,
  no credit. `{{hours}}` stays the scheduled length; `{{hours_attended}}` is measured.

## Workforce (staff management)

Migrations 133–137, one per phase of the build plan (Claude doc "Staff
Management Module — Build Plan"). Phase 1: the tenant's pool of temporary event
staff, and per event the roles, zones, shifts and assignments, with labour-rule
checks and a coverage grid. Phase 2: the public application form, the pipeline
and onboarding checklist, briefings, broadcasts with read and acknowledge
receipts, and staff badges. Phase 3: the staff app, clock-in by rotating zone QR,
breaks, the live board, late and no-show handling, standby offers, emergency
alerts, auto-fill. Phase 4: tasks, incidents, equipment, meals, gate checks,
ratings, payroll and its export, the agency portal, budget. Phase 5: documents
with expiry alerts, contracts, training with quizzes, transport and
accommodation, Ajeer permits, Saudization and volunteer reports.

Files: rules in `workforce-rules.js` (pure, import-free, served to the browser);
dashboard routes in `routes/workforce.js` (Phases 1–2) and
`routes/workforce-ops.js` (3–5), both at `/dashboard/api`; staff- and
agency-facing routes in `routes/workforce-public.js` at `/api`; the day's server
logic (zone codes, clock entries, offers, the sweep) in `workforce-live.js`;
sending in `workforce-broadcast.js`; the staff pages in `workforce-renderer.js`
(`/staff-apply`, `/staff`, `/staff/clock`, `/agency`, the manifest and service
worker); the page `workforce.html` (On site → Workforce) and the kiosk
`workforce-zone.html`. Cron: `workforce-alerts`, `workforce-documents`,
`workforce-retention`.

Not built, on purpose: WhatsApp one-time-code sign-in (the link token is the
credential, with one bound phone), SMS and push, a native supervisor tab in
evenclo-mobile (supervisors use the Live tab on any browser), shift swaps
between two people (release plus standby offer instead), Mudad/Qiwa APIs
(file export only), money movement.

- **Per tenant, not per event.** `tenants.workforce_enabled`, switched by an
  employee in admin-dashboard.html (`PATCH /admin/api/tenants/:id/workforce`); it
  is a paid add-on. Every route refuses with 403 while it is off. The nav reads it
  from `/me` (`SURFACES` `when(ev, me)`), because the event objects the shell
  caches do not carry tenant flags. The feature switches on `events`
  (`networking_enabled` …) are per event; this one is not, because the pool
  belongs to the tenant.
- **One person, once per tenant.** `staff_members` (tenant-scoped) joins each
  event through `event_staff`, so ratings and do-not-rehire carry across events.
  Roles, zones, shifts and assignments are per event and every query matches
  their `event_id` against an event the caller's tenant owns.
- **Roles.** `staff_manager` (the module, nothing else; can see ID numbers) and
  `supervisor` (reads the module; live actions come in Phase 3). `can.workforce`
  / `can.workforceRead` in `auth.js`; migration 133 widens `users_role_check`.
  Neither role is in `can.read`, so neither reaches any other dashboard surface.
- **ID numbers.** Stored as `crypto-util.js#encryptJson({v})` in `id_number_enc`,
  plus `id_number_hash` (`lookupHash`, HMAC on `id_type:number`, used only to find
  duplicates) and `id_last4` for display. No list or detail response carries the
  encrypted value or the hash. The decrypted number leaves only through
  `GET /workforce/members/:id/id-number`, owner/admin/staff_manager, and each call
  writes `workforce.id_view` to `audit_log` (it is a GET, so the auditTrail floor
  does not see it). Saving an ID number without `PAYMENT_ENC_KEY` is a 503.
- **Assignments are checked once, in `checkAssignment()`.** The shift builder
  calls the same function to colour candidates, and the server re-runs it inside
  a transaction holding the shift row `FOR UPDATE` (two managers cannot both take
  the last slot). Blocks (409, no override): headcount full, gender rule on the
  role or zone, gender unknown where a rule applies, do-not-rehire, overlapping
  shifts, more than `max_presence_hours` at the venue in one day. Warnings (409
  with `needs_override` until the request carries `override_note`): daily and
  rolling-7-day paid hours (Ramadan caps inside `ramadan_start..end`), working
  days in a row, missing skills. An override is stored on the assignment and
  written to `audit_log` as `workforce.rule_override`.
- **Labour rules are event settings.** `events.workforce_rules` over
  `DEFAULT_RULES` (the KSA preset from the plan; Saudi counsel still has to
  confirm the article text). A shift counts toward the venue day it starts on.
  Breaks are derived, not stored: one unpaid `break_minutes` per
  `break_after_hours` worked. Limits count this event's shifts only, not the same
  person at another event of the tenant (a `shortcut:` in the file).
- **Moving a shift does not re-check the people on it.** The page re-runs the
  rules after a move and warns; the server accepts the move. Phase 3 should
  decide whether a move that breaks a block is refused.
- **CSV import** (`POST /workforce/members/import`, `csv-util.js#parseCsv`) is all
  or nothing: any bad row returns every row's error and writes nothing. A row
  matching someone by phone or by ID type + number fills their blanks and adds
  list entries (`mergeMember`); it never overwrites. A person twice in one file
  merges into the row the file just created. Optionally puts everyone on the
  current event.
- **PDPL.** Consent is recorded per person (`consent_at`, `consent_source =
  'organiser'` when the organiser ticks it for a manual or CSV entry,
  `'application'` when the person ticks it on the form). The `workforce-retention` cron
  job deletes members with no event inside `tenants.workforce_retention_days`
  (default 365) after their creation, cascading to their event rows.
- **The application form** is a Form Builder mode (`FLAT_MODES.staff`,
  `staff_form_fields`, same contract as `exhibitor_form_fields`) plus fixed
  fields the form always asks (name, phone, ID, consent …). `/staff-apply` serves
  a CMS `staff-apply` page first, like `/exhibit`; `?embed=1` is the bare widget
  the `staff_apply` section iframes. It answers only while the tenant has the
  module and `events.workforce_apply_open` is on, and is rate-limited per IP.
- **An application never writes to someone already in the pool.** A match by
  phone or ID gets an `event_staff` row (stage `applied`) and nothing else; what
  they typed is kept as `form_response._submitted`. The reason: the inbox link
  goes to the contact details on file, so letting a stranger fill a blank email
  would hand them that person's messages. The answer is the same 201 whether or
  not the person was known.
- **Pipeline.** `applied → shortlisted → approved → onboarded`. `checkAssignment`
  blocks (`stage`) anyone not approved or onboarded. The checklist (briefing,
  training, uniform, badge; timestamps in `event_staff.checklist`) moves an
  approved person to onboarded when complete and back when an item is cleared
  (`applyChecklist`).
- **The staff inbox** is `/staff?t=<event_staff.link_token>` (64 hex, unique,
  matched on the subdomain's event too). Opening it marks every broadcast read;
  the button acknowledges one; "I have read the briefing" ticks the checklist.
  Briefings (event-wide and per role, English and Arabic) are tenant markdown
  rendered by `kb-renderer.js#mdToHtml`, which escapes first.
- **Broadcasts** go to everyone approved, or to whoever holds a live assignment
  in a role, zone or shift. Receipts are written in the request; email and
  WhatsApp go out after the response, ten at a time (a `shortcut:`), and each
  channel's outcome lands in `broadcast_receipts.channel_results`. WhatsApp
  needs an approved template with key `staff_broadcast`; its `staff_link` tag
  is refused on any other key (`TEMPLATE_TAGS[...].only`), since nothing else
  fills it. No SMS, no push: Phase 3.
- **Badges** are `badge_templates` rows picked per role
  (`staff_roles.badge_template_id`), printed through `badges.js#renderBadgeBatch`
  (`GET …/workforce/badges.html`) with `event_staff.badge_ref` as the QR. A
  person's role is that of their earliest live shift; one template per print.
  The badge code is what supervisors scan for clock-ins, meals, gates and
  equipment.
- **Clock-in.** A zone screen (`workforce-zone.html`) shows a QR of
  `/staff/clock?z=<zone>&c=<code>`; the code is `zoneCode(staff_zones.qr_secret,
  minute)`, six characters, and the secret never leaves the server. The phone
  camera opens the URL; the app (token kept in localStorage) posts it with the
  time it was scanned. The server accepts the code for that minute or the one
  before, at a time no more than 12 hours old and not in the future, so offline
  scans queued on the phone still count (`captured_offline`). The first clock-in
  binds `event_staff.device_id`; another phone is refused until a manager
  resets it. Entries must follow in order (in, break, back, out). GPS only
  flags `outside_radius`; it never blocks. Ajeer expiry blocks clock-in.
- **Live states** come from `liveState()` over the entries: upcoming, late
  (after `late_grace_minutes`), missing, on shift, break due (a stretch past
  `break_after_hours`), on break, done. `runWorkforceAlerts` (cron) tells the
  late person once, and at `no_show_minutes` marks a no-show and offers the slot
  to standby people whose window covers the rest of the shift and who pass every
  rule outright (`verdictFor`). The first to accept takes it inside a lock on the
  shift; the old assignment becomes `replaced`. A no-show who arrives before
  anyone accepts is put back. The sweep can lag one Scheduler tick.
- **Supervisors** act only under `/events/:id/workforce/live/` (`can.workforceLive`):
  clock people in and out, mark no-shows, approve releases, tasks, incidents,
  equipment, meals, gates, ratings, emergency alerts. Everything else that writes
  is owner/admin/staff_manager.
- **Meals** are counted per shift, not per calendar day: entitled = the
  `per_shift_count` of each live shift running now, used = scans since the
  earliest of those began. (A calendar-day count refused overnight staff after
  midnight.)
- **Payroll** is built from clock entries (`payrollLines()`): minutes past the
  daily cap (Ramadan cap in Ramadan) are overtime at `overtime_multiplier`,
  plus the role's per-shift rate and allowance; volunteers are paid nothing. A
  draft line can be corrected with a reason; sign-off freezes the run. The CSV
  export is a Mudad-style column order (to be checked against Mudad's template),
  carries decrypted ID numbers, is managers-only and audited.
- **Agencies** reach `/agency?t=<staff_agencies.portal_token>` on the event's
  subdomain: their quota, their people, a CSV upload. Uploads land as `applied`,
  never modify a known person (the application rule), and are refused whole if
  they would pass the quota.
- **Training** modules gate a role (`checkAssignment` block `training`); the app
  never receives the answers; passing every module the person needs ticks
  Training. **Contracts** are signed in the app with a typed name, time, IP and
  the sha256 of the exact text; a changed text asks again.
- **Documents** live in the private bucket (`private-upload.js`), read back only
  through an audited route; `workforce-documents` emails managers once about
  documents expiring within 30 days.

Tests: `test-workforce-rules.mjs` (no DB), `test-workforce.mjs` (Postgres).

## One sign-in, every role

Built 2026-11-23. Migration 140, `routes/auth-unified.js`, both apps' sign-in.

- **An organizer holds no other role.** A `users` row (any tenant role) and an
  exhibitor contact, speaker, reviewer, author, registrant (attendee or judge) or
  vendor contact never share an email. Triggers enforce it from both sides
  (SQLSTATE `EVORG`; server.js answers 409 with a sentence). Migration 140
  removed existing overlaps' access, organizer winning: exhibitor and vendor
  contact rows deleted, reviewers and authors disabled, a speaker's email (and
  portal link) cleared so the programme keeps them, registrations kept but an
  organizer's email never signs in as an attendee (`attendee-auth.js`,
  `routes/attendee-mobile.js`).
- **Everyone else may hold several roles**, and one credential opens them all.
  `POST /api/auth/start` says `password` (organizer, or an exhibitor on a
  password event, or an email we do not know) or `code`. `/auth/password` and
  `/auth/verify-code` answer `{ exhibitor, reviewer, attendee, submitter }`
  sessions in each kind's existing shape. One code (`login_codes`) covers every
  code role; a code never opens an exhibitor account on a password event. An
  organizer's email: no code is sent, and `/auth/password` says "use the admin
  app" only after the organizer password matches.
- **Two apps.** The admin app opens exhibitor stands and review panels (judges
  included); one role opens directly, several show a picker that returns when
  the person signs out of one (`src/roles.js`). Organizers still go through
  `/dashboard/api/login` and two-step. The attendee app opens attendee sessions
  (speaker and judge features ride on them) and keeps author sessions for My
  submissions. Each app names the other when the roles live there.
- The per-role sign-ins (`/exhibitor/auth/*`, `/attendee/auth/*`, `/reviewer/auth/*`,
  `/submitter/auth/*`) stay for the web portals and builds already on phones.

Not covered: Workforce staff (link per event, by phone) and the web portals,
which keep one sign-in each.

Tests: `test-one-identity.mjs` (Postgres); apps: `scripts/test-signin.mjs`.

## Vendors (vendor management)

Built 2026-11-23 from the Claude doc "Vendor Management Module: Plan" and the
code check written into it. Migration 139. A per-tenant switch
(`tenants.suppliers_enabled`, employee console), like Workforce.

- **The code says supplier.** "Vendor" already meant an exhibitor picking a stand
  (`/floorplan?pick=`, `exhibitor_tasks`), so tables, files and routes are
  `supplier*`; the screens say Vendors (`/vendors` dashboard, `/vendor` portal).
- **Shape.** A tenant's `suppliers` and `supplier_contacts` serve many events. Per
  event: `event_suppliers` (contract, currency, seat cap, load-in, field values,
  checklist ticks, rating) holding a **snapshot** of its module (`module_def`,
  `module_ref` = `builtin:<type>` or `custom:<id>@<version>`), so editing a module
  never moves a running event. Re-applying a module adds what is missing, keyed on
  task/document/field keys, and deletes nothing.
- **Vendor people are a separate principal** (`supplier-auth.js`, the exhibitor
  pattern): own cookie, JWT audience `supplier`, magic links (60 days,
  re-clickable) and six-digit codes (10 minutes, single use, one code covers every
  role the email holds, then a picker). A session is one `event_supplier_people`
  row, re-read every request: revoking, removing the supplier or switching the
  module off ends it at once. The event comes from the session, never the URL.
  Preview (`?p=`, 15 minutes) reads only and cannot pose as a session.
- **Role slices** (`supplier-rules.js#ROLE_SEES`): vendor admin sees everything of
  their own supplier and builds the team (never another admin; the organizer names
  admins), finance sees payments only, supervisor assigned work plus unassigned
  supervisor tasks, crew their own tasks. A vendor never sees budgets, the approval
  limit or another vendor. Every vendor-side change writes `supplier.*` to
  `audit_log` itself; the dashboard trail never sees those requests.
- **Organizer roles**: owner/admin write; finance records and approves payments up
  to `events.supplier_approval_limit` (VAT included) and sets budgets; checkin
  checks people in and ticks the day-of checklist; viewer reads (`can.supplier*`).
- **Tasks**: assigned → accepted → working ⇄ blocked → done, or rejected; proof
  (file/photo) is a file on the task's thread and `done` needs one when asked;
  `depends_on` holds work until the dependency is complete; the organizer signs
  off or sends back with a note. Organizer-owned tasks (approve menu, lock
  headcount) are completed by the organizer only.
- **Requests**: change, extra cost, extension, information, issue. Approved change
  or extra cost adds to `change_orders` (contract value + budget); an approved
  extension moves the task. An issue on a task blocks it; a high open issue turns
  the vendor red. Every decision is a line in the thread (the decision log).
- **Payments are recorded, never moved**, in `supplier_payments`, never `orders`.
  requested → approved → scheduled → paid (method + reference, proof optional) →
  confirmed or disputed by the vendor. A milestone opens when the task it follows
  is complete; percentages are per event (edit the snapshot). Currency: the
  supplier's, else the event's (`lib/currency.js`).
- **Readiness** (`supplier-rules.js#readiness`): a weighted score (tasks 40,
  documents 25, confirmations 20, settled open milestones 15), the module's rules,
  and flags (late, not accepted after 48 h, missing or expiring documents, unpaid
  deposit within 30 days, one contact only, high issue). Red = a severe flag or
  score under 50; green = every rule passes, no flags, score 85+.
- **Fields go through the Form Builder**: mode "Vendor details", parent = a vendor
  on this event (`v:<id>`) or a custom module (`m:<id>`); kinds add number, date,
  file and photo. Built-in modules carry their fields in code and copy them on
  apply.
- **Default types** (`supplier-modules.js`): 38 in nine groups, catering in full
  from the plan, the rest a common module plus per-type extras. Left out on
  purpose: the People group (Workforce), event tech (evenclo), speakers (speaker
  portal), sponsors (exhibitors).
- **Notifications**: email only (`supplier-service.js#notifyVendor/notifyOrganizer`),
  daily digest per person on request. Invites also give the organizer a wa.me link
  to send from their own WhatsApp. Cron: `supplier-alerts` (not accepted, overdue
  every 3 days, paid but unconfirmed after 3 days, documents expiring before the
  event) and `supplier-digest`.
- **Reports**: CSV (cost against budget by vendor and category, opens in Excel),
  print-to-PDF of the Reports tab, scorecards, history across events per supplier.

Not built, on purpose: WhatsApp sending (needs an approved template per tenant),
Arabic strings for the portal (labels go through `i18n.js#t`, so it is dictionary
entries), multi-currency budget totals (other currencies are listed apart), money
movement, a native app screen.

Tests: `test-supplier-rules.mjs` (no DB), `test-suppliers.mjs` (Postgres).

## EventHub (agencies and freelancers)

Built 2026-12-20 from the plan in `docs/eventhub/plan.html`. Migration 146. evenclo's
own directory of event agencies and freelancers at `eventhub.<base domain>`: they
register, list services, prices, cities and availability, and evenclo staff search
them and send requests. Clients cannot browse yet; they join a waitlist on the
home page.

Files: rules in `hub-rules.js` (pure: the service list, role fields, cleaning,
completeness, the licence rule); provider sign-in in `hub-auth.js`; the provider
side in `routes/eventhub.js`; pages and email shell in `hub-renderer.js`; staff
routes in `routes/hub-admin.js` (`/admin/api/hub/*`) and the page
`eventhub-admin.html` (admin console → EventHub). Cron: `eventhub`.

- **Global, not per tenant.** `hub_*` tables carry no `tenant_id` or `event_id`: a
  provider belongs to evenclo. Only employees read across providers; a provider
  reaches only rows behind their own `provider_id`, taken from the session.
- **Its own host.** `eventhub` is in `RESERVED_SUBDOMAINS`; the router is mounted
  above `resolveEvent` like the knowledge base, gates on `lib/deployment.js#hubHost()`
  (`EVENTHUB_HOST` overrides it locally), and 404s anything else on that host, so
  `/admin/api` and repo files never answer there. Email links use `hubOrigin()`.
- **A separate principal.** `hub_people` rows, cookie `evenclo_hub` (host-only),
  JWT audience `hub`, re-read every request. Sign-in is an emailed six-digit code
  keyed by email (`hub_codes`; five wrong guesses kill it). Starting sign-in with an
  unknown address mails a pointer to register, never a code, and answers the same
  200. `requireHub` also refuses any request whose `Origin` is another host,
  because the CORS allowlist trusts every `*.evenclo.com` origin and an event page
  can run a tenant's script.
- **Not part of "One sign-in, every role".** A hub person opens no session in
  either app, so an organizer's email may also own a hub profile (open decision 2
  in the plan; the trigger was not extended).
- **Agencies sign up with a work email** (`payments/pricing.js#isWorkEmail`; the
  free-mail list grew regional domains for this). One agency per email domain
  (unique index): a second person from the domain joins as a member and can do
  nothing until an owner approves them. `domain_verified` is the website sitting
  on that domain.
- **One service list** (`SERVICES`, 42 in 8 groups) serves agencies, freelancers,
  search and the waitlist. Role fields (`DETAIL_FIELDS`: gender, height, uniform,
  shifts, security years, rigging, Gulf work status …) are kept only for the
  groups a freelancer picked; Gulf fields only when they live or work in Saudi
  Arabia or the UAE. No national ID numbers: Workforce holds those, encrypted.
- **Review.** `draft → pending → approved | changes_requested | rejected`, plus
  `hidden` by staff. Sending for review needs `completeness().ready`: hosts, guards
  and crew pass with a photo and two named past events instead of a portfolio.
  An approved agency that changes its name, website or registration number goes
  back to `pending`. Every decision but hide emails the provider with the note.
- **The licence fence.** Security services (`licence: true`) need a licence file
  with an expiry before review, and match a search only while a licence for that
  service has `checked_at` (staff opened it) and has not expired. The rule is
  `hub-rules.js#licenceValid` and, for search, `LICENSED` in `routes/hub-admin.js`.
- **Files.** Logos, photos and portfolio images go to the public asset bucket under
  `hub/<provider>/` (no SVG); CVs, licences, certificates and registration
  documents go to the private bucket and come back only through the provider's
  session or `GET /admin/api/hub/media/:id/file`, which writes `hub.file_view` to
  `audit_log`. Migration 146 dropped `audit_log.tenant_id NOT NULL` (production's
  table predated 082), so tenant-less staff actions are no longer lost.
- **Availability** is a status plus booked date ranges; setting it or pressing
  "Still available" stamps `availability_confirmed_at`, fresh for 14 days. Search
  ranks fresh first; "free between" excludes `not_taking`, busy-until and overlaps.
  The `eventhub` cron emails approved providers stale for 28 days (once a month,
  claimed with `FOR UPDATE SKIP LOCKED`) and deletes drafts untouched for 180 days
  with their private files.
- **Requests.** Staff send one to a shortlist or picked providers; only approved
  providers receive it. Each gets a `hub_request_recipients.token` link that
  answers that one request without signing in; signed-in providers answer from
  `/me`. Yes is not a booking. Closing a request stops answers.
- **The client waitlist** (`hub_client_waitlist`, one row per email, upserted) is
  the home page form: no honeypot (autofill filled the last one), a 1.5 s timing
  check and a per-IP limit. Staff export it, mark people contacted and erase rows.
- **CSV exports** start with a BOM (Excel reads Arabic) and pass every cell
  through `csvSafe()`, so a typed `=formula` stays text.

Not built, on purpose: client accounts and browsing (phase 2 in the plan),
public profile pages, messaging, reviews, payments, WhatsApp sending (staff get a
wa.me link), moving a provider into a tenant's Vendors or Workforce.

Tests: `test-hub-rules.mjs` (no DB), `test-eventhub.mjs` (Postgres).

## Outreach (evenclo's own sales email)

Not a tenant feature: evenclo writing to the organizers it sells to. Only leads
scoring below 6 in the leads repo's `leads.csv`; stronger leads stay with the
founder by hand. Decisions and the founder's setup steps: `docs/sales/OUTREACH_AUTOMATION.md`.

- **Tables (migration 141)** are global like `demo_requests`: no `event_id`, read
  from `/admin/api/outreach/*` only (`outreach.html`). The CSV is imported once;
  after that `outreach_leads` is the master and a re-import only adds organizers.
- **Rules live in `outreach-rules.js`** (pure, `test-outreach-rules`): enrol only
  when the next event is 6-16 weeks out; three emails on days 0, 4 and 11, the
  later two in the same Gmail thread; Sun-Thu 10:00-14:00 Cairo; 20 a day, one
  per cron run, 4 minutes apart. A merge field the lead lacks blocks the lead
  (`blocked_reason`), never sends a gap.
- **Never Mandrill.** `outreach-mailer.js` sends from a Google Workspace mailbox
  on a separate domain through the Gmail API, so a spam complaint costs that
  domain, not the account that carries every registration email. The same
  mailbox is read for replies and bounces. **Real leads are written to only with
  `OUTREACH_SEND_LIVE=1`**; anywhere else every email goes to `OUTREACH_TEST_TO`
  (staging and local copies hold real addresses).
- **Any reply stops the sequence and goes to the founder; no reply opts out**,
  whatever it says. Opting out is only the Unsubscribe link in the footer or
  the mail app's own button (the one-click `List-Unsubscribe` POST); it writes
  `outreach_suppressions`, which no status change can undo. A "no" is the
  founder's call (declined parks 6 months). The link's GET shows a button
  rather than acting, because mail scanners open links.
- **First line per campaign:** `template`, `claude_hold` (Claude drafts from the
  lead's `hook`, waits 24h for an edit) or `claude_auto`. Claude sees only the
  hook and the event, and is told to use nothing else.
- **LinkedIn is never automated** (account bans): leads with a profile and no
  email get a copy-and-mark-sent queue in the tab.
- A step left in `sending` means a run died mid-send; Gmail may have taken it,
  so it is retried only by hand.

## Scheduled work

No queue system. Every job is one row of `CRON_JOBS` in `server.js`, which gives it both an `/internal/cron/<path>` endpoint (Cloud Scheduler, secret-gated) and a slot in the opportunistic fallback on request traffic. **Each job keeps its own last-run stamp**: the fallback runs any job not run in 5 minutes, so a job Scheduler calls stays off the serving path and a job it does not call still runs. (One shared stamp once let the two Scheduler jobs silence trivia, steering, recovery, retention and hold expiry entirely; a booth whose checkout was abandoned stayed `held` forever.) A new job is a new row, never a new handler. A worker library is not the next step here: the fallback is fire-and-forget and calls `next()` immediately, so it never adds latency to a request — the only cost is CPU and pool contention on the serving instance, which is what a Scheduler job per row removes. The WhatsApp campaign dispatcher claims rows with `FOR UPDATE SKIP LOCKED` and skips already-messaged recipients so concurrent/retried runs never double-send.

## Knowing when it breaks

`error-reporting.js#reportError` is the only error sink, wired into all three
top-level handlers in `server.js` (the Express error middleware,
`unhandledRejection`, `uncaughtException`). There is no Sentry and no agent:
Cloud Run already ships stderr to Cloud Logging and Error Reporting already
reads it — what was missing was the shape. **Cloud Run splits stderr on
newlines**, so `console.error(err)` scatters a stack trace across a dozen
unrelated single-line entries and Error Reporting groups none of them; that is
why production read as quiet rather than healthy. So it writes **one line of
JSON** per error, stack inside `message`, carrying the `ReportedErrorEvent`
`@type` marker Error Reporting keys off, plus `event_id`/`tenant_id` because
"which tenant is seeing this" is the first question asked of any error here.

It must **never throw** — it runs inside the last-resort handler and inside
`uncaughtException`, where an exception replaces a diagnosable crash with an
undiagnosable one. Non-Error throws get a synthesised stack rather than being
dropped, and unreadable request context is omitted rather than fatal.

**A sender that needs `pool` and is not given one fails before the network, and
the try/catch around it hides that.** Every sender in `exhibitor-emails.js` looks
up the event's override template first, so `sendBoothConfirmed({ event, to, ... })`
with no `pool` throws on `pool.query` — and the call site's catch turns that into a
soft `email_sent: false`, which is right for a mail outage and catastrophic here:
the booth is granted, the row is committed, the audit line is written, and the
portal link plus the ONLY copy of an unrecoverable generated password are gone.
That is exactly what the comp/barter grant did, and it was the one call site of the
fourteen that had been missed. A destructured parameter that is simply absent is
legal JavaScript and invisible to every linter, so `scripts/test-email-args.mjs` is
the check instead: it reads which senders declare `pool` and walks every call site.

**`sendRawEmail` reports its own failures through it, and that is the fourth
sink.** It has never thrown — it RETURNS `{ ok:false, error }`, which is right
because a mail outage must not fail a registration. But four callers wrapped it
in a `try/catch` that therefore caught nothing and then answered success, so
every one-time code and magic link in the product reported "sent" whether or not
it left the building, with an empty inbox as the only symptom.

Reporting from inside `sendRawEmail` rather than at each call site is the point:
there are five senders today and the next one will not have to remember. The
return contract is unchanged, so `invitations.js` — the one caller that always
read `.ok` — keeps working.

Where a caller CAN be told, it now is: the organizer's speaker portal-link
endpoint is authenticated, so it answers 502 with the real reason. The public
ones still answer 200 regardless, because an unknown address must respond
identically to a real one or they become probes for who is speaking, who has a
booth and who submitted. **That combination — must answer 200, cannot report —
is the general shape to watch for**: such an endpoint is unobservable unless
something underneath it reports. `scripts/test-email-failure.mjs` holds the
property with no database and no network.
`scripts/test-error-reporting.mjs` asserts both properties with no database and
no network by swapping `process.stderr.write`.

**Every ticket email leaves a `communications_log` row.** Free registration,
paid settlement and the organizer's resend/approve all go through
`email-templates.js#sendTicketEmail` (override template, else the built-in) and
`logEmail`. Before that, only the organizer's own resends were logged, so a
bounced first ticket was a stderr line nobody read. The overview reads
`GET /events/:id/email-failures` (latest attempt per person and kind, last 30
days, failed only) and offers a one-click resend; a later success clears the
person. `scripts/test-email-failures.mjs` holds it.

`GET /_healthz` is the uptime-check target — above `resolveEvent` so it answers
on the bare Cloud Run URL, and it runs `SELECT 1` on purpose: a probe that stays
green while Postgres is unreachable is answering a question nobody asked.

**The underscore is load-bearing.** It was `/healthz` and that route was
unreachable for its whole life: Google's edge intercepts that exact path and
returns its own branded HTML 404 — no `server` header, no request-log entry,
the container never sees it — so any uptime check aimed at it was measuring
Google's error page. Verified reachable at `/_healthz` on both
`dashboard.evenclo.com` and staging (`{"ok":true}`); the bare `evenclo.com`
apex answers with the Firebase landing site, which is correct — probe the API
hosts, not the apex. Do not rename it back, and point any new monitor here.

## In-progress: Meta (Facebook) ads integration

`lib/meta/*` and `routes/meta*.js` (OAuth, token refresh/health job in `jobs/meta-token-health.js`, ad account connections, insights, creatives, targeting sync, a `mirror-db` cache) are mounted at `/dashboard/api/meta`, but only when the Meta secrets are configured (`lib/meta/config.js#assertMetaConfig`) — treat as work in progress, not a live feature, unless told otherwise. `jobs/meta-token-health.js#runMetaTokenHealth` is written but has no `/internal/cron/*` endpoint calling it, so token refresh does not actually run.


## Help-centre SEO and robots.txt

- The help centre (`kb-renderer.js`, `routes/knowledge.js`) has one URL per language: Arabic is the same path with `?lang=ar`. Each page canonicalises to **itself** and carries `hreflang` en / ar / x-default for the pair. The sitemap lists both URLs per page with `xhtml:link` alternates. `scripts/test-kb.mjs` holds all three.
- `/robots.txt` answering `User-agent: *` / `Disallow: /` is decided by `lib/deployment.js#isNoCrawlHost`: `dashboard.<base>`, `api.<base>`, and every host when `BASE_DOMAIN` is not `evenclo.com` (staging). Event subdomains, the apex and `knowledge` are never matched (knowledge serves its own `Allow: /` file). The route is in `server.js` above the host-specific mounts; `scripts/test-robots.mjs` guards it. Dashboard `.html` pages stay `noindex` by header, since a Disallowed URL is never re-read by Google.
