#!/usr/bin/env bash
#
# Move the two GCS buckets out of me-west1 into me-central1, KEEPING THEIR NAMES.
#
# Why keep the names. Object URLs are stored as literal strings
# (https://storage.googleapis.com/<bucket>/<object>) inside JSONB across
# landing_pages, event_sections, badge_templates, speakers.photo_url,
# session_handouts, real_estate_scenes and exhibitor_products — and
# routes/tenant.js derives an object name by string-replacing that exact prefix
# off the front of a stored URL. Rename the bucket and every one of those has to
# be rewritten, and the tenant.js delete path fails SILENTLY on old rows because
# .replace() of a non-matching prefix returns the string unchanged.
#
# A bucket cannot change region in place and a name cannot exist twice, so
# keeping the name means: copy out, delete, recreate in the new region, copy
# back. That is only acceptable because there are no real clients — assets are
# 404 for the few minutes between the delete and the copy-back.
#
# TWO SETTINGS DIE WITH THE OLD BUCKET and are captured before anything is
# deleted, because neither is reconstructable by looking at the new bucket:
#   - allUsers:objectViewer on evenclo-event-assets. Without it every image,
#     logo and GLB in the product 403s.
#   - the CORS rule allowing PUT. Without it the browser preflight on a signed
#     GLB upload fails and the 3D explorer cannot take a new model — which
#     nobody notices until someone tries to upload one.
#
# Run AFTER `gcloud auth login`. Fails fast; safe to re-run from the top only if
# it failed before the delete step.

set -euo pipefail

PROJECT="${PROJECT:-evenclo-app}"
REGION="${REGION:-me-central1}"
STAGE="gs://evenclo-bucketmove-stage"

PUBLIC_BUCKET="evenclo-event-assets"
PRIVATE_BUCKET="evenclo-private-docs"

WORK="$(mktemp -d)"
echo "==> config saved to $WORK"

# ── 1. capture what we cannot rebuild ───────────────────────────────────────
for B in "$PUBLIC_BUCKET" "$PRIVATE_BUCKET"; do
  echo "==> capturing config for $B"
  gcloud storage buckets describe "gs://$B" --format=json > "$WORK/$B.describe.json"
  gcloud storage buckets get-iam-policy "gs://$B" --format=json > "$WORK/$B.iam.json"
  python -c "import json,sys; d=json.load(open(sys.argv[1])); json.dump(d.get('cors_config') or d.get('cors') or [], open(sys.argv[2],'w'))" \
    "$WORK/$B.describe.json" "$WORK/$B.cors.json"

  echo "    location:  $(python -c "import json;print(json.load(open('$WORK/$B.describe.json'))['location'])")"
  echo "    objects:   $(gcloud storage ls -r "gs://$B/**" 2>/dev/null | grep -c . || echo 0)"
  echo "    cors:      $(cat "$WORK/$B.cors.json")"
done

# The public bucket's world-readable grant, restated rather than replayed from
# the captured policy: the captured one also carries project-level convenience
# roles that get recreated automatically, and replaying it wholesale on a new
# bucket is how you end up with an IAM policy nobody can explain later.
grep -q "allUsers" "$WORK/$PUBLIC_BUCKET.iam.json" \
  && echo "==> confirmed: $PUBLIC_BUCKET is public (allUsers)" \
  || { echo "!! $PUBLIC_BUCKET has NO allUsers grant — stop and check before continuing"; exit 1; }

grep -q "allUsers" "$WORK/$PRIVATE_BUCKET.iam.json" \
  && { echo "!! $PRIVATE_BUCKET IS PUBLIC — that is a live data exposure, stop and fix it first"; exit 1; } \
  || echo "==> confirmed: $PRIVATE_BUCKET is not public"

read -rp "Config captured. Continue with copy + delete + recreate? [y/N] " ok
[ "$ok" = "y" ] || exit 1

# ── 2. stage everything in the NEW region ───────────────────────────────────
# Staged in me-central1 so the copy BACK is intra-region: the slow leg runs
# once, while the old bucket is still serving.
gcloud storage buckets create "$STAGE" --project="$PROJECT" --location="$REGION"

for B in "$PUBLIC_BUCKET" "$PRIVATE_BUCKET"; do
  echo "==> staging $B"
  gcloud storage cp -r "gs://$B/*" "$STAGE/$B/" || echo "    (empty bucket, nothing staged)"
  BEFORE=$(gcloud storage ls -r "gs://$B/**" 2>/dev/null | grep -c . || echo 0)
  STAGED=$(gcloud storage ls -r "$STAGE/$B/**" 2>/dev/null | grep -c . || echo 0)
  echo "    $BEFORE objects in source, $STAGED staged"
  [ "$BEFORE" = "$STAGED" ] || { echo "!! object count mismatch — NOT deleting anything"; exit 1; }
  echo "$BEFORE" > "$WORK/$B.count"
