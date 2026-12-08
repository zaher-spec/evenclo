// outreach-mailer.js — the outreach mailbox, over the Gmail API.
//
// Deliberately NOT sendRawEmail: that is Mandrill, which carries every
// registration email, and Mailchimp's rules bar unsolicited mail. Outreach
// goes from a Google Workspace mailbox on a separate domain, so a spam
// complaint costs that domain and never evenclo.com. Reading the same mailbox
// is also how the cron sees replies and bounces.
//
// Env (Secret Manager): OUTREACH_GMAIL_CLIENT_ID, OUTREACH_GMAIL_CLIENT_SECRET,
// OUTREACH_GMAIL_REFRESH_TOKEN, OUTREACH_FROM_EMAIL, OUTREACH_FROM_NAME.
// Real leads are written to only where OUTREACH_SEND_LIVE=1 (production).
// Anywhere else every email goes to OUTREACH_TEST_TO, or nothing is sent:
// staging and local runs hold copies of real leads' addresses.

const API = 'https://gmail.googleapis.com/gmail/v1/users/me';

export function mailerReady() {
  const e = process.env;
  return !!(e.OUTREACH_GMAIL_CLIENT_ID && e.OUTREACH_GMAIL_CLIENT_SECRET && e.OUTREACH_GMAIL_REFRESH_TOKEN
    && e.OUTREACH_FROM_EMAIL && (e.OUTREACH_SEND_LIVE === '1' || e.OUTREACH_TEST_TO));
}
export function sender() {
  return { email: process.env.OUTREACH_FROM_EMAIL || '', name: process.env.OUTREACH_FROM_NAME || '' };
}

let cached = { token: null, until: 0 };
async function accessToken() {
  if (cached.token && Date.now() < cached.until) return cached.token;
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: process.env.OUTREACH_GMAIL_CLIENT_ID,
      client_secret: process.env.OUTREACH_GMAIL_CLIENT_SECRET,
      refresh_token: process.env.OUTREACH_GMAIL_REFRESH_TOKEN,
    }),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.access_token) throw new Error(`gmail token: ${j.error || res.status}`);
  cached = { token: j.access_token, until: Date.now() + (Number(j.expires_in || 3600) - 120) * 1000 };
  return cached.token;
}

async function gmail(path, opts = {}) {
  const res = await fetch(API + path, {
    ...opts,
    headers: { Authorization: `Bearer ${await accessToken()}`, 'Content-Type': 'application/json', ...(opts.headers || {}) },
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`gmail ${path.split('?')[0]}: ${j.error?.message || res.status}`);
  return j;
}

// RFC 2047 for a non-ASCII header (Arabic subjects and names).
const enc = s => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, 'utf8').toString('base64')}?=`);
const b64url = s => Buffer.from(s, 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const noCrLf = s => String(s || '').replace(/[\r\n]+/g, ' ');

// The raw RFC 822 message. Exported for the test: header injection through a
// lead's name or subject is the thing to rule out.
export function buildRaw({ from, fromName, to, subject, body, inReplyTo, unsubscribeUrl }) {
  const h = [
    `From: ${fromName ? `${enc(noCrLf(fromName))} ` : ''}<${noCrLf(from)}>`,
    `To: <${noCrLf(to)}>`,
    `Subject: ${enc(noCrLf(subject))}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
  ];
  if (inReplyTo) h.push(`In-Reply-To: ${noCrLf(inReplyTo)}`, `References: ${noCrLf(inReplyTo)}`);
  if (unsubscribeUrl) h.push(`List-Unsubscribe: <${noCrLf(unsubscribeUrl)}>`, 'List-Unsubscribe-Post: List-Unsubscribe=One-Click');
  const b = Buffer.from(String(body), 'utf8').toString('base64').replace(/.{76}/g, '$&\r\n');
  return `${h.join('\r\n')}\r\n\r\n${b}`;
}

// Send one email. Returns { ok, id, threadId, messageId } or { ok:false, error };
// never throws, like sendRawEmail.
export async function sendOutreach({ to, subject, body, threadId, inReplyTo, unsubscribeUrl }) {
  try {
    if (!mailerReady()) return { ok: false, error: 'Outreach mailbox not configured' };
    const live = process.env.OUTREACH_SEND_LIVE === '1';
    const s = sender();
    const raw = buildRaw({
      from: s.email, fromName: s.name,
      to: live ? to : process.env.OUTREACH_TEST_TO,
      subject: live ? subject : `[test to ${to}] ${subject}`,
      body, inReplyTo, unsubscribeUrl,
    });
    const sent = await gmail('/messages/send', { method: 'POST', body: JSON.stringify({ raw: b64url(raw), ...(threadId ? { threadId } : {}) }) });
    // Gmail sets its own Message-ID; steps 2 and 3 need it to thread.
    const meta = await gmail(`/messages/${sent.id}?format=metadata&metadataHeaders=Message-ID`).catch(() => null);
    const messageId = meta?.payload?.headers?.find(x => x.name.toLowerCase() === 'message-id')?.value || null;
    return { ok: true, id: sent.id, threadId: sent.threadId, messageId };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

// Messages in a thread that someone other than us wrote: { from, text }.
export async function threadReplies(threadId) {
  const t = await gmail(`/threads/${encodeURIComponent(threadId)}?format=metadata&metadataHeaders=From`);
  const me = sender().email.toLowerCase();
  return (t.messages || [])
    .map(m => ({ from: m.payload?.headers?.find(x => x.name === 'From')?.value || '', text: m.snippet || '' }))
    .filter(m => !m.from.toLowerCase().includes(me));
}

// Addresses that bounced in the last few days, read off Gmail's delivery-failure
// notices. shortcut: relies on the X-Failed-Recipients header Gmail's own
// bounces carry; a remote server's late bounce without it is missed, upgrade to
// parsing the DSN body if bounces start slipping through.
export async function recentBounces() {
  const list = await gmail(`/messages?q=${encodeURIComponent('from:(mailer-daemon OR postmaster) newer_than:3d')}&maxResults=50`);
  const out = new Set();
  for (const m of list.messages || []) {
    const msg = await gmail(`/messages/${m.id}?format=metadata&metadataHeaders=X-Failed-Recipients`);
    const v = msg.payload?.headers?.find(x => x.name.toLowerCase() === 'x-failed-recipients')?.value;
    for (const a of String(v || '').split(',')) if (a.trim()) out.add(a.trim().toLowerCase());
  }
  return [...out];
}
