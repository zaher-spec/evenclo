import React, { useEffect, useState, useCallback } from 'react';
import { View, Text, TouchableOpacity, FlatList } from 'react-native';
import { api } from '../api';
import { localStats } from '../db';
import { queueCount } from '../db';
import { drainQueue } from '../sync';
import { SYNC_INTERVAL_MS } from '../config';
import { C, S } from '../theme';

// Event stats with drill-downs: tapping Checked in / Checked out opens the
// corresponding attendee list. Falls back to local-mirror stats offline.
export default function StatsScreen({ event }) {
  const [stats, setStats] = useState(null);
  const [offline, setOffline] = useState(false);
  const [queued, setQueued] = useState(0);
  const [drill, setDrill] = useState(null);   // 'in' | 'out' | null
  const [list, setList] = useState([]);

  const refresh = useCallback(async () => {
    setQueued(await queueCount(event.id));
    try {
      if ((await queueCount(event.id)) > 0) await drainQueue(event.id).catch(() => {});
      const s = await api(`/events/${event.id}/checkin/stats`);
      setStats(s); setOffline(false);
      setQueued(await queueCount(event.id));
    } catch (e) {
      setStats(await localStats(event.id)); setOffline(true);
    }
  }, [event.id]);

  useEffect(() => { refresh(); const t = setInterval(refresh, SYNC_INTERVAL_MS); return () => clearInterval(t); }, [refresh]);

  const openDrill = async (kind) => {
    setDrill(kind); setList([]);
    try {
      const p = kind === 'in' ? 'checked_in=1' : 'checked_out=1';
      const d = await api(`/events/${event.id}/registrants2?${p}&per_page=200`);
      setList(d.rows);
    } catch (e) { setList([]); }
  };

  const Box = ({ label, value, onPress, color }) => (
    <TouchableOpacity disabled={!onPress} onPress={onPress} style={[S.card, { flex: 1, alignItems: 'center', margin: 4 }]}>
      <Text style={{ color: color || C.text, fontSize: 30, fontWeight: '900' }}>{value ?? '–'}</Text>
      <Text style={{ color: C.muted, fontSize: 11, textTransform: 'uppercase', letterSpacing: 1, marginTop: 4 }}>{label}</Text>
    </TouchableOpacity>
  );

  if (drill) return (
    <View style={[S.screen, { padding: 14 }]}>
      <TouchableOpacity onPress={() => setDrill(null)}><Text style={{ color: C.purple, fontWeight: '700', marginBottom: 10 }}>‹ Back to stats</Text></TouchableOpacity>
      <Text style={S.h1}>{drill === 'in' ? 'Checked in' : 'Checked out'} ({list.length})</Text>
      <FlatList style={{ marginTop: 10 }} data={list} keyExtractor={r => r.id} renderItem={({ item: r }) => (
        <View style={[S.card, { marginBottom: 6 }]}>
          <Text style={{ color: C.text, fontWeight: '700' }}>{r.full_name}</Text>
          <Text style={{ color: C.muted, fontSize: 12 }}>{r.email} · {new Date(drill === 'in' ? r.checked_in_at : r.checked_out_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</Text>
        </View>
      )} />
    </View>
  );

  return (
    <View style={[S.screen, { padding: 14 }]}>
      <Text style={S.h1}>{event.title}</Text>
      {offline ? <Text style={{ color: C.accent, fontSize: 12, marginTop: 4 }}>Offline — showing this device's local counts</Text> : null}
      {queued > 0 ? <Text style={{ color: C.accent, fontSize: 12, marginTop: 4 }}>{queued} scan(s) queued — will sync automatically</Text> : null}
      <View style={{ flexDirection: 'row', marginTop: 14 }}>
        <Box label="Registrations" value={stats && stats.total} />
        <Box label="In now" value={stats && (stats.currently_in ?? '–')} color={C.ok} />
      </View>
      <View style={{ flexDirection: 'row' }}>
        <Box label="Checked in" value={stats && stats.checked_in} color={C.ok} onPress={() => openDrill('in')} />
        <Box label="Checked out" value={stats && stats.checked_out} color={C.accent} onPress={() => openDrill('out')} />
      </View>
      <Text style={{ color: C.dim, fontSize: 11, marginTop: 10, textAlign: 'center' }}>Tap checked in / out for the full list · auto-refreshes</Text>
    </View>
  );
}
