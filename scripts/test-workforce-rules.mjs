// scripts/test-workforce-rules.mjs — workforce-rules.js, no database.
import assert from 'node:assert/strict';
import { checkAssignment, coverage, breaksNeeded, paidMinutes, mergeRules, rowToMember, mergeMember, normalisePhone, venueDay, applyChecklist, entriesSummary, liveState, distanceM, gradeQuiz, payrollLines } from '../workforce-rules.js';

const TZ = 'Asia/Riyadh'; // UTC+3, no DST
const at = (d, h, m = 0) => new Date(Date.UTC(2026, 11, d, h - 3, m)).toISOString(); // venue clock
const sh = (d, h0, h1, extra = {}) => ({ starts_at: at(d, h0), ends_at: at(d, h1), headcount: 2, ...extra });
const codes = (r) => [...r.blocks, ...r.warnings].map((x) => x.code).sort();
let n = 0; const t = (name, fn) => { fn(); n++; };

t('breaks', () => {
  assert.equal(breaksNeeded(sh(1, 9, 14)), 0);           // exactly 5 h
  assert.equal(breaksNeeded(sh(1, 9, 17)), 1);           // 8 h -> one break
  assert.equal(breaksNeeded(sh(1, 8, 19)), 2);           // 11 h -> two
  assert.equal(paidMinutes(sh(1, 9, 17)), 450);
});

t('clean assignment passes', () => {
  const r = checkAssignment({ shift: sh(1, 9, 17), tz: TZ });
  assert.deepEqual(codes(r), []);
});

t('full, overlap, gender, do-not-rehire block', () => {
  const r = checkAssignment({ shift: sh(1, 9, 17), filled: 2, others: [sh(1, 16, 20)],
    member: { gender: 'male', do_not_rehire: true }, role: { gender_rule: 'female' }, zone: { gender_rule: 'any' }, tz: TZ });
  assert.deepEqual(r.blocks.map((b) => b.code).sort(), ['do_not_rehire', 'full', 'gender', 'overlap']);
  const u = checkAssignment({ shift: sh(1, 9, 17), member: {}, zone: { gender_rule: 'male' }, tz: TZ });
  assert.deepEqual(u.blocks.map((b) => b.code), ['gender_unknown']);
});

t('skills warn, case-insensitive', () => {
  const r = checkAssignment({ shift: sh(1, 9, 12), member: { skills: ['Arabic'] }, role: { required_skills: ['arabic', 'First aid'] }, tz: TZ });
  assert.deepEqual(r.warnings.map((w) => w.msg), ['Missing skills: First aid']);
});

t('daily cap warns, presence over 12 h blocks', () => {
  const r = checkAssignment({ shift: sh(1, 14, 19), others: [sh(1, 8, 13)], tz: TZ }); // 5+5 = 10 paid
  assert.deepEqual(codes(r), ['daily']);
  const p = checkAssignment({ shift: sh(1, 17, 21), others: [sh(1, 7, 11)], tz: TZ }); // 7:00 -> 21:00 = 14 h
  assert.deepEqual(p.blocks.map((b) => b.code), ['presence']);
});

t('venue day, not UTC day', () => {
  // 01:00 venue time on the 2nd is 22:00 UTC on the 1st.
  assert.equal(venueDay(at(2, 1), TZ), '2026-12-02');
  const r = checkAssignment({ shift: sh(2, 1, 5), others: [sh(1, 9, 17)], tz: TZ });
  assert.deepEqual(codes(r), []);
});

t('Ramadan lowers the caps', () => {
  const rules = { ramadan_start: '2026-12-01', ramadan_end: '2026-12-30' };
  const r = checkAssignment({ shift: sh(1, 9, 16), rules, tz: TZ }); // 7 h -> one break -> 6.5 paid > 6
  assert.deepEqual(codes(r), ['daily']);
});

t('weekly cap and the seventh day', () => {
  const others = [1, 2, 3, 4, 5, 6].map((d) => sh(d, 9, 17)); // 6 x 7.5 = 45
  const r = checkAssignment({ shift: sh(7, 9, 17), others, tz: TZ }); // 52.5 h in 7 days, 7 days in a row
  assert.deepEqual(codes(r), ['rest', 'weekly']);
  const gap = checkAssignment({ shift: sh(9, 9, 17), others, tz: TZ }); // day 7 and 8 off
  assert.deepEqual(codes(gap), []);
});

