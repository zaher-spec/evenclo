// scripts/test-audience.mjs: audience.js, no database.
// The builder's SQL is exercised against Postgres by test-segments.mjs; this
// holds the pure rules: sanitizing, numbering, segment recursion, contacts.
import assert from 'node:assert/strict';
import { sanitizeAudience, sanitizeRules, audienceWhere, parseContacts } from '../audience.js';

const U1 = '11111111-1111-4111-8111-111111111111';
const U2 = '22222222-2222-4222-8222-222222222222';
const U3 = '33333333-3333-4333-8333-333333333333';

// legacy email keys fold into the current ones; junk is dropped
assert.deepEqual(sanitizeAudience({ status: 'confirmed', type: U1, bogus: 1 }),
  { statuses: ['confirmed'], attendee_type_ids: [U1] });
assert.deepEqual(sanitizeAudience({ statuses: ['nope'], attendee_type_ids: ['x'] }), {});
// an explicit empty hand-picked list survives: nobody, not everyone
assert.deepEqual(sanitizeAudience({ registrant_ids: [] }), { registrant_ids: [] });
assert.equal(audienceWhere({ registrant_ids: [] }).where.includes('r.id = ANY'), true);
// answer filters need a uuid and at least one value
assert.deepEqual(sanitizeAudience({ answers: [{ field_id: U1, values: [] }, { field_id: 'x', values: ['a'] }] }), {});
// segment rules never carry send-only keys
assert.deepEqual(sanitizeRules({ only_unanswered: true, registrant_ids: [U1], segment_ids: [U2], statuses: ['confirmed'] }),
  { statuses: ['confirmed'] });

// empty audience is everyone (the caller's event scope still applies)
assert.equal(audienceWhere({}).where, 'true');
assert.equal(audienceWhere({}, 2, { excludeCancelled: true }).where, `r.status <> 'cancelled'`);

// placeholders numbered from startIdx, params in the same order
{
  const w = audienceWhere({ statuses: ['confirmed'], answers: [{ field_id: U1, values: ['Veg'] }] }, 3);
  assert.deepEqual(w.params, [['confirmed'], U1, ['Veg']]);
  assert.match(w.where, /\$3::text\[\]/);
  assert.match(w.where, /\$4::uuid/);
  assert.match(w.where, /\$5::text\[\]/);
  assert.equal(w.nextIdx, 6);
}
// only_unanswered needs the send's survey
assert.equal(audienceWhere({ only_unanswered: true }).where, 'true');
assert.match(audienceWhere({ only_unanswered: true }, 2, { surveyId: U1 }).where, /survey_responses/);

// segments: unknown segment matches nobody
assert.equal(audienceWhere({ segment_ids: [U1] }, 2, { segments: new Map() }).where, '(false)');
// a rule-less segment is hand-picked only
{
  const segs = new Map([[U1, { id: U1, parent_id: null, rules: {} }]]);
  const w = audienceWhere({ segment_ids: [U1] }, 2, { segments: segs });
  assert.match(w.where, /OR false\)\)/);
}
// sub-segment includes its parent's clause; a cycle stops at the depth cap
{
  const segs = new Map([
    [U1, { id: U1, parent_id: null, rules: { answers: [{ field_id: U3, values: ['A'] }] } }],
    [U2, { id: U2, parent_id: U1, rules: { survey_answers: [{ question_id: U3, values: ['Yes'] }] } }],
  ]);
  const w = audienceWhere({ segment_ids: [U2] }, 2, { segments: segs });
  assert.match(w.where, /survey_answers/);
  assert.match(w.where, /registration_responses/);
  assert.ok(w.params.includes(U1) && w.params.includes(U2));
  const loop = new Map([[U1, { id: U1, parent_id: U2, rules: { statuses: ['confirmed'] } }],
                        [U2, { id: U2, parent_id: U1, rules: { statuses: ['confirmed'] } }]]);
  assert.ok(audienceWhere({ segment_ids: [U1] }, 2, { segments: loop }).where.includes('false'));
}
// placeholder count matches params, always
for (const aud of [{ segment_ids: [U2], statuses: ['confirmed'] }, { answers: [{ field_id: U1, values: ['a', 'b'] }], registrant_ids: [U3] }]) {
  const segs = new Map([[U1, { id: U1, parent_id: null, rules: { checked_in: '1' } }], [U2, { id: U2, parent_id: U1, rules: { attendee_type_ids: [U3] } }]]);
  const w = audienceWhere(aud, 2, { segments: segs });
  const max = Math.max(...[...w.where.matchAll(/\$(\d+)/g)].map(m => +m[1]));
  assert.equal(max, 1 + w.params.length, JSON.stringify(aud));
}

// contacts from a pasted CSV
{
  const c = parseContacts('name,email,phone\nA,Sara@Example.com,+20 100 123 4567\nB,b@x.io,01001234567\n,,12');
  assert.deepEqual(c.emails, ['sara@example.com', 'b@x.io']);
  assert.deepEqual(c.phones, ['201001234567', '01001234567']);
}
console.log('test-audience: ok');
