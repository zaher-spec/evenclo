# Floor plan parity: the plan

2026-11-15. Goal: an organizer or attendee who has used ExpoFP finds our venue map
and floor plan familiar on first sight, in both the public map and the builder.
Section 11 records what has been built; everything else is still the plan.

**What "similar" means.** Same layout pattern, same tool vocabulary, same
shortcuts, same order of steps. Not their artwork: no copied icons, card
colours, chip styling or wording. The public map takes the event's branding
tokens; the builder stays on `dashboard-skin.css`.

## 1. What was studied

- The public demo (`demo.expofp.com`), driven in a headless browser at 1440x900
  and 390x844, plus its `data.json`, `fp.svg` and `wf.data.js`.
- Their help pages for the Designer (`/pages/designer`, `/pages/advanced-design`,
  `/pages/how-to-draw-wf`).

**The builder was not seen.** It is behind a login. Everything in section 4 comes
from help text, so positions of panels are partly inferred. Before P5 starts,
get screenshots from a real account (they have a free tier) and correct section 4.

Findings that shape the plan:

- Their viewer is MapLibre GL, the same library as `venue-viewer.js`. One viewer
  for browsing, selling and directions. So: build on the 2.0 viewer, and
  `/floorplan` keeps only stand mode in the end.
- Their plan is one SVG in metres with named layers per level, georeferenced
  onto a street map. Ours is level metres plus a `georef.js` affine. Same model.
- Their routing data is corridor lines per level with `unaccessible`,
  `unidirection`, `virtual` and `weight`. Same model as `wayfind.js`.

## 2. Decisions taken

| Decision | Choice |
|---|---|
| Which viewer | The 2.0 viewer (`/venue`). `/floorplan` public mode retires in P4 |
| Street basemap | In-house: an OpenStreetMap extract per venue, stored with the package. No tile provider, no key |
| Look | Their layout and behaviour, our tokens |
| Guided tours, their "we build it for you" service, GPS blue dot beyond 2.0 | Not doing |

## 3. The public map (what the attendee sees)

Target layout, from the demo:

```
┌ advertiser logo strip (paid, rotating) ────────────────────────────┐
│ [≡ Search        🔍]  (Exhibitors 110)(Sessions 20)(Visited)        │  [2]
│                       (Bookmarks)(Categories 17)(Products 12)(…)    │  [1] levels
│                                                                     │
│   left panel 390px:            full-screen map                      │
│   list / card / directions                                          │  [+]
│   (bottom sheet on phones)                                          │  [−]
│                                                                     │  [⛶]
└─────────────────────────────────────────────────────────────────────┘
```

| # | Behaviour in the demo | Ours today | Work |
|---|---|---|---|
| A1 | Map fills the screen; search pill, chip row, level switcher, zoom and fullscreen float on it | 2.0 has search, amenity chips, levels, sheet | Re-lay-out `venue-viewer-renderer.js` |
| A2 | Chips carry counts and open a list in the left panel: Exhibitors, Sessions, Visited, Bookmarks, Categories, Products, then amenity groups | Five amenity chips | Extend the chip table in `venue-viewer.js` |
| A3 | Exhibitor list: A-Z, featured first, each row shows booth and level | None | New list view over package `places` |
| A4 | Zoomed out: hall blocks and hall badges. Zoomed in: booth number top-left, logo inside, name when no logo | Booth fill only | MapLibre symbol layers with zoom ranges; logos via `addImage` |
| A5 | Free booths show number, size, price | Only in `/floorplan` | Package carries size and price for free booths |
| A6 | Selecting dims everything else and outlines the booth | No | One dim layer plus a highlight filter |
| A7 | Card: Directions, Visited, bookmark, share; hero image; tag chips (featured, booth+level, grouped categories); description; logo; video; gallery; address; two custom buttons | Logo, description, links, handouts, products | Card layout; data in P1 |
| A8 | One exhibitor, many booths; one booth, many exhibitors | Unverified for many-per-booth | Check `exhibitor_packages`; card lists all booths |
| A9 | Directions panel: start picker, swap, Accessible toggle | Start picker and route | Swap button; step-free flag on corridors if 2.0 lacks it |
| A10 | Street map around the venue with transport and parking | Georef exists, no surroundings | P6 |
| A11 | Sessions listed and located in their room | Sessions exist, not on the map | Package gains session-to-room rows |
| A12 | Advertiser logo strip across the top | No | `advertise` flag, P1 |

