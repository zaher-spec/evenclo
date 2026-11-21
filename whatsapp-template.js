// whatsapp-template.js
//
// Everything Meta will reject a template for, checked BEFORE we submit it.
//
// This matters more than it looks. Meta reviews templates on their own schedule
// — sometimes minutes, sometimes hours. A template rejected for a missing
// example or a dangling {{1}} costs a round trip measured in hours, and the
// rejection reason Meta returns is frequently just "INVALID_FORMAT". Catching it
// here turns that into an inline error.
//
// Rules encoded from Meta's own constraints:
//   - name: lowercase letters, numbers and underscores only
//   - variables are {{1}},{{2}}… and MUST be sequential with no gaps
//   - a template may not start or end with a variable (dangling parameters)
//   - variables may not contain #, $, %
//   - templates containing variables MUST ship example values or the submission
//     is rejected outright
//   - UTILITY may not contain marketing language, or it gets recategorised or
//     refused

// The merge tags an organizer can drop into a template. These mirror
// buildVariables() in whatsapp.js — if they drift, a template will submit fine
// and then send an empty string in production.
export const TEMPLATE_TAGS = {
  first_name:  { label: 'First name',    example: 'Ahmed' },
  full_name:   { label: 'Full name',     example: 'Ahmed Hassan' },
  email:       { label: 'Email',         example: 'ahmed@example.com' },
  ticket_type: { label: 'Ticket type',   example: 'General Admission' },
  event_title: { label: 'Event name',    example: 'Cairo Summit 2026' },
  event_date:  { label: 'Event date',    example: 'November 12, 2026' },
  event_venue: { label: 'Venue',         example: 'Cairo ICC, Cairo' },
  qr_code:     { label: 'Ticket code',   example: 'EVT-4471-QR' },
  agenda_link: { label: 'Agenda link',   example: 'https://summit.evenclo.com/agenda?t=EVT-4471-QR' },
  // `only`: filled for one template key alone, so it is refused anywhere else.
  staff_link:  { label: 'Staff inbox link (Workforce)', example: 'https://summit.evenclo.com/staff?t=4f1c9a', only: 'staff_broadcast' },
};

export const CATEGORIES = ['UTILITY', 'MARKETING', 'AUTHENTICATION'];
export const HEADER_TYPES = ['none', 'image'];

// Words that get a UTILITY template recategorised or refused. Not exhaustive —
// Meta's actual classifier is not public — but these are the common ones.
const MARKETING_WORDS = /\b(discount|offer|sale|promo|deal|free|win|prize|limited time|book now|buy now|hurry|exclusive|save \d+%)\b/i;

export function normalizeTemplateName(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 512);
}

export function extractPlaceholders(body) {
  return [...String(body || '').matchAll(/\{\{\s*(\d+)\s*\}\}/g)].map(m => Number(m[1]));
}

