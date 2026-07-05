import React, { useState, useRef } from 'react';
import { View, Text, TouchableOpacity, TextInput, Vibration } from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { useKeepAwake } from 'expo-keep-awake';
import { performScan } from '../sync';
import { C, S } from '../theme';

// Self-service kiosk: full-screen camera, instant action per scan, verdict
// flash, then ready for the next attendee. Locked behind a staff PIN so the
// unattended device can't be navigated into attendee data.
export default function KioskScreen({ event, kioskPin }) {
  useKeepAwake();
  const [perm, requestPerm] = useCameraPermissions();
  const [locked, setLocked] = useState(false);
  const [mode, setMode] = useState('in');
  const [facing, setFacing] = useState('back');
  const [flashMsg, setFlash] = useState(null);
  const [pinTry, setPinTry] = useState('');
  const [unlocking, setUnlocking] = useState(false);
  const busyRef = useRef(false);

  const flash = (kind, who, what) => {
    setFlash({ kind, who, what });
    Vibration.vibrate(kind === 'ok' ? 60 : 200);
    setTimeout(() => setFlash(null), 1500);
  };

  const onScan = async ({ data }) => {
    if (busyRef.current || flashMsg) return;
    busyRef.current = true;
    try {
      const d = await performScan(event.id, { qr_code: data, mode });
      const r = d.registrant;
      if (d.not_found) flash('bad', 'Invalid ticket', 'Not registered for this event');
      else if (d.not_checked_in) flash('bad', r.full_name, 'Never checked in');
      else if (d.already_checked_out) flash('warn', r.full_name, 'Already checked out');
      else if (d.reentry_denied) flash('bad', r.full_name, 'Re-entry not allowed');
      else if (d.blocked) flash('bad', r.full_name, 'Ticket is ' + r.status);
      else if (d.already_checked_in) flash('warn', r.full_name, 'Already checked in');
      else if (mode === 'out') flash('ok', r.full_name, 'Goodbye! 👋');
      else flash('ok', r.full_name, 'Welcome!' + (d.reentry ? ' (re-entry)' : '') + (d.queued ? ' · offline' : ''));
    } catch (e) { flash('bad', 'Error', e.message); }
    setTimeout(() => { busyRef.current = false; }, 1800);
  };

  if (!perm) return <View style={S.screen} />;
  if (!perm.granted) return (
    <View style={[S.screen, { justifyContent: 'center', padding: 26 }]}>
      <TouchableOpacity style={S.btn} onPress={requestPerm}><Text style={S.btnText}>Allow camera access</Text></TouchableOpacity>
    </View>
  );

  if (!locked) return (
    <View style={[S.screen, { justifyContent: 'center', padding: 26 }]}>
      <Text style={S.h1}>Kiosk mode</Text>
      <Text style={{ color: C.muted, marginTop: 6, lineHeight: 20 }}>
        Locks this device to scan-only. Attendees hover their QR; the device {mode === 'in' ? 'checks them in' : 'checks them out'} and moves on. Unlocking requires your PIN{kioskPin ? '' : ' (set one in Settings first)'}.
      </Text>
      <Text style={S.label}>Direction</Text>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <TouchableOpacity style={[mode==='in'?S.btn:S.btn2,{flex:1}]} onPress={() => setMode('in')}><Text style={mode==='in'?S.btnText:{color:C.text,fontWeight:'700'}}>Check IN</Text></TouchableOpacity>
        <TouchableOpacity style={[mode==='out'?S.btn:S.btn2,{flex:1}]} onPress={() => setMode('out')}><Text style={mode==='out'?S.btnText:{color:C.text,fontWeight:'700'}}>Check OUT</Text></TouchableOpacity>
      </View>
      <Text style={S.label}>Camera</Text>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <TouchableOpacity style={[facing==='back'?S.btn:S.btn2,{flex:1}]} onPress={() => setFacing('back')}><Text style={facing==='back'?S.btnText:{color:C.text,fontWeight:'700'}}>Rear</Text></TouchableOpacity>
        <TouchableOpacity style={[facing==='front'?S.btn:S.btn2,{flex:1}]} onPress={() => setFacing('front')}><Text style={facing==='front'?S.btnText:{color:C.text,fontWeight:'700'}}>Front (attendee-facing)</Text></TouchableOpacity>
      </View>
      <TouchableOpacity style={[S.btn, { marginTop: 24, opacity: kioskPin ? 1 : 0.4 }]} disabled={!kioskPin} onPress={() => setLocked(true)}>
        <Text style={S.btnText}>Start kiosk (locks screen)</Text>
      </TouchableOpacity>
    </View>
  );

  const bg = flashMsg ? (flashMsg.kind === 'ok' ? '#176948' : flashMsg.kind === 'warn' ? '#9a5f0f' : '#8c1e30') : null;
  return (
    <View style={{ flex: 1, backgroundColor: '#000' }}>
      <CameraView style={{ flex: 1 }} facing={facing} barcodeScannerSettings={{ barcodeTypes: ['qr'] }} onBarcodeScanned={onScan} />
      <View style={{ position: 'absolute', top: 0, left: 0, right: 0, padding: 14, alignItems: 'center' }}>
        <Text style={{ color: '#fff', fontWeight: '800', fontSize: 16, textShadowColor: '#000', textShadowRadius: 6 }}>
          {event.title} — {mode === 'in' ? 'CHECK-IN' : 'CHECK-OUT'}
        </Text>
      </View>
      {flashMsg && (
        <View style={{ position: 'absolute', inset: 0, top: 0, bottom: 0, left: 0, right: 0, backgroundColor: bg, justifyContent: 'center', alignItems: 'center', opacity: 0.96 }}>
          <Text style={{ fontSize: 60 }}>{flashMsg.kind === 'ok' ? '✓' : flashMsg.kind === 'warn' ? '!' : '✕'}</Text>
          <Text style={{ color: '#fff', fontSize: 26, fontWeight: '900', textAlign: 'center', paddingHorizontal: 20 }}>{flashMsg.who}</Text>
          <Text style={{ color: '#fff', fontSize: 15, opacity: 0.9, marginTop: 4 }}>{flashMsg.what}</Text>
        </View>
      )}
      {unlocking ? (
        <View style={{ position: 'absolute', bottom: 0, left: 0, right: 0, padding: 16, backgroundColor: C.surface, flexDirection: 'row', gap: 8 }}>
          <TextInput style={[S.input, { flex: 1 }]} placeholder="Staff PIN" placeholderTextColor={C.dim}
            keyboardType="number-pad" secureTextEntry value={pinTry} onChangeText={setPinTry} autoFocus />
          <TouchableOpacity style={S.btn} onPress={() => {
            if (pinTry === kioskPin) { setLocked(false); setUnlocking(false); setPinTry(''); }
            else { setPinTry(''); Vibration.vibrate(200); }
          }}><Text style={S.btnText}>Unlock</Text></TouchableOpacity>
        </View>
      ) : (
        <TouchableOpacity style={{ position: 'absolute', bottom: 18, right: 18, padding: 10 }}
          onLongPress={() => setUnlocking(true)} delayLongPress={1200}>
          <Text style={{ color: 'rgba(255,255,255,0.35)', fontSize: 11 }}>staff: hold to unlock</Text>
        </TouchableOpacity>
      )}
    </View>
  );
}
