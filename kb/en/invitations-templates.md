---
title: Edit the invitation emails
category: invitations
order: 60
summary: Change the invitation and the confirmation that follows, for the whole event or for one attendee type.
keywords: invitation template, email wording, subject, body, html, edit template, confirmation, attendee type, merge tags
roles: owner, admin
page: invitations.html
---

Two emails are involved: the **invitation**, and the **confirmation** sent once someone is confirmed, which carries their QR code.

Each can be set for the whole event, and overridden for any attendee type.

## Edit the event's emails

1. Open **Invitations** and click **Edit templates**.
2. Set the **Subject** and the **Body (HTML)** of the **Invitation** and of the **Confirmation (with QR)**.
   ![Invitation email templates panel with subject and HTML body fields](invitations-templates-01.png)
3. Click **Save**.

## Give a type its own emails

1. In the **By attendee type** table, the **Emails** column says whether the type uses **its own** copy or **the event's**.
2. Click **Edit emails** on that type's row.
3. The editor opens with the event's wording to start from. Change what you need and **Save**. The type now has its own copies.

The form builder's **Confirmation email** button for a type opens this same editor.

## Merge tags

**Invitation:** `{{full_name}}` and `{{event_title}}`. The invitee has not registered yet, so nothing else is known. The **Accept** and **Decline** buttons are added automatically.

**Confirmation:** every registrant tag, such as `{{first_name}}`, `{{ticket_type}}`, `{{event_date}}`, `{{event_venue}}`, `{{seat}}` and `{{qr_image}}`, plus the answers from your registration form. The editor lists the exact tags for your event.

## When the confirmation is sent

**The event's confirmation** goes out when Accept confirms someone straight away. A guest who finishes the form instead gets your usual ticket email.

**A type's own confirmation** replaces the ticket email for that type everywhere: invited or not, free or paid, and on resends. The QR code is added below your text unless you place `{{qr_image}}` yourself.

## Writing an invitation that gets accepted

These go to people whose attention you are asking for. Length is the enemy.

**Subject.** Name the event and make it obviously personal. "You're invited: Nova Summit, 14 May" beats "Invitation".

**First line.** Say who is inviting them and to what. No paragraph of context first.

**The essentials, together.** What, when, where. Someone should be able to answer "should I go?" in about ten seconds.

**One clear action.** The Accept button. Do not compete with it: a newsletter link next to it costs you acceptances.

**Say what happens on accept.** "Accepting confirms your place and sends your ticket" or "you'll be asked a few quick questions". Removing the uncertainty raises the accept rate.

## The confirmation email

Keep it short and practical: they are confirmed, here is the code, here is where and when. This is the email people search their inbox for on the morning of the event, so put the date and venue in the subject line.

## Test before sending

Add your own address as an invitee with the type you are testing, send only to that row, and read the result on a phone. Check the Accept button works and that the flow is what you expect.

Then remove the test entry.

> warning: Sent email cannot be recalled. These go to your most important guests, so the two minutes spent testing is the cheapest insurance available.

## What happens next

Templates apply to invitations sent from now on. Anything already sent keeps the wording it went out with.

## Common problems

**Your changes are not in the email you received.** You were looking at an invitation sent before the edit, or the test guest has a type with its own emails. Check the **Emails** column, then resend to a test row.

**The layout is broken on a phone.** Keep the HTML simple: a single column, no fixed pixel widths, no multi-column tables. Email clients are far less capable than browsers.

**Images do not show.** Most clients block remote images by default. Never put essential information, such as the date or the venue, inside an image.

**The QR code is missing.** It is only in the confirmation, never the invitation. A guest who went through the form gets it in their ticket email instead.
