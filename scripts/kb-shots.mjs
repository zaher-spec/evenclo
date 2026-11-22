// scripts/kb-shots.mjs
// Takes the knowledge-base screenshots with headless Chromium, against a LOCAL
// server holding the demo event (scripts/seed-demo-event.mjs). Never point it
// at production: it signs its own owner session with JWT_SECRET.
//
//   JWT_SECRET=test-secret DATABASE_URL=... node scripts/kb-shots.mjs [--base http://localhost:3999] [--only attendees-] [--probe <url>]
//
// Output goes to kb/shots/<file>.png (gitignored, *.png). The alt text in each
// article is the instruction; scripts/kb-shots.manifest.mjs is how each one is
// reproduced, so a redesign is a re-run rather than an afternoon of cropping.
// Upload as kb/CAPTURE-LIST.md says.

import pg from 'pg';
import jwt from 'jsonwebtoken';
import puppeteer from 'puppeteer';
import { mkdirSync, existsSync } from 'node:fs';
import http from 'node:http';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { captureList } from '../kb-renderer.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (k, d) => (process.argv.includes(k) ? process.argv[process.argv.indexOf(k) + 1] : d);
// --manifest scripts/landing-shots.manifest.mjs --out kb/landing-shots takes the
// evenclo.com article screenshots with the same machinery.
const MANIFEST = arg('--manifest', null);
const OUT = join(ROOT, arg('--out', join('kb', 'shots')));
const { SHOTS } = await import(MANIFEST ? pathToFileURL(join(ROOT, MANIFEST)).href : './kb-shots.manifest.mjs');
const BASE = arg('--base', 'http://localhost:3999');
const ONLY = arg('--only', '');
const PROBE = arg('--probe', '');
const SLUG = process.env.DEMO_SLUG || 'demo-cairo-medtech';

if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(BASE)) {
  console.error('refusing: --base must be a local server');
  process.exit(1);
}
mkdirSync(OUT, { recursive: true });

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const { rows: [ev] } = await pool.query('SELECT id, tenant_id FROM events WHERE slug = $1', [SLUG]);
if (!ev) { console.error(`no event ${SLUG} — run scripts/seed-demo-event.mjs first`); process.exit(1); }
const { rows: [owner] } = await pool.query(
  // KB_AS=<email> signs in as that team member instead, to see a role's view.
  process.env.KB_AS
    ? `SELECT id, tenant_id, role FROM users WHERE tenant_id = $1 AND email = $2`
    : `SELECT id, tenant_id, role FROM users WHERE tenant_id = $1 AND role = 'owner' ORDER BY (email = $2) DESC, id LIMIT 1`,
  [ev.tenant_id, process.env.KB_AS || 'mona.saleh@example.com']);
const token = jwt.sign({ type: 'tenant_user', id: owner.id, tenant_id: owner.tenant_id, role: owner.role, aud: 'evenclo:tenant_user' },
  process.env.JWT_SECRET, { expiresIn: '2h' });

// Every *.evenclo.com name resolves to the LOCAL server inside this browser, so
// pages show the addresses an organizer really sees (dashboard.evenclo.com,
// <slug>.evenclo.com) and no request from a run can reach production.
const PORT = new URL(BASE).port || '80';
const DASH = 'http://dashboard.evenclo.com';
const SITE = `http://${SLUG}.evenclo.com`;
// A fake camera, treated as a secure origin, so the scanners draw a viewfinder
// rather than "camera unavailable".
const browser = await puppeteer.launch({ headless: true, args: [
  '--lang=en-GB', '--font-render-hinting=none',
  '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
  '--unsafely-treat-insecure-origin-as-secure=http://dashboard.evenclo.com,' + `http://${SLUG}.evenclo.com`,
] });
const OURS = /^https?:\/\/([a-z0-9-]+\.)*evenclo\.com(:\d+)?\//i;

// The exhibitor app's screens are a vendor's, not an organizer's: one stand's
// user, its own cookie and audience, on the event's own host.
async function exhibitorToken() {
  const { rows: [u] } = await pool.query(
    `SELECT eu.id, eu.exhibitor_id FROM exhibitor_users eu JOIN exhibitors x ON x.id = eu.exhibitor_id
      WHERE x.event_id = $1 AND x.status = 'active' ORDER BY (x.company_name = 'Harrow Devices') DESC, eu.id LIMIT 1`, [ev.id]);
  return jwt.sign({ sub: u.id, exhibitor_id: u.exhibitor_id, event_id: ev.id, type: 'exhibitor' },
    process.env.JWT_SECRET, { audience: 'exhibitor', expiresIn: '2h' });
}

