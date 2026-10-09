-- scripts/fixtures/kb-demo-extras.sql
-- Activity on top of scripts/seed-demo-event.mjs, so the knowledge-base
-- screenshots (scripts/kb-shots.mjs) show a running event rather than empty
-- states: email history, page views, door scans, orders, invitations,
-- discount codes, templates, price phases. LOCAL DEMO DATABASE ONLY.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/fixtures/kb-demo-extras.sql
--
-- Idempotent per table: each block only runs while its table holds nothing for
-- the demo event. Addresses are @example.com; names are fictional.

\set ev '(SELECT id FROM events WHERE slug = ''demo-cairo-medtech'')'

-- Registrants were seeded with a ticket NAME; link them to the ticket rows so
-- orders, reconciliation and the ticket counts have something to join.
UPDATE registrants r SET ticket_id = t.id
  FROM tickets t
 WHERE r.event_id = :ev AND t.event_id = r.event_id AND r.ticket_id IS NULL
   AND t.name = CASE r.ticket_type
     WHEN 'Delegate' THEN (CASE WHEN r.registered_at < now() - interval '20 days' THEN 'Early Bird Delegate' ELSE 'Standard Delegate' END)
     ELSE r.ticket_type END;

INSERT INTO event_payment_settings (event_id, currency, tax_enabled, tax_name, tax_rate, tax_inclusive, invoice_prefix)
SELECT :ev, 'EGP', true, 'VAT', 14, true, 'CMC-'
WHERE NOT EXISTS (SELECT 1 FROM event_payment_settings WHERE event_id = :ev);

-- One paid order per confirmed registrant on a priced ticket.
INSERT INTO orders (id, event_id, registrant_id, buyer_name, buyer_email, status, currency, subtotal, tax_amount, total,
                    provider, invoice_number, payment_reference, created_at, updated_at)
SELECT gen_random_uuid(), r.event_id, r.id, r.full_name, r.email, 'paid', 'EGP',
       t.base_price, round(t.base_price * 14 / 114, 2), t.base_price,
       CASE WHEN row_number() OVER (ORDER BY r.registered_at) % 4 = 0 THEN 'manual_transfer' ELSE 'paymob' END,
       'CMC-INV-' || lpad((row_number() OVER (ORDER BY r.registered_at))::text, 5, '0'),
       upper(substr(md5(r.id::text), 1, 10)),
       r.registered_at, r.registered_at
  FROM registrants r JOIN tickets t ON t.id = r.ticket_id
 WHERE r.event_id = :ev AND r.status = 'confirmed' AND t.base_price > 0
   AND NOT EXISTS (SELECT 1 FROM orders WHERE event_id = :ev);

INSERT INTO order_items (id, order_id, ticket_id, ticket_name, unit_price, quantity, line_total, item_type)
SELECT gen_random_uuid(), o.id, r.ticket_id, t.name, o.total, 1, o.total, 'ticket'
  FROM orders o JOIN registrants r ON r.id = o.registrant_id JOIN tickets t ON t.id = r.ticket_id
 WHERE o.event_id = :ev AND NOT EXISTS (SELECT 1 FROM order_items i WHERE i.order_id = o.id);

UPDATE registrants r SET order_id = o.id, payment_status = 'paid', amount_paid = o.total
  FROM orders o WHERE o.registrant_id = r.id AND r.event_id = :ev AND r.order_id IS NULL;

INSERT INTO ticket_price_phases (id, ticket_id, name, price, starts_at, ends_at, sort_order)
SELECT gen_random_uuid(), t.id, p.name, p.price, p.s, p.e, p.o
  FROM tickets t,
       (VALUES ('Early bird', 2500, now() - interval '60 days', now() - interval '20 days', 0),
               ('Regular',    3200, now() - interval '20 days', now() + interval '30 days', 1),
               ('At the door', 3800, now() + interval '30 days', NULL::timestamptz, 2)) p(name, price, s, e, o)
 WHERE t.event_id = :ev AND t.name = 'Standard Delegate'
   AND NOT EXISTS (SELECT 1 FROM ticket_price_phases x WHERE x.ticket_id = t.id);

