import React, { useEffect, useState } from 'react';
import { ScrollView, View, Text, TextInput, TouchableOpacity, Alert } from 'react-native';
import { api } from '../api';
import { performScan } from '../sync';
import { C, S } from '../theme';

// Add (owner/admin) or edit (all roles incl. check-in staff) an attendee,
// with in/out actions. Delete is owner/admin only — enforced server-side too.
export default function AttendeeDetailScreen({ route, navigation, event, me }) {
  const id = route.params && route.params.id;
  const isNew = !id;
  const [reg, setReg] = useState(isNew ? { full_name: '', email: '', status: 'confirmed', tags: [] } : null);
  const [types, setTypes] = useState([]);
  const [msg, setMsg] = useState('');
  const canDelete = me && (me.role === 'owner' || me.role === 'admin');

  useEffect(() => {
    api(`/events/${event.id}/attendee-types2`).then(setTypes).catch(() => {});
    if (!isNew) api(`/events/${event.id}/registrants2?per_page=200&include=responses`)
      .then(d => setReg(d.rows.find(r => r.id === id) || null))
      .catch(() => setMsg('Offline — showing nothing; edit requires a connection'));
  }, [id]);

  if (!reg) return <View style={[S.screen, { padding: 20 }]}><Text style={{ color: C.muted }}>{msg || 'Loading…'}</Text></View>;
  const set = (k, v) => setReg(r => ({ ...r, [k]: v }));
  const inside = reg.checked_in_at && !reg.checked_out_at;

  const save = async () => {
    try {
      const body = { full_name: reg.full_name, email: reg.email, status: reg.status,
        attendee_type_id: reg.attendee_type_id || null, notes: reg.notes || '',
        tags: Array.isArray(reg.tags) ? reg.tags : String(reg.tags || '').split(',').map(x => x.trim()).filter(Boolean) };
      if (isNew) await api(`/events/${event.id}/registrants2`, { method: 'POST', body: { ...body, send_confirmation: true } });
      else await api(`/registrants2/${reg.id}`, { method: 'PATCH', body });
      navigation.goBack();
    } catch (e) { setMsg(e.message); }
  };
  const del = () => Alert.alert('Delete attendee?', 'This cannot be undone.', [
    { text: 'Cancel' },
    { text: 'Delete', style: 'destructive', onPress: async () => {
      try { await api(`/registrants2/${reg.id}`, { method: 'DELETE' }); navigation.goBack(); }
      catch (e) { setMsg(e.message); } } },
  ]);
  const act = async (mode) => {
    const d = await performScan(event.id, { registrant_id: reg.id, mode });
    if (d.registrant) setReg(r => ({ ...r, ...d.registrant }));
  };

  return (
    <ScrollView style={S.screen} contentContainerStyle={{ padding: 18 }}>
      <Text style={S.h1}>{isNew ? 'Add attendee' : 'Edit attendee'}</Text>
      <Text style={S.label}>Full name</Text>
      <TextInput style={S.input} value={reg.full_name} onChangeText={v => set('full_name', v)} />
      <Text style={S.label}>Email</Text>
      <TextInput style={S.input} value={reg.email} onChangeText={v => set('email', v)} autoCapitalize="none" keyboardType="email-address" />
      <Text style={S.label}>Ticket type</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
        {types.map(t => (
          <TouchableOpacity key={t.id} onPress={() => set('attendee_type_id', t.id)}
            style={{ padding: 8, paddingHorizontal: 12, borderRadius: 8, borderWidth: 1, marginRight: 6, marginBottom: 6,
              borderColor: reg.attendee_type_id === t.id ? C.purple : C.border, backgroundColor: reg.attendee_type_id === t.id ? 'rgba(108,71,255,.18)' : C.surface }}>
            <Text style={{ color: C.text, fontSize: 12 }}>{t.name}</Text>
          </TouchableOpacity>
        ))}
      </View>
      <Text style={S.label}>Status</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
        {['confirmed', 'pending', 'waitlisted', 'cancelled'].map(s => (
          <TouchableOpacity key={s} onPress={() => set('status', s)}
            style={{ padding: 8, paddingHorizontal: 12, borderRadius: 8, borderWidth: 1, marginRight: 6,
              borderColor: reg.status === s ? C.purple : C.border, backgroundColor: reg.status === s ? 'rgba(108,71,255,.18)' : C.surface }}>
            <Text style={{ color: C.text, fontSize: 12 }}>{s}</Text>
          </TouchableOpacity>
        ))}
      </View>
      <Text style={S.label}>Tags (comma-separated)</Text>
      <TextInput style={S.input} value={Array.isArray(reg.tags) ? reg.tags.join(', ') : (reg.tags || '')} onChangeText={v => set('tags', v)} />
      <Text style={S.label}>Notes</Text>
      <TextInput style={[S.input, { minHeight: 70 }]} multiline value={reg.notes || ''} onChangeText={v => set('notes', v)} />
      {!isNew && (
        <View style={{ flexDirection: 'row', gap: 10, marginTop: 18 }}>
          <TouchableOpacity style={[S.btn2, { flex: 1 }]} onPress={() => act(inside ? 'out' : 'in')}>
            <Text style={{ color: C.text, fontWeight: '700' }}>{inside ? 'Check out' : reg.checked_out_at ? 'Re-enter' : 'Check in'}</Text>
          </TouchableOpacity>
        </View>
      )}
      <TouchableOpacity style={[S.btn, { marginTop: 12 }]} onPress={save}><Text style={S.btnText}>{isNew ? 'Add attendee' : 'Save changes'}</Text></TouchableOpacity>
      {!isNew && canDelete && (
        <TouchableOpacity style={[S.btn2, { marginTop: 10, borderColor: C.danger }]} onPress={del}>
          <Text style={{ color: C.danger, fontWeight: '700' }}>Delete attendee</Text>
        </TouchableOpacity>
      )}
      {msg ? <Text style={{ color: C.danger, marginTop: 10 }}>{msg}</Text> : null}
    </ScrollView>
  );
}
