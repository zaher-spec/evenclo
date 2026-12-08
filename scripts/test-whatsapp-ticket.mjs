// Automatic WhatsApp confirmations (ROADMAP item 10): who whatsapp.js
// #whatsappTicketEligible sends to, and that every place a registration becomes
// confirmed calls sendWhatsAppTicket. No database.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { whatsappTicketEligible as ok } from '../whatsapp.js';

const ev = { whatsapp_enabled: true };
const reg = { phone: '+201000000000', status: 'confirmed', whatsapp_opt_in: true };
assert.equal(ok(ev, reg), true, 'opted in, confirmed, phone, WhatsApp on');
assert.equal(ok({ whatsapp_enabled: false }, reg), false, 'event without WhatsApp');
assert.equal(ok(ev, { ...reg, phone: null }), false, 'no phone');
assert.equal(ok(ev, { ...reg, status: 'pending' }), false, 'not confirmed yet');
assert.equal(ok(ev, { ...reg, whatsapp_opt_in: false }), false, 'did not tick the box');
assert.equal(ok(ev, { ...reg, whatsapp_opt_in: false }, { invitedOnWhatsApp: true }), true, 'invited on WhatsApp and accepted');

// The hooks: free registration, paid settlement, approval, off the waitlist, an accepted invite.
const src = (f) => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
assert.match(src('routes/public.js'), /sendWhatsAppTicket\(pool, event, reg\)/);
assert.match(src('routes/tickets.js'), /sendWhatsAppTicket\(pool, ev, reg\)/);
assert.equal((src('routes/registrants.js').match(/sendWhatsAppTicket\(pool, ev, reg\)/g) || []).length, 2);
assert.match(src('server.js'), /invitedOnWhatsApp: !!invite && invite\.channel === 'whatsapp'/);
console.log('ok — whatsapp ticket: 10 checks');
