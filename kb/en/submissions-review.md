---
title: Review submissions
category: submissions
order: 20
summary: Add reviewers, check for conflicts, let the allocator assign submissions or assign them by hand, follow progress and read the scores.
keywords: reviewers, peer review, review panel, allocation, conflicts of interest, scores, rubric, reminders, scientific committee
roles: owner, admin
page: submissions.html
---

Reviewing has three parts: the **panel** of reviewers, the **allocation** of submissions to them, and the **scores** they send back.

The **Scientific** team role can work on this page without seeing the rest of your event. See [What each team role can do](roles-permissions).

## Add reviewers

1. Open **Submissions** and go to the **Review panel** tab.
2. Press **+ Add reviewers** and paste the whole committee at once, one person per line, as an email address or as `Name <email>`.
   ![Review panel tab listing reviewers with their expertise, load and progress](submissions-review-01.png)

Reviewers sign in with an emailed link and a 6-digit code. There is no password to forget. Press **Send link** next to a reviewer to email them their link and how many submissions are waiting. A reviewer belongs to one event, because committees change from year to year.

Each reviewer row also has:

- **Judge** — tick it for anyone judging a live competition. See [Run a judged case competition](submissions-competition).
- **Disable** — for a reviewer who steps down. Their finished reviews are kept, and nothing new is assigned to them. **Enable** brings them back.
- **Remove** — for a reviewer added by mistake. A reviewer who has already scored something can only be disabled, so no review is lost.

The allocator matches submissions to reviewers by their areas of expertise. To record a large panel with expertise in one go, send the list to evenclo support.

## Assign submissions

1. Under **Assign reviewers**, choose the **Round** and how many **Reviewers per submission**.
2. Press **Detect conflicts**. evenclo flags a reviewer who is one of a submission's authors, or who shares an institution or an email domain with one.
3. Press **Preview allocation**. The allocator balances expertise and load, starts with the submissions that are hardest to cover, and never assigns a conflict. Each assignment comes with a sentence explaining why it was made.
4. Read the plan, including anything it **could not fill** and why. Then press **Commit**.

The allocator refuses rather than compromises: it would rather leave a gap and tell you than give a submission to a reviewer with a conflict.

### By hand

Open any submission from the **Submissions** tab. Under **Reviewers, round 1** you can remove a reviewer who has not yet scored it, or pick one from **Add a reviewer** and press **Assign**. You can also change the submission's track there.

### Conflicts of interest

The **Conflicts of interest** list shows every conflict found by **Detect conflicts** or declared by a reviewer, with the reason. An enforced conflict is never assigned. Press **Clear** on one your committee has checked and decided does not matter, or **Enforce** to put it back.

## Follow progress

**Progress** shows each reviewer's assigned, done and declined counts, their due date and when they last signed in. Press **Remind everyone outstanding** to email everyone who still has reviews to do.

## Read the scores

The **Submissions** tab lists every submission with its **Mean** score, the **Spread** between reviewers, the number of **Reviews** and any **Checks** — such as a de-identification warning. Filter by status, and open a submission to read its reviews.

![Submissions tab with reference codes, titles, tracks, mean scores, spread and review counts](submissions-review-02.png)

A large spread means the reviewers disagreed. Those are the submissions to discuss in committee.

### How the numbers are worked out

- A criterion a reviewer left blank is left out, not scored zero, so a submission is not punished for a reviewer's omission.
- When scores are normalised, each reviewer's scores are shifted so a harsh marker and a generous one count the same. A reviewer who gives everything 7 or 8 does not have their small differences blown up.
- Two submissions on the same mean share a place in the table.

## Blinding

With double-blind review, reviewers never see the authors' names or institutions, and file names are hidden, because a file called `cairo-heart-case3.jpg` gives the game away. Consent and ethics documents are only ever visible to your team.

## Common problems

**A reviewer says they cannot sign in.** Ask them to request a new link from the sign-in page with the same address you added.

**The allocator leaves submissions unfilled.** Add reviewers with that expertise, lower the number of reviewers per submission, or assign the gaps by hand.

**Reviewers see no score boxes.** The call has no scoring sheet. See [Open a call for abstracts or cases](submissions-calls).

## What happens next

- [Decide and notify authors](submissions-decisions)
- [Open a call for abstracts or cases](submissions-calls)
