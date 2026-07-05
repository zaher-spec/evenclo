import React, { useState, useEffect, useCallback } from 'react';
import { View, Text, TextInput, FlatList, TouchableOpacity, RefreshControl } from 'react-native';
import { api } from '../api';
import { localSearch } from '../db';
import { C, S } from '../theme';

// Attendee management: partial search + filters (status / type / check-in /
// the client's custom registration fields). Online-first, local mirror when offline.
export default function AttendeesScreen({ event, navigation, me }) {
  const [q, setQ] = useState('');
  const [rows, setRows] = useState([]);
  const [offline, setOffline] = useState(false);
  const [filters, setFilters] = useState({});          // { status, type, checked_in, ['resp_<id>']: v }
  const [fields, setFields] = useState([]);
  const [types, setTypes] = useState([]);
  const [showFilters, setShowFilters] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const canAdd = me && (me.role === 'owner' || me.role === 'admin');

  useEffect(() => {
    api(`/events/${event.id}/registration-fields2`).then(setFields).catch(() => {});
    api(`/events/${event.id}/attendee-types2`).then(setTypes).catch(() => {});
  }, [event.id]);

  const load = useCallback(async () => {
    try {
      const p = new URLSearchParams({ per_page: '50', include: 'responses' });
      if (q) p.set('q', q);
      for (const [k, v] of Object.entries(filters)) if (v) p.set(k, v);
      const d = await api(`/events/${event.id}/registrants2?` + p.toString());
      setRows(d.rows); setOffline(false);
    } catch (e) {
      const local = await localSearch(event.id, q);
      setRows(local.map(r => ({ ...r, tags: JSON.parse(r.tags || '[]') })));
      setOffline(true);
    }
  }, [q, filters, event.id]);

  useEffect(() => { const t = setTimeout(load, 300); return () => clearTimeout(t); }, [load]);

  const chip = (label, active, onPress) => (
    <TouchableOpacity key={label} onPress={onPress} style={{ paddingVertical: 6, paddingHorizontal: 12, borderRadius: 16, borderWidth: 1, borderColor: active ? C.purple : C.border, backgroundColor: active ? 'rgba(108,71,255,.18)' : C.surface, marginRight: 6, marginBottom: 6 }}>
      <Text style={{ color: active ? C.text : C.muted, fontSize: 12, fontWeight: '600' }}>{label}</Text>
    </TouchableOpacity>
  );
  const setF = (k, v) => setFilters(f => ({ ...f, [k]: f[k] === v ? '' : v }));

  return (
    <View style={[S.screen, { padding: 14 }]}>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <TextInput style={[S.input, { flex: 1 }]} placeholder="Search name or email…" placeholderTextColor={C.dim} value={q} onChangeText={setQ} />
        <TouchableOpacity style={S.btn2} onPress={() => setShowFilters(s => !s)}><Text style={{ color: C.text }}>⚙︎</Text></TouchableOpacity>
        {canAdd && <TouchableOpacity style={S.btn} onPress={() => navigation.navigate('AttendeeDetail', { id: null })}><Text style={S.btnText}>+</Text></TouchableOpacity>}
      </View>
      {offline ? <Text style={{ color: C.accent, fontSize: 11, marginTop: 6 }}>Offline — searching the local copy (custom filters unavailable)</Text> : null}
      {showFilters && (
        <View style={{ marginTop: 10 }}>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
            {['confirmed', 'pending', 'waitlisted', 'cancelled'].map(s => chip(s, filters.status === s, () => setF('status', s)))}
            {chip('inside', filters.checked_in === '1' && filters.checked_out === '0', () => setFilters(f => f.checked_in === '1' ? { ...f, checked_in: '', checked_out: '' } : { ...f, checked_in: '1', checked_out: '0' }))}
            {chip('not arrived', filters.checked_in === '0' && !filters.checked_out, () => setF('checked_in', '0'))}
            {types.map(t => chip(t.name, filters.type === t.id, () => setF('type', t.id)))}
          </View>
          {fields.filter(f => ['text', 'select', 'radio'].includes(f.type)).slice(0, 4).map(f => (
            <TextInput key={f.id} style={[S.input, { marginTop: 6, paddingVertical: 8 }]} placeholder={'Filter: ' + f.label}
              placeholderTextColor={C.dim} value={filters['resp_' + f.id] || ''} onChangeText={v => setFilters(x => ({ ...x, ['resp_' + f.id]: v }))} />
          ))}
        </View>
      )}
      <FlatList
        style={{ marginTop: 12 }} data={rows} keyExtractor={r => r.id}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }} tintColor={C.purple} />}
        renderItem={({ item: r }) => {
          const inside = r.checked_in_at && !r.checked_out_at;
          return (
            <TouchableOpacity style={[S.card, { marginBottom: 8, borderColor: inside ? C.ok : C.border }]} onPress={() => navigation.navigate('AttendeeDetail', { id: r.id })}>
              <Text style={{ color: C.text, fontWeight: '700' }}>{r.full_name}</Text>
              <Text style={{ color: C.muted, fontSize: 12, marginTop: 2 }}>{r.email} · {r.attendee_type_name || '—'} · {r.status}{inside ? ' · ✓ inside' : r.checked_out_at ? ' · ↩ left' : ''}</Text>
            </TouchableOpacity>
          );
        }}
        ListEmptyComponent={<Text style={{ color: C.dim, textAlign: 'center', marginTop: 30 }}>No attendees match.</Text>}
      />
    </View>
  );
}
