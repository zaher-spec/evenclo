// scripts/test-robots.mjs
// robots.txt: dashboard/api hosts (and all of staging) refuse crawlers; event
// subdomains, evenclo.com and knowledge never do. No database.
//   node scripts/test-robots.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isNoCrawlHost } from '../lib/deployment.js';

let pass = 0;
const t = (name, fn) => {
  try { fn(); pass++; console.log(`  ok  ${name}`); }
  catch (e) { console.error(`FAIL  ${name}\n      ${e.message}`); process.exitCode = 1; }
};

delete process.env.BASE_DOMAIN;
t('production: dashboard and api are no-crawl', () => {
  assert.ok(isNoCrawlHost('dashboard.evenclo.com'));
  assert.ok(isNoCrawlHost('API.evenclo.com'));
});
t('production: event subdomains, apex, www and knowledge stay crawlable', () => {
  for (const h of ['acme.evenclo.com', 'evenclo.com', 'www.evenclo.com', 'knowledge.evenclo.com', 'app.evenclo.com', '', undefined]) {
    assert.ok(!isNoCrawlHost(h), String(h));
  }
});
t('production: a lookalike host is not matched', () => {
  assert.ok(!isNoCrawlHost('dashboard.evenclo.com.evil.test'));
});
t('staging: every host on the staging base is no-crawl', () => {
  process.env.BASE_DOMAIN = 'dev.evenclo.com';
  for (const h of ['dashboard.dev.evenclo.com', 'api.dev.evenclo.com', 'acme.dev.evenclo.com', 'dev.evenclo.com']) {
    assert.ok(isNoCrawlHost(h), h);
  }
  assert.ok(!isNoCrawlHost('acme.evenclo.com'));
  delete process.env.BASE_DOMAIN;
});
t('server.js answers /robots.txt through the helper, with Disallow: /', () => {
  const src = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
  assert.match(src, /app\.get\('\/robots\.txt'[\s\S]{0,200}isNoCrawlHost\(req\.hostname\)[\s\S]{0,200}User-agent: \*\nDisallow: \/\n/);
});

console.log(`\n${pass} passed${process.exitCode ? ', with failures above' : ''}\n`);
