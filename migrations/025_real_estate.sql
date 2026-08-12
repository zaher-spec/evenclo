-- 025_real_estate.sql
-- 3D compound/unit explorer for real-estate events. A "project" (compound) is
-- a tenant-level catalog item — mirrors exhibit_packages/event_packages —
-- uploaded and translated (via Autodesk Platform Services) once, then shown
-- at any number of events. Units reference a shared "unit type" (the thing
-- actually translated/rendered) so repeated floor plans don't get translated
-- and billed redundantly, even though every physical unit still gets its own
-- fully-interactive model when a visitor clicks it.

CREATE TABLE IF NOT EXISTS real_estate_projects (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name                text NOT NULL,
  description         text,
  overview_source_key text,                          -- APS OSS object key for the uploaded source file
  overview_urn        text,                           -- APS Model Derivative urn, once translated
  overview_status     text NOT NULL DEFAULT 'pending' -- pending | translating | ready | failed
                        CHECK (overview_status IN ('pending','translating','ready','failed')),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS real_estate_projects_tenant_idx ON real_estate_projects(tenant_id);

-- Which events show which compound(s). A developer's compound is uploaded
-- once and can be showcased across every expo it's shown at.
CREATE TABLE IF NOT EXISTS event_real_estate_projects (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id   uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES real_estate_projects(id) ON DELETE CASCADE,
  visible    boolean NOT NULL DEFAULT true,
  sort_order int NOT NULL DEFAULT 0,
  UNIQUE (event_id, project_id)
);
CREATE INDEX IF NOT EXISTS event_real_estate_projects_event_idx ON event_real_estate_projects(event_id);

-- The thing that's actually translated/rendered — a repeated floor plan gets
-- one row and one translation, no matter how many physical units use it.
CREATE TABLE IF NOT EXISTS real_estate_unit_types (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id  uuid NOT NULL REFERENCES real_estate_projects(id) ON DELETE CASCADE,
  name        text NOT NULL,
  source_key  text,
  urn         text,
  status      text NOT NULL DEFAULT 'pending'
                CHECK (status IN ('pending','translating','ready','failed')),
  description text,
  specs       jsonb NOT NULL DEFAULT '[]'::jsonb,     -- default spec list for this layout, [{label,value}]
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS real_estate_unit_types_project_idx ON real_estate_unit_types(project_id);

-- The physical, sellable unit — what a visitor actually clicks and registers
-- interest in.
CREATE TABLE IF NOT EXISTS real_estate_units (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id      uuid NOT NULL REFERENCES real_estate_projects(id) ON DELETE CASCADE,
  unit_type_id    uuid REFERENCES real_estate_unit_types(id) ON DELETE SET NULL,
  unit_code       text NOT NULL,
  building        text,
  floor           text,
  price           numeric,
  currency        text NOT NULL DEFAULT 'USD',
  status          text NOT NULL DEFAULT 'available'
                    CHECK (status IN ('available','reserved','sold')),
  hotspot_position jsonb,                             -- {x,y,z,dbId?} in the project overview model's world space
  specs_override  jsonb NOT NULL DEFAULT '{}'::jsonb,  -- overrides/extends the unit type's default specs
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS real_estate_units_project_idx ON real_estate_units(project_id);
CREATE INDEX IF NOT EXISTS real_estate_units_type_idx ON real_estate_units(unit_type_id);
