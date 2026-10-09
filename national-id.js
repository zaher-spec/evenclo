// national-id.js
// The Egyptian national ID (الرقم القومي), read rather than merely checked.
//
// Fourteen digits that already carry what a donor-funded job fair has to report
// on — date of birth, governorate of birth and sex — so a fair that asks for the
// ID gets those three from the one field the Ministry's own form also demands,
// instead of from three self-reported dropdowns that disagree with it:
//
//   C YYMMDD GG SSS X K
//   │ │      │  │   │ └ check digit
//   │ │      │  │   └── sex: odd = male, even = female
//   │ │      │  └────── birth sequence
//   │ │      └───────── governorate of birth (88 = born abroad)
//   │ └──────────────── date of birth
//   └────────────────── century: 2 = 1900s, 3 = 2000s
//
// The check digit is NOT verified. Its algorithm is not published by the Civil
// Status Organisation, and a guessed checksum that rejects one real ID locks a
// job seeker out of the fair at the registration desk. Structure, a real date
// and a real governorate code catch every typo a phone keypad makes in practice
// (a dropped or doubled digit breaks the length or the date).
//
// Pure and import-free: form-renderer.js hands it to the field type's validate,
// and the report side reads the same derivation.

export const GOVERNORATES = {
  '01': { en: 'Cairo', ar: 'القاهرة' },
  '02': { en: 'Alexandria', ar: 'الإسكندرية' },
  '03': { en: 'Port Said', ar: 'بورسعيد' },
  '04': { en: 'Suez', ar: 'السويس' },
  '11': { en: 'Damietta', ar: 'دمياط' },
  '12': { en: 'Dakahlia', ar: 'الدقهلية' },
  '13': { en: 'Sharqia', ar: 'الشرقية' },
  '14': { en: 'Qalyubia', ar: 'القليوبية' },
  '15': { en: 'Kafr El Sheikh', ar: 'كفر الشيخ' },
  '16': { en: 'Gharbia', ar: 'الغربية' },
  '17': { en: 'Monufia', ar: 'المنوفية' },
  '18': { en: 'Beheira', ar: 'البحيرة' },
  '19': { en: 'Ismailia', ar: 'الإسماعيلية' },
  '21': { en: 'Giza', ar: 'الجيزة' },
  '22': { en: 'Beni Suef', ar: 'بني سويف' },
  '23': { en: 'Fayoum', ar: 'الفيوم' },
  '24': { en: 'Minya', ar: 'المنيا' },
  '25': { en: 'Assiut', ar: 'أسيوط' },
  '26': { en: 'Sohag', ar: 'سوهاج' },
  '27': { en: 'Qena', ar: 'قنا' },
  '28': { en: 'Aswan', ar: 'أسوان' },
  '29': { en: 'Luxor', ar: 'الأقصر' },
  '31': { en: 'Red Sea', ar: 'البحر الأحمر' },
  '32': { en: 'New Valley', ar: 'الوادي الجديد' },
  '33': { en: 'Matrouh', ar: 'مطروح' },
  '34': { en: 'North Sinai', ar: 'شمال سيناء' },
  '35': { en: 'South Sinai', ar: 'جنوب سيناء' },
  '88': { en: 'Born abroad', ar: 'مواليد الخارج' },
};

// Arabic-Indic and Persian digits are what an Arabic phone keyboard types, and
// refusing them would refuse the people this field exists for.
export function normalizeDigits(s) {
  return String(s == null ? '' : s)
    .replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, d => String(d.charCodeAt(0) - 0x06F0))
    .replace(/[\s-]/g, '');
}

// -> { ok:true, id, birth_date:'YYYY-MM-DD', governorate:'01', sex:'male'|'female' }
//  | { ok:false, error }
// `today` is injectable so the "not born in the future" rule is testable.
export function parseNationalId(raw, today = new Date()) {
  const id = normalizeDigits(raw);
  if (!/^\d{14}$/.test(id)) return { ok: false, error: 'length' };
  const century = { 2: 1900, 3: 2000 }[id[0]];
  if (!century) return { ok: false, error: 'century' };
  const y = century + Number(id.slice(1, 3));
  const m = Number(id.slice(3, 5));
  const d = Number(id.slice(5, 7));
  const dt = new Date(Date.UTC(y, m - 1, d));
  // Date.UTC rolls 31 Feb into March; a round trip is the real-date test.
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    return { ok: false, error: 'date' };
  }
  if (dt > today) return { ok: false, error: 'date' };
  const governorate = id.slice(7, 9);
  if (!GOVERNORATES[governorate]) return { ok: false, error: 'governorate' };
  return {
    ok: true, id,
    birth_date: dt.toISOString().slice(0, 10),
    governorate,
    sex: Number(id[12]) % 2 ? 'male' : 'female',
  };
}

// What a list or an export shows: enough for a human to match a person at the
// desk, not enough to be the credential the Ministry's own portal signs in with.
export function maskNationalId(raw) {
  const id = normalizeDigits(raw);
  return id.length === 14 ? `${id.slice(0, 1)}*********${id.slice(10)}` : '';
}
