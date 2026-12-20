// scripts/test-reserved-slugs.mjs — an event slug is its subdomain, so no route
// may create an event on a platform host (dashboard, eventhub, ...): the host
// answers first and the event is unreachable. Checks auth.js#isReservedSlug and
// walks routes/ so every handler that inserts an event calls it.
// No database.
//   node scripts/test-reserved-slugs.mjs
import fs from 'fs';
import path from 'path';
import { isReservedSlug, RESERVED_SUBDOMAINS } from '../auth.js';

let pass = 0;
const t = (n, f) => { try { f(); console.log('  ok  ' + n); pass++; } catch (e) { console.error('  FAIL ' + n + '\n       ' + e.message); process.exitCode = 1; } };
const ok = (v, m) => { if (!v) throw new Error(m || 'expected truthy'); };

t('platform hosts are reserved, in any case and with spaces', () => {
  for (const s of ['eventhub', 'dashboard', 'admin', 'knowledge', 'dev', ' EventHub ', 'API']) ok(isReservedSlug(s), s);
});
t('ordinary slugs are not', () => {
  for (const s of ['cairo-ict-2027', 'eventhub-expo', 'my-dashboard', '', null]) ok(!isReservedSlug(s), String(s));
});
t('the list carries eventhub', () => ok(RESERVED_SUBDOMAINS.has('eventhub')));

// Every route handler that writes a new events row checks the slug first.
const dir = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', 'routes');
for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.js'))) {
  const src = fs.readFileSync(path.join(dir, f), 'utf8');
  // Split into handlers at each router.<verb>( so a check in one route cannot cover another.
  const handlers = src.split(/\brouter\.(?:get|post|put|patch|delete)\(/).slice(1);
  handlers.forEach((h) => {
    if (!/INSERT\s+INTO\s+events\b/.test(h)) return;
    const name = `${f}: ${h.slice(0, h.indexOf(',')).trim()}`;
    t(`${name} refuses a reserved slug`, () => {
      const check = h.search(/isReservedSlug\(/), insert = h.search(/INSERT\s+INTO\s+events\b/);
      ok(check >= 0 && check < insert, 'isReservedSlug() must run before the INSERT');
    });
  });
}

console.log(`\n${pass} passed`);