t('mergeRules drops junk', () => {
  const r = mergeRules({ max_daily_hours: '10', max_weekly_hours: -1, ramadan_start: 'soon', break_minutes: 'x' });
  assert.equal(r.max_daily_hours, 10); assert.equal(r.max_weekly_hours, 48);
  assert.equal(r.ramadan_start, null); assert.equal(r.break_minutes, 30);
});

t('coverage counts required and filled per venue hour', () => {
  const shifts = [{ id: 'a', zone_id: 'z', ...sh(1, 9, 11) }, { id: 'b', zone_id: 'z', ...sh(1, 10, 12, { headcount: 1 }) }];
  const assignments = [{ shift_id: 'a', status: 'assigned' }, { shift_id: 'a', status: 'released' }, { shift_id: 'b', status: 'confirmed' }];
  const c = coverage({ shifts, assignments, tz: TZ });
  assert.deepEqual(c.hours, ['2026-12-01 09', '2026-12-01 10', '2026-12-01 11']);
  assert.deepEqual(c.cells.z['2026-12-01 09'], { required: 2, filled: 1 });
  assert.deepEqual(c.cells.z['2026-12-01 10'], { required: 3, filled: 2 });
  assert.deepEqual(c.cells.z['2026-12-01 11'], { required: 1, filled: 1 });
});

t('CSV rows', () => {
  assert.equal(normalisePhone('00966 50-123 4567'), '+966501234567');
  assert.equal(normalisePhone('call me'), null);
  const { member } = rowToMember({ name: 'Sara Ali', phone: '+966 50 111 2222', gender: 'F', id_type: 'Iqama', id_number: '2 123 456 789', skills: 'Arabic; First aid;Arabic', nationality: 'eg' });
  assert.deepEqual(member, { full_name: 'Sara Ali', phone: '+966501112222', gender: 'female', id_type: 'iqama', id_number: '2123456789', skills: ['Arabic', 'First aid'], nationality: 'EG' });
  assert.match(rowToMember({ full_name: 'X', gender: 'other' }).error, /male or female/);
  assert.match(rowToMember({ phone: '1' }).error, /name/);
  assert.match(rowToMember({ full_name: 'X', id_number: '1', id_type: 'licence' }).error, /ID type/);
});

t('merge fills blanks, never overwrites', () => {
  const out = mergeMember({ full_name: 'Sara', email: 'a@x.co', skills: ['Arabic'], gender: null },
    { full_name: 'Sara A', email: 'b@x.co', gender: 'female', skills: ['Arabic', 'First aid'], id_number: '9' });
  assert.deepEqual(out, { gender: 'female', skills: ['Arabic', 'First aid'] });
});

t('only approved people go on shifts', () => {
  const v = (stage) => codes(checkAssignment({ shift: sh(1, 9, 13), member: { stage }, rules: {}, tz: TZ }));
  assert.deepEqual(v('applied'), ['stage']);
  assert.deepEqual(v('shortlisted'), ['stage']);
  assert.deepEqual(v('approved'), []);
  assert.deepEqual(v('onboarded'), []);
});

t('checklist moves approved to onboarded and back', () => {
  const T = '2026-11-21T10:00:00.000Z';
  let r = applyChecklist({}, { briefing: true, training: true, uniform: true }, 'approved', T);
  assert.equal(r.stage, 'approved');
  r = applyChecklist(r.checklist, { badge: true }, r.stage, '2026-11-22T00:00:00.000Z');
  assert.equal(r.stage, 'onboarded');
  assert.equal(r.checklist.briefing, T, 'a tick keeps its first time');
  r = applyChecklist(r.checklist, { uniform: false }, r.stage);
  assert.equal(r.stage, 'approved');
  assert.ok(!('uniform' in r.checklist));
  // An applicant ticking items is still an applicant.
  assert.equal(applyChecklist({}, { briefing: true, training: true, uniform: true, badge: true }, 'applied').stage, 'applied');
  assert.deepEqual(applyChecklist({}, { nonsense: true }, 'approved').checklist, {});
});

t('Ajeer: non-Saudis placed by an agency need a permit covering the shift', () => {
  const v = (member, rules = {}) => codes(checkAssignment({ shift: sh(2, 9, 13), member, rules, tz: TZ }));
  assert.deepEqual(v({ source: 'agency', nationality: 'EG' }), ['ajeer']);
  assert.deepEqual(v({ source: 'agency', nationality: 'EG', ajeer_expires_at: '2026-12-01' }), ['ajeer'], 'expired the day before');
  assert.deepEqual(v({ source: 'agency', nationality: 'EG', ajeer_expires_at: '2026-12-02' }), []);
  assert.deepEqual(v({ source: 'direct', nationality: 'EG' }), [], 'direct hires are not placed by anyone');
  assert.deepEqual(v({ source: 'contractor', nationality: 'SA' }), []);
  assert.deepEqual(v({ source: 'agency', nationality: 'EG' }, { ajeer_required: false }), []);
});

