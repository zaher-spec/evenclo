# P4 tests waiting for the P4 engine

Written during P2/P3 and taken out of the suites because they need `steering.js#boostPriority` and boosts in `chooseSteered` / `buildFeed` (prepared in D:/dev/steering-userbase/p4_engine.py). Put them back when the P4 engine lands.

## Into scripts/test-steering.mjs (add `boostPriority` to its import from ../steering.js)

```js
console.log('\npaid boosts (P4)');
const boost = (key, items, extra = {}) => ({ key, items: new Set(items), urgency: 1, delivered: 0, target: 100, priority: 1, lookalike: false, ...extra });
t('an organizer goal with anything eligible always beats a paid boost', () => {
  const c = cand([['session:a', 0.9], ['exhibitor:x', 0.95]]);
  for (let k = 0; k < 200; k++) {
    const d = chooseSteered({ goals: [goal('goal:g', ['session:a'])], boosts: [boost('boost:b', ['exhibitor:x'], { priority: 1000 })],
      candidates: c, limits: {}, rand: lcg(k + 3) });
    assert.equal(d.goalKey, 'goal:g');
  }
});
t('a boost is served when no organizer goal has anything eligible', () => {
  const c = cand([['session:a', 0.1], ['exhibitor:x', 0.9]]);
  const d = chooseSteered({ goals: [goal('goal:g', ['session:a'])], boosts: [boost('boost:b', ['exhibitor:x'])], candidates: c, limits: {}, rand: lcg(5) });
  assert.equal(d.goalKey, 'boost:b'); assert.equal(d.kind, 'boost');
});
t('a lookalike relaxes the relevance floor for its stand — and never adds a stand that is not a candidate', () => {
  const c = cand([['exhibitor:x', 0.05]]);
  assert.equal(chooseSteered({ goals: [], boosts: [boost('boost:b', ['exhibitor:x'])], candidates: c, limits: {}, rand: lcg(1) }), null);
  assert.equal(chooseSteered({ goals: [], boosts: [boost('boost:b', ['exhibitor:x'], { lookalike: true })], candidates: c, limits: {}, rand: lcg(1) }).item.key, 'exhibitor:x');
  assert.equal(chooseSteered({ goals: [], boosts: [boost('boost:b', ['exhibitor:y'], { lookalike: true })], candidates: c, limits: {}, rand: lcg(1) }), null);
});
t('boost priority is bid × follow × psi(spent/budget): a spent budget has no priority', () => {
  assert.ok(Math.abs(boostPriority({ bid: 10, follow: 0.1, spent: 0, budget: 100 }) - 10 * 0.1 * psi(0)) < 1e-12);
  assert.equal(boostPriority({ bid: 10, follow: 0.1, spent: 100, budget: 100 }), 0);
  assert.ok(boostPriority({ bid: 10, follow: 0.1, spent: 20, budget: 100 }) > boostPriority({ bid: 10, follow: 0.1, spent: 80, budget: 100 }));
  assert.equal(boostPriority({ bid: 10, follow: 0.1, spent: 0, budget: 0 }), 0);
});
t('among boosts, the higher priority is chosen more often', () => {
  const c = cand([['exhibitor:x', 0.9], ['exhibitor:y', 0.9]]);
  let x = 0;
  for (let k = 0; k < 1000; k++) if (chooseSteered({ goals: [], boosts: [boost('boost:x', ['exhibitor:x'], { priority: 3 }), boost('boost:y', ['exhibitor:y'], { priority: 1 })],
    candidates: c, limits: {}, rand: lcg(k + 11) }).goalKey === 'boost:x') x++;
  assert.ok(x > 650 && x < 850, x);
});

```

## Into scripts/test-steering-routes.mjs, before `fsrv.close()` (import `{ activeBoosts, lookalikeTokens, boostReport }` from ../steering-boosts.js)

```js
console.log('\nP4 paid boosts');
await seedEvent(pool, world);
const stand = world.exhibitors[30];
try {
  await t('a boost is derived from a package entitlement; cancelling the package ends it', async () => {
    await pool.query(`INSERT INTO exhibitor_entitlements (exhibitor_package_id, kind, quantity, config, status) VALUES ($1,'steering_boost',2,'{"visits":40}','pending')`, [stand.packageId]);
    const b = await activeBoosts(pool, ev);
    eq(b.length, 1); eq(b[0].budget, 80); eq(b[0].exhibitor_id, stand.id);
    ok(b[0].bid > 0, 'bid = price per budgeted visit');
    await pool.query(`UPDATE exhibitor_packages SET status = 'cancelled' WHERE id = $1`, [stand.packageId]);
    eq((await activeBoosts(pool, ev)).length, 0);
    await pool.query(`UPDATE exhibitor_packages SET status = 'confirmed' WHERE id = $1`, [stand.packageId]);
  });
  await t('lookalike tokens use interests, type and choice answers — never gender or governorate', async () => {
    const tok = await lookalikeTokens(pool, ev);
    const all = [...tok.values()].flatMap(s => [...s]);
    const F = (k) => uid('steering-demo', 2026, 'field', k);
    ok(all.some(x => x.startsWith(`a:${F('role')}=`)), 'the role question is a token');
    ok(!all.some(x => x.startsWith(`a:${F('gender')}=`) || x.startsWith(`a:${F('governorate')}=`)), 'protected answers never are');
    ok(all.some(x => x.startsWith('i:')) && all.some(x => x.startsWith('t:')));
  });
  await t('with no organizer goal, a boosted stand is served to people it is relevant to — and the feed never says so', async () => {
    await pool.query(`UPDATE events SET steering_enabled = true, steering_settings = '{"share":1}' WHERE id = $1`, [ev.id]);
    const fans = world.people.filter(p => !inHoldout(ev.id, p.id, 0.1) && p.interests.some(i => stand.interests.includes(i.i))).slice(0, 25);
    for (const p of fans) {
      const r = await api('GET', `/feed?t=${p.qr}`);
      ok(!/boost|steer|shadow/i.test(JSON.stringify(r.data)));
    }
    const { rows } = await pool.query(
      `SELECT DISTINCT goal_key, item_id::text AS id FROM steering_impressions WHERE event_id = $1 AND steered`, [ev.id]);
    ok(rows.length > 0 && rows.every(r => r.goal_key.startsWith('boost:') && r.id === stand.id), JSON.stringify(rows));
  });
  await t('the boost report: too few to tell, audience folded below ten, no people', async () => {
    const [b] = await boostReport(pool, ev, stand.id);
    eq(b.budget, 80); ok(b.shown > 0);
    eq(b.incremental, null); ok(/Too few people/.test(b.note));
    ok(!JSON.stringify(b).match(/@example\.com|registrant_id/), 'aggregates only');
    for (const x of [...b.audience.by_type, ...b.audience.by_interest]) ok(x.label === 'Other' || x.n >= 10);
  });
} finally {
  await seedEvent(pool, world);
}

```