async function newPage(width = 1440, height = 900, anon = false, as = null) {
  // Its own context per shot: an offline queue or a picked tab in localStorage
  // must not leak into the next screenshot.
  const page = await (await browser.createBrowserContext()).newPage();
  await page.setViewport({ width, height, deviceScaleFactor: 2 });
  // Chromium refuses --host-resolver-rules onto a port, so the swap is done
  // here: a request for our domain is answered by the local server with the
  // Host it asked for, which is all resolveEvent() reads.
  await page.setRequestInterception(true);
  page.on('request', async (req) => {
    if (!OURS.test(req.url())) return req.continue();
    const u = new URL(req.url());
    try {
      // node:http rather than fetch: fetch drops a Host header, and Host is how
      // the server knows an event's own pages from the dashboard.
      const r = await new Promise((ok, fail) => {
        const q = http.request({ host: '127.0.0.1', port: PORT, path: u.pathname + u.search, method: req.method(),
          headers: { ...req.headers(), host: u.host } }, (res) => {
          const chunks = []; res.on('data', c => chunks.push(c)); res.on('end', () => ok({ res, body: Buffer.concat(chunks) }));
        });
        q.on('error', fail);
        const body = ['GET', 'HEAD'].includes(req.method()) ? null : req.postData();
        if (body) q.write(body);
        q.end();
      });
      const headers = {};
      for (const [k, v] of Object.entries(r.res.headers)) if (k !== 'content-length' && v != null) headers[k] = Array.isArray(v) ? v.join(', ') : v;
      await req.respond({ status: r.res.statusCode, headers, body: r.body });
    } catch { req.abort().catch(() => {}); }
  });
  if (as === 'exhibitor') await page.setCookie({ name: 'evenclo_exhibitor', value: await exhibitorToken(), domain: `${SLUG}.evenclo.com`, path: '/' });
  else if (!anon) await page.setCookie({ name: 'evenclo_session', value: token, domain: '.evenclo.com', path: '/' });
  // Every dialog is dismissed so a confirm() never hangs a run, and a
  // dismissed confirm is also what keeps a stray Delete click harmless.
  page.on('dialog', d => d.dismiss().catch(() => {}));
  return page;
}

// Helpers handed to every manifest step.
const helpers = (page) => ({
  ev, pool, BASE,
  // '@/x' is a page on the event's own site; anything else is the dashboard.
  url: (p) => (p.startsWith('@') ? SITE + p.slice(1) : DASH + p).replace('{event}', ev.id).replace('{slug}', SLUG),
  wait: (ms) => new Promise(r => setTimeout(r, ms)),
  // Call BEFORE opening a scanner: the camera becomes a canvas showing a badge
  // with a QR code on a desk, instead of Chromium's green test pattern.
  async fakeCamera(label = 'Laila Naguib') {
    const QR = (await import('qrcode')).default;
    const qr = await QR.toDataURL('EVC-DEMO-' + label, { margin: 1, width: 360 });
    await page.evaluate((qr, label) => {
      const img = new Image(); img.src = qr;
      const c = document.createElement('canvas'); c.width = 1280; c.height = 720;
      const g = c.getContext('2d');
      const draw = () => {
        g.fillStyle = '#3b3f45'; g.fillRect(0, 0, 1280, 720);
        g.fillStyle = '#fff'; g.beginPath(); g.roundRect(530, 170, 220, 330, 12); g.fill();
        g.fillStyle = '#624185'; g.fillRect(530, 170, 220, 40);
        g.fillStyle = '#111'; g.font = 'bold 22px sans-serif'; g.textAlign = 'center'; g.fillText(label, 640, 250);
        g.font = '15px sans-serif'; g.fillStyle = '#555'; g.fillText('Delegate', 640, 274);
        // Slightly out of focus, as a badge is while it is still being raised to
        // the camera: the scanner must not decode it, or the shot is a result.
        if (img.complete) { g.filter = 'blur(4px)'; g.drawImage(img, 570, 300, 140, 140); g.filter = 'none'; }
        requestAnimationFrame(draw);
      };
      draw();
      const stream = c.captureStream(15);
      navigator.mediaDevices.getUserMedia = async () => stream;
    }, qr, label);
  },
  // Click the first visible element whose trimmed text matches.
  // Buttons and links win over anything else carrying the same words; among
  // the rest, the innermost match, so "Ashraf Darwish" clicks the cell and not
  // the whole table.
  async click(text, sel = 'button, a, [role=tab], summary') {
    const ok = await page.evaluate((text, sel) => {
      const vis = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
      const want = text.toLowerCase().replace(/\s+/g, ' ');
      const norm = e => e.textContent.trim().toLowerCase().replace(/\s+/g, ' ');
      const innermost = list => list.filter(e => !list.some(o => o !== e && e.contains(o)));
      const pri = [...document.querySelectorAll(sel)].filter(vis);
      const any = [...document.querySelectorAll('body *')].filter(vis);
      const el = pri.find(e => norm(e) === want)
        || innermost(any.filter(e => norm(e) === want))[0]
        || pri.find(e => norm(e).startsWith(want))
        || innermost(any.filter(e => norm(e).includes(want)))[0];
      if (el) { el.scrollIntoView({ block: 'center' }); el.click(); return true; }
      return false;
    }, text, sel);
    if (!ok) throw new Error(`no visible element with text "${text}"`);
    await new Promise(r => setTimeout(r, 600));
  },
});

