# Deployment, secrets and migrations

Moved from CLAUDE.md.

## Two deployments, one image

Production is `evenclo-api` on `*.evenclo.com`; **staging is `evenclo-api-dev` on
`*.dev.evenclo.com`**, its own database, secrets and asset bucket, deployed from
the `dev` branch. They run the SAME image from the same `cloudbuild.yaml` — one
file with substitutions rather than a forked config, because a forked config
drifts and then staging stops resembling the thing it exists to rehearse.

`lib/deployment.js` is the only place that knows which one it is: `baseDomain()`
and `assetBucketName()`, plus the `eventOrigin()`/`isOurHost()`/`assetUrl()`
helpers built on them. **Both default to the production values**, so a deploy
that sets neither env var behaves exactly as it did before the file existed —
that ratchet is what `scripts/test-deployment.mjs` asserts, along with the host
test being a real domain test (`evil-evenclo.com` must not match) since it backs
both the CORS fence and the session cookie's `Domain`.

Every public URL goes through those helpers. A literal `evenclo.com` in a link
builder is a staging email sending a real client into production, so the ones
that remain are deliberate: marketing chrome ("Powered by evenclo", the KB at
`knowledge.evenclo.com`), editor placeholder examples, and the iCal `UID` domain
in `routes/agenda.js`, which must never change per environment. `shell.js` is
the browser's half and derives the base from `location.hostname` minus its first
label, since it cannot import a Node module.

**Staging holds no client data — schema only.** Its structure is a
`pg_dump --schema-only` of production (migrations only reach back to `019`, so a
fresh database is not constructible from the repo), and its events are created
through the app like real ones. A copied-down production database would be a
second place an attendee list can leak from, and staging exists to rehearse a
deploy, not a data volume. Staging also gets its own `PAYMENT_ENC_KEY`, so any
gateway credentials encrypted under production's key are undecryptable there —
it cannot charge a real card. See `docs/STAGING.md` for the runbook.

Deploys: production fires on a **`v*` tag**, staging on a push to **`dev`**.
Pushing to `main` deploys nothing.

Deploy is via Cloud Build on push (`cloudbuild.yaml`): builds the Docker image, pushes to Artifact Registry, deploys to Cloud Run service `evenclo-api` in `me-central1`, project `evenclo-app`. Secrets are injected from GCP Secret Manager (`DATABASE_URL`, `JWT_SECRET`, `ADMIN_PASSWORD`, `MANDRILL_API_KEY`, `PAYMENT_ENC_KEY`, `WHATSAPP_TOKEN`, `WHATSAPP_VERIFY_TOKEN`, etc.) — never hardcode these.

**Rotating one of those secrets needs a NEW REVISION, not just a new version.**
Every one is wired as `<name>${_SFX}:latest`, and Cloud Run resolves `:latest`
**when a revision starts**, not per request — so `gcloud secrets versions add`
alone changes nothing and the old, expired value keeps being served until
something restarts. The whole rotation, with the secret never touching argv or
shell history:

```bash
gcloud secrets versions add anthropic-api-key --project=evenclo-app --data-file=-
# paste the key, then Ctrl-D

# Forces a new revision AND re-resolves :latest. No rebuild, no v* tag needed:
# --update-secrets touches only the one named, unlike --set-env-vars, which
# replaces the whole set (see the comment on that line in cloudbuild.yaml).
gcloud run services update evenclo-api --region=me-central1 --project=evenclo-app   --update-secrets=ANTHROPIC_API_KEY=anthropic-api-key:latest

The dashboard assistant uses the same `ANTHROPIC_API_KEY`. Optional env, none required:
`ASSISTANT_MODEL` (default `claude-opus-5-5`), `ASSISTANT_EFFORT` (`low`),
`ASSISTANT_TENANT_DAILY` (300 messages per tenant per day), `ASSISTANT_DAILY_CAP` (3000 overall).
Migration 126 creates its tables.
```

Staging reads its own suffixed secret (`anthropic-api-key-dev`) on service
`evenclo-api-dev`, so a shared key that expired has to be rotated in both places
or the dev branch keeps failing after production is fixed. Disable the old key at
the provider afterwards — a rotation nobody revokes is a second live credential.

