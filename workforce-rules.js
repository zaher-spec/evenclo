// workforce-rules.js
// The Workforce module's rules, once: labour limits on an assignment, the
// coverage grid, and the CSV row shape with its duplicate merge. Pure — no pool,
// no DOM — so the shift builder (workforce.html) shows the same verdict the
// server enforces (routes/workforce.js).
//
// Import-free: served to the browser and imported by the server.
//
// Every limit is an event setting (events.workforce_rules); DEFAULT_RULES is the
// KSA preset (Labor Law Arts. 98, 101, 104 as summarised in the build plan,
// still to be confirmed by Saudi counsel). Times are compared as instants;
// "a day" is the venue's calendar day.

export const DEFAULT_RULES = {
  max_daily_hours: 8,        // Art. 98, actual (paid) hours
  max_weekly_hours: 48,      // Art. 98, rolling 7 venue days
  ramadan_start: null,       // 'YYYY-MM-DD' venue date; the lower caps apply to every shift in range
  ramadan_end: null,
  ramadan_daily_hours: 6,
  ramadan_weekly_hours: 36,
  max_presence_hours: 12,    // Art. 101: first arrival to last departure in one day; a hard block
  break_after_hours: 5,      // Art. 101: no stretch longer than this without a break
  break_minutes: 30,         // Art. 102: breaks are not working time
  max_consecutive_days: 6,   // Art. 104: at least 24 hours' rest a week
  overtime_multiplier: 1.5,  // Art. 107: hourly wage plus 50%
  late_grace_minutes: 10,    // not clocked in this long after the start: late, and told so
  no_show_minutes: 30,       // still not in: a no-show, and the slot goes to standby
  ajeer_required: true,      // non-Saudis placed by an agency or contractor need a valid Ajeer permit
};

const NUM_KEYS = ['max_daily_hours', 'max_weekly_hours', 'ramadan_daily_hours', 'ramadan_weekly_hours',
  'max_presence_hours', 'break_after_hours', 'break_minutes', 'max_consecutive_days',
  'overtime_multiplier', 'late_grace_minutes', 'no_show_minutes'];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// The stored rules over the defaults, with anything malformed dropped.
export function mergeRules(stored) {
  const r = { ...DEFAULT_RULES };
  const s = stored && typeof stored === 'object' ? stored : {};
  for (const k of NUM_KEYS) {
    const v = Number(s[k]);
    if (s[k] != null && s[k] !== '' && Number.isFinite(v) && v > 0 && v <= 168) r[k] = v;
  }
  for (const k of ['ramadan_start', 'ramadan_end']) r[k] = DATE_RE.test(String(s[k] || '')) ? s[k] : null;
  if (s.ajeer_required === false || s.ajeer_required === 'false') r.ajeer_required = false;
  return r;
}

const ms = (v) => new Date(v).getTime();
const MIN = 60 * 1000;

// 'YYYY-MM-DD' on the venue's clock.
export function venueDay(at, tz) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(at));
}
const dayNum = (d) => Math.round(Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 86400000);

// Unpaid breaks a shift needs so no stretch runs past break_after_hours.
export function breaksNeeded(shift, rules) {
  const r = rules || DEFAULT_RULES;
  const dur = (ms(shift.ends_at) - ms(shift.starts_at)) / MIN;
  let n = 0;
  while (dur - n * r.break_minutes > (n + 1) * r.break_after_hours * 60) n++;
  return n;
}

export function paidMinutes(shift, rules) {
  const r = rules || DEFAULT_RULES;
  const dur = (ms(shift.ends_at) - ms(shift.starts_at)) / MIN;
  return Math.max(0, dur - breaksNeeded(shift, r) * r.break_minutes);
}

const inRamadan = (day, r) => !!(r.ramadan_start && r.ramadan_end && day >= r.ramadan_start && day <= r.ramadan_end);
const hrs = (m) => Math.round(m / 6) / 10;

