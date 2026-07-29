// script-json.js
// Embedding data in a <script> block is not the same as embedding it in JSON.
// `JSON.stringify` happily emits `</script>` inside a string, which closes the
// block and turns the rest of the value into markup — so any renderer that
// inlines tenant- or vendor-authored text this way is one company name away
// from stored XSS.
//
// Escaping `<` (and the two separators JSON leaves raw but a JS parser reads as
// line breaks) makes the output safe in both contexts and still parses to the
// same value. Every renderer that inlines a payload uses this — never a bare
// JSON.stringify.
const SEPARATORS = new RegExp('[' + String.fromCharCode(0x2028, 0x2029) + ']', 'g');

export function scriptJson(value) {
  return JSON.stringify(value === undefined ? null : value)
    .replace(/</g, '\\u003c')
    .replace(SEPARATORS, c => '\\u' + c.charCodeAt(0).toString(16));
}
