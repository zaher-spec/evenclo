---
title: Create and position booths
category: exhibitors
order: 120
summary: Generate a grid of booths, drag them onto the plan, and move them between halls.
keywords: booths, stands, create booth, generate, grid, drag, position, move hall, layout
roles: owner, admin
page: exhibits.html
---

## Generate a grid

For a plan of regular booths, generate them rather than creating each one.

1. Open **Exhibitors**, go to **Floor plan**, and select the hall.
2. Press **Generate booths**, then choose the **Package** and **Hall**, a **Prefix** such as `A-`, where to **Start at**, and **How many**.
3. Press **Generate**.
   ![Floor plan tab with the booth grid generator](floorplan-booths-01.png)

You get a block of booths with sequential codes, ready to be positioned. Running it again with the same prefix tops up whatever is missing rather than failing.

## Position them

Switch the view to **2D** and drag booths to place them over the hall's background plan. Drag the corner handle to resize a booth, and the round handle to rotate it.

Working over the venue's real architectural plan is much easier than positioning against a blank grid — see [Manage halls and background plans](floorplan-halls).

![Floor plan editor with booths positioned over a hall background image](floorplan-booths-02.png)

## Lay out a whole hall in the designer

For anything more than a few booths, press **Open designer**. It opens the hall full screen, in metres, with tools for working on many booths at once:

- **Select** several booths by dragging a box around them, or with Shift and click. **Pan** with the hand tool, or by holding Space.
- **Grid** from 0.5 to 10 m along the bottom, with **snap to grid** on by default, so stands line up exactly.
- **Add the next booth** with the arrows around a selected booth: one click puts an identical stand beside it on that side, numbered on from it.
- **Drag a new booth** from the **BOOTH** swatch onto the plan.
- **Align** and **Space evenly** a row, or **Make the same size**.
- **Rotate** 15° at a time, **Copy** and **Paste**, **Undo** and **Redo**.
- **Bulk rename**: press **B+**, then click booths in walking order to number them.
- **Select all such booths** picks every booth with the same size, package and status as the one selected.
- **Find booths** jumps to a booth by its number.
- **Not placed yet** lists booths with no position. Drag one onto the plan.
- **Statistics** counts the hall's booths by status, how many are placed, and the floor area they cover.

The panel on the right edits the selected booths: booth number, position and size in metres, angle, shape, package, price, status, the exhibitor, and who else is on the stand. Changes save as you go; the top bar says **All changes saved**.

Keyboard: Ctrl+Z / Ctrl+Y to undo and redo, Ctrl+C / Ctrl+V to copy and paste, Ctrl+A to select all, Del to delete, the arrow keys to nudge by one grid step (with Shift, by 0.1 m), V to select, H to pan, Esc to close.

> tip: Build one row by hand, then use the arrow to add the rest. It is faster than generating a grid and dragging every booth into place.

## Move booths between halls

Select booths and press **Move to hall…** to move them to another hall. Useful when you rebalance a layout, or when the venue reassigns you a different space.

## Laying out a floor that works

The plan is a selling tool as much as a map.

- **Follow the real traffic.** Booths near entrances, catering and toilets get more footfall and can be priced higher.
- **Avoid dead corners.** A booth nobody walks past is a complaint next year. Either do not sell it, or price it accordingly.
- **Keep aisles wide.** Narrow aisles feel busy at first and become unusable at peak.
- **Separate direct competitors**, especially if one is a major sponsor.
- **Put anchor sponsors where they were promised**, and block those booths before opening applications.

> tip: Number booths so the codes make sense walking the floor — A1, A2, A3 down one aisle rather than snaking. Attendees navigate by code, and a clever numbering scheme nobody can follow costs your exhibitors visitors.

## What happens next

Booths become allocatable when you approve exhibitors, or selectable by vendors if self-selection is on. See [Turn on the floor plan](floorplan-setup).

If the event has a published [venue map](venue-map), moved, added and deleted booths reach it on their own within about half a minute of your last change. There is nothing to republish.

## Common problems

**Generated booths are all in the wrong place.** Expected — generate first, then position.

**Booths overlap.** Drag them apart. Nothing prevents overlap.

**The plan looks nothing like the venue.** Upload the venue's real plan as the hall background.

**You cannot create booths.** No hall exists. See [Add venues and halls](exhibitors-venues).

**You generated too many.** Delete the extras individually — see [Edit, block or free a booth](floorplan-booth-edit).

**Booths are the wrong size.** Set **Hall width** in metres next to the hall selector first; every booth is measured against it. Then type exact widths and depths in the designer's panel.

**A booth is missing from the public map.** It has no position. Find it under **Not placed yet** in the designer and drag it onto the plan.
