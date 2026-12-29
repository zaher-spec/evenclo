// app-links.js — making an https:// link open the attendee app.
//
// The app can turn any ?t=<qr_code> into a session (routes/attendee-mobile.js
// #redeem), but nothing reaches it unless the operating system agrees to hand
// the link over. That agreement is Android App Links / iOS Universal Links, and
// it needs two things: a file at /.well-known on the domain, and the app
// declaring the same domain.
//
// WHY ONE FIXED HOST, not the event subdomains. Events live at
// <slug>.evenclo.com and new ones appear whenever a tenant creates one. Serving
// the well-known files from all of them is free — the wildcard DNS points at
// this one service, so the routes below already answer on every subdomain that
// will ever exist. VERIFYING them is the problem: Android's Digital Asset Links
// verifies per concrete host, and the hosts don't exist at build time. So
// app-openable links go through a single host that can actually be verified,
// and that host redirects on to the event's own page for anyone without the app.
//
// NOTHING CHANGES until APP_LINK_HOST is set. Unset (today), every builder
// below returns the direct URL it always returned, so this file is inert and
// deploying it is a no-op. Set it once the APK is signed and its fingerprint is
// in ANDROID_CERT_SHA256, and every email and WhatsApp link starts opening the
// app — with no change to the link builders again.

import { eventOrigin } from './lib/deployment.js';
import { brandedApp, clientEventOrigin } from './lib/client-hosts.js';

const DEFAULT_ANDROID_PACKAGE = 'com.evenclo.attendee';

export function appLinkHost() {
  return (process.env.APP_LINK_HOST || '').trim() || null;
}

// The scheme is the belt to App Links' braces: it needs no verification at all,
// so it still works on a sideloaded build whose fingerprint never matched, or
// where the user turned "open supported links" off.
export const APP_SCHEME = 'evencloattendee';

// The one link builder. `path` is the destination ON THE EVENT SUBDOMAIN, query
// string included (`/agenda`, `/meetings?m=<id>`).
export function appLink(event, path, qrCode) {
  const direct = eventOrigin(event, path);
  const withT = qrCode
    ? direct + (path.includes('?') ? '&' : '?') + 't=' + encodeURIComponent(qrCode)
    : direct;

  // White label: a client with its own app gets a link that app claims, on the
  // client's own host. Without one the page itself opens: a hop through
  // evenclo's app would put evenclo in front of the client's attendees.
  if (clientEventOrigin(event)) {
    if (!qrCode || !brandedApp(event.tenant_id)) return withT;
    return `${new URL(direct).origin}/o?${new URLSearchParams({ t: qrCode, e: event.slug, d: path })}`;
  }

  const host = appLinkHost();
  // No app host configured, or no personal token to carry — either way there is
  // nothing for the app to open, so don't add a hop.
  if (!host || !qrCode) return withT;

  const q = new URLSearchParams({ t: qrCode, e: event.slug, d: path });
  return `https://${host}/o?${q.toString()}`;
}

// ── the well-known files ────────────────────────────────────────────────────

// Android. The fingerprints are the SHA-256 of the APK's signing certificate —
// `eas credentials` prints it, and NO Play Store account is involved: Digital
// Asset Links is between the app and the domain, nothing else. Comma-separated
// because a build later signed by Play App Signing gets a second one, and both
// have to be listed through the transition.
// `app` is the branded_apps row on a client's own host: that host vouches for
// the client's app and never for evenclo's, and the other way round.
export function assetLinks(app = null) {
  const fingerprints = String((app ? app.android_cert_sha256 : process.env.ANDROID_CERT_SHA256) || '')
    .split(',').map(s => s.trim().toUpperCase()).filter(Boolean);
  if (!fingerprints.length) return [];      // valid JSON, verifies nothing
  return [{
    relation: ['delegate_permission/common.handle_all_urls'],
    target: {
      namespace: 'android_app',
      package_name: ((app ? app.android_package : process.env.ANDROID_PACKAGE) || DEFAULT_ANDROID_PACKAGE).trim(),
      sha256_cert_fingerprints: fingerprints,
    },
  }];
}

// iOS. IOS_APP_ID is "<TEAMID>.<bundle id>", and the team id does not exist
// until there is an Apple Developer account — so this stays empty until then
// and the file is still served, valid and associating nothing.
export function appleAppSiteAssociation(app = null) {
  const appId = String((app ? app.ios_app_id : process.env.IOS_APP_ID) || '').trim();
  return {
    applinks: {
      details: appId ? [{ appID: appId, paths: ['/o', '/o?*'] }] : [],
    },
  };
}
