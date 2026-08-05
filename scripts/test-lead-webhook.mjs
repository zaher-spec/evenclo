// The lead webhook takes a URL from an untrusted party (the exhibitor) and our
// server then fetches it. That is an SSRF hole unless it is fenced, so the fence
// gets a test. No database: validateWebhookUrl is pure.
//
//   node scripts/test-lead-webhook.mjs
import assert from 'assert';
import { validateWebhookUrl } from '../lead-retrieval.js';

let pass = 0;
const t = (name, fn) => {
  try { fn(); console.log('  ok  ' + name); pass++; }
  catch (e) { console.error('  FAIL ' + name + '\n       ' + e.message); process.exitCode = 1; }
};
const accepts = (u) => assert.ok(validateWebhookUrl(u).ok, `should accept ${u}`);
const refuses = (u) => assert.ok(!validateWebhookUrl(u).ok, `SSRF: should refuse ${u}`);

console.log('\nlead webhook URL guard');

t('a normal https hook is fine', () => {
  accepts('https://hooks.zapier.com/hooks/catch/1/abc');
  accepts('https://api.hubapi.com/webhooks/v1/x?key=abc');
});

t('empty clears the setting rather than erroring', () => {
  const r = validateWebhookUrl('');
  assert.ok(r.ok); assert.strictEqual(r.value, null);
});

t('plaintext http is refused', () => refuses('http://hooks.zapier.com/x'));

t('loopback and link-local are refused', () => {
  refuses('https://localhost/x');
  refuses('https://127.0.0.1/x');
  refuses('https://[::1]/x');
  // The one that actually matters on Cloud Run.
  refuses('https://169.254.169.254/computeMetadata/v1/');
  refuses('https://metadata.google.internal/computeMetadata/v1/');
});

t('RFC1918 space is refused', () => {
  refuses('https://10.0.0.5/x');
  refuses('https://192.168.1.9/x');
  refuses('https://172.16.4.4/x');
  refuses('https://172.31.255.1/x');
});

t('172.32+ is public and stays allowed', () => accepts('https://172.32.0.1/x'));

t('internal-looking names are refused', () => {
  refuses('https://db.internal/x');
  refuses('https://printer.local/x');
});

t('credentials in the host are refused', () => refuses('https://user:pw@evil.example/x'));

t('junk is refused', () => {
  refuses('not a url');
  refuses('javascript:alert(1)');
  refuses('file:///etc/passwd');
});

t('absurdly long URLs are refused', () => refuses('https://example.com/' + 'a'.repeat(600)));

console.log(`\n${pass} passed\n`);
