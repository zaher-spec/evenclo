// Recaptures the company-profile screenshots that need demo content shown
// whole: the landing page, the registration form, a finished invitation, a
// designed badge and the 3D hall. Same rules as scripts/kb-shots.mjs: a LOCAL
// server only, holding the demo event, with an owner session signed here.
//
//   JWT_SECRET=test-secret DATABASE_URL=postgres://postgres@localhost:5433/evenclo \
//     node docs/company-profile/shots.mjs [--only name]
import pg from 'pg';
import jwt from 'jsonwebtoken';
import puppeteer from 'puppeteer';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderInvitationEmailHtml, inviteUrls } from '../../invitations.js';
import { renderBadge } from '../../badges.js';
import http from 'node:http';

// fetch() drops a custom Host header, and Host is all resolveEvent() reads.
const forward = (req, u) => new Promise((resolve, reject) => {
  const r = http.request({ host: '127.0.0.1', port: PORT, path: u.pathname + u.search, method: req.method(),
    headers: { ...req.headers(), host: u.host } }, (res) => {
    const chunks = []; res.on('data', (c) => chunks.push(c));
    res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
  });
  r.on('error', reject); const d = req.postData(); if (d) r.write(d); r.end();
});

const DIR = dirname(fileURLToPath(import.meta.url));
const IMG = (f) => join(DIR, 'img', f);
const PORT = 3999, SLUG = 'demo-cairo-medtech';
const ONLY = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : '';
const DASH = 'http://dashboard.evenclo.com', SITE = `http://${SLUG}.evenclo.com`;
const OURS = /^https?:\/\/([a-z0-9-]+\.)*evenclo\.com(:\d+)?\//i;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const { rows: [ev] } = await pool.query('SELECT * FROM events WHERE slug = $1', [SLUG]);
const { rows: [owner] } = await pool.query(`SELECT id, tenant_id, role FROM users WHERE tenant_id = $1 AND role = 'owner' ORDER BY id LIMIT 1`, [ev.tenant_id]);
const token = jwt.sign({ type: 'tenant_user', id: owner.id, tenant_id: owner.tenant_id, role: owner.role, aud: 'evenclo:tenant_user' }, process.env.JWT_SECRET, { expiresIn: '2h' });

const browser = await puppeteer.launch({ headless: true, args: ['--lang=en-GB', '--font-render-hinting=none', '--enable-unsafe-swiftshader'] });

// Stand logos: the demo seeds them from a public avatar service that rate-limits
// a run like this into broken images (and blank 3D fascias). Each one is drawn
// here instead, as a monogram in the company's colour, so every stand shows one.
const PALETTE = ['#624185', '#E8722C', '#0E7490', '#15803D', '#B42318', '#1D4ED8', '#9D174D', '#0F766E', '#A16207'];
let painter; const logoCache = new Map();
async function logoPng(name) {
  if (logoCache.has(name)) return logoCache.get(name);
  painter = painter || await browser.newPage();
  const words = name.replace(/[^A-Za-z ]/g, '').split(/\s+/).filter(Boolean);
  const initials = (words[0][0] + (words[1] ? words[1][0] : words[0][1] || '')).toUpperCase();
  const color = PALETTE[[...name].reduce((a, c) => a + c.charCodeAt(0), 0) % PALETTE.length];
  const b64 = await painter.evaluate((initials, color, word) => {
    const c = document.createElement('canvas'); c.width = c.height = 256; const g = c.getContext('2d');
    g.fillStyle = color; g.beginPath(); g.roundRect(0, 0, 256, 256, 36); g.fill();
    g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.font = '700 108px Arial, sans-serif'; g.fillText(initials, 128, 112);
    g.font = '600 26px Arial, sans-serif'; g.globalAlpha = .85; g.fillText(word.toUpperCase(), 128, 200);
    return c.toDataURL('image/png').split(',')[1];
  }, initials, color, words[0]);
  const buf = Buffer.from(b64, 'base64'); logoCache.set(name, buf); return buf;
}

