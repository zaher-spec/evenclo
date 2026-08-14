# Staging

Production is `evenclo-api` on `*.evenclo.com`. Staging is **`evenclo-api-dev` on
`*.dev.evenclo.com`** — same image, same Cloud SQL instance, its own database,
secrets and bucket.

Deploys: **production fires on a `v*` tag** (trigger `evenclo-tag-deploy`),
**staging on a push to `dev`** (trigger `evenclo-dev-deploy`). Pushing to `main`
deploys nothing and never did.

Staging holds **no client data** — schema only. That is a deliberate choice:
copying a production database into a second environment means a second place a
client's attendee list can leak from, and the thing staging is actually for is
rehearsing a deploy, not rehearsing a data volume. Everything below assumes it.

---

## Status

Done, and verified:

- [x] Database `evenclo_dev` + user `evenclo_dev` on `evenclo-db-central`
- [x] Secrets: `database-url-dev`, `jwt-secret-dev`, `admin-password-dev`,
      `payment-enc-key-dev`, `cron-key-dev`, `mandrill-api-key-dev`,
      `anthropic-api-key-dev`, `whatsapp-token-dev`, `whatsapp-verify-token-dev`
- [x] Buckets `evenclo-event-assets-dev` (public read + CORS) and
      `evenclo-private-docs-dev` (private — checked: no `allUsers` binding)
- [x] Build trigger `evenclo-dev-deploy` on branch `^dev$`
- [x] Schema loaded — 138 tables, 58 migrations recorded, **zero rows**
- [x] Service `evenclo-api-dev` deployed and serving:
      https://evenclo-api-dev-tzgngq3pfa-ww.a.run.app

Remaining: **the domain**, and creating a test event.

Note the Cloud SQL proxy authenticates with Application Default Credentials,
which are a *separate* credential from `gcloud auth login`. When it fails with
`invalid_rapt`, that is the fix:

```bash
gcloud auth application-default login
```

## 1. Load the schema

Migrations only go back to `019` — everything before that predates the
convention and is not reconstructable from the repo. So staging's structure has
to come from production, even though none of its rows do.

```bash
PROXY="/c/Program Files (x86)/Google/Cloud SDK/google-cloud-sdk/bin/cloud-sql-proxy"
"$PROXY" --port 5455 evenclo-app:me-central1:evenclo-db-central &

# structure only. --no-owner/--no-acl because the staging role is a different one.
pg_dump -h 127.0.0.1 -p 5455 -U evenclo_app -d evenclo \
        --schema-only --no-owner --no-acl -f schema.sql

psql -h 127.0.0.1 -p 5455 -U evenclo_dev -d evenclo_dev -f schema.sql
```

`schema.sql` carries production's `schema_migrations` **table** but none of its
**rows**, so staging looks like a database that has had nothing applied while
actually having everything. Baseline it, or the next deploy replays all 58
migrations — three of which write data:

```bash
DATABASE_URL="$(gcloud secrets versions access latest --secret=database-url-dev)" \
  node scripts/migrate.mjs --baseline
```

Then create a tenant and a test event through the app, the same way a real one
is created. Do not copy one down.

**If production has never been baselined itself**, do that first
(`node scripts/migrate.mjs --baseline` against production) — it is the
documented one-time step and everything else assumes that record exists.

## 2. First deploy

Push the branch and let the trigger do it:

```bash
git switch -c dev && git push -u origin dev
```

Or once, by hand, to see it boot before wiring CI:

```bash
gcloud run deploy evenclo-api-dev \
  --image=me-central1-docker.pkg.dev/evenclo-app/evenclo/api:latest \
  --region=me-central1 --ingress=all --allow-unauthenticated \
  --add-cloudsql-instances=evenclo-app:me-central1:evenclo-db-central \
  --memory=2Gi --cpu=2 \
  --set-secrets=DATABASE_URL=database-url-dev:latest,ADMIN_PASSWORD=admin-password-dev:latest,JWT_SECRET=jwt-secret-dev:latest,MANDRILL_API_KEY=mandrill-api-key-dev:latest,PAYMENT_ENC_KEY=payment-enc-key-dev:latest,CRON_KEY=cron-key-dev:latest,WHATSAPP_TOKEN=whatsapp-token-dev:latest,WHATSAPP_VERIFY_TOKEN=whatsapp-verify-token-dev:latest,ANTHROPIC_API_KEY=anthropic-api-key-dev:latest \
  --set-env-vars=BASE_DOMAIN=dev.evenclo.com,ASSET_BUCKET=evenclo-event-assets-dev,PRIVATE_BUCKET=evenclo-private-docs-dev,MANDRILL_FROM_EMAIL=no-reply@evenclo.com,MANDRILL_FROM_NAME=evenclo.
```

`EVENT_ID` is deliberately absent: it is the fallback for the bare domain, and
staging's event does not exist yet. Set it once you have created one, or leave
it off and always use a subdomain.

