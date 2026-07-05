import { api } from './api';
import { upsertAttendees, queuedScans, clearQueued, localByQr, localApplyScan, enqueueScan } from './db';

export async function fullSync(eventId, onProgress) {
  let page = 1, total = 0, got = 0;
  for (;;) {
    const d = await api(`/events/${eventId}/registrants2?page=${page}&per_page=200&include=responses`);
    total = d.total; got += d.rows.length;
    await upsertAttendees(eventId, d.rows);
    if (onProgress) onProgress(got, total);
    if (got >= total || !d.rows.length) break;
    page++;
  }
  return { total };
}

export async function drainQueue(eventId) {
  const rows = await queuedScans(eventId);
  if (!rows.length) return { drained: 0 };
  const scans = rows.map(r => ({ qr_code: r.qr_code || undefined, registrant_id: r.registrant_id || undefined, mode: r.mode, scanned_at: r.scanned_at }));
  const res = await api(`/events/${eventId}/checkin/sync`, { method: 'POST', body: { scans } });
  await clearQueued(rows.map(r => r.id));
  return { drained: rows.length, results: res.results };
}

// One scan, online-first with a seamless offline fallback.
export async function performScan(eventId, { qr_code, registrant_id, mode }) {
  try {
    const d = await api(`/events/${eventId}/checkin`, { method: 'POST', body: { qr_code, registrant_id, mode } });
    if (d.registrant) await upsertAttendees(eventId, [d.registrant]);
    return { online: true, ...d };
  } catch (err) {
    if (err.auth) throw err;
    // offline: resolve against the local mirror, apply locally, queue for sync
    const reg = qr_code ? await localByQr(eventId, qr_code)
                        : await require('./db').getDb().getFirstAsync(`SELECT * FROM attendees WHERE id = ?`, [registrant_id]);
    if (!reg) return { online: false, not_found: true };
    if (['cancelled', 'rejected'].includes(reg.status)) return { online: false, registrant: reg, blocked: true };
    if (mode === 'out') {
      if (!reg.checked_in_at) return { online: false, registrant: reg, not_checked_in: true };
      if (reg.checked_out_at) return { online: false, registrant: reg, already_checked_out: true };
    } else if (reg.checked_in_at && !reg.checked_out_at) {
      return { online: false, registrant: reg, already_checked_in: true };
    }
    await localApplyScan(reg.id, mode);
    await enqueueScan(eventId, { qr_code, registrant_id: reg.id, mode });
    return { online: false, registrant: { ...reg, checked_in_at: reg.checked_in_at || new Date().toISOString() }, queued: true, reentry: !!(reg.checked_in_at && reg.checked_out_at && mode !== 'out') };
  }
}
