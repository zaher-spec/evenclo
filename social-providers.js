// social-providers.js — LinkedIn and X, spoken to with native fetch, no SDK
// (the call routes/sso.js makes about WorkOS). Each provider is the same five
// steps: an authorize URL, a code exchange, a profile (name + photo), an image
// upload and a post. routes/share.js drives them and knows nothing else about
// either platform.
//
// A provider is live only when BOTH its keys are set, so deploying this without
// them is inert: the thank-you page simply draws no button.
//
// Written against the platforms' public docs, not yet against a live key for
// X. The endpoints are constants here so that, when a key arrives and one of
// them has moved, the fix is one line.

async function asJson(res, what) {
  const body = await res.text();
  let data = null;
  try { data = body ? JSON.parse(body) : null; } catch { /* not JSON */ }
  if (!res.ok) {
    const msg = data?.detail || data?.message || data?.error_description || data?.error || body.slice(0, 200);
    const e = new Error(`${what} failed (${res.status}): ${typeof msg === 'string' ? msg : JSON.stringify(msg)}`);
    e.status = res.status;
    throw e;
  }
  return data;
}

// ── LinkedIn ────────────────────────────────────────────────────────────────
// Needs two products on the LinkedIn app: "Sign In with LinkedIn using OpenID
// Connect" (name + photo) and "Share on LinkedIn" (w_member_social).
const LI_AUTH = 'https://www.linkedin.com/oauth/v2/authorization';
const LI_TOKEN = 'https://www.linkedin.com/oauth/v2/accessToken';
const LI_API = 'https://api.linkedin.com';
// Versioned REST API: a version is retired about a year after release, so this
// is an env var rather than something a deploy has to chase.
const liVersion = () => process.env.LINKEDIN_API_VERSION || '202608';
const liHeaders = (token) => ({
  Authorization: `Bearer ${token}`, 'LinkedIn-Version': liVersion(),
  'X-Restli-Protocol-Version': '2.0.0', 'Content-Type': 'application/json',
});

export const linkedin = {
  id: 'linkedin',
  label: 'LinkedIn',
  pkce: false,
  configured: () => !!(process.env.LINKEDIN_CLIENT_ID && process.env.LINKEDIN_CLIENT_SECRET),
  authorizeUrl({ redirectUri, state }) {
    const u = new URL(LI_AUTH);
    u.searchParams.set('response_type', 'code');
    u.searchParams.set('client_id', process.env.LINKEDIN_CLIENT_ID);
    u.searchParams.set('redirect_uri', redirectUri);
    u.searchParams.set('state', state);
    u.searchParams.set('scope', 'openid profile w_member_social');
    return u.toString();
  },
  async exchange({ code, redirectUri }) {
    const d = await asJson(await fetch(LI_TOKEN, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri,
        client_id: process.env.LINKEDIN_CLIENT_ID, client_secret: process.env.LINKEDIN_CLIENT_SECRET }),
    }), 'LinkedIn sign-in');
    return d.access_token;
  },
  async profile(token) {
    const d = await asJson(await fetch(`${LI_API}/v2/userinfo`, { headers: { Authorization: `Bearer ${token}` } }),
      'LinkedIn profile');
    return { id: d.sub, name: d.name || [d.given_name, d.family_name].filter(Boolean).join(' '), photo: d.picture || null, handle: null };
  },
  // initializeUpload → PUT the bytes → a post that points at the image urn.
  async post(token, { profile, png, text, alt }) {
    const author = `urn:li:person:${profile.id}`;
    const init = await asJson(await fetch(`${LI_API}/rest/images?action=initializeUpload`, {
      method: 'POST', headers: liHeaders(token),
      body: JSON.stringify({ initializeUploadRequest: { owner: author } }),
    }), 'LinkedIn image upload');
    const { uploadUrl, image } = init.value;
    const put = await fetch(uploadUrl, { method: 'PUT', headers: { Authorization: `Bearer ${token}` }, body: png });
    if (!put.ok) throw new Error(`LinkedIn image upload failed (${put.status})`);
    const res = await fetch(`${LI_API}/rest/posts`, {
      method: 'POST', headers: liHeaders(token),
      body: JSON.stringify({
        author, commentary: text, visibility: 'PUBLIC',
        distribution: { feedDistribution: 'MAIN_FEED', targetEntities: [], thirdPartyDistributionChannels: [] },
        content: { media: { id: image, altText: alt } },
        lifecycleState: 'PUBLISHED', isReshareDisabledByAuthor: false,
      }),
    });
    await asJson(res, 'LinkedIn post');
    const urn = res.headers.get('x-restli-id');
    return { url: urn ? `https://www.linkedin.com/feed/update/${urn}/` : null };
  },
};