async function newPage(width, height, scale = 2) {
  const page = await (await browser.createBrowserContext()).newPage();
  await page.setViewport({ width, height, deviceScaleFactor: scale });
  await page.setRequestInterception(true);
  page.on('request', async (req) => {
    if (/api\.dicebear\.com\/[^/]+\/shapes\//.test(req.url())) {
      const seed = new URL(req.url()).searchParams.get('seed') || 'Stand'; if (process.env.DEBUG_LOGOS) console.log('logo', seed);
      return req.respond({ status: 200, contentType: 'image/png', headers: { 'access-control-allow-origin': '*' }, body: await logoPng(seed) });
    }
    if (!OURS.test(req.url())) return req.continue();
    const u = new URL(req.url());
    try {
      const r = await forward(req, u);
      const headers = {};
      for (const [k, v] of Object.entries(r.headers)) if (k !== 'content-encoding' && k !== 'content-length') headers[k] = Array.isArray(v) ? v.join(', ') : v;
      await req.respond({ status: r.status, headers, body: r.body });
    } catch { req.abort().catch(() => {}); }
  });
  await page.setCookie({ name: 'evenclo_session', value: token, domain: '.evenclo.com', path: '/' });
  if (process.env.DEBUG_LOGOS) page.on('console', (m) => console.log('console', m.text().slice(0, 160)));
  page.on('dialog', (d) => d.dismiss().catch(() => {}));
  return page;
}
const open = async (page, url) => { await page.goto(url, { waitUntil: 'networkidle0', timeout: 90000 }); await page.evaluate(() => document.fonts.ready); await wait(800); };
// Lazy sections and images below the fold only load once scrolled to.
const scrollThrough = (page) => page.evaluate(async () => {
  for (let y = 0; y < document.body.scrollHeight; y += 500) { window.scrollTo(0, y); await new Promise((r) => setTimeout(r, 120)); }
  window.scrollTo(0, 0);
});