export function validateTemplate({ name, key, meta_template_name, language_code, category, header_type, body_text, variable_map }) {
  const errors = [], warnings = [];
  const body = String(body_text || '').trim();
  const mtn = String(meta_template_name || '');
  const map = (typeof variable_map === 'string' ? JSON.parse(variable_map || '[]') : (variable_map || []));

  if (!String(name || '').trim()) errors.push('Give the template a name so you can find it later.');

  if (!mtn) errors.push('The Meta template name is required.');
  else if (!/^[a-z0-9_]+$/.test(mtn)) {
    errors.push(`Meta template name must be lowercase letters, numbers and underscores only — "${mtn}" is not. Try "${normalizeTemplateName(mtn)}".`);
  } else if (mtn.length > 512) errors.push('Meta template name is too long (max 512).');

  if (!CATEGORIES.includes(category)) errors.push(`Category must be one of ${CATEGORIES.join(', ')}.`);
  if (!HEADER_TYPES.includes(header_type || 'none')) errors.push(`Header must be one of ${HEADER_TYPES.join(', ')}.`);
  if (!language_code) errors.push('Pick a language.');

  if (!body) { errors.push('The message body is empty.'); return { ok: false, errors, warnings }; }
  if (body.length > 1024) errors.push(`Body is ${body.length} characters; Meta's limit is 1024.`);

  const nums = extractPlaceholders(body);
  const uniq = [...new Set(nums)].sort((a, b) => a - b);

  // Sequential with no gaps, starting at 1.
  if (uniq.length) {
    if (uniq[0] !== 1) errors.push(`Variables must start at {{1}} — this starts at {{${uniq[0]}}}.`);
    for (let i = 0; i < uniq.length; i++) {
      if (uniq[i] !== i + 1) {
        errors.push(`Variables must be sequential with no gaps. Found ${uniq.map(n => `{{${n}}}`).join(', ')} — {{${i + 1}}} is missing.`);
        break;
      }
    }
  }

  // Dangling parameters: Meta refuses a body that starts or ends with a variable.
  if (/^\s*\{\{\s*\d+\s*\}\}/.test(body)) errors.push('The message cannot start with a variable. Put a word before it — "Hi {{1}}" rather than "{{1}}".');
  if (/\{\{\s*\d+\s*\}\}\s*$/.test(body)) errors.push('The message cannot end with a variable. Add something after it, even a full stop.');

  // Every placeholder needs a mapping, and every mapping needs a placeholder.
  const mapped = new Map(map.map(m => [Number(m.pos), m.tag]));
  for (const n of uniq) {
    if (!mapped.has(n)) errors.push(`{{${n}}} isn't mapped to anything — pick what it should be filled with.`);
    else if (!TEMPLATE_TAGS[mapped.get(n)]) errors.push(`{{${n}}} is mapped to "${mapped.get(n)}", which isn't a known field.`);
    else if (TEMPLATE_TAGS[mapped.get(n)].only && TEMPLATE_TAGS[mapped.get(n)].only !== key) errors.push(`{{${n}}} is the ${TEMPLATE_TAGS[mapped.get(n)].label}, which only a "${TEMPLATE_TAGS[mapped.get(n)].only}" template can use.`);
  }
  for (const [pos] of mapped) {
    if (!uniq.includes(Number(pos))) warnings.push(`You've mapped {{${pos}}} but it doesn't appear in the message — it will be ignored.`);
  }

  if (category === 'UTILITY' && MARKETING_WORDS.test(body)) {
    warnings.push('This reads like marketing. Meta often recategorises or rejects UTILITY templates containing promotional language, which changes what it costs to send.');
  }
  if (header_type === 'image') {
    warnings.push("The header image is the attendee's QR code, served from your own domain. Meta fetches it when sending, so the event must be published and reachable.");
  }
  return { ok: errors.length === 0, errors, warnings };
}

// Build the exact payload Meta wants.
//
// The critical bit: `example.body_text`. A template containing variables and no
// examples is rejected outright — this was missing entirely, so every
// confirmation template (which always has a {{1}}) would have failed submission.
export function buildMetaPayload({ meta_template_name, language_code, category, header_type, body_text, variable_map }) {
  const map = (typeof variable_map === 'string' ? JSON.parse(variable_map || '[]') : (variable_map || []));
  const nums = [...new Set(extractPlaceholders(body_text))].sort((a, b) => a - b);
  const byPos = new Map(map.map(m => [Number(m.pos), m.tag]));

  const components = [];
  if (header_type === 'image') {
    // Meta wants a sample media handle for image headers. We don't upload one,
    // so submission may need the header added by hand in WhatsApp Manager --
    // flagged rather than silently sending an incomplete component.
    components.push({ type: 'HEADER', format: 'IMAGE' });
  }

  const body = { type: 'BODY', text: body_text };
  if (nums.length) {
    body.example = {
      body_text: [nums.map(n => {
        const tag = byPos.get(n);
        return (TEMPLATE_TAGS[tag] && TEMPLATE_TAGS[tag].example) || 'Example';
      })],
    };
  }
  components.push(body);

  return {
    name: meta_template_name,
    language: language_code || 'en',
    category: category || 'UTILITY',
    // Let Meta move it rather than reject it outright if it disagrees.
    allow_category_change: true,
    components,
  };
}

// Render the body with example values, so the composer shows what it looks like.
export function previewBody(body_text, variable_map) {
  const map = (typeof variable_map === 'string' ? JSON.parse(variable_map || '[]') : (variable_map || []));
  const byPos = new Map(map.map(m => [Number(m.pos), m.tag]));
  return String(body_text || '').replace(/\{\{\s*(\d+)\s*\}\}/g, (_, n) => {
    const tag = byPos.get(Number(n));
    return (TEMPLATE_TAGS[tag] && TEMPLATE_TAGS[tag].example) || `{{${n}}}`;
  });
}
