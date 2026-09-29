// share-renderer.js — the two screens in the share popup: compose (the card with
// the attendee's own face on it, an editable caption, a Post button) and a
// plain message (posted / cancelled / something went wrong). Served on the
// dashboard host because that is where every platform returns the sign-in; see
// routes/share.js. Themed from the event's own colours, like the payment
// return page, because the attendee is still in the event's world.

import { PROVIDER_ICONS } from './share-card.js';

const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const STR = {
  en: {
    share: 'Share that you are attending', as: 'Posting as', on: 'on', caption: 'Caption',
    post: 'Post', posting: 'Posting…', posted: 'Posted', view: 'View your post', close: 'Close',
    left: 'characters left', over: 'characters too many',
  },
  ar: {
    share: 'شارك خبر حضورك', as: 'النشر باسم', on: 'على', caption: 'نص المنشور',
    post: 'انشر', posting: 'جارٍ النشر…', posted: 'تم النشر', view: 'عرض المنشور', close: 'إغلاق',
    left: 'حرفًا متبقيًا', over: 'حرفًا زائدًا',
  },
};

function shell({ event, lang, title, body }) {
  const ar = lang === 'ar';
  const primary = event.primary_color || '#624185';
  return `<!DOCTYPE html>
<html lang="${ar ? 'ar' : 'en'}" dir="${ar ? 'rtl' : 'ltr'}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} — ${esc(event.title)}</title>
<style>
*{box-sizing:border-box}
body{margin:0;background:#f5f3f9;color:#2a2140;font-family:${ar ? "'Noto Sans Arabic'," : ''}-apple-system,'Segoe UI',Roboto,sans-serif;font-size:14px;padding:20px 16px}
.wrap{max-width:560px;margin:0 auto}
h1{font-size:18px;margin:0 0 4px}
.sub{color:#6f6591;font-size:13px;margin:0 0 14px}
.card{width:100%;border-radius:12px;display:block;background:#e0d9ec;box-shadow:0 8px 30px rgba(42,33,64,.12)}
label{display:block;font-size:12px;font-weight:700;color:#6f6591;margin:16px 0 6px}
textarea{width:100%;min-height:120px;font:inherit;padding:10px 12px;border:1px solid #e0d9ec;border-radius:10px;resize:vertical;line-height:1.5}
textarea:focus{outline:none;border-color:${esc(primary)}}
.row{display:flex;justify-content:space-between;align-items:center;gap:12px;margin-top:12px;flex-wrap:wrap}
.count{font-size:12px;color:#9a90b8}.count.over{color:#d6335a;font-weight:700}
.btn{border:0;background:${esc(primary)};color:#fff;font:inherit;font-weight:700;padding:11px 26px;border-radius:10px;cursor:pointer;text-decoration:none;display:inline-flex;align-items:center;gap:8px}
.btn.linkedin{background:#0a66c2}.btn.x{background:#000}
.sub svg{vertical-align:-3px}
.btn:disabled{opacity:.5;cursor:default}
.btn.ghost{background:#fff;color:#2a2140;border:1px solid #e0d9ec}
.err{color:#d6335a;font-size:13px;margin-top:10px;min-height:1em}
.msg{text-align:center;padding:40px 10px}.msg .ic{font-size:40px;margin-bottom:10px}
</style></head><body><div class="wrap">${body}</div></body></html>`;
}

export function renderComposeHtml({ event, lang, provider, profile, caption, limit, counter }) {
  const s = STR[lang] || STR.en;
  const who = profile.handle ? `${profile.name} (@${profile.handle})` : profile.name;
  return shell({ event, lang, title: s.share, body: `
<h1>${esc(s.share)}</h1>
<p class="sub">${esc(s.as)} <b>${esc(who)}</b> ${esc(s.on)} ${PROVIDER_ICONS[provider.id] || ''} ${esc(provider.label)}</p>
<img class="card" src="/share/card.png" alt="">
<label for="cap">${esc(s.caption)}</label>
<textarea id="cap" dir="auto">${esc(caption)}</textarea>
<div class="row"><span class="count" id="count"></span><button class="btn ${esc(provider.id)}" id="go">${PROVIDER_ICONS[provider.id] || ''}<span>${esc(s.post)}</span></button></div>
<div class="err" id="err" role="alert"></div>
<script type="module">
import { xLength } from '/share-card.js';
const S = ${JSON.stringify({ posting: s.posting, post: s.post, left: s.left, over: s.over, posted: s.posted, view: s.view, close: s.close })};
const LIMIT = ${Number(limit)};
const measure = ${counter === 'x' ? 'xLength' : '(t) => [...t].length'};
const cap = document.getElementById('cap'), go = document.getElementById('go'), count = document.getElementById('count');
function update() {
  const left = LIMIT - measure(cap.value);
  count.textContent = left >= 0 ? left + ' ' + S.left : (-left) + ' ' + S.over;
  count.classList.toggle('over', left < 0);
  go.disabled = left < 0 || !cap.value.trim();
}
cap.addEventListener('input', update); update();
go.addEventListener('click', async () => {
  const label = go.querySelector('span');
  go.disabled = true; label.textContent = S.posting;
  document.getElementById('err').textContent = '';
  try {
    const r = await fetch('/share/post', { method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ caption: cap.value }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || ('HTTP ' + r.status));
    document.querySelector('.wrap').innerHTML = '<div class="msg"><div class="ic">✓</div><h1></h1>'
      + (d.url ? '<p><a class="btn" target="_blank" rel="noopener"></a></p>' : '')
      + '<p><button class="btn ghost" onclick="window.close()"></button></p></div>';
    document.querySelector('.msg h1').textContent = S.posted;
    const a = document.querySelector('.msg a'); if (a) { a.href = d.url; a.textContent = S.view; }
    document.querySelector('.msg .ghost').textContent = S.close;
  } catch (e) {
    document.getElementById('err').textContent = e.message;
    label.textContent = S.post; update();
  }
});
</script>` });
}

export function renderShareMessage({ event, lang, title, text, ok = false }) {
  const s = STR[lang] || STR.en;
  return shell({ event, lang, title, body: `
<div class="msg"><div class="ic">${ok ? '✓' : '⚠'}</div><h1>${esc(title)}</h1>
${text ? `<p class="sub">${esc(text)}</p>` : ''}
<p><button class="btn ghost" onclick="window.close()">${esc(s.close)}</button></p></div>` });
}
