// site-copy.js — what the copy desk is allowed to put on evenclo.com.
//
// Pure, no pool and no DOM, so scripts/test-site-copy.mjs asserts all of it
// with no database — the same split group-registration.js and matchmaking.js
// use. routes/site-copy.js is a thin shell over it.
//
// sanitizeCopy() is the fence, and it exists because this copy carries markup.
// The hero really is `Everything it takes to run your event,<em> in one
// place.</em>` and the estate paragraph names a field in <code>, so the site
// writes these strings with innerHTML and always has. That makes this the one
// place in the product where authored HTML typed into a form lands on a public
// marketing page, and an employee session is not a reason to skip the check:
// the page it reaches has no session at all.
//
// Disallowed tags are ESCAPED, never dropped. A specialist who pastes a <div>
// should see it on screen and delete it, not watch half a sentence disappear
// on publish and have nothing to explain it.

// The tags the landing copy actually uses today, plus the two it would
// plausibly grow. Everything here is inline and inert.
const ALLOWED = new Set(['em', 'i', 'b', 'strong', 'code', 'span', 'small', 'sup', 'sub', 'br', 'a']);

// Length is a fence too: these are sentences on a page, and a megabyte of text
// in a nav label is either a mistake or an attack on the page's layout.
export const MAX_LEN = 4000;

// The catalogue's own key shape (`i18n.h1`, `sol.register.covers.1`, `ph.dName`).
// Anything else is not a string the site will ever ask for.
export const KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;

export function keyOk(key) {
  return typeof key === 'string' && KEY_RE.test(key);
}

const escapeText = s => String(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const escapeAttr = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// Relative, anchor, http(s), mail and phone. Everything else — javascript:,
// data:, vbscript: — is a link that runs rather than goes somewhere.
const safeHref = url => /^(https?:\/\/|mailto:|tel:|[/#?])/i.test(String(url).trim());

export function sanitizeCopy(html) {
  const src = String(html ?? '');
  return src
    // A comment can hide a payload from the tag scan below, and no sentence
    // needs one.
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<\/?([A-Za-z][A-Za-z0-9-]*)((?:[^<>"']|"[^"]*"|'[^']*')*)\/?>/g, (m, tag, attrs) => {
      const name = tag.toLowerCase();
      if (!ALLOWED.has(name)) return escapeText(m);
      if (m.startsWith('</')) return `</${name}>`;
      // data-i18n is kept because the copy nests it: the English phone label is
      // `Phone <i data-i18n="opt">(optional)</i>`, and stripping it would quietly
      // untranslate the inner half. It is the only attribute that survives, and
      // its value is a catalogue key or nothing.
      const nested = /\bdata-i18n\s*=\s*"([A-Za-z0-9._-]{1,120})"/i.exec(attrs);
      const keep = nested ? ` data-i18n="${nested[1]}"` : '';
      if (name === 'a') {
        const href = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs);
        const url = href ? (href[1] ?? href[2] ?? href[3]) : '';
        return safeHref(url) ? `<a href="${escapeAttr(url.trim())}"${keep}>` : `<a${keep}>`;
      }
      return `<${name}${keep}>`;
    })
    // A "<" the scan did not treat as a tag is still a "<" to the parser that
    // reads this back.
    .replace(/<(?![A-Za-z/])/g, '&lt;');
}

// One call for a whole segment, so the route has no rules of its own.
// Returns { en, ar } or { error }.
export function cleanSegment(body) {
  const en = body?.en, ar = body?.ar;
  if (typeof en !== 'string' || typeof ar !== 'string') return { error: 'en and ar are required' };
  if (en.length > MAX_LEN || ar.length > MAX_LEN) return { error: `Keep each language under ${MAX_LEN} characters` };
  return { en: sanitizeCopy(en), ar: sanitizeCopy(ar) };
}
