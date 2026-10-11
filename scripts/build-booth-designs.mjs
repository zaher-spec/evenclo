// Export the stands drawn in booth-designs.html to booths/<key>-stand.glb.
//   node scripts/build-booth-designs.mjs
// Prints each footprint for STAND_TYPES; then run test-booth-model.mjs.
import puppeteer from 'puppeteer';
import fs from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const browser = await puppeteer.launch({ headless: true, args: ['--allow-file-access-from-files', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const page = await browser.newPage();
page.on('pageerror', (e) => console.log('pageerror', e.message));
await page.goto(pathToFileURL(join(ROOT, 'scripts', 'booth-designs.html')).href, { waitUntil: 'load' });
await page.waitForFunction('window.__ready === true', { timeout: 60000 });
for (const key of ['corner', 'island', 'curve']) {
  const { b64, size } = await page.evaluate((k) => window.exportDesign(k), key);
  const out = join(ROOT, 'booths', `${key}-stand.glb`);
  fs.writeFileSync(out, Buffer.from(b64, 'base64'));
  console.log(`${key}: footprint [${size[0].toFixed(1)}, ${size[2].toFixed(1)}], ${size[1].toFixed(1)}m tall`);
}
await browser.close();
