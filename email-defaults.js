// email-defaults.js
// Every keyed, editable email's built-in default, in both languages, in one
// map. The email editor reads it (GET email-templates) and the save route
// accepts only these keys, so a new editable email is one entry here plus its
// row in admin.html's BUILTIN_TEMPLATES (test-email-template-keys holds both).

import { DEFAULT_CONFIRMATION_TEMPLATE, REGISTRATION_STATUS_TEMPLATES } from './email-templates.js';
import { DEFAULT_INVITATION_TEMPLATE, DEFAULT_INVITED_CONFIRMATION_TEMPLATE } from './invitations.js';
import * as X from './exhibitor-emails.js';
import { MEETING_TEMPLATE_DEFAULTS } from './meetings.js';
import * as S from './submission-emails.js';
import { DEFAULT_SPEAKER_PORTAL_LINK_TEMPLATE } from './speaker-emails.js';
import { DEFAULT_CONNECTION_REQUEST_TEMPLATE } from './networking-emails.js';
import { DEFAULT_ATTENDEE_SIGNIN_CODE_TEMPLATE } from './routes/attendee-mobile.js';

const isDefault = v => v && typeof v === 'object' && v.key && v.body_html !== undefined;

export const BUILTIN_EMAIL_DEFAULTS = Object.fromEntries([
  DEFAULT_CONFIRMATION_TEMPLATE, ...Object.values(REGISTRATION_STATUS_TEMPLATES),
  DEFAULT_INVITATION_TEMPLATE, DEFAULT_INVITED_CONFIRMATION_TEMPLATE,
  DEFAULT_ATTENDEE_SIGNIN_CODE_TEMPLATE, DEFAULT_CONNECTION_REQUEST_TEMPLATE,
  ...MEETING_TEMPLATE_DEFAULTS,
  ...Object.values(X).filter(isDefault),
  DEFAULT_SPEAKER_PORTAL_LINK_TEMPLATE,
  ...Object.values(S).filter(isDefault),
].map(d => [d.key, { en: { subject: d.subject, body_html: d.body_html }, ar: d.ar }]));
