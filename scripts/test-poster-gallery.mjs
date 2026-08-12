// test-poster-gallery.mjs — who may see a poster, and the rendering.
//
//   node scripts/test-poster-gallery.mjs
//
// No database. It also walks routes/posters.js the way test-review-fence walks
// review.js, because the expensive failure in this category is a gallery that
// filters in the template and is backed by an unfenced query.

import assert from 'node:assert';
import fs from 'node:fs';
import { posterVisible, esc, byLine, affiliationLine, galleryHead, galleryCard, galleryFoot }
  from '../poster-gallery.js';

const base = {
  gallery_on: true, decision: 'accept', notified_at: '2026-08-01T00:00:00Z',
  withdrawn_at: null, file_id: 'f1', audience: 'public',
};

// ── THE RULE ───────────────────────────────────────────────────────────
{
  assert.equal(posterVisible(base), true, 'accepted + notified + gallery on + public');

  // The one people forget. Publishing an acceptance the author has not been
  // told about puts their work in a public gallery before they know it got in.
  assert.equal(posterVisible({ ...base, notified_at: null }), false,
    'never publish before the author has been notified');

  assert.equal(posterVisible({ ...base, decision: 'reject' }), false);
  assert.equal(posterVisible({ ...base, decision: 'revise' }), false,
    'revise is not terminal and is certainly not published');
  assert.equal(posterVisible({ ...base, decision: null }), false, 'undecided is not published');
  assert.equal(posterVisible({ ...base, gallery_on: false }), false, 'the committee has not opened the hall');
  assert.equal(posterVisible({ ...base, withdrawn_at: '2026-08-02' }), false, 'a withdrawn poster comes down');
  assert.equal(posterVisible({ ...base, file_id: null }), false, 'no file, no card');
  assert.equal(posterVisible(null), false);

  // Audience. 'attendees' is the default because an unpublished abstract is
  // often embargoed until the congress.
  const gated = { ...base, audience: 'attendees' };
  assert.equal(posterVisible(gated, { viewerIsAttendee: true }), true);
  assert.equal(posterVisible(gated, { viewerIsAttendee: false }), false,
    'an attendees-only hall is not open to the street');
  assert.equal(posterVisible(gated), false, 'defaults to not-an-attendee');
  assert.equal(posterVisible(base, { viewerIsAttendee: false }), true,
    'a public hall does not need a badge');
}

// ── THE QUERY MATCHES THE RULE ─────────────────────────────────────────
// The rule above is only worth anything if the SQL enforces the same thing.
{
  const src = fs.readFileSync('routes/posters.js', 'utf8');
  const bare = src.replace(/\/\/[^\n]*/g, '');

  for (const clause of [
    /kind = 'poster'/,                       // consent + ethics live in this table
    /poster_gallery = true/,
    /s\.decision = 'accept'/,
    /withdrawn_at IS NULL/,
    /d\.notified_at IS NOT NULL/,
    /poster_gallery_audience = 'public'/,
  ]) {
    assert.match(bare, clause, `the published-poster query lost: ${clause}`);
  }

  // Every read of submission_files here must be the fenced one. A query that
  // selected by submission instead of by kind would serve consent forms.
  const fileQueries = [...bare.matchAll(/FROM submission_files[\s\S]{0,600}?`/g)].map(m => m[0]);
  assert.ok(fileQueries.length >= 1, 'the sweep found no submission_files query');
  for (const q of fileQueries) {
    assert.match(q, /kind = 'poster'/, `a submission_files query with no kind filter:\n${q}`);
  }

  // The filename rule, same as the reviewer's file route.
  assert.ok(!/original_filename/.test(bare),
    'the poster stream must use display_filename — a real filename leaks the author');

  // Multi-round decisions must not duplicate a poster or let an old round's
  // notification satisfy the check.
  assert.match(bare, /ORDER BY round DESC LIMIT 1/,
    'the decision join must take the newest round');
}

// ── ESCAPING ───────────────────────────────────────────────────────────
// Titles and author names are author-supplied and land in HTML.
{
  assert.equal(esc(`<script>alert('x')&"`), '&lt;script&gt;alert(&#39;x&#39;)&amp;&quot;');
  assert.equal(esc(null), '');

  const card = galleryCard({
    title: '<img src=x onerror=alert(1)>', category: 'Cardio & "EP"',
    mime: 'application/pdf', href: '/api/posters/1/file',
    authors: [{ full_name: 'Ali "Q" <b>', affiliation: 'Kasr <Al-Ainy>', order_index: 0 }],
  });
  assert.ok(!card.includes('<img src=x'), 'a title cannot inject markup');
  assert.ok(!card.includes('<b>'), 'an author name cannot inject markup');
  assert.ok(card.includes('&lt;img src=x'), 'it is escaped, not dropped');
  // The search index attribute is escaped too — it is inside an HTML attribute.
  assert.ok(!/data-s="[^"]*"[^>]*onerror/.test(card));

  // A PDF gets a placeholder, not a broken <img>.
  assert.ok(card.includes('class="pdf"'));
  const img = galleryCard({ title: 'T', mime: 'image/png', href: '/x', authors: [] });
  assert.ok(img.includes('<img loading="lazy"'), 'images are lazy-loaded — a hall is thousands of them');
}

// ── BY-LINE ────────────────────────────────────────────────────────────
{
  const authors = [
    { full_name: 'Mona Fahmy', order_index: 1, is_presenting: false },
    { full_name: 'Ahmed Saleh', order_index: 2, is_presenting: true },
    { full_name: 'R. Iskander', order_index: 0, is_presenting: false },
  ];
  // The presenter leads: in a poster hall, the presenter is who you look for.
  assert.equal(byLine(authors), 'Ahmed Saleh, R. Iskander and Mona Fahmy');
  assert.equal(byLine([{ full_name: 'Solo', order_index: 0 }]), 'Solo');
  assert.equal(byLine([]), '');

  assert.equal(
    affiliationLine([
      { affiliation: 'Kasr Al-Ainy', city: 'Cairo' },
      { affiliation: 'Kasr Al-Ainy', city: 'Cairo' },
      { affiliation: 'Ain Shams', city: 'Cairo' },
    ]),
    'Kasr Al-Ainy, Cairo · Ain Shams, Cairo',
    'affiliations are deduplicated');
}

// ── THE PAGE ───────────────────────────────────────────────────────────
{
  const head = galleryHead({ event: { title: 'CardioAlex', default_lang: 'ar' }, call: { title: 'Posters' }, count: 2 });
  assert.match(head, /dir="rtl"/, 'Arabic events render RTL');
  assert.match(head, /<html lang="ar"/);
  assert.match(head, /2 posters/);
  assert.match(galleryHead({ event: {}, call: {}, count: 1 }), /1 poster\b/, 'singular, not "1 posters"');

  assert.match(galleryFoot({ count: 0 }), /No posters have been published yet/);
  assert.ok(!galleryFoot({ count: 3 }).includes('No posters'), 'the empty state is not shown when there are posters');
  // head + cards + foot must be a closed document.
  const doc = galleryHead({ event: {}, call: {}, count: 1 })
    + galleryCard({ title: 'T', mime: 'image/png', href: '/x', authors: [] })
    + galleryFoot({ count: 1 });
  assert.ok(doc.includes('</body></html>'));
  assert.equal((doc.match(/<main/g) || []).length, (doc.match(/<\/main>/g) || []).length);
}

console.log('poster-gallery: OK');
