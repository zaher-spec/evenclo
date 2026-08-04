// form-logic.js
// ────────────────────────────────────────────────────────────────────────────
// THE conditional-logic evaluator for the registration form. One implementation,
// two runtimes:
//
//   • server — form-renderer.js imports it for validateSubmission(), which is
//     what POST /registrants trusts. The browser is never believed about which
//     fields were visible.
//   • browser — form-renderer.js#buildClientJs reads this file's SOURCE with
//     readFileSync, strips the `export` keywords and inlines it, so the live
//     show/hide as someone types runs the exact same code.
//
// It used to be written twice, by hand, and had already drifted: the client
// copy never applied require/unrequire, the server copy never handled
// visible_options, and BOTH ignored rule.target_id and silently did nothing for
// skip_step and disqualify — three behaviours the editor offers.
//
// TWO RULES, both asserted by scripts/test-form-logic.mjs:
//   1. No imports. The browser gets this file as raw text, not as a module.
//   2. Every export is a `function` declaration at column 0, so stripping
//      /^export /gm leaves valid script-tag JavaScript.
// ────────────────────────────────────────────────────────────────────────────

// A stored answer can be a plain string or a JSON array (multiselect, checkbox
// groups). Comparisons are case-insensitive because the values being matched
// are option labels a human typed on both sides.
export function toArray(value) {
  if (Array.isArray(value)) return value;
  if (value == null || value === '') return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch (e) {
    return [value];
  }
}

export function evalCondition(cond, vals) {
  if (!cond) return true;
  const actual = vals[cond.field_id];
  const target = cond.value;
  const actualStr = actual == null ? '' : String(actual).toLowerCase();
  const targetStr = target == null ? '' : String(target).toLowerCase();
  const targets = Array.isArray(target)
    ? target.map(function (x) { return String(x).toLowerCase(); })
    : [targetStr];
  const actuals = toArray(actual).map(function (x) { return String(x).toLowerCase(); });

  switch (cond.op) {
    case 'equals':         return actualStr === targetStr;
    case 'not_equals':     return actualStr !== targetStr;
    case 'contains':       return actualStr.indexOf(targetStr) > -1;
    case 'not_contains':   return actualStr.indexOf(targetStr) === -1;
    case 'is_empty':       return !actual || actual === '' || actuals.length === 0;
    case 'is_not_empty':   return !!(actual && actual !== '' && actuals.length > 0);
    case 'greater_than':   return parseFloat(actual) > parseFloat(target);
    case 'less_than':      return parseFloat(actual) < parseFloat(target);
    case 'is_one_of':      return actuals.some(function (a) { return targets.indexOf(a) > -1; });
    case 'is_not_one_of':  return !actuals.some(function (a) { return targets.indexOf(a) > -1; });
    default:               return true;
  }
}

export function evalRuleGroup(conditions, match, vals) {
  if (!conditions || !conditions.length) return true;
  if (match === 'any') return conditions.some(function (c) { return evalCondition(c, vals); });
  return conditions.every(function (c) { return evalCondition(c, vals); });
}

// Everything the form's current state implies.
//
// A rule lives on the field where it was authored but acts on rule.target_id,
// which the editor lets you point at any field ("This field" is just the
// default). That indirection is why this runs in two passes: collect what every
// passing rule asks for, then decide each field once.
//
// @param {object[]} fields  DB rows: {id, required, step_id, logic_rules[],
//                           visible_options[], attendee_type_ids[]}
// @param {object}   vals    {field_id: value}
// @param {string}   attendeeTypeId
// @returns {{visibleIds:Set, requiredIds:Set, skippedStepIds:Set,
//            disqualified:boolean, disqualifyMessage:string,
//            hiddenOptions:object}}
export function evaluateLogic(fields, vals, attendeeTypeId) {
  const all = Array.isArray(fields) ? fields : [];
  const values = vals || {};
  const byId = {};
  for (let i = 0; i < all.length; i++) byId[all[i].id] = all[i];

  // ── pass 1: what do the passing rules ask for? ──
  const forced = {};            // field_id -> {visible?, required?}
  const skippedStepIds = new Set();
  const hiddenOptions = {};     // field_id -> [option values hidden right now]
  let disqualified = false;
  let disqualifyMessage = '';

  for (let i = 0; i < all.length; i++) {
    const field = all[i];
    const rules = Array.isArray(field.logic_rules) ? field.logic_rules : [];
    for (let r = 0; r < rules.length; r++) {
      const rule = rules[r];
      if (!rule || !evalRuleGroup(rule.conditions, rule.match || 'all', values)) continue;
      const targetId = rule.target_id || field.id;
      if (!forced[targetId]) forced[targetId] = {};
      switch (rule.action) {
        case 'hide':      forced[targetId].visible = false; break;
        case 'show':      forced[targetId].visible = true;  break;
        case 'require':   forced[targetId].required = true; break;
        case 'unrequire': forced[targetId].required = false; break;
        case 'skip_step': {
          // Skip the step the target field sits on — that's the only step the
          // editor's field picker can name.
          const target = byId[targetId] || field;
          if (target && target.step_id) skippedStepIds.add(target.step_id);
          break;
        }
        case 'disqualify':
          disqualified = true;
          if (!disqualifyMessage) disqualifyMessage = rule.message || '';
          break;
        default: break;
      }
    }
    // Per-option visibility is its own list of rule groups, and unlike the
    // actions above it always applies to the field that owns it.
    const optRules = Array.isArray(field.visible_options) ? field.visible_options : [];
    for (let o = 0; o < optRules.length; o++) {
      const rule = optRules[o];
      if (!rule || !rule.option_value) continue;
      if (evalRuleGroup(rule.conditions, rule.match || 'all', values)) continue;
      if (!hiddenOptions[field.id]) hiddenOptions[field.id] = [];
      hiddenOptions[field.id].push(rule.option_value);
    }
  }

  // ── pass 2: resolve each field ──
  const visibleIds = new Set();
  const requiredIds = new Set();
  for (let i = 0; i < all.length; i++) {
    const field = all[i];
    // An attendee-type-restricted field is simply not part of this person's
    // form; no rule can show it back.
    if (field.attendee_type_ids && field.attendee_type_ids.length && attendeeTypeId
        && field.attendee_type_ids.indexOf(attendeeTypeId) === -1) continue;
    // Nothing on a skipped step is asked, so nothing on it can be required.
    if (field.step_id && skippedStepIds.has(field.step_id)) continue;

    const f = forced[field.id] || {};
    const visible = f.visible === undefined ? true : f.visible;
    const required = f.required === undefined ? !!field.required : f.required;
    if (!visible) continue;
    visibleIds.add(field.id);
    if (required) requiredIds.add(field.id);
  }

  return { visibleIds, requiredIds, skippedStepIds, disqualified, disqualifyMessage, hiddenOptions };
}
