// career-report.js
// The career fair's outcome report: how many came, applied, were interviewed,
// were offered a job and accepted one — overall, per employer, and split by the
// dimensions a donor-funded fair is asked to report on (gender, governorate,
// university, career level, age).
//
// Pure: routes/career-report.js loads rows and hands them here, and
// scripts/test-career-report.mjs asserts the arithmetic with no database —
// these numbers go into a report to the ILO or a youth-employment fund, and
// every one has to be reproducible by hand.
//
// Two rules worth knowing:
//   - A valid national ID beats the self-reported answer for sex, governorate
//     and age. The ID is the document; a dropdown is a click.
//   - The funnel is CUMULATIVE per person: someone with an accepted offer was
//     also offered and interviewed, even if the booth skipped a stage. Counting
//     stages literally would report more offers than interviews.

import { parseNationalId, GOVERNORATES } from './national-id.js';

export const STAGES = ['registered', 'attended', 'applied', 'interviewed', 'offered', 'hired'];
export const DIMENSIONS = ['gender', 'governorate', 'university', 'career_level', 'age_band'];
export const UNKNOWN = '(not given)';

// What each lead stage proves about a candidate (leads.stage, migration 094).
const STAGE_RANK = { shortlisted: 0, interviewed: 1, offer_made: 2, offer_accepted: 3, rejected: 0 };

export function ageBand(birthDate, on) {
  if (!birthDate || !on) return null;
  const b = new Date(birthDate), d = new Date(on);
  if (isNaN(b) || isNaN(d)) return null;
  let age = d.getUTCFullYear() - b.getUTCFullYear();
  if (d.getUTCMonth() < b.getUTCMonth() || (d.getUTCMonth() === b.getUTCMonth() && d.getUTCDate() < b.getUTCDate())) age--;
  if (age < 20) return 'Under 20';
  if (age < 25) return '20–24';
  if (age < 30) return '25–29';
  if (age < 35) return '30–34';
  return '35+';
}

// answers: { profile_key: value }. `on` is the date ages are taken at (the
// event's start), so a report re-run next year says the same thing.
export function profileOf(answers, on) {
  const a = answers || {};
  const id = a.national_id ? parseNationalId(a.national_id, on ? new Date(on) : new Date()) : { ok: false };
  const gov = id.ok ? id.governorate : a.governorate;
  return {
    gender: (id.ok ? id.sex : a.gender) || null,
    governorate: gov ? (GOVERNORATES[gov] ? GOVERNORATES[gov].en : gov) : null,
    university: a.university ? String(a.university).trim() : null,
    career_level: a.career_level || null,
    age_band: id.ok ? ageBand(id.birth_date, on) : null,
  };
}

// One person's furthest point, as a set of reached stages.
// facts: { attended, applied, met (a confirmed meeting with an employer),
//          best_stage (highest leads.stage across all their leads) }
export function reached(facts) {
  const f = facts || {};
  const rank = STAGE_RANK[f.best_stage] ?? -1;
  const hired = rank >= 3;
  const offered = hired || rank >= 2;
  const interviewed = offered || rank >= 1 || !!f.met;
  return {
    registered: true,
    attended: !!f.attended || interviewed,
    applied: !!f.applied,
    interviewed, offered, hired,
  };
}

const zero = () => Object.fromEntries(STAGES.map(s => [s, 0]));

export function totals(people) {
  const t = zero();
  for (const p of people) for (const s of STAGES) if (p.reached[s]) t[s]++;
  return t;
}

// [{ value, registered, attended, ... }], biggest group first, "(not given)"
// last — it is a data-quality line, not a group.
export function split(people, dim) {
  const by = new Map();
  for (const p of people) {
    const v = p.profile[dim] || UNKNOWN;
    if (!by.has(v)) by.set(v, { value: v, ...zero() });
    const row = by.get(v);
    for (const s of STAGES) if (p.reached[s]) row[s]++;
  }
  return [...by.values()].sort((x, y) =>
    (x.value === UNKNOWN) - (y.value === UNKNOWN) || y.registered - x.registered || String(x.value).localeCompare(String(y.value)));
}

// people: [{ answers, facts }] -> the whole report body except employers.
export function buildReport(rows, on) {
  const people = rows.map(r => ({ profile: profileOf(r.answers, on), reached: reached(r.facts) }));
  return {
    totals: totals(people),
    splits: Object.fromEntries(DIMENSIONS.map(d => [d, split(people, d)])),
  };
}

// Share of one stage over another, as a percentage with one decimal, or null
// when there is nothing to divide by — never 0, which reads as "nobody".
export function rate(n, d) {
  return d ? Math.round((n / d) * 1000) / 10 : null;
}
