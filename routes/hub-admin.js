// routes/hub-admin.js — EventHub for evenclo staff: /admin/api/hub/*
// (docs/ARCHITECTURE.md "EventHub"), the API of eventhub-admin.html.
//
// requireEmployee on every route; server.js mounts auditTrail on /admin/api
// first, so every write is logged. Reading a private file is a GET, which the
// trail does not see, so that route writes its own audit row.
//
// The licence fence lives in SQL here (LICENSED): a security service only
// matches a search while the provider holds a licence for it that staff have
// checked and that has not expired (hub-rules.js#licenceValid is the same rule).
import express from 'express';
import { requireEmployee } from '../auth.js';
import { auditLog } from '../audit.js';
import { toCsv } from '../csv-util.js';
import { hubOrigin } from '../lib/deployment.js';
import { normalizeLang } from '../i18n.js';
import { streamPrivateFile, deletePrivatePrefix } from '../private-upload.js';
import { reportError } from '../error-reporting.js';
import { SERVICES, DECISIONS, csvSafe, serviceOf, availabilityFresh, FRESH_DAYS, TAXONOMY } from '../hub-rules.js';
import { HUB_TEXT } from '../hub-renderer.js';
import { sendHub, newRequestToken } from './eventhub.js';

const bad = (res, error, code = 400) => res.status(code).json({ error });
const str = (v, max = 200) => { const s = String(v ?? '').trim(); return s ? s.slice(0, max) : null; };
const date = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : null);
const escHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const LICENCE_KEYS = SERVICES.filter((s) => s.licence).map((s) => s.key);
const TODAY = `(now() AT TIME ZONE 'Africa/Cairo')::date`;
// hs = a hub_services row, p = its provider.
const LICENSED = `(NOT (hs.service_key = ANY($LK::text[])) OR EXISTS (SELECT 1 FROM hub_media m WHERE m.provider_id = p.id AND m.kind = 'licence'
  AND m.service_key = hs.service_key AND m.checked_at IS NOT NULL AND m.expires_on >= ${TODAY}))`;

