// meeting-tables.js
// How many meetings a party can hold at once, and which table a new one sits
// at. Pure — no pool — so scripts/test-meeting-tables.mjs asserts it alone.
//
// An attendee is one person in one place: capacity 1, always. An exhibitor
// can run several tables (exhibitors.meeting_capacity, migration 096): the
// career fair's interview zone, where one employer interviews four candidates
// at once. With capacity 1 every answer here is exactly the old "any overlap is
// a clash" rule, which is what keeps every non-career event unchanged.
//
// A busy entry is [start, end, table]. `table` is the table this meeting holds
// at THIS party's stand, or null when that is not known (a meeting from before
// 096, or one where this party is not the side whose stand it is at). An
// unknown table still occupies one table — it just is not a particular one.

export const MAX_TABLES = 50;

export function capacityOf(party) {
  if (!party || party.kind !== 'exhibitor') return 1;
  const n = Number(party.capacity);
  return Number.isInteger(n) && n >= 1 ? Math.min(n, MAX_TABLES) : 1;
}

// The lowest free table across [a, b), or null when the stand is full then.
export function freeTable(busy, a, b, capacity) {
  const cap = Math.max(1, Number(capacity) || 1);
  const used = new Set();
  let unknown = 0;
  for (const [x, y, table] of busy || []) {
    if (!(a < y && b > x)) continue;
    if (Number.isInteger(table) && table >= 1 && table <= cap && !used.has(table)) used.add(table);
    else unknown++;
  }
  const free = [];
  for (let t = 1; t <= cap; t++) if (!used.has(t)) free.push(t);
  // Unknown-table meetings take free tables first, from the top, so the
  // answer is the lowest table that is still free after them.
  return free.length > unknown ? free[0] : null;
}

export const isFull = (busy, a, b, capacity) => freeTable(busy, a, b, capacity) === null;

// "Booth C14 — Hall 2 · Table 3". Only a multi-table stand names a table: a
// single-table booth's meetings read exactly as they always did.
export function tableLabel(location, table, capacity) {
  if (!table || capacity <= 1) return location || null;
  return location ? `${location} · Table ${table}` : `Table ${table}`;
}
