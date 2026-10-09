---
title: Edit your email templates
category: marketing
order: 10
summary: Change the wording of the confirmations and notifications evenclo sends automatically.
keywords: email templates, confirmation, qr ticket, edit email, design mode, code mode, reset
roles: owner, admin
page: admin.html
---

The email editor lives on your event's own address — open **Email editor** in the sidebar and it takes you there.

## The built-in templates

They are grouped in the list:

- **Registrant emails** — **Confirmation / QR ticket** (the most important email you send; every registrant gets it), **Invitation**, **Invitation confirmed**, and **Attendee app sign-in code**.
- **Exhibitor emails** — the application received, approved and rejected; requirement approved, needs changes and deadline reminder; booth confirmed; transfer receipt received; the lead capture link; staff badge ready; the sign-in code and password link; and the invitation to exhibit again.
- **Meeting emails** — meeting requested, booked with you, scheduled by you, confirmed, declined, and a different time suggested.

## Steps

1. Open **Email editor**.
2. Select a template.
3. Edit the subject and body. Switch the body between **Design** and **Code** modes.
   ![Email editor with a template selected and the design and code mode toggle](email-templates-01.png)
4. Save.

**Reset** puts a built-in template back to its default, which is the quickest fix when an edit has gone wrong.

## The confirmation email deserves real attention

It is the email people search for on the morning of your event, standing outside the venue.

**Put the essentials in the subject line.** Event name and date. That is what people search on.

**QR code near the top.** Not below three paragraphs of welcome text.

**Date, time and venue address**, in text. Not in an image — most clients block images by default.

**Say the code is their entry.** "Show this at the door" prevents a surprising number of confused arrivals.

**Keep it short.** Anything else can go on your website.

## Design mode and code mode

**Design** for normal editing. **Code** when you need control over the HTML.

If you write your own HTML, keep it simple — one column, no fixed pixel widths, no multi-column tables. Email clients are far less capable than browsers, and a layout that works in your browser preview can collapse in Outlook.

## Test before relying on it

Register yourself and read the result on a **phone**. Check the QR code displays, and scan it on the [Check-in page](checkin-scan).

## What happens next

Templates apply to email sent from now on. Anything already sent keeps its old wording.

Resending a confirmation sends the **current** version — see [Resend a confirmation and QR ticket](attendees-resend).

## Common problems

**Your changes are not in the email you received.** It was sent before the edit, or you edited a different template.

**The layout breaks on a phone.** Simplify the HTML.

**Images do not show.** Clients block remote images. Never put essential information in an image.

**The QR code is missing.** Its merge tag was removed. See [Personalise emails with merge tags](email-merge-tags), or reset the template.

**You broke a template.** Reset it to default and start again.
