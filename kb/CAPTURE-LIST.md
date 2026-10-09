# Screenshot capture list

165 screenshots across 35 pages. Generated — do not edit by hand.
Run `node scripts/kb-capture-list.mjs` to refresh.

Take them at a consistent window width (1440px works well), signed in as an
owner, on an event with realistic-looking data. Crop to the region the
instruction describes rather than the whole screen.

Upload when done — no deploy needed, the articles pick them up on next view:

```bash
gsutil -m cp kb/shots/*.png gs://evenclo-event-assets/knowledge/
```

## activities.html


_Run games and demos at stands_ — `/a/activity-queues`

- [ ] `activities-01.png`                 Activity queues page with the add form, the activities running now and who played

## admin.html


_Send an email campaign_ — `/a/email-campaign`

- [ ] `email-campaign-01.png`             Email campaign panel with template, audience filters and the recipient estimate

_Create a custom email template_ — `/a/email-custom-template`

- [ ] `email-custom-01.png`               Email editor with a new custom template being created

_Schedule an email_ — `/a/email-schedule`

- [ ] `email-schedule-01.png`             Scheduled email panel with the trigger options and audience filters

_Edit your email templates_ — `/a/email-templates`

- [ ] `email-templates-01.png`            Email editor with a template selected and the design and code mode toggle

_Work through the setup checklist_ — `/a/setup-checklist`

- [ ] `getting-started-checklist-01.png`  Event overview showing the setup checklist with Go buttons beside each incomplete item

## announcements.html


_Send an announcement to the app_ — `/a/announcements`

- [ ] `announcements-01.png`              App alerts page with the announcement form and the list of sent announcements

## app-settings.html


_Set up the evenclo app for your event_ — `/a/app-settings`

- [ ] `app-settings-01.png`               Mobile app page listing each app screen with its switch and name, and the brand settings

## attendees.html


_Add an attendee manually_ — `/a/attendees-add`

- [ ] `attendees-add-01.png`              Attendees page with the + Add attendee button in the top right
- [ ] `attendees-add-02.png`              Add attendee panel with full name, email, ticket type, status, tags and notes fields

_Approve registrations that need approval_ — `/a/attendees-approvals`

- [ ] `attendees-approvals-01.png`        Attendees page with the Approvals button
- [ ] `attendees-approvals-02.png`        Approvals panel listing attendee types with approval toggles

_Review the attendee audit log_ — `/a/attendees-audit`

- [ ] `attendees-audit-01.png`            Attendees page with the Audit log button
- [ ] `attendees-audit-02.png`            Audit log panel listing changes with who made them and when

_Act on several attendees at once_ — `/a/attendees-bulk`

- [ ] `attendees-bulk-01.png`             Attendee list with several rows ticked and the bulk action bar along the bottom

_Check someone in from the attendee list_ — `/a/attendees-checkin-manual`

- [ ] `attendees-checkin-01.png`          Attendee panel with the checked-in toggle

_Delete an attendee_ — `/a/attendees-delete`

- [ ] `attendees-delete-01.png`           Attendee panel with the Delete action

_Find and merge duplicate attendees_ — `/a/attendees-duplicates`

- [ ] `attendees-dups-01.png`             Attendees page with the Duplicates button
- [ ] `attendees-dups-02.png`             Duplicates panel listing groups of matching attendees

_Edit an attendee's details_ — `/a/attendees-edit`

- [ ] `attendees-edit-01.png`             Attendee drawer open beside the list, showing their details

_See which emails an attendee received_ — `/a/attendees-email-history`

- [ ] `attendees-history-01.png`          Attendee panel showing the email history list with dates and delivery states

_Export your attendee list to CSV_ — `/a/attendees-export`

- [ ] `attendees-export-01.png`           Attendees page with the Export CSV button above the list

_Find and filter your attendee list_ — `/a/attendees-find`

- [ ] `attendees-find-01.png`             Attendees page with the search box and the filter row above the list

_Handle a data request: export or anonymize one person_ — `/a/attendees-gdpr`

- [ ] `attendees-gdpr-01.png`             Attendee panel with the GDPR data export and Anonymize actions

_Import attendees from a CSV_ — `/a/attendees-import`

- [ ] `attendees-import-01.png`           Attendees page with the Import CSV button
- [ ] `attendees-import-02.png`           Column mapping step, each CSV column beside a dropdown of evenclo fields