INSERT INTO discount_codes (event_id, code, kind, value, max_redemptions, redeemed_count, starts_at, ends_at)
SELECT :ev, c, k, v, m, n, now() - interval '30 days', now() + interval '30 days'
  FROM (VALUES ('EGSC-MEMBER', 'percent', 20, 200, 37), ('FACULTY100', 'percent', 100, 40, 12), ('GROUP5', 'amount', 500, NULL, 4)) d(c, k, v, m, n)
 WHERE NOT EXISTS (SELECT 1 FROM discount_codes WHERE event_id = :ev);

-- Email history on every attendee: confirmation, reminder, a campaign.
INSERT INTO communications_log (id, event_id, registrant_id, template, subject, status, sent_at)
SELECT gen_random_uuid(), r.event_id, r.id, x.tpl, x.subj, x.st, LEAST(r.registered_at + x.off, now() - interval '1 hour')
  FROM registrants r,
       (VALUES ('confirmation', 'Your place at Cairo MedTech & Cardiology Congress is confirmed', 'sent', interval '1 minute'),
               ('reminder', 'Three days to go: your badge and the programme', 'sent', interval '2 days'),
               ('campaign', 'Workshop seats are now open', 'sent', interval '3 days')) x(tpl, subj, st, off)
 WHERE r.event_id = :ev AND NOT EXISTS (SELECT 1 FROM communications_log WHERE event_id = :ev);

-- 30 days of site traffic, weighted towards the recent end, with campaigns.
INSERT INTO page_views (event_id, page_slug, referrer, utm_source, utm_medium, utm_campaign, created_at)
SELECT :ev,
       (ARRAY['home', 'home', 'home', 'register', 'register', 'agenda', 'speakers', 'exhibit'])[1 + floor(random() * 8)::int],
       (ARRAY[NULL, 'https://www.google.com/', 'https://www.linkedin.com/', NULL, 'https://www.facebook.com/'])[1 + floor(random() * 5)::int],
       (ARRAY[NULL, NULL, 'linkedin', 'newsletter', 'whatsapp'])[1 + floor(random() * 5)::int],
       (ARRAY[NULL, NULL, 'social', 'email', 'message'])[1 + floor(random() * 5)::int],
       (ARRAY[NULL, NULL, 'early-bird', 'programme-launch'])[1 + floor(random() * 4)::int],
       now() - (power(random(), 1.6) * interval '30 days')
  FROM generate_series(1, 2400)
 WHERE NOT EXISTS (SELECT 1 FROM page_views WHERE event_id = :ev);

-- A door scan for everyone already checked in.
INSERT INTO checkin_scans (id, event_id, registrant_id, action, method, gate, scanned_at)
SELECT gen_random_uuid(), r.event_id, r.id, 'in', 'qr',
       (ARRAY['Main entrance', 'Main entrance', 'Hall B door'])[1 + floor(random() * 3)::int], r.checked_in_at
  FROM registrants r
 WHERE r.event_id = :ev AND r.checked_in_at IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM checkin_scans WHERE event_id = :ev);

INSERT INTO event_invitations (event_id, token, full_name, email, status, channel, sent_at, responded_at, created_at)
SELECT :ev, md5(n || random()::text), n, lower(replace(n, ' ', '.')) || '@example.com', s, ch,
       now() - interval '9 days', CASE WHEN s IN ('accepted', 'declined') THEN now() - interval '6 days' END,
       now() - interval '10 days'
  FROM (VALUES ('Hany Mostafa', 'accepted', 'email'), ('Rasha Kamal', 'accepted', 'email'), ('Mahmoud Selim', 'sent', 'email'),
               ('Dina Wagdy', 'declined', 'email'), ('Tarek Abdelaziz', 'accepted', 'whatsapp'), ('Noha Sharaf', 'sent', 'whatsapp'),
               ('Yehia Lotfi', 'pending', NULL), ('Lobna Ezz', 'pending', NULL), ('Samir Hegazy', 'accepted', 'email'),
               ('Mai Abdelrahman', 'sent', 'email'), ('Ola Fathy', 'opened', 'email'), ('Ramy Saad', 'accepted', 'email')) i(n, s, ch)
 WHERE NOT EXISTS (SELECT 1 FROM event_invitations WHERE event_id = :ev);

