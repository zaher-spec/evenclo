---
title: Send invitations by WhatsApp
category: invitations
order: 40
summary: Invite guests over WhatsApp instead of email, once your number is connected and a template is approved.
keywords: whatsapp, invitation, send, phone, message, channel, mobile, template, attendee type
roles: owner, admin
page: invitations.html
---

WhatsApp gets read. For regional events it often does far better than email, particularly with guests who treat email as a work-only channel.

## Before you can use it

**Send by WhatsApp** only appears once WhatsApp is connected for your event. If you cannot see it, that is why. See [Connect WhatsApp to your event](whatsapp-connect).

You also need a WhatsApp template approved by Meta, with two URL buttons for Accept and Decline. By default the invitation uses your approved template keyed **invitation**. See [Create a WhatsApp message template](whatsapp-templates).

Your invitees need a **Phone (for WhatsApp)** on their row, with a country code. Anyone without one cannot be sent to.

## A different template per attendee type

In the **By attendee type** table, the **WhatsApp invitation** column picks a template for that type, so speakers and press can receive different messages. Leave it on **Event's "invitation" template** to use the default.

A template that is not approved yet shows its status beside its name. Sending to that type fails with the template's name in the error, rather than quietly falling back to another message.

## Steps

1. Open **Invitations**.
2. Tick the rows you want, or leave everything unticked to send to everyone who has not accepted or declined yet.
3. Click **Send by WhatsApp**, and confirm.
   ![Invitations list with the send by WhatsApp action](invitations-wa-01.png)

The per-row **Send** button asks which channel to use when WhatsApp is connected.

## Use both channels

Email and WhatsApp are not exclusive. A pattern that works well: email everyone first, then WhatsApp the people who have not answered after a week.

Do not send both at the same moment to the same person. It reads as pressure rather than diligence.

> warning: WhatsApp is a personal channel and people are less tolerant of unwanted messages there. Use it for guests who would expect to hear from you, not as a broadcast list. Complaints on WhatsApp can affect your number's standing with Meta, not just your reputation.

## What happens next

Statuses update as people accept or decline, exactly as with email. See [Track who accepted and declined](invitations-track).

## Common problems

**The button is not there.** WhatsApp is not connected, or not enabled for this event. See [Connect WhatsApp to your event](whatsapp-connect).

**Every send fails with "No approved WhatsApp invitation template".** You have no approved template keyed **invitation**. Get one approved, pick an approved template for each type, or invite by email.

**One type fails, the others send.** That type's template is not approved yet. Pick an approved one in the **WhatsApp invitation** column or wait for Meta.

**Some people failed.** No phone number on their row, or a number without a country code. Add it, then use **Retry all**.

**A number is right but fails.** It has no WhatsApp account, or it is a landline. Email those guests instead.

**You want to change the message wording.** WhatsApp wording comes from your approved templates, not the invitation email templates. See [Create a WhatsApp message template](whatsapp-templates).
