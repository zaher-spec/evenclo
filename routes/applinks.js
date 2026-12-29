// routes/applinks.js — the two well-known files, and the link the app opens.
//
// Mounted ABOVE resolveEvent in server.js, so all three answer on EVERY host:
// dashboard.evenclo.com, app.evenclo.com, and every event subdomain that exists
// or ever will. That is deliberate — serving the association files everywhere
// costs nothing and means the day we verify a second host, there is nothing to
// deploy.
//
// Note these cannot be static files: express.static('.') in server.js defaults
// dotfiles to 'ignore', so anything under /.well-known/ would 404.

import express from 'express';
import { assetLinks, appleAppSiteAssociation, APP_SCHEME } from '../app-links.js';
import { eventOrigin } from '../lib/deployment.js';
import { brandedApp, clientEventBySlug } from '../lib/client-hosts.js';

// On a client's own host: that client's app, or an empty row that vouches for
// nothing. Null on evenclo's hosts, where the app is evenclo's.
const hostApp = (req) => (req.clientHost ? brandedApp(req.clientHost.tenant_id) || {} : null);

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Where /o hands people when the app isn't in play. Rebuilt from the params
// rather than passed through as a whole URL, so this endpoint can only ever
// redirect INTO an evenclo event subdomain — an open redirect on a URL carrying
// someone's personal token would be a genuinely bad bug.
function destination({ e, d, t }) {
  const slug = String(e || '').trim().toLowerCase();
  if (!/^[a-z0-9-]{1,63}$/.test(slug)) return null;
  let path = String(d || '/');
  if (!path.startsWith('/') || path.startsWith('//')) path = '/';
  const url = eventOrigin(clientEventBySlug(slug) || { slug }, path);
  return t ? url + (path.includes('?') ? '&' : '?') + 't=' + encodeURIComponent(t) : url;
}

export default function appLinksRoutes() {
  const router = express.Router();

  // Must be served as application/json, and must not redirect. Apple fetches
  // this path with no extension, so it cannot be a .json file on disk.
  router.get('/.well-known/apple-app-site-association', (req, res) => {
    res.type('application/json').send(JSON.stringify(appleAppSiteAssociation(hostApp(req))));
  });

  router.get('/.well-known/assetlinks.json', (req, res) => {
    res.type('application/json').send(JSON.stringify(assetLinks(hostApp(req))));
  });

  // The link that goes in emails and WhatsApp once APP_LINK_HOST is set.
  //
  // When Android has verified the App Link, the OS intercepts before any
  // request is made and this handler never runs — the app just opens. So
  // everything here is the fallback path.
  router.get('/o', (req, res) => {
    const to = destination(req.query);
    if (!to) return res.status(400).send('That link is not valid.');

    // Only Android can have this app installed today, so only Android is worth
    // an interstitial. Everyone else gets a plain redirect and never sees this
    // hop — which is most attendees, and they must not pay for a feature that
    // cannot apply to them.
    const android = /Android/i.test(String(req.headers['user-agent'] || ''));
    const app = hostApp(req);
    if (!android || (app && !app.scheme)) return res.redirect(302, to);

    const t = String(req.query.t || '');
    const scheme = `${app ? app.scheme : APP_SCHEME}://o?t=${encodeURIComponent(t)}`;

    // Try the custom scheme first: it needs no verification, so it works on a
    // sideloaded build whose fingerprint never matched or where the user turned
    // "open supported links" off. Then fall through to the web page. Both are
    // also plain links on the page, because an automatic redirect that misfires
    // must not leave someone on a blank screen.
    res.type('html').send(`<!doctype html>
<html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Opening…</title>
<style>
 body{font:16px/1.5 system-ui,sans-serif;margin:0;min-height:100vh;display:flex;
      flex-direction:column;align-items:center;justify-content:center;gap:14px;
      background:#0e0b18;color:#efeaff;padding:30px;text-align:center}
 a{color:#8b6bd0;font-weight:700;text-decoration:none}
 .b{background:#624185;color:#fff;padding:12px 22px;border-radius:10px}
</style></head><body>
<p>Opening the ${app ? esc(app.app_name) : 'evenclo'} app…</p>
<a class="b" href="${esc(scheme)}">Open the app</a>
<a href="${esc(to)}">Continue in the browser</a>
<script>
 location.href = ${JSON.stringify(scheme)};
 // If the app took the tap, this page is already in the background and the
 // timer never matters. If it didn't, the browser is still here.
 setTimeout(function () { location.replace(${JSON.stringify(to)}); }, 1200);
</script>
</body></html>`);
  });

  return router;
}