INSERT INTO email_templates (event_id, key, name, subject, body_html, lang)
SELECT :ev, k, n, s, b, 'en'
  FROM (VALUES
    (NULL, 'Workshop seats now open', 'Workshop seats are now open',
     '<p>Dear {{first_name}},</p><p>Seats for the two hands-on workshops at {{event_name}} are now open. Each takes 24 delegates.</p><p><a href="{{agenda_link}}">See the programme</a></p>'),
    (NULL, 'Three days to go', 'Three days to go: your badge and the programme',
     '<p>Dear {{first_name}},</p><p>{{event_name}} opens in three days at {{venue_name}}. Bring the QR code below; your badge prints at the door.</p>')
  ) t(k, n, s, b)
 WHERE NOT EXISTS (SELECT 1 FROM email_templates WHERE event_id = :ev AND key IS NULL);

INSERT INTO scheduled_emails (event_id, template_id, trigger_type, send_at, audience, status)
SELECT :ev, t.id, 'before_start', (SELECT starts_at FROM events WHERE id = :ev) - interval '3 days', '{"status":"confirmed"}', 'scheduled'
  FROM email_templates t
 WHERE t.event_id = :ev AND t.name = 'Three days to go'
   AND NOT EXISTS (SELECT 1 FROM scheduled_emails WHERE event_id = :ev);

INSERT INTO whatsapp_templates (event_id, name, meta_template_name, language_code, category, body_text, variable_map, status)
SELECT :ev, n, m, 'en', c, b, v::jsonb, s
  FROM (VALUES
    ('Badge reminder', 'cmc_badge_reminder', 'UTILITY', 'Hello {{1}}, your badge for {{2}} prints at the door. Show this QR code: {{3}}', '["first_name","event_name","qr_link"]', 'approved'),
    ('Workshop seats', 'cmc_workshop_open', 'MARKETING', 'Hello {{1}}, workshop seats at {{2}} are now open.', '["first_name","event_name"]', 'pending')
  ) w(n, m, c, b, v, s)
 WHERE NOT EXISTS (SELECT 1 FROM whatsapp_templates WHERE event_id = :ev);

-- A webhook that has delivered, for the "your webhooks" list.
INSERT INTO webhooks (event_id, url, secret, topics, description, is_active, last_status, last_at)
SELECT :ev, 'https://hooks.example.com/evenclo/registrations', 'whsec_' || md5(random()::text),
       ARRAY['registration.created', 'checkin.created', 'lead.created', 'survey.response'], 'CRM sync', true, 200, now() - interval '12 minutes'
WHERE NOT EXISTS (SELECT 1 FROM webhooks WHERE event_id = :ev);

-- Earlier versions of every section, so the revisions list has something to restore.
UPDATE event_sections s
   SET revision_history = jsonb_build_array(
         jsonb_build_object('saved_at', now() - interval '2 hours', 'content', s.content),
         jsonb_build_object('saved_at', now() - interval '1 day', 'content', s.content),
         jsonb_build_object('saved_at', now() - interval '4 days', 'content', s.content))
  FROM event_pages p
 WHERE s.page_id = p.id AND p.event_id = :ev
   AND (s.revision_history IS NULL OR jsonb_array_length(s.revision_history) = 0);

-- ── Exhibitors: a venue, a hall with a plan, booths placed on it ───────────
\set tn '(SELECT tenant_id FROM events WHERE slug = ''demo-cairo-medtech'')'