// The search, as one WHERE over approved providers. Returns [sql, params].
export function searchQuery(q) {
  const params = [], where = [`p.status = 'approved'`];
  const add = (v) => { params.push(v); return `$${params.length}`; };
  const lk = add(LICENCE_KEYS);
  const licensed = LICENSED.replace('$LK', lk);
  let keys = [].concat(q.service || []).filter((k) => serviceOf(k));
  if (q.group) keys = keys.concat(SERVICES.filter((s) => s.group === q.group).map((s) => s.key));
  const svcConds = [];
  if (keys.length) svcConds.push(`hs.service_key = ANY(${add(keys)}::text[])`);
  if (q.max_price != null && q.max_price !== '' && Number.isFinite(Number(q.max_price))) {
    svcConds.push(`hs.price_from <= ${add(Number(q.max_price))}`);
    if (q.currency) svcConds.push(`hs.currency = ${add(String(q.currency))}`);
  }
  if (svcConds.length) where.push(`EXISTS (SELECT 1 FROM hub_services hs WHERE hs.provider_id = p.id AND ${svcConds.join(' AND ')} AND ${licensed})`);
  if (q.kind === 'agency' || q.kind === 'freelancer') where.push(`p.kind = ${add(q.kind)}`);
  if (q.city) { const c = add(String(q.city).toLowerCase()); where.push(`(lower(p.city) = ${c} OR EXISTS (SELECT 1 FROM unnest(p.cities) x WHERE lower(x) = ${c}))`); }
  for (const l of [].concat(q.language || []).slice(0, 5)) where.push(`${add(String(l))} = ANY(p.languages)`);
  if (q.gender === 'female' || q.gender === 'male') where.push(`p.details->>'gender' = ${add(q.gender)}`);
  const from = date(q.free_from), to = date(q.free_to) || from;
  if (from) {
    const f = add(from), t = add(to);
    where.push(`p.availability <> 'not_taking' AND (p.busy_until IS NULL OR p.busy_until < ${f}::date)
      AND NOT EXISTS (SELECT 1 FROM hub_blocked_dates b WHERE b.provider_id = p.id AND b.from_date <= ${t}::date AND b.to_date >= ${f}::date)`);
  }
  if (q.fresh === '1') where.push(`p.availability_confirmed_at > now() - interval '${FRESH_DAYS} days'`);
  if (q.q) { const s = add(`%${String(q.q).slice(0, 80).replace(/[%_\\]/g, (c) => '\\' + c)}%`); where.push(`(p.name ILIKE ${s} OR p.name_ar ILIKE ${s} OR p.headline ILIKE ${s} OR p.bio ILIKE ${s})`); }
  const sql = `SELECT p.id, p.kind, p.name, p.name_ar, p.headline, p.city, p.cities, p.languages, p.availability, to_char(p.busy_until,'YYYY-MM-DD') AS busy_until,
      p.availability_confirmed_at, p.completeness, p.domain_verified, p.details->>'gender' AS gender, p.phone, p.whatsapp, p.website,
      (SELECT email FROM hub_people h WHERE h.provider_id = p.id AND h.role = 'owner' ORDER BY created_at LIMIT 1) AS email,
      (SELECT url FROM hub_media m WHERE m.provider_id = p.id AND m.kind IN ('photo','logo') ORDER BY (m.kind = 'photo') DESC, created_at DESC LIMIT 1) AS picture,
      COALESCE((SELECT json_agg(json_build_object('service_key', hs.service_key, 'unit', hs.unit, 'price_from', hs.price_from, 'price_to', hs.price_to,
          'currency', hs.currency, 'headcount', hs.headcount) ORDER BY hs.service_key)
        FROM hub_services hs WHERE hs.provider_id = p.id AND ${licensed}), '[]') AS services
    FROM hub_providers p WHERE ${where.join(' AND ')}
    ORDER BY (p.availability_confirmed_at > now() - interval '${FRESH_DAYS} days') DESC NULLS LAST, p.completeness DESC, p.name
    LIMIT 500`;
  return [sql, params];
}

const CSV_COLS = ['name', 'kind', 'email', 'phone', 'whatsapp', 'website', 'city', 'cities', 'languages', 'services', 'availability', 'confirmed', 'gender'];
const csvRow = (r) => Object.fromEntries(Object.entries({
  name: r.name, kind: r.kind, email: r.email, phone: r.phone, whatsapp: r.whatsapp, website: r.website, city: r.city,
  cities: (r.cities || []).join('; '), languages: (r.languages || []).join('; '),
  services: (r.services || []).map((s) => `${serviceOf(s.service_key)?.en || s.service_key} ${s.price_from ?? ''} ${s.currency}/${s.unit}${s.headcount ? ` x${s.headcount}` : ''}`).join('; '),
  availability: r.availability === 'busy' ? `busy until ${r.busy_until}` : r.availability,
  confirmed: r.availability_confirmed_at ? new Date(r.availability_confirmed_at).toISOString().slice(0, 10) : '', gender: r.gender,
}).map(([k, v]) => [k, csvSafe(v)]));