_Resend a confirmation and QR ticket_ — `/a/attendees-resend`

- [ ] `attendees-resend-01.png`           Attendee panel with the resend confirmation action

## badge-designer.html


_Assign badges to attendee types_ — `/a/badges-assign`

- [ ] `badges-assign-01.png`              Category assignment panel listing attendee types with a template dropdown each

_Design a badge template_ — `/a/badges-design`

- [ ] `badges-design-01.png`              Badge designer with the canvas in the middle and the element settings panel

_Add text, QR codes, images and shapes to a badge_ — `/a/badges-elements`

- [ ] `badges-elements-01.png`            Badge designer with an element selected and its settings shown

_Build a badge in HTML mode_ — `/a/badges-html`

- [ ] `badges-html-01.png`                Badge designer with the switch to HTML mode control

_Set badge size, bleed and safe margin_ — `/a/badges-media`

- [ ] `badges-media-01.png`               Badge designer media panel with size, bleed, safe margin and background fields

_Put attendee details on a badge with merge tags_ — `/a/badges-merge-tags`

- [ ] `badges-merge-01.png`               Badge designer merge tags panel listing available tags

_Print badges in a batch_ — `/a/badges-print`

- [ ] `badges-print-01.png`               Badge designer with the batch print action

_Print a test badge_ — `/a/badges-test`

- [ ] `badges-test-01.png`                Badge designer with the sample attendee picker and Print test button

## badge-kiosk.html


_Run the badge print kiosk_ — `/a/badges-kiosk`

- [ ] `badges-kiosk-01.png`               Badge kiosk ready to scan, showing printer status and the check-in-on-print setting

## chat.html


_Turn on networking and chat_ — `/a/networking-chat`

- [ ] `chat-01.png`                       Networking and chat page with the switch to turn networking on

## checkin.html


_Check people in at the door_ — `/a/checkin-basics`

- [ ] `checkin-01.png`                    Check-in page with the search box and live stat tiles above it

_Scan QR codes at the door_ — `/a/checkin-scan`

- [ ] `checkin-scan-01.png`               Check-in page with the camera scanner open and the IN and OUT direction toggle

_Watch live check-in numbers_ — `/a/checkin-stats`

- [ ] `checkin-stats-01.png`              Check-in page showing the four live stat tiles

## create-event.html


_Create an event_ — `/a/create-event`

- [ ] `getting-started-create-01.png`     Your events page with the + New event button beside the heading
- [ ] `getting-started-create-02.png`     Create event step 1 with event title, slug field and the slug preview showing your-slug.evenclo.com
- [ ] `getting-started-create-03.png`     Create event step 2 showing template choices, primary and accent color pickers and the logo upload
- [ ] `getting-started-create-04.png`     Create event step 3 with rows for teammate first name and email
- [ ] `getting-started-create-05.png`     Final wizard step confirming the event was created, with View live page and Go to event admin links

## dashboard.html


_Change your password_ — `/a/change-password`

- [ ] `getting-started-account-01.png`    Dashboard header with the Account button in the top right
- [ ] `getting-started-account-02.png`    Account panel with current password, new password and confirm new password fields

_Find your way around the dashboard_ — `/a/dashboard-tour`

- [ ] `getting-started-nav-01.png`        The dashboard sidebar with the event name at the top and the full list of sections

_Delete an event_ — `/a/delete-event`

- [ ] `getting-started-delete-01.png`     Event edit panel with the Delete event button

_Edit your event's name, dates and venue_ — `/a/event-details`

- [ ] `getting-started-edit-01.png`       Your events list with the Edit button on an event row
- [ ] `getting-started-edit-02.png`       Inline edit panel showing event title, status, dates, venue name and city
- [ ] `getting-started-edit-03.png`       Event overview page with the editable event details fields and Save button

_Take your event from draft to published_ — `/a/event-status`

- [ ] `getting-started-status-01.png`     Event edit panel with the status dropdown open showing Draft and Published

_Reset your password_ — `/a/reset-password`

- [ ] `getting-started-reset-01.png`      Sign-in page with the Forgot your password link below the Sign in button
- [ ] `getting-started-reset-02.png`      Forgot password panel with the email field and Send reset link button

_Sign in to evenclo_ — `/a/sign-in`