INSERT INTO tenant_venues (tenant_id, name, address)
SELECT :tn, 'New Capital Convention Centre', 'Central Business District, New Administrative Capital'
WHERE NOT EXISTS (SELECT 1 FROM tenant_venues WHERE tenant_id = :tn AND name = 'New Capital Convention Centre');

INSERT INTO tenant_venue_halls (venue_id, name, background_url, plan_image_url, sort_order)
SELECT v.id, 'Hall 1', '/scripts/fixtures/kb-hall.svg', '/scripts/fixtures/kb-hall.svg', 0
  FROM tenant_venues v
 WHERE v.tenant_id = :tn AND v.name = 'New Capital Convention Centre'
   AND NOT EXISTS (SELECT 1 FROM tenant_venue_halls h WHERE h.venue_id = v.id);

-- The seeder wrote booth geometry in pixels; the plan reads percentages.
-- Four rows (one per package tier), ten booths across, between the walls.
UPDATE event_booth_units b
   SET hall_id = h.id,
       geometry = jsonb_build_object(
         'x', 4 + ((b.sort_order - t.first) % 10) * 9.2,
         'y', 8 + t.tier * 22 + ((b.sort_order - t.first) / 10) * 10.5,
         'w', 8, 'h', CASE WHEN t.tier = 0 THEN 18 ELSE 9 END)
  FROM tenant_venue_halls h
  JOIN tenant_venues v ON v.id = h.venue_id AND v.tenant_id = :tn,
       (SELECT ep.id AS ep_id, ep.sort_order AS tier, min(u.sort_order) AS first
          FROM event_packages ep JOIN event_booth_units u ON u.event_package_id = ep.id
         WHERE ep.event_id = :ev GROUP BY ep.id, ep.sort_order) t
 WHERE b.event_id = :ev AND b.event_package_id = t.ep_id AND b.hall_id IS NULL;

-- What each package includes, so "floor space" exists and the plan can sell.
INSERT INTO package_entitlements (package_id, kind, quantity, config, sort_order)
SELECT p.id, e.kind, e.q, e.cfg::jsonb, e.o
  FROM exhibit_packages p
  JOIN (VALUES ('Platinum', 600, 600, 6), ('Gold', 600, 300, 4), ('Silver', 300, 300, 3), ('Bronze', 300, 200, 2)) s(name, w, h, staff) ON s.name = p.name,
       LATERAL (VALUES ('booth_space', 1, json_build_object('width_cm', s.w, 'height_cm', s.h, 'selection_mode', 'organizer')::text, 0),
                       ('staff_badges', s.staff, '{}', 1),
                       ('lead_retrieval', GREATEST(1, s.staff / 2), '{}', 2)) e(kind, q, cfg, o)
 WHERE p.tenant_id = :tn
   AND NOT EXISTS (SELECT 1 FROM package_entitlements x WHERE x.package_id = p.id);

INSERT INTO package_requirements (package_id, key, kind, label, helper_text, spec, required, due_offset_days, sort_order)
SELECT p.id, r.k, r.kind, r.label, r.help, r.spec::jsonb, true, r.due, r.o
  FROM exhibit_packages p,
       (VALUES ('logo', 'logo', 'Company logo', 'Vector or PNG with a transparent background.', '{}', 30, 0),
               ('fascia', 'text', 'Fascia name', 'Exactly as it should appear above the stand, up to 24 characters.', '{"max_length":24}', 21, 1),
               ('back_wall', 'graphic_print', 'Back-wall graphic', 'Printed at the size of your stand.', '{"width_mm":3000,"height_mm":2400,"min_dpi":100}', 14, 2)) r(k, kind, label, help, spec, due, o)
 WHERE p.tenant_id = :tn AND p.name IN ('Platinum', 'Gold')
   AND NOT EXISTS (SELECT 1 FROM package_requirements x WHERE x.package_id = p.id);

