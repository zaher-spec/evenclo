-- 077_app_modules.sql
-- The organizer's hand on the attendee app.
--
-- Every feature flag the app reads is DERIVED (routes/attendee.js#loadBootstrap:
-- an agenda tab because sessions exist, a seating tab because a plan is
-- published). That is right by default and unarguable when it is wrong: a
-- congress that runs sessions but does not want the app's programme, or one
-- that calls its meetings "Connect", had nowhere to say so.
--
-- ONE jsonb column rather than a boolean and a text column per module, because
-- the list of modules is a list in app-modules.js that will grow, and growing
-- it must not mean a migration each time. Shape:
--
--   { "meetings": { "on": false, "label": "Connect" }, ... }
--
-- Only what the organizer actually CHANGED is stored — `on: true` is never
-- written — so NULL and {} both mean "the app as it derives itself", and an
-- event that predates this column behaves exactly as it did before.
--
-- The override can only ever say NO. Nothing here can switch on a tab the data
-- cannot fill; app-modules.js#resolveModules is where that is enforced and
-- scripts/test-app-modules.mjs is what stops it being loosened.
ALTER TABLE events ADD COLUMN IF NOT EXISTS app_modules jsonb;

COMMENT ON COLUMN events.app_modules IS
  'Per-event attendee-app overrides, keyed by app-modules.js#APP_MODULES key: {"<key>":{"on":false,"label":"Connect"}}. Only ever narrows the derived feature flags.';