// The verdict on putting one person on one shift.
//   shift:  { starts_at, ends_at, headcount }
//   others: the person's other live assignments' shifts, [{ starts_at, ends_at }]
//   member: { gender, skills, do_not_rehire, stage, nationality, source, ajeer_expires_at, passed_modules }
//   role:   also required_modules (ids of the training modules the role needs)
//   role:   { gender_rule, required_skills }   zone: { gender_rule }
//   filled: people already on this shift (live assignments)
// blocks stop the assignment; warnings can be overridden with a note.
// shortcut: limits count this event's shifts only, not the same person's shifts at another event of the tenant; widen when one pool works two events in one week.
export function checkAssignment({ shift, others = [], member = {}, role = {}, zone = {}, filled = 0, rules, tz }) {
  const r = mergeRules(rules);
  const blocks = [], warnings = [];
  const s0 = ms(shift.starts_at), s1 = ms(shift.ends_at);

  if (filled >= (shift.headcount || 1)) blocks.push({ code: 'full', msg: 'This shift already has its headcount' });
  if (member.do_not_rehire) blocks.push({ code: 'do_not_rehire', msg: 'Marked do-not-rehire' });
  if (member.stage && !READY_STAGES.includes(member.stage)) blocks.push({ code: 'stage', msg: `Still ${member.stage}; approve them first` });
  if (needsAjeer(member, r) && !(member.ajeer_expires_at && String(member.ajeer_expires_at).slice(0, 10) >= venueDay(shift.ends_at, tz))) {
    blocks.push({ code: 'ajeer', msg: 'Needs a valid Ajeer permit for this date' });
  }
  const passed = new Set(member.passed_modules || []);
  const untrained = (role.required_modules || []).filter((id) => !passed.has(id));
  if (untrained.length) blocks.push({ code: 'training', msg: `${untrained.length} training module${untrained.length === 1 ? '' : 's'} not passed` });
  for (const [where, rule] of [['role', role.gender_rule], ['zone', zone.gender_rule]]) {
    if (!rule || rule === 'any') continue;
    if (!member.gender) blocks.push({ code: 'gender_unknown', msg: `This ${where} is ${rule} only and their gender is not recorded` });
    else if (member.gender !== rule) blocks.push({ code: 'gender', msg: `This ${where} is ${rule} only` });
  }
  const have = new Set((member.skills || []).map((x) => String(x).toLowerCase()));
  const missing = (role.required_skills || []).filter((x) => !have.has(String(x).toLowerCase()));
  if (missing.length) warnings.push({ code: 'skills', msg: 'Missing skills: ' + missing.join(', ') });

  if (others.some((o) => ms(o.starts_at) < s1 && ms(o.ends_at) > s0)) {
    blocks.push({ code: 'overlap', msg: 'Overlaps another of their shifts' });
  }

  // A shift counts toward the venue day it starts on.
  const day = venueDay(shift.starts_at, tz);
  const all = [...others, shift];
  const sameDay = all.filter((o) => venueDay(o.starts_at, tz) === day);
  const presence = (Math.max(...sameDay.map((o) => ms(o.ends_at))) - Math.min(...sameDay.map((o) => ms(o.starts_at)))) / MIN;
  if (presence > r.max_presence_hours * 60) {
    blocks.push({ code: 'presence', msg: `${hrs(presence)} h at the venue that day; the limit is ${r.max_presence_hours} h` });
  }

  const ram = inRamadan(day, r);
  const dailyCap = ram ? r.ramadan_daily_hours : r.max_daily_hours;
  const daily = sameDay.reduce((a, o) => a + paidMinutes(o, r), 0);
  if (daily > dailyCap * 60) {
    warnings.push({ code: 'daily', msg: `${hrs(daily)} paid hours that day; the ${ram ? 'Ramadan ' : ''}limit is ${dailyCap}` });
  }

  const dn = dayNum(day);
  const weekCap = ram ? r.ramadan_weekly_hours : r.max_weekly_hours;
  const week = all.filter((o) => { const d = dayNum(venueDay(o.starts_at, tz)); return d > dn - 7 && d <= dn; })
    .reduce((a, o) => a + paidMinutes(o, r), 0);
  if (week > weekCap * 60) {
    warnings.push({ code: 'weekly', msg: `${hrs(week)} paid hours in the 7 days to this one; the ${ram ? 'Ramadan ' : ''}limit is ${weekCap}` });
  }

  const days = new Set(all.map((o) => dayNum(venueDay(o.starts_at, tz))));
  let run = 1;
  for (let d = dn - 1; days.has(d); d--) run++;
  for (let d = dn + 1; days.has(d); d++) run++;
  if (run > r.max_consecutive_days) {
    warnings.push({ code: 'rest', msg: `${run} working days in a row; the limit is ${r.max_consecutive_days}` });
  }

  return { blocks, warnings, breaks: breaksNeeded(shift, r), paid_minutes: paidMinutes(shift, r) };
}