- [ ] `getting-started-signin-01.png`     Sign-in page, empty email and password fields with the Sign in button
- [ ] `getting-started-signin-02.png`     Your events list after signing in, showing event cards with Draft and Published status

_Sign in with single sign-on (SSO)_ — `/a/single-sign-on`

- [ ] `single-sign-on-01.png`             Sign-in page showing the single sign-on box with the work email field

_Sign in with two-step verification_ — `/a/two-step-sign-in`

- [ ] `two-step-01.png`                   Sign-in screen asking for the 6-digit code, with the QR code to scan the first time

## exhibits.html


_Approve or reject an exhibitor application_ — `/a/exhibitors-approve`

- [ ] `exhibitors-approve-01.png`         Exhibitors tab with an application open showing application details

_Build your package catalog_ — `/a/exhibitors-catalog`

- [ ] `exhibitors-catalog-01.png`         Catalog tab with the package list and the add package panel

_Grant a package free of charge_ — `/a/exhibitors-comp`

- [ ] `exhibitors-comp-01.png`            Exhibitors tab with the grant package panel showing complimentary and barter options

_Set what a package includes and requires_ — `/a/exhibitors-entitlements`

- [ ] `exhibitors-entitle-01.png`         Package detail with the entitlements and requirements lists

_Add packages to an event and set the price_ — `/a/exhibitors-event-packages`

- [ ] `exhibitors-event-pkg-01.png`       Packages tab listing this event's packages with price and availability

_Edit an exhibitor's public listing_ — `/a/exhibitors-listing`

- [ ] `exhibitors-listing-01.png`         Confirmed exhibitor with the public listing fields

_Accept or reject a bank transfer receipt_ — `/a/exhibitors-payments`

- [ ] `exhibitors-payments-01.png`        Payments tab listing bank transfer receipts awaiting review

_Add venues and halls_ — `/a/exhibitors-venues`

- [ ] `exhibitors-venues-01.png`          Catalog tab with the venue list and the add hall control

_Edit, block or free a booth_ — `/a/floorplan-booth-edit`

- [ ] `floorplan-booth-01.png`            Booth detail panel with code, price override and specs

_Create and position booths_ — `/a/floorplan-booths`

- [ ] `floorplan-booths-01.png`           Floor plan tab with the booth grid generator
- [ ] `floorplan-booths-02.png`           Floor plan editor with booths positioned over a hall background image

_Manage halls and background plans_ — `/a/floorplan-halls`

- [ ] `floorplan-halls-01.png`            Floor plan tab with the hall selector and background image upload

_Turn on the floor plan_ — `/a/floorplan-setup`

- [ ] `floorplan-setup-01.png`            Floor plan tab with the show-to-attendees and vendor-selection toggles

## form-editor.html


_Set your exhibitor application questions_ — `/a/exhibitors-questions`

- [ ] `exhibitors-questions-01.png`       Form builder with the mode switcher set to exhibitor application

_Add a question to your registration form_ — `/a/form-add-field`

- [ ] `form-field-01.png`                 Form builder field list with the field type dropdown open and the Add field button
- [ ] `form-field-02.png`                 Field settings panel with label, placeholder, helper text and required toggle

_Translate your registration form into Arabic_ — `/a/form-arabic`

- [ ] `form-arabic-01.png`                Field settings with the Arabic label, placeholder and helper text fields

_Create attendee types_ — `/a/form-attendee-types`

- [ ] `form-types-01.png`                 Form builder on step 1 with the list of attendee types

_Edit a question's label, options and validation_ — `/a/form-edit-field`

- [ ] `form-edit-01.png`                  Field settings panel showing label, placeholder, helper text and the required toggle
- [ ] `form-edit-02.png`                  Options editor with label and value rows and an add option button

_Show and hide questions with conditional logic_ — `/a/form-logic`

- [ ] `form-logic-01.png`                 Field logic panel with match all or any, a condition row and an action

_Preview and publish your registration form_ — `/a/form-publish`

- [ ] `form-publish-01.png`               Form builder in preview mode with the device and language switchers
- [ ] `form-publish-02.png`               Form builder step 5 with the save and publish action

_Set the submit button, success message and redirect_ — `/a/form-settings`

- [ ] `form-settings-01.png`              Save and publish step with the submit button label and success message fields

_Break your form into steps_ — `/a/form-steps`

- [ ] `form-steps-01.png`                 Form builder step 2 with the list of form steps and an add button

