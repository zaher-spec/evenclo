import crypto from 'crypto';
import { hashPassword } from '../auth.js';
import { ensureExhibitorAttendeeType } from '../attendee-types.js';

// Sales logic shared between the public /exhibit routes and the settlement path
// in routes/tickets.js. Lives here rather than in either so neither has to
// import the other.

export const TOKEN_TTL_DAYS = 30;

// Raw token goes in the email; only the hash is stored. A leaked
// exhibitor_tokens table must not grant logins.
export function newToken() {
  const raw = crypto.randomBytes(32).toString('base64url');
  return { raw, hash: hashToken(raw) };
}
export function hashToken(raw) {
  return crypto.createHash('sha256').update(String(raw)).digest('hex');
}

// Q10: entitlements are COPIED at purchase, not referenced. Editing the "Gold"
// template next year must not rewrite what last year's sponsor was promised.
// (package_requirements stays live by reference — adding a requirement mid-show
// is normal ops and existing exhibitors should pick it up.)
export async function snapshotEntitlements(client, exhibitorPackageId, catalogPackageId) {
  const { rows } = await client.query(
    `SELECT kind, quantity, config FROM package_entitlements WHERE package_id = $1 ORDER BY sort_order`,
    [catalogPackageId]);
  for (const e of rows) {
    await client.query(
      `INSERT INTO exhibitor_entitlements (exhibitor_package_id, kind, quantity, config)
       VALUES ($1,$2,$3,$4)`,
      [exhibitorPackageId, e.kind, e.quantity, JSON.stringify(e.config || {})]);
  }
  return rows.length;
}

// Find or create the tenant-level company (Q5), so the same exhibitor at next
// year's event carries their history, tax id and logo across.
export async function upsertCompany(client, tenantId, name, extra = {}) {
  const { rows } = await client.query(
    `SELECT * FROM tenant_companies WHERE tenant_id = $1 AND lower(name) = lower($2) LIMIT 1`,
    [tenantId, name]);
  if (rows[0]) {
    // Fill blanks only — never overwrite a curated record with form input.
    await client.query(
      `UPDATE tenant_companies
       SET tax_id = COALESCE(NULLIF(tax_id,''), $2),
           commercial_register = COALESCE(NULLIF(commercial_register,''), $3),
           updated_at = now()
       WHERE id = $1`,
      [rows[0].id, extra.tax_id || null, extra.commercial_register || null]);
    return rows[0];
  }
  return (await client.query(
    `INSERT INTO tenant_companies (tenant_id, name, tax_id, commercial_register)
     VALUES ($1,$2,$3,$4) RETURNING *`,
    [tenantId, name, extra.tax_id || null, extra.commercial_register || null])).rows[0];
}

