---
title: Create a ticket type
category: registration
order: 120
summary: Set up what people actually buy — price, sales window, quantity, group limits and who can see it.
keywords: create ticket, ticket type, price, paid, free, sales window, quantity, capacity, group booking
roles: owner, admin
page: tickets.html
---

## Steps

1. Open **Tickets** and go to the **Tickets** tab.
2. Add a ticket. A two-step panel opens.
   ![Ticket creation panel with name, unique ID, paid or free and price fields](tickets-create-01.png)
3. Fill in:
   - **Name** — what registrants see. "Early bird — 2 days".
   - **Unique ID** — a short code for your own reference, used in exports and reports.
   - **Paid** or **Free**.
   - **Description** — a line or two on what it includes.
   - **Base price** — if paid.
4. Set the sales window with **Sales start** and **Sales end**. Outside it the ticket cannot be bought.
5. Set a **Quantity limit** to cap how many exist. Leave empty for unlimited.
6. For group bookings, tick **Allow buying several at once (group purchase)** and set **Min per order** and **Max per order**.
7. Set **Visible to attendee types** — which types can see and buy this ticket.
   ![Ticket panel second step with sales window, quantity limit and visibility settings](tickets-create-02.png)
8. Save.

## Visibility is what makes tickets work

A ticket is only offered to the attendee types you tick. This is how a speaker never sees the delegate price, and how a student rate is not available to everyone.

If a ticket is visible to nobody, it cannot be bought by anybody. That is the most common reason a ticket "does not appear".

## Group bookings

With group purchase on, **Min per order** and **Max per order** let one person book several places. A minimum of 5 makes a genuine group rate; a maximum stops one buyer taking your whole allocation.

A group booking is one order, but every person in it is named with their own email and becomes an attendee with their own badge and QR code — see [Let one person register a group](group-registration).

## Quantity, capacity, and the difference

**Quantity limit** caps this ticket. **Capacity** on an attendee type caps that type across all its tickets. They are separate and both apply.

A 500-capacity Delegate type with three tickets of 200 each still stops at 500 delegates.

## What happens next

The ticket appears at the ticket step of your form once its sales window has opened and it is visible to that attendee type.

Once the quantity is exhausted, registrants may be waitlisted rather than blocked, depending on your setup — check by exhausting a test ticket yourself.

## Common problems

**The ticket does not appear.** Work through, in order: is it enabled, is it inside its sales window, is it visible to that attendee type, is the quantity gone.

**Everyone sees every ticket.** Every attendee type is ticked under visibility. Untick the ones that should not see it.

**You need two prices for the same ticket.** Do not duplicate the ticket — use [price phases](tickets-phases).

**The price is right but the total is not.** Tax is set to exclusive. See [Set your currency, tax and invoice numbering](tickets-settings).

**You want to stop sales right now.** Disable the ticket, or set its sales end to a moment in the past. See [Edit, disable or delete a ticket](tickets-edit).