_Set the lead qualification questions_ — `/a/leads-questions`

- [ ] `leads-questions-01.png`            Form builder with the mode switcher on lead capture questions

## invitations.html


_Add people to your invitation list_ — `/a/invitations-add`

- [ ] `invitations-add-01.png`            Invitations page with the add person fields for name, email and phone
- [ ] `invitations-add-02.png`            Invitations page with the paste list box

_Send invitations by email_ — `/a/invitations-send-email`

- [ ] `invitations-send-01.png`           Invitations list with the send by email action

_Send invitations by WhatsApp_ — `/a/invitations-send-whatsapp`

- [ ] `invitations-wa-01.png`             Invitations list with the send by WhatsApp action

_Choose what happens when someone accepts an invitation_ — `/a/invitations-setup`

- [ ] `invitations-setup-01.png`          Invitations page with the accept behaviour options

_Edit the invitation emails_ — `/a/invitations-templates`

- [ ] `invitations-templates-01.png`      Invitation email templates panel with subject and HTML body fields

_Track who accepted and declined_ — `/a/invitations-track`

- [ ] `invitations-track-01.png`          Invitations page showing status counts above the invitee list

## lead-capture.html


_Scan and save a lead_ — `/a/exhibitor-capture-lead`

- [ ] `exhibitor-capture-01.png`          Lead capture app scanning a badge, with the manual code entry below

_Send your leads straight to your CRM_ — `/a/exhibitor-leads-webhook`

- [ ] `exhibitor-leads-webhook-01.png`    The lead capture page showing the webhook URL field with a saved https URL and the Send a test button

_Review, edit and export your leads_ — `/a/exhibitor-my-leads`

- [ ] `exhibitor-leads-01.png`            My leads tab listing captured leads with ratings and export action

_Capture leads without a connection_ — `/a/exhibitor-offline`

- [ ] `exhibitor-offline-01.png`          Lead capture app with the sync now action and the queued lead count

_Rate and qualify a lead_ — `/a/exhibitor-qualify`

- [ ] `exhibitor-qualify-01.png`          Lead capture app showing the rating, temperature, notes and qualification fields

_Open the lead capture app_ — `/a/exhibitor-signin`

- [ ] `exhibitor-signin-01.png`           Lead capture app open on a phone, ready to scan

## leaderboard.html


_Score attendees and show a leaderboard_ — `/a/leaderboard`

- [ ] `leaderboard-01.png`                Leaderboard page with the switch on, the headline numbers and the list of actions with their points
- [ ] `leaderboard-02.png`                Sessions worth more table with check-in counts and a points box per session

## leads.html


_Send the capture link to your exhibitors_ — `/a/leads-distribute`

- [ ] `leads-distribute-01.png`           Leads page with the copy link and email exhibitors actions

_Choose what exhibitors see when they scan_ — `/a/leads-fields`

- [ ] `leads-fields-01.png`               Leads settings showing the list of shareable fields with tickboxes

_Review and export leads_ — `/a/leads-review`

- [ ] `leads-review-01.png`               Leads page with totals across the top and the lead list filtered by exhibitor

_Turn on lead capture_ — `/a/leads-setup`

- [ ] `leads-setup-01.png`                Leads page capture settings with the on switch, shared fields and consent reminder

## matchmaking.html


_Suggest who people should meet_ — `/a/matchmaking`

- [ ] `matchmaking-01.png`                Matchmaking page with coverage numbers, the category list and the AI tagging panel

## meetings.html


_Run 1:1 meetings between attendees and stands_ — `/a/meetings`

- [ ] `meetings-01.png`                   Meetings page with the switches, slot length and default hours, and the booked meetings list

## page-editor.html


_Add and edit a section_ — `/a/pages-add-section`

- [ ] `pages-add-01.png`                  Page editor section palette open with the available section types
- [ ] `pages-add-02.png`                  Page editor drawer showing the content fields for the selected section

_Custom HTML, CSS and JavaScript_ — `/a/pages-advanced`

- [ ] `pages-advanced-01.png`             Page editor advanced tab with the custom HTML, CSS and JS fields

_Add the Arabic version of your site_ — `/a/pages-arabic`

- [ ] `pages-arabic-01.png`               Page editor with the Arabic language toggle selected and the preview in RTL

_Create a page_ — `/a/pages-create`

- [ ] `pages-create-01.png`               New page panel with title, slug and starting preset