Kept from ours and not in theirs: Arabic-aware search, the map never mirroring
in Arabic, near-miss welding, sign-QR "you are here", kiosk mode, offline
package in the apps.

## 4. The builder (what the organizer sees)

Target layout, from their help pages:

```
┌ top bar: undo redo │ copy paste │ flip rotate │ align order │ group lock │
│          bulk rename │ statistics │ booth search │ Save ⟲ versions        │
├──┬───────────────────────────────────────────────────────────────┬───────┤
│  │ booth properties popup (appears top-left on select)            │layers │
│T │                                                                │ 👁 BG │
│O │                         canvas, grid                           │ 👁 Booths
│O │                                                                │ 👁 WF │
│L │                                                                │ ...   │
│S │                                             [m/ft] [grid 1 ▾]  │       │
└──┴───────────────────────────────────────────────────────────────┴───────┘
```

Tool vocabulary to match (their names):

| Tool | Behaviour | Ours today |
|---|---|---|
| Select / Pan | Drag-select several objects; pan the canvas | Both editors have select |
| Booth (grey) | Drag from toolbar; default 3 x 3 m | `exhibits.html` floor tab |
| Other space (green) | Stage, room, food court; not reservable | 2.0 units and amenities |
| Booth arrows | Click an arrow on a booth to make an aligned, next-numbered copy | Not present |
| Bulk rename | Type a start number, click booths in order | Renumbering exists in `exhibits.html`; check it matches |
| Select all such booths | Same colour, type or price | Not present |
| Shape, Polyline, Bézier | Walls, outlines, irregular booths; drag nodes | Terra Draw polygons in `venue.html`; none in `exhibits.html` |
| Text | Aisle and entrance labels | Label pins |
| Icons | Built-in set or upload; colour, size, background | `seat-decor.js` kinds |
| Flip, Rotate 15° | Ctrl rotates about the object's own axis | Partial |
| Align, Order, Group (Ctrl+G), Lock | Standard | Align and lock exist; group in `venue.html` only |
| Viewbox | Draw a rectangle, "Set as viewbox": the opening view | Not present; viewer fits to level |
| Booth properties | Name, type, price, exhibitor, three colours (available, hold, sold), description | Split across booth panel and packages |
| Wayfinding | Draw lines, move to WF layer; per-line Unidirectional, Inaccessible, Virtual | Corridors as aisles; flags to add |
| Layers | Right-side list with an eye toggle; per-level layers | `venue.html` has levels and layers |
| Units and grid | Bottom-right: m/ft, grid 0.1 to 10 | Grid exists; no ft |
| Statistics | Counts of available, on hold, reserved | Dashboard has it elsewhere |
| Save and versions | Every save is a version, with who saved it; one click restores | `venue_versions` on publish only |
| Shortcuts | Ctrl+Z, Ctrl+Y, Ctrl+C, Ctrl+V, Ctrl+G | `venue.html` has two; `exhibits.html` none |

**The structural question.** They have one Designer. We have two: `exhibits.html`
(booths, percent canvas) and `venue.html` (building, levels, corridors). Halls
are placed on levels by a transform so `event_booth_units` stays the only booth
table.

Chosen default: **keep two data models, show one builder.** `venue.html` gains a
Booths layer that edits `event_booth_units` through the hall placement
transform, with the toolbar above. `exhibits.html?tab=floor` stays as it is
until that layer covers everything it does, then becomes a link into it.
Reversible at every step, and no booth data moves.

## 5. Data (P1, one migration)

- `exhibitor_categories` (event-scoped, `group_name`, `name`, `colour`, `position`)
  and a join table. Admin list edited through the Form Builder (`FLAT_MODES`),
  per the repo rule; exhibitors pick theirs in the portal.
- `exhibitors`: `featured`, `advertise`, `hero_url`, `gallery` jsonb, `video_url`,
  `buttons` jsonb (max two), `logo_in_booth`.
- `event_booth_units.geometry`: optional `points` (polygon) and `angle` beside
  x/y/w/h. `booth-3d.js` falls back to the bounding box until it reads them.
- Booth colours: three per booth type, not per booth, with a per-booth override.
- Corridors: `one_way`, `step_free`, `virtual` on aisle geometry.
- `venue_levels` or the package: `viewbox`.
- `venue-package.js` and `test-package-spec.mjs` carry all of it. Every writer
  calls `rebuildEventPackage`.

