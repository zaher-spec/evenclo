// noshow.js — how likely each registrant is to come, and how many will.
// Pure: no pool, no DOM. noshow-load.js reads the rows, scripts/test-noshow.mjs
// asserts this with no database.
//
// Organizer-only, by rule: a score never changes a price, an access check, a
// seat or a badge, and no attendee or exhibitor screen shows it
// (scripts/test-noshow.mjs walks the source for who imports it).
//
// Two modes:
//   'default': fixed weights from what predicts turning up at a conference
//              (paid, saved sessions, booked meetings, signed into the app),
//              with the intercept set so the average matches the arrival
//              rate steering already learned for this tenant. The forecast
//              and steering's room numbers therefore start from one figure.
//   'learned': a logistic fit on this tenant's past events, once there are
//              at least two with check-ins and enough people to fit on.
//
// Every signal is something the registrant did BEFORE the event started:
// a bookmark made during the event is a symptom of having come, not a cause.

export const FEATURES = ['paid', 'free', 'lead_weeks', 'saved', 'met', 'app', 'opened', 'delegation'];

export const DEFAULT_WEIGHTS = {
  bias: 0.6,
  paid: 0.9,          // money on the table
  free: -0.4,         // nothing on the table
  lead_weeks: -0.08,  // registered long ago, per week (capped at 12)
  saved: 0.8,         // saved at least one session
  met: 0.9,           // has a confirmed or pending meeting
  app: 0.7,           // signed into the attendee app
  opened: 0.4,        // opened at least one of the event's emails
  delegation: 0.3,    // came as part of a delegation
};

export const LEARN_MIN_EVENTS = 2;
export const LEARN_MIN_PEOPLE = 200;
export const SHOW_FROM = 30;          // the forecast hides below this many registrants
export const AT_RISK = 0.5;           // a probability under this counts as at risk

const sigmoid = (z) => 1 / (1 + Math.exp(-z));

export function probability(row, w = DEFAULT_WEIGHTS) {
  let z = w.bias || 0;
  for (const f of FEATURES) z += (w[f] || 0) * (Number(row[f]) || 0);
  return sigmoid(z);
}

// The intercept that makes the population's mean probability equal `target`
// (bisection: the mean is monotonic in the intercept).
export function calibrate(rows, w, target) {
  if (!rows.length || !(target > 0 && target < 1)) return w;
  let lo = -10, hi = 10;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    const m = rows.reduce((s, r) => s + probability(r, { ...w, bias: mid }), 0) / rows.length;
    if (m < target) lo = mid; else hi = mid;
  }
  return { ...w, bias: (lo + hi) / 2 };
}

// L2-regularised logistic regression by gradient descent. Small and plain on
// purpose: eight features, a few thousand rows, and every weight has to read
// as a sentence on the organizer's screen.
//
// Fitted on standardised features (weeks run 0–12, the rest 0/1; unscaled,
// plain gradient descent stalls with the weeks weight on the wrong side) and
// converted back, so the weights stay in the units the screen reads.
export function fit(rows, { lambda = 1, iters = 1500, lr = 0.5 } = {}) {
  const n = rows.length;
  if (!n) return { ...DEFAULT_WEIGHTS };
  const mu = {}, sd = {};
  for (const f of FEATURES) {
    mu[f] = rows.reduce((s, r) => s + (Number(r[f]) || 0), 0) / n;
    sd[f] = Math.sqrt(rows.reduce((s, r) => s + Math.pow((Number(r[f]) || 0) - mu[f], 2), 0) / n) || 1;
  }
  const Z = rows.map(r => { const z = { came: r.came }; for (const f of FEATURES) z[f] = ((Number(r[f]) || 0) - mu[f]) / sd[f]; return z; });
  const w = { bias: 0 }; for (const f of FEATURES) w[f] = 0;
  for (let it = 0; it < iters; it++) {
    const g = { bias: 0 }; for (const f of FEATURES) g[f] = 0;
    for (const r of Z) {
      const e = probability(r, w) - (r.came ? 1 : 0);
      g.bias += e;
      for (const f of FEATURES) g[f] += e * r[f];
    }
    w.bias -= lr * g.bias / n;
    for (const f of FEATURES) w[f] -= lr * (g[f] / n + lambda * w[f] / n);
  }
  const out = { bias: w.bias };
  for (const f of FEATURES) { out[f] = w[f] / sd[f]; out.bias -= w[f] * mu[f] / sd[f]; }
  return out;
}

// Area under the ROC curve: how often a person who came was scored above one
// who did not. 0.5 is a coin.
export function auc(rows, w) {
  const pos = [], neg = [];
  for (const r of rows) (r.came ? pos : neg).push(probability(r, w));
  if (!pos.length || !neg.length) return null;
  const all = [...pos.map(p => [p, 1]), ...neg.map(p => [p, 0])].sort((a, b) => a[0] - b[0]);
  let rankSum = 0;
  for (let i = 0; i < all.length;) {
    let j = i; while (j < all.length && all[j][0] === all[i][0]) j++;
    const avg = (i + j + 1) / 2;
    for (let k = i; k < j; k++) if (all[k][1]) rankSum += avg;
    i = j;
  }
  return (rankSum - pos.length * (pos.length + 1) / 2) / (pos.length * neg.length);
}

// Expected attendance as a P10–P90 range, never one number. Two sources of
// spread: who of these people comes (a sum of coin flips), and how sure the
// rate itself is (`rateSd`, from how much history it was learned on).
export function forecast(probs, rateSd = 0) {
  const mean = probs.reduce((s, p) => s + p, 0);
  const varPeople = probs.reduce((s, p) => s + p * (1 - p), 0);
  const sd = Math.sqrt(varPeople + Math.pow(probs.length * rateSd, 2));
  const z = 1.2816;
  return {
    mean: Math.round(mean),
    p10: Math.max(0, Math.round(mean - z * sd)),
    p90: Math.min(probs.length, Math.round(mean + z * sd)),
  };
}

// What moves a person's chance, as the organizer reads it: the learned or
// default weights, largest first, in plain words.
export const FEATURE_LABELS = {
  paid: 'Paid for their ticket', free: 'Free registration', lead_weeks: 'Each week between registering and the event',
  saved: 'Saved a session', met: 'Has a meeting booked', app: 'Signed into the app',
  opened: "Opened one of the event's emails", delegation: 'Part of a delegation',
};
export function drivers(w) {
  return FEATURES.map(f => ({ key: f, label: FEATURE_LABELS[f], weight: Math.round((w[f] || 0) * 100) / 100 }))
    .filter(d => d.weight !== 0)
    .sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight));
}
