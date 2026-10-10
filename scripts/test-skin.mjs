// scripts/test-skin.mjs
// The dashboard skin is one stylesheet layered over 25 pages that each still
// carry their own <style>. Nothing here needs a database or a browser — it
// checks the two ways this can silently stop working:
//
//   1. the sheet is malformed, so the browser drops everything after the fault
//   2. a page stops loading it, and drifts back to the old look on its own
//
//   node scripts/test-skin.mjs
import assert from 'assert';
import fs from 'fs';

let pass = 0;
const t = (n, f) => { try { f(); console.log('  ok  ' + n); pass++; }
  catch (e) { console.error('  FAIL ' + n + '\n       ' + e.message); process.exitCode = 1; } };

const strip = (f) => fs.readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');   // comments carry braces
const bare = strip('dashboard-skin.css');
// portal-skin.css is the same trick over the exhibitor's screens, and fails the
// same two ways.
const portal = strip('portal-skin.css');

for (const [name, sheet] of [['dashboard-skin.css', bare], ['portal-skin.css', portal]]) {
  console.log('\n' + name);

  t('braces balance', () => {
    let d = 0;
    for (const c of sheet) { if (c === '{') d++; else if (c === '}') d--; assert.ok(d >= 0, 'closed a block that was never opened'); }
    assert.equal(d, 0, `${d} block(s) left open — the browser drops the rest of the file`);
  });

  t('every block has a selector', () => {
    for (const chunk of sheet.split('}')) {
      const sel = chunk.split('{')[0].trim();
      if (chunk.includes('{')) assert.ok(sel.length, 'a { with nothing in front of it');
    }
  });

  t('no color-mix or complex :not() the older engines drop the rule over', () => {
    assert.ok(!/color-mix/.test(sheet), 'color-mix() leaves the declaration unset on Safari < 16.2');
    // :not(table input) would take the toggles down with it wherever a complex
    // :not() is unsupported; the table revert is a plain descendant selector.
    assert.ok(!/:not\([^)]*\s+[a-z[]/.test(sheet.replace(/:not\(:has\([^)]*\)\)/g, '')),
      'complex :not() invalidates the whole rule on older engines');
  });
}

console.log('\nthe toggles');

t('a settings checkbox is a switch, a row checkbox is not', () => {
  assert.match(bare, /input\[type=checkbox\]\s*\{[^}]*appearance:none/, 'checkboxes are not repainted');
  assert.match(bare, /input\[type=checkbox\]:checked[^{]*\{[^}]*background:var\(--pu\)/, 'no on-state');
  assert.match(bare, /table input\[type=checkbox\][^{]*\{[^}]*appearance:auto/, 'row selection must stay a checkbox');
});

t('the switch travels the other way in Arabic', () => {
  assert.match(bare, /html\[dir=rtl\][^{]*checked::after\s*\{[^}]*translateX\(-/, 'the thumb slides off the track in RTL');
});

t('an inline width:auto cannot shrink the track', () => {
  // A dozen pages carry style="width:auto" on their checkboxes, and an inline
  // style beats a stylesheet without this.
  assert.match(bare, /input\[type=checkbox\]\s*\{[^}]*width:\d+px !important/);
});

console.log('\nthe pages');

const LINK = '/dashboard-skin.css';
const skinned = fs.readdirSync('.').filter(f => f.endsWith('.html') && fs.readFileSync(f, 'utf8').includes(LINK));

t('every skinned page loads it inside <head>, after its own <style>', () => {
  assert.ok(skinned.length >= 25, `only ${skinned.length} pages load the skin`);
  for (const f of skinned) {
    const s = fs.readFileSync(f, 'utf8');
    const head = s.indexOf('</head>');
    const link = s.indexOf(LINK);
    assert.ok(link < head, `${f}: the link is outside <head>`);
    const style = s.lastIndexOf('<style>', head);
    if (style > -1) assert.ok(link > style, `${f}: the page's own <style> would win`);
  }
});

console.log('\nthe exhibitor screens');

t('the portal, the gate, the scanner and the exhibitor meetings all load it', () => {
  const P = '/portal-skin.css';
  for (const f of ['lead-capture.html', 'exhibitor-portal-renderer.js', 'meetings-renderer.js']) {
    const s = fs.readFileSync(f, 'utf8');
    assert.ok(s.includes(P), `${f} no longer loads the portal skin`);
    // it has to land after the page's own <style> or that style wins
    for (const i of [...s.matchAll(new RegExp(P, 'g'))].map(m => m.index)) {
      assert.ok(s.lastIndexOf('<style>', i) > -1, `${f}: the link comes before any <style>`);
    }
  }
  // the gate and the portal are two documents in one file
  assert.equal((fs.readFileSync('exhibitor-portal-renderer.js', 'utf8').match(/\/portal-skin\.css/g) || []).length, 2,
    'the sign-in gate and the portal must both load it');
});

t("an attendee's meetings page keeps the event's branding", () => {
  const s = fs.readFileSync('meetings-renderer.js', 'utf8');
  assert.match(s, /!token && !pick \? `<link rel="stylesheet" href="\/portal-skin\.css"/,
    'the portal skin must be gated to the exhibitor view');
});

t('the public site and the kiosks are left alone', () => {
  // These are not the backend: tenant-facing templates, and the touch tools
  // whose layouts nobody re-checked at a badge desk.
  for (const f of ['index.html', 'meridian.html', 'preview-classic.html', 'preview-aurora.html',
                   'checkin.html', 'badge-kiosk.html', 'presenter.html', 'lead-capture.html']) {
    assert.ok(!skinned.includes(f), `${f} must not load the dashboard skin`);
  }
});

console.log(`\n${pass} passed\n`);
