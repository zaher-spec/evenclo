// The exhibitor category must never reach the attendee registration form —
// a fresh event whose only category is "Exhibitor" used to register every
// public signup as one. No DB needed: renderFormHtml is pure.
import assert from 'assert';
import { renderFormHtml } from '../form-renderer.js';

const event = { id: 'ev', title: 'Test Event' };
const attendee = { id: 'type-a', name: 'Attendee' };
const vip = { id: 'type-v', name: 'VIP' };
const exhibitor = { id: 'type-x', name: 'Exhibitor', is_exhibitor: true };
const render = types => renderFormHtml({ event, types, steps: [], fields: [] });

// Exhibitor + one attendee category: no picker, attendee type auto-selected.
let html = render([attendee, exhibitor]);
assert(!html.includes('Exhibitor'), 'exhibitor category leaked into the form');
assert(html.includes('var selectedTypeId = "type-a"'), 'attendee type not auto-selected');

// Exhibitor + two attendee categories: picker offers exactly those two.
html = render([attendee, vip, exhibitor]);
assert(!html.includes('Exhibitor'), 'exhibitor category leaked into the picker');
assert(html.includes('VIP') && html.includes('Attendee'), 'attendee categories missing');

// Exhibitor only (event mid-migration): nothing to pick, nothing preselected.
html = render([exhibitor]);
assert(!html.includes('Exhibitor'), 'exhibitor category leaked as the only option');
assert(html.includes('var selectedTypeId = null'), 'exhibitor type was preselected');

console.log('ok — exhibitor categories stay off the registration form');
