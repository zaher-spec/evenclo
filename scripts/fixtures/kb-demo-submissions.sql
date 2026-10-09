-- scripts/fixtures/kb-demo-submissions.sql
-- Part two of kb-demo-extras.sql: a review round on the demo event's
-- "Abstracts" call — a rubric, twelve abstracts, a panel of four and the first
-- reviews in. LOCAL DEMO DATABASE ONLY. Every block runs once.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/fixtures/kb-demo-submissions.sql

\set ev '(SELECT id FROM events WHERE slug = ''demo-cairo-medtech'')'
\set tn '(SELECT tenant_id FROM events WHERE slug = ''demo-cairo-medtech'')'
\set call '(SELECT id FROM submission_calls WHERE event_id = (SELECT id FROM events WHERE slug = ''demo-cairo-medtech'') AND name = ''Abstracts'')'

INSERT INTO rubrics (tenant_id, name, scale_min, scale_max, normalize_scores, decision_thresholds)
SELECT :tn, 'Abstract scoring', 1, 10, true, '{"accept_oral": 8, "accept_poster": 6.5, "reject_below": 5}'::jsonb
WHERE NOT EXISTS (SELECT 1 FROM rubrics WHERE tenant_id = :tn AND name = 'Abstract scoring');

INSERT INTO rubric_criteria (rubric_id, label, description, weight, is_required, sort_order)
SELECT r.id, c.label, c.d, c.w, true, c.o FROM rubrics r,
       (VALUES ('Originality', 'Is the question new, or new in this population?', 0.3, 0),
               ('Methods', 'Could another centre reproduce it from what is written?', 0.4, 1),
               ('Clinical relevance', 'Would it change practice in the region?', 0.3, 2)) c(label, d, w, o)
 WHERE r.tenant_id = :tn AND r.name = 'Abstract scoring'
   AND NOT EXISTS (SELECT 1 FROM rubric_criteria x WHERE x.rubric_id = r.id);

UPDATE submission_calls SET rubric_id = (SELECT id FROM rubrics WHERE tenant_id = :tn AND name = 'Abstract scoring')
 WHERE id = :call AND rubric_id IS NULL;

INSERT INTO submitters (tenant_id, email, full_name, affiliation, country, email_verified_at)
SELECT :tn, s.e, s.n, s.a, 'Egypt', now() - interval '20 days'
  FROM (VALUES ('nour.selim@example.com', 'Dr Nour Selim', 'Ain Shams University Hospitals'),
               ('omar.halim.md@example.com', 'Dr Omar Halim', 'Alexandria Heart Centre'),
               ('salma.radwan@example.com', 'Dr Salma Radwan', 'Mansoura Cardiology Institute'),
               ('tarek.bakr@example.com', 'Dr Tarek Bakr', 'Assiut University Heart Hospital')) s(e, n, a)
 WHERE NOT EXISTS (SELECT 1 FROM submitters WHERE tenant_id = :tn AND email = s.e);

INSERT INTO submissions (call_id, track_id, event_id, tenant_id, submitting_author_id, reference_code, title, title_normalized,
                         form_data, status, submitted_at, deident_status, created_at)
SELECT :call,
       (SELECT id FROM submission_tracks WHERE call_id = :call ORDER BY name OFFSET (x.n % 4) LIMIT 1),
       :ev, :tn,
       (SELECT id FROM submitters WHERE tenant_id = :tn ORDER BY email OFFSET (x.n % 4) LIMIT 1),
       'ABS-' || lpad(x.n::text, 3, '0'), x.t, lower(x.t),
       jsonb_build_object('background', 'Background for a fictional demo abstract.', 'methods', 'Single-centre retrospective cohort.',
                          'results', 'Results withheld in this demo.', 'conclusions', 'Conclusions for a fictional demo abstract.'),
       CASE WHEN x.n <= 9 THEN 'under_review' ELSE 'submitted' END,
       now() - make_interval(days => x.n),
       CASE WHEN x.n = 4 THEN 'flagged' ELSE 'cleared' END,
       now() - make_interval(days => x.n + 2)
  FROM (VALUES (1, 'Same-day discharge after radial PCI in a tertiary Egyptian centre'),
               (2, 'Door-to-balloon time before and after a regional STEMI network'),
               (3, 'Strain imaging to predict cardiotoxicity in breast cancer survivors'),
               (4, 'Outcomes of TAVI in patients under seventy: a two-year follow-up'),
               (5, 'Nurse-led titration clinics in heart failure with reduced ejection fraction'),
               (6, 'Point-of-care ultrasound by residents in the emergency department'),
               (7, 'Rheumatic mitral stenosis in pregnancy: balloon valvotomy outcomes'),
               (8, 'Remote monitoring after ICD implantation: adherence in the first year'),
               (9, 'Contrast-induced nephropathy after primary PCI in diabetic patients'),
               (10, 'Cardiac rehabilitation uptake after myocardial infarction'),
               (11, 'Left atrial appendage closure in patients unable to take anticoagulants'),
               (12, 'Lipoprotein screening in young patients with premature coronary disease')) x(n, t)
 WHERE NOT EXISTS (SELECT 1 FROM submissions WHERE call_id = :call);

