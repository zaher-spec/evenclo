export const C = {
  purple: '#6c47ff', accent: '#ffa345', bg: '#0e0b18', surface: '#1a1528', surface2: '#221b33',
  border: '#2c2440', text: '#efeaff', muted: '#9a90b8', dim: '#6f6591', danger: '#ff5470', ok: '#3ecf8e',
};
export const S = {
  screen: { flex: 1, backgroundColor: C.bg },
  input: { backgroundColor: C.surface, borderWidth: 1, borderColor: C.border, borderRadius: 10, color: C.text, padding: 13, fontSize: 15 },
  btn: { backgroundColor: C.purple, borderRadius: 10, padding: 14, alignItems: 'center' },
  btnText: { color: '#fff', fontWeight: '700', fontSize: 15 },
  btn2: { backgroundColor: C.surface2, borderWidth: 1, borderColor: C.border, borderRadius: 10, padding: 14, alignItems: 'center' },
  card: { backgroundColor: C.surface, borderWidth: 1, borderColor: C.border, borderRadius: 12, padding: 14 },
  h1: { color: C.text, fontSize: 20, fontWeight: '800' },
  label: { color: C.muted, fontSize: 12, fontWeight: '600', marginTop: 12, marginBottom: 5 },
};
