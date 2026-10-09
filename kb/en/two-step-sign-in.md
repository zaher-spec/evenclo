---
title: Sign in with two-step verification
category: getting-started
order: 25
summary: Owners and admins confirm each sign-in with a 6-digit code from an authenticator app. How to set it up, and what to do if you lose your phone.
keywords: two-step verification, 2fa, mfa, authenticator, google authenticator, security code, sign in code, lost phone
roles: owner, admin
page: dashboard.html
---

Owners and admins can change everything in a workspace, so their sign-in has a second step: after the password, a 6-digit code from an authenticator app on their phone. Someone who learns your password still cannot get in without your phone.

Two-step verification is **required for owners and admins**. Other roles sign in with their password only.

## The first time

The next time you sign in after your role requires it:

1. Enter your email and password as usual.
2. A QR code appears. Open an authenticator app on your phone — Google Authenticator, Microsoft Authenticator or any other — and scan it.
3. Type the 6-digit code the app shows and press **Verify**.
   ![Sign-in screen asking for the 6-digit code, with the QR code to scan the first time](two-step-01.png)

You are now signed in, and the app will show a new code for evenclo every 30 seconds.

## Every time after that

Enter your password, then the current code from the app, and press **Verify**. The code changes every 30 seconds; if one is refused, wait for the next.

## If you lose your phone

There are no backup codes, on purpose: a printed list of codes is a second password that can also be lost.

Contact evenclo support. We reset your second factor after confirming who you are.

After a reset, the next sign-in shows a new QR code to scan.

> tip: Make sure your workspace has two owners. If one is locked out, the other can keep the team running.

## Signing in with your company account instead

If your organisation uses single sign-on, sign in with that instead. It counts as the second step, so you are not asked for a code. See [Sign in with single sign-on](single-sign-on).

## Common problems

**The code is always refused.** Your phone's clock is wrong. Turn on automatic date and time on the phone and try again.

**I scanned the code but deleted the app.** Ask for a reset as described above.

## What happens next

- [Sign in](sign-in)
- [What each team role can do](roles-permissions)