export const LIVE_STATUSES = ['assigned', 'confirmed'];

// Saudi Ajeer: a non-Saudi placed through an agency or contractor.
export function needsAjeer(member, rules) {
  return !!(mergeRules(rules).ajeer_required && ['agency', 'contractor'].includes(member.source)
    && member.nationality && String(member.nationality).toUpperCase() !== 'SA');
}

// ── on the day ───────────────────────────────────────────────

// One assignment's clock entries ([{ kind, at }]) in minutes. An open stretch
// (clocked in and not out, or on a break and not back) runs to `now`.
export function entriesSummary(entries = [], now = Date.now()) {
  const list = [...entries].sort((a, b) => ms(a.at) - ms(b.at));
  let inAt = null, brAt = null, worked = 0, breaks = 0, first_in = null, last_out = null, lastBreakEnd = null;
  for (const e of list) {
    const t = ms(e.at);
    if (e.kind === 'in' && inAt == null) { inAt = t; if (first_in == null) first_in = e.at; }
    else if (e.kind === 'break_start' && inAt != null && brAt == null) brAt = t;
    else if (e.kind === 'break_end' && brAt != null) { breaks += t - brAt; brAt = null; lastBreakEnd = t; }
    else if (e.kind === 'out' && inAt != null) {
      if (brAt != null) { breaks += t - brAt; brAt = null; }
      worked += t - inAt; inAt = null; last_out = e.at;
    }
  }
  const n = ms(now);
  if (brAt != null) breaks += n - brAt;
  if (inAt != null) worked += n - inAt;
  return { worked_minutes: Math.max(0, Math.round((worked - breaks) / MIN)), break_minutes: Math.round(breaks / MIN),
    first_in, last_out, open: inAt != null, on_break: brAt != null,
    break_started_at: brAt != null ? new Date(brAt).toISOString() : null,
    stretch_from: inAt != null ? new Date(Math.max(inAt, lastBreakEnd || 0)).toISOString() : null };
}

// Where one person stands on one shift right now, for the live board:
// upcoming, late, missing, on_shift, break_due, on_break, done, or the
// assignment's own no_show / released / replaced.
export function liveState({ shift, assignment, entries = [], now = Date.now(), rules }) {
  const r = mergeRules(rules);
  const sum = entriesSummary(entries, now);
  if (['no_show', 'released', 'replaced'].includes(assignment.status)) return { state: assignment.status, ...sum };
  const n = ms(now), start = ms(shift.starts_at);
  if (!sum.first_in) {
    if (n < start + r.late_grace_minutes * MIN) return { state: 'upcoming', ...sum };
    return { state: n < start + r.no_show_minutes * MIN ? 'late' : 'missing', ...sum };
  }
  if (!sum.open) return { state: 'done', ...sum };
  if (sum.on_break) return { state: 'on_break', ...sum };
  const stretch = (n - ms(sum.stretch_from)) / MIN;
  return { state: stretch > r.break_after_hours * 60 ? 'break_due' : 'on_shift', ...sum };
}

