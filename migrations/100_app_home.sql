-- 100: the attendee app's home screen, laid out by the organizer on
-- app-settings.html. An ordered list of widgets with a size each; shape and
-- cleaning in app-home.js. NULL is "never edited" and means the default layout,
-- narrowed by the four app_show_* rail switches (043) it supersedes.
ALTER TABLE events ADD COLUMN IF NOT EXISTS app_home jsonb;