function sendCsv(res, name, cols, rows) {
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="${name}"`);
  res.set('Cache-Control', 'private, no-store');
  res.send('\uFEFF' + toCsv(cols, rows)); // the BOM makes Excel read Arabic as UTF-8
}

export function hubAdminRoutes(pool) {
  const router = express.Router();
  const gate = requireEmployee(pool);

  router.get('/hub/taxonomy', gate, (req, res) => res.json({ ...TAXONOMY, host: hubOrigin() }));

  router.get('/hub/summary', gate, async (req, res, next) => {
    try {
      const { rows } = await pool.query(`SELECT kind, status, count(*)::int AS n FROM hub_providers GROUP BY 1, 2`);
      const { rows: [w] } = await pool.query(`SELECT count(*)::int AS n, count(*) FILTER (WHERE contacted_at IS NULL)::int AS new FROM hub_client_waitlist`);
      const { rows: [o] } = await pool.query(`SELECT min(submitted_at) AS oldest FROM hub_providers WHERE status = 'pending'`);
      res.json({ counts: rows, waitlist: w, oldest_pending: o.oldest });
    } catch (e) { next(e); }
  });

  router.get('/hub/providers', gate, async (req, res, next) => {
    try {
      const status = Object.values(DECISIONS).concat(['draft', 'pending']).includes(req.query.status) ? req.query.status : 'pending';
      const { rows } = await pool.query(
        `SELECT p.id, p.kind, p.name, p.city, p.website, p.domain, p.domain_verified, p.completeness, p.status, p.submitted_at, p.updated_at,
                (SELECT count(*)::int FROM hub_media m WHERE m.provider_id = p.id) AS media,
                (SELECT count(*)::int FROM hub_media m WHERE m.provider_id = p.id AND m.kind = 'licence' AND m.checked_at IS NULL) AS unchecked_licences,
                (SELECT string_agg(service_key, ',') FROM hub_services s WHERE s.provider_id = p.id) AS services,
                (SELECT email FROM hub_people h WHERE h.provider_id = p.id ORDER BY created_at LIMIT 1) AS email
           FROM hub_providers p WHERE p.status = $1 ORDER BY COALESCE(p.submitted_at, p.updated_at) LIMIT 500`, [status]);
      res.json(rows);
    } catch (e) { next(e); }
  });

  router.get('/hub/providers/:id', gate, async (req, res, next) => {
    try {
      const id = String(req.params.id);
      const p = (await pool.query(`SELECT *, to_char(busy_until,'YYYY-MM-DD') AS busy_until FROM hub_providers WHERE id::text = $1`, [id])).rows[0];
      if (!p) return bad(res, 'Not found', 404);
      const [people, services, media, blocked, answers] = await Promise.all([
        pool.query(`SELECT id, email, name, role, (approved_at IS NOT NULL) AS approved, last_seen_at, created_at FROM hub_people WHERE provider_id = $1 ORDER BY created_at`, [p.id]),
        pool.query(`SELECT service_key, unit, price_from, price_to, currency, headcount, note FROM hub_services WHERE provider_id = $1 ORDER BY service_key`, [p.id]),
        pool.query(`SELECT id, kind, url, file_name, label, service_key, licence_no, issuer, to_char(expires_on,'YYYY-MM-DD') AS expires_on, checked_at, (file_object IS NOT NULL) AS private FROM hub_media WHERE provider_id = $1 ORDER BY created_at`, [p.id]),
        pool.query(`SELECT to_char(from_date,'YYYY-MM-DD') AS from_date, to_char(to_date,'YYYY-MM-DD') AS to_date, note FROM hub_blocked_dates WHERE provider_id = $1 AND to_date >= current_date ORDER BY from_date`, [p.id]),
        pool.query(`SELECT r.title, x.answer, x.answer_note, x.answered_at FROM hub_request_recipients x JOIN hub_requests r ON r.id = x.request_id WHERE x.provider_id = $1 ORDER BY r.created_at DESC LIMIT 20`, [p.id]),
      ]);
      res.json({ provider: { ...p, fresh: availabilityFresh(p.availability_confirmed_at) }, people: people.rows, services: services.rows, media: media.rows, blocked: blocked.rows, answers: answers.rows });
    } catch (e) { next(e); }
  });

  // Approve, ask for changes, reject or hide. The provider hears about every one
  // but hide, in their own language, with the note.
  router.post('/hub/providers/:id/decision', gate, async (req, res, next) => {
    try {
      const status = DECISIONS[req.body?.decision];
      if (!status) return bad(res, 'Unknown decision');
      const note = str(req.body?.note, 2000);
      if ((status === 'changes_requested' || status === 'rejected') && !note) return bad(res, 'Write a note so they know what to change');
      const { rows: [p] } = await pool.query(
        `UPDATE hub_providers SET status = $2, review_note = $3, reviewed_at = now() WHERE id::text = $1 RETURNING id, name, lang`, [String(req.params.id), status, note]);
      if (!p) return bad(res, 'Not found', 404);
      await auditLog(pool, req.employee, { action: 'hub.decision', targetType: 'hub_provider', targetId: p.id, meta: { status } });
      if (status !== 'hidden') {
        const lang = normalizeLang(p.lang), en = lang === 'en';
        const heading = {
          approved: en ? 'Your EventHub profile is approved' : 'تمت الموافقة على ملفك في EventHub',
          changes_requested: en ? 'Your EventHub profile needs a few changes' : 'يحتاج ملفك في EventHub إلى بعض التعديلات',
          rejected: en ? 'Your EventHub profile was not accepted' : 'لم يُقبل ملفك في EventHub',
        }[status];
        const lead = status === 'approved'
          ? (en ? 'We can now contact you when work comes up. Keep your availability current: confirm it every two weeks.' : 'يمكننا الآن التواصل معك عند توفر فرص عمل. حافظ على تحديث مواعيدك وأكّدها كل أسبوعين.')
          : '';
        const people = (await pool.query(`SELECT email FROM hub_people WHERE provider_id = $1 AND approved_at IS NOT NULL`, [p.id])).rows;
        for (const x of people) {
          sendHub(x.email, lang, heading, heading, `${lead ? `<p>${lead}</p>` : ''}${note ? `<p style="white-space:pre-wrap">${escHtml(note)}</p>` : ''}<p><a href="${hubOrigin()}/me">${en ? 'Open your profile' : 'افتح ملفك'}</a></p>`).catch(() => {});
        }
      }
      res.json({ ok: true, status });
    } catch (e) { next(e); }
  });

  router.post('/hub/media/:id/check', gate, async (req, res, next) => {
    try {
      const on = req.body?.checked !== false;
      const expires = req.body?.expires_on === undefined ? undefined : date(req.body.expires_on);
      const { rows: [m] } = await pool.query(
        `UPDATE hub_media SET checked_at = ${on ? 'now()' : 'NULL'}${expires !== undefined ? ', expires_on = $2' : ''} WHERE id::text = $1 AND kind IN ('licence','certificate','registration','cv') RETURNING id, provider_id`,
        expires !== undefined ? [String(req.params.id), expires] : [String(req.params.id)]);
      if (!m) return bad(res, 'Not found', 404);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  router.get('/hub/media/:id/file', gate, async (req, res, next) => {
    try {
      const m = (await pool.query(`SELECT id, provider_id, kind, file_object FROM hub_media WHERE id::text = $1`, [String(req.params.id)])).rows[0];
      if (!m?.file_object) return bad(res, 'Not found', 404);
      await auditLog(pool, req.employee, { action: 'hub.file_view', targetType: 'hub_media', targetId: m.id, meta: { provider: m.provider_id, kind: m.kind } });
      if (!(await streamPrivateFile(m.file_object, res))) return bad(res, 'Not found', 404);
    } catch (e) { next(e); }
  });

  // ── search ─────────────────────────────────────────────────
  router.get('/hub/search', gate, async (req, res, next) => {
    try { const [sql, params] = searchQuery(req.query); res.json((await pool.query(sql, params)).rows); }
    catch (e) { next(e); }
  });
  router.get('/hub/search.csv', gate, async (req, res, next) => {
    try {
      const [sql, params] = searchQuery(req.query);
      sendCsv(res, 'eventhub-search.csv', CSV_COLS, (await pool.query(sql, params)).rows.map(csvRow));
    } catch (e) { next(e); }
  });

  // ── shortlists ─────────────────────────────────────────────
  router.get('/hub/shortlists', gate, async (req, res, next) => {
    try {
      res.json((await pool.query(`SELECT s.id, s.name, s.created_at, (SELECT count(*)::int FROM hub_shortlist_items i WHERE i.shortlist_id = s.id) AS n
        FROM hub_shortlists s ORDER BY s.created_at DESC`)).rows);
    } catch (e) { next(e); }
  });
  router.post('/hub/shortlists', gate, async (req, res, next) => {
    try {
      const name = str(req.body?.name, 120);
      if (!name) return bad(res, 'Name the shortlist');
      const { rows: [s] } = await pool.query(`INSERT INTO hub_shortlists (name, created_by) VALUES ($1, $2) RETURNING id, name`, [name, req.employee.id || null]);
      res.json(s);
    } catch (e) { next(e); }
  });
  router.get('/hub/shortlists/:id', gate, async (req, res, next) => {
    try {
      const s = (await pool.query(`SELECT id, name FROM hub_shortlists WHERE id::text = $1`, [String(req.params.id)])).rows[0];
      if (!s) return bad(res, 'Not found', 404);
      s.items = (await pool.query(
        `SELECT p.id, p.kind, p.name, p.city, p.status, p.availability, to_char(p.busy_until,'YYYY-MM-DD') AS busy_until, p.availability_confirmed_at, i.note,
                (SELECT email FROM hub_people h WHERE h.provider_id = p.id AND h.role = 'owner' ORDER BY created_at LIMIT 1) AS email, p.phone, p.whatsapp
           FROM hub_shortlist_items i JOIN hub_providers p ON p.id = i.provider_id WHERE i.shortlist_id = $1 ORDER BY i.added_at`, [s.id])).rows;
      res.json(s);
    } catch (e) { next(e); }
  });
  router.post('/hub/shortlists/:id/items', gate, async (req, res, next) => {
    try {
      const ids = [].concat(req.body?.provider_ids || []).map(String).slice(0, 500);
      const { rowCount } = await pool.query(
        `INSERT INTO hub_shortlist_items (shortlist_id, provider_id) SELECT s.id, p.id FROM hub_shortlists s, hub_providers p
          WHERE s.id::text = $1 AND p.id::text = ANY($2::text[]) ON CONFLICT DO NOTHING`, [String(req.params.id), ids]);
      res.json({ ok: true, added: rowCount });
    } catch (e) { next(e); }
  });
  router.delete('/hub/shortlists/:id/items/:pid', gate, async (req, res, next) => {
    try {
      await pool.query(`DELETE FROM hub_shortlist_items WHERE shortlist_id::text = $1 AND provider_id::text = $2`, [String(req.params.id), String(req.params.pid)]);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });
  router.delete('/hub/shortlists/:id', gate, async (req, res, next) => {
    try { await pool.query(`DELETE FROM hub_shortlists WHERE id::text = $1`, [String(req.params.id)]); res.json({ ok: true }); }
    catch (e) { next(e); }
  });

  // ── requests to providers ──────────────────────────────────
  // Sent only to approved providers; each gets one email per approved person,
  // with a link that answers this request and nothing else.
  router.post('/hub/requests', gate, async (req, res, next) => {
    try {
      const b = req.body || {};
      const title = str(b.title, 160);
      if (!title) return bad(res, 'Give the request a title');
      let ids = [].concat(b.provider_ids || []).map(String);
      if (b.shortlist_id) ids = ids.concat((await pool.query(`SELECT provider_id::text AS id FROM hub_shortlist_items WHERE shortlist_id::text = $1`, [String(b.shortlist_id)])).rows.map((r) => r.id));
      const targets = (await pool.query(`SELECT id, lang FROM hub_providers WHERE id::text = ANY($1::text[]) AND status = 'approved'`, [[...new Set(ids)].slice(0, 1000)])).rows;
      if (!targets.length) return bad(res, 'No approved providers to send to');
      const target = b.target_count === '' || b.target_count == null ? null : Number(b.target_count);
      if (target != null && !(Number.isInteger(target) && target > 0 && target < 100000)) return bad(res, 'How many you need is a whole number');
      const { rows: [r] } = await pool.query(
        `INSERT INTO hub_requests (title, body, service_key, city, starts_on, ends_on, target_count, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
        [title, str(b.body, 4000), serviceOf(b.service_key) ? b.service_key : null, str(b.city, 80), date(b.starts_on), date(b.ends_on), target, req.employee.id || null]);
      const when = [r.starts_on && date(b.starts_on), r.ends_on && date(b.ends_on)].filter(Boolean).join(' – ');
      let sent = 0;
      for (const t of targets) {
        const token = newRequestToken();
        await pool.query(`INSERT INTO hub_request_recipients (request_id, provider_id, token) VALUES ($1,$2,$3)`, [r.id, t.id, token]);
        const lang = normalizeLang(t.lang), T = HUB_TEXT[lang];
        const people = (await pool.query(`SELECT email FROM hub_people WHERE provider_id = $1 AND approved_at IS NOT NULL`, [t.id])).rows;
        let ok = false;
        for (const x of people) {
          ok = (await sendHub(x.email, lang, `${T.an_h}: ${title}`, title,
            `<p>${escHtml([r.city, when].filter(Boolean).join(' · '))}</p><p style="white-space:pre-wrap">${escHtml(r.body || '')}</p>
             <p><a href="${hubOrigin()}/r/${token}" style="display:inline-block;background:#624185;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">${T.rq_yes} / ${T.rq_no}</a></p>
             <p style="color:#5d566a;font-size:13px">${T.rq_fine}</p>`)) || ok;
        }
        await pool.query(`UPDATE hub_request_recipients SET emailed_ok = $3 WHERE request_id = $1 AND provider_id = $2`, [r.id, t.id, ok]);
        if (ok) sent++;
      }
      res.json({ ok: true, id: r.id, recipients: targets.length, emailed: sent });
    } catch (e) { next(e); }
  });
  router.get('/hub/requests', gate, async (req, res, next) => {
    try {
      res.json((await pool.query(
        `SELECT r.id, r.title, r.city, r.service_key, to_char(r.starts_on,'YYYY-MM-DD') AS starts_on, to_char(r.ends_on,'YYYY-MM-DD') AS ends_on, r.target_count, r.created_at, r.closed_at,
                count(x.*)::int AS sent, count(*) FILTER (WHERE x.answer = 'yes')::int AS yes, count(*) FILTER (WHERE x.answer = 'no')::int AS no
           FROM hub_requests r LEFT JOIN hub_request_recipients x ON x.request_id = r.id GROUP BY r.id ORDER BY r.created_at DESC LIMIT 200`)).rows);
    } catch (e) { next(e); }
  });
  router.get('/hub/requests/:id', gate, async (req, res, next) => {
    try {
      const r = (await pool.query(`SELECT * FROM hub_requests WHERE id::text = $1`, [String(req.params.id)])).rows[0];
      if (!r) return bad(res, 'Not found', 404);
      r.recipients = (await pool.query(
        `SELECT p.id, p.name, p.kind, p.phone, p.whatsapp, x.answer, x.answer_note, x.answered_at, x.emailed_ok,
                (SELECT email FROM hub_people h WHERE h.provider_id = p.id AND h.role = 'owner' ORDER BY created_at LIMIT 1) AS email
           FROM hub_request_recipients x JOIN hub_providers p ON p.id = x.provider_id WHERE x.request_id = $1 ORDER BY x.answer NULLS LAST, p.name`, [r.id])).rows;
      res.json(r);
    } catch (e) { next(e); }
  });
  router.post('/hub/requests/:id/close', gate, async (req, res, next) => {
    try {
      await pool.query(`UPDATE hub_requests SET closed_at = COALESCE(closed_at, now()) WHERE id::text = $1`, [String(req.params.id)]);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // ── the client waitlist ────────────────────────────────────
  const WL_COLS = `id, name, email, company, job_title, phone, country, services, events_per_year, note, lang, contacted_at, created_at`;
  router.get('/hub/waitlist', gate, async (req, res, next) => {
    try { res.json((await pool.query(`SELECT ${WL_COLS} FROM hub_client_waitlist ORDER BY created_at DESC LIMIT 2000`)).rows); }
    catch (e) { next(e); }
  });
  router.get('/hub/waitlist.csv', gate, async (req, res, next) => {
    try {
      const rows = (await pool.query(`SELECT ${WL_COLS} FROM hub_client_waitlist ORDER BY created_at`)).rows.map((r) => Object.fromEntries(Object.entries({
        ...r, services: (r.services || []).join('; '), contacted_at: r.contacted_at ? new Date(r.contacted_at).toISOString().slice(0, 10) : '',
        created_at: new Date(r.created_at).toISOString().slice(0, 10),
      }).map(([k, v]) => [k, csvSafe(v)])));
      sendCsv(res, 'eventhub-client-waitlist.csv', ['name', 'email', 'company', 'job_title', 'phone', 'country', 'services', 'events_per_year', 'note', 'lang', 'contacted_at', 'created_at'], rows);
    } catch (e) { next(e); }
  });
  router.post('/hub/waitlist/:id/contacted', gate, async (req, res, next) => {
    try {
      const { rowCount } = await pool.query(`UPDATE hub_client_waitlist SET contacted_at = ${req.body?.contacted === false ? 'NULL' : 'now()'} WHERE id::text = $1`, [String(req.params.id)]);
      if (!rowCount) return bad(res, 'Not found', 404);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });
  // Erasure on request.
  router.delete('/hub/waitlist/:id', gate, async (req, res, next) => {
    try { await pool.query(`DELETE FROM hub_client_waitlist WHERE id::text = $1`, [String(req.params.id)]); res.json({ ok: true }); }
    catch (e) { next(e); }
  });

  return router;
}

// ── scheduled work (server.js CRON_JOBS 'eventhub') ─────────
// 1. A monthly "still available?" email to approved providers whose availability
//    is older than FRESH_DAYS*2, claimed with a conditional UPDATE so overlapping
//    runs send once. 2. Drafts nobody touched for 180 days are deleted.
export async function runHubSweep(pool) {
  const { rows } = await pool.query(
    `UPDATE hub_providers SET availability_reminded_at = now()
      WHERE id IN (SELECT id FROM hub_providers WHERE status = 'approved' AND availability <> 'not_taking'
                     AND COALESCE(availability_confirmed_at, created_at) < now() - interval '28 days'
                     AND (availability_reminded_at IS NULL OR availability_reminded_at < now() - interval '30 days')
                   ORDER BY availability_reminded_at NULLS FIRST LIMIT 50 FOR UPDATE SKIP LOCKED)
      RETURNING id, lang`);
  let reminded = 0;
  for (const p of rows) {
    const lang = normalizeLang(p.lang), en = lang === 'en';
    const people = (await pool.query(`SELECT email FROM hub_people WHERE provider_id = $1 AND approved_at IS NOT NULL`, [p.id])).rows;
    for (const x of people) {
      const ok = await sendHub(x.email, lang, en ? 'Are you still available for event work?' : 'هل ما زلت متاحًا لأعمال الفعاليات؟',
        en ? 'Are you still available?' : 'هل ما زلت متاحًا؟',
        `<p>${en ? 'We look for people who confirmed their availability recently first. Open your profile and press "Still available", or update your dates.' : 'نبدأ بالأشخاص الذين أكدوا توفرهم مؤخرًا. افتح ملفك واضغط "ما زلت متاحًا" أو حدّث مواعيدك.'}</p>
         <p><a href="${hubOrigin()}/me#availability">${en ? 'Open your availability' : 'افتح مواعيدك'}</a></p>`);
      if (ok) reminded++;
    }
  }
  const { rows: stale } = await pool.query(
    `SELECT id, EXISTS (SELECT 1 FROM hub_media m WHERE m.provider_id = p.id AND m.file_object IS NOT NULL) AS files
       FROM hub_providers p WHERE status = 'draft' AND updated_at < now() - interval '180 days' LIMIT 200`);
  if (stale.length) await pool.query(`DELETE FROM hub_providers WHERE id = ANY($1::uuid[]) AND status = 'draft'`, [stale.map((x) => x.id)]);
  // Their private files go too (the media rows cascaded with the provider).
  for (const g of stale.filter((x) => x.files)) await deletePrivatePrefix(`hub/${g.id}/`).catch((e) => reportError(e, { kind: 'hub-sweep-files' }));
  const drafts = stale.length;
  await pool.query(`DELETE FROM hub_codes WHERE expires_at < now() - interval '1 day'`);
  return { reminded, drafts_deleted: drafts };
}
