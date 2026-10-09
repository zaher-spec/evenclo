---
title: See which emails an attendee received
category: attendees
order: 80
summary: Check what evenclo sent someone and what happened to it, before you resend anything.
keywords: email history, delivery, sent, bounced, did not receive, log, troubleshooting
roles: owner, admin
page: attendees.html
---

Check this **before** resending. It usually answers the question outright, and stops you sending someone a fourth copy of an email already sitting in their spam folder.

## Steps

1. Open **Attendees** and click the person's row.
2. Look at **Email history** in their panel.
   ![Attendee panel showing the email history list with dates and delivery states](attendees-history-01.png)

You see every email evenclo sent them for this event, most recent first, with what happened to it.

## Reading it

**Nothing listed** — evenclo never sent anything. They were probably added by import, which does not email anyone, or they are not Confirmed. Send it with [Resend a confirmation and QR ticket](attendees-resend).

**Sent or delivered** — it left evenclo and reached their mail server. If they still cannot find it, it is in spam or has been filtered by their organisation. Resending will not change that; ask them to search their junk folder for your event name.

**Bounced** — the address is refusing mail. Wrong address, a typo, a closed mailbox, or a full one. Get a corrected address and [edit their record](attendees-edit) before trying again.

## What happens next

Nothing here changes anything — it is a read-only record. Use it to decide whether the fix is a resend, an address correction, or a conversation about spam filters.

## Common problems

**A campaign you sent is not listed.** History covers email to this attendee for this event. If they were not in that campaign's audience, they were never sent it — check the campaign's own filters in the Marketing section.

**Delivered, but they insist nothing arrived.** Almost always a corporate spam filter. Ask them to search for the event name rather than scroll, and to check quarantine as well as junk. If it is urgent, check them in by name at the door — the QR is a convenience, not a requirement.

**You need delivery across everyone, not one person.** Use the **Email delivery log** report in the Reports section.
