// scripts/test-share-card.mjs — "I'm attending" posts (routes/share.js).
//
// Part 1 needs nothing: the card, the caption, X's character count, LinkedIn's
// little-text escaping, and the rule that sharing is invisible until an event
// switches it on AND a platform's keys exist.
//
// Part 2 walks the attendee's whole path — start → the platform's sign-in →
// callback → compose → card.png → post — against DATABASE_URL, with LinkedIn
// and X replaced by a fetch stub that checks what we send them. The card is
// rendered by the real Chromium. Skipped when DATABASE_URL is unset.
//
//   node scripts/test-share-card.mjs
//   DATABASE_URL=postgres://postgres@localhost:5433/evenclo node scripts/test-share-card.mjs
import crypto from 'node:crypto';
import assert from 'node:assert/strict';

process.env.JWT_SECRET ||= 'test-secret';
const { normalizeCard, cardHtml, fillCaption, xLength, X_MAX, linkedinText, FORMATS } = await import('../share-card.js');
const { shareOffer, issueShareGrant, shareLinkFor } = await import('../routes/share.js');
const { renderMergeTags } = await import('../email-templates.js');

let pass = 0;
const t = async (name, fn) => {
  try { await fn(); console.log('  ok  ' + name); pass++; }
  catch (e) { console.error('  FAIL ' + name + '\n       ' + (e.stack || e.message).split('\n').slice(0, 3).join('\n       ')); process.exitCode = 1; }
};

console.log('\nthe card');
await t('an empty design is a disabled, square, fully-defaulted card', () => {
  const c = normalizeCard(null);
  assert.equal(c.enabled, false); assert.equal(c.format, 'square');
  assert.equal(c.photo.x, 50); assert.ok(c.caption.en.includes('{{event_title}}'));
});
await t('out-of-range and hostile values are clamped, not trusted', () => {
  const c = normalizeCard({ enabled: 'yes', format: 'poster', photo: { x: 900, size: -4, ring_color: 'red;}' },
    name: { color: 'url(x)', align: 'justify', weight: 950 }, background_color: '#12' });
  assert.equal(c.enabled, false, 'only a real true enables');
  assert.equal(c.format, 'square'); assert.equal(c.photo.x, 100); assert.equal(c.photo.size, 5);
  assert.equal(c.photo.ring_color, '#ffffff'); assert.equal(c.name.color, '#ffffff');
  assert.equal(c.name.align, 'center'); assert.equal(c.name.weight, 800); assert.equal(c.background_color, '#624185');
});
await t('a name is text, never markup', () => {
  const h = cardHtml({}, { name: '<img src=x onerror=alert(1)>' });
  assert.ok(!h.includes('<img src=x'), 'escaped');
  assert.ok(h.includes('&lt;img src=x onerror=alert(1)&gt;'));
});
await t('the card is exactly the format size', () => {
  assert.ok(cardHtml({ format: 'landscape' }).includes(`width:${FORMATS.landscape.w}px;height:${FORMATS.landscape.h}px`));
});
await t('a font name cannot break out of the stylesheet', () => {
  const h = cardHtml({}, { font: "Inter'}</style><script>x()</script>" });
  assert.ok(!h.includes('<script>x()'));
});

console.log('\nthe caption');
await t('vars are filled; unknown ones are left as typed', () => {
  assert.equal(fillCaption('At {{event_title}} {{ venue }} {{nope}}', { event_title: 'Expo', venue: 'Cairo' }), 'At Expo Cairo {{nope}}');
});
await t("X's count: Latin and Arabic 1, emoji 2, any URL 23", () => {
  assert.equal(xLength('abc'), 3);
  assert.equal(xLength('مرحبا'), 5);
  assert.equal(xLength('🎟'), 2);
  assert.equal(xLength('see https://a-very-long-subdomain.evenclo.com/register?x=1'), 4 + 23);
  assert.equal(X_MAX, 280);
});
await t('LinkedIn: markup characters are escaped, #tags become hashtags', () => {
  assert.equal(linkedinText('Hi (all) @you #Expo2026 *'), 'Hi \\(all\\) \\@you {hashtag|\\#|Expo2026} \\*');
  assert.equal(linkedinText('نلتقي #معرض_القاهرة'), 'نلتقي {hashtag|\\#|معرض_القاهرة}');
});

