// scripts/test-rate-keys.mjs
// rate-keys.js: a venue's wifi is one address, so limits key on the person.
// No database, no network.
//   node scripts/test-rate-keys.mjs

process.env.JWT_SECRET = 'test-secret';
const jwt = (await import('jsonwebtoken')).default;
const { personKey, perPerson, perSession } = await import('../rate-keys.js');

let pass = 0, fail = 0;
const t = (name, fn) => {
  try { fn(); console.log('  ok  ' + name); pass++; }
  catch (e) { console.error('  FAIL ' + name + '\n       ' + (e && e.stack || e)); fail++; }
};
const eq = (a, b, m) => { if (a !== b) throw new Error(`${m || ''} expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); };
const ok = (v, m) => { if (!v) throw new Error(m || 'expected a truthy value'); };

const HALL = '203.0.113.7';
const req = ({ bearer, t: link, exhibitorUser } = {}) => ({
  ip: HALL, socket: {}, cookies: {}, body: {}, query: link ? { t: link } : {},
  headers: bearer ? { authorization: 'Bearer ' + bearer } : {}, ...(exhibitorUser ? { exhibitorUser } : {}),
});
const attendee = (sub) => jwt.sign({ sub, event_id: 'e', type: 'attendee' }, 'test-secret', { audience: 'attendee' });
const staff = (sub) => jwt.sign({ sub, exhibitor_id: 'x', event_id: 'e', type: 'exhibitor' }, 'test-secret', { audience: 'exhibitor' });

t('two attendees in one hall get two buckets, not the hall\'s one', () => {
  const a = perPerson(req({ bearer: attendee('r1') })), b = perPerson(req({ bearer: attendee('r2') }));
  ok(a !== b && a.startsWith('a:') && b.startsWith('a:'), `${a} ${b}`);
  eq(perPerson(req({ bearer: attendee('r1') })), a, 'and the same person is the same bucket');
});
t('stand staff key on themselves', () => {
  ok(perPerson(req({ bearer: staff('u1') })).startsWith('x:'));
  ok(perPerson(req({ exhibitorUser: { id: 'u2' } })).startsWith('x:'), 'the gate\'s verified user');
});
t('a forged session is not a fresh bucket: it is the hall\'s', () => {
  eq(perPerson(req({ bearer: jwt.sign({ sub: 'r1', type: 'attendee' }, 'wrong', { audience: 'attendee' }) })), HALL);
});
t('the ?t= link counts on routes that refuse an unknown one, never on public ones', () => {
  ok(perPerson(req({ t: 'QR-1' })).startsWith('t:'));
  eq(perSession(req({ t: 'QR-1' })), HALL, 'a made-up ?t= would buy a public caller a fresh bucket');
  ok(perSession(req({ bearer: attendee('r1') })).startsWith('a:'), 'a signed session still does');
});
t('nobody named: the IP', () => {
  eq(perPerson(req()), HALL);
  eq(personKey(req()), null);
});
t('the key never carries the credential', () => {
  const tok = attendee('r1');
  for (const k of [perPerson(req({ bearer: tok })), perPerson(req({ t: 'QR-SECRET-123' }))]) {
    ok(!k.includes('r1') && !k.includes('QR-SECRET') && !k.includes(tok.slice(0, 20)), k);
  }
});

console.log(`\nrate-keys: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