// maxH trims a long element (a list of fifty booths) to its top.
async function shootEl(page, el, path, maxH) {
  if (!maxH) return el.screenshot({ path });
  await el.evaluate(e => e.scrollIntoView({ block: 'start' }));
  const b = await el.boundingBox();
  // boundingBox is viewport-relative; a clip is page-relative.
  const [sx, sy] = await page.evaluate(() => [scrollX, scrollY]);
  return page.screenshot({ path, clip: { x: b.x + sx, y: b.y + sy, width: b.width, height: Math.min(b.height, maxH) }, captureBeyondViewport: true });
}

async function shoot(page, file, clip, maxH) {
  const path = join(OUT, file);
  // { around: '#options-list', within: '#settings-col', above, below } crops a
  // band of a scrolling column: the column's width, the element's height plus
  // some context above (its label) and below (its add button).
  if (clip && clip.around) {
    const el = await page.$(clip.around);
    if (!el) throw new Error(`clip selector ${clip.around} not found`);
    await el.evaluate(e => e.scrollIntoView({ block: 'center' }));
    await new Promise(r => setTimeout(r, 300));
    const b = await el.boundingBox();
    const w = clip.within ? await (await page.$(clip.within)).boundingBox() : b;
    const top = Math.max(0, b.y - (clip.above ?? 40));
    await page.screenshot({ path, clip: { x: w.x, y: top, width: w.width, height: Math.min(900 - top, b.y + b.height + (clip.below ?? 40) - top) } });
    return;
  }
  // { heading: 'Who has swapped', height: 420 } crops from that heading down,
  // across its column, for pages whose sections are not boxed.
  if (clip && clip.heading) {
    const el = await page.evaluateHandle((t) => [...document.querySelectorAll('h1,h2,h3,h4')]
      .find(e => e.textContent.trim().toLowerCase().startsWith(t.toLowerCase()) && e.getBoundingClientRect().width > 0), clip.heading);
    if (!(await el.evaluate(e => !!e))) throw new Error(`no heading "${clip.heading}"`);
    // Room above it, or a page's sticky header lands on top of the heading.
    await el.evaluate(e => { e.scrollIntoView({ block: 'start' }); scrollBy(0, -100); });
    await new Promise(r => setTimeout(r, 300));
    const box = await el.evaluate(e => { const p = e.parentElement.getBoundingClientRect(), h = e.getBoundingClientRect(); return { x: p.x + scrollX, y: h.y + scrollY, w: p.width }; });
    await page.screenshot({ path, clip: { x: Math.max(0, box.x - 12), y: Math.max(0, box.y - 14), width: box.w + 24, height: clip.height || 420 } });
    return;
  }
  // { card: 'Send a campaign' } crops to the box around that heading.
  if (clip && clip.card) {
    const el = await page.evaluateHandle((t) => {
      const h = [...document.querySelectorAll('h1,h2,h3,h4,.card-title,.panel-title,legend')]
        .find(e => e.textContent.trim().toLowerCase().startsWith(t.toLowerCase()) && e.getBoundingClientRect().width > 0);
      return h && (h.closest('.card, .ov-card, .panel-card, section, fieldset, .box, .modal, .drawer') || h.parentElement);
    }, clip.card);
    if (!(await el.evaluate(e => !!e))) throw new Error(`no card headed "${clip.card}"`);
    await el.evaluate(e => e.scrollIntoView({ block: 'start' }));
    await shootEl(page, el.asElement(), path, maxH);
    return;
  }
  if (clip && typeof clip === 'string') {
    const el = await page.$(clip);
    if (!el) throw new Error(`clip selector ${clip} not found`);
    await shootEl(page, el, path, maxH);
  } else if (clip && typeof clip === 'object') {
    await page.screenshot({ path, clip });
  } else {
    await page.screenshot({ path });
  }
}

