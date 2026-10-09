---
title: Connect Zapier, Make or your own scripts
category: developers
order: 30
summary: Create an API key so an automation tool can subscribe to your event's webhooks and read sample data, and revoke it when you are done.
keywords: api key, zapier, make, n8n, integromat, automation, integration, api, crm, hubspot, salesforce
roles: owner, admin
page: webhooks.html
---

Zapier, Make, n8n and your own scripts connect to evenclo with an **API key**. With a key, the tool can subscribe itself to the events it needs — a new registration, a check-in, a lead — without you pasting webhook addresses by hand.

Everything a tool subscribes to arrives through the same signed [webhooks](webhooks) you can see on the Webhooks page.

## Create a key

1. Open **Webhooks** in the sidebar.
2. Under **Connect Zapier, Make or your own scripts**, type what the key is for, such as "Zapier", and press **Create a key**.
3. Copy the key straight away and paste it into the tool.
   ![Webhooks page with the API key section, a named key and the Create a key button](api-keys-01.png)

> warning: The key is shown once and never again. evenclo keeps only a scrambled copy, so it cannot show it to you later. If you lose it, create a new one and revoke the old.

Each key has a visible prefix so you can tell two keys apart in the list.

## What a tool can do with it

- **Subscribe and unsubscribe** to any webhook topic for an event. Subscriptions appear in **Your webhooks** like the ones you add yourself.
- **Read a sample** of each topic, so a tool like Zapier has realistic fields to map before your event produces real data.

The key belongs to your workspace and names the event it is working with, so one key can serve several events.

## Revoke a key

Press **Revoke** next to the key. Every webhook the tool subscribed to with that key is removed at the same time — revoking a key disconnects the integration completely, rather than leaving hooks firing into a tool nobody owns.

## Common problems

**Zapier's test step shows no data.** It reads the sample for the topic, which is always available. Check that the key was pasted in full.

**Deliveries stopped.** Somebody revoked the key, or the tool turned its own subscription off. Check **Your webhooks**.

## What happens next

- [Send event data to your own systems](webhooks)
- [Webhook payload reference](webhooks-reference)
