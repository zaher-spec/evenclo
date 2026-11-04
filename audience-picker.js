// audience-picker.js
// The one audience picker every send screen uses (surveys, offers, WhatsApp)
// and the rule editor on segments.html. Browser-only, no imports. It builds the
// audience object audience.js understands and shows, live, how many it reaches
// (POST /dashboard/api/events/:id/audience/preview).
//
//   const p = AudiencePicker.mount(el, { eventId, modes, value, onChange });
//   p.get()   -> audience object, or null when the chosen mode is incomplete
//
// modes: any of 'all', 'segments', 'answers', 'people', 'import'. A segment's
// rules use just ['answers'] (plus statuses/types, which come with it).
(function () {
  'use strict';
  var API = '/dashboard/api';
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  function api(p, body) {
    var o = { credentials: 'include', headers: {} };
    if (body) { o.method = 'POST'; o.headers['Content-Type'] = 'application/json'; o.body = JSON.stringify(body); }
    return fetch(API + p, o).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (!r.ok) throw new Error((d && d.error) || ('Request failed (' + r.status + ')'));
        return d;
      });
    });
  }
  var LABEL = { all: 'Everyone', segments: 'Segments', answers: 'By their answers', people: 'Pick people', import: 'Import a list' };
  var CSS = '.ap{border:1px solid var(--border);border-radius:12px;padding:12px;background:var(--surface)}'
    + '.ap-tabs{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:12px}'
    + '.ap-tab{border:1px solid var(--border);background:var(--surface);color:var(--text);border-radius:99px;padding:6px 12px;font:600 12.5px inherit;cursor:pointer}'
    + '.ap-tab[aria-pressed=true]{background:var(--brand,#624185);border-color:var(--brand,#624185);color:#fff}'
    + '.ap-row{display:flex;flex-wrap:wrap;gap:8px;align-items:flex-start;margin-bottom:10px;padding-bottom:10px;border-bottom:1px dashed var(--border)}'
    + '.ap-row select{min-width:220px;max-width:100%}'
    + '.ap-vals{display:flex;flex-wrap:wrap;gap:6px 12px;flex:1;min-width:200px}'
    + '.ap-vals label,.ap-list label{display:flex;gap:6px;align-items:center;font-size:13px}'
    + '.ap-list{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:6px}'
    + '.ap-chip{display:inline-flex;gap:6px;align-items:center;border:1px solid var(--border);border-radius:99px;padding:4px 10px;font-size:12.5px;margin:0 6px 6px 0}'
    + '.ap-chip button{border:0;background:none;color:inherit;cursor:pointer;font-size:14px;line-height:1}'
    + '.ap-sugg{border:1px solid var(--border);border-radius:9px;margin-top:4px;max-height:200px;overflow:auto}'
    + '.ap-sugg button{display:block;width:100%;text-align:start;border:0;background:none;padding:7px 10px;font:13px inherit;color:var(--text);cursor:pointer}'
    + '.ap-sugg button:hover{background:var(--tint,rgba(0,0,0,.04))}'
    + '.ap-count{margin-top:10px;font-size:13px;color:var(--text-muted)}.ap-count b{color:var(--text)}'
    + '.ap textarea{width:100%;min-height:90px}.ap-and{font-size:11px;font-weight:700;letter-spacing:.05em;text-transform:uppercase;color:var(--text-muted);margin:2px 0 8px}';

  function mount(el, opts) {
    opts = opts || {};
    if (!document.getElementById('ap-css')) {
      var st = document.createElement('style'); st.id = 'ap-css'; st.textContent = CSS; document.head.appendChild(st);
    }
    var modes = opts.modes || ['all', 'segments', 'answers', 'people', 'import'];
    var v = opts.value || {};
    var state = {
      mode: v.segment_ids ? 'segments' : (v.answers || v.survey_answers) ? 'answers' : v.registrant_ids ? 'people' : modes[0],
      segment_ids: (v.segment_ids || []).slice(),
      conds: [].concat((v.answers || []).map(function (a) { return { k: 'f:' + a.field_id, values: a.values.slice() }; }),
        (v.survey_answers || []).map(function (a) { return { k: 'q:' + a.question_id, values: a.values.slice() }; })),
      people: (v.registrant_ids || []).map(function (id) { return { id: id, name: id.slice(0, 8) + '…' }; }),
      imported: null,
    };
    if (state.mode === 'answers' && modes.indexOf('answers') < 0) state.mode = modes[0];
    var CAT = { fields: [], questions: [] }, SEGS = [], timer = null, seq = 0;

    el.innerHTML = '<div class="ap">' + (modes.length > 1 ? '<div class="ap-tabs" role="group" aria-label="Who gets it"></div>' : '')
      + '<div class="ap-body"></div><div class="ap-count" aria-live="polite"></div></div>';
    var tabs = el.querySelector('.ap-tabs'), body = el.querySelector('.ap-body'), countEl = el.querySelector('.ap-count');

    function keyOptions() {
      var f = CAT.fields.map(function (x) { return '<option value="f:' + esc(x.id) + '">' + esc(x.label) + '</option>'; }).join('');
      var bySurvey = {};
      CAT.questions.forEach(function (q) { (bySurvey[q.survey_title] = bySurvey[q.survey_title] || []).push(q); });
      var s = Object.keys(bySurvey).map(function (t) {
        return '<optgroup label="Survey: ' + esc(t) + '">' + bySurvey[t].map(function (q) { return '<option value="q:' + esc(q.id) + '">' + esc(q.label) + '</option>'; }).join('') + '</optgroup>';
      }).join('');
      return '<option value="">Choose a question…</option>' + (f ? '<optgroup label="Registration form">' + f + '</optgroup>' : '') + s;
    }
    function valuesOf(k) {
      var id = k.slice(2), list = k[0] === 'f' ? CAT.fields : CAT.questions;
      var x = list.filter(function (y) { return y.id === id; })[0];
      return x ? x.values : [];
    }
    function render() {
      if (tabs) tabs.innerHTML = modes.map(function (m) {
        return '<button type="button" class="ap-tab" data-m="' + m + '" aria-pressed="' + (state.mode === m) + '">' + LABEL[m] + '</button>';
      }).join('');
      var m = state.mode, h = '';
      if (m === 'all') h = '<p class="sub">Everyone registered for this event.</p>';
      if (m === 'segments') h = SEGS.length
        ? '<div class="ap-list">' + SEGS.map(function (s) {
            return '<label><input type="checkbox" data-seg="' + esc(s.id) + '"' + (state.segment_ids.indexOf(s.id) >= 0 ? ' checked' : '') + '> '
              + esc(s.path) + ' <span class="sub">(' + s.count + ')</span></label>';
          }).join('') + '</div><p class="sub" style="margin-top:8px">Anyone in any ticked segment.</p>'
        : '<p class="sub">No segments yet. Make them on the <a href="/segments.html?event=' + esc(opts.eventId) + '">Segments</a> page.</p>';
      if (m === 'answers') {
        h = state.conds.map(function (c, i) {
          var vals = c.k ? valuesOf(c.k) : [];
          return (i ? '<div class="ap-and">and</div>' : '') + '<div class="ap-row" data-i="' + i + '"><select data-k>' + keyOptions() + '</select>'
            + '<div class="ap-vals">' + vals.map(function (val) {
              return '<label><input type="checkbox" data-v="' + esc(val) + '"' + (c.values.indexOf(val) >= 0 ? ' checked' : '') + '> ' + esc(val === 'true' ? 'Yes' : val === 'false' ? 'No' : val) + '</label>';
            }).join('') + (c.k && !vals.length ? '<span class="sub">This question has no options to pick from.</span>' : '') + '</div>'
            + '<button type="button" class="btn ghost" data-rm>Remove</button></div>';
        }).join('') + '<button type="button" class="btn ghost" data-add>+ Add a condition</button>'
          + '<p class="sub" style="margin-top:8px">Ticking several answers to one question means any of them. Anonymous surveys are not listed.</p>';
      }
      if (m === 'people') h = '<div data-chips>' + state.people.map(function (p) {
          return '<span class="ap-chip">' + esc(p.name) + '<button type="button" data-unpick="' + esc(p.id) + '" aria-label="Remove ' + esc(p.name) + '">×</button></span>';
        }).join('') + '</div><input type="search" data-q placeholder="Search by name or email" style="width:100%"><div class="ap-sugg" data-sugg hidden></div>';
      if (m === 'import') h = '<textarea data-paste placeholder="Paste emails or phone numbers, or a whole CSV. Anything that is not an email or a phone number is ignored."></textarea>'
        + '<div class="row" style="margin-top:8px"><button type="button" class="btn ghost" data-match>Match to attendees</button><span class="sub" data-impmsg></span></div>';
      body.innerHTML = h;
      body.querySelectorAll('[data-k]').forEach(function (s, i) { s.value = state.conds[i].k || ''; });
      if (m === 'import' && state.imported) showImport();
      changed();
    }
    function showImport() {
      var d = state.imported, msg = body.querySelector('[data-impmsg]');
      if (msg) msg.textContent = d.matched + ' matched' + (d.unmatched_count ? ', ' + d.unmatched_count + ' not found: ' + d.unmatched.slice(0, 5).join(', ') + (d.unmatched_count > 5 ? '…' : '') : '');
    }
    function get() {
      var m = state.mode;
      if (m === 'all') return {};
      if (m === 'segments') return state.segment_ids.length ? { segment_ids: state.segment_ids.slice() } : null;
      if (m === 'answers') {
        var a = [], s = [];
        state.conds.forEach(function (c) {
          if (!c.k || !c.values.length) return;
          (c.k[0] === 'f' ? a : s).push(c.k[0] === 'f' ? { field_id: c.k.slice(2), values: c.values } : { question_id: c.k.slice(2), values: c.values });
        });
        if (!a.length && !s.length) return null;
        var out = {}; if (a.length) out.answers = a; if (s.length) out.survey_answers = s; return out;
      }
      if (m === 'people') return state.people.length ? { registrant_ids: state.people.map(function (p) { return p.id; }) } : null;
      if (m === 'import') return state.imported && state.imported.registrant_ids.length ? { registrant_ids: state.imported.registrant_ids } : null;
      return null;
    }
    function changed() {
      clearTimeout(timer);
      var aud = get();
      if (opts.onChange) opts.onChange(aud);
      if (opts.noCount) return;
      if (!aud) { countEl.textContent = opts.emptyText || 'Choose who should get it.'; return; }
      countEl.textContent = 'Counting…';
      var mine = ++seq;
      timer = setTimeout(function () {
        api('/events/' + opts.eventId + '/audience/preview', { audience: Object.assign({}, opts.base || {}, aud) }).then(function (d) {
          if (mine !== seq) return;
          countEl.innerHTML = '<b>' + d.count.toLocaleString() + '</b> ' + (d.count === 1 ? 'person' : 'people')
            + (d.sample.length ? ', including ' + d.sample.slice(0, 3).map(function (x) { return esc(x.full_name); }).join(', ') : '');
        }).catch(function (e) { if (mine === seq) countEl.textContent = e.message; });
      }, 300);
    }

    el.addEventListener('click', function (e) {
      var t = e.target;
      if (t.dataset.m) { state.mode = t.dataset.m; render(); return; }
      if (t.hasAttribute('data-add')) { state.conds.push({ k: '', values: [] }); render(); return; }
      if (t.hasAttribute('data-rm')) { state.conds.splice(+t.closest('[data-i]').dataset.i, 1); render(); return; }
      if (t.dataset.unpick) { state.people = state.people.filter(function (p) { return p.id !== t.dataset.unpick; }); render(); return; }
      if (t.dataset.pick) {
        if (!state.people.some(function (p) { return p.id === t.dataset.pick; })) state.people.push({ id: t.dataset.pick, name: t.dataset.name });
        render(); var q = body.querySelector('[data-q]'); if (q) q.focus(); return;
      }
      if (t.hasAttribute('data-match')) {
        var text = body.querySelector('[data-paste]').value;
        t.disabled = true;
        api('/events/' + opts.eventId + '/audience/import', { text: text }).then(function (d) { state.imported = d; showImport(); changed(); })
          .catch(function (er) { body.querySelector('[data-impmsg]').textContent = er.message; })
          .then(function () { t.disabled = false; });
      }
    });
    el.addEventListener('change', function (e) {
      var t = e.target;
      if (t.dataset.seg !== undefined) {
        state.segment_ids = Array.prototype.map.call(body.querySelectorAll('[data-seg]:checked'), function (c) { return c.dataset.seg; });
        changed(); return;
      }
      if (t.hasAttribute('data-k')) { var c = state.conds[+t.closest('[data-i]').dataset.i]; c.k = t.value; c.values = []; render(); return; }
      if (t.dataset.v !== undefined) {
        var row = t.closest('[data-i]'), cc = state.conds[+row.dataset.i];
        cc.values = Array.prototype.map.call(row.querySelectorAll('[data-v]:checked'), function (x) { return x.dataset.v; });
        changed();
      }
    });
    var qTimer = null;
    el.addEventListener('input', function (e) {
      var t = e.target;
      if (!t.hasAttribute('data-q')) return;
      clearTimeout(qTimer);
      var box = body.querySelector('[data-sugg]');
      if (t.value.trim().length < 2) { box.hidden = true; return; }
      qTimer = setTimeout(function () {
        api('/events/' + opts.eventId + '/registrants2?per_page=10&q=' + encodeURIComponent(t.value.trim())).then(function (d) {
          box.hidden = !d.rows.length;
          box.innerHTML = d.rows.map(function (r) {
            return '<button type="button" data-pick="' + esc(r.id) + '" data-name="' + esc(r.full_name) + '">' + esc(r.full_name) + ' <span class="sub">' + esc(r.email) + '</span></button>';
          }).join('');
        }).catch(function () { box.hidden = true; });
      }, 250);
    });

    var loads = [];
    if (modes.indexOf('answers') >= 0) loads.push(api('/events/' + opts.eventId + '/audience/fields').then(function (d) { CAT = d; }));
    if (modes.indexOf('segments') >= 0) loads.push(api('/events/' + opts.eventId + '/segments').then(function (d) {
      var byId = {}; d.segments.forEach(function (s) { byId[s.id] = s; });
      SEGS = d.segments.map(function (s) {
        var path = [s.name], p = s.parent_id;
        while (p && byId[p] && path.length < 6) { path.unshift(byId[p].name); p = byId[p].parent_id; }
        return { id: s.id, path: path.join(' › '), count: s.count };
      });
    }));
    Promise.all(loads).catch(function () {}).then(render);
    render();
    return { get: get, refresh: changed };
  }
  window.AudiencePicker = { mount: mount };
})();
