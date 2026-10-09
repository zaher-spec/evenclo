-- scripts/fixtures/kb-demo-estate.sql
-- A property compound for the knowledge-base screenshots of the 3D explorer.
-- The model is served from kb/shots/_kb-apartment.glb (copy any small GLB
-- there; scripts/kb-shots.mjs does not create it). LOCAL DEMO DATABASE ONLY.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/fixtures/kb-demo-estate.sql

\set tn '(SELECT tenant_id FROM events WHERE slug = ''demo-cairo-medtech'')'

INSERT INTO real_estate_projects (tenant_id, name, description, currency, payment_terms)
SELECT :tn, 'Palm Heights', 'Four towers around a central park, twenty minutes from the new capital. Fictional compound for a demo.', 'EGP',
       '[{"label":"Down payment","value":"10%"},{"label":"Instalments","value":"8 years"}]'::jsonb
WHERE NOT EXISTS (SELECT 1 FROM real_estate_projects WHERE tenant_id = :tn AND name = 'Palm Heights');

INSERT INTO real_estate_scenes (project_id, name, slug, kind, is_entry, model_url, specs, sort_order)
SELECT p.id, s.name, s.slug, s.kind, s.entry, '/kb/shots/_kb-apartment.glb', s.specs::jsonb, s.o
  FROM real_estate_projects p,
       (VALUES ('Type A — two bedrooms', 'type-a', 'unit', true, '[{"label":"Area","value":"128 m²"},{"label":"Bedrooms","value":"2"},{"label":"Bathrooms","value":"2"}]', 0),
               ('Type B — three bedrooms', 'type-b', 'unit', false, '[{"label":"Area","value":"165 m²"},{"label":"Bedrooms","value":"3"},{"label":"Bathrooms","value":"3"}]', 1)) s(name, slug, kind, entry, specs, o)
 WHERE p.tenant_id = :tn AND p.name = 'Palm Heights'
   AND NOT EXISTS (SELECT 1 FROM real_estate_scenes x WHERE x.project_id = p.id);

INSERT INTO real_estate_units (project_id, unit_code, building, floor, price, currency, status, scene_id)
SELECT p.id, u.code, u.b, u.f, u.price, 'EGP', u.st, (SELECT id FROM real_estate_scenes WHERE project_id = p.id AND slug = u.scene)
  FROM real_estate_projects p,
       (VALUES ('T1-0304', 'Tower 1', '3', 6400000, 'available', 'type-a'), ('T1-0507', 'Tower 1', '5', 6650000, 'reserved', 'type-a'),
               ('T2-0102', 'Tower 2', '1', 8100000, 'available', 'type-b'), ('T2-0611', 'Tower 2', '6', 8450000, 'sold', 'type-b'),
               ('T3-0809', 'Tower 3', '8', 6900000, 'available', 'type-a')) u(code, b, f, price, st, scene)
 WHERE p.tenant_id = :tn AND p.name = 'Palm Heights'
   AND NOT EXISTS (SELECT 1 FROM real_estate_units x WHERE x.project_id = p.id);
