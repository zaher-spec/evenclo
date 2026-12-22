---
title: Add people to your invitation list
category: invitations
order: 20
summary: Add guests one at a time, or upload a CSV with a type for each row.
keywords: add invitee, guest list, csv, upload, import, bulk add, invitations, name email phone, attendee type, template
roles: owner, admin
page: invitations.html
---

## Add one person

1. Open **Invitations** and click **Invite people**, or go to **Add people** and choose **Single**.
2. Fill in **Email**, and if you have them, **Full name** and **Phone (for WhatsApp)**. Only email is required.
3. Choose an **Attendee type**, or leave it on **No type (event default)**.
   ![Invitations page with the add person fields for name, email and phone](invitations-add-01.png)
4. Click **Add**.

## Upload a CSV

1. Click **Import CSV**, or go to **Add people** and choose **Upload CSV**.
2. Click **Download the template**. It is a header row only, with four columns:

```
full_name,email,phone,attendee_type
Layla Hassan,layla@example.com,+20 1XX XXX XXXX,Speaker
Omar Farid,omar@example.com,,Press
```

3. Fill in one guest per row and save it as CSV.
4. Choose the file and click **Upload list**.

The **attendee_type** column takes the type's name exactly as it appears on your registration form, upper or lower case. Leave it empty for no type. So speakers, press and VIPs can go in one file.

When it finishes you see how many were added, how many updated and, if any were skipped, a table of each skipped row and why.

## Rows that are skipped

A row is skipped rather than guessed at when:

- the email is missing or not a valid address;
- the same email appears twice in the file;
- the type it names does not exist on this event, or two types share that name.

Fix those rows and upload just them again.

## The same person twice

You cannot invite one email address twice. Adding an email that is already on the list updates that row's name and phone and keeps its status, so a guest who already accepted stays accepted.

## Getting the list right first

Adding is the easy part. The list itself is where invitations go wrong.

- **Check the spelling of names.** These are your VIPs, and the name you type is the name in their invitation and on their badge.
- **Use their real email**, not a shared assistant or info@ address, unless that is genuinely how they are reached.
- **Include country codes** on phone numbers if you will use WhatsApp. A local-format number will not send.
- **Check the type of each row.** The type decides which flow and emails the guest gets, and they register as that type.

> tip: Build the list in a spreadsheet you already have and export it as CSV rather than retyping. Retyping a hundred names introduces about five errors, and you find them when someone receives an invitation addressed to the wrong name.

## What happens next

Added people appear on the list as **Not sent**. **Nothing is sent yet**: sending is a separate step, see [Send invitations by email](invitations-send-email).

That separation is deliberate: it lets you build and check the list before anything reaches a real inbox.

## Common problems

**Every row was skipped as an unknown type.** The type names in the file do not match the form. Check the spelling against the **By attendee type** table on the Invitations page.

**Arabic names look broken after upload.** Save the file as **CSV UTF-8** from your spreadsheet. The downloaded template is already UTF-8.

**Phone numbers are rejected.** Include the country code with a leading `+`.

**You uploaded the wrong list.** Tick the rows and click **Remove** in the bar that appears, before sending. Once invitations are out you cannot recall them.
