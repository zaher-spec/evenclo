// estate-model.js
// Every rule about what a real-estate scene SHOWS, with no three.js and no DOM
// in it. The public explorer renders the first panel server-side and every
// later one in the browser as the visitor navigates; the console renders the
// same panel as a preview. Three renderers, so the rules live here once —
// otherwise the preview an employee approves is not the page a buyer gets.
//
// Import-free on purpose: the server imports it directly and the explorer page
// pulls the very same file over express.static as `/estate-model.js`, so there
// is one copy and no build step between them. Adding an import here would mean
// the browser has to resolve it too — keep it standalone.

function escapeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function slugify(s) {
  return String(s || '').toLowerCase().trim()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'scene';
}

// Where /explore opens. Falls back to the first scene rather than to nothing,
// so a project nobody has flagged still has a front door.
function entryScene(scenes) {
  const list = scenes || [];
  return list.find(s => s.is_entry) || list[0] || null;
}

function sceneBySlug(scenes, slug) {
  if (!slug) return null;
  return (scenes || []).find(s => s.slug === slug || s.id === slug) || null;
}

/**
 * The model a scene actually draws. A scene with no model_url of its own keeps
 * whatever is already on screen — that is how "Tower 2" can be a camera move
 * across the masterplan instead of a second 40MB download of the same building.
 */
function modelUrlFor(scene, currentUrl) {
  if (!scene) return currentUrl || null;
  return scene.model_url || currentUrl || null;
}

/**
 * The units a scene lists, narrowed by the hotspot that got you there.
 *
 * This is the whole reason navigation is a graph: one "Type A" scene is linked
 * from six towers, and Tower 3's hotspot carries {building:'Tower 3'}, so
 * arriving from Tower 3 lists Tower 3's Type A apartments. Without the filter
 * every tower would need its own copy of the scene, its own model and its own
 * camera work.
 */
function unitsFor(scene, units, filter) {
  if (!scene) return [];
  let out = (units || []).filter(u => u.scene_id === scene.id);
  if (filter) {
    for (const key of Object.keys(filter)) {
      const want = filter[key];
      if (want == null || want === '') continue;
      out = out.filter(u => String(u[key] == null ? '' : u[key]).toLowerCase() === String(want).toLowerCase());
    }
  }
  return out;
}

function isSellable(unit) {
  return !!unit && unit.status === 'available';
}

/**
 * Where "Reserve" goes. The registration form auto-provisions a hidden
 * `interested_unit` field when a project is bound to an event, and
 * form-renderer.js prefills any field whose key matches a query param — so the
 * whole lead-capture chain is this one URL. The attendee then registers
 * normally and gets the same QR code as anyone else.
 */
function reserveUrl(unit) {
  return `/register?unit=${encodeURIComponent(unit && unit.id ? unit.id : '')}`;
}

function formatPrice(unit, projectCurrency) {
  if (unit == null || unit.price == null || unit.price === '') return '';
  const n = Number(unit.price);
  if (!isFinite(n)) return '';
  const cur = unit.currency || projectCurrency || '';
  return `${cur ? cur + ' ' : ''}${n.toLocaleString('en-US')}`.trim();
}

/* ------------------------------------------------------------------ *
 * The panel template.
 *
 * Per-project markup with {{placeholders}}, so one client's spec panel can
 * differ from another's without a code change. Substituted VALUES are always
 * escaped — a unit code pasted out of a client's price sheet is not markup.
 * The {{specs_table}} / {{features}} / {{payment_terms}} / {{reserve_cta}}
 * blocks emit HTML this file builds itself, which is why they are listed
 * separately rather than escaped along with everything else.
 * ------------------------------------------------------------------ */

function PANEL_PLACEHOLDERS() {
  return [
    'scene_name', 'description', 'unit_code', 'building', 'floor', 'price',
    'currency', 'status', 'reserve_url',
    'specs_table', 'features', 'payment_terms', 'reserve_cta',
  ];
}

function specsTableHtml(specs) {
  const rows = (specs || []).filter(s => s && s.label);
  if (!rows.length) return '';
  return '<table class="exp-specs">' + rows.map(s =>
    `<tr><th>${escapeHtml(s.label)}</th><td>${escapeHtml(s.value)}</td></tr>`).join('') + '</table>';
}

function featuresHtml(features) {
  const list = (features || []).filter(Boolean);
  if (!list.length) return '';
  return '<ul class="exp-features">' + list.map(f => `<li>${escapeHtml(f)}</li>`).join('') + '</ul>';
}

function paymentHtml(terms) {
  const rows = (terms || []).filter(t => Array.isArray(t) ? t.length : (t && t.label));
  if (!rows.length) return '';
  return '<table class="exp-payment">' + rows.map((t) => {
    const [label, value] = Array.isArray(t) ? t : [t.label, t.value];
    return `<tr><th>${escapeHtml(label)}</th><td>${escapeHtml(value)}</td></tr>`;
  }).join('') + '</table>';
}