## 6. The street basemap (P6)

- On venue publish, `jobs/venue-import` cuts roughly 1 km around the venue's
  georeferenced bounds from a public OpenStreetMap build: roads, buildings,
  water, parking, transit stops, names in Arabic and English.
- Stored as one file beside the package in our bucket; phones fetch it with the
  package, so it works offline.
- Drawn under the plan by `venue-viewer.js` in our own muted style.
- "© OpenStreetMap contributors" shown on the map. Required by the licence.
- An unanchored venue shows no surroundings, as today.
- Prerequisite, already noted in `venue-viewer-renderer.js`: label fonts move
  from MapLibre's demo server into our asset bucket.
- A "Refresh surroundings" button in the builder. No schedule.

## 7. Phases

| Phase | Contents | Ships as |
|---|---|---|
| P1 | Migration in section 5; dashboard and portal fields; package carries them | Invisible to attendees |
| P2 | A1 to A3, A6, A7: layout, chips with counts, exhibitor list, card, dim-on-select | New `/venue` look |
| P3 | A4, A5: booth numbers, logos, names by zoom; price on free booths | |
| P4 | Bookmarks, Visited, share link (browser storage; server-side for signed-in attendees). Pick mode in the viewer; `/floorplan` public mode retires | One map |
| P5 | Builder: toolbar, shortcuts, booth arrows, bulk rename, select-all-such, properties popup, layers eye, viewbox, save versions. Then the Booths layer in `venue.html` | Familiar builder |
| P6 | Street basemap; self-hosted fonts | |
| P7 | Polygon and rotated booths end to end; sessions chip; advertiser strip; Accessible toggle | |
| Later | Both mobile apps' `VenueScreen` follow P2 to P4 | |

Each phase leaves events without a built package on the old maps, as
`hasSectionPages()`-style coexistence does now.

## 8. Tests

`test-venue-map`, `test-wayfind` (new corridor flags; vendored copies stay
byte-identical), `test-package-spec`, `test-booth-3d` (polygons),
`test-location-fence` (bookmarks and Visited must not become a location log:
they are lists of exhibitors, never timestamps of places), `test-public-files`,
`test-inline-js`, `test-webhooks` if a topic is added.

## 9. Open decisions

1. Categories per event or per tenant. Default taken: per event.
2. Is the advertiser strip sold as a package entitlement or a plain flag.
   Default taken: plain flag, entitlement later.
3. Visited and bookmarks for signed-in attendees: do they feed steering and the
   For You feed. Default taken: no, until asked.
4. Feet in the builder. Default taken: metres only.

## 10. Risks

- The builder section rests on help text. Screenshots first.
- Logos as map images: hundreds of `addImage` calls on a phone. Measure in P3
  before committing to logos at every zoom.
- OpenStreetMap coverage is uneven outside major cities.
- Two editors writing the same booths during P5. One must be read-only for a
  hall at a time, or last-write-wins loses work.

## 11. What was built (2026-11-15, uncommitted)

P1 to P3 and the first half of P4, for the web viewer only.