t('training gates the role', () => {
  const v = (passed) => codes(checkAssignment({ shift: sh(1, 9, 13), member: { passed_modules: passed }, role: { required_modules: ['m1', 'm2'] }, rules: {}, tz: TZ }));
  assert.deepEqual(v(['m1']), ['training']);
  assert.deepEqual(v(['m1', 'm2']), []);
});

t('clock entries: worked time net of breaks, open stretches run to now', () => {
  const e = [{ kind: 'in', at: at(1, 9) }, { kind: 'break_start', at: at(1, 13) }, { kind: 'break_end', at: at(1, 13, 30) }, { kind: 'out', at: at(1, 17) }];
  const s = entriesSummary(e, at(1, 20));
  assert.equal(s.worked_minutes, 450); assert.equal(s.break_minutes, 30); assert.equal(s.open, false);
  const o = entriesSummary(e.slice(0, 2), at(1, 13, 10));
  assert.equal(o.worked_minutes, 240); assert.ok(o.on_break);
});

t('live states', () => {
  const shift = sh(1, 9, 17), a = { status: 'confirmed' };
  const st = (entries, h, m = 0, extra = {}) => liveState({ shift, assignment: { ...a, ...extra }, entries, now: at(1, h, m), rules: {} }).state;
  assert.equal(st([], 9, 5), 'upcoming');
  assert.equal(st([], 9, 15), 'late');
  assert.equal(st([], 9, 45), 'missing');
  assert.equal(st([{ kind: 'in', at: at(1, 9) }], 12), 'on_shift');
  assert.equal(st([{ kind: 'in', at: at(1, 9) }], 14, 30), 'break_due');
  assert.equal(st([{ kind: 'in', at: at(1, 9) }, { kind: 'break_start', at: at(1, 13) }], 13, 10), 'on_break');
  assert.equal(st([{ kind: 'in', at: at(1, 9) }, { kind: 'break_start', at: at(1, 13) }, { kind: 'break_end', at: at(1, 13, 30) }], 17), 'on_shift');
  assert.equal(st([{ kind: 'in', at: at(1, 9) }, { kind: 'out', at: at(1, 17) }], 18), 'done');
  assert.equal(st([], 12, 0, { status: 'no_show' }), 'no_show');
});

t('distance and quiz', () => {
  assert.ok(Math.abs(distanceM(24.7136, 46.6753, 24.7136, 46.6853) - 1010) < 10);
  const quiz = [{ q: 'a', options: ['x', 'y'], answer: 1 }, { q: 'b', options: ['x', 'y'], answer: 0 }];
  assert.deepEqual(gradeQuiz(quiz, [1, 0], 80), { score: 100, passed: true });
  assert.deepEqual(gradeQuiz(quiz, [1, 1], 80), { score: 50, passed: false });
  assert.deepEqual(gradeQuiz(quiz, [], 80), { score: 0, passed: false });
});

t('payroll: overtime past the daily cap, volunteers unpaid', () => {
  const role = { rate_hourly: 50, rate_shift: 20, allowance_per_shift: 15 };
  const [p] = payrollLines([
    { event_staff_id: 'a', source: 'direct', day: '2026-12-01', worked_minutes: 300, role },
    { event_staff_id: 'a', source: 'direct', day: '2026-12-01', worked_minutes: 240, role },
    { event_staff_id: 'a', source: 'direct', day: '2026-12-02', worked_minutes: 120, role },
  ], {});
  assert.equal(p.regular_minutes, 600); assert.equal(p.overtime_minutes, 60);
  assert.equal(p.base_amount, 50 * 10 + 60); assert.equal(p.overtime_amount, 75); assert.equal(p.allowances, 45);
  assert.equal(p.total, 560 + 75 + 45);
  const [ram] = payrollLines([{ event_staff_id: 'b', source: 'direct', day: '2026-03-01', worked_minutes: 420, role }], { ramadan_start: '2026-02-18', ramadan_end: '2026-03-19' });
  assert.equal(ram.overtime_minutes, 60, 'Ramadan cap is 6 h');
  const [vol] = payrollLines([{ event_staff_id: 'c', source: 'volunteer', day: '2026-12-01', worked_minutes: 300, role }], {});
  assert.equal(vol.total, 0); assert.equal(vol.regular_minutes, 300);
});

console.log(`test-workforce-rules: ${n} passed`);
