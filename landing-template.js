// Default landing page content seeded onto every new event. The HTML uses
// {{EVENT_TITLE}} and {{EVENT_VENUE}} merge tags, substituted server-side
// at render time (see server.js) - these are a deliberate, documented
// templating contract, not arbitrary placeholder text, so the advanced
// editor can keep using them too.

const DEFAULT_HTML = `<div class="card">
  <span class="badge">Registration Open</span>
  <h1>{{EVENT_TITLE}}</h1>
  <p class="venue">{{EVENT_VENUE}}</p>

  <form id="reg-form">
    <div class="field">
      <label for="full_name">Full name</label>
      <input type="text" id="full_name" name="full_name" required>
    </div>
    <div class="field">
      <label for="email">Email</label>
      <input type="email" id="email" name="email" required>
    </div>
    <div id="dynamic-fields"></div>
    <button type="submit" id="submit-btn">Register</button>
    <p id="form-error" class="form-error"></p>
  </form>

  <div id="success" class="success">
    <p>You're registered. Check your email for confirmation.</p>
  </div>

  <div class="footer">Powered by evenclo.</div>
</div>`;

const DEFAULT_CSS = `* { box-sizing: border-box; }
body {
  margin: 0;
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
  background: linear-gradient(135deg, var(--event-primary) 0%, #4a3166 100%);
  color: #fff;
  min-height: 100vh;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
}
.card {
  background: rgba(255,255,255,0.06);
  border: 1px solid rgba(255,255,255,0.15);
  border-radius: 16px;
  padding: 48px 40px;
  max-width: 480px;
  width: 100%;
  text-align: center;
  backdrop-filter: blur(8px);
}
.badge {
  display: inline-block;
  background: var(--event-accent);
  color: #1a1a1a;
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  padding: 4px 12px;
  border-radius: 999px;
  margin-bottom: 20px;
}
h1 { font-size: 28px; margin: 0 0 8px; }
p.venue { opacity: 0.85; margin: 0 0 28px; font-size: 15px; }
form { text-align: left; }
.field { margin-bottom: 16px; }
label { display: block; font-size: 13px; margin-bottom: 4px; opacity: 0.85; }
input, select, textarea {
  width: 100%;
  padding: 9px 12px;
  border-radius: 6px;
  border: 1px solid rgba(255,255,255,0.25);
  background: rgba(255,255,255,0.08);
  color: #fff;
  font-size: 14px;
  font-family: inherit;
}
input::placeholder { color: rgba(255,255,255,0.5); }
button[type="submit"] {
  display: block;
  width: 100%;
  background: var(--event-accent);
  color: #1a1a1a;
  font-weight: 700;
  border: none;
  padding: 12px 28px;
  border-radius: 8px;
  font-size: 15px;
  cursor: pointer;
  margin-top: 8px;
}
button[type="submit"]:disabled { opacity: 0.6; cursor: not-allowed; }
.form-error { color: #ffb4b4; font-size: 13px; margin-top: 10px; display: none; }
.success { display: none; text-align: center; }
.footer { margin-top: 28px; font-size: 12px; opacity: 0.6; text-align: center; }`;

const DEFAULT_JS = `async function loadFields() {
  try {
    const res = await fetch('/api/fields');
    const fields = await res.json();
    const container = document.getElementById('dynamic-fields');
    fields.forEach(field => {
      const wrap = document.createElement('div');
      wrap.className = 'field';
      wrap.dataset.fieldId = field.id;
      if (field.field_type === 'select') {
        const options = (field.options || []).map(o => \`<option value="\${o}">\${o}</option>\`).join('');
        wrap.innerHTML = \`<label>\${field.label}</label><select \${field.required ? 'required' : ''}><option value="">Select…</option>\${options}</select>\`;
      } else if (field.field_type === 'checkbox') {
        wrap.innerHTML = \`<label><input type="checkbox" \${field.required ? 'required' : ''}> \${field.label}</label>\`;
      } else {
        wrap.innerHTML = \`<label>\${field.label}</label><input type="text" \${field.required ? 'required' : ''}>\`;
      }
      container.appendChild(wrap);
    });
  } catch (err) {
    console.error('Could not load registration fields', err);
  }
}

document.getElementById('reg-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = document.getElementById('submit-btn');
  const errEl = document.getElementById('form-error');
  errEl.style.display = 'none';
  btn.disabled = true;

  const full_name = document.getElementById('full_name').value.trim();
  const email = document.getElementById('email').value.trim();
  const responses = [];
  document.querySelectorAll('#dynamic-fields .field').forEach(wrap => {
    const fieldId = wrap.dataset.fieldId;
    const input = wrap.querySelector('input, select');
    if (!input) return;
    const value = input.type === 'checkbox' ? (input.checked ? 'true' : '') : input.value.trim();
    if (value) responses.push({ field_id: fieldId, value });
  });

  try {
    const res = await fetch('/api/registrants', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ full_name, email, responses }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Registration failed');
    document.getElementById('reg-form').style.display = 'none';
    document.getElementById('success').style.display = 'block';
  } catch (err) {
    errEl.textContent = err.message;
    errEl.style.display = 'block';
    btn.disabled = false;
  }
});

loadFields();`;

export function defaultLandingPage() {
  return {
    mode: 'advanced',
    html: DEFAULT_HTML,
    css: DEFAULT_CSS,
    js: DEFAULT_JS,
    unlayer_design: null,
  };
}

/**
 * Wraps the stored html/css/js into a complete HTML document, substituting
 * merge tags with real event data. Used both for the live public page and
 * for the editor's preview pane, so what you see in preview is exactly
 * what visitors see.
 */
export function renderLandingPage(landingPage, event) {
  const venue = [event.venue_name, event.venue_city].filter(Boolean).join(', ') || 'Details coming soon';
  const html = (landingPage.html || '')
    .replace(/\{\{EVENT_TITLE\}\}/g, escapeHtml(event.title))
    .replace(/\{\{EVENT_VENUE\}\}/g, escapeHtml(venue));

  // Inject the event's chosen brand colors as CSS custom properties, even
  // for legacy (pre-section-system) events, so changing these two fields
  // recolors the page without needing every event migrated to the new
  // event_pages/event_sections system first.
  const primaryColor = event.primary_color || '#624185';
  const accentColor = event.accent_color || '#FFA345';

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${escapeHtml(event.title)}</title>
<style>
:root { --event-primary: ${escapeCss(primaryColor, '#624185')}; --event-accent: ${escapeCss(accentColor, '#FFA345')}; }
${landingPage.css || ''}
</style>
</head>
<body>
${html}
<script>${landingPage.js || ''}</script>
</body>
</html>`;
}

function escapeCss(value, fallback) {
  // Hex colors only contain #0-9a-fA-F, but defensively strip anything
  // that isn't a valid hex-color character to prevent CSS injection if
  // primary_color/accent_color ever contained unexpected input.
  const cleaned = String(value).replace(/[^#0-9a-fA-F]/g, '');
  return cleaned || fallback;
}

function escapeHtml(str) {
  if (str == null) return '';
  return String(str).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}