// Metres between two points.
export function distanceM(lat1, lng1, lat2, lng2) {
  const R = 6371000, rad = Math.PI / 180;
  const a = Math.sin((lat2 - lat1) * rad / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin((lng2 - lng1) * rad / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

// A training quiz marked; answers are option indexes in question order.
export function gradeQuiz(quiz = [], answers = [], passMark = 80) {
  if (!quiz.length) return { score: 100, passed: true };
  const right = quiz.filter((q, i) => answers[i] != null && answers[i] !== '' && Number(answers[i]) === Number(q.answer)).length;
  const score = Math.round(right * 100 / quiz.length);
  return { score, passed: score >= passMark };
}

// ── payroll ──────────────────────────────────────────────────

// Pay per person from worked time. items, one per assignment worked:
//   { event_staff_id, source, day ('YYYY-MM-DD' venue), worked_minutes,
//     role: { rate_hourly, rate_shift, allowance_per_shift } }
// Overtime is each venue day's minutes past the daily cap (the Ramadan cap in
// the Ramadan dates), paid at that shift's hourly rate times overtime_multiplier.
// Shifts in a day fill the cap in the order given. Volunteers are paid nothing.
export function payrollLines(items, rules) {
  const r = mergeRules(rules);
  const money = (v) => Math.round(v * 100) / 100;
  const byPerson = new Map();
  for (const it of items) {
    if (!byPerson.has(it.event_staff_id)) byPerson.set(it.event_staff_id, []);
    byPerson.get(it.event_staff_id).push(it);
  }
  const lines = [];
  for (const [id, list] of byPerson) {
    let regular = 0, overtime = 0, base = 0, ot = 0, allowances = 0;
    const left = new Map();
    for (const it of list) {
      const cap = (inRamadan(it.day, r) ? r.ramadan_daily_hours : r.max_daily_hours) * 60;
      const room = left.has(it.day) ? left.get(it.day) : cap;
      const reg = Math.min(it.worked_minutes, room), over = it.worked_minutes - reg;
      left.set(it.day, room - reg);
      regular += reg; overtime += over;
      if (it.source === 'volunteer') continue;
      const rate = Number(it.role?.rate_hourly) || 0;
      base += rate * reg / 60 + (Number(it.role?.rate_shift) || 0);
      ot += rate * r.overtime_multiplier * over / 60;
      allowances += Number(it.role?.allowance_per_shift) || 0;
    }
    lines.push({ event_staff_id: id, shifts: list.length, regular_minutes: regular, overtime_minutes: overtime,
      base_amount: money(base), overtime_amount: money(ot), allowances: money(allowances), deductions: 0,
      total: money(base + ot + allowances) });
  }
  return lines;
}

// ── the pipeline ─────────────────────────────────────────────

export const STAGES = ['applied', 'shortlisted', 'approved', 'onboarded'];
// Only these can be put on a shift.
export const READY_STAGES = ['approved', 'onboarded'];
export const CHECKLIST = ['briefing', 'training', 'uniform', 'badge'];

// The checklist after ticking (a timestamp) or clearing (false) some items, and
// the stage it moves the person to: an approved person with every item ticked
// is onboarded; clearing one drops them back to approved.
export function applyChecklist(current = {}, changes = {}, stage, now = new Date().toISOString()) {
  const list = { ...current };
  for (const k of CHECKLIST) {
    if (!(k in changes)) continue;
    if (changes[k]) list[k] = list[k] || now; else delete list[k];
  }
  const done = CHECKLIST.every((k) => list[k]);
  const next = stage === 'approved' && done ? 'onboarded' : stage === 'onboarded' && !done ? 'approved' : stage;
  return { checklist: list, stage: next };
}

// Required vs filled people per zone per venue hour.
//   shifts: [{ id, zone_id, starts_at, ends_at, headcount }]
//   assignments: [{ shift_id, status }]
// Returns { hours: ['YYYY-MM-DD HH', ...], cells: { [zone_id]: { [hour]: { required, filled } } } }.
// shortcut: steps in whole UTC hours, so a venue on a half-hour offset sees hours labelled :30 as the hour before; fine for KSA and Egypt.
export function coverage({ shifts = [], assignments = [], tz }) {
  const filledBy = {};
  for (const a of assignments) if (LIVE_STATUSES.includes(a.status)) filledBy[a.shift_id] = (filledBy[a.shift_id] || 0) + 1;
  const label = new Intl.DateTimeFormat('en-CA', { timeZone: tz || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' });
  const key = (t) => { const p = Object.fromEntries(label.formatToParts(new Date(t)).map((x) => [x.type, x.value])); return `${p.year}-${p.month}-${p.day} ${p.hour}`; };
  const H = 60 * MIN;
  const cells = {}, hourSet = new Map();
  for (const s of shifts) {
    const z = (cells[s.zone_id] = cells[s.zone_id] || {});
    for (let t = Math.floor(ms(s.starts_at) / H) * H; t < ms(s.ends_at); t += H) {
      const k = key(t);
      hourSet.set(k, t);
      const c = (z[k] = z[k] || { required: 0, filled: 0 });
      c.required += s.headcount || 1;
      c.filled += Math.min(filledBy[s.id] || 0, s.headcount || 1);
    }
  }
  const hours = [...hourSet.entries()].sort((a, b) => a[1] - b[1]).map((e) => e[0]);
  return { hours, cells };
}

// ── the pool's CSV ───────────────────────────────────────────

export const CSV_COLUMNS = ['full_name', 'full_name_ar', 'phone', 'email', 'gender', 'nationality', 'id_type', 'id_number',
  'languages', 'skills', 'certifications', 'uniform_size', 'notes'];
const ID_TYPES = ['national_id', 'iqama', 'passport', 'other'];
const LISTS = ['languages', 'skills', 'certifications'];

// '+966 50-123 4567' -> '+966501234567'; '00966…' -> '+966…'. Local numbers stay as typed digits.
export function normalisePhone(v) {
  let s = String(v || '').replace(/[\s\-().]/g, '');
  if (s.startsWith('00')) s = '+' + s.slice(2);
  if (!/^\+?\d{6,15}$/.test(s)) return null;
  return s;
}

const list = (v) => [...new Set(String(v || '').split(/[;|،]/).map((x) => x.trim()).filter(Boolean))];

// One CSV row (or form body) as a member, or { error }. Lists are `;`-separated.
export function rowToMember(row) {
  const o = row || {};
  const full_name = String(o.full_name || o.name || '').trim();
  if (!full_name) return { error: 'A name is required' };
  const m = { full_name };
  for (const k of ['full_name_ar', 'email', 'nationality', 'uniform_size', 'notes']) {
    const v = String(o[k] || '').trim();
    if (v) m[k] = v.slice(0, 500);
  }
  if (m.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(m.email)) return { error: `"${m.email}" is not an email address` };
  if (m.nationality) m.nationality = m.nationality.toUpperCase().slice(0, 2);
  if (o.phone) {
    m.phone = normalisePhone(o.phone);
    if (!m.phone) return { error: `"${o.phone}" is not a phone number` };
  }
  const g = String(o.gender || '').trim().toLowerCase();
  if (g) {
    m.gender = { m: 'male', male: 'male', f: 'female', female: 'female', 'ذكر': 'male', 'أنثى': 'female' }[g];
    if (!m.gender) return { error: `Gender "${o.gender}" should be male or female` };
  }
  const idNum = String(o.id_number || '').replace(/\s/g, '');
  if (idNum) {
    const t = String(o.id_type || '').trim().toLowerCase().replace(/\s+/g, '_') || 'other';
    if (!ID_TYPES.includes(t)) return { error: `ID type "${o.id_type}" should be one of ${ID_TYPES.join(', ')}` };
    m.id_type = t;
    m.id_number = idNum.slice(0, 40);
  }
  for (const k of LISTS) if (o[k] != null) m[k] = Array.isArray(o[k]) ? list(o[k].join(';')) : list(o[k]);
  return { member: m };
}

// An import row over a member already in the pool: the row fills blanks and
// adds list entries; it never blanks or overwrites what is there.
export function mergeMember(existing, incoming) {
  const out = {};
  for (const [k, v] of Object.entries(incoming)) {
    if (LISTS.includes(k)) {
      const merged = [...new Set([...(existing[k] || []), ...v])];
      if (merged.length !== (existing[k] || []).length) out[k] = merged;
    } else if (k !== 'id_number' && (existing[k] == null || existing[k] === '')) out[k] = v;
  }
  return out;
}
