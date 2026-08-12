-- 022_meta_ads.sql
-- Schema for the Meta (Facebook/Instagram) ads integration in lib/meta/* and
-- routes/meta*.js. That code was written and wired against these table/column
-- names (see comments in lib/meta/connections.js and lib/meta/mirror-db.js)
-- but the migration was never added, so none of it could actually run.

ALTER TABLE tenants ADD COLUMN IF NOT EXISTS meta_enabled boolean NOT NULL DEFAULT false;

-- One connection per tenant: the OAuth'd system user token + the ad
-- account/page/IG asset ids picked at connect time.
CREATE TABLE IF NOT EXISTS meta_connections (
  tenant_id         uuid PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  business_id       text,
  ad_account_id     text,
  page_id           text,
  ig_user_id        text,
  system_user_id    text,
  token_secret      text,
  token_type        text,
  scopes            jsonb NOT NULL DEFAULT '[]',
  status            text NOT NULL DEFAULT 'active',   -- active | error | disconnected
  expires_at        timestamptz,
  connected_by      uuid,
  connected_at      timestamptz NOT NULL DEFAULT now(),
  last_validated_at timestamptz,
  error_detail      text
);

-- Mirror tables: local read cache of the tenant's Meta ad account, refreshed
-- by lib/meta/sync.js. remote_id is Meta's own object id.
CREATE TABLE IF NOT EXISTS meta_campaigns (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id             uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  remote_id             text NOT NULL,
  name                  text,
  objective             text,
  buying_type           text,
  special_ad_categories jsonb,
  daily_budget          bigint,
  lifetime_budget       bigint,
  status                text,
  effective_status      text,
  created_remote_at     timestamptz,
  synced_at             timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, remote_id)
);

CREATE TABLE IF NOT EXISTS meta_adsets (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  remote_id          text NOT NULL,
  campaign_id        uuid REFERENCES meta_campaigns(id) ON DELETE CASCADE,
  campaign_remote_id text,
  name               text,
  optimization_goal  text,
  billing_event      text,
  bid_strategy       text,
  daily_budget       bigint,
  lifetime_budget    bigint,
  start_time         timestamptz,
  end_time           timestamptz,
  targeting_json     jsonb,
  status             text,
  effective_status   text,
  synced_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, remote_id)
);

CREATE TABLE IF NOT EXISTS meta_creatives (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id               uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  remote_id               text NOT NULL,
  name                    text,
  page_id                 text,
  ig_user_id              text,
  object_story_spec_json  jsonb,
  image_hash              text,
  image_url               text,
  video_id                text,
  thumbnail_url           text,
  synced_at               timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, remote_id)
);

CREATE TABLE IF NOT EXISTS meta_ads (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id             uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  remote_id             text NOT NULL,
  adset_id              uuid REFERENCES meta_adsets(id) ON DELETE CASCADE,
  adset_remote_id       text,
  creative_id           uuid REFERENCES meta_creatives(id) ON DELETE SET NULL,
  creative_remote_id    text,
  name                  text,
  status                text,
  effective_status      text,
  review_feedback_json  jsonb,
  synced_at             timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, remote_id)
);

CREATE TABLE IF NOT EXISTS meta_insights_cache (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  object_level     text NOT NULL,
  object_remote_id text NOT NULL,
  range_key        text NOT NULL,
  metrics_json     jsonb,
  fetched_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, object_level, object_remote_id, range_key)
);

CREATE TABLE IF NOT EXISTS meta_sync_log (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  action     text NOT NULL,
  detail     jsonb,
  error_code text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS meta_campaigns_tenant_idx ON meta_campaigns(tenant_id);
CREATE INDEX IF NOT EXISTS meta_adsets_tenant_idx     ON meta_adsets(tenant_id);
CREATE INDEX IF NOT EXISTS meta_creatives_tenant_idx  ON meta_creatives(tenant_id);
CREATE INDEX IF NOT EXISTS meta_ads_tenant_idx        ON meta_ads(tenant_id);
CREATE INDEX IF NOT EXISTS meta_sync_log_tenant_idx   ON meta_sync_log(tenant_id, created_at DESC);
