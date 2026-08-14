# How to ship

Three environments. One image moves through them; nothing is rebuilt per
environment, because an artifact rebuilt for production is an artifact nobody
tested.

| | Runs | Database | Address | Deployed by |
|---|---|---|---|---|
| **local** | `npm start` | local Postgres :5433 | `localhost:3000` | nothing — you |
| **staging** | Cloud Run `evenclo-api-dev` | `evenclo_dev` (no client data) | `*.dev.evenclo.com` | push to `dev` |
| **production** | Cloud Run `evenclo-api` | `evenclo` | `*.evenclo.com` | push a `v*` **tag** |

**Pushing to `main` deploys nothing.** It never did — the production trigger has
always watched tags. `main` is where reviewed work lands; a tag is what ships it.

---

## The loop

```bash
git switch dev && git pull

# ...work...

node scripts/test-<whatever-you-touched>.mjs   # see CLAUDE.md for the list
git commit -am "..." && git push               # → staging builds and deploys
```

Watch it land:

```bash
gcloud builds list --limit=3 --format="table(id,status,substitutions._SERVICE,createTime)"
gcloud beta run services logs read evenclo-api-dev --region=me-central1 --limit=30
```

Then look at it on `https://<slug>.dev.evenclo.com`.

When it is right, ship it:

```bash
git switch main && git merge dev && git push
git tag v1.2.3 && git push origin v1.2.3    # ← this is the production deploy
```

The tag build runs migrations before it deploys, and Cloud Build stops on a
failed step, so a migration that throws means no deploy rather than a schema
ahead of its code.

## What is different about staging

It is the same code and the same schema. Four things differ, all deliberate:

- **No client data.** Schema only — 138 tables, zero rows. You create test
  events through the app like a real one. A production copy would be a second
  place an attendee list can leak from.
- **It cannot charge a card.** `payment-enc-key-dev` is its own key, so any
  gateway credentials encrypted under production's key are undecryptable there.
  Connect Paymob's *test* keys to test checkout.
- **It cannot send WhatsApp.** The token is a placeholder; `whatsapp.js` treats
  missing credentials as a failed send.
- **It can send email.** Real Mandrill key, on purpose — email is half the
  product. With no client data in the database, the only addresses it can reach
  are ones you typed in yourself.

Everything else — links, uploads, QR codes, cookies — follows `BASE_DOMAIN` and
`ASSET_BUCKET` (`lib/deployment.js`), so staging links to staging and writes to
`evenclo-event-assets-dev`.

## Adding a new env var or secret

`--set-env-vars` **replaces the whole set** on every deploy, so a variable added
by hand with `gcloud run services update` is wiped by the next push. New ones go
in `cloudbuild.yaml` and nowhere else.

A secret shared by both environments is read as `<name>${_SFX}` — production
`_SFX` is empty, staging's is `-dev`. So adding `foo-key` means creating **both**
`foo-key` and `foo-key-dev`, or the staging deploy fails on a missing secret.

## Checking a deployment is alive

**Not `/healthz`.** Google's edge intercepts that exact path and returns its own
404 before the request reaches the container — on both environments. The route
is `/_healthz` (renamed for exactly this reason; the comment in `server.js` has
the detail). Any path the app owns proves more anyway:

```bash
curl -X POST https://dashboard.evenclo.com/dashboard/api/login \
  -H 'Content-Type: application/json' \
  -d '{"email":"nobody@example.invalid","password":"wrong"}'
# {"error":"Invalid credentials"} = reached Express AND queried that env's database
```

A first request after idle can take >20s (Cloud Run cold start, 2Gi container
with Chromium). That is not an outage; give it 60s before believing a timeout.

## Rolling back production

Traffic first, ask questions later:

```bash
gcloud run revisions list --service=evenclo-api --region=me-central1 --limit=5
gcloud run services update-traffic evenclo-api --region=me-central1 \
  --to-revisions=<previous-revision>=100
```

That reverts code, not schema. Migrations are written `IF NOT EXISTS` and
additive, so the previous revision runs against the newer schema — which is why
a column is added in one release and read in the next, never both at once.

## Refreshing staging

Staging is not precious. If its data gets silly, drop what you made and build
new test events. If its *schema* drifts from production (someone applied
something by hand), re-run the schema load in `docs/STAGING.md` §1.

## Gotchas that cost an hour

- **ADC is not `gcloud auth login`.** The Cloud SQL proxy authenticates with
  Application Default Credentials. `invalid_rapt` means
  `gcloud auth application-default login`.
- **`pg_dump` 18 against PG16** emits `SET transaction_timeout`, which the server
  rejects. Harmless mid-dump, fatal with `ON_ERROR_STOP=1`. Strip the line.
- **Migrations only reach back to `019`.** A database cannot be built from the
  repo; its structure comes from a production `pg_dump --schema-only`.
- **The staging trigger needs every `-dev` secret to exist** before it can
  deploy, including the placeholder ones.
- **A DNS wildcard covers multiple labels.** `*.evenclo.com` answers for
  `x.dev.evenclo.com` too — until something creates a record under
  `dev.evenclo.com`, which cuts the inheritance off. `*.dev` has its own A record
  for that reason.

## Where things live

- `cloudbuild.yaml` — both deploys, one file, substitutions per environment
- `lib/deployment.js` — the only place that knows which environment it is
- `scripts/test-deployment.mjs` — asserts unset env still means production
- `docs/STAGING.md` — how staging was built, and how to rebuild it
- `CLAUDE.md` — the architecture, and the test list
