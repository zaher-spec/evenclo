// test-photo-hub.mjs — who may post, who may be seen, and the upload's edges.
//
//   node scripts/test-photo-hub.mjs
//
// No database, no GCS, no API key. It also walks routes/photo-hub.js the way
// test-poster-gallery walks posters.js, because the expensive failure in this
// category is a wall that filters in the renderer and is backed by an unfenced
// query — and because the single most forgettable rule here is that blocking
// somebody has to take their EXISTING photographs down, not just stop the next
// one.

import assert from 'node:assert';
import fs from 'node:fs';
import {
  canPost, postBlockReason, initialStatus, cleanCaption, extFor,
  maxBytesFor, STATUSES, PUBLIC_STATUSES, MAX_CAPTION, PHOTO_MIME, VIDEO_MIME,
} from '../photo-hub.js';

// ── WHO MAY POST ───────────────────────────────────────────────────────
// The whole 2x3 grid. Six cases is not many and five of them are somebody's
// support ticket.
{
  // Open event: everybody except the blocked.
  assert.equal(canPost(false, null), true, 'the normal case: an open wall');
  assert.equal(canPost(false, 'allowed'), true, 'explicitly allowed on an open wall is still allowed');
  assert.equal(canPost(false, 'blocked'), false, 'blocked means blocked');

  // Allow-list event: nobody unless named.
  assert.equal(canPost(true, 'allowed'), true);
  assert.equal(canPost(true, null), false, 'an allow-list is not a suggestion');

  // THE PRECEDENCE. An organizer who blocked someone in March and switched the
  // allow-list on in April has not un-blocked them.
  assert.equal(canPost(true, 'blocked'), false, 'blocked beats allowed, in both modes');

  // Undefined is not 'allowed'. A registrant row loaded without the column
  // selected must fail closed on an allow-list event rather than open.
  assert.equal(canPost(true, undefined), false, 'a missing answer is not a yes');
  assert.equal(canPost(false, undefined), true);
}

// ── AND WHY NOT, IN WORDS ──────────────────────────────────────────────
// The reason must exist exactly when canPost is false, or the app shows a
// disabled button with no explanation (or an explanation with no disabled
// button, which is worse).
{
  for (const allowlist of [false, true]) {
    for (const access of [null, 'allowed', 'blocked', undefined]) {
      const ok = canPost(allowlist, access);
      const why = postBlockReason(allowlist, access);
      assert.equal(ok, why === null,
        `canPost and postBlockReason disagree for (${allowlist}, ${access})`);
    }
  }
  assert.match(postBlockReason(false, 'blocked'), /organizer/i);
  assert.match(postBlockReason(true, null), /selected people/i);
}

// ── WHERE A NEW POST LANDS ─────────────────────────────────────────────
{
  assert.equal(initialStatus(false), 'visible', 'post-hoc moderation is the normal case');
  assert.equal(initialStatus(true), 'pending', 'the queue holds it back from the wall');
  assert.ok(STATUSES.includes(initialStatus(true)) && STATUSES.includes(initialStatus(false)));

  // 'uploading' is never a state the wall shows — it is the row that exists
  // before the bytes do.
  assert.ok(!PUBLIC_STATUSES.includes('uploading'), 'an unfinished upload is not a post');
  assert.ok(!PUBLIC_STATUSES.includes('pending'), 'the queue is not the wall');
  assert.ok(!PUBLIC_STATUSES.includes('hidden'), 'hidden is hidden');
  assert.deepEqual(PUBLIC_STATUSES, ['visible']);
  for (const s of PUBLIC_STATUSES) assert.ok(STATUSES.includes(s), `${s} is not a real status`);
}

// ── CAPTIONS ───────────────────────────────────────────────────────────
{
  assert.equal(cleanCaption('  hello   world \n'), 'hello world', 'whitespace collapses');
  assert.equal(cleanCaption(null), '');
  assert.equal(cleanCaption(undefined), '');
  assert.equal(cleanCaption('x'.repeat(MAX_CAPTION + 50)).length, MAX_CAPTION, 'capped');

  // Cut by code point, not by UTF-16 unit. A wall is full of emoji and half an
  // emoji is a replacement glyph on somebody's photograph.
  const emoji = '👏'.repeat(20);
  const cut = cleanCaption(emoji, 5);
  assert.equal([...cut].length, 5, 'five emoji, not five half-emoji');
  assert.ok(!cut.includes('�'));
  // Arabic keeps its marks rather than being sliced mid-grapheme at the cap.
  assert.equal(cleanCaption('مرحبا بكم', 5), 'مرحبا');
}

