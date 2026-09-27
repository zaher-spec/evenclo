// push.js — mobile push, via FCM HTTP v1.
//
// No SDK and no service-account key file: on Cloud Run the instance's own
// service account can mint an access token from the metadata server, so the
// whole sender is one fetch for the token and one per device. Locally (and in
// tests) FCM_PROJECT_ID is unset and every send is a no-op that resolves — a
// meeting still books, it just doesn't buzz.
//
// To switch it on: set FCM_PROJECT_ID to the Firebase project id, and give the
// Cloud Run service account permission to send on it.
//
// There is NO predefined role for that second part. `roles/firebasemessaging.
// admin` does not exist (gcloud answers "not supported for this resource"), and
// none of the 48 grantable firebase*/messaging roles on the project include
// `cloudmessaging.messages.create` — which is the permission this file's
// messages:send call is actually checked against. So it is a custom role:
//
//   gcloud iam roles create fcmSender --project=<proj> --stage=GA \
//     --title="FCM Sender" \
//     --permissions=cloudmessaging.messages.create,firebasecloudmessaging.messages.create
//   gcloud projects add-iam-policy-binding <proj> --condition=None \
//     --member=serviceAccount:<the Cloud Run SA> \
//     --role=projects/<proj>/roles/fcmSender
//
// Done for evenclo-app: projects/evenclo-app/roles/fcmSender, bound to
// 378401350547-compute@developer.gserviceaccount.com. Two permissions because
// the old and new spellings both exist as testable permissions and the endpoint
// documents neither; both together are still far narrower than any role that
// would have covered it.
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
//
// No title and no body = a DATA-ONLY message: nothing is shown, the app wakes
// and acts on `data` (a venue re-fix, a rebuilt map package). `collapse` makes
// FCM keep only the newest of a kind queued for an offline phone, so ten scans
// in a dead zone arrive as one.
export async function sendPush(tokens, { title, body, data = {}, collapse }) {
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
        body: JSON.stringify({ message: {
          token, data: strData,
          ...(title || body ? { notification: { title, body } } : {}),
          ...(collapse ? { android: { collapse_key: String(collapse) } } : {}),
        } }),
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
