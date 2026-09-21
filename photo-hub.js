// photo-hub.js — the rules of the attendee photo wall, as pure functions.
//
// No pool, no DOM, no imports — the same split matchmaking.js, leaderboard.js
// and group-registration.js use, so scripts/test-photo-hub.mjs asserts the whole
// thing with no database, no GCS and no API key.
//
// What lives here is every rule that more than one place needs to agree about:
// who may post, what a new post's status is, and how long a caption may be. A
// rule stated twice is a rule that is about to disagree with itself.

// Every state a post can be in, in the order it moves through them.
//
// 'uploading' is the row that exists before the bytes do — routes/photo-hub.js
// inserts it when it signs the upload URL, so confirm can be a lookup on the row
// rather than a check on a client-supplied path. It is never visible to anybody,
// including its author: there is nothing to see yet.
export const STATUSES = ['uploading', 'pending', 'visible', 'hidden'];

// What the wall shows. The default argument of the feed query, the way
// routes/live.js#loadQuestions defaults to QA_PUBLIC — so a caller has to ask
// for the wider list on purpose, and the narrow one is what you get by forgetting.
export const PUBLIC_STATUSES = ['visible'];

// A caption is a sentence under a photograph, not a post. The comment cap is
// larger because a reply thread is where the actual talking happens.
export const MAX_CAPTION = 300;
export const MAX_COMMENT = 500;

// What may be uploaded, and the extension the object gets.
//
// image/svg+xml is DELIBERATELY absent even though image-upload.js allows it:
// SVG is scriptable, it is served from a world-readable bucket, and this is the
// one upload path in the product fed by attendees rather than by staff.
export const PHOTO_MIME = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
};
export const VIDEO_MIME = {
  'video/mp4': '.mp4',
  'video/quicktime': '.mov',   // what an iPhone records, until it is told otherwise
};

// A phone photo after captureRef at quality 0.8 is well under 2MB; the headroom
// is for a 48-megapixel sensor with the overlay flattened in.
export const MAX_PHOTO_BYTES = 8 * 1024 * 1024;
// 30 seconds of 720p at ~3 Mbit is about 11MB. The headroom is for a handset
// that ignores the bitrate hint.
//
// ponytail: this byte cap is the only DURATION limit the server has. Reading a
// video's real length needs ffmpeg, which this repo has no room for (no queue,
// no image/video processing anywhere, and an npm audit gate that makes a heavy
// dependency expensive). The 30s cap is enforced in the camera via
// recordAsync({maxDuration}). If someone later uploads a long, tiny video, the
// fix is ffprobe in a job — not a bigger number here.
export const MAX_VIDEO_BYTES = 40 * 1024 * 1024;

export function mimeFor(kind) {
  return kind === 'video' ? VIDEO_MIME : PHOTO_MIME;
}

export function maxBytesFor(kind) {
  return kind === 'video' ? MAX_VIDEO_BYTES : MAX_PHOTO_BYTES;
}

// The extension for a declared type, or null if we do not accept it.
export function extFor(kind, mime) {
  return mimeFor(kind)[String(mime || '').toLowerCase()] || null;
}

/**
 * May this person post?
 *
 * `allowlist` is events.photo_hub_allowlist; `access` is
 * registrants.photo_hub_access (null | 'blocked' | 'allowed').
 *
 * 'blocked' BEATS 'allowed', in both modes. That precedence is the whole reason
 * this is a function rather than an expression at the call site: an organizer
 * who blocks someone and later turns the allow-list on has not un-blocked them,
 * and a reader of either branch alone would not know which way it goes.
 *
 * NOTE this answers "may they post NEXT", and nothing more. It does not — and
 * must not — be the only place blocking is enforced: a blocked person's existing
 * posts have to leave the wall too, and that is a query rule living in
 * routes/photo-hub.js#VISIBLE. Blocking someone and leaving their twelve
 * photographs up is not blocking them.
 */
export function canPost(allowlist, access) {
  if (access === 'blocked') return false;
  if (allowlist) return access === 'allowed';
  return true;
}

// Why they cannot, in words an attendee reads. Null when they can — so the
// caller's shape is { can_post, reason } and there is no third state.
export function postBlockReason(allowlist, access) {
  if (access === 'blocked') return 'The organizer has turned off posting for your account.';
  if (allowlist && access !== 'allowed') return 'Only selected people can post at this event.';
  return null;
}

// Where a new post lands. `review` is events.photo_hub_review.
export function initialStatus(review) {
  return review ? 'pending' : 'visible';
}

// Collapse whitespace and cap, the shape routes/live.js#cleanBody uses.
//
// Sliced by CODE POINT rather than by .length: an emoji is two UTF-16 units and
// cutting between them leaves a broken character, which on a wall full of emoji
// is not a rare case. (Unlike submission-model.js this does not need
// Intl.Segmenter — nothing here is COUNTED for the author, it is only trimmed,
// so splitting a grapheme cluster at the very end is cosmetic rather than a
// number that disagrees with what a committee printed in its rules.)
export function cleanCaption(s, max = MAX_CAPTION) {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return [...t].slice(0, max).join('');
}
