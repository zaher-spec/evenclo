// scripts/test-outreach-rules.mjs — the outreach automation's rules. No database, no network.
// Guards: who may be enrolled, the 6-16 week window, the Cairo send window,
// merge fields never leaving a gap, the unsubscribe footer, CSV import, and that a
// lead's name cannot inject a mail header.
import assert from 'node:assert/strict';
import {
  parseCsv, nextEventDate, csvToLeads, enrolBlock, inSendWindow, cairoDay, daysBetween, nextDue,
  firstName, formatDate, render, composeStep, linkedinStage, optOutFooter,
} from '../outreach-rules.js';
import { buildRaw } from '../outreach-mailer.js';

let n = 0;
const t = (name, fn) => { fn(); n++; };

t('csv: quotes, doubled quotes, newlines, CRLF, BOM', () => {
  const rows = parseCsv('﻿a,b\r\n"x, y","he said ""hi""\nnext"\r\n3,\n');
  assert.deepEqual(rows, [['a', 'b'], ['x, y', 'he said "hi"\nnext'], ['3', '']]);
});

t('next event date: earliest on or after today, ranges read by their start', () => {
  assert.equal(nextEventDate('2026-11-09; 2027-02-18; 2027-06-10', '2026-12-04'), '2027-02-18');
  assert.equal(nextEventDate('2026-04-03..04', '2026-12-04'), null);
  assert.equal(nextEventDate('', '2026-12-04'), null);
});

t('csv import: only below 6, worked leads come in as manual, bad emails dropped', () => {
  const csv = [
    'organizer,score,events,event_dates,name,title,linkedin_url,email,status',
    'Low Co,4.6,Expo A; Expo B,2027-02-18,Dr. Mona Said,CEO,https://www.linkedin.com/in/x,MONA@low.co,',
    'High Co,7.5,Summit,2027-02-18,Ali,CEO,,ali@high.co,',
    'Worked Co,5.0,Fair,2027-03-01,Sara,MD,,not-an-email,contacted',
    ',3,,,,,,,',
  ].join('\n');
  const { leads, skipped } = csvToLeads(csv, '2026-12-04');
  assert.equal(skipped, 2);
  assert.equal(leads.length, 2);
  assert.equal(leads[0].email, 'mona@low.co');
  assert.equal(leads[0].next_event_name, 'Expo A');
  assert.equal(leads[0].status, 'new');
  assert.equal(leads[1].status, 'manual');
  assert.equal(leads[1].email, null);
  assert.ok(csvToLeads('a,b\n1,2', '2026-12-04').error);
});

const campaign = { id: 1, active: true, lang: 'en', first_line_mode: 'template',
  subject: '{{event}} on {{event_date}}', body1: 'Hi {{first_name}},\n{{first_line}}\nAbout {{event}}.\n{{sender_name}}',
  body2: 'Just checking, {{first_name}}.', body3: 'Closing the loop on {{event}}.' };
const lead = { id: 9, score: 4.6, email: 'mona@low.co', status: 'new', contact_name: 'Dr. Mona Said',
  organizer: 'Low Co', next_event_name: 'Expo A', next_event_date: '2027-02-18' };

t('enrol: the window is 6 to 16 weeks', () => {
  const today = '2026-12-04';
  assert.equal(daysBetween(today, '2027-02-18'), 76);
  assert.equal(enrolBlock(lead, campaign, today), null);
  assert.equal(enrolBlock({ ...lead, next_event_date: '2027-01-10' }, campaign, today), 'event too close');
  assert.equal(enrolBlock({ ...lead, next_event_date: '2027-04-01' }, campaign, today), 'event too far');
  assert.equal(enrolBlock({ ...lead, next_event_date: '2027-01-15' }, campaign, today), null);  // day 42
  assert.equal(enrolBlock({ ...lead, next_event_date: '2027-03-26' }, campaign, today), null);  // day 112
});

t('enrol: blocks', () => {
  const today = '2026-12-04';
  assert.equal(enrolBlock(lead, null, today), 'no campaign');
  assert.equal(enrolBlock(lead, { ...campaign, active: false }, today), 'campaign paused');
  assert.equal(enrolBlock({ ...lead, email: null }, campaign, today), 'no email');
  assert.equal(enrolBlock(lead, campaign, today, true), 'suppressed');
  assert.equal(enrolBlock({ ...lead, score: 6 }, campaign, today), 'score 6 or above');
  assert.equal(enrolBlock({ ...lead, status: 'manual' }, campaign, today), 'status manual');
  assert.equal(enrolBlock({ ...lead, status: 'opted_out' }, campaign, today), 'status opted_out');
  assert.equal(enrolBlock({ ...lead, status: 'replied' }, campaign, today), 'status replied');
  assert.equal(enrolBlock({ ...lead, status: 'declined', parked_until: '2027-03-01' }, campaign, today), 'parked');
  assert.equal(enrolBlock({ ...lead, status: 'declined', parked_until: '2026-12-01' }, campaign, today), null);
  assert.equal(enrolBlock({ ...lead, status: 'done', enrolled_event_date: '2027-02-18' }, campaign, today), 'waiting for next edition');
  assert.equal(enrolBlock({ ...lead, status: 'done', enrolled_event_date: '2026-02-18' }, campaign, today), null);
  assert.equal(enrolBlock(lead, { ...campaign, first_line_mode: 'claude_hold' }, today), 'needs a hook for Claude');
  assert.equal(enrolBlock({ ...lead, hook: 'x' }, { ...campaign, first_line_mode: 'claude_auto' }, today), null);
});

