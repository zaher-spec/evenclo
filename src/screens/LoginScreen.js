import React, { useState } from 'react';
import { View, Text, TextInput, TouchableOpacity, ActivityIndicator } from 'react-native';
import { login } from '../api';
import { C, S } from '../theme';

export default function LoginScreen({ onLoggedIn }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const go = async () => {
    setBusy(true); setErr('');
    try { const me = await login(email.trim(), password); onLoggedIn(me); }
    catch (e) { setErr(e.message); }
    setBusy(false);
  };
  return (
    <View style={[S.screen, { justifyContent: 'center', padding: 26 }]}>
      <Text style={[S.h1, { fontSize: 26 }]}>evenclo<Text style={{ color: C.purple }}>.</Text></Text>
      <Text style={{ color: C.muted, marginTop: 4, marginBottom: 18 }}>Event check-in</Text>
      <Text style={S.label}>Email</Text>
      <TextInput style={S.input} value={email} onChangeText={setEmail} autoCapitalize="none" keyboardType="email-address" />
      <Text style={S.label}>Password</Text>
      <TextInput style={S.input} value={password} onChangeText={setPassword} secureTextEntry />
      <TouchableOpacity style={[S.btn, { marginTop: 22 }]} onPress={go} disabled={busy}>
        {busy ? <ActivityIndicator color="#fff" /> : <Text style={S.btnText}>Sign in</Text>}
      </TouchableOpacity>
      {err ? <Text style={{ color: C.danger, marginTop: 12 }}>{err}</Text> : null}
    </View>
  );
}