_Add images to a section_ — `/a/pages-images`

- [ ] `pages-images-01.png`               Page editor content tab with an image field showing upload and URL options

_How the page editor works_ — `/a/pages-overview`

- [ ] `pages-overview-01.png`             Page editor with the section list on the left, the live preview in the middle and the settings drawer on the right

_Publish your site_ — `/a/pages-publish`

- [ ] `pages-publish-01.png`              Page editor with the publish button and the device preview switcher

_Reorder, duplicate, hide and delete sections_ — `/a/pages-reorder`

- [ ] `pages-reorder-01.png`              Page editor section list mid-drag, with a section being moved

_Undo a change with revision history_ — `/a/pages-revisions`

- [ ] `pages-revisions-01.png`            Section revisions panel listing earlier versions with restore buttons

_Set a page's title, description and share image_ — `/a/pages-seo`

- [ ] `pages-seo-01.png`                  Page settings panel with meta title, meta description and OG image fields

_Style a section — spacing, colours and animations_ — `/a/pages-style`

- [ ] `pages-style-01.png`                Page editor style tab with spacing, colours and animation controls

_Change your theme, colours and fonts_ — `/a/pages-theme`

- [ ] `pages-theme-01.png`                Page editor theme panel with colour pickers, font choice and Arabic toggle

## photo-hub.html


_Run the photo wall_ — `/a/photo-hub`

- [ ] `photo-hub-01.png`                  Photo hub page with the switches, the wall filters and the who can post search

## program.html


_Bulk actions on sessions and speakers_ — `/a/program-bulk`

- [ ] `program-bulk-01.png`               Program agenda with several sessions selected and the bulk action bar

_Attach handouts to a session_ — `/a/program-handouts`

- [ ] `program-handouts-01.png`           Session panel with the handouts list and upload control

_Import and export sessions and speakers_ — `/a/program-import`

- [ ] `program-import-01.png`             Program agenda tab with the import and export CSV buttons

_Check attendees into a session_ — `/a/program-session-checkin`

- [ ] `program-checkin-01.png`            Session check-in panel with the scan input and the attendee list

_Add a session_ — `/a/program-sessions`

- [ ] `program-sessions-01.png`           Session panel with name, times, location, description and capacity

_Add a speaker_ — `/a/program-speakers`

- [ ] `program-speakers-01.png`           Speakers tab with the speaker detail panel

_Create and manage tracks_ — `/a/program-tracks`

- [ ] `program-tracks-01.png`             Program agenda tab with the track list and add track control

_Give speakers their own page_ — `/a/speaker-portal`

- [ ] `speaker-portal-01.png`             Speakers tab with speaker cards and the Send link button on each

## real-estate.html


_Show a 3D property explorer_ — `/a/real-estate`

- [ ] `real-estate-01.png`                Real Estate page with a compound, its scenes and the 3D model view

## reports.html


_Read your analytics_ — `/a/analytics`

- [ ] `analytics-01.png`                  Site traffic report with the headline numbers, views per day and the referrer and campaign charts

_Filter and export a report_ — `/a/reports-export`

- [ ] `reports-export-01.png`             Reports page with a report selected, date filters and the results table

## seating.html


_Plan who sits where_ — `/a/seating`

- [ ] `seating-01.png`                    Seating plan with ten tables in a ballroom, seated chairs showing each attendee and empty chairs

## share-card.html


_Let attendees share "I'm attending" posts_ — `/a/share-card`

- [ ] `share-card-01.png`                 Share card page with the card design, the photo and name settings and the caption

## sponsors.html


_Add sponsors and tiers_ — `/a/sponsors`

- [ ] `sponsors-01.png`                   Sponsors page with the add sponsor form, the tiers and the sponsor wall

## store.html


_Let attendees spend points on rewards_ — `/a/rewards-store`

- [ ] `store-01.png`                      Rewards page with the add a perk form and the shelf of live perks
- [ ] `store-02.png`                      Who has swapped list showing claimed and used swaps

## submissions.html


_Open a call for abstracts or cases_ — `/a/submissions-calls`

- [ ] `submissions-calls-01.png`          Calls tab with two open calls and the call editor showing deadlines, blinding, fee and form fields

_Run a judged case competition_ — `/a/submissions-competition`

- [ ] `submissions-competition-01.png`    Competition tab with the button to add a new block