-- Two applications waiting on a decision.
INSERT INTO package_applications (event_id, event_package_id, company_name, contact_name, contact_email, form_response, status, created_at)
SELECT :ev, ep.id, a.co, a.contact, a.email,
       -- answers are keyed by question id, as the public apply form stores them
       (SELECT jsonb_object_agg(f.id, a.resp::jsonb ->> f.label) FROM exhibitor_form_fields f
         WHERE f.event_id = :ev AND a.resp::jsonb ? f.label),
       'submitted', now() - a.ago
  FROM event_packages ep JOIN exhibit_packages p ON p.id = ep.package_id,
       (VALUES ('Silver', 'Nile Valve Technologies', 'Rania Shafik', 'rania.shafik@example.com',
                '{"What do you sell?":"Transcatheter valve delivery systems and sizing software.","Do you need a power supply on the stand?":"Yes"}', interval '2 days'),
               ('Bronze', 'Delta Cardio Supplies', 'Amr Okasha', 'amr.okasha@example.com',
                '{"What do you sell?":"Disposable ECG electrodes and Holter consumables.","Do you need a power supply on the stand?":"No"}', interval '5 hours')) a(pkg, co, contact, email, resp, ago)
 WHERE ep.event_id = :ev AND p.name = a.pkg
   AND NOT EXISTS (SELECT 1 FROM package_applications WHERE event_id = :ev);

-- The stands still awaiting payment paid by bank transfer, and sent a receipt.
INSERT INTO orders (event_id, exhibitor_id, buyer_name, buyer_email, status, currency, subtotal, total, provider, payment_reference, created_at, updated_at)
SELECT :ev, x.id, x.company_name, 'accounts@' || lower(replace(x.company_name, ' ', '')) || '.example.com', 'pending', 'EGP',
       xp.list_price, xp.list_price, 'manual_transfer', 'EXH-' || upper(substr(md5(x.id::text), 1, 6)), now() - interval '3 days', now() - interval '3 days'
  FROM exhibitor_packages xp JOIN exhibitors x ON x.id = xp.exhibitor_id
 WHERE x.event_id = :ev AND xp.status = 'awaiting_payment'
   AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.event_id = :ev AND o.exhibitor_id IS NOT NULL);

INSERT INTO payment_proofs (order_id, file_name, amount_claimed, transfer_date, reference, note, status, created_at)
SELECT o.id, 'transfer-receipt.pdf', CASE WHEN row_number() OVER (ORDER BY o.id) = 2 THEN o.total - 5000 ELSE o.total END,
       (now() - interval '1 day')::date, o.payment_reference, 'Transferred from our CIB account.', 'submitted', now() - interval '20 hours'
  FROM orders o
 WHERE o.event_id = :ev AND o.exhibitor_id IS NOT NULL AND o.status = 'pending'
   AND NOT EXISTS (SELECT 1 FROM payment_proofs pp WHERE pp.order_id = o.id);

-- Slides on the sessions that have speakers, as a speaker uploading them would leave.
INSERT INTO session_handouts (session_id, event_id, file_name, file_url, mime_type, size_bytes, sort_order)
SELECT s.id, s.event_id, x.fname, 'https://example.com/handouts/' || s.id || '/' || x.fname, x.mime, x.sz, x.o
  FROM sessions s,
       (VALUES ('slides.pdf', 'application/pdf', 4200000, 0), ('references.pdf', 'application/pdf', 310000, 1)) x(fname, mime, sz, o)
 WHERE s.event_id = :ev
   AND EXISTS (SELECT 1 FROM session_speakers ss WHERE ss.session_id = s.id)
   AND NOT EXISTS (SELECT 1 FROM session_handouts h WHERE h.event_id = :ev);

-- ── Engagement: sponsors, rewards, stand activities, trivia ─────────────────
INSERT INTO sponsor_tiers (event_id, name, sort_order)
SELECT :ev, t, o FROM (VALUES ('Headline partner', 0), ('Gold', 1), ('Supporting', 2)) x(t, o)
WHERE NOT EXISTS (SELECT 1 FROM sponsor_tiers WHERE event_id = :ev);

