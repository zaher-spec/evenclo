import React, { useState, useEffect } from 'react';
import { View, Text, TextInput, TouchableOpacity } from 'react-native';
import { logout } from '../api';
import { fullSync, drainQueue } from '../sync';
import { queueCount } from '../db';
import { C, S } from '../theme';

export default function SettingsScreen({ event, me, kioskPin, setKioskPin, onSwitchEvent, onSignOut }) {
  const [pin, setPin] = useState(kioskPin || '');
  const [msg, setMsg] = useState('');
  const [queued, setQueued] = useState(0);
  useEffect(() => { queueCount(event.id).then(setQueued); }, [event.id]);

  return (
    <View style={[S.screen, { padding: 18 }]}>
      <Text style={S.h1}>Settings</Text>
      <Text style={{ color: C.muted, marginTop: 4 }}>{me.email} · {me.role} · {event.title}</Text>

      <Text style={S.label}>Kiosk unlock PIN (4–6 digits)</Text>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <TextInput style={[S.input, { flex: 1 }]} keyboardType="number-pad" secureTextEntry value={pin} onChangeText={setPin} maxLength={6} />
        <TouchableOpacity style={S.btn} onPress={() => { if (pin.length >= 4) { setKioskPin(pin); setMsg('PIN saved'); } else setMsg('PIN too short'); }}>
          <Text style={S.btnText}>Save</Text>
        </TouchableOpacity>
      </View>

      <Text style={S.label}>Offline data</Text>
      <TouchableOpacity style={S.btn2} onPress={async () => { setMsg('Syncing…'); try { const r = await fullSync(event.id); setMsg(`Synced ${r.total} attendees`); } catch (e) { setMsg(e.message); } }}>
        <Text style={{ color: C.text, fontWeight: '700' }}>Re-download attendee list</Text>
      </TouchableOpacity>
      <TouchableOpacity style={[S.btn2, { marginTop: 8 }]} onPress={async () => { try { const r = await drainQueue(event.id); setMsg(`Synced ${r.drained} queued scan(s)`); setQueued(await queueCount(event.id)); } catch (e) { setMsg(e.message); } }}>
        <Text style={{ color: C.text, fontWeight: '700' }}>Sync queued scans now ({queued})</Text>
      </TouchableOpacity>

      <Text style={S.label}>Badge printing</Text>
      <View style={[S.btn2, { opacity: 0.5 }]}><Text style={{ color: C.muted }}>Badge printing mode — coming soon</Text></View>

      <TouchableOpacity style={[S.btn2, { marginTop: 24 }]} onPress={onSwitchEvent}>
        <Text style={{ color: C.text, fontWeight: '700' }}>Switch event</Text>
      </TouchableOpacity>
      <TouchableOpacity style={[S.btn2, { marginTop: 8, borderColor: C.danger }]} onPress={async () => { await logout(); onSignOut(); }}>
        <Text style={{ color: C.danger, fontWeight: '700' }}>Sign out</Text>
      </TouchableOpacity>
      {msg ? <Text style={{ color: C.accent, marginTop: 12 }}>{msg}</Text> : null}
    </View>
  );
}
