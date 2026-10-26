// hunt.js
// Treasure hunts: the pure rules (docs/STEERING_V2_PLAN.md §5.2). No pool, no
// DOM, the split leaderboard.js and steering.js use, so scripts/test-hunt.mjs
// asserts them with no database. hunt-load.js does every read and write.
//
// Three rules carry the feature:
//   * ORDER IS STRICT. Step k counts only for a scan dated after step k-1 was
//     done, so nothing can be done in advance and the reward means "start to
//     finish". A place already used for an earlier step never counts again.
//   * ONLY THE NEXT TASK IS SENT. shapeRun() is the one place a run becomes an
//     attendee payload, and it never carries a step after the current one —
//     the call trivia's shapeQuestion() makes about the right answer.
//   * EVIDENCE IS A STAFF SCAN. A session check-in, a stand scanning the badge,
//     an activity started by its stand, a confirmed meeting that has happened,
//     a door scan. A printed QR the attendee scans is not evidence: a photo of
//     it works from the other end of the hall (routes/activities.js).

export const TASK_KINDS = ['session', 'stand', 'activity', 'meeting', 'gate'];

const ms = (d) => (d == null ? NaN : +new Date(d));

// Does one evidence row complete one step, and when? null when it does not.
// ev: { kind, target, at, out?, ends_at?, ref }. A session step with
// min_minutes is done when the person has been in for that long: checked out
// after it, or still in (and the session still running) once it has passed.
export function evidenceTime(step, ev, now) {
  if (ev.kind !== step.kind) return null;
  if (step.accept && step.accept.length && !step.accept.includes(String(ev.target))) return null;
  const at = ms(ev.at);
  if (!Number.isFinite(at)) return null;
  if (step.kind === 'session' && step.min_minutes) {
    const need = at + step.min_minutes * 60000;
    const left = Number.isFinite(ms(ev.out)) ? ms(ev.out) : Math.min(ms(now), Number.isFinite(ms(ev.ends_at)) ? ms(ev.ends_at) : Infinity);
    return left >= need ? need : null;
  }
  return at;
}

// The steps newly done, in order, from the steps already recorded and every
// scan since the run started. Pure; the caller writes what comes back.
// done: [{ idx, done_at, evidence }] (idx 0-based); evidence: rows as above.
// A step with no place (a door scan, a meeting with another attendee) uses up
// only its own scan, never every later one of its kind.
export function walkSteps({ plan, done = [], startedAt, evidence, now = new Date() }) {
  const out = [];
  const usedRefs = new Set(done.map(d => d.evidence));
  const usedTargets = new Set();
  const placed = (t) => t != null && t !== 'null';
  for (const d of done) { const s = plan[d.idx]; if (s && placed(s.target)) usedTargets.add(`${s.kind}:${s.target}`); }
  let prev = done.length ? Math.max(...done.map(d => ms(d.done_at))) : ms(startedAt);
  for (let idx = done.length; idx < plan.length; idx++) {
    const step = plan[idx];
    let best = null;
    for (const ev of evidence) {
      if (usedRefs.has(ev.ref) || (placed(ev.target) && usedTargets.has(`${ev.kind}:${ev.target}`))) continue;
      const t = evidenceTime(step, ev, now);
      if (t == null || !(t > prev) || t > ms(now)) continue;
      if (!best || t < best.t) best = { t, ev };
    }
    if (!best) break;
    const target = best.ev.target == null ? null : String(best.ev.target);
    out.push({ idx, done_at: new Date(best.t), evidence: best.ev.ref, target });
    usedRefs.add(best.ev.ref);
    if (placed(target)) usedTargets.add(`${best.ev.kind}:${target}`);
    prev = best.t;
  }
  return out;
}

// A revealed session step whose start has passed with nobody scanned in can no
// longer be done; the planner replaces it rather than leaving the hunter stuck.
export const stepExpired = (step, now, lateMinutes = 5) =>
  step && step.kind === 'session' && step.starts_at && ms(now) > ms(step.starts_at) + lateMinutes * 60000;

// The halfway step: how many steps must be done before the halfway prize can
// be claimed (5 of 10, 4 of 7). Steering's goals are aimed from here on
// (hunt-plan.js#search), so the prize lands before the steps it asks most of.
export const midwayAt = (total) => Math.max(1, Math.ceil(total / 2));

