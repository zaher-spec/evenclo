# Social sharing: getting the LinkedIn and X keys

"I'm attending" posts (Registration → Share card) stay invisible until a
platform's keys are in place. Each platform is independent: add only LinkedIn
and only the LinkedIn button appears.

You need a LinkedIn app and an X app, each giving a **client ID** and a
**client secret**. Both apps must list our return addresses:

| | Production | Staging |
|---|---|---|
| LinkedIn | `https://dashboard.evenclo.com/share/callback/linkedin` | `https://dashboard.dev.evenclo.com/share/callback/linkedin` |
| X | `https://dashboard.evenclo.com/share/callback/x` | `https://dashboard.dev.evenclo.com/share/callback/x` |

The Share card page prints the exact address for the environment you are on.

Portal menu names drift. If a step below does not match what you see, the
setting is usually one tab over.

## LinkedIn (free, about 15 minutes)

1. Go to **linkedin.com/developers/apps** → **Create app**.
   - Name: e.g. "evenclo".
   - LinkedIn Page: evenclo's company page. The app must be linked to a Page.
   - Add a privacy policy URL and a logo, then accept the terms.
2. **Settings** tab → **Verify**. This produces a link that an admin of that
   company page must open to approve the app. Nothing below works until that
   is done.
3. **Products** tab → request both:
   - **Sign In with LinkedIn using OpenID Connect** (the attendee's name and photo)
   - **Share on LinkedIn** (posting for them)

   Both are normally self-serve and approved immediately.
4. **Auth** tab:
   - Under **Authorized redirect URLs**, add both LinkedIn addresses from the table.
   - The OAuth scopes should list `openid`, `profile` and `w_member_social`.
   - Copy the **Client ID** and the **Primary Client Secret**.

## X (paid API tier)

1. Go to **developer.x.com** and sign in with **evenclo's own X account**,
   since posts show as "via evenclo". Sign up for a developer account and
   describe the use: *attendees post that they are attending an event, with an
   image, from our website*.
   - The plan must allow **posting and media (image) upload**.
2. Create a **Project**, then an **App** inside it.
3. App → **User authentication settings** → **Set up**:
   - App permissions: **Read and write**
   - Type of app: **Web App, Automated App or Bot**. This matters: it gives
     you a client secret, and our server uses it (a confidential client).
   - Callback URI: both X addresses from the table
   - Website URL: `https://evenclo.com`
4. **Keys and tokens** tab → **OAuth 2.0 Client ID and Client Secret**.
   - The secret is shown **once**. If you lose it, regenerate it.
   - Ignore "API Key and Secret" and "Bearer Token" on the same page; those
     are the older OAuth 1.0a credentials and are not used here.

## Storing them in Secret Manager

Run these in **your own terminal**, not through Claude Code's `!` prefix:
`--data-file=-` reads the value from what you paste, and `!` cannot pass
input through. Refresh the login first with `gcloud auth login`.

```bash
gcloud secrets create linkedin-client-id     --project=evenclo-app --data-file=-
gcloud secrets create linkedin-client-secret --project=evenclo-app --data-file=-
gcloud secrets create x-client-id            --project=evenclo-app --data-file=-
gcloud secrets create x-client-secret        --project=evenclo-app --data-file=-
# each one: paste the value, press Enter, then Ctrl-D
```

Repeat with a `-dev` suffix (`linkedin-client-id-dev`, ...) for staging.
Staging can reuse the same apps, because both return addresses are registered
on them.

If a deploy later fails with *permission denied* on one of these secrets,
give Cloud Run's service account read access (repeat for each secret):

```bash
SA=$(gcloud run services describe evenclo-api --region=me-central1 --project=evenclo-app \
  --format='value(spec.template.spec.serviceAccountName)')
gcloud secrets add-iam-policy-binding x-client-id --project=evenclo-app \
  --member="serviceAccount:$SA" --role=roles/secretmanager.secretAccessor
```

## Wiring them into the deploy

Add the pair(s) you created to the `--set-secrets=` line in `cloudbuild.yaml`:

```
,LINKEDIN_CLIENT_ID=linkedin-client-id${_SFX}:latest,LINKEDIN_CLIENT_SECRET=linkedin-client-secret${_SFX}:latest
,X_CLIENT_ID=x-client-id${_SFX}:latest,X_CLIENT_SECRET=x-client-secret${_SFX}:latest
```

- **Only add a secret once it exists.** A name on that line with no secret
  behind it fails the whole deploy.
- **Never add them with `gcloud run services update` alone.** The next deploy's
  `--set-secrets` replaces the whole set and they would vanish.

Then release as usual (a `v*` tag for production, a push to `dev` for staging).

`PAYMENT_ENC_KEY` must also be set, because the platform's sign-in token is
encrypted with it. Both environments already have it.

## Checking it worked

- Share card page → the platform's status reads **Connected**.
- Turn on **Offer sharing on the thank-you page**, design the card, save.
- Register for the event yourself. The thank-you page and the confirmation
  email show the buttons. Post once to confirm the full path.

If a post fails, the popup shows the platform's own error message, and so does
Cloud Error Reporting (`kind: share-post` / `share-callback`).

Two settings were written from the platforms' public documentation and can
only be confirmed with a live key:

- **X image upload.** If the endpoint has moved, the fix is one line in
  `social-providers.js`.
- **LinkedIn API version.** LinkedIn retires versions after about a year. If it
  rejects `LinkedIn-Version`, set the `LINKEDIN_API_VERSION` env var (format
  `YYYYMM`) rather than changing code.