function reserveCtaHtml(unit, strings) {
  const S = strings || {};
  if (!unit) return '';
  if (!isSellable(unit)) {
    const word = unit.status === 'sold' ? (S.sold || 'Sold') : (S.reserved || 'Reserved');
    return `<span class="exp-cta exp-cta-off" aria-disabled="true">${escapeHtml(word)}</span>`;
  }
  // target=_top because the explorer is normally an iframe section on a page
  // built in the page editor; without it the registration form loads inside
  // the 3D viewport's box.
  return `<a class="exp-cta" target="_top" href="${escapeHtml(reserveUrl(unit))}">${escapeHtml(S.reserve || 'Reserve this unit')}</a>`;
}

/**
 * The values every placeholder resolves to, for one scene and (optionally) one
 * selected unit. Split out from renderPanel so the console can show an
 * employee exactly which placeholders are available and what they currently
 * hold.
 */
function panelValues(scene, unit, project, strings) {
  const s = scene || {};
  const content = s.content || {};
  const merged = (s.specs || []).slice();
  // A unit's own overrides win over its scene's defaults — same layout, but
  // this one is on the 14th floor with a different view.
  const over = (unit && unit.specs_override) || {};
  for (const key of Object.keys(over)) {
    const at = merged.findIndex(x => x && x.label === key);
    if (at >= 0) merged[at] = { label: key, value: over[key] };
    else merged.push({ label: key, value: over[key] });
  }
  return {
    scene_name: s.name || '',
    description: content.description || '',
    unit_code: unit ? unit.unit_code || '' : '',
    building: unit ? unit.building || '' : '',
    floor: unit ? unit.floor || '' : '',
    price: formatPrice(unit, project && project.currency),
    currency: (unit && unit.currency) || (project && project.currency) || '',
    status: unit ? unit.status || '' : '',
    reserve_url: unit ? reserveUrl(unit) : '',
    specs_table: specsTableHtml(merged),
    features: featuresHtml(content.features),
    payment_terms: paymentHtml(project && project.payment_terms),
    reserve_cta: reserveCtaHtml(unit, strings),
  };
}

// Placeholders whose value is markup this file generated. Everything else is
// escaped on the way in.
function RAW_PLACEHOLDERS() {
  return ['specs_table', 'features', 'payment_terms', 'reserve_cta'];
}

function renderPanel(template, scene, unit, project, strings) {
  const tpl = String(template || '').trim() || DEFAULT_PANEL_TEMPLATE();
  const values = panelValues(scene, unit, project, strings);
  const raw = RAW_PLACEHOLDERS();
  return tpl.replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (whole, key) => {
    if (!Object.prototype.hasOwnProperty.call(values, key)) return '';
    return raw.indexOf(key) >= 0 ? values[key] : escapeHtml(values[key]);
  });
}

/* ------------------------------------------------------------------ *
 * Panel blocks.
 *
 * The spec panel is composed in the page editor as an ordered list of blocks,
 * each of which reads the CURRENT selection. The same function renders the
 * first panel server-side and every later one in the browser as the visitor
 * clicks around, so what an editor arranges is what a buyer reads.
 *
 * A block is {type, label?, html?}. Anything whose type is unknown renders
 * nothing rather than throwing — a page saved against a newer vocabulary must
 * degrade, not break.
 * ------------------------------------------------------------------ */

function BLOCK_TYPES() {
  return [
    { key: 'title',    label: 'Scene / unit title' },
    { key: 'price',    label: 'Price and status' },
    { key: 'specs',    label: 'Specifications table' },
    { key: 'features', label: 'Feature list' },
    { key: 'payment',  label: 'Payment terms' },
    { key: 'units',    label: 'Unit list' },
    { key: 'reserve',  label: 'Reserve button' },
    { key: 'text',     label: 'Static text' },
    { key: 'html',     label: 'Custom HTML' },
  ];
}

// A panel that is worth looking at before anyone opens the page editor.
function DEFAULT_BLOCKS() {
  return [
    { type: 'title' }, { type: 'price' }, { type: 'specs' },
    { type: 'features' }, { type: 'units' }, { type: 'payment' }, { type: 'reserve' },
  ];
}

function unitLine(unit, strings) {
  const S = strings || {};
  const bits = [];
  if (unit.building) bits.push(unit.building);
  if (unit.floor) bits.push(`${S.floor || 'Floor'} ${unit.floor}`);
  return bits.join(' · ');
}

function unitsBlockHtml(units, project, strings, selectedId) {
  const S = strings || {};
  if (!units.length) return '';
  return `<table class="exp-units"><tbody>${units.map(u => `<tr data-unit="${escapeHtml(u.id)}"${u.id === selectedId ? ' class="on"' : ''}>
    <td><span class="exp-dot ${escapeHtml(u.status)}"></span>${escapeHtml(u.unit_code)}</td>
    <td>${escapeHtml(u.floor || '')}</td>
    <td>${escapeHtml(formatPrice(u, project && project.currency))}</td>
    <td>${isSellable(u)
      ? `<a target="_top" href="${escapeHtml(reserveUrl(u))}">${escapeHtml(S.reserveShort || 'Reserve')}</a>`
      : `<span class="exp-muted">${escapeHtml(u.status === 'sold' ? (S.sold || 'Sold') : (S.reserved || 'Reserved'))}</span>`}</td>
  </tr>`).join('')}</tbody></table>`;
}

