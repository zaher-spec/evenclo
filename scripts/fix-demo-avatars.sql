-- fix-demo-avatars.sql
-- The demo event was seeded with DiceBear SVG avatars. React Native's <Image>
-- cannot render SVG, so every face and every stand logo is a network round trip
-- that ends in an empty box in the attendee app. The web pages render them
-- fine, which is why this only showed up on the phone.
--
-- Swaps the SVG endpoint for the PNG one, in place. Scoped to the ONE demo
-- event in every statement — no other tenant's rows are touched.

\set slug 'demo-cairo-medtech'

BEGIN;

-- What we are about to change (run before and after).
SELECT 'speakers'   AS what, count(*) FROM speakers
  WHERE event_id = (SELECT id FROM events WHERE slug = :'slug') AND photo_url LIKE '%/svg?%'
UNION ALL
SELECT 'exhibitors', count(*) FROM exhibitors
  WHERE event_id = (SELECT id FROM events WHERE slug = :'slug') AND logo_url LIKE '%/svg?%'
UNION ALL
SELECT 'event logo', count(*) FROM events
  WHERE slug = :'slug' AND logo_url LIKE '%/svg?%'
UNION ALL
SELECT 'sections',   count(*) FROM event_sections s
  JOIN event_pages p ON p.id = s.page_id
  WHERE p.event_id = (SELECT id FROM events WHERE slug = :'slug') AND s.content::text LIKE '%/svg?%';

UPDATE speakers SET photo_url = replace(photo_url, '/svg?', '/png?size=256&')
 WHERE event_id = (SELECT id FROM events WHERE slug = :'slug')
   AND photo_url LIKE '%api.dicebear.com%/svg?%';

UPDATE exhibitors SET logo_url = replace(logo_url, '/svg?', '/png?size=256&')
 WHERE event_id = (SELECT id FROM events WHERE slug = :'slug')
   AND logo_url LIKE '%api.dicebear.com%/svg?%';

UPDATE events SET logo_url = replace(logo_url, '/svg?', '/png?size=256&')
 WHERE slug = :'slug' AND logo_url LIKE '%api.dicebear.com%/svg?%';

-- The sponsor wall keeps its logos inside the section's content JSON, so this
-- one is a text replace over the document and back. Same swap, same fence.
UPDATE event_sections s
   SET content = replace(s.content::text, '/svg?', '/png?size=256&')::jsonb
  FROM event_pages p
 WHERE p.id = s.page_id
   AND p.event_id = (SELECT id FROM events WHERE slug = :'slug')
   AND s.content::text LIKE '%api.dicebear.com%/svg?%';

-- Should all be zero.
SELECT 'speakers left'   AS what, count(*) FROM speakers
  WHERE event_id = (SELECT id FROM events WHERE slug = :'slug') AND photo_url LIKE '%/svg?%'
UNION ALL
SELECT 'exhibitors left', count(*) FROM exhibitors
  WHERE event_id = (SELECT id FROM events WHERE slug = :'slug') AND logo_url LIKE '%/svg?%'
UNION ALL
SELECT 'sections left',   count(*) FROM event_sections s
  JOIN event_pages p ON p.id = s.page_id
  WHERE p.event_id = (SELECT id FROM events WHERE slug = :'slug') AND s.content::text LIKE '%/svg?%';

COMMIT;