INSERT INTO sponsors (event_id, tier_id, name, description, link_url, logo_url, sort_order)
SELECT :ev, (SELECT id FROM sponsor_tiers WHERE event_id = :ev AND name = s.tier), s.name, s.d, s.url,
       'https://api.dicebear.com/9.x/shapes/svg?seed=' || replace(s.name, ' ', ''), s.o
  FROM (VALUES ('Headline partner', 'Nile Heart Foundation', 'Funds the young investigator award.', 'https://nileheart.example.com', 0),
               ('Gold', 'Meridian Diagnostics', 'Cardiac biomarker panels for emergency departments.', 'https://meridian.example.com', 0),
               ('Gold', 'Harrow Devices', 'Laboratory diagnostics for hospital networks.', 'https://harrow.example.com', 1),
               ('Supporting', 'Delta Cardio Supplies', 'ECG consumables.', 'https://deltacardio.example.com', 0),
               ('Supporting', 'Alexandria Heart Centre', 'Host of the live case transmission.', 'https://alexheart.example.com', 1)) s(tier, name, d, url, o)
WHERE NOT EXISTS (SELECT 1 FROM sponsors WHERE event_id = :ev);

INSERT INTO perks (event_id, exhibitor_id, name, description, terms, cost, redeem_limit, expires_at, status)
SELECT :ev, (SELECT id FROM exhibitors WHERE event_id = :ev AND company_name = p.stand), p.name, p.d, p.terms, p.cost, p.lim, p.exp, 'active'
  FROM (VALUES (NULL, '15 minutes with the keynote speaker', 'A private Q&A after the closing session.', 'Held at the end of the event. Not transferable.', 400, 6, NULL::timestamptz),
               (NULL, 'Front-row seat at the gala dinner', 'A reserved seat at table one.', 'One per attendee.', 300, 10, NULL),
               ('Harrow Devices', 'Hands-on session with the analyser', 'Twenty minutes on the bench with an applications specialist.', 'Book a time at the stand.', 150, 20, now() + interval '45 days'),
               ('Meridian Diagnostics', 'Pocket ECG ruler', 'Laminated calipers and reference card.', 'Collect at stand B4 while stocks last.', 60, 120, now() + interval '45 days')) p(stand, name, d, terms, cost, lim, exp)
WHERE NOT EXISTS (SELECT 1 FROM perks WHERE event_id = :ev);

INSERT INTO perk_redemptions (perk_id, event_id, registrant_id, code, cost_points, status, used_at, created_at)
SELECT p.id, :ev, r.id, upper(substr(md5(p.id::text || r.id::text), 1, 6)), p.cost,
       CASE WHEN row_number() OVER (PARTITION BY p.id ORDER BY r.registered_at) % 2 = 0 THEN 'used' ELSE 'claimed' END,
       CASE WHEN row_number() OVER (PARTITION BY p.id ORDER BY r.registered_at) % 2 = 0 THEN now() - interval '1 hour' END,
       now() - interval '3 hours'
  FROM perks p
  JOIN LATERAL (SELECT id, registered_at FROM registrants WHERE event_id = :ev AND status = 'confirmed' AND checked_in_at IS NOT NULL
                 ORDER BY md5(id::text || p.id::text) LIMIT CASE WHEN p.cost >= 300 THEN 2 ELSE 5 END) r ON true
 WHERE p.event_id = :ev AND NOT EXISTS (SELECT 1 FROM perk_redemptions WHERE event_id = :ev);

INSERT INTO exhibitor_activities (event_id, exhibitor_id, name, description, capacity, round_seconds, status)
SELECT :ev, (SELECT id FROM exhibitors WHERE event_id = :ev AND company_name = a.stand), a.name, a.d, a.cap, a.secs, 'active'
  FROM (VALUES ('Harrow Devices', 'Radial access simulator', 'Four minutes on the simulator. Beat the stand''s best time.', 2, 240),
               ('Perihelion Instruments', 'Echo image challenge', 'Name the view from a looping clip.', 1, 90),
               ('Verdant Devices', 'Product walk-through', 'An applications specialist takes you through the new platform.', 4, NULL::int)) a(stand, name, d, cap, secs)