Schema changes go in `migrations/*.sql` as sequentially numbered files (`019_...`, `020_...`), written with `CREATE TABLE IF NOT EXISTS` / `ADD COLUMN IF NOT EXISTS` so they're safe to re-run and tolerant of environments that drifted. Only the most recent migrations live in this repo; older schema predates the `migrations/` convention and isn't reconstructable from it.

**`docs/baseline_schema.sql` is the only description those older tables have**, and
it is not decoration. `users.first_name` and `users.last_name` are `text NOT NULL`
with no default there; `routes/team.js` left `last_name` out of its INSERT and
coerced a blank `first_name` to null, so **every team invite ever sent was a 23502**
that reached the browser as a bare 500 with no message — which is why
`routes/admin.js`, the only other writer to that table, worked: it demands both
names up front. Nothing could have caught it, because there was no schema in the
repo to disagree with. `scripts/test-user-insert.mjs` now reads that dump and
checks both writers against it. When a query touches a table older than `019`,
read the baseline rather than assuming.

The same trap caught three more queries: `registrants` has `registered_at`, NOT
`created_at`, and `match-tagger.js`, `routes/badges.js` and the **bulk check-in
batch** in `routes/registrants.js` all asked for the latter — 42703 at run time, so
AI tagging never ran, badge preview 500'd and the door's offline-queue drain failed
whole batches. `routes/registrants.js`'s own sort map already knew
(`created_at: 'r.registered_at'`), which is how the wrong name stayed plausible
elsewhere. `scripts/test-registrants-columns.mjs` holds it.

**`scripts/migrate.mjs` applies them, and Cloud Build runs it** between pushing the image and deploying it — a failed build must not leave the schema ahead of the code, and Cloud Build stops on a failed step, so a migration that throws means no deploy. It is ~150 lines over `pg` rather than a migration library: the files are already numbered, already ordered by name and already idempotent, so all that was missing was a record of which ones ran, and that record is one table (`schema_migrations`, filename + checksum). The build step runs the Cloud SQL Auth Proxy on a **unix socket at the same `/cloudsql/<instance>` path Cloud Run mounts**, which is why `DATABASE_URL` is used unmodified — rewriting a connection string in a build script is how CI ends up migrating a different database than the one production reads.

Three properties are load-bearing, all asserted by `scripts/test-migrate.mjs` with no database:

- **It refuses to treat an existing database as a fresh one.** Production had all 53 applied by hand with no `schema_migrations` row to show for it; a runner that read that as "nothing applied" would replay all 53 against live data, and three of them write DATA (031, 042, 049) rather than just schema. So an empty record plus a non-empty database is an operator error, not a fresh install. `--baseline` records every file as applied without running it, and is the one-time step that must happen **before** this pipeline is first used on any existing environment.
- **A file edited after it was applied is a hard failure.** The checksum normalises CRLF first — the repo is written on Windows and built on Linux, so a line-ending-sensitive hash would flag all 53 files in CI.
- **Each migration commits on its own**, so a failure half way leaves the earlier ones applied *and* recorded and a re-run resumes at the one that broke. A `pg_advisory_lock` held for the whole run means two concurrent deploys can't both apply.


## Rolling out pricing and personalization (migrations 109–113)

All five are additive and default to nothing changing: every event's personalization is NULL
(off), every ticket keeps its event currency, every price step keeps date-only behaviour.
The migrations apply in Cloud Build like any other. After the deploy:

- **Cloud Scheduler (optional):** `POST /internal/cron/drafts-recover` every 15 minutes with the
  `X-Cron-Key` header. The opportunistic sweep already covers it; the job only takes that work off
  request traffic, as with the other `/internal/cron/*` jobs. It also prunes `visitor_events`.
- **Mandrill opens (for subject-line tests):** in Mandrill, Settings → Webhooks, add
  `https://api.evenclo.com/internal/webhooks/mandrill` (staging: `api.dev.evenclo.com`) for the
  `open` and `click` events, then put its key in the secret `mandrill-webhook-key` (and
  `mandrill-webhook-key-dev`, which must exist before the next staging deploy, even as a
  placeholder). `cloudbuild.yaml` wires the key as `MANDRILL_WEBHOOK_KEY` and sets
  `MANDRILL_WEBHOOK_URL` from `_BASE_DOMAIN`; the URL is part of the signature, so it must match
  the one entered in Mandrill. Until the key is set the endpoint accepts posts and records
  nothing, so every subject test ends with "too few opens to tell".
