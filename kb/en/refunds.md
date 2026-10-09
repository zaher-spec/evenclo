---
title: Refund an order
category: registration
order: 170
summary: Refund in full or in part, with a reason, and handle the attendee's place separately.
keywords: refund, money back, cancel order, partial refund, reimburse, chargeback
roles: owner, admin
page: tickets.html
---

## Steps

1. Open **Tickets** and go to the **Reconciliation** tab.
2. Find the order — narrow with the **From** and **To** dates if the list is long.
3. Click **Refund**.
4. Choose a full refund, or enter a smaller **amount** for a partial one.
5. Add a **Reason (optional)**. Do fill it in — six weeks later, nobody remembers.
   ![Refund order panel with the amount field and reason box](refunds-01.png)
6. Confirm.

## Refunding does not cancel their place

This is the part people miss. A refund moves money. It does not change the attendee's status, and their QR code still works.

So after refunding, decide what should happen to their registration:

- **They are not coming** — set their status to **Cancelled** with [Edit an attendee's details](attendees-edit). Otherwise they stay in your headcount, get your reminder emails, and can still scan in at the door.
- **They are still coming** — a partial refund, a downgrade, a goodwill gesture. Leave the status alone.

> warning: Refund first, then cancel or delete. If you delete the attendee first you lose the straightforward route to their order, and refunding gets considerably more awkward.

## Partial refunds

Enter any amount up to the order total. Use them for downgrading someone to a cheaper ticket, refunding an add-on, or honouring a partial cancellation policy.

The reason field is the only record of *why* a partial amount was chosen. Write it as if someone else will read it.

## What happens next

The refund is sent to your payment provider and processed on their timetable. The money typically takes several working days to appear on the customer's statement — that is the card networks, not evenclo, and telling people "3 to 10 working days" up front saves a chasing email.

The refund shows in Reconciliation and in the **Orders & revenue** report immediately.

## Common problems

**The refund fails.** Your provider may not allow refunds beyond a certain age, or your provider balance may be too low to cover it. Check your provider dashboard; some refunds have to be issued from there instead.

**There is no Refund button.** The order was not paid through a card gateway. Bank transfers are refunded by making an actual bank transfer — do it manually and record it in the reason.

**They were refunded and still turned up.** Their status was never changed. Cancel them after refunding.

**They asked their bank instead of you.** That is a chargeback and it is handled entirely in your provider dashboard, not in evenclo. Do not also refund in evenclo or you will pay twice.

**There is no Refund button for you.** Refunds are owner and admin only; finance and viewers can read orders but not refund them. See [What each team role can do](roles-permissions).
