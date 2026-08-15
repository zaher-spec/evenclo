-- 078: the tenant's splash screen for the attendee app.
--
-- ONE column, because the rest of the app's branding is the event's branding
-- and already exists: `logo_url` is drawn on the picker, the home screen, the
-- launcher and the badge, and `primary_color` / `accent_color` are the two
-- colours the app's theme is parameterised on. A second set of app-only colour
-- columns would be a second place for the site and the app to disagree about
-- what the brand is, and the organizer would have to keep them in step by hand.
--
-- A splash has no equivalent on the website, so it is genuinely new. It is
-- shown once per launch, after the attendee picks which event they are here
-- for — before that moment the app does not know whose brand to wear.

ALTER TABLE events ADD COLUMN IF NOT EXISTS app_splash_url text;