const SHOTS = {
  // The whole public landing page, top to bottom.
  async 'landing-full.jpg'() {
    const page = await newPage(1440, 900, 1);
    await open(page, SITE + '/'); await scrollThrough(page); await wait(1500);
    await page.screenshot({ path: IMG('landing-full.jpg'), fullPage: true, type: 'jpeg', quality: 88 });
  },
  // The same site on a phone, for the cover.
  async 'landing-mobile.jpg'() {
    const page = await newPage(390, 844, 3);
    await open(page, SITE + '/'); await wait(1200);
    await page.screenshot({ path: IMG('landing-mobile.jpg'), type: 'jpeg', quality: 88 });
  },
  async 'page-editor.jpg'() {
    const page = await newPage(1800, 1125, 1);
    await open(page, `${DASH}/page-editor.html?event=${ev.id}`); await wait(2500);
    await page.screenshot({ path: IMG('page-editor.jpg'), type: 'jpeg', quality: 90 });
  },
  // The registration form as an attendee sees it.
  async 'register-form.jpg'() {
    const page = await newPage(1200, 900, 1.5);
    await open(page, SITE + '/register'); await wait(1000);
    // The form opens on the attendee-type picker; a delegate is the usual case.
    await page.evaluate(() => { const c = [...document.querySelectorAll('*')].find((e) => e.children.length < 4 && /^s*Delegates*$/.test(e.firstElementChild?.textContent || '')); (c?.closest('button,[role=button],.type-card,label,div') || c)?.click(); });
    await wait(1500);
    // Then a ticket, then on to the questions themselves.
    const clickText = (re) => page.evaluate((src) => { const r = new RegExp(src); const el = [...document.querySelectorAll('button, [role=button], .ticket, label, div')].reverse().find((e) => r.test(e.textContent.trim()) && e.offsetParent); el?.click(); return !!el; }, re);
    await clickText('^Standard Delegate'); await wait(500);
    await clickText('^Continue'); await wait(1800);
    await page.screenshot({ path: IMG('register-form.jpg'), fullPage: true, type: 'jpeg', quality: 88 });
  },
  // The same form where attendees meet it: in the landing page's registration
  // section, over that section's background image.
  async 'register-bg.jpg'() {
    // Shown with a light event palette; the demo's own dark one is put back after.
    const { rows: [was] } = await pool.query('SELECT bg_color, surface_color, text_color, accent_color FROM events WHERE id = $1', [ev.id]);
    await pool.query("UPDATE events SET bg_color = '#F7F5FA', surface_color = '#FFFFFF', text_color = '#1A1523', accent_color = '#D9601A' WHERE id = $1", [ev.id]);
    try {
    const page = await newPage(1440, 900, 1.5);
    await open(page, SITE + '/'); await scrollThrough(page); await wait(1500);
    const sec = await page.evaluateHandle(() => [...document.querySelectorAll('[style*="picsum.photos/id/193"]')][0]);
    await sec.evaluate((el) => el.scrollIntoView({ block: 'start' })); await wait(1500);
    const frame = (await sec.$('iframe')) && await (await sec.$('iframe')).contentFrame();
    if (frame) {
      await frame.waitForSelector('.erf-type-card', { timeout: 20000 }).catch(() => {}); await wait(800);
      await frame.evaluate(() => [...document.querySelectorAll('.erf-type-card')].find((c) => /^s*Delegate/.test(c.textContent))?.click());
      await wait(1500);
      const clickText = (re) => frame.evaluate((src) => { const r = new RegExp(src); const el = [...document.querySelectorAll('button, [role=button], .ticket, label, div')].reverse().find((e) => r.test(e.textContent.trim()) && e.offsetParent); el?.click(); return !!el; }, re);
      await clickText('^Delegate'); await wait(800);
      await clickText('^Standard Delegate'); await wait(500);
      await clickText('^Continue'); await wait(2500);
    }
    // The site's sticky bar would sit over the section in a still.
    await page.evaluate(() => document.querySelectorAll('body *').forEach((e) => { const p = getComputedStyle(e).position; if (p === 'fixed' || p === 'sticky') e.style.visibility = 'hidden'; }));
    await sec.evaluate((el) => el.scrollIntoView({ block: 'start' })); await wait(800);
    await sec.screenshot({ path: IMG('register-bg.jpg'), type: 'jpeg', quality: 88 });
    } finally {
      await pool.query('UPDATE events SET bg_color = $2, surface_color = $3, text_color = $4, accent_color = $5 WHERE id = $1', [ev.id, was.bg_color, was.surface_color, was.text_color, was.accent_color]);
    }
  },
  // A finished invitation, through the product's own email renderer, with the
  // organiser's own designed buttons (the renderer then stands its pair down).
  async 'invitation.jpg'() {
    const urls = inviteUrls(ev, 'demo-invite');
    const hero = 'https://picsum.photos/seed/congress-hall-main/1200/630';
    const body = `
      <img src="${hero}" alt="" style="display:block;width:100%;height:210px;object-fit:cover;border-radius:12px;margin:6px 0 24px">
      <h1 style="font-size:26px;line-height:1.2;margin:0 0 12px;color:#2A1B3D">You are invited to ${ev.title}</h1>
      <p style="margin:0 0 14px">Dear Dr Nadia Fawzy,</p>
      <p style="margin:0 0 20px">We would be honoured to welcome you as our guest for three days of keynotes, workshops and meetings with the region's leading teams.</p>
      <table role="presentation" style="width:100%;border-collapse:collapse;margin:0 0 26px;font-size:14px">
        <tr><td style="padding:10px 0;border-top:1px solid #ece8f2;color:#6b6478;width:90px">When</td><td style="padding:10px 0;border-top:1px solid #ece8f2;font-weight:600">19 to 21 November 2026</td></tr>
        <tr><td style="padding:10px 0;border-top:1px solid #ece8f2;border-bottom:1px solid #ece8f2;color:#6b6478">Where</td><td style="padding:10px 0;border-top:1px solid #ece8f2;border-bottom:1px solid #ece8f2;font-weight:600">New Capital Convention Centre, Cairo</td></tr>
      </table>
      <a href="${urls.accept}" style="display:inline-block;background:#624185;color:#fff;text-decoration:none;font-weight:600;padding:14px 30px;border-radius:10px;margin-right:10px">Accept invitation</a>
      <a href="${urls.decline}" style="display:inline-block;background:#f4f2f8;color:#6b6478;text-decoration:none;font-weight:600;padding:14px 26px;border-radius:10px">Decline</a>
      <p style="margin:22px 0 0;font-size:13px;color:#6b6478">Accepting confirms your seat and sends your personal QR badge.</p>`;
    const page = await newPage(640, 900, 2);
    await page.setContent(renderInvitationEmailHtml(ev, body, urls), { waitUntil: 'networkidle0' });
    await page.screenshot({ path: IMG('invitation.jpg'), fullPage: true, type: 'jpeg', quality: 90 });
  },
  // The badge as it prints, through the product's own renderer.
  async 'badge.jpg'() {
    const { rows: [t] } = await pool.query(`SELECT * FROM badge_templates WHERE event_id = $1 AND name = 'Delegate badge'`, [ev.id]);
    const { rows: [r] } = await pool.query(
      `SELECT r.*, ty.name AS attendee_type_name FROM registrants r LEFT JOIN event_attendee_types ty ON ty.id = r.attendee_type_id
        WHERE r.event_id = $1 AND r.full_name = 'Ashraf Darwish'`, [ev.id]);
    const page = await newPage(600, 800, 3);
    await page.setContent(await renderBadge(t, r, ev), { waitUntil: 'networkidle0' });
    await page.evaluate(() => document.fonts.ready);
    const el = await page.$('.badge-card');
    await el.screenshot({ path: IMG('badge.jpg'), type: 'jpeg', quality: 92 });
  },
  async 'badge-designer.jpg'() {
    const page = await newPage(1800, 1125, 1);
    await open(page, `${DASH}/badge-designer.html?event=${ev.id}`); await wait(2500);
    // Open the designed template, previewed with a real attendee.
    const pick = (text) => page.evaluate((text) => {
      const sel = [...document.querySelectorAll('select')].find((x) => [...x.options].some((op) => op.textContent.trim().startsWith(text)));
      if (!sel) return false;
      sel.value = [...sel.options].find((op) => op.textContent.trim().startsWith(text)).value;
      sel.dispatchEvent(new Event('change', { bubbles: true })); return true;
    }, text);
    await pick('Delegate badge'); await wait(2500);
    await pick('Ashraf Darwish'); await wait(2500);
    await page.screenshot({ path: IMG('badge-designer.jpg'), type: 'jpeg', quality: 90 });
  },
  // The hall in 3D, with every stand's logo on its fascia.
  async 'floor3d.jpg'() {
    const page = await newPage(1800, 1125, 2);
    await open(page, SITE + '/floorplan');
    const b3 = await page.$('button[data-mode="3d"]'); if (b3) await b3.click();
    await wait(8000);
    // Logos hang on the upright fascias, which the default top-down view sees
    // edge-on: tilt down towards the aisles and step in, as a visitor would.
    const c = await page.$('canvas');
    const bx = await c.boundingBox(); const cx = bx.x + bx.width / 2, cy = bx.y + bx.height / 2;
    await page.mouse.move(cx, cy); await page.mouse.down();
    for (let i = 1; i <= 8; i++) await page.mouse.move(cx + i * 4, cy - i * 7);
    await page.mouse.up();
    for (let i = 0; i < 9; i++) { await page.mouse.wheel({ deltaY: -240 }); await wait(150); }
    await wait(6000);
    await (c || page).screenshot({ path: IMG('floor3d.jpg'), type: 'jpeg', quality: 90 });
  },
};

for (const [name, fn] of Object.entries(SHOTS)) {
  if (ONLY && !name.includes(ONLY)) continue;
  try { await fn(); console.log('ok  ', name); } catch (e) { console.log('FAIL', name, e.message); }
}
await browser.close(); await pool.end();