INSERT INTO submission_authors (submission_id, order_index, full_name, email, affiliation, city, country, is_presenting, is_corresponding, is_submitter)
SELECT s.id, 0, m.full_name, m.email, m.affiliation, 'Cairo', 'Egypt', true, true, true
  FROM submissions s JOIN submitters m ON m.id = s.submitting_author_id
 WHERE s.call_id = :call AND NOT EXISTS (SELECT 1 FROM submission_authors a WHERE a.submission_id = s.id);

INSERT INTO reviewers (tenant_id, event_id, email, full_name, affiliation, country, expertise_tags, max_load, status, invited_at, last_seen_at)
SELECT :tn, :ev, r.e, r.n, r.a, 'Egypt', r.tags::text[], 8, 'active', now() - interval '12 days', now() - r.seen
  FROM (VALUES ('prof.hesham@example.com', 'Prof Hesham Wahba', 'Kasr Al Ainy', '{Interventional,Imaging}', interval '3 hours'),
               ('dr.rana@example.com', 'Dr Rana Shafik', 'Ain Shams University Hospitals', '{"Heart failure","Allied health"}', interval '1 day'),
               ('prof.adel@example.com', 'Prof Adel Naguib', 'Alexandria University', '{Interventional,"Heart failure"}', interval '5 days'),
               ('dr.mai@example.com', 'Dr Mai Kamel', 'Mansoura University', '{Imaging,"Allied health"}', interval '2 hours')) r(e, n, a, tags, seen)
 WHERE NOT EXISTS (SELECT 1 FROM reviewers WHERE event_id = :ev);

INSERT INTO review_assignments (submission_id, reviewer_id, round, status, assigned_at, due_at, responded_at)
SELECT s.id, rv.id, 1,
       CASE WHEN s.reference_code < 'ABS-007' THEN 'completed' ELSE 'assigned' END,
       now() - interval '10 days', now() + interval '4 days',
       CASE WHEN s.reference_code < 'ABS-007' THEN now() - interval '2 days' END
  FROM submissions s
  JOIN LATERAL (SELECT id FROM reviewers WHERE event_id = :ev ORDER BY md5(id::text || s.id::text) LIMIT 2) rv ON true
 WHERE s.call_id = :call AND s.status = 'under_review'
   AND NOT EXISTS (SELECT 1 FROM review_assignments a WHERE a.submission_id = s.id);

-- Scores are a stable pseudo-random 4..9 per criterion, so a re-seed reads the same.
INSERT INTO reviews (assignment_id, scores, weighted_total, recommendation, comments_to_author, confidence, submitted_at)
SELECT a.id, sc.scores, sc.total,
       CASE WHEN sc.total >= 8 THEN 'accept_oral' WHEN sc.total >= 6.5 THEN 'accept_poster'
            WHEN sc.total >= 5 THEN 'revise' ELSE 'reject' END,
       'Clear question and a sensible design. State the follow-up period in the abstract.', 4, a.responded_at
  FROM review_assignments a
  JOIN LATERAL (
    SELECT jsonb_object_agg(c.id, 4 + (abs(hashtext(a.id::text || c.id::text)) % 6)) AS scores,
           round(sum(c.weight * (4 + (abs(hashtext(a.id::text || c.id::text)) % 6)))::numeric, 2) AS total
      FROM rubric_criteria c
     WHERE c.rubric_id = (SELECT rubric_id FROM submission_calls WHERE id = :call)) sc ON true
 WHERE a.status = 'completed' AND NOT EXISTS (SELECT 1 FROM reviews r WHERE r.assignment_id = a.id);