t('send window: Sun-Thu 10:00-13:59 Cairo', () => {
  // 2026-12-06 is a Sunday. Cairo is UTC+2 in December.
  assert.equal(inSendWindow(new Date('2026-12-06T08:00:00Z')), true);   // 10:00
  assert.equal(inSendWindow(new Date('2026-12-06T11:59:00Z')), true);   // 13:59
  assert.equal(inSendWindow(new Date('2026-12-06T12:00:00Z')), false);  // 14:00
  assert.equal(inSendWindow(new Date('2026-12-06T07:59:00Z')), false);  // 09:59
  assert.equal(inSendWindow(new Date('2026-12-04T09:00:00Z')), false);  // Friday
  assert.equal(inSendWindow(new Date('2026-12-05T09:00:00Z')), false);  // Saturday
  assert.equal(cairoDay(new Date('2026-12-05T22:30:00Z')), '2026-12-06');
});

t('steps 2 and 3 follow on days 4 and 11', () => {
  const s1 = new Date('2026-12-06T08:00:00Z');
  const s2 = nextDue(s1, 2);
  assert.equal(s2.toISOString(), '2026-12-10T08:00:00.000Z');
  assert.equal(nextDue(s2, 3).toISOString(), '2026-12-17T08:00:00.000Z');
});

t('names and dates', () => {
  assert.equal(firstName('Dr. Mona Said'), 'Mona');
  assert.equal(firstName('Eng Samer Farrag'), 'Samer');
  assert.equal(firstName('د. هالة'), 'هالة');
  assert.equal(firstName(''), '');
  assert.equal(formatDate('2027-02-18', 'en'), '18 Feb 2027');
  assert.equal(formatDate('2027-02-18', 'ar'), '18 فبراير 2027');
});

t('render: a missing field is an error, never a gap', () => {
  assert.equal(render('Hi {{first_name}}', { first_name: '' }).error, 'missing: first_name');
  assert.equal(render('Hi {{nme}}', {}).error, 'unknown field: nme');
  assert.equal(render('Hi {{ first_name }}', { first_name: 'Mona' }).text, 'Hi Mona');
  // first_line alone on its line disappears with its line when empty
  assert.equal(render('Hi,\n{{first_line}}\nBye', { first_line: '' }).text, 'Hi,\nBye');
  assert.equal(render('Hi,\n{{first_line}}\nBye', { first_line: 'Saw the fair.' }).text, 'Hi,\nSaw the fair.\nBye');
});

t('compose: step 1 carries the first line, 2 and 3 reply in thread', () => {
  const one = composeStep(campaign, lead, 1, 'Saw Expo A grow.', 'Zeyad');
  assert.equal(one.subject, 'Expo A on 18 Feb 2027');
  assert.equal(one.body, 'Hi Mona,\nSaw Expo A grow.\nAbout Expo A.\nZeyad');
  assert.equal(composeStep(campaign, lead, 2, 'ignored', 'Zeyad').subject, 'Re: Expo A on 18 Feb 2027');
  assert.equal(composeStep(campaign, lead, 3, '', 'Zeyad').body, 'Closing the loop on Expo A.');
  assert.match(composeStep(campaign, { ...lead, contact_name: null }, 1, '', 'Z').error, /first_name/);
  assert.match(composeStep({ ...campaign, body3: '' }, lead, 3, '', 'Z').error, /empty/);
});

t('linkedin queue: profile without email, in window, note then message', () => {
  const li = { ...lead, email: null, linkedin_url: 'https://www.linkedin.com/in/x' };
  assert.equal(linkedinStage(li, campaign, '2026-12-04'), 'note');
  assert.equal(linkedinStage({ ...li, email: 'a@b.co' }, campaign, '2026-12-04'), null);
  assert.equal(linkedinStage({ ...li, next_event_date: '2027-06-01' }, campaign, '2026-12-04'), null);
  assert.equal(linkedinStage({ ...li, status: 'active', linkedin_note_at: new Date() }, campaign, '2026-12-04'), 'message');
  assert.equal(linkedinStage({ ...li, status: 'done', linkedin_note_at: new Date(), linkedin_message_at: new Date() }, campaign, '2026-12-04'), null);
});

t('footer carries the link in both languages', () => {
  assert.equal(optOutFooter('en', 'https://u'), '\n\n--\nUnsubscribe: https://u');
  assert.equal(optOutFooter('ar', 'https://u'), '\n\n--\nإلغاء الاشتراك: https://u');
});

t('mail headers: no injection through a name or subject; Arabic encoded', () => {
  const raw = buildRaw({ from: 'z@try.example', fromName: 'Zeyad\r\nBcc: x@evil.test', to: 'a@b.co',
    subject: 'Hi\nBcc: y@evil.test', body: 'x', unsubscribeUrl: 'https://u' });
  const head = raw.split('\r\n\r\n')[0];
  assert.ok(!/^Bcc:/mi.test(head));
  assert.match(head, /^List-Unsubscribe-Post: List-Unsubscribe=One-Click$/m);
  const ar = buildRaw({ from: 'z@try.example', to: 'a@b.co', subject: 'معرض', body: 'مرحبا' });
  assert.match(ar, /^Subject: =\?UTF-8\?B\?/m);
  assert.equal(Buffer.from(ar.split('\r\n\r\n')[1].replace(/\r\n/g, ''), 'base64').toString('utf8'), 'مرحبا');
});

console.log(`test-outreach-rules: ${n} passed`);