// One exhibitor row per company per event. Re-buying a second package at the
// same event must attach to the existing exhibitor, not clone them.
export async function findOrCreateExhibitor(client, { eventId, tenantId, companyName, taxId, commercialRegister, lang = null }) {
  const company = await upsertCompany(client, tenantId, companyName, { tax_id: taxId, commercial_register: commercialRegister });
  const existing = (await client.query(
    `SELECT * FROM exhibitors WHERE event_id = $1 AND tenant_company_id = $2 AND status = 'active' LIMIT 1`,
    [eventId, company.id])).rows[0];
  if (existing) return { exhibitor: existing, company, created: false };
  // Logo and blurb are SEEDED from the company record, not referenced: last
  // year's exhibitor shouldn't re-upload their logo, but this year's booth
  // description is this year's. Editing either afterwards only touches the
  // event they edited it at.
  const exhibitor = (await client.query(
    `INSERT INTO exhibitors (event_id, tenant_company_id, company_name, company_tax_id, commercial_register, logo_url, description, lang)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
    [eventId, company.id, companyName, taxId || null, commercialRegister || null,
     company.logo_url || null, company.description || null, lang === 'ar' || lang === 'en' ? lang : null])).rows[0];
  return { exhibitor, company, created: true };
}

// The public face of an exhibitor: what the floor plan, the exhibitor directory
// and the attendee mobile app all render. Written from two places — the vendor's
// own portal and the organizer's override — so it's validated in exactly one.
//
// `undefined` means "not sent, leave it alone"; an empty string means "clear it".
export function normalizeProfile(body = {}) {
  const text = (v, max) => v === undefined ? null : String(v ?? '').trim().slice(0, max);
  let bad = null;
  const list = (v, max, build) => {
    if (v === undefined) return null;
    const out = (Array.isArray(v) ? v : []).slice(0, max).map(item => {
      const url = safeUrl(item && item.url);
      if (!url) { bad = bad || `“${(item && item.url) || ''}” isn't a valid web address`; return null; }
      return build(item, url);
    }).filter(Boolean);
    return JSON.stringify(out);
  };
  const links    = list(body.links, 8, (l, url) => ({ label: String(l.label || '').trim().slice(0, 60) || url, url }));
  const handouts = list(body.handouts, 12, (d, url) => ({ name: String(d.name || 'Download').trim().slice(0, 120), url }));
  const logo     = text(body.logo_url, 500);
  if (logo && !safeUrl(logo)) bad = bad || "That logo address isn't a valid web address";
  // The booth card's extras (migration 121). Same rule as the logo: an address
  // a visitor's browser will load, so http(s) or nothing.
  const hero  = text(body.hero_url, 500);
  const video = text(body.video_url, 500);
  if (hero && !safeUrl(hero)) bad = bad || "That image address isn't a valid web address";
  if (video && !safeUrl(video)) bad = bad || "That video address isn't a valid web address";
  let gallery = null;
  if (body.gallery !== undefined) {
    const urls = (Array.isArray(body.gallery) ? body.gallery : []).slice(0, 8).map(u => {
      const url = safeUrl(u && u.url ? u.url : u);
      if (!url) bad = bad || "One of those photos isn't a valid web address";
      return url;
    }).filter(Boolean);
    gallery = JSON.stringify(urls);
  }
  const categories = body.categories === undefined ? null
    : JSON.stringify([...new Set((Array.isArray(body.categories) ? body.categories : [])
        .map(c => String(c ?? '').trim().slice(0, 80)).filter(Boolean))].slice(0, 8));
  // Public contact (129): what attendees may use to reach the stand. Each one
  // is shown as a link (mailto:, tel:, https:), so each is checked for shape.
  let public_contact = null;
  if (body.public_contact !== undefined) {
    const c = body.public_contact && typeof body.public_contact === 'object' ? body.public_contact : {};
    const out = {};
    const email = String(c.email ?? '').trim().slice(0, 200);
    if (email) { if (/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(email)) out.email = email; else bad = bad || `“${email}” isn't a valid email address`; }
    const phone = String(c.phone ?? '').trim().slice(0, 40);
    if (phone) { if (/^\+?[\d\s().-]{6,40}$/.test(phone)) out.phone = phone; else bad = bad || `“${phone}” isn't a valid phone number`; }
    const web = String(c.website ?? '').trim();
    if (web) { const u = safeUrl(/^https?:\/\//i.test(web) ? web : 'https://' + web); if (u) out.website = u; else bad = bad || `“${web}” isn't a valid web address`; }
    const address = String(c.address ?? '').trim().slice(0, 300);
    if (address) out.address = address;
    public_contact = JSON.stringify(out);
  }
  if (bad) return { ok: false, error: bad };
  return { ok: true, logo_url: logo, description: text(body.description, 2000), links, handouts,
           hero_url: hero, video_url: video, gallery, categories, public_contact };
}

// The event's own category list: [{ name, colour }]. Cleaned, never refused --
// the same call routes/tenant.js makes about app_modules.
export function cleanCategories(v) {
  const seen = new Set();
  return (Array.isArray(v) ? v : []).map(c => {
    const name = String((c && c.name) ?? c ?? '').trim().replace(/\s*\/\s*/g, '/').slice(0, 80);
    const colour = /^#[0-9a-f]{6}$/i.test(String((c && c.colour) || '').trim()) ? String(c.colour).trim() : null;
    return { name, colour };
  }).filter(c => c.name && !seen.has(c.name.toLowerCase()) && seen.add(c.name.toLowerCase())).slice(0, 60);
}

// http(s) only. These end up as hrefs on a public page and the vendor types
// them, so a `javascript:` entry here is stored XSS on the organizer's site.
function safeUrl(u) {
  try { const p = new URL(String(u)); return /^https?:$/.test(p.protocol) ? p.href : null; }
  catch { return null; }
}

// ensureExhibitorAttendeeType moved to ../attendee-types.js, next to the
// attendee-side default it has to stay distinct from.

export async function ensureExhibitorUser(client, exhibitorId, { email, name, role = 'primary' }) {
  const hit = (await client.query(
    `SELECT * FROM exhibitor_users WHERE exhibitor_id = $1 AND lower(email) = lower($2)`,
    [exhibitorId, email])).rows[0];
  const user = hit || (await client.query(
    `INSERT INTO exhibitor_users (exhibitor_id, email, name, role) VALUES ($1,$2,$3,$4) RETURNING *`,
    [exhibitorId, email, name || null, role])).rows[0];
  await ensureExhibitorRegistrant(client, exhibitorId, user);
  return user;
}

// A booth contact who isn't a registrant has no badge, no QR, no check-in, and
// never appears on Attendees → Exhibitors (that tab is `exhibitor_id IS NOT
// NULL` over registrants). Approval, the organizer's grant, a public purchase
// and the portal's staff form all route through ensureExhibitorUser, so this is
// the one place it stays true.
async function ensureExhibitorRegistrant(client, exhibitorId, user) {
  const ex = (await client.query(`SELECT event_id FROM exhibitors WHERE id = $1`, [exhibitorId])).rows[0];
  if (!ex || !user.email) return;
  const dupe = (await client.query(
    `SELECT id, exhibitor_id FROM registrants WHERE event_id = $1 AND lower(email) = lower($2)`,
    [ex.event_id, user.email])).rows[0];
  if (dupe?.exhibitor_id) return; // already on a stand; never take a rep from another booth
  const type = await ensureExhibitorAttendeeType(client, ex.event_id);
  // An attendee who becomes a booth rep moves to Exhibitors, keeping their
  // QR, check-in and payment; the admin's category change moves them back.
  if (dupe) {
    // attendee_*_before_stand (119): the portal's Remove puts them back.
    await client.query(
      `UPDATE registrants SET exhibitor_id = $1, attendee_before_stand = true,
              attendee_type_before_stand = attendee_type_id, attendee_type_id = $2
        WHERE id = $3`,
      [exhibitorId, type.id, dupe.id]);
    return;
  }
  await client.query(
    `INSERT INTO registrants (event_id, exhibitor_id, full_name, email, status, payment_status, qr_code, attendee_type_id)
     VALUES ($1,$2,$3,$4,'confirmed','paid',$5,$6)`,
    [ex.event_id, exhibitorId, user.name || user.email, user.email, crypto.randomUUID(), type.id]);
}

// Mint the password that goes in the confirmation email, once.
//
// Returns the plaintext ONLY on the call that created it — it is never stored
// or recoverable, so a re-sent confirmation email says "use the password from
// your first email" rather than silently rotating a password the exhibitor has
// already saved. Alphabet excludes 0/O/1/l/I: this gets read off a screen and
// typed on a phone. Grouping is for the eye only; entropy is ~60 bits.
const PW_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
export async function ensureExhibitorPassword(client, exhibitorUserId) {
  const pw = Array.from({ length: 12 }, () => PW_ALPHABET[crypto.randomInt(0, PW_ALPHABET.length)])
    .join('').replace(/(.{4})(.{4})(.{4})/, '$1-$2-$3');
  const { rowCount } = await client.query(
    `UPDATE exhibitor_users SET password_hash = $1, password_set_at = now()
      WHERE id = $2 AND password_hash IS NULL`,
    [await hashPassword(pw), exhibitorUserId]);
  return rowCount ? pw : null;
}

export async function issueMagicLink(client, exhibitorUserId, purpose = 'login', ttlDays = TOKEN_TTL_DAYS) {
  const { raw, hash } = newToken();
  const expires = new Date(Date.now() + ttlDays * 86400000);
  await client.query(
    `INSERT INTO exhibitor_tokens (exhibitor_user_id, token_hash, purpose, expires_at) VALUES ($1,$2,$3,$4)`,
    [exhibitorUserId, hash, purpose, expires]);
  return { token: raw, expires_at: expires };
}

// Called from settlePaidOrder inside its transaction. A ticket order has no
// exhibitor_packages rows, so this is a no-op for them — which is why it can sit
// unconditionally in the settlement path.
export async function confirmExhibitorPackages(client, orderId) {
  const { rows } = await client.query(
    `UPDATE exhibitor_packages SET status = 'confirmed', updated_at = now()
     WHERE order_id = $1 AND status <> 'cancelled' RETURNING *`, [orderId]);
  if (!rows.length) return { confirmed: 0, units: 0 };
  // Allocate the floor. The unique index on (event_booth_unit_id) already stops
  // two live packages claiming one booth; this just reflects it in the unit.
  const units = await client.query(
    `UPDATE event_booth_units u SET status = 'sold', reserved_until = NULL, updated_at = now()
     FROM exhibitor_packages xp
     WHERE xp.event_booth_unit_id = u.id AND xp.order_id = $1 RETURNING u.id`, [orderId]);
  return { confirmed: rows.length, units: units.rowCount, exhibitor_id: rows[0].exhibitor_id };
}

// Release inventory when a hold lapses. Mirrors the ticket path.
export async function releaseExpiredExhibitorHolds(client) {
  const cancelled = await client.query(
    `UPDATE exhibitor_packages xp SET status = 'cancelled', updated_at = now()
     FROM orders o
     WHERE xp.order_id = o.id AND o.status = 'expired' AND xp.status IN ('pending','awaiting_payment')
     RETURNING xp.event_booth_unit_id`);
  const unitIds = cancelled.rows.map(r => r.event_booth_unit_id).filter(Boolean);
  let freed = 0;
  if (unitIds.length) {
    freed = (await client.query(
      `UPDATE event_booth_units SET status = 'available', reserved_until = NULL, updated_at = now()
       WHERE id = ANY($1) AND status IN ('held','awaiting_payment','pending_approval') RETURNING id`,
      [unitIds])).rowCount;
  }
  return { cancelled: cancelled.rowCount, units_freed: freed };
}

// How many of a package are already spoken for: confirmed, plus live holds.
// Mirrors the ticket availability rule so the two can't drift.
export async function packageTaken(client, eventPackageId) {
  return (await client.query(
    `SELECT count(*)::int AS n FROM exhibitor_packages xp
     LEFT JOIN orders o ON o.id = xp.order_id
     WHERE xp.event_package_id = $1
       AND xp.status <> 'cancelled'
       AND (xp.acquisition <> 'paid'
            OR o.status = 'paid'
            OR (o.status = 'pending' AND o.hold_expires_at > now()))`,
    [eventPackageId])).rows[0].n;
}

// Called from settlePaidOrder after commit. Mints the magic link and sends the
// exhibitor into their portal — the one email that makes a paid booth usable.
// Best-effort: a mail failure must never unwind a settled payment.
export async function notifyExhibitorConfirmed(pool, order) {
  const { sendBoothConfirmed, portalUrlFor } = await import('../exhibitor-emails.js');
  const ev = (await pool.query(`SELECT * FROM events WHERE id = $1`, [order.event_id])).rows[0];
  const ex = (await pool.query(`SELECT * FROM exhibitors WHERE id = $1`, [order.exhibitor_id])).rows[0];
  if (!ev || !ex) return { sent: 0 };

  const user = (await pool.query(
    `SELECT * FROM exhibitor_users WHERE exhibitor_id = $1 ORDER BY (role = 'primary') DESC, created_at LIMIT 1`,
    [ex.id])).rows[0];
  if (!user) return { sent: 0 };

  const detail = (await pool.query(
    `SELECT xp.id, p.name AS package_name, u.code AS booth_code
     FROM exhibitor_packages xp
     JOIN event_packages ep ON ep.id = xp.event_package_id
     JOIN exhibit_packages p ON p.id = ep.package_id
     LEFT JOIN event_booth_units u ON u.id = xp.event_booth_unit_id
     WHERE xp.order_id = $1 LIMIT 1`, [order.id])).rows[0];

  // Earliest requirement deadline across everything they now hold — gives the
  // email something concrete to point at.
  const due = (await pool.query(
    `SELECT min(r.due_offset_days) AS d
     FROM exhibitor_packages xp
     JOIN event_packages ep ON ep.id = xp.event_package_id
     JOIN package_requirements r ON r.package_id = ep.package_id
     WHERE xp.exhibitor_id = $1 AND xp.status = 'confirmed' AND r.due_offset_days IS NOT NULL`,
    [ex.id])).rows[0];
  let firstDeadline = null;
  if (due && due.d != null && ev.starts_at) {
    firstDeadline = new Date(new Date(ev.starts_at).getTime() + Number(due.d) * 86400000);
  }

  const client = await pool.connect();
  let token, password = null;
  try {
    ({ token } = await issueMagicLink(client, user.id, 'login'));
    password = await ensureExhibitorPassword(client, user.id);
  } finally { client.release(); }

  await sendBoothConfirmed({
    pool, event: ev, to: { email: user.email, name: user.name },
    password,
    companyName: ex.company_name,
    packageName: detail ? detail.package_name : 'your package',
    boothCode: detail ? detail.booth_code : null,
    portalUrl: portalUrlFor(ev, token),
    invoiceNumber: order.invoice_number,
    firstDeadline,
  });
  return { sent: 1 };
}