done

read -rp "Staged and counts match. DELETE the me-west1 buckets now? [y/N] " ok
[ "$ok" = "y" ] || exit 1

# ── 3. delete, recreate in region, copy back ────────────────────────────────
for B in "$PUBLIC_BUCKET" "$PRIVATE_BUCKET"; do
  echo "==> deleting gs://$B"
  gcloud storage rm -r "gs://$B"

  # The name is normally free immediately, but it is not guaranteed — retry
  # rather than fail the run halfway through with one bucket gone.
  echo "==> recreating gs://$B in $REGION"
  for i in 1 2 3 4 5 6 7 8 9 10; do
    if gcloud storage buckets create "gs://$B" \
         --project="$PROJECT" --location="$REGION" \
         --uniform-bucket-level-access; then
      break
    fi
    echo "    name not free yet, retry $i/10 in 30s"
    sleep 30
  done

  echo "==> copying back"
  gcloud storage cp -r "$STAGE/$B/*" "gs://$B/" || echo "    (nothing to copy)"

  AFTER=$(gcloud storage ls -r "gs://$B/**" 2>/dev/null | grep -c . || echo 0)
  echo "    expected $(cat "$WORK/$B.count"), got $AFTER"
  [ "$(cat "$WORK/$B.count")" = "$AFTER" ] || echo "!! MISMATCH on $B — stage bucket still has the objects"
done

# ── 4. restore the settings that died with the old bucket ───────────────────
#
# THE APP'S WRITE ACCESS IS A BUCKET-LEVEL GRANT. The Cloud Run service account
# holds only roles/storage.objectViewer at the PROJECT level — read. Every
# upload path (image-upload.js, glb-upload.js, private-upload.js, the tenant
# logo route) works because both buckets grant it roles/storage.objectAdmin on
# the bucket itself. Recreating a bucket drops that, and the failure is silent
# until someone uploads a logo.
RUN_SA="378401350547-compute@developer.gserviceaccount.com"

for B in "$PUBLIC_BUCKET" "$PRIVATE_BUCKET"; do
  echo "==> restoring objectAdmin for the app on $B"
  gcloud storage buckets add-iam-policy-binding "gs://$B" \
    --member="serviceAccount:$RUN_SA" --role=roles/storage.objectAdmin
done

echo "==> restoring allUsers:objectViewer on $PUBLIC_BUCKET"
gcloud storage buckets add-iam-policy-binding "gs://$PUBLIC_BUCKET" \
  --member=allUsers --role=roles/storage.objectViewer

echo "==> restoring CORS on $PUBLIC_BUCKET"
cat > "$WORK/cors.json" <<'JSON'
[{"origin":["*"],"method":["PUT","GET","HEAD"],
  "responseHeader":["Content-Type","x-goog-content-length-range"],
  "maxAgeSeconds":3600}]
JSON
gcloud storage buckets update "gs://$PUBLIC_BUCKET" --cors-file="$WORK/cors.json"

# ── 5. verify ───────────────────────────────────────────────────────────────
echo
echo "==> verification"
for B in "$PUBLIC_BUCKET" "$PRIVATE_BUCKET"; do
  echo "$B: $(gcloud storage buckets describe "gs://$B" --format='value(location)')"
done
echo "public read test:"
OBJ=$(gcloud storage ls "gs://$PUBLIC_BUCKET/**" 2>/dev/null | head -1 | sed "s|gs://$PUBLIC_BUCKET/||")
[ -n "$OBJ" ] && curl -sS -o /dev/null -w "  %{http_code} for /$OBJ\n" \
  "https://storage.googleapis.com/$PUBLIC_BUCKET/$OBJ"
echo "cors:"
gcloud storage buckets describe "gs://$PUBLIC_BUCKET" --format="value(cors_config)"
echo "app write access (expect objectAdmin on both):"
for B in "$PUBLIC_BUCKET" "$PRIVATE_BUCKET"; do
  printf "  %-24s %s\n" "$B" \
    "$(gcloud storage buckets get-iam-policy "gs://$B" --format=json \
       | grep -c 'objectAdmin')"
done

echo
echo "Stage bucket left in place on purpose — it is your only copy if step 3"
echo "lost anything. Delete it once the app has been verified:"
echo "  gcloud storage rm -r $STAGE"