// "3 of 10 prizes claimed" pushes: four moments, never one per finisher.
export function milestonesFor(claimed, cap) {
  if (!(cap > 0) || !(claimed > 0)) return [];
  const out = ['first'];
  if (cap >= 2 && claimed >= Math.ceil(cap / 2)) out.push('half');
  if (cap > 3 && cap - claimed <= 3 && claimed < cap) out.push('last3');
  if (claimed >= cap) out.push('all');
  return out;
}

// ── the words (plain, no countdowns, no guilt; Arabic is standard Arabic) ──
export function milestoneText(lang, key, { title, claimed, cap, points }) {
  const ar = lang === 'ar';
  if (key === 'all') {
    return ar ? { title, body: `تم الفوز بكل الجوائز. إكمال المسابقة ما زال يمنحك ${points} نقطة.` }
      : { title, body: `All prizes are claimed. Finishing still earns ${points} points.` };
  }
  return ar ? { title, body: `تم الفوز بـ ${claimed} من ${cap} جوائز.` } : { title, body: `${claimed} of ${cap} prizes claimed.` };
}
export function winnerText(lang, { title, rank, cap }) {
  return lang === 'ar' ? { title, body: `أكملت المسابقة. الجائزة رقم ${rank} من ${cap} لك.` }
    : { title, body: `You finished. Prize ${rank} of ${cap} is yours.` };
}

const hhmm = (d, tz) => new Intl.DateTimeFormat('en-GB', { timeZone: tz || 'UTC', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(d));
// What one step asks, when the organizer wrote no hint for it (a goal swapped
// in by steering never has one). `t`: the resolved target, or null for "any".
export function stepText(lang, step, t, tz) {
  const ar = lang === 'ar';
  const any = { session: ar ? 'احضر أي جلسة' : 'Attend any session', stand: ar ? 'زر أي جناح' : 'Visit any stand',
    activity: ar ? 'شارك في أي نشاط في الأجنحة' : 'Take part in any stand activity',
    meeting: ar ? 'احضر اجتماعاً ثنائياً' : 'Hold a 1:1 meeting', gate: ar ? 'امسح بطاقتك عند المدخل' : 'Scan your badge at the entrance' };
  if (!t) return any[step.kind] || '';
  if (step.kind === 'session') {
    const at = t.starts_at ? hhmm(t.starts_at, tz) : null;
    return ar ? `احضر «${t.title}»${at ? ` الساعة ${at}` : ''}${t.room ? ` في ${t.room}` : ''}`
      : `Attend “${t.title}”${at ? ` at ${at}` : ''}${t.room ? ` in ${t.room}` : ''}`;
  }
  if (step.kind === 'stand') return ar ? `زر جناح ${t.name}${t.booth ? ` (${t.booth})` : ''}` : `Visit ${t.name}${t.booth ? ` (stand ${t.booth})` : ''}`;
  if (step.kind === 'activity') return ar ? `شارك في «${t.title}» لدى ${t.name}` : `Take part in “${t.title}” at ${t.name}`;
  if (step.kind === 'meeting') return ar ? `احضر اجتماعاً مع ${t.name}` : `Hold a meeting with ${t.name}`;
  return any[step.kind];
}

// THE attendee payload. Steps done (with what they asked), the current one,
// and how many there are — never anything about a later step.
// describe(step) → { text, target } for one step; only ever called for done
// steps and the current one.
export function shapeRun({ hunt, run, steps, claimed, describe }) {
  const total = run.plan.length;
  const doneIdx = new Set(steps.map(s => s.idx));
  const doneList = run.plan.map((s, idx) => ({ s, idx })).filter(x => doneIdx.has(x.idx))
    .map(({ s, idx }) => ({ n: idx + 1, ...describe(s, steps.find(d => d.idx === idx)), done_at: steps.find(d => d.idx === idx).done_at }));
  const curIdx = run.completed_at ? null : doneList.length;
  const current = curIdx != null && curIdx < total ? { n: curIdx + 1, kind: run.plan[curIdx].kind, ...describe(run.plan[curIdx]) } : null;
  const at = midwayAt(total);
  return {
    id: hunt.id, title: hunt.title, i18n: hunt.i18n || null, prize: hunt.prize || null, reward_points: hunt.reward_points,
    step_points: hunt.step_points || 0,
    midway: hunt.midway_prize ? { prize: hunt.midway_prize, at, unlocked: doneList.length >= at, claimed_at: run.midway_claimed_at || null } : null,
    winners_cap: hunt.winners_cap, prizes_claimed: hunt.winners_cap ? claimed : null,
    ends_at: hunt.ends_at, total, done: doneList, current,
    completed_at: run.completed_at || null, prize_rank: run.prize_rank || null,
  };
}
