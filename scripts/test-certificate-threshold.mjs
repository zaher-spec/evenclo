// The certificate attendance minimum (ROADMAP item 8, migration 143): how
// routes/certificates.js#measuredMinutes turns session scans into minutes.
// No database.
import assert from 'node:assert/strict';
import { measuredMinutes } from '../routes/certificates.js';

const S = { starts_at: '2026-12-10T09:00:00Z', ends_at: '2026-12-10T10:00:00Z' };
const t = (hm) => `2026-12-10T${hm}:00Z`;

// In and out inside the session: the time between the scans.
assert.equal(measuredMinutes([{ ...S, checked_in_at: t('09:10'), checked_out_at: t('09:50') }]), 40);
// Early arrival and late exit are clipped to the session's own times.
assert.equal(measuredMinutes([{ ...S, checked_in_at: t('08:30'), checked_out_at: t('10:45') }]), 60);
// No check-out scan, no credit.
assert.equal(measuredMinutes([{ ...S, checked_in_at: t('09:00'), checked_out_at: null }]), 0);
// Out before in (a bad clock) counts nothing rather than negative.
assert.equal(measuredMinutes([{ ...S, checked_in_at: t('09:40'), checked_out_at: t('09:20') }]), 0);
// Sessions add up; one with no schedule uses the scans as they are.
assert.equal(measuredMinutes([
  { ...S, checked_in_at: t('09:00'), checked_out_at: t('09:30') },
  { starts_at: null, ends_at: null, checked_in_at: t('11:00'), checked_out_at: t('11:45') },
]), 75);
assert.equal(measuredMinutes([]), 0);
console.log('ok — certificate minutes: 6 checks');
