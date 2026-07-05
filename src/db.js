import * as SQLite from 'expo-sqlite';

let db;
export async function initDb() {
  db = await SQLite.openDatabaseAsync('evenclo.db');
  await db.execAsync(`
    CREATE TABLE IF NOT EXISTS attendees (
      id TEXT PRIMARY KEY, event_id TEXT, email TEXT, full_name TEXT, status TEXT,
      qr_code TEXT, attendee_type_id TEXT, attendee_type_name TEXT,
      tags TEXT, notes TEXT, checked_in_at TEXT, checked_out_at TEXT,
      created_at TEXT, responses TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_att_event ON attendees(event_id);
    CREATE INDEX IF NOT EXISTS idx_att_qr ON attendees(qr_code);
    CREATE TABLE IF NOT EXISTS scan_queue (
      id INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT, qr_code TEXT,
      registrant_id TEXT, mode TEXT, scanned_at TEXT
    );
    CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
  `);
  return db;
}
export function getDb() { return db; }

export async function upsertAttendees(eventId, rows) {
  await db.withTransactionAsync(async () => {
    for (const r of rows) {
      await db.runAsync(
        `INSERT OR REPLACE INTO attendees (id,event_id,email,full_name,status,qr_code,attendee_type_id,attendee_type_name,tags,notes,checked_in_at,checked_out_at,created_at,responses)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [r.id, eventId, r.email, r.full_name, r.status, r.qr_code, r.attendee_type_id,
         r.attendee_type_name || null, JSON.stringify(r.tags || []), r.notes || null,
         r.checked_in_at || null, r.checked_out_at || null, r.created_at || null,
         JSON.stringify(r.responses || {})]);
    }
  });
}
export async function localSearch(eventId, q, limit = 30) {
  const like = `%${q}%`;
  return db.getAllAsync(
    `SELECT * FROM attendees WHERE event_id = ? AND (full_name LIKE ? OR email LIKE ?) ORDER BY full_name LIMIT ?`,
    [eventId, like, like, limit]);
}
export async function localByQr(eventId, qr) {
  return db.getFirstAsync(`SELECT * FROM attendees WHERE event_id = ? AND qr_code = ?`, [eventId, qr]);
}
export async function localApplyScan(id, mode) {
  const now = new Date().toISOString();
  if (mode === 'out') await db.runAsync(`UPDATE attendees SET checked_out_at = COALESCE(checked_out_at, ?) WHERE id = ?`, [now, id]);
  else await db.runAsync(`UPDATE attendees SET checked_in_at = COALESCE(checked_in_at, ?), checked_out_at = NULL WHERE id = ?`, [now, id]);
}
export async function enqueueScan(eventId, { qr_code, registrant_id, mode }) {
  await db.runAsync(`INSERT INTO scan_queue (event_id, qr_code, registrant_id, mode, scanned_at) VALUES (?,?,?,?,?)`,
    [eventId, qr_code || null, registrant_id || null, mode, new Date().toISOString()]);
}
export async function queuedScans(eventId, limit = 500) {
  return db.getAllAsync(`SELECT * FROM scan_queue WHERE event_id = ? ORDER BY id LIMIT ?`, [eventId, limit]);
}
export async function clearQueued(ids) {
  if (!ids.length) return;
  await db.runAsync(`DELETE FROM scan_queue WHERE id IN (${ids.map(() => '?').join(',')})`, ids);
}
export async function queueCount(eventId) {
  const r = await db.getFirstAsync(`SELECT COUNT(*) AS n FROM scan_queue WHERE event_id = ?`, [eventId]);
  return r ? r.n : 0;
}
export async function localStats(eventId) {
  return db.getFirstAsync(
    `SELECT COUNT(*) AS total,
            SUM(CASE WHEN checked_in_at IS NOT NULL THEN 1 ELSE 0 END) AS checked_in,
            SUM(CASE WHEN checked_out_at IS NOT NULL THEN 1 ELSE 0 END) AS checked_out,
            SUM(CASE WHEN checked_in_at IS NOT NULL AND checked_out_at IS NULL THEN 1 ELSE 0 END) AS currently_in
     FROM attendees WHERE event_id = ?`, [eventId]);
}