_Decide and notify authors_ — `/a/submissions-decisions`

- [ ] `submissions-decisions-01.png`      Decisions tab with the decide and notify panels

_Put accepted work on the programme_ — `/a/submissions-program`

- [ ] `submissions-program-01.png`        Program tab with the publish panel and the list of presenters still to register

_Review submissions_ — `/a/submissions-review`

- [ ] `submissions-review-01.png`         Review panel tab listing reviewers with their expertise, load and progress
- [ ] `submissions-review-02.png`         Submissions tab with reference codes, titles, tracks, mean scores, spread and review counts

## team.html


_Invite someone to your team_ — `/a/invite-team`

- [ ] `getting-started-invite-01.png`     Team page invite row with first name, email and role fields and the Send invite button

_What each team role can do_ — `/a/roles-permissions`

- [ ] `getting-started-roles-01.png`      Team page with a member row and the role dropdown open

## tickets.html


_Create a discount code_ — `/a/discounts-create`

- [ ] `discounts-01.png`                  Discount codes tab with the code, type, value, redemption limit and date fields

_Let one person register a group_ — `/a/group-registration`

- [ ] `group-registration-01.png`         Ticket panel with the group purchase option and the minimum and maximum per order

_Reconcile your paid orders_ — `/a/reconciliation`

- [ ] `reconciliation-01.png`             Reconciliation tab with date range filters and the paid orders table

_Refund an order_ — `/a/refunds`

- [ ] `refunds-01.png`                    Refund order panel with the amount field and reason box

_Create a ticket type_ — `/a/tickets-create`

- [ ] `tickets-create-01.png`             Ticket creation panel with name, unique ID, paid or free and price fields
- [ ] `tickets-create-02.png`             Ticket panel second step with sales window, quantity limit and visibility settings

_Edit, disable or delete a ticket_ — `/a/tickets-edit`

- [ ] `tickets-edit-01.png`               Ticket list with the enable and disable control on a ticket row

_Connect a payment method_ — `/a/tickets-payment-methods`

- [ ] `tickets-pay-01.png`                Payment methods tab with the provider picker and credential fields

_Set up early-bird pricing with price phases_ — `/a/tickets-phases`

- [ ] `tickets-phases-01.png`             Ticket panel showing the price phases list with name, price and date window per phase

_Set your currency, tax and invoice numbering_ — `/a/tickets-settings`

- [ ] `tickets-settings-01.png`           Payment settings panel with currency, invoice prefix and tax fields

## trivia.html


_Push a trivia question to the room_ — `/a/trivia`

- [ ] `trivia-01.png`                     Trivia page with a question, three answers with the right one marked, points and countdown settings
- [ ] `trivia-02.png`                     Questions list showing sent questions with answer counts and a saved draft

## venue.html


_Build the venue map and give directions_ — `/a/venue-map`

- [ ] `venue-01.png`                      Venue Studio with the building and level list, the map with Hall 1 placed on it, and the level inspector

## webhooks.html


_Connect Zapier, Make or your own scripts_ — `/a/api-keys`

- [ ] `api-keys-01.png`                   Webhooks page with the API key section, a named key and the Create a key button

_Send your event data to another system_ — `/a/webhooks`

- [ ] `webhooks-01.png`                   The Webhooks page with a URL filled in and the topic checkboxes
- [ ] `webhooks-02.png`                   A configured webhook in the list showing an OK 200 status, its topics and the Test, Pause, New secret and Remove buttons

## whatsapp.html


_Run a WhatsApp campaign_ — `/a/whatsapp-campaign`

- [ ] `whatsapp-campaign-01.png`          WhatsApp campaign panel with template, audience filters and the live audience count

_Connect WhatsApp to your event_ — `/a/whatsapp-connect`

- [ ] `whatsapp-connect-01.png`           WhatsApp page with the connect with Facebook button

_Before you can send WhatsApp messages_ — `/a/whatsapp-prerequisites`

- [ ] `whatsapp-prereq-01.png`            WhatsApp page showing the prerequisites checklist

_Create a WhatsApp message template_ — `/a/whatsapp-templates`

- [ ] `whatsapp-templates-01.png`         WhatsApp template editor with name, category, language and message fields

_Send a test WhatsApp message_ — `/a/whatsapp-test`

- [ ] `whatsapp-test-01.png`              WhatsApp testing panel with the phone number field and send test button