console.log('\nwhen sharing is offered');
const keys = ['LINKEDIN_CLIENT_ID', 'LINKEDIN_CLIENT_SECRET', 'X_CLIENT_ID', 'X_CLIENT_SECRET', 'PAYMENT_ENC_KEY'];
const saved = Object.fromEntries(keys.map(k => [k, process.env[k]]));
const setEnv = (o) => { for (const k of keys) { if (o[k] === undefined) delete process.env[k]; else process.env[k] = o[k]; } };
const ENC = crypto.randomBytes(32).toString('hex');
const on = { id: 'e1', share_card: { enabled: true } };
await t('no keys → nothing offered, no grant issued', () => {
  setEnv({ PAYMENT_ENC_KEY: ENC });
  assert.equal(shareOffer(on), null); assert.equal(issueShareGrant(on, 'r1', 'en'), null);
});
await t('X keys only → X is the only button', () => {
  setEnv({ PAYMENT_ENC_KEY: ENC, X_CLIENT_ID: 'x', X_CLIENT_SECRET: 's' });
  assert.deepEqual(shareOffer(on).providers.map(p => p.id), ['x']);
  assert.ok(issueShareGrant(on, 'r1', 'en'));
});
await t('keys but the event has it off → nothing', () => {
  setEnv({ PAYMENT_ENC_KEY: ENC, X_CLIENT_ID: 'x', X_CLIENT_SECRET: 's' });
  assert.equal(shareOffer({ id: 'e1', share_card: { enabled: false } }), null);
  assert.equal(shareOffer({ id: 'e1', share_card: null }), null);
});
await t('only a confirmed registration gets a grant', () => {
  setEnv({ PAYMENT_ENC_KEY: ENC, X_CLIENT_ID: 'x', X_CLIENT_SECRET: 's' });
  assert.ok(issueShareGrant(on, 'r1', 'en', 'confirmed'));
  assert.equal(issueShareGrant(on, 'r1', 'en', 'pending'), null);
});
await t('email link: on the event site, carrying ?t=, only when sharing is on', () => {
  setEnv({ PAYMENT_ENC_KEY: ENC, X_CLIENT_ID: 'x', X_CLIENT_SECRET: 's' });
  const ev = { ...on, slug: 'expo' };
  assert.equal(shareLinkFor(ev, 'Q 1'), 'https://expo.evenclo.com/share?t=Q%201');
  assert.equal(shareLinkFor({ ...ev, share_card: null }, 'Q1'), null);
  assert.equal(renderMergeTags('go: {{share_link}}', { qr_code: 'Q1' }, ev), 'go: https://expo.evenclo.com/share?t=Q1');
  assert.equal(renderMergeTags('go: {{ share_link }}', { qr_code: 'Q1' }, { ...ev, share_card: null }), 'go: ', 'blank when off');
});
await t('keys but no encryption key → nothing (the token would have nowhere safe to live)', () => {
  setEnv({ X_CLIENT_ID: 'x', X_CLIENT_SECRET: 's' });
  assert.equal(shareOffer(on), null);
});
setEnv(saved);

