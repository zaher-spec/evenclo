---
title: Build the venue map and give directions
category: venue
order: 10
summary: Draw your venue once in Venue Studio, place halls and rooms on it, print signs, and publish a map that gives directions even offline.
keywords: venue map, wayfinding, directions, indoor map, floor plan, signs, you are here, levels, buildings, venue studio, route
roles: owner, admin
page: venue.html
---

The venue map answers the question people ask most at any event: where is that? It shows the whole building, level by level, with your halls, stands, session rooms and seating plans placed on it at their real size. Attendees get directions from where they are to any stand, room or seat — on the web at `/venue` and in the evenclo app, where routing works on the phone even when the hall Wi-Fi is down.

The map is drawn once for the **venue** and reused by every event you run there. Each event then adds its own booths, seats, signs and closures on top.

## The order of work

Open **Venue → Venue map**. The top bar has two modes: **Venue** for the building itself, and **This event** for what this event adds.

![Venue Studio with the building and level list, the map with Hall 1 placed on it, and the level inspector](venue-01.png)

### 1. The building and its levels

1. Pick the venue at the top, or create a new one.
2. Press **+ Building**, then **+ Level** for each floor. Give each level a name in English and Arabic and its floor number.
3. On the **Level** tab, upload the level's plan drawing: PNG, JPEG or a PDF. For a PDF, the first page is converted in your browser.

### 2. Scale

On the **Scale** tab, click two points on the plan whose distance you know — a wall, a doorway — and type the distance in metres. Everything you draw is then at true size, which is what makes walking times right.

### 3. Halls and rooms

On the **Halls** tab, place your exhibition halls and seating rooms on the level. They keep their own plans: booths stay edited on the [floor plan](floorplan-setup) and seats on the [seating plan](seating), and appear on the venue map in the right place.

### 4. Optional: put it on the earth

**Georeference** pins the plan to real coordinates. You need it for the street map around the building and for attendees arriving from outside, where the phone's GPS takes over. The map routes fine without it.

The quick way: open the **Georeference** tab and use **Find your venue**.

1. In Google Maps, open your venue, press **Share** and copy the link. Paste it into the box and press **Find**. You can type the venue's name or address instead; if several places match, pick the right one from the list.
2. The plan is laid on the building's outline from OpenStreetMap, at its real size, turned to match the building. Every level of the building moves together, and the street map is added.
3. If it is slightly off, use the arrows to move it 2 m at a time and the turn buttons to rotate it 2° at a time.

If your venue has no outline in OpenStreetMap, the plan is placed facing north on the spot you chose; nudge it into place.

To place it by hand instead, open **Place it by hand**:

1. Click a point on the plan you can also find on a map: a building corner, a gate post.
2. In the box for that point, paste its coordinates as `lat, lng`, for example `30.0444, 31.2357`. In most map apps, right-clicking or long-pressing a spot shows its coordinates to copy. Press Enter.
3. Repeat for two or three more points, spread as far apart as the building allows.
4. Check the fit: under half a metre is good. A poor fit usually means one point is on the wrong corner; remove it with **×** and try again.
5. Press **Save georeference**. If the coordinates show the drawing is a different size from its scale, you are asked whether to rescale the level to match.

### 5. Optional: the streets around the building

Once a level is georeferenced, **Street map** in the top bar draws the roads, car parks, buildings and transit stops around your venue under the plan, so attendees can see how to get to the door. Map data comes from OpenStreetMap and is credited on the map. Press it again to refresh the streets.

### 6. Optional: import a CAD drawing

**Import** reads an architect's DXF, DWG or vector PDF and turns its layers into walls, rooms and booth outlines you can accept or discard.

### 7. Check and publish

Press **Validate**. **Checks** lists anything that cannot be reached from an entrance — a stand behind a wall, a room with no door. Fix those, then press **Publish version**.

## Editing tools

With something selected, the toolbar offers **Undo** and **Redo**, **Copy** and **Paste**, **Rotate 15°** left or right, **Flip** left to right or top to bottom, **Align** for two or more shapes, and **Lock**. A locked shape cannot be moved or deleted until you unlock it, which is useful for walls once they are right. The arrow keys nudge the selection, and Ctrl+A selects everything on the level.

## The opening view

By default the public map opens on the whole level. To open somewhere more useful, such as the exhibition hall rather than the whole building, zoom the editor to that part and press **Set the current view as the opening view of the public map**. **Clear view** goes back to the whole level. Like everything on a level, attendees see it after you publish a version and pin it to the event.

## This event

Switch to **This event**:

1. Under **Venue and version**, pick the published version and press **Pin to this event**. Publishing the venue again later does not change a running event until you pin the new version. When you publish from an event that shows an older version, the editor offers to switch it for you.
2. On **Event features**, draw any closures, temporary walls or lounges that exist for this event only.
3. Press **Publish event package**. Booths you move, add or delete on the floor plan reach the map by themselves within about half a minute of your last change. Seats, signs and event features need **Publish event package** again.
4. Tick **Show the venue map to attendees**. Booths and seats inside it still follow the floor plan's and seating plan's own publish switches.

## Signs: "you are here"

Signs are QR codes you print and tape up around the venue. Scanning one opens the map with "You are here" already set and asks "Where to?". On the **Signs** tab, press **+ Place a sign** and click where it will hang. Select the signs you want and press **Print sheet** for A4 or A3 sheets with English and Arabic labels.

**Route tester** shows the real route, distance and walking time between any two places — the same routing the phones use.

On the day, staff can mark each sign as posted by scanning it in the staff app, and walk any route and flag a problem. Flagged routes appear on the **Issues** tab, pinned where the problem is.

> tip: Tape a sign at every entrance and at the registration desk. Most people open the map right after they arrive.

## Privacy

Location sharing between attendees, footfall analytics and proximity features are off by default, and each also needs the attendee's own consent in the app. Footfall is only ever shown for groups of ten people or more, never for one person.

## Common problems

**A destination says it cannot be reached.** Run **Validate** and look at **Checks**. Usually a wall or a closure blocks every door into that area.

**Attendees still see the old layout.** For booths, wait half a minute and reload. For seats, signs or event features, press **Publish event package** on **This event**. For the building itself, publish a new version and pin it.

**Walking times look wrong.** The level is not scaled. Set a known distance on the **Scale** tab.

**Street map says to find your venue first.** The streets are placed by coordinates. Use **Find your venue** on the **Georeference** tab.

**Find your venue picked the wrong building.** Nudge it with the arrows, or paste the venue's Google Maps link rather than its name: a link is exact.

**The georeference fit is poor.** One point is probably on the wrong corner, or its latitude and longitude are the wrong way round. Coordinates go latitude first.

## The map attendees see

The published map is also your exhibitor directory: search, category filters, company cards, Saved and Visited stands, and the sessions in each room. See [Turn on the floor plan](floorplan-setup).

## What happens next

- [Set up the floor plan](floorplan-setup)
- [Plan who sits where](seating)
