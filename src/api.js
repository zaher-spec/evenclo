import * as SecureStore from 'expo-secure-store';
import { API_BASE } from './config';

let _token = null;
export async function loadToken() { _token = await SecureStore.getItemAsync('evc_token'); return _token; }
export async function setToken(t) { _token = t; if (t) await SecureStore.setItemAsync('evc_token', t); else await SecureStore.deleteItemAsync('evc_token'); }
export function hasToken() { return !!_token; }

export async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(API_BASE + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(_token ? { Authorization: `Bearer ${_token}` } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let data = null; try { data = await res.json(); } catch (e) {}
  if (res.status === 401) { const err = new Error((data && data.error) || 'Session expired'); err.auth = true; throw err; }
  if (!res.ok) throw new Error((data && data.error) || `Request failed (${res.status})`);
  return data;
}

export async function login(email, password) {
  const d = await api('/login', { method: 'POST', body: { email, password } });
  if (!d.token) throw new Error('Server did not return a token — deploy the Phase 0 backend first');
  await setToken(d.token);
  return d;
}
export async function logout() { try { await api('/logout', { method: 'POST', body: {} }); } catch (e) {} await setToken(null); }
