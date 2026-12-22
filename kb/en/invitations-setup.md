---
title: Choose what happens when someone accepts an invitation
category: invitations
order: 10
summary: Confirm invitees instantly or send them to the form, for the whole event or per attendee type.
keywords: invitations, accept, auto confirm, redirect form, setup, rsvp, guest list, attendee type, per type
roles: owner, admin
page: invitations.html
---

Invitations are for named guests you already know: VIPs, partners, press, speakers. You add them, evenclo sends each one an email or WhatsApp with **Accept** and **Decline** buttons, and they answer.

Set this behaviour first, because it decides what every invitee goes through.

## The two options

**Confirm immediately**: accepting makes them a confirmed attendee right away and emails their QR ticket. No form to fill in.

**Send to the form**: accepting opens your registration form with their name and email already filled in and locked. They complete the rest.

## Set the event default

1. Open **Invitations**.
2. Under **What happens when someone accepts?**, click **Confirm immediately** or **Send to the form**.
   ![Invitations page with the accept behaviour options](invitations-setup-01.png)

It saves as soon as you click. This is the event default: every attendee type follows it unless you give the type its own.

## Give an attendee type its own flow

Every invitation carries an attendee type: speakers, press, the ministry delegation, sponsor VIPs. The types are the ones on your registration form.

1. Find **By attendee type** on the Invitations page.
2. In the type's **When they accept** column, pick **Confirm immediately** or **Send to the form**. Leave it on **Event default** to follow the setting above.

So speakers can be confirmed on one tap while press go through the form to give their outlet and credentials. If the table says there are no types yet, add them on the registration form first.

The type is enforced, not suggested. An invited guest registers as the type they were invited as, and the form offers them only that type.

## Which to choose

**Confirm immediately** for people you must not make work: a keynote speaker, a government guest, a sponsor's chief executive. One tap and they are in. The cost is that you collect nothing beyond name and email: no dietary requirements, no session choices, no badge details beyond the basics.

**Send to the form** when you need their answers. Their name and email are locked so they cannot be changed, but everything else is asked as normal. The cost is friction, and some senior invitees will not finish it.

> tip: If you need answers from VIPs but cannot risk the friction, use **Confirm immediately** and collect what you need by email afterwards. A confirmed guest you have to chase is better than an unconfirmed one who abandoned your form.

## What happens next

Accepted invitees appear in your [attendee list](attendees-find) like any other registrant, with the attendee type they were invited as, and can be filtered, exported, badged and checked in normally.

Declines are recorded against the invitation.

> warning: Changing the flow later does not touch invitations already accepted. It applies to whoever accepts after the change, so decide before you send.

## Common problems

**Invitees are confirmed but have no form answers.** That is Confirm immediately working as designed. Collect what you need separately, or switch that type to Send to the form before the next send.

**They accepted but never finished the form.** Send to the form means accepting only opens it. Someone who abandons it shows as **Accepted** without the **· registered** mark beside it. See [Track who accepted and declined](invitations-track).

**A type is missing from the table.** The types come from your registration form; add it there. The exhibitor staff type is never offered for invitations.

**An invitee has no type.** Leave **Attendee type** on **No type (event default)** when adding and they follow the event default flow and emails. To change it, add them again with the right type: re-adding the same email updates the row.
