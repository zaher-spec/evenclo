import React, { useState, useRef } from 'react';
import { View, Text, TouchableOpacity } from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { performScan } from '../sync';
import { localByQr } from '../db';
import { C, S } from '../theme';

// Inspect mode: scanning only SHOWS the attendee card; actions are explicit
// buttons. Lookup is against the local mirror (synced on event selection),
// so it works identically online and offline.
export default function ScanScreen({ event, navigation }) {
  const [perm, requestPerm] = useCameraPermissions();
  const [reg, setReg] = useState(null);
  const [msg, setMsg] = useState('');
  const busyRef = useRef(false);

  const normalize = r => ({ ...r,
    tags: typeof r.tags === 'string' ? JSON.parse(r.tags || '[]') : (r.tags || []),
    responses: typeof r.responses === 'string' ? JSON.parse(r.responses || '{}') : (r.responses || {}) });

  const onScan = async ({ data }) => {
    if (busyRef.current) return;
    busyRef.current = true;
    const found = await localByQr(event.id, data);
    if (found) { setReg(normalize(found)); setMsg(''); }
    else { setReg(null); setMsg('No matching ticket for this event'); }
    setTimeout(() => { busyRef.current = false; }, 1200);
  };

  const act = async (mode) => {
    const d = await performScan(event.id, { registrant_id: reg.id, mode });
    if (d.registrant) setReg(normalize(d.registrant));
    setMsg(d.queued ? 'Saved offline — will sync automatically' : mode === 'out' ? 'Checked out' : 'Checked in');
  };

  if (!perm) return <View style={S.screen} />;
  if (!perm.granted) return (
    <View style={[S.screen, { justifyContent: 'center', padding: 26 }]}>
      <TouchableOpacity style={S.btn} onPress={requestPerm}><Text style={S.btnText}>Allow camera access</Text></TouchableOpacity>
    </View>
  );
  const inside = reg && reg.checked_in_at && !reg.checked_out_at;
  return (
    <View style={S.screen}>
      <CameraView style={{ flex: 1 }} barcodeScannerSettings={{ barcodeTypes: ['qr'] }} onBarcodeScanned={onScan} />
      <View style={{ padding: 16 }}>
        {msg ? <Text style={{ color: C.accent, marginBottom: 8 }}>{msg}</Text> : null}
        {reg ? (
          <View style={S.card}>
            <Text style={{ color: C.text, fontSize: 18, fontWeight: '800' }}>{reg.full_name}</Text>
            <Text style={{ color: C.muted, marginTop: 2 }}>{reg.email} · {reg.attendee_type_name || '—'} · {reg.status}</Text>
            {Object.keys(reg.responses).length > 0 && (
              <Text style={{ color: C.dim, marginTop: 4, fontSize: 12 }}>{Object.values(reg.responses).filter(v => typeof v === 'string').slice(0, 3).join(' · ')}</Text>
            )}
            {inside ? <Text style={{ color: C.ok, marginTop: 4 }}>✓ Currently inside</Text>
              : reg.checked_out_at ? <Text style={{ color: C.accent, marginTop: 4 }}>↩ Checked out</Text> : null}
            <View style={{ flexDirection: 'row', gap: 10, marginTop: 12 }}>
              <TouchableOpacity style={[S.btn2, { flex: 1 }]} onPress={() => navigation.navigate('AttendeeDetail', { id: reg.id })}>
                <Text style={{ color: C.text, fontWeight: '700' }}>Edit</Text>
              </TouchableOpacity>
              <TouchableOpacity style={[S.btn, { flex: 1, backgroundColor: inside ? C.accent : C.purple }]} onPress={() => act(inside ? 'out' : 'in')}>
                <Text style={[S.btnText, inside && { color: '#1a1000' }]}>{inside ? 'Check out' : reg.checked_out_at ? 'Re-enter' : 'Check in'}</Text>
              </TouchableOpacity>
            </View>
          </View>
        ) : <Text style={{ color: C.dim, textAlign: 'center' }}>Point the camera at a ticket QR</Text>}
      </View>
    </View>
  );
}