- **Migration 121** (`121_exhibitor_directory.sql`), applied to the local test
  database only. Simpler than section 5 planned: categories are names on two
  jsonb columns, not tables; no `buttons` column (the existing `links` are the
  buttons); no per-booth colours (a stand takes its category's colour).
- **Editing:** the organizer's listing modal and a category list on the Floor
  plan tab (`exhibits.html`); categories, cover image, photos and video in the
  exhibitor portal's listing modal.
- **Viewer** (`venue-viewer.js`, `venue-viewer-renderer.js`): floating layout,
  chips with counts, exhibitor list, category list and filter, the card, dim on
  select, booth numbers / logos / names / prices by zoom, Saved, Visited, share
  link, swap in directions, full screen, advertiser strip. A1 to A7, A9 and A12
  in section 3.
- **Data path changed from the plan:** the directory rides `/api/floorplan`, not
  the package. See ARCHITECTURE.md, Venue Maps 2.0.
- Fixed on the way: `loadFloorPlan` never selected `exhibitor_id` or `products`
  from its lateral join, so `company.id` and `company.products` were always
  empty on `/floorplan` and in the app.

Checked: `test-venue-viewer`, `test-venue-package`, `test-floorplan`,
`test-exhibitor-portal`, `test-exhibit-admin`, `test-inline-js`,
`test-location-fence`, `test-public-files`, `test-widget-lang`; and the viewer
driven in headless Chrome against a synthetic package, desktop and phone,
English and Arabic.

Not checked: a real event end to end (the dashboard and portal forms were not
clicked through); logos from the real asset bucket, which need CORS headers to
appear on the map; a venue with several hundred stands.

### Second round (same day, uncommitted)

- **Pick mode in the viewer.** `/floorplan?pick=` serves the viewer when the
  published package can show booths; the apply widget is unchanged.
- **Street basemap** (migration 122, `venue-surroundings.js`), simpler than
  section 6 planned: fetched from OpenStreetMap's Overpass service by the Node
  server on the organizer's click, stored in Postgres, no import job and no
  bucket file. Checked against real data for one location (169 KB, 39 s).
- **The booth Designer** (`floor-designer.js`), built from the screenshots on
  ExpoFP's own help pages (`/pages/designer`, `/pages/advanced-design`). It
  edits booths over the Floor plan tab rather than adding a Booths layer to
  `venue.html`, so no booth data and no route changed. Has: select, marquee,
  shift-select, pan, zoom, grid 0.5 to 10 m with snap, move, resize, rotate 15
  degrees, undo/redo, copy/paste, align and space evenly, same size, delete,
  statistics, select all such booths, bulk rename, the four add-next-booth
  arrows, drag a new booth from the swatch, the not-placed tray, find booths,
  and a properties panel in metres. Shortcuts: Ctrl+Z/Y/C/V/A, Del, arrows,
  V, H, Space, Esc.

Checked this round: `test-floor-designer` (new), `test-venue-surroundings`
(new), `test-venue-viewer`, `test-venue-studio`, `test-venue-runtime`,
`test-public-files`, `test-gate-scope`, `test-rate-keys`, `test-inline-js`;
the Designer driven with a real mouse and keyboard in headless Chrome against
the local test database (move with snap, undo, marquee, align, arrow, paste,
bulk rename, typed width, find, delete, and a sold booth surviving Delete).

Not checked: the "Street map" button clicked in the venue editor (the endpoint
was exercised through its module, not through the page); the Designer on a
hall with a background image, on a tablet, or in dark mode; pick mode inside
the real apply widget.

Not built from the Designer's toolbar, because they are not booth concepts
here: flip, group, lock, order, layers, shapes, text, icons, viewbox. Booth
colours are per status, not per booth. Feet are not offered.

### Third round (2026-11-16, uncommitted): the existing exhibitor workflow

Run end to end on a local server against the test database, with real routes
and a real browser, on `demo-cairo-medtech` (53 booths, 50 exhibitors):

- Organizer: booths into a hall, three free stands made the Designer's way,
  category list saved and cleaned, venue published, pinned, package built.
- Listing edits: the organizer's modal and the exhibitor's portal form, both
  clicked through. An unoffered category is dropped; an exhibitor cannot
  feature or advertise themselves; a `javascript:` address is refused; the old
  form payload (none of the new fields) leaves the new columns alone.
- Public: package carries every placed booth; directory names every taken
  stand; a free stand names nobody; checkout holds read as reserved.
- Vendor: `/exhibit` embeds the viewer in pick mode, a free stand is chosen,
  the widget's own application form opens, the organizer's custom questions
  are enforced, the application is filed for that stand and package.
- Organizer approves: the stand is sold on the map with no package rebuild, it
  cannot be picked again, and a second application for it is refused.
- The single-stand preview and the public `/floorplan` still use the old renderer.

Found and fixed on the way:

- **Booth writes never rebuilt the venue package** (migration 123, see
  ARCHITECTURE.md). A booth moved or added in the Designer was invisible on the
  map, and so unpickable, until a manual publish.
- **Pick mode gave a vendor nothing to aim at.** Stands they can take are now
  the brightest thing on the floor, and an "Available stands" chip lists them
  with package and price.

Suites run this round, all passing: the fifteen from earlier rounds plus
`test-exhibit-sales`, `test-exhibit-section`, `test-exhibits-console`,
`test-packages-api`, `test-booth-3d`, `test-exhibitor-orders`.

- **Four exhibitor routes reported an email as sent when the mailer had
  answered `{ ok:false }`** (approve, grant a booth, add a contact, review a
  submission in `routes/exhibit-admin.js`). The dashboard already had the
  "their email failed, contact them directly" warning; it could never fire for
  a mailer failure. They now read `.ok`. Predates this work; not exercised
  live after the fix, only by the suites.

### Fourth round (2026-11-16, uncommitted)

- **Sessions on the map** (A11): a Sessions chip, a list, and "Sessions in this
  room" on each room's card. Matched by room name; no schema change.
- **L-shaped stands** (`booth-shape.js`): a box with one corner cut out, set in
  the Designer's Shape field, drawn in the Designer, the inline plan, the old
  public plan and the venue map. Simpler than section 5's `points`: no free
  polygons. `booth-3d.js` still draws the box.
- Found and fixed: `GET /dashboard/api/venues` never sent a hall's
  `plan_width_m`, so the Floor plan tab's "Hall width" field always read 60
  whatever was saved, and the 3D view and the Designer sized stands off 60
  while the venue map used the real number.

Checked: `test-booth-shape` (new) and every suite above; an L set in the
Designer with a real mouse, dragged, undone, then read back from the inline
plan, the plan API, the old public plan, the map package and the viewer;
sessions in the browser harness (matched in English and Arabic, ended and
unmatched ones left out).

Not checked: sessions against a real event's programme (the local demo has no
room drawn with a session's room name); an L in the 3D view (it draws the box
by design).

