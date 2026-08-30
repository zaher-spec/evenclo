// The invitation email's Accept / Decline pair: rendered by the shell by
// default, and stood down when the organizer designed their own in the email
// builder. No database, no network.
import assert from 'assert';
import { renderInvitationEmailHtml, inviteUrls, mergeInvite } from '../invitations.js';

const event = { title: 'Test Event', slug: 'test', primary_color: '#123456' };
const urls = inviteUrls(event, 'tok-123_abc');
const count = (h, s) => h.split(s).length - 1;

// default template: no links in the body → the shell prints the pair, once each
const plain = renderInvitationEmailHtml(event, '<p>Hi there</p>', urls);
assert.equal(count(plain, urls.accept), 1, 'default body: one Accept link');
assert.equal(count(plain, urls.decline), 1, 'default body: one Decline link');
assert.ok(plain.includes('>Accept</a>'), 'default body: the shell button is there');

// designed template: a button block whose url merged to the accept URL. The
// shell must not add a second pair — that is the whole rule.
const vars = { accept_url: urls.accept, decline_url: urls.decline };
const designed = mergeInvite(
  '<a href="{{accept_url}}">Count me in</a><a href="{{decline_url}}">Sorry, no</a>', vars);
const custom = renderInvitationEmailHtml(event, designed, urls);
assert.equal(count(custom, urls.accept), 1, 'designed body: Accept not duplicated');
assert.equal(count(custom, urls.decline), 1, 'designed body: Decline not duplicated');
assert.ok(!custom.includes('>Accept</a>'), 'designed body: shell pair suppressed');
assert.ok(custom.includes('Count me in'), 'designed body: the organizer wording survives');

// one designed button is enough to stand the pair down — an email offering only
// Accept plus the shell's Decline would be two different designs in one email
const acceptOnly = renderInvitationEmailHtml(event, mergeInvite('<a href="{{accept_url}}">Yes</a>', vars), urls);
assert.equal(count(acceptOnly, urls.decline), 0, 'accept-only body: no orphan shell Decline');

console.log('ok  invitation buttons: default pair, designed pair, no duplicates');