// ── X ───────────────────────────────────────────────────────────────────────
// OAuth 2.0 with PKCE, as a confidential client (the app type "Web App"), so
// the token call carries HTTP Basic client credentials. media.write is the
// scope the v2 media upload endpoint asks for.
const X_AUTH = 'https://x.com/i/oauth2/authorize';
const X_API = 'https://api.x.com';
const xBasic = () => 'Basic ' + Buffer.from(`${process.env.X_CLIENT_ID}:${process.env.X_CLIENT_SECRET}`).toString('base64');

export const x = {
  id: 'x',
  label: 'X',
  pkce: true,
  configured: () => !!(process.env.X_CLIENT_ID && process.env.X_CLIENT_SECRET),
  authorizeUrl({ redirectUri, state, challenge }) {
    const u = new URL(X_AUTH);
    u.searchParams.set('response_type', 'code');
    u.searchParams.set('client_id', process.env.X_CLIENT_ID);
    u.searchParams.set('redirect_uri', redirectUri);
    u.searchParams.set('state', state);
    u.searchParams.set('scope', 'tweet.read tweet.write users.read media.write');
    u.searchParams.set('code_challenge', challenge);
    u.searchParams.set('code_challenge_method', 'S256');
    return u.toString();
  },
  async exchange({ code, redirectUri, verifier }) {
    const d = await asJson(await fetch(`${X_API}/2/oauth2/token`, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: xBasic() },
      body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri,
        code_verifier: verifier, client_id: process.env.X_CLIENT_ID }),
    }), 'X sign-in');
    return d.access_token;
  },
  async profile(token) {
    const d = await asJson(await fetch(`${X_API}/2/users/me?user.fields=profile_image_url,name,username`,
      { headers: { Authorization: `Bearer ${token}` } }), 'X profile');
    const u = d.data || {};
    // The API hands back the 48px "_normal" rendition; the same path with
    // "_400x400" is the full-size one.
    return { id: u.id, name: u.name, handle: u.username,
      photo: u.profile_image_url ? u.profile_image_url.replace('_normal.', '_400x400.') : null };
  },
  async post(token, { profile, png, text }) {
    const form = new FormData();
    form.append('media', new Blob([png], { type: 'image/png' }), 'card.png');
    form.append('media_category', 'tweet_image');
    form.append('media_type', 'image/png');
    const up = await asJson(await fetch(`${X_API}/2/media/upload`, {
      method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form,
    }), 'X image upload');
    const mediaId = up?.data?.id || up?.media_id_string;
    const d = await asJson(await fetch(`${X_API}/2/tweets`, {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, media: { media_ids: [mediaId] } }),
    }), 'X post');
    const id = d?.data?.id;
    return { url: id ? `https://x.com/${profile.handle || 'i/web'}/status/${id}` : null };
  },
};

export const PROVIDERS = { linkedin, x };

// Hosts a profile photo may be fetched from. The URL comes from the platform's
// own API, but it is still fetched by our server, so it is fenced like any
// other outbound fetch.
export const PHOTO_HOSTS = ['media.licdn.com', 'pbs.twimg.com', 'abs.twimg.com'];