WHERE NOT EXISTS (SELECT 1 FROM exhibitor_activities WHERE event_id = :ev);

INSERT INTO activity_queue (activity_id, event_id, registrant_id, status, joined_at, started_at, ended_at)
SELECT a.id, :ev, r.id, q.st, now() - q.ago, CASE WHEN q.st IN ('playing', 'done') THEN now() - q.ago + interval '6 minutes' END,
       CASE WHEN q.st = 'done' THEN now() - q.ago + interval '10 minutes' END
  FROM exhibitor_activities a
  JOIN LATERAL (SELECT id, row_number() OVER () AS n FROM registrants WHERE event_id = :ev AND status = 'confirmed'
                 ORDER BY md5(id::text || a.id::text) LIMIT 9) r ON true
  JOIN LATERAL (SELECT CASE WHEN r.n <= 5 THEN 'done' WHEN r.n = 6 THEN 'playing' ELSE 'waiting' END AS st,
                       (10 - r.n) * interval '9 minutes' AS ago) q ON true
 WHERE a.event_id = :ev AND NOT EXISTS (SELECT 1 FROM activity_queue WHERE event_id = :ev);

INSERT INTO trivia_questions (event_id, question, options, correct_index, points, audience, answer_seconds, sent_at, closes_at, created_at)
SELECT :ev, q.question, q.opts::jsonb, q.ci, q.pts, 'all', 60, q.sent, q.sent + interval '60 seconds', COALESCE(q.sent, now()) - interval '1 hour'
  FROM (VALUES ('Which artery is most often used for access in primary PCI today?', '["Femoral","Radial","Brachial"]', 1, NULL::int, now() - interval '1 day'),
               ('How many stands are in the exhibition hall this year?', '["Thirty","Fifty","Seventy"]', 1, 20, now() - interval '3 hours'),
               ('What does the "E" in ESC stand for?', '["European","Egyptian","Emergency"]', 0, NULL, NULL::timestamptz)) q(question, opts, ci, pts, sent)
WHERE NOT EXISTS (SELECT 1 FROM trivia_questions WHERE event_id = :ev);

INSERT INTO trivia_answers (question_id, registrant_id, event_id, choice, correct, answered_at)
SELECT t.id, r.id, :ev, CASE WHEN r.n % 4 = 0 THEN (t.correct_index + 1) % 3 ELSE t.correct_index END,
       r.n % 4 <> 0, t.sent_at + (r.n * interval '1 second')
  FROM trivia_questions t
  JOIN LATERAL (SELECT id, row_number() OVER () AS n FROM registrants WHERE event_id = :ev AND status = 'confirmed' ORDER BY md5(id::text) LIMIT 40) r ON true
 WHERE t.event_id = :ev AND t.sent_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM trivia_answers WHERE event_id = :ev);

-- ── Venue studio: a building, its ground level, Hall 1 placed on it, signs ──
INSERT INTO venue_buildings (tenant_venue_id, name, name_ar)
SELECT v.id, 'Main building', 'المبنى الرئيسي' FROM tenant_venues v
 WHERE v.tenant_id = :tn AND v.name = 'New Capital Convention Centre'
   AND NOT EXISTS (SELECT 1 FROM venue_buildings b WHERE b.tenant_venue_id = v.id);

INSERT INTO venue_levels (tenant_venue_id, building_id, name, name_ar, ordinal, plan_image_url, plan_aspect, width_m, scale_source)
SELECT b.tenant_venue_id, b.id, 'Ground floor', 'الطابق الأرضي', 0, '/scripts/fixtures/kb-hall.svg', 1.778, 100, 'known_dimension'
  FROM venue_buildings b JOIN tenant_venues v ON v.id = b.tenant_venue_id AND v.tenant_id = :tn
 WHERE NOT EXISTS (SELECT 1 FROM venue_levels l WHERE l.building_id = b.id);