// ── WHAT MAY BE UPLOADED ───────────────────────────────────────────────
{
  assert.equal(extFor('photo', 'image/jpeg'), '.jpg');
  assert.equal(extFor('photo', 'IMAGE/JPEG'), '.jpg', 'a mimetype is not case sensitive');
  assert.equal(extFor('video', 'video/mp4'), '.mp4');
  assert.equal(extFor('video', 'video/quicktime'), '.mov', 'an iPhone records .mov');

  // THE ONE THAT MATTERS. image-upload.js allows SVG; this path must not — it is
  // scriptable, it is served world-readable, and this is the only uploader in
  // the product fed by attendees rather than staff.
  assert.equal(extFor('photo', 'image/svg+xml'), null, 'SVG is never accepted from an attendee');
  assert.ok(!('image/svg+xml' in PHOTO_MIME));

  // The kinds do not bleed into each other.
  assert.equal(extFor('photo', 'video/mp4'), null, 'a video is not a photo');
  assert.equal(extFor('video', 'image/jpeg'), null, 'a photo is not a video');

  assert.equal(extFor('photo', 'application/pdf'), null);
  assert.equal(extFor('photo', ''), null);
  assert.equal(extFor('photo', null), null);

  assert.ok(maxBytesFor('video') > maxBytesFor('photo'), 'a clip is bigger than a still');
  for (const m of Object.keys(VIDEO_MIME)) assert.ok(!(m in PHOTO_MIME));
}

// ── THE FENCE ──────────────────────────────────────────────────────────
// The rules above are worth nothing if the SQL does not enforce the same thing.
{
  const src = fs.readFileSync('routes/photo-hub.js', 'utf8');
  const bare = src.replace(/\/\/[^\n]*/g, '');

  // EVERY READ GOES THROUGH THE ONE CONSTANT.
  //
  // The sweep is over template literals rather than over the text `FROM
  // photo_posts`, because a DELETE says FROM too and this is a question about
  // SELECTs. Any template literal that reads and is about this table must
  // interpolate ${VISIBLE} — a second hand-written FROM is how a fence stops
  // meaning anything.
  const literals = [...bare.matchAll(/`([^`]*)`/g)].map(m => m[1]);
  const reads = literals.filter(q => /^\s*SELECT/.test(q));
  assert.ok(reads.length >= 3, `the sweep found only ${reads.length} SELECTs — did the file move?`);
  for (const q of reads) {
    // The one read that is legitimately not about the wall: the registrant's own
    // photo_hub_access, asked for by id in the gate.
    if (/FROM registrants\b/.test(q) && !/photo_posts/.test(q)) continue;
    // Comments are their own table; they carry the block clause directly.
    if (/FROM photo_comments\b/.test(q)) {
      assert.match(q, /photo_hub_access IS DISTINCT FROM 'blocked'/,
        `a comment read with no block clause:\n${q}`);
      continue;
    }
    // THE ONE EXEMPTION, and it is a narrow one: the confirm step reads the
    // author's OWN half-finished upload. That row is status='uploading', which
    // VISIBLE excludes by design — it is not on the wall and never was — so
    // routing it through VISIBLE would find nothing. It is allowed to bypass
    // only while it is scoped to the asking registrant AND to that status, which
    // is what these two assertions pin. Anything wider is a fence hole.
    if (/status = 'uploading'/.test(q)) {
      assert.match(q, /registrant_id = \$2/, `an 'uploading' read not scoped to its author:\n${q}`);
      assert.match(q, /event_id = \$3/, `an 'uploading' read not scoped to the event:\n${q}`);
      continue;
    }
    assert.match(q, /\$\{VISIBLE\}/,
      `a SELECT that does not go through VISIBLE:\n${q}`);
  }

  // And the constant itself still says what it is for.
  const m = bare.match(/const VISIBLE = `([^`]*)`/);
  assert.ok(m, 'the VISIBLE constant is gone');
  const visible = m[1];

  // It filters on status...
  assert.match(visible, /p\.status = ANY\(\$2\)/,
    'VISIBLE lost its status filter — the wall would show the moderation queue');

  // ...and it takes a blocked person's EXISTING posts down. canPost() only ever
  // stops the next one; without this clause, blocking somebody leaves their
  // twelve photographs on the wall for an organizer to hide by hand.
  assert.match(visible, /r\.photo_hub_access IS DISTINCT FROM 'blocked'/,
    'VISIBLE lost the block clause — blocking someone would not remove their posts');

  // IS DISTINCT FROM, never <>: photo_hub_access is NULL for almost everybody,
  // and `<> 'blocked'` is NULL for them, which is not true, which empties the wall.
  assert.ok(!/photo_hub_access <> /.test(bare),
    "use IS DISTINCT FROM — `photo_hub_access <> 'blocked'` is NULL for everyone unflagged");

  // The event scope, on the same constant.
  assert.match(visible, /p\.event_id = \$1/, 'VISIBLE lost its event scope');

  // The attendee router never names a non-public status as a literal. Asking for
  // the wider list is the admin router's job.
  for (const s of ['hidden', 'pending']) {
    assert.ok(!new RegExp(`status\\s*=\\s*'${s}'`).test(bare),
      `the attendee router must not select on '${s}' — that is the moderator's list`);
  }

  // Posting is app-session-only. The ?t= link is the badge QR, which anybody at
  // a congress can photograph off a lanyard; it is a fine credential for reading
  // an agenda and a bad one for publishing under somebody's name.
  assert.match(bare, /readAttendeeToken/,
    'the router must pre-check the app session — attendeeViewer alone accepts the ?t= badge link');
  assert.match(bare, /router\.use\(/,
    'the gate belongs on router.use(), once, so a new endpoint cannot be added outside it');
}

console.log('photo-hub: OK');
