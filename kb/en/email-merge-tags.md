---
title: Personalise emails with merge tags
category: marketing
order: 20
summary: Insert each recipient's name, ticket and QR code into an email automatically.
keywords: merge tags, personalise, first name, qr code, variables, placeholders, email
roles: owner, admin
page: admin.html
---

Merge tags are placeholders replaced with each recipient's own details when the email is sent.

## The tags

| Tag | Becomes |
|---|---|
| `{{first_name}}` | Their first name |
| `{{full_name}}` | Their full name |
| `{{email}}` | Their email address |
| `{{ticket_type}}` | The ticket they hold |
| `{{event_title}}` | Your event's name |
| `{{event_date}}` | Your event's date |
| `{{event_venue}}` | Your venue |
| `{{qr_image}}` | Their QR code, as an image |
| `{{qr_code}}` | Their check-in code, as text |
| `{{seat}}` | Their seat label, if they have been seated — see [Plan who sits where](seating) |
| `{{agenda_link}}` | Their personal agenda link — see [Let attendees build their own agenda](agenda) |
| `{{survey_link}}` | Their personal link to your survey |
| `{{share_link}}` | Their link to the "I'm attending" share buttons — see [Let attendees share](share-card) |

## Steps

1. Open **Email editor** and select a template.
2. Type the tag into the subject or body, braces included.
3. Save, then send yourself a test.

## Using them well

**In the subject line.** `{{first_name}}, your ticket for {{event_title}}` gets opened more than a generic subject.

**Include both QR forms.** `{{qr_image}}` for the scannable code, and `{{qr_code}}` as text underneath. When an email client blocks images — which happens constantly — the text code is the only thing standing between your attendee and a manual lookup at the door.

**Do not overdo it.** An email that repeats someone's first name four times reads like a mail merge, which is exactly what you are trying not to sound like.

> tip: Test with an attendee who has an unusual name — one word only, or a very long one. `Dear {{first_name}},` produces `Dear ,` for anyone whose name did not parse into parts, and that is the email your most senior guest receives.

## What happens next

Tags are resolved per recipient at send time. Anyone with no value for a tag gets an empty space.

## Common problems

**The tag printed literally.** Misspelled or missing a brace. Copy it from the table above.

**It is blank for some people.** They have no value — usually someone [added manually](attendees-add), which collects only the basics.

**The QR image does not show.** The client blocked remote images. This is why `{{qr_code}}` as text matters.

**`{{first_name}}` shows their whole name.** Their name did not split cleanly. Use `{{full_name}}` if it happens often.

**You want a tag that does not exist.** The list above is what is available. For anything else, use [a campaign with a filtered audience](email-campaign) and write it into the message.
