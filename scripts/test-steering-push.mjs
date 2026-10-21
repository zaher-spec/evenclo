// scripts/test-steering-push.mjs
// The words steering puts on a lock screen. docs/STEERING_PLAN.md §1: no fake
// scarcity, no countdowns, no invented counts, no guilt — and a missed day is
// never mentioned (Silverman & Barasch: a broken streak discourages). Arabic is
// plain standard Arabic, never colloquial. No database.
//
//   node scripts/test-steering-push.mjs

import assert from 'node:assert/strict';
import { digestText, sessionPushText } from '../steering-push.js';

let pass = 0;
const t = (name, fn) => {
  try { fn(); pass++; console.log('  ok  ' + name); }
  catch (e) { console.error('  FAIL ' + name + '\n       ' + e.message); process.exitCode = 1; }
};

const BROKEN = /\b(miss|missed|missing|broke|broken|lost|lose|again|back|absent|didn'?t|haven'?t|streak ended)\b/i;
const BROKEN_AR = /(فات|فاتك|خسر|انقطع|لم تحضر|غبت|غياب|عد إلينا|ارجع)/;
const PRESSURE = /\b(only|hurry|last chance|filling fast|left|don'?t miss|before it'?s gone|people are|everyone)\b/i;
const PRESSURE_AR = /(أسرع|آخر فرصة|لا تفوّت|لا تفوت|الأماكن تنفد|الجميع)/;
const DIALECT = /(^|\s)(بي[^\s]|مش|اللي|دلوقتي|عشان|كده|محدش|إيميل|موبايل)(\s|$)/;
const titles = ['Echo at the bedside', 'Running a ward on real-time data', 'The case for shared imaging'];

for (const lang of ['en', 'ar']) {
  for (const streak of [true, false]) {
    t(`digest (${lang}, streak ${streak}) never words a missed day, a pressure or a count of people`, () => {
      const { title, body } = digestText(lang, { titles, streak });
      const text = title + ' ' + body;
      assert.ok(!BROKEN.test(text) && !BROKEN_AR.test(text), text);
      assert.ok(!PRESSURE.test(text) && !PRESSURE_AR.test(text), text);
      assert.ok(titles.every(x => body.includes(x)), 'names the sessions');
    });
  }
  t(`digest (${lang}): the streak line appears only when the streak is intact`, () => {
    const on = digestText(lang, { titles, streak: true }).body, off = digestText(lang, { titles, streak: false }).body;
    assert.ok(on.length > off.length && on.startsWith(off));
  });
  t(`session push (${lang}) says when and where, nothing else`, () => {
    const { title, body } = sessionPushText(lang, { title: 'Echo at the bedside', time: '14:45', room: 'Room B' });
    assert.equal(title, 'Echo at the bedside');
    assert.ok(body.includes('14:45') && body.includes('Room B'));
    assert.ok(!PRESSURE.test(body) && !PRESSURE_AR.test(body) && !/\d+\s*(min|minutes|دقيقة|دقائق)/.test(body), body);
  });
}
t('Arabic is plain standard Arabic, not colloquial', () => {
  for (const x of [digestText('ar', { titles, streak: true }), digestText('ar', { titles: [titles[0]], streak: false }),
    sessionPushText('ar', { title: 'x', time: '09:00', room: 'Hall A' })]) {
    assert.ok(!DIALECT.test(x.title + ' ' + x.body), x.title + ' ' + x.body);
  }
});
for (const lang of ['en', 'ar']) {
  t(`session push (${lang}): a high-value person is named, never counted, and is the only addition`, () => {
    const base = sessionPushText(lang, { title: 'x', time: '09:00', room: 'Hall A' }).body;
    for (const vip of [{ name: 'Dr Salma Fawzy', party: 'speaker', state: 'later' }, { name: 'Nilecare', party: 'exhibitor', state: 'now' },
      { name: 'Omar Sherif', party: 'registrant', state: 'now' }]) {
      const { body } = sessionPushText(lang, { title: 'x', time: '09:00', room: 'Hall A', vip });
      assert.ok(body.startsWith(base) && body.includes(vip.name), body);
      assert.ok(!PRESSURE.test(body) && !PRESSURE_AR.test(body) && !DIALECT.test(body), body);
      assert.equal((body.match(/\d+/g) || []).join(','), '09,00', 'no count: ' + body);
    }
  });
}
t('one session reads as one', () => {
  assert.ok(/^1 session:/.test(digestText('en', { titles: [titles[0]], streak: false }).body));
  assert.ok(digestText('ar', { titles: [titles[0]], streak: false }).body.startsWith('جلسة واحدة'));
});

console.log(`\nsteering-push: ${pass} passed${process.exitCode ? ', SOME FAILED' : ''}`);
