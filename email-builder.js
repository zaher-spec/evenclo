/* evenclo email builder — drag-and-drop blocks + column layouts.
 *
 * Usage:
 *   const b = EvEmailBuilder.mount(containerEl, initialBodyHtml);
 *   const html = b.getHtml();   // email-safe table HTML for body_html
 *
 * The block model is round-tripped by embedding it as a leading HTML comment
 * (<!--evb:base64-->) in the output, so templates re-open in Design mode with
 * no schema change. Templates without it open as a single "raw HTML" block, so
 * existing templates keep working. Merge tags ({{first_name}}, {{qr_image}}, …)
 * are preserved verbatim; the QR block emits <img src="cid:qrcode"> so the inline
 * attachment added server-side renders it.
 */
(function (global) {
  'use strict';
  const uid = () => 'b' + Math.random().toString(36).slice(2, 9);
  const clone = (x) => JSON.parse(JSON.stringify(x));
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const escAttr = esc;

  const MERGE_TAGS = ['first_name', 'full_name', 'email', 'ticket_type', 'event_title', 'event_date', 'event_venue', 'qr_code', 'agenda_link', 'share_link'];

  const DEFAULTS = {
    heading: { text: 'Your heading', level: 'h2', align: 'left', color: '#1d1a24', size: 22 },
    text: { html: 'Write your message here. You can use merge tags like {{first_name}}.', align: 'left', color: '#4b4660', size: 15 },
    button: { text: 'Register now', url: 'https://', align: 'center', bg: '#624185', color: '#ffffff' },
    image: { url: '', alt: '', width: 480, align: 'center', href: '' },
    divider: { color: '#e3e0ea' },
    spacer: { height: 24 },
    qr: { size: 200, align: 'center', caption: 'Your check-in code' },
    raw: { html: '' },
  };
  const PALETTE = [
    { type: 'heading', label: 'Heading', icon: 'H' },
    { type: 'text', label: 'Text', icon: '¶' },
    { type: 'button', label: 'Button', icon: '▭' },
    { type: 'image', label: 'Image', icon: '🖼' },
    { type: 'qr', label: 'QR code', icon: '▦' },
    { type: 'divider', label: 'Divider', icon: '—' },
    { type: 'spacer', label: 'Spacer', icon: '↕' },
    { type: 'cols2', label: '2 columns', icon: '▥' },
    { type: 'cols3', label: '3 columns', icon: '▤' },
  ];

  function newBlock(type) {
    if (type === 'cols2') return { id: uid(), type: 'columns', cols: [[], []] };
    if (type === 'cols3') return { id: uid(), type: 'columns', cols: [[], [], []] };
    return { id: uid(), type, props: JSON.parse(JSON.stringify(DEFAULTS[type] || {})) };
  }

  // ── styles (scoped) ───────────────────────────────────────────────────────
  const CSS = `
  .evb-wrap { --evb-b:#e3e0ea; --evb-m:#6f6591; --evb-p:#624185; display:flex; flex-direction:column; height:560px; font-size:13px; }
  .evb-toolbar { display:flex; align-items:center; gap:8px; padding:0 2px 10px; }
  .evb-tb { border:1px solid var(--evb-b); background:#fff; border-radius:7px; padding:5px 11px; font-size:12px; font-weight:600; color:#2a2140; cursor:pointer; }
  .evb-tb:hover:not(:disabled){ border-color:var(--evb-p); color:var(--evb-p); }
  .evb-tb:disabled { opacity:.4; cursor:default; }
  .evb-tb-sep { width:1px; height:20px; background:var(--evb-b); }
  .evb-tb-spacer { flex:1; }
  .evb-tb-hint { font-size:11px; color:var(--evb-m); }
  .evb { display:flex; gap:12px; flex:1; min-height:0; }
  .evb-preview { flex:1; min-height:0; overflow:auto; border:1px solid var(--evb-b); border-radius:10px; background:#f5f3f9; display:flex; justify-content:center; padding:14px; }
  .evb-preview iframe { width:600px; max-width:100%; height:100%; min-height:500px; border:1px solid var(--evb-b); border-radius:8px; background:#fff; transition:width .15s; }
  .evb-palette { width:132px; flex-shrink:0; display:flex; flex-direction:column; gap:6px; overflow:auto; padding-right:4px; }
  .evb-pi { display:flex; align-items:center; gap:8px; padding:8px 10px; border:1px solid var(--evb-b); border-radius:8px; background:#fff; cursor:grab; font-weight:600; color:#2a2140; user-select:none; }
  .evb-pi:hover { border-color:var(--evb-p); }
  .evb-pi .evb-ic { width:18px; text-align:center; color:var(--evb-m); }
  .evb-canvas { flex:1; overflow:auto; border:1px solid var(--evb-b); border-radius:10px; background:#f5f3f9; padding:14px; }
  .evb-sheet { max-width:600px; margin:0 auto; background:#fff; border-radius:8px; padding:10px; min-height:100%; }
  .evb-drop { border:2px dashed transparent; border-radius:8px; min-height:14px; transition:border-color .1s,background .1s; }
  .evb-drop.evb-over { border-color:var(--evb-p); background:rgba(98,65,133,.05); }
  .evb-empty { text-align:center; color:var(--evb-m); padding:32px 10px; font-style:italic; }
  .evb-block { position:relative; border:1px solid transparent; border-radius:6px; margin:3px 0; }
  .evb-block:hover { border-color:#d9d2e6; }
  .evb-block.evb-sel { border-color:var(--evb-p); box-shadow:0 0 0 2px rgba(98,65,133,.15); }
  .evb-block .evb-bar { position:absolute; top:-11px; right:6px; display:none; gap:2px; z-index:2; }
  .evb-block:hover > .evb-bar, .evb-block.evb-sel > .evb-bar { display:flex; }
  .evb-bar button { border:1px solid var(--evb-b); background:#fff; border-radius:5px; width:22px; height:22px; font-size:12px; cursor:pointer; line-height:1; color:#4b4660; padding:0; }
  .evb-bar button:hover { border-color:var(--evb-p); color:var(--evb-p); }
  .evb-handle { cursor:grab; }
  .evb-inner { padding:6px 8px; }
  .evb-cols { display:flex; gap:8px; }
  .evb-col { flex:1; min-width:0; border:1px dashed #e8e2f0; border-radius:6px; padding:4px; }
  .evb-inspector { width:210px; flex-shrink:0; border:1px solid var(--evb-b); border-radius:10px; padding:12px; overflow:auto; background:#fff; }
  .evb-inspector h4 { font-size:12px; text-transform:uppercase; letter-spacing:.05em; color:var(--evb-m); margin:0 0 8px; }
  .evb-inspector label { display:block; font-size:11px; font-weight:600; color:var(--evb-m); margin:10px 0 3px; }
  .evb-inspector input, .evb-inspector select, .evb-inspector textarea { width:100%; padding:6px 8px; border:1px solid var(--evb-b); border-radius:6px; font-size:12px; font-family:inherit; }
  .evb-inspector .evb-none { color:var(--evb-m); font-style:italic; font-size:12px; }
  .evb-seg { display:flex; gap:0; }
  .evb-seg button { flex:1; border:1px solid var(--evb-b); background:#fff; padding:5px; cursor:pointer; font-size:11px; }
  .evb-seg button.on { background:var(--evb-p); color:#fff; border-color:var(--evb-p); }
  .evb-seg button:first-child { border-radius:6px 0 0 6px; } .evb-seg button:last-child { border-radius:0 6px 6px 0; }
  .evb-tags { display:flex; flex-wrap:wrap; gap:4px; margin-top:6px; }
  .evb-tags button { font-size:10px; border:1px solid var(--evb-b); background:#faf8fc; border-radius:20px; padding:2px 7px; cursor:pointer; color:#4b4660; }
  [contenteditable]:focus { outline:2px solid rgba(98,65,133,.3); border-radius:4px; }
  .evb-ph-img { background:#efeaf6; color:var(--evb-m); text-align:center; padding:24px; border-radius:6px; font-size:12px; }
  @media (max-width:760px) {
    .evb-wrap { height:auto; }
    .evb { flex-direction:column; }
    .evb-palette { width:auto; flex-direction:row; flex-wrap:wrap; padding:0 0 2px; }
    .evb-pi { flex:1 1 auto; padding:7px 9px; font-size:12px; }
    .evb-canvas, .evb-preview { min-height:340px; }
    .evb-inspector { width:auto; }
    .evb-toolbar { flex-wrap:wrap; }
    .evb-inspector input, .evb-inspector select, .evb-inspector textarea { font-size:16px; }
  }
  `;

  function EvEmailBuilder(container, initialHtml, tags) {
    this.container = container;
    // Which merge tags this template actually fills. An invitation offers
    // accept_url/decline_url and no ticket_type; a campaign offers the
    // registrant set. Falls back to the registrant tags when not given.
    this.tags = (tags && tags.length) ? tags : MERGE_TAGS;
    this.blocks = deserialize(initialHtml);
    this.selected = null;
    this.drag = null; // {kind:'new'|'move', type, blockId, from}
    this.history = [clone(this.blocks)]; // undo/redo snapshots
    this.hIndex = 0;
    this.previewOn = false;
    this.previewWidth = 600;
    this._injectCss();
    this._build();
    this.render();
    this._updateToolbar();
  }

  EvEmailBuilder.prototype._injectCss = function () {
    if (document.getElementById('evb-css')) return;
    const s = document.createElement('style'); s.id = 'evb-css'; s.textContent = CSS; document.head.appendChild(s);
  };

  EvEmailBuilder.prototype._build = function () {
    this.container.innerHTML = `<div class="evb-wrap">
      <div class="evb-toolbar">
        <button class="evb-tb" id="evb-undo" title="Undo (Ctrl/Cmd+Z)">↶ Undo</button>
        <button class="evb-tb" id="evb-redo" title="Redo (Ctrl/Cmd+Shift+Z)">↷ Redo</button>
        <span class="evb-tb-sep"></span>
        <div class="evb-seg evb-modeseg">
          <button data-mode="edit" class="on">Edit</button>
          <button data-mode="preview">Preview</button>
        </div>
        <span class="evb-tb-sep" id="evb-wsep" style="display:none;"></span>
        <div class="evb-seg evb-wseg" id="evb-wseg" style="display:none;">
          <button data-w="600" class="on">Desktop</button>
          <button data-w="375">Mobile</button>
        </div>
        <span class="evb-tb-spacer"></span>
        <span class="evb-tb-hint">Drag blocks in · ⠿ to reorder/into columns</span>
      </div>
      <div class="evb" id="evb-edit">
        <div class="evb-palette" id="evb-pal"></div>
        <div class="evb-canvas"><div class="evb-sheet" id="evb-sheet"></div></div>
        <div class="evb-inspector" id="evb-insp"></div>
      </div>
      <div class="evb-preview" id="evb-preview" style="display:none;">
        <iframe id="evb-frame" title="Email preview"></iframe>
      </div>
    </div>`;
    const pal = this.container.querySelector('#evb-pal');
    pal.innerHTML = PALETTE.map(p => `<div class="evb-pi" draggable="true" data-type="${p.type}"><span class="evb-ic">${p.icon}</span>${p.label}</div>`).join('');
    pal.querySelectorAll('.evb-pi').forEach(el => {
      el.addEventListener('dragstart', e => { this.drag = { kind: 'new', type: el.dataset.type }; e.dataTransfer.effectAllowed = 'copy'; });
      el.addEventListener('dragend', () => { this.drag = null; this._clearOver(); });
    });
    this.sheet = this.container.querySelector('#evb-sheet');
    this.insp = this.container.querySelector('#evb-insp');
    this.frame = this.container.querySelector('#evb-frame');

    // toolbar
    this.container.querySelector('#evb-undo').addEventListener('click', () => this.undo());
    this.container.querySelector('#evb-redo').addEventListener('click', () => this.redo());
    this.container.querySelectorAll('.evb-modeseg button').forEach(b =>
      b.addEventListener('click', () => this._showPreview(b.dataset.mode === 'preview')));
    this.container.querySelectorAll('.evb-wseg button').forEach(b =>
      b.addEventListener('click', () => {
        this.previewWidth = parseInt(b.dataset.w, 10);
        this.container.querySelectorAll('.evb-wseg button').forEach(x => x.classList.toggle('on', x === b));
        this._sizePreview();
      }));

    // keyboard undo/redo (only when not inside a text field, so native text
    // undo still works while typing)
    this.container.addEventListener('keydown', e => {
      const mod = e.ctrlKey || e.metaKey;
      if (!mod || (e.key || '').toLowerCase() !== 'z' && (e.key || '').toLowerCase() !== 'y') return;
      const t = e.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      e.preventDefault();
      if ((e.key.toLowerCase() === 'z' && e.shiftKey) || e.key.toLowerCase() === 'y') this.redo(); else this.undo();
    });
  };

  EvEmailBuilder.prototype._clearOver = function () {
    this.container.querySelectorAll('.evb-over').forEach(e => e.classList.remove('evb-over'));
  };

  // Insert a dropzone element that accepts new + moved blocks into `list` at index
  EvEmailBuilder.prototype._dropzone = function (list, index) {
    const dz = document.createElement('div');
    dz.className = 'evb-drop';
    dz.addEventListener('dragover', e => { if (!this.drag) return; e.preventDefault(); dz.classList.add('evb-over'); });
    dz.addEventListener('dragleave', () => dz.classList.remove('evb-over'));
    dz.addEventListener('drop', e => {
      e.preventDefault(); e.stopPropagation(); dz.classList.remove('evb-over');
      if (!this.drag) return;
      if (this.drag.kind === 'new') {
        list.splice(index, 0, newBlock(this.drag.type));
      } else if (this.drag.kind === 'move') {
        const moved = this._extract(this.drag.blockId);
        if (moved) {
          // adjust index if moving within same list before the target
          let idx = index;
          if (this.drag.fromList === list && this.drag.fromIndex < index) idx--;
          list.splice(idx, 0, moved);
        }
      }
      this.drag = null; this.commit();
    });
    return dz;
  };

  // remove a block by id from anywhere in the tree, return it
  EvEmailBuilder.prototype._extract = function (id) {
    const walk = (arr) => {
      for (let i = 0; i < arr.length; i++) {
        if (arr[i].id === id) { const [b] = arr.splice(i, 1); return b; }
        if (arr[i].type === 'columns') { for (const col of arr[i].cols) { const f = walk(col); if (f) return f; } }
      }
      return null;
    };
    return walk(this.blocks);
  };

  EvEmailBuilder.prototype.render = function () {
    this._renderCanvas();
    this._renderInspector();
  };
  EvEmailBuilder.prototype._renderCanvas = function () {
    this.sheet.innerHTML = '';
    this._renderList(this.blocks, this.sheet, true);
  };

  // Apply a change: optionally re-render, then record it in history so it can
  // be undone. Dedups identical consecutive states (e.g. a no-op blur).
  EvEmailBuilder.prototype.commit = function (doRender) {
    if (doRender !== false) this.render();
    const snap = JSON.stringify(this.blocks);
    if (snap !== JSON.stringify(this.history[this.hIndex])) {
      this.history = this.history.slice(0, this.hIndex + 1);
      this.history.push(JSON.parse(snap));
      if (this.history.length > 60) { this.history.shift(); }
      this.hIndex = this.history.length - 1;
    }
    this._updateToolbar();
    this._refreshPreview();
  };
  EvEmailBuilder.prototype.undo = function () {
    if (this.hIndex <= 0) return;
    this.hIndex--; this.blocks = clone(this.history[this.hIndex]);
    if (!this._find(this.selected)) this.selected = null;
    this.render(); this._updateToolbar(); this._refreshPreview();
  };
  EvEmailBuilder.prototype.redo = function () {
    if (this.hIndex >= this.history.length - 1) return;
    this.hIndex++; this.blocks = clone(this.history[this.hIndex]);
    if (!this._find(this.selected)) this.selected = null;
    this.render(); this._updateToolbar(); this._refreshPreview();
  };
  EvEmailBuilder.prototype._updateToolbar = function () {
    const u = this.container.querySelector('#evb-undo'), r = this.container.querySelector('#evb-redo');
    if (u) u.disabled = this.hIndex <= 0;
    if (r) r.disabled = this.hIndex >= this.history.length - 1;
  };

  // ── live preview ────────────────────────────────────────────────────────
  EvEmailBuilder.prototype._showPreview = function (on) {
    this.previewOn = on;
    this.container.querySelector('#evb-edit').style.display = on ? 'none' : '';
    this.container.querySelector('#evb-preview').style.display = on ? '' : 'none';
    this.container.querySelector('#evb-wseg').style.display = on ? '' : 'none';
    this.container.querySelector('#evb-wsep').style.display = on ? '' : 'none';
    this.container.querySelectorAll('.evb-modeseg button').forEach(b => b.classList.toggle('on', (b.dataset.mode === 'preview') === on));
    if (on) { this._refreshPreview(); this._sizePreview(); }
  };
  EvEmailBuilder.prototype._sizePreview = function () {
    if (this.frame) this.frame.style.width = this.previewWidth + 'px';
  };
  EvEmailBuilder.prototype._refreshPreview = function () {
    if (!this.previewOn || !this.frame) return;
    this.frame.srcdoc = sampleHtml(this.getHtml());
  };

  EvEmailBuilder.prototype._renderList = function (list, mount, isRoot) {
    if (isRoot && !list.length) {
      const empty = document.createElement('div');
      empty.className = 'evb-empty';
      empty.textContent = 'Drag blocks here to start building';
      const dz = this._dropzone(list, 0); dz.appendChild(empty); mount.appendChild(dz);
      return;
    }
    mount.appendChild(this._dropzone(list, 0));
    list.forEach((b, i) => {
      mount.appendChild(this._renderBlock(b, list, i));
      mount.appendChild(this._dropzone(list, i + 1));
    });
  };

  EvEmailBuilder.prototype._renderBlock = function (b, list, index) {
    const el = document.createElement('div');
    el.className = 'evb-block' + (this.selected === b.id ? ' evb-sel' : '');
    el.addEventListener('click', e => { e.stopPropagation(); this.selected = b.id; this.render(); });

    const bar = document.createElement('div');
    bar.className = 'evb-bar';
    bar.innerHTML = `<button class="evb-handle" title="Drag" draggable="true">⠿</button>
      <button data-a="dup" title="Duplicate">⧉</button>
      <button data-a="del" title="Delete">✕</button>`;
    const handle = bar.querySelector('.evb-handle');
    handle.addEventListener('dragstart', e => { e.stopPropagation(); this.drag = { kind: 'move', blockId: b.id, fromList: list, fromIndex: index }; e.dataTransfer.effectAllowed = 'move'; });
    handle.addEventListener('dragend', () => { this.drag = null; this._clearOver(); });
    bar.querySelector('[data-a="dup"]').addEventListener('click', e => { e.stopPropagation(); const copy = JSON.parse(JSON.stringify(b)); reid(copy); list.splice(index + 1, 0, copy); this.commit(); });
    bar.querySelector('[data-a="del"]').addEventListener('click', e => { e.stopPropagation(); list.splice(index, 1); if (this.selected === b.id) this.selected = null; this.commit(); });
    el.appendChild(bar);

    const inner = document.createElement('div');
    inner.className = 'evb-inner';
    if (b.type === 'columns') {
      const row = document.createElement('div'); row.className = 'evb-cols';
      b.cols.forEach(col => {
        const cell = document.createElement('div'); cell.className = 'evb-col';
        this._renderList(col, cell, false);
        row.appendChild(cell);
      });
      inner.appendChild(row);
    } else {
      inner.innerHTML = this._previewBlock(b);
      // inline editing for text/heading
      const editable = inner.querySelector('[data-edit]');
      if (editable) {
        editable.setAttribute('contenteditable', 'true');
        editable.addEventListener('click', e => e.stopPropagation());
        const sync = () => { if (b.type === 'text') b.props.html = editable.innerHTML; else b.props.text = editable.textContent; };
        editable.addEventListener('input', () => { sync(); this._refreshPreview(); });
        editable.addEventListener('blur', () => { sync(); this.commit(false); });
      }
    }
    el.appendChild(inner);
    return el;
  };

  EvEmailBuilder.prototype._previewBlock = function (b) {
    const p = b.props || {};
    switch (b.type) {
      case 'heading': return `<div data-edit style="text-align:${p.align};color:${esc(p.color)};font-size:${p.size}px;font-weight:700;">${esc(p.text)}</div>`;
      case 'text': return `<div data-edit style="text-align:${p.align};color:${esc(p.color)};font-size:${p.size}px;line-height:1.6;">${p.html}</div>`;
      case 'button': return `<div style="text-align:${p.align}"><span style="display:inline-block;background:${esc(p.bg)};color:${esc(p.color)};padding:11px 22px;border-radius:6px;font-weight:600;">${esc(p.text)}</span></div>`;
      case 'image': return p.url ? `<div style="text-align:${p.align}"><img src="${escAttr(p.url)}" alt="${escAttr(p.alt)}" style="max-width:100%;width:${p.width}px;border-radius:4px;"/></div>` : `<div class="evb-ph-img">🖼 Click to set an image URL</div>`;
      case 'qr': return `<div style="text-align:${p.align}">${p.caption ? `<div style="font-size:12px;color:#6f6591;margin-bottom:6px;">${esc(p.caption)}</div>` : ''}<div style="display:inline-block;width:${p.size}px;height:${p.size}px;background:repeating-conic-gradient(#2a2140 0% 25%,#fff 0% 50%) 50%/16px 16px;border-radius:6px;"></div><div style="font-size:10px;color:#9a90b8;margin-top:4px;">QR (cid:qrcode)</div></div>`;
      case 'divider': return `<hr style="border:none;border-top:1px solid ${esc(p.color)};margin:4px 0;"/>`;
      case 'spacer': return `<div style="height:${p.height}px;background:repeating-linear-gradient(90deg,#f0ecf6,#f0ecf6 6px,transparent 6px,transparent 12px);border-radius:3px;"></div>`;
      case 'raw': return `<div style="font-family:monospace;font-size:11px;color:#6f6591;white-space:pre-wrap;">${esc((p.html || '').slice(0, 400))}</div>`;
      default: return '';
    }
  };

  // ── inspector ──────────────────────────────────────────────────────────────
  EvEmailBuilder.prototype._renderInspector = function () {
    const b = this._find(this.selected);
    if (!b) { this.insp.innerHTML = `<h4>Design</h4><p class="evb-none">Select a block to edit its settings. Drag blocks from the left; drag the ⠿ handle to reorder or drop into a column.</p>`; return; }
    const p = b.props || {};
    const seg = (key, opts) => `<div class="evb-seg" data-seg="${key}">${opts.map(o => `<button data-v="${o}" class="${p[key] === o ? 'on' : ''}">${o}</button>`).join('')}</div>`;
    let f = `<h4>${b.type}</h4>`;
    if (b.type === 'columns') { f += `<p class="evb-none">Drag blocks into each column. Columns stack on mobile.</p>`; }
    if (b.type === 'heading') f += `<label>Text</label><input data-k="text" value="${escAttr(p.text)}"/><label>Align</label>${seg('align', ['left', 'center', 'right'])}<label>Size (px)</label><input data-k="size" type="number" value="${p.size}"/><label>Colour</label><input data-k="color" type="color" value="${p.color}"/>`;
    if (b.type === 'text') f += `<label>Align</label>${seg('align', ['left', 'center', 'right'])}<label>Size (px)</label><input data-k="size" type="number" value="${p.size}"/><label>Colour</label><input data-k="color" type="color" value="${p.color}"/><p class="evb-none" style="margin-top:8px">Edit the text directly in the canvas.</p>`;
    if (b.type === 'button') f += `<label>Label</label><input data-k="text" value="${escAttr(p.text)}"/><label>URL</label><input data-k="url" value="${escAttr(p.url)}"/><label>Align</label>${seg('align', ['left', 'center', 'right'])}<label>Background</label><input data-k="bg" type="color" value="${p.bg}"/><label>Text colour</label><input data-k="color" type="color" value="${p.color}"/>`;
    if (b.type === 'image') f += `<label>Image URL</label><input data-k="url" value="${escAttr(p.url)}"/><button class="evb-upl" style="margin-top:6px;width:100%;padding:6px;border:1px solid var(--evb-b);border-radius:6px;background:#fff;cursor:pointer;">Upload image…</button><label>Alt text</label><input data-k="alt" value="${escAttr(p.alt)}"/><label>Link URL (optional)</label><input data-k="href" value="${escAttr(p.href)}"/><label>Width (px)</label><input data-k="width" type="number" value="${p.width}"/><label>Align</label>${seg('align', ['left', 'center', 'right'])}`;
    if (b.type === 'qr') f += `<label>Caption</label><input data-k="caption" value="${escAttr(p.caption)}"/><label>Size (px)</label><input data-k="size" type="number" value="${p.size}"/><label>Align</label>${seg('align', ['left', 'center', 'right'])}<p class="evb-none" style="margin-top:8px">Renders the attendee's ticket QR (cid:qrcode).</p>`;
    if (b.type === 'divider') f += `<label>Colour</label><input data-k="color" type="color" value="${p.color}"/>`;
    if (b.type === 'spacer') f += `<label>Height (px)</label><input data-k="height" type="number" value="${p.height}"/>`;
    if (b.type === 'raw') f += `<label>Raw HTML</label><textarea data-k="html" rows="8">${esc(p.html)}</textarea>`;
    // merge tags helper for text/heading/button/raw
    if (['heading', 'text', 'button', 'raw'].includes(b.type)) {
      f += `<label>Insert merge tag</label><div class="evb-tags">${this.tags.map(t => `<button data-tag="{{${t}}}">${t}</button>`).join('')}</div>`;
    }
    this.insp.innerHTML = f;
    // wire inputs — live-update the canvas/preview on input (without rebuilding
    // the inspector, so the field keeps focus), record history on change.
    this.insp.querySelectorAll('[data-k]').forEach(inp => {
      inp.addEventListener('input', () => {
        const k = inp.dataset.k; let v = inp.value;
        if (inp.type === 'number') v = parseInt(v, 10) || 0;
        b.props[k] = v;
        this._renderCanvas(); this._refreshPreview();
      });
      inp.addEventListener('change', () => this.commit(false));
    });
    this.insp.querySelectorAll('.evb-seg[data-seg]').forEach(seg => {
      const key = seg.dataset.seg;
      seg.querySelectorAll('button').forEach(btn => btn.addEventListener('click', () => { b.props[key] = btn.dataset.v; this.commit(); }));
    });
    this.insp.querySelectorAll('[data-tag]').forEach(btn => btn.addEventListener('click', () => {
      const tag = btn.dataset.tag;
      // A *_url tag on a button is the destination, not the label — that is how
      // an Accept / Decline button gets wired to its invitation URL.
      if (b.type === 'button' && /_url\}\}$/.test(tag)) b.props.url = tag;
      else if (b.type === 'text') b.props.html = (b.props.html || '') + ' ' + tag;
      else if (b.type === 'raw') b.props.html = (b.props.html || '') + tag;
      else b.props.text = (b.props.text || '') + ' ' + tag;
      this.commit();
    }));
    const upl = this.insp.querySelector('.evb-upl');
    if (upl && this.onUpload) upl.addEventListener('click', async () => {
      try { const url = await this.onUpload(); if (url) { b.props.url = url; this.commit(); } } catch (e) {}
    });
  };

  EvEmailBuilder.prototype._find = function (id) {
    let found = null;
    const walk = (arr) => arr.forEach(b => { if (b.id === id) found = b; if (b.type === 'columns') b.cols.forEach(walk); });
    walk(this.blocks); return found;
  };

  EvEmailBuilder.prototype.getHtml = function () { return serialize(this.blocks); };
  EvEmailBuilder.prototype.setUploadHandler = function (fn) { this.onUpload = fn; };

  // ── serialization to email-safe table HTML ─────────────────────────────────
  function blockHtml(b) {
    const p = b.props || {};
    if (b.type === 'columns') {
      const n = b.cols.length;
      const w = Math.floor(100 / n);
      const cells = b.cols.map(col => `<td valign="top" width="${w}%" style="padding:0 6px;">${col.map(blockHtml).join('')}</td>`).join('');
      return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;"><tr>${cells}</tr></table>`;
    }
    const pad = 'padding:6px 0;';
    switch (b.type) {
      case 'heading': {
        const tag = ['h1', 'h2', 'h3'].includes(p.level) ? p.level : 'h2';
        return `<${tag} style="margin:0;${pad}text-align:${p.align};color:${esc(p.color)};font-size:${p.size}px;font-weight:700;line-height:1.3;">${esc(p.text)}</${tag}>`;
      }
      case 'text':
        return `<div style="${pad}text-align:${p.align};color:${esc(p.color)};font-size:${p.size}px;line-height:1.6;">${p.html}</div>`;
      case 'button':
        return `<table role="presentation" cellpadding="0" cellspacing="0" style="${pad}${p.align === 'center' ? 'margin:6px auto;' : p.align === 'right' ? 'margin:6px 0 6px auto;' : 'margin:6px 0;'}"><tr><td align="center" bgcolor="${esc(p.bg)}" style="border-radius:6px;"><a href="${escAttr(p.url)}" target="_blank" style="display:inline-block;padding:12px 24px;color:${esc(p.color)};text-decoration:none;font-weight:600;font-size:15px;border-radius:6px;">${esc(p.text)}</a></td></tr></table>`;
      case 'image': {
        const img = `<img src="${escAttr(p.url)}" alt="${escAttr(p.alt)}" width="${p.width}" style="display:block;max-width:100%;width:${p.width}px;height:auto;border:0;border-radius:4px;${p.align === 'center' ? 'margin:0 auto;' : p.align === 'right' ? 'margin:0 0 0 auto;' : ''}"/>`;
        const wrapped = p.href ? `<a href="${escAttr(p.href)}" target="_blank">${img}</a>` : img;
        return p.url ? `<div style="${pad}text-align:${p.align};">${wrapped}</div>` : '';
      }
      case 'qr':
        return `<div style="${pad}text-align:${p.align};">${p.caption ? `<div style="font-size:12px;color:#6f6591;margin-bottom:6px;text-transform:uppercase;letter-spacing:.04em;font-weight:600;">${esc(p.caption)}</div>` : ''}<img src="cid:qrcode" alt="Your ticket QR" width="${p.size}" height="${p.size}" style="display:block;${p.align === 'center' ? 'margin:0 auto;' : p.align === 'right' ? 'margin:0 0 0 auto;' : ''}border-radius:6px;"/></div>`;
      case 'divider':
        return `<div style="${pad}"><hr style="border:none;border-top:1px solid ${esc(p.color)};margin:0;"/></div>`;
      case 'spacer':
        return `<div style="height:${p.height}px;line-height:${p.height}px;font-size:1px;">&nbsp;</div>`;
      case 'raw':
        return p.html || '';
      default: return '';
    }
  }

  function serialize(blocks) {
    const inner = blocks.map(blockHtml).join('\n');
    const model = '<!--evb:' + b64encode(JSON.stringify(blocks)) + '-->';
    return `${model}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f7f6f9;padding:24px 12px;border-collapse:collapse;">
  <tr><td align="center">
    <table role="presentation" width="600" cellpadding="0" cellspacing="0" style="background:#ffffff;border-radius:8px;max-width:600px;width:100%;border-collapse:collapse;">
      <tr><td style="padding:28px 32px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
${inner}
      </td></tr>
    </table>
  </td></tr>
</table>`;
  }

  function deserialize(html) {
    if (!html || !html.trim()) return [];
    const m = String(html).match(/<!--evb:([A-Za-z0-9+/=]+)-->/);
    if (m) {
      try { const arr = JSON.parse(b64decode(m[1])); if (Array.isArray(arr)) { arr.forEach(reid); return arr; } } catch (e) {}
    }
    // legacy/raw template → single raw block so it still opens & sends
    return [{ id: uid(), type: 'raw', props: { html: String(html) } }];
  }

  function reid(b) { b.id = uid(); if (b.type === 'columns' && b.cols) b.cols.forEach(c => c.forEach(reid)); }

  // Renders a realistic preview: fills merge tags with sample data and swaps the
  // cid:qrcode reference (and any {{qr_image}}) for a placeholder QR, since the
  // real inline attachment only exists at send time.
  const SAMPLE = {
    first_name: 'Alex', full_name: 'Alex Rivera', email: 'alex@example.com',
    ticket_type: 'General Admission', event_title: 'Your Event 2026',
    event_date: 'Saturday, September 1, 2026', event_venue: 'The Grand Hall, Cairo',
    qr_code: 'EVC-2F9A-77C3',
    agenda_link: 'https://your-event.evenclo.com/agenda?t=EVC-2F9A-77C3',
    share_link: 'https://your-event.evenclo.com/share?t=EVC-2F9A-77C3',
    accept_url: '#accept', decline_url: '#decline',
  };
  function qrPlaceholder() {
    let cells = '';
    for (let y = 0; y < 9; y++) for (let x = 0; x < 9; x++) {
      const finder = (x < 3 && y < 3) || (x > 5 && y < 3) || (x < 3 && y > 5);
      if (finder ? (x === 0 || x === 8 || y === 0 || y === 8 || (x >= 3 && x <= 5) || (y >= 3 && y <= 5)) ? false : ((x + y) % 8 === 0) : ((x * 7 + y * 3) % 3 === 0)) {
        cells += `<rect x="${x * 22 + 3}" y="${y * 22 + 3}" width="20" height="20"/>`;
      }
    }
    const finders = [[0, 0], [6, 0], [0, 6]].map(([fx, fy]) =>
      `<rect x="${fx * 22 + 3}" y="${fy * 22 + 3}" width="64" height="64" fill="none" stroke="#111" stroke-width="8"/><rect x="${fx * 22 + 23}" y="${fy * 22 + 23}" width="24" height="24"/>`).join('');
    const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='200' height='200'><rect width='200' height='200' fill='#fff'/><g fill='#111'>${cells}${finders}</g></svg>`;
    return 'data:image/svg+xml;utf8,' + encodeURIComponent(svg);
  }
  function sampleHtml(html) {
    const qr = qrPlaceholder();
    let out = String(html || '')
      .replace(/<!--evb:[\s\S]*?-->/g, '')
      .replace(/\{\{\s*qr_image\s*\}\}/gi, `<img src="${qr}" width="200" height="200" alt="QR" style="display:block;margin:0 auto;"/>`)
      .replace(/src=["']cid:qrcode["']/gi, `src="${qr}"`);
    for (const k in SAMPLE) out = out.replace(new RegExp('\\{\\{\\s*' + k + '\\s*\\}\\}', 'gi'), SAMPLE[k]);
    return `<!DOCTYPE html><html><body style="margin:0;background:#f7f6f9;">${out}</body></html>`;
  }

  // base64 that survives unicode
  function b64encode(str) { return btoa(unescape(encodeURIComponent(str))); }
  function b64decode(str) { return decodeURIComponent(escape(atob(str))); }

  global.EvEmailBuilder = {
    mount(container, initialHtml, tags) { return new EvEmailBuilder(container, initialHtml, tags); },
    serialize, deserialize, sampleHtml,
  };
})(typeof window !== 'undefined' ? window : this);