function renderBlock(block, ctx) {
  const { scene, unit, project, strings, units } = ctx;
  const S = strings || {};
  const v = panelValues(scene, unit, project, S);
  const wrap = (body, cls) => body ? `<div class="exp-block exp-block-${cls}">${block.label ? `<h4 class="exp-block-title">${escapeHtml(block.label)}</h4>` : ''}${body}</div>` : '';

  switch (block && block.type) {
    case 'title':
      return wrap(
        `<h3 class="exp-title">${escapeHtml(unit ? unit.unit_code : v.scene_name)}</h3>` +
        (unit ? `<p class="exp-sub">${escapeHtml(unitLine(unit, S))}</p>` : '') +
        (v.description ? `<p class="exp-desc">${escapeHtml(v.description)}</p>` : ''), 'title');
    case 'price':
      if (!unit) return '';
      return wrap(
        (v.price ? `<div class="exp-price">${escapeHtml(v.price)}</div>` : '') +
        `<span class="exp-status ${escapeHtml(unit.status)}">${escapeHtml(S[unit.status] || unit.status)}</span>`, 'price');
    case 'specs':    return wrap(v.specs_table, 'specs');
    case 'features': return wrap(v.features, 'features');
    case 'payment':  return wrap(v.payment_terms, 'payment');
    case 'units':    return wrap(unitsBlockHtml(units || [], project, S, unit && unit.id), 'units');
    case 'reserve':  return wrap(v.reserve_cta, 'reserve');
    case 'text':     return wrap(block.html ? `<p>${escapeHtml(block.html)}</p>` : '', 'text');
    // Authored by an admin in the page editor, same trust level as the custom
    // section type, so it is emitted as written.
    case 'html':     return wrap(block.html || '', 'html');
    default:         return '';
  }
}

/**
 * Whether a block belongs on the scene currently being shown.
 *
 * Blank means everywhere, which is what most blocks want. Naming scenes is for
 * the panels that genuinely differ: a masterplan has no price and nothing to
 * reserve, while a unit type has both. Comma-separated slugs, so one block can
 * serve a group of towers without being copied per tower.
 */
function blockAppliesTo(block, scene) {
  const only = String((block && block.scenes) || '').trim();
  if (!only) return true;
  if (!scene) return false;
  // Matched on the NAME as readily as the slug, both normalised. Whoever fills
  // this in is looking at a scene called "Tower 1" in the Real Estate console;
  // requiring them to know it is stored as "tower-1" produces a block that
  // silently never appears, which is indistinguishable from a broken panel.
  const norm = (s) => (String(s || '').trim() ? slugify(s) : '');
  const want = new Set([norm(scene.slug), norm(scene.name)].filter(Boolean));
  return only.split(',').map(norm).filter(Boolean).some(s => want.has(s));
}

function renderBlocks(blocks, ctx) {
  const list = (Array.isArray(blocks) && blocks.length) ? blocks : DEFAULT_BLOCKS();
  return list.filter(b => blockAppliesTo(b, ctx.scene)).map(b => renderBlock(b, ctx)).join('');
}

// What a project gets before anyone writes a template — a complete panel, so a
// compound is presentable the moment its scenes are uploaded.
function DEFAULT_PANEL_TEMPLATE() {
  return [
    '<h3 class="exp-title">{{scene_name}}</h3>',
    '<p class="exp-desc">{{description}}</p>',
    '<p class="exp-unit">{{unit_code}} {{building}} {{floor}}</p>',
    '<p class="exp-price">{{price}}</p>',
    '{{specs_table}}',
    '{{features}}',
    '{{payment_terms}}',
    '{{reserve_cta}}',
  ].join('\n');
}

/**
 * The panel, whichever way this project authors it. Blocks composed in the page
 * editor win; a project that still carries a hand-written {{placeholder}}
 * template keeps using it; anything else gets the default blocks. Three routes
 * in, one function out, so no caller has to know which is in play.
 */
function renderPanelBody(cfg, ctx) {
  if (cfg && Array.isArray(cfg.blocks) && cfg.blocks.length) return renderBlocks(cfg.blocks, ctx);
  if (ctx.project && String(ctx.project.panel_template || '').trim()) {
    return renderPanel(ctx.project.panel_template, ctx.scene, ctx.unit, ctx.project, ctx.strings);
  }
  return renderBlocks(null, ctx);
}

export {
  escapeHtml, slugify, entryScene, sceneBySlug, modelUrlFor, unitsFor,
  isSellable, reserveUrl, formatPrice, panelValues, renderPanel,
  specsTableHtml, featuresHtml, paymentHtml, reserveCtaHtml,
  PANEL_PLACEHOLDERS, RAW_PLACEHOLDERS, DEFAULT_PANEL_TEMPLATE,
  BLOCK_TYPES, DEFAULT_BLOCKS, renderBlock, renderBlocks, renderPanelBody, unitLine,
  blockAppliesTo,
};
