// scripts/test-payment-fence.mjs
// One table now holds two kinds of gateway credentials: the organizer's own
// (exhibitor_id IS NULL) and a booth's (migration 063). Sharing the table buys
// a lot — one encryption path, one adapter registry, and a gateway webhook that
// needed no change because it resolves its provider from orders.provider_id.
//
// It costs exactly one thing, and this file is that one thing. Every
// ORGANIZER-facing query has to say `exhibitor_id IS NULL`. Miss it on the list
// and a booth's credentials appear in the organizer's settings; miss it on the
// enable-for-event check and the organizer can point TICKET checkout at a
// booth's account and take the event's money into someone else's bank.
//
// No database, no network. It reads the source.
//
//   node scripts/test-payment-fence.mjs
import assert from 'assert';
import fs from 'fs';

let pass = 0;
const t = (n, f) => { try { f(); console.log('  ok  ' + n); pass++; }
  catch (e) { console.error('  FAIL ' + n + '\n       ' + e.message); process.exitCode = 1; } };

const src = fs.readFileSync('routes/tickets.js', 'utf8');
const bare = src.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');

// Every statement touching the table, with its surrounding SQL. Split on the
// table name so a query added tomorrow is caught by the same sweep.
const statements = [];
const RE = /tenant_payment_providers/g;
let m;
while ((m = RE.exec(bare))) {
  // The clause that follows, up to the end of the template literal.
  const tail = bare.slice(m.index, bare.indexOf('`', m.index) + 1);
  statements.push({ at: m.index, sql: tail, head: bare.slice(Math.max(0, m.index - 200), m.index) });
}

console.log('\nthe fence');

t('every query in tickets.js is accounted for', () => {
  assert.ok(statements.length >= 6, `only found ${statements.length} — the sweep stopped working`);
});

t('anything scoped by tenant_id is also scoped by exhibitor_id IS NULL', () => {
  // The rule: if a query narrows by tenant, it is the ORGANIZER's and must not
  // see a booth's row. Queries that resolve a provider from an order do not
  // mention tenant_id, and must NOT be fenced — that is how a booth's order
  // settles against the booth's own credentials.
  for (const st of statements) {
    const isTenantScoped = /tenant_id\s*=\s*\$/.test(st.sql);
    if (!isTenantScoped) continue;
    assert.ok(/exhibitor_id IS NULL/.test(st.sql),
      `a tenant-scoped query lost its fence:\n       ${st.sql.replace(/\s+/g, ' ').slice(0, 160)}`);
  }
});

t('the organizer\'s provider list is fenced', () => {
  // Identified by what it is rather than by how it is spelled: the only
  // statement that lists providers for a tenant. A distance-based regex here
  // was sensitive to reformatting, which is the wrong thing for a test to
  // notice.
  const list = statements.filter(st => /ORDER BY provider/.test(st.sql));
  assert.equal(list.length, 1, `expected one provider list query, found ${list.length}`);
  assert.match(list[0].sql, /exhibitor_id IS NULL/, 'the settings list would show booths\' gateways');
});

t('a booth\'s gateway cannot be attached to ticket checkout', () => {
  // The highest-consequence one: this check is what an organizer's chosen
  // provider id is validated against before it is enabled for an event.
  assert.match(bare, /SELECT id FROM tenant_payment_providers WHERE id = \$1 AND tenant_id = \$2 AND exhibitor_id IS NULL/,
    'ticket money could be pointed at an exhibitor account');
});

t('order-driven lookups are NOT fenced', () => {
  // The mirror image, and just as important: fencing these would break
  // settlement for every exhibitor sale.
  const byOrder = statements.filter(st => /WHERE id = \$1`/.test(st.sql) && !/tenant_id/.test(st.sql));
  assert.ok(byOrder.length >= 2, 'expected the webhook/refund lookups by provider_id');
  for (const st of byOrder) {
    assert.ok(!/exhibitor_id IS NULL/.test(st.sql),
      'a provider resolved from an order must not be fenced, or booth sales cannot settle');
  }
});

// ── the other side of the same fence ───────────────────────────────────
// tickets.js is the organizer's side. These two files are the BOOTH's, and the
// failure there is the mirror image: a query that reaches for the tenant's
// gateway instead of the booth's would settle a vendor's sale into the
// organizer's bank account. Same table, same one-clause difference, opposite
// direction — so it is swept the same way.
console.log('\nthe booth side');

const boothFiles = ['exhibitor-orders.js', 'routes/exhibitor-products.js'];
const boothStatements = [];
for (const f of boothFiles) {
  const s = fs.readFileSync(f, 'utf8').replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  const re = /tenant_payment_providers/g;
  let mm;
  while ((mm = re.exec(s))) {
    boothStatements.push({ file: f, sql: s.slice(mm.index, s.indexOf('`', mm.index) + 1) });
  }
}

t('the booth files are actually being swept', () => {
  assert.ok(boothStatements.length >= 4, `only found ${boothStatements.length} — the sweep stopped working`);
});

t('a booth-side query names the booth, or is resolved from its own order', () => {
  for (const st of boothStatements) {
    // `exhibitor_id` anywhere, not `exhibitor_id = $`: the connect endpoint is
    // an INSERT that names the column in its column list and its ON CONFLICT
    // target rather than in a WHERE. The sharp assertion is the tenant-only one
    // below; this one only catches a statement that forgot the booth entirely.
    const byBooth = /exhibitor_id/.test(st.sql);
    // verifyExhibitorCallback resolves the provider from the order's
    // provider_id, exactly like the ticket webhook. That one is correct
    // unfenced — it is how a booth's sale verifies against a booth's keys.
    const byOrder = /WHERE id = \$1`/.test(st.sql);
    assert.ok(byBooth || byOrder,
      `${st.file}: a booth-side query is scoped by neither exhibitor nor order:\n       ${st.sql.replace(/\s+/g, ' ').slice(0, 160)}`);
  }
});

t('no booth-side query narrows by tenant_id alone', () => {
  // The money one. tenant_id here would mean "the organizer's gateway", and a
  // vendor's customer would be paying the organizer.
  for (const st of boothStatements) {
    if (!/tenant_id\s*=\s*\$/.test(st.sql)) continue;
    assert.ok(/exhibitor_id\s*=\s*\$/.test(st.sql),
      `${st.file}: a booth-side query narrows by tenant only — a sale would settle into the organizer's account:\n       ${st.sql.replace(/\s+/g, ' ').slice(0, 160)}`);
  }
});

t('booth sales never touch the organizer\'s settlement', () => {
  // settlePaidOrder assigns the event's next invoice number and confirms a
  // registrant. If exhibitor-orders.js ever calls it, buying a mug starts
  // numbering the organizer's invoice run and confirming attendance.
  // Comments stripped first: this file's own header explains at length why it
  // does NOT call settlePaidOrder, and a test that cannot tell an explanation
  // from a call is a test that punishes documentation.
  const src2 = fs.readFileSync('exhibitor-orders.js', 'utf8')
    .replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(!/settlePaidOrder/.test(src2),
    'a booth sale must not go through the organizer\'s settlement');
  assert.ok(!/invoice_next_seq|invoice_number/.test(src2),
    'a booth sale must not draw from the event invoice sequence');
  assert.ok(!/UPDATE registrants/.test(src2),
    'buying from a stand must not change anybody\'s registration status');
});

console.log(`\n${pass} passed\n`);