**Do not verify with `/healthz` — it never reaches the container.** Google's edge
swallows that exact path and answers its own branded HTML 404, with no `server`
header and no entry in the request log. It does this on production too
(`https://evenclo.com/healthz` → 404), so this is not a staging quirk. Any path
the app actually owns proves the same thing better:

```bash
curl -X POST https://<service-url>/dashboard/api/login \
  -H 'Content-Type: application/json' \
  -d '{"email":"nobody@example.invalid","password":"wrong"}'
# {"error":"Invalid credentials"} — a 401 in the app's own error shape means the
# request reached Express AND queried this deployment's users table.
```

FCM and App Links stay off. There is one attendee APK, its App Links verify
against production's host, and push would reach phones running production.

## 3. Domain

Staging shares production's load balancer (`8.232.80.28`). Everything on the GCP
side is **already built**:

- serverless NEG `evenclo-neg-dev` → `evenclo-api-dev`
- backend service `evenclo-backend-dev` (mirrors production: HTTP, 30s, no CDN,
  `EXTERNAL_MANAGED`)
- DNS authorization `evenclo-dev-auth` for `dev.evenclo.com`
- certificate `evenclo-dev-wildcard-cert` for `*.dev.evenclo.com`, entry
  `evenclo-dev-wildcard-entry` in the existing `evenclo-cert-map`
- host rule `*.dev.evenclo.com` → `dev-matcher` → `evenclo-backend-dev` in
  `evenclo-lb`

Production is the url map's `defaultService`, so any host that does not match
that one rule still goes to production. That is the safety property: a botched
staging rule breaks staging, not the clients.

`dev` is in `RESERVED_SUBDOMAINS` in `auth.js` so an event cannot claim the slug
`dev` and answer on staging's parent host.

### The two DNS records — add BOTH, A record first

DNS is at GoDaddy, so these are manual.

| Type  | Name                | Value |
|-------|---------------------|-------|
| A     | `*.dev`             | `8.232.80.28` |
| CNAME | `_acme-challenge.dev` | `c3ec687d-d456-4ded-889e-6849c7b56bbf.8.authorize.certificatemanager.goog.` |

**Order matters, and the reason is not obvious.** `*.dev.evenclo.com` already
resolves to the LB today, inherited from the existing `*.evenclo.com` wildcard —
a DNS wildcard synthesizes answers for multi-label names too, as long as nothing
exists in between. Adding the `_acme-challenge.dev` CNAME creates
`dev.evenclo.com` as an empty non-terminal, and that **stops `*.evenclo.com` from
matching anything under it**. So adding only the CNAME would take
`*.dev.evenclo.com` from working to NXDOMAIN. Add the explicit `*.dev` A record
first, or both together.

Then watch the certificate; it stays `PROVISIONING` until the CNAME resolves:

```bash
gcloud certificate-manager certificates describe evenclo-dev-wildcard-cert \
  --format="value(managed.state,managed.provisioningIssue.reason)"
```

Once it reads `ACTIVE`, switch the trigger to production's ingress posture:

```bash
gcloud builds triggers update github evenclo-dev-deploy \
  --update-substitutions=_INGRESS=internal-and-cloud-load-balancing
```

## 4. Verify

- `https://<slug>.dev.evenclo.com` renders that event's site.
- On `dashboard.dev.evenclo.com`, the left rail's Overview link goes to
  `*.dev.evenclo.com`, not production (`shell.js` derives it from the host).
- Register once: the confirmation email's links point at `dev.evenclo.com`.
- An image uploaded in the page editor lands in `evenclo-event-assets-dev`.
- Nothing moved in production's Cloud Run logs while you did any of it.

## Notes

**Staging cannot charge a real card.** `payment-enc-key-dev` is its own 32-byte
key, so any gateway credentials encrypted under production's key are
undecryptable there. Connect Paymob's test keys instead. (That key must decode
to exactly 32 bytes — `crypto-util.js` throws otherwise. It is stored as 64 hex
characters.)

**WhatsApp is a placeholder token** on purpose, so staging cannot message a real
number. `whatsapp.js` treats missing credentials as a failed send.

**Email is production's Mandrill key**, so email flows are genuinely testable.
With no client data in the database, the only addresses staging can mail are
ones you typed in yourself.

**One instance, two databases.** `evenclo-db-central` is a `db-g1-small`
(shared-core) — staging shares its CPU and memory with production. Fine for one
developer poking at it; if staging ever runs a load test or a big import, that
is production's CPU too. A separate instance is ~$50/mo and the upgrade path if
that stops being true.

**If you ever do want production data in staging**, it needs a scrub first —
addresses rewritten, queued campaigns parked, webhooks disabled, device tokens
dropped — because the scheduled-send dispatchers fire off any incoming request
(see "Scheduled work" in CLAUDE.md). There is deliberately no such script in the
repo today; write it then, against the schema as it is then.
