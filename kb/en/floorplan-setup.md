---
title: Turn on the floor plan
category: exhibitors
order: 110
summary: Show the plan to attendees, sort exhibitors into categories, and decide whether vendors pick their own booth.
keywords: floor plan, show attendees, publish, vendors pick, self select, settings, enable, categories, exhibitor map, 3d, directory
roles: owner, admin
page: exhibits.html
---

Three switches control what the floor plan does, and a category list decides how attendees filter it. All are on the **Floor plan** tab.

## Show the floor plan to attendees

Turning this on publishes the plan at your event's `/floorplan` address. It is a full-screen map of your halls, and it doubles as the exhibitor directory:

- **Search** for a company, a booth number or a category.
- **Chips** across the top with counts: **Exhibitors**, **Categories**, **Saved** and **Visited**, plus **Sessions** and the facilities when your venue map has them.
- **A card** for each stand: logo, description, cover image, photos, video, links, handouts and products.
- **Labels by zoom.** Zoomed out, attendees see booth numbers. Zoom in and each stand shows its company's logo, or its name when there is no logo. A free stand shows its price.
- **Saved and Visited.** Attendees bookmark stands and tick off the ones they have seen. Both stay in their own browser.

If you have also published a [venue map](venue-map), `/floorplan` shows your halls inside the building and gives walking directions to every stand. Without one, each hall is shown on its own.

Turn it on once the layout is settled and most booths are allocated. A half-empty plan published early makes the event look undersold.

## Exhibitor categories

Under **Exhibitor categories**, list what attendees can filter the map by, one per line. Exhibitors pick from the same list in their portal.

- Group categories with a slash: `Sponsors/Gold`.
- Add a colour after a bar to shade those stands on the map: `Sponsors/Gold | #c9a227`.

Press **Save categories**. A category nobody has picked is not shown to attendees.

## Let vendors pick their booth on the plan

This changes how the exhibitor application works.

**Off**: companies apply for a package, and you allocate the booth when you approve them. You keep full control of the layout.

**On**: the floor plan becomes the application's landing view. Free stands are the brightest thing on the map, and an **Available stands** chip lists them with their package and price. A company taps a free stand and applies for that specific booth. The application form then shows that stand at the top, so they can see what they are committing to.

## Which to choose

**Off** for most events. You decide who goes where, which lets you separate competitors, put your anchor sponsors in the right place, and avoid a chessboard of gaps.

**On** when speed matters more than layout control, or for a large plan of identical booths where position is genuinely first-come-first-served.

> warning: With self-selection on, the good booths go in the first hours. If you have anchor sponsors who were promised a corner near the entrance, block those booths **before** you open applications. See [Edit, block or free a booth](floorplan-booth-edit).

Packages with no individual stands, such as sponsorships and advertising, still appear as cards underneath the plan, so they remain reachable either way.

## Offer a 3D view of the hall

Adds a **Map** / **3D** switch to the public plan. In 3D, attendees see the hall with every stand built at its real size, and clicking a stand opens the same card. The stand shown above a vendor's application form is also drawn in 3D.

Stands are built from the booth boxes you drew, so set **Hall width** in metres next to the hall selector. Otherwise every stand comes out the wrong size.

## Steps

1. Open **Exhibitors** and go to the **Floor plan** tab.
2. Set the three switches.
   ![Floor plan tab with the show-to-attendees and vendor-selection toggles](floorplan-setup-01.png)
3. Open **Exhibitor categories**, write your list and press **Save categories**.

## What happens next

With the plan visible to attendees, add a **Floor Plan** section to your site so people can find it. See [The section types](pages-section-types).

## Common problems

**The plan is on but attendees see nothing.** No booths have a position yet. See [Create and position booths](floorplan-booths).

**A stand is missing from the map.** It has no position on the plan. Press **Open designer** and drag it out of the **Not placed yet** list.

**Exhibitors cannot pick a booth.** Vendor selection is off, or the package has no individual stands.

**All the best booths went instantly.** Self-selection with nothing blocked. Block reserved stands before opening.

**Logos do not appear on the map.** The logo address must start with `https://`, and the server hosting it must allow other sites to load it. A logo that cannot load leaves the company name instead.

**The category filter is missing.** No exhibitor has picked a category yet, or the list was not saved.

**You want to show the plan to exhibitors but not attendees.** Not separable. One visibility switch covers both.
