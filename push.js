// push.js — mobile push, via FCM HTTP v1.
//
// No SDK and no service-account key file: on Cloud Run the instance's own
// service account can mint an access token from the metadata server, so the
// whole sender is one fetch for the token and one per device. Locally (and in
// tests) FCM_PROJECT_ID is unset and every send is a no-op that resolves — a
// meeting still books, it just doesn't buzz.
//
// Grant the Cloud Run service account roles/firebasemessaging.admin on the
// Firebase project and set FCM_PROJECT_ID to that project id to switch it on.
//
// Delivery is best-effort by design: a meeting is confirmed by the database
// row, and the email is the durable notification. Nothing here is ever awaited
// on a request path in a way that can fail the booking.

const METADATA = 'http://metadata.google.internal/computeMetadata/v1/instance/service-account/token'
  + '?scopes=https://www.googleapis.com/auth/firebase.messaging';

let cached = null; // { token, expiresAt }

async function accessToken() {
  if (cached && cached.expiresAt > Date.now() + 60_000) return cached.token;
  const r = await fetch(METADATA, { headers: { 'Metadata-Flavor': 'Google' } });
  if (!r.ok) throw new Error(`metadata token ${r.status}`);
  const j = await r.json();
  cached = { token: j.access_token, expiresAt: Date.now() + (Number(j.expires_in || 3000) * 1000) };
  return cached.token;
}

export function pushConfigured() {
  return !!process.env.FCM_PROJECT_ID;
}

// Send one notification to many device tokens. `data` values must be strings —
// FCM rejects anything else, and a rejected message is silent.
export async function sendPush(tokens, { title, body, data = {} }) {
  const list = [...new Set((tokens || []).filter(Boolean))];
  if (!list.length || !pushConfigured()) return { sent: 0, skipped: list.length };

  const project = process.env.FCM_PROJECT_ID;
  const strData = Object.fromEntries(Object.entries(data).map(([k, v]) => [k, String(v ?? '')]));
  let auth;
  try { auth = await accessToken(); }
  catch (e) { console.error('push: no access token —', e.message); return { sent: 0, error: e.message }; }

  let sent = 0;
  const dead = [];
  await Promise.all(list.map(async (token) => {
    try {
      const r = await fetch(`https://fcm.googleapis.com/v1/projects/${project}/messages:send`, {
        method: 'POST',
        headers: { authorization: `Bearer ${auth}`, 'content-type': 'application/json' },
        body: JSON.stringify({ message: { token, notification: { title, body }, data: strData } }),
      });
      if (r.ok) { sent++; return; }
      // 404/UNREGISTERED is the app being uninstalled — the token is rubbish
      // now and will stay rubbish, so the caller can bin it.
      if (r.status === 404 || r.status === 400) dead.push(token);
      else console.error('push:', r.status, (await r.text()).slice(0, 200));
    } catch (e) { console.error('push:', e.message); }
  }));
  return { sent, dead };
}

// Send to a set of tokens and bin the ones FCM says are gone. Every send goes
// through here so no caller has to remember the pruning.
async function deliver(pool, tokens, payload) {
  const r = await sendPush(tokens, payload);
  if (r.dead && r.dead.length) {
    await pool.query(`DELETE FROM device_tokens WHERE token = ANY($1::text[])`, [r.dead])
      .catch(e => console.error('push: prune', e.message));
  }
  return r;
}

// Tokens for one party.
export async function pushToParty(pool, { registrantIds = [], exhibitorUserIds = [] }, payload) {
  if (!pushConfigured()) return { sent: 0 };
  const { rows } = await pool.query(
    `SELECT token FROM device_tokens
      WHERE (registrant_id = ANY($1::uuid[]) OR exhibitor_user_id = ANY($2::uuid[]))`,
    [registrantIds, exhibitorUserIds]);
  return deliver(pool, rows.map(x => x.token), payload);
}

// Every device registered for one event — what an announcement reaches.
//
// The audience is which APP, not which kind of person: booth staff are
// registrants (with exhibitor_id set), so a phone signed into the attendee app
// counts as 'attendees' even if the human standing behind it runs a stand. That
// is the right answer — the message lands on the screen they are looking at.
export async function pushToEvent(pool, eventId, audience, payload) {
  if (!pushConfigured()) return { sent: 0 };
  const col = audience === 'attendees' ? 'registrant_id IS NOT NULL'
            : audience === 'exhibitors' ? 'exhibitor_user_id IS NOT NULL'
            : 'true';
  const { rows } = await pool.query(
    `SELECT token FROM device_tokens WHERE event_id = $1 AND ${col}`, [eventId]);
  return deliver(pool, rows.map(x => x.token), payload);
}