// ── Part 2: the whole path, with the platforms stubbed ──────────────────────
if (!process.env.DATABASE_URL) {
  console.log(`\n${pass} passed (flow skipped: set DATABASE_URL to run it)`);
} else {
  const express = (await import('express')).default;
  const cookieParser = (await import('cookie-parser')).default;
  const pg = (await import('pg')).default;
  const { default: shareRoutes } = await import('../routes/share.js');
  setEnv({ PAYMENT_ENC_KEY: ENC, LINKEDIN_CLIENT_ID: 'li', LINKEDIN_CLIENT_SECRET: 'lis', X_CLIENT_ID: 'xid', X_CLIENT_SECRET: 'xs' });
  const PORT = 4617;
  process.env.DASHBOARD_ORIGIN = `http://localhost:${PORT}`;
  process.env.ALLOW_EVENT_ID_HEADER = '1';   // /share resolves the event by header on localhost

  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  const { rows: [ev] } = await pool.query(`SELECT * FROM events WHERE slug = 'payment-test'`);
  const before = ev.share_card;
  await pool.query(`UPDATE events SET share_card = $1 WHERE id = $2`, [JSON.stringify({ enabled: true, format: 'landscape',
    caption: { en: 'Going to {{event_title}}! {{event_link}} #Expo', ar: '' } }), ev.id]);
  const { rows: [reg] } = await pool.query(
    `INSERT INTO registrants (event_id, email, full_name, status, qr_code) VALUES ($1, $2, 'Share Tester', 'confirmed', $3) RETURNING id, qr_code`,
    [ev.id, `share-${Date.now()}@test.local`, crypto.randomUUID()]);

  // The platforms. Each handler asserts on what we send and answers like the
  // real API would.
  const PNG_1PX = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const seen = [];
  let expectChallenge = null;
  const realFetch = globalThis.fetch;
  const json = (o, status = 200, headers = {}) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json', ...headers } });
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input instanceof URL ? input : input.url || input);
    if (url.startsWith(`http://localhost:${PORT}`)) return realFetch(input, init);
    seen.push({ url, init });
    const body = init.body;
    const auth = (init.headers || {}).Authorization || (init.headers || {}).authorization;
    // X
    if (url === 'https://api.x.com/2/oauth2/token') {
      const p = new URLSearchParams(String(body));
      assert.equal(auth, 'Basic ' + Buffer.from('xid:xs').toString('base64'), 'confidential client');
      assert.equal(crypto.createHash('sha256').update(p.get('code_verifier')).digest('base64url'), expectChallenge, 'PKCE verifier matches');
      assert.equal(p.get('redirect_uri'), `http://localhost:${PORT}/share/callback/x`);
      return json({ access_token: 'x-token' });
    }
    if (url.startsWith('https://api.x.com/2/users/me')) {
      assert.equal(auth, 'Bearer x-token');
      return json({ data: { id: '42', name: 'Omar Hassan', username: 'omar', profile_image_url: 'https://pbs.twimg.com/profile_images/1/a_normal.png' } });
    }
    if (url === 'https://pbs.twimg.com/profile_images/1/a_400x400.png') return new Response(PNG_1PX, { headers: { 'content-type': 'image/png' } });
    if (url === 'https://api.x.com/2/media/upload') {
      assert.ok(body instanceof FormData);
      const f = body.get('media');
      const bytes = Buffer.from(await f.arrayBuffer());
      assert.equal(bytes.subarray(1, 4).toString(), 'PNG', 'a real PNG is uploaded');
      return json({ data: { id: 'm1' } });
    }
    if (url === 'https://api.x.com/2/tweets') {
      const b = JSON.parse(body);
      assert.deepEqual(b.media, { media_ids: ['m1'] });
      return json({ data: { id: '999', text: b.text } }, 201);
    }
    // LinkedIn
    if (url === 'https://www.linkedin.com/oauth/v2/accessToken') return json({ access_token: 'li-token' });
    if (url === 'https://api.linkedin.com/v2/userinfo') return json({ sub: 'abc', name: 'Laila Mansour', picture: 'https://media.licdn.com/dms/image/p.png' });
    if (url === 'https://media.licdn.com/dms/image/p.png') return new Response(PNG_1PX, { headers: { 'content-type': 'image/png' } });
    if (url === 'https://api.linkedin.com/rest/images?action=initializeUpload') {
      assert.equal(JSON.parse(body).initializeUploadRequest.owner, 'urn:li:person:abc');
      assert.ok(init.headers['LinkedIn-Version']);
      return json({ value: { uploadUrl: 'https://www.linkedin.com/dms-uploads/up1', image: 'urn:li:image:I1' } });
    }
    if (url === 'https://www.linkedin.com/dms-uploads/up1') return new Response('', { status: 201 });
    if (url === 'https://api.linkedin.com/rest/posts') {
      const b = JSON.parse(body);
      assert.equal(b.author, 'urn:li:person:abc'); assert.equal(b.content.media.id, 'urn:li:image:I1');
      return new Response('', { status: 201, headers: { 'x-restli-id': 'urn:li:share:7' } });
    }
    if (url === 'https://mandrillapp.com/api/1.0/messages/send.json') return json([{ status: 'sent' }]);
    throw new Error('unexpected outbound fetch: ' + url);
  };

  const app = express(); app.use(express.json()); app.use(cookieParser()); app.use(shareRoutes(pool));
  const srv = app.listen(PORT);
  const B = `http://localhost:${PORT}`;
  const cookieJar = (res, jar = {}) => {
    for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const [k, v] = kv.split('='); if (v) jar[k] = v; else delete jar[k]; }
    return jar;
  };
  const cookieHeader = (jar) => Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
  const { rows: [evOn] } = await pool.query(`SELECT * FROM events WHERE id = $1`, [ev.id]);
  const grant = issueShareGrant(evOn, reg.id, 'en');

  async function signIn(provider) {
    const s = await fetch(`${B}/share/start/${provider}?g=${encodeURIComponent(grant)}`, { redirect: 'manual' });
    assert.equal(s.status, 302, 'start redirects to the platform');
    const loc = new URL(s.headers.get('location'));
    const jar = cookieJar(s);
    if (provider === 'x') expectChallenge = loc.searchParams.get('code_challenge');
    const cb = await fetch(`${B}/share/callback/${provider}?code=CODE&state=${encodeURIComponent(loc.searchParams.get('state'))}`,
      { redirect: 'manual', headers: { cookie: cookieHeader(jar) } });
    assert.equal(cb.status, 302, 'callback → compose: ' + (cb.status !== 302 ? await cb.text() : ''));
    assert.equal(cb.headers.get('location'), '/share/compose');
    return { jar: cookieJar(cb, jar), loc };
  }

  console.log('\nthe attendee\'s path (platforms stubbed, card rendered by Chromium)');
  await t('without a grant, start refuses', async () => {
    const r = await fetch(`${B}/share/start/x?g=nope`, { redirect: 'manual' });
    assert.equal(r.status, 400);
  });
  await t('X: authorize URL carries PKCE S256 and our callback', async () => {
    const s = await fetch(`${B}/share/start/x?g=${encodeURIComponent(grant)}`, { redirect: 'manual' });
    const u = new URL(s.headers.get('location'));
    assert.equal(u.origin + u.pathname, 'https://x.com/i/oauth2/authorize');
    assert.equal(u.searchParams.get('code_challenge_method'), 'S256');
    assert.ok(u.searchParams.get('scope').includes('media.write'));
    assert.equal(u.searchParams.get('redirect_uri'), `${B}/share/callback/x`);
  });
  await t('a callback without this browser\'s nonce cookie is refused (login CSRF)', async () => {
    const s = await fetch(`${B}/share/start/x?g=${encodeURIComponent(grant)}`, { redirect: 'manual' });
    const state = new URL(s.headers.get('location')).searchParams.get('state');
    const r = await fetch(`${B}/share/callback/x?code=C&state=${encodeURIComponent(state)}`, { redirect: 'manual' });
    assert.equal(r.status, 400);
  });
  await t('declining on the platform posts nothing', async () => {
    const s = await fetch(`${B}/share/start/x?g=${encodeURIComponent(grant)}`, { redirect: 'manual' });
    const state = new URL(s.headers.get('location')).searchParams.get('state');
    const r = await fetch(`${B}/share/callback/x?error=access_denied&state=${encodeURIComponent(state)}`,
      { redirect: 'manual', headers: { cookie: cookieHeader(cookieJar(s)) } });
    assert.equal(r.status, 200); assert.ok((await r.text()).includes('Nothing was posted'));
  });

  let xJar;
  await t('X: sign-in → compose shows their name and the filled caption', async () => {
    ({ jar: xJar } = await signIn('x'));
    const html = await (await fetch(`${B}/share/compose`, { headers: { cookie: cookieHeader(xJar) } })).text();
    assert.ok(html.includes('Omar Hassan') && html.includes('@omar'));
    assert.ok(html.includes(`Going to ${ev.title}!`), 'caption filled');
    assert.ok(!html.includes('x-token'), 'the token never reaches the page');
  });
  await t('X: card.png is a real PNG of the landscape format', async () => {
    const r = await fetch(`${B}/share/card.png`, { headers: { cookie: cookieHeader(xJar) } });
    const buf = Buffer.from(await r.arrayBuffer());
    assert.equal(r.headers.get('content-type'), 'image/png');
    assert.equal(buf.readUInt32BE(16), 1200); assert.equal(buf.readUInt32BE(20), 675);
  });
  await t('X: a caption over 280 is refused before any call to X', async () => {
    const n = seen.length;
    const r = await fetch(`${B}/share/post`, { method: 'POST', headers: { cookie: cookieHeader(xJar), 'content-type': 'application/json' },
      body: JSON.stringify({ caption: 'a'.repeat(281) }) });
    assert.equal(r.status, 400); assert.equal(seen.length, n);
  });
  await t('X: post uploads the card, tweets the edited caption, records the share', async () => {
    const r = await fetch(`${B}/share/post`, { method: 'POST', headers: { cookie: cookieHeader(xJar), 'content-type': 'application/json' },
      body: JSON.stringify({ caption: 'See you there #Expo' }) });
    const d = await r.json();
    assert.equal(r.status, 200, JSON.stringify(d));
    assert.equal(d.url, 'https://x.com/omar/status/999');
    const tw = seen.find(s => s.url === 'https://api.x.com/2/tweets');
    assert.equal(JSON.parse(tw.init.body).text, 'See you there #Expo', 'X gets the caption as typed');
    const { rows } = await pool.query(`SELECT * FROM social_shares WHERE registrant_id = $1 AND provider = 'x'`, [reg.id]);
    assert.equal(rows.length, 1); assert.equal(rows[0].post_url, d.url);
    xJar = cookieJar(r, xJar);
  });
  await t('after posting, the session is gone', async () => {
    const r = await fetch(`${B}/share/post`, { method: 'POST', headers: { cookie: cookieHeader(xJar), 'content-type': 'application/json' },
      body: JSON.stringify({ caption: 'again' }) });
    assert.equal(r.status, 401);
  });
  await t('LinkedIn: sign-in, post with escaped commentary and the image urn', async () => {
    const { jar, loc } = await signIn('linkedin');
    assert.equal(loc.searchParams.get('scope'), 'openid profile w_member_social');
    const r = await fetch(`${B}/share/post`, { method: 'POST', headers: { cookie: cookieHeader(jar), 'content-type': 'application/json' },
      body: JSON.stringify({ caption: 'Going (finally) #Expo' }) });
    const d = await r.json();
    assert.equal(r.status, 200, JSON.stringify(d));
    assert.equal(d.url, 'https://www.linkedin.com/feed/update/urn:li:share:7/');
    const p = seen.find(s => s.url === 'https://api.linkedin.com/rest/posts');
    assert.equal(JSON.parse(p.init.body).commentary, 'Going \\(finally\\) {hashtag|\\#|Expo}');
  });
  await t('only the platforms\' own photo hosts were fetched', () => {
    const hosts = new Set(seen.map(s => new URL(s.url).hostname));
    for (const h of hosts) assert.ok(['mandrillapp.com', 'api.x.com', 'pbs.twimg.com', 'www.linkedin.com', 'api.linkedin.com', 'media.licdn.com'].includes(h), h);
  });

  console.log('\nfrom the confirmation email');
  const hdr = { 'X-Event-ID': ev.id };
  await t('/share?t= swaps the ticket code for buttons and a fresh grant', async () => {
    const r = await fetch(`${B}/share?t=${encodeURIComponent(reg.qr_code)}`, { headers: hdr });
    const html = await r.text();
    assert.equal(r.status, 200);
    const g = JSON.parse(html.match(/evcShare\(document\.getElementById\('share'\), ("[^"]+")\)/)[1]);
    assert.ok(!html.includes(reg.qr_code), 'the ticket code is not echoed into the page');
    const s = await fetch(`${B}/share/start/x?g=${encodeURIComponent(g)}`, { redirect: 'manual' });
    assert.equal(s.status, 302, 'that grant opens the X sign-in');
  });
  await t('/share with an unknown code shows no buttons', async () => {
    const r = await fetch(`${B}/share?t=nope`, { headers: hdr });
    const html = await r.text();
    assert.equal(r.status, 404); assert.ok(!html.includes('id="share"') && html.includes('Sharing is not available'));
  });
  await t('/share for a registration awaiting approval shows no buttons', async () => {
    await pool.query(`UPDATE registrants SET status = 'pending' WHERE id = $1`, [reg.id]);
    const r = await fetch(`${B}/share?t=${encodeURIComponent(reg.qr_code)}`, { headers: hdr });
    await pool.query(`UPDATE registrants SET status = 'confirmed' WHERE id = $1`, [reg.id]);
    assert.equal(r.status, 404);
  });
  await t('the built-in confirmation email carries the share link', async () => {
    process.env.MANDRILL_API_KEY = 'test';
    const { sendConfirmationEmail } = await import('../email.js');
    await sendConfirmationEmail({ toEmail: 'a@test.local', toName: 'A', qrCodeValue: reg.qr_code, eventTitle: 'T',
      shareLink: shareLinkFor(evOn, reg.qr_code) });
    const sent = seen.filter(x => x.url.includes('mandrillapp')).pop();
    const html = JSON.parse(sent.init.body).message.html;
    assert.ok(html.includes(`/share?t=${encodeURIComponent(reg.qr_code)}`), 'link present');
    assert.ok(html.includes('Tell your network you are going'));
    delete process.env.MANDRILL_API_KEY;
  });

  srv.close();
  globalThis.fetch = realFetch;
  await pool.query(`DELETE FROM registrants WHERE id = $1`, [reg.id]);
  await pool.query(`UPDATE events SET share_card = $1 WHERE id = $2`, [before, ev.id]);
  await pool.end();
  setEnv(saved);
  console.log(`\n${pass} passed`);
}
