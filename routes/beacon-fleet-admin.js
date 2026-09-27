// routes/beacon-fleet-admin.js
// evenclo's own rented beacon fleet (migrations/091's beacon_fleet table):
// platform-global capital, owned and inventoried by employees, never by a
// tenant — a tenant does not buy beacons, an event borrows them for its run.
// Mounted at /admin/api, guarded exactly like every other router there
// (routes/admin.js's requireEmployee(pool)). Edited from the "Beacon fleet"
// section of admin-dashboard.html.
import express from 'express';
import { requireEmployee } from '../auth.js';

const STATUSES = new Set(['active', 'lost', 'retired']);
const num = (v) => (typeof v === 'number' ? v : Number(v));

export default function beaconFleetAdminRoutes(pool) {
  const router = express.Router();
  router.use(requireEmployee(pool));

  router.get('/beacon-fleet', async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT f.*,
                (SELECT count(*)::int FROM beacon_deployments d
                  WHERE d.beacon_id = f.id AND d.removed_at IS NULL) AS live_deployments
           FROM beacon_fleet f ORDER BY f.label`);
      res.json(rows);
    } catch (e) { next(e); }
  });

  router.post('/beacon-fleet', async (req, res, next) => {
    try {
      const b = req.body || {};
      const label = String(b.label || '').trim();
      if (!label) return res.status(400).json({ error: 'label is required' });
      const { rows } = await pool.query(
        `INSERT INTO beacon_fleet (label, ibeacon_uuid, major, minor, tx_power, notes)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
        [label, b.ibeacon_uuid ? String(b.ibeacon_uuid).trim() : null,
         Number.isFinite(num(b.major)) ? num(b.major) : null,
         Number.isFinite(num(b.minor)) ? num(b.minor) : null,
         Number.isFinite(num(b.tx_power)) ? num(b.tx_power) : -59,
         b.notes ? String(b.notes).slice(0, 2000) : null]);
      res.status(201).json(rows[0]);
    } catch (e) {
      if (e.code === '23505') {
        return res.status(409).json({ error: 'That label, or that UUID/major/minor combination, is already in the fleet' });
      }
      next(e);
    }
  });

  // CSV-ish bulk add: one beacon per line, "label" or "label,uuid,major,minor".
  // Every line is its own statement so one bad or duplicate row does not sink
  // the rest of the paste — the caller gets back which ones landed.
  router.post('/beacon-fleet/bulk', async (req, res, next) => {
    try {
      const lines = String((req.body && req.body.text) || '')
        .split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 500);
      if (!lines.length) return res.status(400).json({ error: 'Nothing to add' });

      const created = [];
      const errors = [];
      for (const line of lines) {
        const [label, uuid, major, minor] = line.split(',').map((s) => (s || '').trim());
        if (!label) continue;
        try {
          const { rows } = await pool.query(
            `INSERT INTO beacon_fleet (label, ibeacon_uuid, major, minor)
             VALUES ($1,$2,$3,$4) RETURNING *`,
            [label, uuid || null,
             Number.isFinite(num(major)) ? num(major) : null,
             Number.isFinite(num(minor)) ? num(minor) : null]);
          created.push(rows[0]);
        } catch (e) {
          errors.push({ line, error: e.code === '23505' ? 'duplicate label or UUID/major/minor' : e.message });
        }
      }
      res.status(201).json({ created, errors });
    } catch (e) { next(e); }
  });

  router.patch('/beacon-fleet/:id', async (req, res, next) => {
    try {
      const b = req.body || {};
      const sets = [], vals = [req.params.id];
      let i = 2;
      if ('label' in b) { sets.push(`label = $${i++}`); vals.push(String(b.label).trim()); }
      if ('status' in b) {
        if (!STATUSES.has(b.status)) return res.status(400).json({ error: `status must be one of ${[...STATUSES].join(', ')}` });
        sets.push(`status = $${i++}`); vals.push(b.status);
      }
      if ('battery_pct' in b) {
        const v = num(b.battery_pct);
        sets.push(`battery_pct = $${i++}`);
        vals.push(Number.isFinite(v) ? Math.max(0, Math.min(100, Math.round(v))) : null);
      }
      if ('notes' in b) { sets.push(`notes = $${i++}`); vals.push(b.notes ? String(b.notes).slice(0, 2000) : null); }
      if ('tx_power' in b) { sets.push(`tx_power = $${i++}`); vals.push(Number.isFinite(num(b.tx_power)) ? num(b.tx_power) : -59); }
      if (!sets.length) return res.status(400).json({ error: 'Nothing to update' });

      const { rows } = await pool.query(
        `UPDATE beacon_fleet SET ${sets.join(', ')} WHERE id = $1 RETURNING *`, vals);
      if (!rows.length) return res.status(404).json({ error: 'Beacon not found' });
      res.json(rows[0]);
    } catch (e) {
      if (e.code === '23505') return res.status(409).json({ error: 'That label is already in use' });
      next(e);
    }
  });

  router.delete('/beacon-fleet/:id', async (req, res, next) => {
    try {
      const { rows } = await pool.query(`DELETE FROM beacon_fleet WHERE id = $1 RETURNING id`, [req.params.id]);
      if (!rows.length) return res.status(404).json({ error: 'Beacon not found' });
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  return router;
}
