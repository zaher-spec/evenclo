import React, { useEffect, useState } from 'react';
import { View, Text, FlatList, TouchableOpacity, ActivityIndicator } from 'react-native';
import { api } from '../api';
import { fullSync } from '../sync';
import { C, S } from '../theme';

export default function EventPickerScreen({ onPicked, me }) {
  const [events, setEvents] = useState(null);
  const [syncing, setSyncing] = useState(null);
  const [err, setErr] = useState('');
  useEffect(() => { api('/events').then(setEvents).catch(e => setErr(e.message)); }, []);
  const pick = async (ev) => {
    setSyncing({ ev, got: 0, total: 0 });
    try {
      await fullSync(ev.id, (got, total) => setSyncing({ ev, got, total }));
      onPicked(ev);
    } catch (e) {
      // offline pick still allowed — the local mirror may exist from before
      setErr('Sync failed (' + e.message + ') — continuing with local data');
      onPicked(ev);
    }
  };
  if (err && !events) return <View style={[S.screen, { justifyContent: 'center', padding: 26 }]}><Text style={{ color: C.danger }}>{err}</Text></View>;
  if (!events) return <View style={[S.screen, { justifyContent: 'center' }]}><ActivityIndicator color={C.purple} /></View>;
  if (syncing) return (
    <View style={[S.screen, { justifyContent: 'center', alignItems: 'center', padding: 26 }]}>
      <ActivityIndicator color={C.purple} />
      <Text style={{ color: C.text, marginTop: 14, fontWeight: '700' }}>{syncing.ev.title}</Text>
      <Text style={{ color: C.muted, marginTop: 4 }}>Downloading attendees… {syncing.got}{syncing.total ? ` / ${syncing.total}` : ''}</Text>
    </View>
  );
  return (
    <View style={[S.screen, { padding: 20 }]}>
      <Text style={[S.h1, { marginBottom: 4 }]}>Choose event</Text>
      <Text style={{ color: C.muted, marginBottom: 14 }}>{me ? me.email + ' · ' + me.role : ''}</Text>
      <FlatList data={events} keyExtractor={e => e.id} renderItem={({ item }) => (
        <TouchableOpacity style={[S.card, { marginBottom: 10 }]} onPress={() => pick(item)}>
          <Text style={{ color: C.text, fontWeight: '700', fontSize: 16 }}>{item.title}</Text>
          <Text style={{ color: C.dim, marginTop: 3 }}>{item.slug}.evenclo.com</Text>
        </TouchableOpacity>
      )} />
    </View>
  );
}
