---
title: Sign in with single sign-on (SSO)
category: getting-started
order: 26
summary: Let your team sign in with your company's Okta, Microsoft Entra or Google account, and how SSO is set up for a workspace.
keywords: single sign-on, sso, saml, oidc, okta, entra, azure ad, google workspace, company login, identity provider
roles: owner, admin
page: dashboard.html
---

With single sign-on, your team signs in to evenclo with the same company account they use for everything else — Okta, Microsoft Entra, Google Workspace, or any SAML or OpenID Connect provider. When someone leaves your company and IT disables their account, they can no longer sign in to evenclo either.

## Signing in

1. On the sign-in page, press **Use single sign-on**.
2. Type your **Work email** and press **Continue**.
3. Sign in with your company account as usual. You land in the evenclo dashboard.
   ![Sign-in page showing the single sign-on box with the work email field](single-sign-on-01.png)

Signing in with your company account counts as the second step, so you are not asked for a [two-step code](two-step-sign-in).

## Setting it up

SSO is connected for your workspace by evenclo, not from the dashboard. To set it up, contact evenclo with:

- the email domain your team uses, such as `example.com`;
- which provider you use.

We send your IT team a link to connect the provider on their side.

## Who can sign in with SSO

SSO does not create accounts. A person can only sign in if they already have an evenclo account in your workspace, created by [inviting them to your team](invite-team). This keeps the invitation the only way into your workspace, and keeps roles under your control.

## Making SSO the only way in

A workspace can require SSO for its email domain. Password sign-in is then refused for that domain — **except for owners**, so that if your identity provider is down, an owner can still get in.

## Common problems

**"We couldn't match that email to a single sign-on setup."** SSO is not connected for that email domain, or you typed a personal address. Use your work email, or sign in with your password.

**"There is no evenclo account for that address yet."** Your company signed you in, but you have not been invited to the workspace. Ask an owner to invite you with that exact email address.

## What happens next

- [Invite someone to your team](invite-team)
- [Sign in with two-step verification](two-step-sign-in)