INSERT INTO hall_placements (hall_id, level_id, transform)
SELECT h.id, l.id, '{"x":0,"y":0,"rot":0,"scale":1}'::jsonb
  FROM tenant_venue_halls h JOIN tenant_venues v ON v.id = h.venue_id AND v.tenant_id = :tn
  JOIN venue_levels l ON l.tenant_venue_id = v.id AND l.ordinal = 0
ON CONFLICT (hall_id) DO NOTHING;

INSERT INTO venue_anchors (event_id, level_id, code, kind, name, name_ar, x, y, heading_deg, printed_at, posted_at)
SELECT :ev, l.id, a.code, 'sign', a.name, a.name_ar, a.x, a.y, a.hd, now() - interval '2 days', a.posted
  FROM venue_levels l JOIN tenant_venues v ON v.id = l.tenant_venue_id AND v.tenant_id = :tn,
       (VALUES ('ENT-N', 'Main entrance', 'المدخل الرئيسي', 50, 3, 180, now() - interval '1 day'),
               ('DOOR-B', 'Hall B door', 'باب القاعة ب', 2, 52, 90, now() - interval '1 day'),
               ('CAFE', 'Café', 'المقهى', 92, 14, 270, NULL::timestamptz)) a(code, name, name_ar, x, y, hd, posted)
 WHERE l.ordinal = 0 AND NOT EXISTS (SELECT 1 FROM venue_anchors WHERE event_id = :ev);

-- ── Seating: the gala dinner, ten tables of eight, half of them seated ─────
INSERT INTO seating_rooms (event_id, name, kind, stated_capacity, plan_aspect)
SELECT :ev, 'Gala dinner — Ballroom', 'tables', 80, 1.5
WHERE NOT EXISTS (SELECT 1 FROM seating_rooms WHERE event_id = :ev);

INSERT INTO seating_groups (event_id, room_id, kind, label, seat_count, attendee_type_id, geometry, sort_order)
SELECT :ev, r.id, 'table', 'Table ' || n, 8,
       CASE WHEN n = 1 THEN (SELECT id FROM event_attendee_types WHERE event_id = :ev AND name = 'Presenter' LIMIT 1) END,
       jsonb_build_object('x', 8 + ((n - 1) % 5) * 18, 'y', 18 + ((n - 1) / 5) * 40, 'w', 12, 'h', 18), n
  FROM seating_rooms r, generate_series(1, 10) n
 WHERE r.event_id = :ev AND NOT EXISTS (SELECT 1 FROM seating_groups WHERE event_id = :ev);

-- Slots and people numbered separately and paired by number: table 1 is the
-- presenters' table, everyone else fills the rest, nobody sits twice.
WITH slots AS (
  SELECT g.id AS gid, g.room_id, seat, (g.attendee_type_id IS NOT NULL) AS vip,
         row_number() OVER (PARTITION BY (g.attendee_type_id IS NOT NULL) ORDER BY g.sort_order, seat) AS k
    FROM seating_groups g, generate_series(1, 6) seat
   WHERE g.event_id = :ev AND (seat <= 2 OR g.sort_order <= 6)
), people AS (
  SELECT r.id, (r.attendee_type_id = (SELECT id FROM event_attendee_types WHERE event_id = :ev AND name = 'Presenter' LIMIT 1)) AS vip,
         row_number() OVER (PARTITION BY (r.attendee_type_id = (SELECT id FROM event_attendee_types WHERE event_id = :ev AND name = 'Presenter' LIMIT 1)) ORDER BY md5(r.id::text)) AS k
    FROM registrants r WHERE r.event_id = :ev AND r.status = 'confirmed' AND r.attendee_type_id IS NOT NULL
)
INSERT INTO seating_assignments (event_id, room_id, group_id, seat_no, registrant_id)
SELECT :ev, s.room_id, s.gid, s.seat, p.id
  FROM slots s JOIN people p ON p.vip = s.vip AND p.k = s.k
 WHERE NOT EXISTS (SELECT 1 FROM seating_assignments WHERE event_id = :ev);
