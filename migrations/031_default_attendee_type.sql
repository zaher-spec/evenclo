-- 031: attendees vs exhibitors.
--
-- Until now the only attendee category a new event ever got was "Exhibitor"
-- (auto-provisioned by the first exhibit package), so the attendee
-- registration form offered it as the only category and every public
-- registration became an exhibitor, printing the exhibitor badge. Now:
--   * exhibitor categories carry is_exhibitor and are hidden from the
--     attendee registration form (attendee-types.js, form-renderer.js),
--   * every event gets an "Attendee" category + "Attendee badge" template,
--   * exhibitors keep their own category + "Exhibitor badge".
-- Exhibitor staff stay ordinary registrants, so they still scan, check in and
-- print in the kiosk and the check-in app — just off the exhibitor template.

ALTER TABLE event_attendee_types ADD COLUMN IF NOT EXISTS is_exhibitor boolean NOT NULL DEFAULT false;

-- Flag the categories the old packages/sales.js path provisioned. Matched on
-- their auto-created badge template or on having exhibitor-linked registrants,
-- so a category a tenant named "Exhibitor" by hand isn't swept up.
UPDATE event_attendee_types t SET is_exhibitor = true, is_default = false
 WHERE t.name = 'Exhibitor' AND NOT t.is_exhibitor
   AND (EXISTS (SELECT 1 FROM badge_templates b
                 WHERE b.id = t.badge_template_id AND b.name = 'Exhibitor badge')
     OR EXISTS (SELECT 1 FROM registrants r
                 WHERE r.attendee_type_id = t.id AND r.exhibitor_id IS NOT NULL));

-- Every event with no attendee-side category gets one, plus a badge template
-- to print it from (DEFAULT_DESIGN in badges.js). is_default on the template
-- only when the event has no default yet — one default per event.
WITH need AS (
  SELECT e.id FROM events e
   WHERE NOT EXISTS (SELECT 1 FROM event_attendee_types t
                      WHERE t.event_id = e.id AND NOT t.is_exhibitor)
), tpl AS (
  INSERT INTO badge_templates (event_id, name, mode, design_json, is_default)
  SELECT n.id, 'Attendee badge', 'visual', '{
    "elements": [
      { "id": "e-name", "type": "text", "x_mm": 6, "y_mm": 12, "w_mm": 74, "h_mm": 14, "z": 2,
        "content": "{{full_name}}",
        "style": { "font_size_pt": 18, "font_weight": "bold", "align": "left", "color": "#1a1a1a" } },
      { "id": "e-type", "type": "text", "x_mm": 6, "y_mm": 28, "w_mm": 52, "h_mm": 8, "z": 2,
        "content": "{{attendee_type_name}}",
        "style": { "font_size_pt": 11, "align": "left", "color": "#624185", "uppercase": true } },
      { "id": "e-qr", "type": "qr", "x_mm": 63, "y_mm": 34, "w_mm": 17, "h_mm": 17, "z": 3, "source": "qr_code" }
    ]
  }'::jsonb,
  NOT EXISTS (SELECT 1 FROM badge_templates b WHERE b.event_id = n.id AND b.is_default)
    FROM need n
  RETURNING id, event_id
)
INSERT INTO event_attendee_types (event_id, name, price, requires_approval, is_default, sort_order, badge_template_id)
SELECT event_id, 'Attendee', 0, false, true, 0, id FROM tpl;

-- People who registered through the public form while "Exhibitor" was the only
-- category are not exhibitors (no exhibitor_id) — move them to the event's
-- attendee category so they print the attendee badge. Anyone deliberately
-- filed under Exhibitor by hand gets moved too; flip them back in Attendees.
UPDATE registrants r
   SET attendee_type_id = (SELECT t.id FROM event_attendee_types t
                            WHERE t.event_id = r.event_id AND NOT t.is_exhibitor
                            ORDER BY t.is_default DESC, t.sort_order LIMIT 1)
  FROM event_attendee_types x
 WHERE r.attendee_type_id = x.id AND x.is_exhibitor AND r.exhibitor_id IS NULL
   AND EXISTS (SELECT 1 FROM event_attendee_types t
                WHERE t.event_id = r.event_id AND NOT t.is_exhibitor);
