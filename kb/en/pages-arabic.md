---
title: Add the Arabic version of your site
category: website
order: 100
summary: Enable Arabic, translate your own copy, and check it reads properly right to left.
keywords: arabic, translate, bilingual, rtl, language toggle, عربي, localisation, direction
roles: owner, admin
page: page-editor.html
---

evenclo's own wording is already translated. What needs you is the copy **you** wrote — your headings, your paragraphs, your button labels.

## Steps

1. In **Theme**, tick **Offer an Arabic version** — see [Change your theme, colours and fonts](pages-theme).
2. Switch the language toggle at the top of the editor from **EN** to **ع**.
   ![Page editor with the Arabic language toggle selected and the preview in RTL](pages-arabic-01.png)
3. Work down each section, filling in the Arabic for every text field.
4. Repeat for every page.
5. Publish.

## What you are translating

Only your own words. Buttons, form chrome, validation messages and the ticket step are already Arabic.

Do not forget:

- Your **page titles** and **SEO descriptions** — see [Set a page's title, description and share image](pages-seo).
- Your **navbar** links.
- Your **footer**.
- Your **registration form** — separate, see [Translate your form into Arabic](form-arabic).

## Check it properly

Switch the preview to Arabic and read it as an Arabic reader would, right to left.

Look for:

- **Untranslated fragments.** Anything you missed falls back to English and stands out badly.
- **Layout that breaks in RTL.** Most sections mirror correctly, but an image deliberately placed left may end up wrong.
- **Mixed direction.** A Latin brand name or a number inside Arabic text can sit awkwardly. Usually acceptable, occasionally worth rewording.
- **Text length.** Arabic translations often differ in length from the English, so a heading that fitted one line may now wrap.

Then check it on a phone. Do this before you publish, not after.

> tip: Have a native Arabic speaker read it. Translated marketing copy tends to be technically correct and tonally wrong, and only a native reader will tell you which parts feel stiff.

## What happens next

Visitors get a language toggle. Their choice follows them through the whole flow — pages, registration, payment and the confirmation email.

Arabic pages use the Cairo typeface unless your theme picks another font that covers Arabic.

## Common problems

**The switch is not on the public site.** **Offer an Arabic version** is not ticked in Theme.

**Arabic renders as empty boxes.** Your theme font does not support Arabic. Change it.

**Sections are still English.** Those fields have no Arabic value. Untranslated content falls back rather than showing blanks.

**The layout looks wrong in Arabic.** Usually a hard-coded direction in a Custom section or custom CSS. See [Custom HTML, CSS and JS](pages-advanced).

**The confirmation email is in the wrong language.** It follows the language they registered in.
