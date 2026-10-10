// Renders booth-illustration.html to img/booths-illustration.jpg.
//   node docs/company-profile/shots-booths.mjs
import puppeteer from 'puppeteer';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const DIR = dirname(fileURLToPath(import.meta.url));
const browser = await puppeteer.launch({ headless: true, args: ['--allow-file-access-from-files', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const page = await browser.newPage();
await page.setViewport({ width: 2400, height: 1500 });
page.on('pageerror', (e) => console.log('pageerror', e.message));
page.on('console', (m) => m.type() === 'error' && console.log('console', m.text()));
await page.goto(pathToFileURL(join(DIR, 'booth-illustration.html')).href, { waitUntil: 'load' });
await page.waitForFunction('window.__done === true', { timeout: 240000 });
await (await page.$('canvas')).screenshot({ path: join(DIR, 'img', 'booths-illustration.jpg'), type: 'jpeg', quality: 92 });
console.log('ok');
await browser.close();