const SHEET = arg('--sheet', null);
if (SHEET !== null) {
  // A contact sheet of what is already on disk, for reviewing a batch at once.
  const { readdirSync, readFileSync } = await import('node:fs');
  const files = readdirSync(OUT).filter(f => f.endsWith('.png') && f !== '_sheet.png' && (SHEET.startsWith('_') || !f.startsWith('_')) && SHEET.split(',').some(s => f.includes(s))).sort();
  const cells = files.map(f => `<figure><img src="data:image/png;base64,${readFileSync(join(OUT, f)).toString('base64')}"><figcaption>${f}</figcaption></figure>`).join('');
  const page = await newPage(1600, 900);
  await page.setContent(`<style>body{margin:8px;font:12px sans-serif;display:grid;grid-template-columns:repeat(4,1fr);gap:8px;align-items:start}
    figure{margin:0;border:1px solid #ccc}img{width:100%;display:block}figcaption{padding:2px 4px;background:#eee}</style>${cells}`);
  await page.screenshot({ path: join(OUT, '_sheet.png'), fullPage: true });
  console.log(`sheet of ${files.length}`);
} else if (PROBE) {
  const page = await newPage();
  const h = helpers(page);
  await page.goto(h.url(PROBE), { waitUntil: 'networkidle2' });
  await h.wait(800);
  // --steps "Add attendee;Save" clicks each in turn, so a panel can be explored
  // before its manifest entry is written.
  for (const s of arg('--steps', '').split(';').filter(Boolean)) await h.click(s);
  await shoot(page, '_probe.png');
  const labels = await page.evaluate(() => [...document.querySelectorAll('button, a, [role=tab], .tab, summary')]
    .filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; })
    .map(e => e.textContent.trim().replace(/\s+/g, ' ').slice(0, 40)).filter(Boolean));
  console.log('wrote kb/shots/_probe.png\n' + [...new Set(labels)].join(' | '));
  // --text dumps what the page says, minus the shared sidebar.
  if (process.argv.includes('--text')) {
    console.log(await page.evaluate(() => {
      const out = [...document.querySelectorAll('a, button')].find(e => e.textContent.trim() === 'Sign out');
      const rail = out && out.closest('aside, nav, [class*="rail"], [class*="side"]');
      if (rail) rail.remove();
      return document.body.innerText;
    }));
  }
} else {
  const wanted = new Set(MANIFEST ? Object.keys(SHOTS) : captureList().map(s => s.file));
  const missing = [...wanted].filter(f => !SHOTS[f]);
  let ok = 0; const failed = [];
  for (const [file, spec] of Object.entries(SHOTS)) {
    if (ONLY && !ONLY.split(',').some(o => file.includes(o))) continue;
    const page = await newPage(spec.width, spec.height, spec.anon, spec.as);
    const h = helpers(page);
    try {
      await page.goto(h.url(spec.url), { waitUntil: 'networkidle2', timeout: 30000 });
      await h.wait(spec.settle ?? 900);
      // The floating assistant button sits over every page; only its own shots keep it.
      if (MANIFEST && !spec.keepAssistant) await page.addStyleTag({ content: '#eva-btn{display:none!important}' }).catch(() => {});
      if (spec.do) await spec.do(page, h);
      await shoot(page, file, spec.clip, spec.maxH);
      ok++;
    } catch (e) {
      failed.push(`${file}: ${e.message}`);
    } finally {
      await page.browserContext().close();
    }
  }
  console.log(`kb-shots: ${ok} written to kb/shots`);
  if (failed.length) console.log('failed:\n  ' + failed.join('\n  '));
  if (!ONLY && missing.length) console.log(`no manifest entry (${missing.length}):\n  ` + missing.join('\n  '));
  const stray = Object.keys(SHOTS).filter(f => !wanted.has(f));
  if (!ONLY && stray.length) console.log(`manifest entries no article uses: ${stray.join(', ')}`);
}

await browser.close();
await pool.end();
