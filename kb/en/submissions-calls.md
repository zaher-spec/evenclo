---
title: Open a call for abstracts or cases
category: submissions
order: 10
summary: Create a call, pick a form preset, set the deadline, blinding, fee, scoring sheet, tracks and who may submit, and publish the form.
keywords: call for abstracts, abstract submission, clinical cases, case competition, submission form, deadline, blinding, submission fee, congress, scoring sheet, rubric, tracks, eligibility, decision letters
roles: owner, admin
page: submissions.html
---

A **call** is one stream of submissions: research abstracts, clinical cases, a junior award, a named prize. Each call has its own form, deadline, scoring and blinding, and a congress often runs several side by side.

## Create a call

1. Open **Submissions** in the sidebar. The **Calls** tab lists your calls.
2. Pick a starting form from the list next to **+ New call**:
   - **Clinical case — ESC / EHRA** (five sections, 2,000 characters each)
   - **Clinical case — Introduction / Presentation / Management / Discussion / Conclusions**
   - **Research abstract — IMRaD** (300 words in total)
   - **Free-form** (a single body)
3. Press **+ New call**, then **Edit** on the new call to set it up.
   ![Calls tab with two open calls and the call editor showing deadlines, blinding, fee and form fields](submissions-calls-01.png)

## The settings

- **Status** — `draft` while you prepare it, `open` to take submissions, then `closed`, `in_review`, `decided` and `published` as the call moves on.
- **Blinding** — **Double blind** hides authors from reviewers and reviewers from authors. **Single blind** hides reviewers only. **Open review** hides nothing.
- **De-identification** — evenclo scans each submission for names of hospitals, universities and cities that could identify the authors, in English and Arabic. **Advisory** warns the author. **Blocking** makes them acknowledge the warning before submitting. The scan helps; it does not guarantee anything.
- **Opens**, **Closes** and **Late-breaking until** — times are the venue's clock.
- **Max per author** — how many submissions one person may make.
- **Reference prefix** — submissions are numbered with it, such as `ABS-014`.
- **Who can submit** — see below.
- **Submission fee** and **Fee amount** — see below.
- **E-poster hall** — publishes accepted posters at `/posters`. See [Decide and notify authors](submissions-decisions).

## The form

Under **Form**, each field has a **Label**, a **Type**, and optional **Max characters** or **Max words**. The limit you set is exactly what the author's counter shows and what evenclo enforces. Characters are counted the way a reader sees them, so Arabic text with diacritics is not over-counted.

Drag fields to reorder them. The order is the section order in the author's form, in the reviewer's screen and in the book of abstracts. Press **Save call**.

## Scoring sheets

A scoring sheet is what reviewers fill in: the criteria, their weights, the scale, and the score bands that suggest a decision. One sheet can serve several calls, and next year's congress too.

1. In the call editor, under **Scoring**, press **Edit scoring sheets**, then **+ New scoring sheet**.
2. Give it a name and set the **Lowest score** and **Highest score**, such as 1 to 10. Turn on **Allow half points** if reviewers may give 7.5, and **Even out strict and generous reviewers** to normalise scores (see [Review submissions](submissions-review)).
3. Press **+ Add criterion** for each criterion, with its weight. A criterion with twice the weight counts twice as much in the total.
4. Under **Score bands**, enter the average score that suggests an oral (**Oral from**), a poster (**Poster from**) and publication only (**Publication only from**). Below the lowest band is a suggested rejection. Leave a band blank to skip it.
5. Press **Save scoring sheet**.
6. Back in the call, choose the sheet under **Review scoring sheet**. For a judged award, also choose a **Competition scoring sheet**. Press **Save call**.

Changing a criterion's weight later changes the totals of reviews already given, because the total is always worked out from the current weights.

## Tracks, eligibility, file limits and letters

Each of these is optional and sits further down the call editor.

- **Tracks** are topics within the call, such as "Imaging" or "Heart failure". Press **+ Add track**. Authors pick a track when they submit, and you can change a submission's track from the submission itself.
- **Eligibility questions** are for award streams, such as "Your age" with the rule "at most 35". Press **+ Add question**. Authors answer them on the form. A submission that misses a rule is flagged as ineligible for your committee to check; it is never rejected automatically.
- **File limits** set how many figures, tables, videos, slide decks or posters an author may upload.
- **Decision letters** hold your own subject and text for acceptances, revision requests and rejections. Write plain text; a blank line starts a new paragraph. You can use `{{title}}`, `{{reference_code}}`, `{{format}}` and `{{event}}`. Leave a box blank to send the standard letter. Every letter also carries the author's link to their submission page.

## Who can submit

- **Registered delegates only** — authors must be registered for the event first. This is the default.
- **Anyone (public form)** — publishes the call's own form at `/submit/` followed by the call's address. Anyone can identify themselves, submit and pay in one go. Add the **Abstract Submission** section to a page in the [page editor](pages-add-section) to show the form on your event site.

An author who submits through the public form with an address that already has an account is emailed a sign-in link rather than signed in, so nobody can reach a colleague's drafts by typing their email.

## Fees

With **Charge a fee**, the fee falls due when the author submits — never before. A payment outage on deadline night does not cost you submissions; an unpaid submission is simply marked as unpaid for your team to chase. You can mark a fee as paid by hand when it arrives by bank transfer.

## How authors work

Authors sign in with an emailed link or a 6-digit code — there is no password. They can save a draft, come back, attach figures, and submit before the deadline. Each submission keeps every version.

## Common problems

**Authors cannot see the form.** The call is still `draft`, or the closing time has passed.

**An author says the counter disagrees with the limit.** It does not: the counter and the check use the same rule. Ask them to remove list bullets — prose-only fields refuse them.

**Reviewers have nothing to score.** The call has no scoring sheet. Create one under **Scoring** and choose it as the **Review scoring sheet**.

**An author is flagged as ineligible.** Their answer misses one of your eligibility rules. Open the submission to see the answer; the flag never removes it on its own.

## What happens next

- [Review submissions](submissions-review)
- [Decide and notify authors](submissions-decisions)
