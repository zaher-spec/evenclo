-- 056_real_estate_glb.sql
-- Rebuilds the real-estate explorer on three.js + GLB, replacing Autodesk
-- Platform Services (025_real_estate.sql). APS never ran against real
-- credentials — the OSS finalize call returns 403 — and the .rvt route it
-- existed to serve turned out not to be the route clients actually take:
-- they hand over a GLB/glTF exported through Blender or a Revit exporter.
-- So the URN/translation columns go, and a model is now just a URL.
--
-- THE ONE DESIGN DECISION HERE: navigation is a graph, not a tree.
--
-- A compound has 6 towers and 4 unit types, and Type A is reached from three
-- different towers. Parent/child would force four copies of one model, one per
-- tower, each needing its own camera work. So there is no parent_id: scenes are
-- a flat list, and `hotspots` are the edges between them. The breadcrumb a
-- visitor sees ("Masterplan / Tower 3 / Type A") is navigation history, not
-- stored parentage, which is why one Type A row reads correctly under all six
-- towers. A client with a single apartment gets one scene and no edges — the
-- same code path, with nothing configured away.
--
-- Camera stops are stored in WORLD coordinates, not the unit-local
-- (centre/angle/ceiling) frame the Python kit derived by PCA. That frame
-- existed so hand-written JSON cameras could survive a re-export; here the
-- admin captures a stop by orbiting against the exact GLB that gets stored, so
-- world coordinates are simply correct. If a model is re-exported, re-capture
-- the stops — which is a button, not twenty minutes of editing arrays.

-- Autodesk is gone. The URN and translation-status columns go with it.
ALTER TABLE real_estate_projects
  DROP COLUMN IF EXISTS overview_source_key,
  DROP COLUMN IF EXISTS overview_urn,
  DROP COLUMN IF EXISTS overview_status,
  ADD COLUMN IF NOT EXISTS currency text NOT NULL DEFAULT 'EGP',
  -- Per-project markup for the explorer's spec panel, with {{placeholders}}.
  -- NULL/empty falls back to the built-in default panel, so a project is
  -- usable before anyone writes a line of it.
  ADD COLUMN IF NOT EXISTS panel_template text,
  ADD COLUMN IF NOT EXISTS payment_terms jsonb NOT NULL DEFAULT '[]'::jsonb;  -- [[label, value], ...]

-- One scene = one GLB and everything authored against it.
CREATE TABLE IF NOT EXISTS real_estate_scenes (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id  uuid NOT NULL REFERENCES real_estate_projects(id) ON DELETE CASCADE,
  name        text NOT NULL,
  slug        text NOT NULL,                            -- addressable: /explore?s=tower-3
  -- A label for the console's own grouping. Deliberately carries NO logic:
  -- depth is whatever the hotspots say it is, so a one-building project must
  -- not have to lie about what kind of thing it is.
  kind        text,                                     -- 'compound' | 'building' | 'unit_type'
  is_entry    boolean NOT NULL DEFAULT false,           -- where /explore opens
  model_url   text,                                     -- optimized GLB on GCS; NULL = keep the caller's model loaded
  model_meta  jsonb NOT NULL DEFAULT '{}'::jsonb,       -- {bytes, triangles, draws, bbox} measured at upload
  stops       jsonb NOT NULL DEFAULT '[]'::jsonb,       -- [{id,label,note,cam:[x,y,z],tgt:[x,y,z],cut,fov}]
  -- [{pos:[x,y,z], label, target_scene_id?, unit_id?, filter?}]
  -- target_scene_id navigates; unit_id opens that apartment's panel where the
  -- model shows individual units (pin 1207 on the tower). `filter` narrows the
  -- unit table on arrival — Tower 3's pin on the shared Type A scene carries
  -- {"building":"Tower 3"}, which is what lets one scene serve six towers.
  hotspots    jsonb NOT NULL DEFAULT '[]'::jsonb,
  specs       jsonb NOT NULL DEFAULT '[]'::jsonb,       -- [{label,value}]
  content     jsonb NOT NULL DEFAULT '{}'::jsonb,       -- {description, features:[]}
  sort_order  int NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, slug)
);
CREATE INDEX IF NOT EXISTS real_estate_scenes_project_idx ON real_estate_scenes(project_id);

-- real_estate_units is KEPT: routes/registrants.js reads it for the attendees
-- list and swaps unit_code into the CSV export, and attendees.html has a
-- column for it. Only its foreign key moves.
ALTER TABLE real_estate_units
  ADD COLUMN IF NOT EXISTS scene_id uuid REFERENCES real_estate_scenes(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS real_estate_units_scene_idx ON real_estate_units(scene_id);

DROP INDEX IF EXISTS real_estate_units_type_idx;
ALTER TABLE real_estate_units
  DROP COLUMN IF EXISTS unit_type_id,
  -- Was a point in the Autodesk overview model's world space. A pin on a unit
  -- is now expressed as a hotspot carrying unit_id, so the scene it is pinned
  -- on is unambiguous — which this column could never say.
  DROP COLUMN IF EXISTS hotspot_position;

DROP TABLE IF EXISTS real_estate_unit_types;
