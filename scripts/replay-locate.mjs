// scripts/replay-locate.mjs
// THE replay tool the plan promises (VENUE_MAPS_2.md s3.4): because locate.js
// is pure and takes no clock of its own, a recorded log replays through it
// exactly like a live phone would, and the same log always produces the same
// answer. That is what lets test-locate.mjs assert against fixtures instead
// of a real walk, and what lets a walk-test report from the field (s5.4) be
// re-run against a fixed locate.js while it's being tuned.
//
//   node scripts/replay-locate.mjs <package.json> <log.jsonl> [radio-map.json]
//
// The log is JSON Lines, one event per line: {t:'step'|'fix'|'gps'|
// 'pressure'|'beacons'|'wifi', ...args, ts}, and optionally
// {t:'truth', level_id, x, y, ts} -- ground truth, never fed to the filter,
// only used to score it. Every line prints the filter's estimate AT THAT
// INSTANT (a truth line changes nothing, so it reports whatever the last real
// event left behind); when truth lines are present, mean/p50/p90 error in
// metres is printed at the end.
//
// [radio-map.json] is optional and only needed if the log contains 'wifi'
// events -- the package itself carries navmesh/connectors/places/anchors but
// NOT the radio map (spec s3, s4: it is its own endpoint,
// GET /venue/radio-map, refreshed far more often than the package). A log
// with no 'wifi' lines needs no third argument.

import fs from 'fs';
import { createLocator, step, fix, gps, pressure, beacons, wifi, estimate } from '../locate.js';

function usageAndExit() {
  console.error('usage: node scripts/replay-locate.mjs <package.json> <log.jsonl> [radio-map.json]');
  process.exit(1);
}

const [, , pkgPath, logPath, radioPath] = process.argv;
if (!pkgPath || !logPath) usageAndExit();

const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
const radio = radioPath ? JSON.parse(fs.readFileSync(radioPath, 'utf8')) : null;
const radioPoints = radio && Array.isArray(radio.points) ? radio.points : null;

const raw = fs.readFileSync(logPath, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean);
const events = raw.map((l) => JSON.parse(l));

const state = createLocator(pkg, {});
const errors = [];
let levelMismatches = 0;
let warnedNoRadio = false;

function fmt(n) { return Number.isFinite(n) ? n.toFixed(2) : String(n); }

for (const ev of events) {
  switch (ev.t) {
    case 'step': step(state, ev); break;
    case 'fix': fix(state, ev); break;
    case 'gps': gps(state, ev); break;
    case 'pressure': pressure(state, ev); break;
    case 'beacons': beacons(state, ev.obs || []); break;
    case 'wifi':
      if (radioPoints) wifi(state, ev.scan || [], radioPoints);
      else if (!warnedNoRadio) { console.error('# wifi event(s) in the log, but no radio-map.json given -- skipped'); warnedNoRadio = true; }
      break;
    case 'truth': break;                       // scoring only, never fed to the filter
    default: console.error(`# unknown event type '${ev.t}', skipped`); continue;
  }

  const est = estimate(state);
  console.log(
    `${ev.ts}  ${ev.t.padEnd(9)} -> level=${est.level_id} x=${fmt(est.x)} y=${fmt(est.y)} `
    + `r=${fmt(est.radius_m)}m hdg=${fmt(est.heading_rad)} conf=${est.confidence}`);

  if (ev.t === 'truth') {
    if (ev.level_id !== est.level_id) { levelMismatches++; continue; }
    errors.push(Math.hypot(est.x - Number(ev.x), est.y - Number(ev.y)));
  }
}

if (errors.length) {
  const sorted = [...errors].sort((a, b) => a - b);
  const pct = (p) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
  const mean = errors.reduce((a, b) => a + b, 0) / errors.length;
  console.log('');
  console.log(`truth samples: ${errors.length}${levelMismatches ? ` (+${levelMismatches} on the wrong level, excluded)` : ''}`);
  console.log(`error (m):  mean=${fmt(mean)}  p50=${fmt(pct(0.5))}  p90=${fmt(pct(0.9))}`);
} else if (levelMismatches) {
  console.log('');
  console.log(`truth samples: 0 matched (${levelMismatches} on the wrong level)`);
}
