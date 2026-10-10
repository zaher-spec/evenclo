// Renders profile.html to evenclo-company-profile.pdf, plus page PNGs with --png.
//   node docs/company-profile/build.mjs [--png]
import puppeteer from 'puppeteer';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { mkdirSync } from 'node:fs';

const DIR = dirname(fileURLToPath(import.meta.url));
const browser = await puppeteer.launch({ headless: true });
const page = await browser.newPage();
await page.goto(pathToFileURL(join(DIR, 'profile.html')).href, { waitUntil: 'networkidle0', timeout: 180000 });
await page.evaluateHandle('document.fonts.ready');
await page.pdf({ path: join(DIR, 'evenclo-company-profile.pdf'), format: 'A4', printBackground: true, preferCSSPageSize: true });
if (process.argv.includes('--png')) {
  mkdirSync(join(DIR, 'pages'), { recursive: true });
  await page.emulateMediaType('print');
  await page.setViewport({ width: 794, height: 1123, deviceScaleFactor: 1.5 });
  const pages = await page.$$('.page');
  for (let i = 0; i < pages.length; i++)
    await pages[i].screenshot({ path: join(DIR, 'pages', `page-${String(i + 1).padStart(2, '0')}.png`) });
  console.log(`${pages.length} pages`);
}
await browser.close();
