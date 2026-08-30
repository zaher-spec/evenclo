// Route ordering: a literal path segment registered AFTER a param route at the
// same position never runs — Express matches in registration order, so
// PATCH /fields/reorder arrived at /fields/:fieldId as fieldId='reorder' and
// Postgres rejected it as a uuid. Every reorder/bulk/export endpoint sits in
// exactly that shape, so this walks all of them. No database, no network.
import assert from 'assert';
import fs from 'fs';

const seg = p => p.split('/').filter(Boolean);
// does the earlier `param` route swallow the later `literal` one?
const isParam = s => s.startsWith(':');
const shadows = (param, literal) => {
  const a = seg(param), b = seg(literal);
  if (a.length !== b.length) return false;
  // every position must match, with the earlier route's :params eating anything
  if (!a.every((s, i) => isParam(s) || s === b[i])) return false;
  // ...and at least one of those :params must be swallowing a LITERAL. A shared
  // :eventId prefix is normal; it is the position where one route says :fieldId
  // and the other says 'reorder' that makes the second unreachable.
  return a.some((s, i) => isParam(s) && !isParam(b[i]));
};

const offenders = [];
for (const f of fs.readdirSync('routes').filter(f => f.endsWith('.js'))) {
  const src = fs.readFileSync(`routes/${f}`, 'utf8');
  const routes = [...src.matchAll(/router\.(get|post|patch|put|delete)\(\s*'([^']+)'/g)]
    .map(m => ({ verb: m[1], path: m[2], line: src.slice(0, m.index).split('\n').length }));
  for (let i = 0; i < routes.length; i++)
    for (let j = i + 1; j < routes.length; j++)
      if (routes[i].verb === routes[j].verb && shadows(routes[i].path, routes[j].path))
        offenders.push(`routes/${f}:${routes[j].line} ${routes[j].verb.toUpperCase()} ${routes[j].path} is unreachable — line ${routes[i].line} ${routes[i].path} matches first`);
}
assert.deepStrictEqual(offenders, [], '\n' + offenders.join('\n'));

// the matcher itself, or the sweep above passes by being blind
assert.ok(shadows('/events/:eventId/fields/:fieldId', '/events/:eventId/fields/reorder'), 'the real bug must be detected');
assert.ok(!shadows('/events/:eventId/fields/reorder', '/events/:eventId/fields/:fieldId'), 'the correct order is not an offence');
assert.ok(!shadows('/events/:eventId/fields', '/events/:eventId/fields/reorder'), 'different lengths never collide');
assert.ok(!shadows('/a/:x/b', '/a/:y/c'), 'a differing literal is not shadowed');

console.log('ok  no route is shadowed by an earlier param route');