### Fifth round (2026-11-16, uncommitted): what was left

- **Several exhibitors on one stand** (A8, migration 124). A join table, not a
  second sale. Designer field, viewer rows and cards, staff app search.
- **Self-hosted label fonts** (`glyphs/`, 2.6 MB in the repo, OFL).
- **`/floorplan` retired** to the venue map, with the two exceptions in
  ARCHITECTURE.md (single-stand preview, the 3D hall).
- **The venue editor's verbs** (P5 second half): undo/redo, copy/paste,
  rotate, flip, align, nudge, select all, lock, and the opening view
  (migration 125, ExpoFP's "Set as viewbox").
- **Attendee app** (`../evenclo-attendee`): Exhibitors and Saved chips in the
  venue sheet, exhibitor category chips, company rows, a stand card with every
  company on it (Save, Exhibitor), a free stand's package and price, and the
  opening view. Saved stands are exhibitor ids in the app's file cache, per
  event. New `scripts/test-venue-directory.mjs`.
- **Staff app** (`../evenclo-mobile`): "Find a stand, company or room" on the
  map mode, outlining the answer; shared-stand members are found by name; an
  L-shaped stand's label sits on its floor, not in the notch. New cases in
  `scripts/test-venue-staff.mjs`.

Checked: every suite in this repo touched by any round; both apps' own checks
(`test-parses`, `test-i18n`, the venue tests) and a Metro Android bundle of
each (`expo export`). On the local server: shared stands end to end (routes,
fences, directory, map rows and cards, the Designer field, nothing sold by
sharing); the venue editor's verbs driven by keyboard and toolbar and read back
from the database, the opening view through publish into the package; which
renderer each `/floorplan` URL now gets; the glyph route (present, missing
range, unknown stack, traversal); the staff payload and search.

Not checked: either app on a device or emulator; the attendee app's sheet and
the staff search were only bundled, never rendered. Glyph ranges outside the
shipped set (Cyrillic, CJK street names) draw without those letters.

### Sixth round (2026-11-16)

- **The old renderer is gone.** `floorplan-renderer.js` deleted; the
  single-stand preview and the 3D hall are viewer modes, and an event with no
  published venue map gets its halls as a package (`hallsPackage`,
  `/api/floorplan/package`). See ARCHITECTURE.md, Venue Maps 2.0.
- **Booth logos on the attendee app's map**, at the zoom where names show.
  Not the staff app (codes are what staff search by).

Checked: `test-floorplan` (rewritten), `test-widget-lang`, `test-inline-js`,
`test-venue-viewer`, `test-venue-package`, the fences; the attendee app's
`test-venue-directory`, `test-parses`, `test-i18n`. In headless Chrome against
the local database: browse, pick and the 2D stand preview on the halls path;
the 3D hall, the Map/3D switch both ways, the 3D stand preview and Arabic on
the venue path; a stale `?booth=` id renders nothing.

Not checked: the app's logos on a device; the 3D hall on a level holding
several halls (shows one). Seed data for `demo-evenclo-summit` stores booths
in pixels, not percent, so its halls draw wrong on any renderer.

Still to build, if wanted: the attendee app's exhibitor directory listing a
co-exhibitor's stand.
