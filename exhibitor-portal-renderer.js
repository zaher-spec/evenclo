// exhibitor-portal-renderer.js
// The vendor's portal shell. Data is fetched client-side from /api/exhibitor/me
// so the page itself carries no exhibitor data — a cached HTML page can't leak
// another company's booth.

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function css(event) {
  const primary = event.primary_color || '#6c47ff';
  const accent  = event.accent_color  || '#ffa345';
  const bg      = event.bg_color      || '#0f0a1a';
  const surface = event.surface_color || '#1a1030';
  const text    = event.text_color    || '#ffffff';
  const font    = event.font_family   || 'Inter';
  return `
:root { --p:${primary}; --a:${accent}; --bg:${bg}; --s:${surface}; --t:${text};
  --muted:color-mix(in srgb,${text} 62%,transparent); --dim:color-mix(in srgb,${text} 40%,transparent);
  --line:color-mix(in srgb,${text} 14%,transparent); }
* { box-sizing:border-box; margin:0; padding:0; }
body { background:var(--bg); color:var(--t); font-family:'${font}',sans-serif; line-height:1.55; -webkit-font-smoothing:antialiased; }
.w { max-width:820px; margin:0 auto; padding:34px 18px 80px; }
.top { display:flex; align-items:center; gap:12px; margin-bottom:28px; }
.top img { max-height:38px; }
.top h1 { font-size:19px; font-weight:800; flex:1; }
.co { font-size:12.5px; color:var(--muted); }
button { font:inherit; cursor:pointer; }
.btn { background:var(--p); color:#fff; border:none; border-radius:9px; padding:10px 16px; font-size:13px; font-weight:700; }
.btn:hover { filter:brightness(1.1); }
.btn:disabled { opacity:.5; cursor:default; }
.ghost { background:none; border:1px solid var(--line); color:var(--t); border-radius:9px; padding:8px 14px; font-size:12.5px; font-weight:600; }
.card { background:var(--s); border:1px solid var(--line); border-radius:15px; padding:20px; margin-bottom:16px; }
.card h2 { font-size:15px; font-weight:800; margin-bottom:3px; }
.card .sub { font-size:12.5px; color:var(--muted); margin-bottom:14px; }
.pk { display:flex; gap:14px; align-items:flex-start; padding:13px 0; border-bottom:1px solid var(--line); }
.pk:last-child { border-bottom:none; }
.pk-main { flex:1; min-width:0; }
.pk-name { font-weight:700; font-size:14.5px; }
.pk-meta { font-size:12px; color:var(--muted); margin-top:3px; }
.chip { display:inline-block; font-size:10px; font-weight:800; text-transform:uppercase; letter-spacing:.05em; padding:2px 8px; border-radius:20px; }
.chip-ok { background:color-mix(in srgb,#2e7d5b 40%,transparent); color:#8fe3ba; }
.chip-wait { background:color-mix(in srgb,var(--a) 26%,transparent); color:var(--a); }
.chip-due { background:color-mix(in srgb,#d6335a 28%,transparent); color:#ffb3c1; }
.chip-dim { background:color-mix(in srgb,var(--t) 12%,transparent); color:var(--dim); }
.task { display:flex; gap:12px; align-items:center; padding:13px 0; border-bottom:1px solid var(--line); }
.task:last-child { border-bottom:none; }
.task-main { flex:1; min-width:0; }
.task-name { font-weight:700; font-size:14px; }
.task-spec { font-size:11.5px; color:var(--dim); margin-top:3px; line-height:1.5; }
.task-due { font-size:11.5px; color:var(--muted); margin-top:3px; }
.task-due.late { color:#ff8fa3; font-weight:700; }
.empty { color:var(--dim); font-size:13px; text-align:center; padding:22px; }
label { display:block; font-size:11.5px; font-weight:700; color:var(--muted); margin:12px 0 4px; }
input[type=text],input[type=email],input[type=file],input[type=date],input[type=number],textarea {
  width:100%; background:var(--bg); border:1px solid var(--line); color:var(--t); border-radius:8px; padding:10px 11px; font:inherit; font-size:13.5px; }
input:focus,textarea:focus { outline:none; border-color:var(--p); }
.row { display:flex; gap:10px; flex-wrap:wrap; } .row>div { flex:1; min-width:130px; }
.bar { height:6px; background:color-mix(in srgb,var(--t) 12%,transparent); border-radius:4px; overflow:hidden; margin:8px 0 4px; }
.bar i { display:block; height:100%; background:var(--p); }
.modal-bg { position:fixed; inset:0; background:rgba(0,0,0,.72); display:none; align-items:flex-start; justify-content:center; padding:30px 16px; overflow-y:auto; z-index:50; }
.modal-bg.on { display:flex; }
.modal { background:var(--s); border:1px solid var(--line); border-radius:15px; padding:22px; width:100%; max-width:500px; }
.modal h3 { font-size:17px; font-weight:800; margin-bottom:4px; }
.err { background:color-mix(in srgb,#ff4d6d 18%,transparent); border:1px solid color-mix(in srgb,#ff4d6d 40%,transparent); color:#ffd0d8; border-radius:8px; padding:9px 11px; font-size:12.5px; margin-top:12px; display:none; }
.note { font-size:11.5px; color:var(--dim); margin-top:9px; line-height:1.55; }
.gate { max-width:420px; margin:14vh auto; text-align:center; padding:0 20px; }
.gate h1 { font-size:22px; font-weight:800; margin-bottom:10px; }
.gate p { color:var(--muted); font-size:14px; line-height:1.6; }
`;
}

export function renderExhibitorGateHtml({ event, error }) {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Exhibitor portal — ${esc(event.title || '')}</title>
<link href="https://fonts.googleapis.com/css2?family=${encodeURIComponent(event.font_family || 'Inter')}:wght@400;600;700;800&display=swap" rel="stylesheet" />
<style>${css(event)}</style></head><body>
<div class="gate">
  ${event.logo_url ? `<img src="${esc(event.logo_url)}" alt="" style="max-height:44px;margin-bottom:18px;" />` : ''}
  <h1>${error ? 'This link didn\'t work' : 'Exhibitor portal'}</h1>
  <p>${error ? esc(error) : 'Open the personal link the organizer emailed you to sign in. There is no password.'}</p>
</div></body></html>`;
}

export function renderExhibitorPortalHtml({ event }) {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Exhibitor portal — ${esc(event.title || '')}</title>
<link href="https://fonts.googleapis.com/css2?family=${encodeURIComponent(event.font_family || 'Inter')}:wght@400;600;700;800&display=swap" rel="stylesheet" />
<style>${css(event)}</style></head><body>
<div class="w">
  <div class="top">
    ${event.logo_url ? `<img src="${esc(event.logo_url)}" alt="" />` : ''}
    <h1>Exhibitor portal</h1>
    <span class="co" id="co"></span>
    <button class="ghost" id="out">Sign out</button>
  </div>
  <div id="app"><div class="empty">Loading…</div></div>
</div>
<div class="modal-bg" id="mb"><div class="modal" id="m"></div></div>
<script>
(function(){
  var D = null;
  function qs(s,r){ return (r||document).querySelector(s); }
  function esc(s){ return String(s==null?'':s).replace(/[&<>"]/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c];}); }
  function money(n){ return Number(n||0).toLocaleString(); }
  var mb = qs('#mb'), m = qs('#m');
  function open(h){ m.innerHTML = h; mb.classList.add('on'); }
  function close(){ mb.classList.remove('on'); }
  mb.addEventListener('click', function(e){ if (e.target === mb) close(); });
  qs('#out').addEventListener('click', function(){
    fetch('/exhibitor/logout',{method:'POST',credentials:'include'}).then(function(){ location.href='/exhibitor'; });
  });

  function daysLeft(d){ return Math.ceil((new Date(d) - new Date()) / 86400000); }

  function taskChip(t){
    if (t.status === 'approved') return '<span class="chip chip-ok">approved</span>';
    if (t.status === 'submitted') return '<span class="chip chip-wait">in review</span>';
    if (t.status === 'rejected') return '<span class="chip chip-due">needs changes</span>';
    if (!t.required) return '<span class="chip chip-dim">optional</span>';
    return '<span class="chip chip-due">to do</span>';
  }

  function render(){
    var d = D;
    qs('#co').textContent = d.exhibitor.company_name;
    var h = '';

    h += '<div class="card"><h2>What you have</h2><p class="sub">Your booking for ' + esc(d.event.title) + '</p>';
    h += d.packages.length ? d.packages.map(function(p){
      var meta = [];
      if (p.booth_code) meta.push('Booth <b>' + esc(p.booth_code) + '</b>' + (p.hall_name ? ' · ' + esc(p.hall_name) : ''));
      meta.push(p.acquisition === 'paid' ? esc(p.currency||'') + ' ' + money(p.charged_price) : esc(p.acquisition));
      var chip = p.status === 'confirmed' ? '<span class="chip chip-ok">confirmed</span>'
               : p.status === 'awaiting_payment' ? '<span class="chip chip-wait">awaiting payment</span>'
               : '<span class="chip chip-dim">' + esc(p.status) + '</span>';
      var pay = '';
      if (p.status !== 'confirmed' && p.order_status === 'pending' && p.provider === 'manual_transfer') {
        pay = '<div style="margin-top:9px"><button class="ghost" data-proof="' + esc(p.id) + '">Send transfer receipt</button></div>';
      }
      return '<div class="pk"><div class="pk-main"><div class="pk-name">' + esc(p.name) + ' ' + chip + '</div>' +
             '<div class="pk-meta">' + meta.join(' · ') + '</div>' + pay + '</div></div>';
    }).join('') : '<div class="empty">Nothing yet.</div>';
    h += '</div>';

    // The door to lead capture. Without this the scanner is unreachable from the
    // portal — an exhibitor would have to be told the URL out of band.
    h += '<div class="card"><h2>Capture leads</h2>' +
         '<p class="sub">Scan attendee badges at your booth — rate each lead, add notes and answer the qualifying questions. Works on your phone, even offline.</p>' +
         '<a class="btn" href="/lead-capture.html" style="display:inline-block;text-decoration:none">Open lead capture →</a></div>';

    // What attendees see when they tap this stand on the floor plan. Edited
    // here, live immediately — the organizer can override it if it's off-brand.
    var x = d.exhibitor;
    h += '<div class="card"><h2>Your stand listing</h2>' +
         '<p class="sub">Shown to attendees when they tap your booth on the floor plan.</p>' +
         '<div class="task"><div class="task-main">' +
           (x.logo_url ? '<img src="' + esc(x.logo_url) + '" style="max-width:96px;max-height:56px;object-fit:contain;display:block;margin-bottom:8px" />' : '') +
           '<div class="task-spec">' + (x.description ? esc(x.description) : 'No description yet.') + '</div>' +
           '<div class="task-spec">' + (x.links.length ? x.links.length + ' link(s)' : 'No links') + ' · ' +
             (x.handouts.length ? x.handouts.length + ' handout(s)' : 'No handouts') + '</div>' +
         '</div><button class="ghost" id="editprofile">Edit</button></div></div>';

    var confirmed = d.packages.some(function(p){ return p.status === 'confirmed'; });
    if (confirmed) {
      h += '<div class="card"><h2>What we need from you</h2><p class="sub">Deadlines are set by the organizer.</p>';
      h += d.tasks.length ? d.tasks.map(function(t){
        var due = '';
        if (t.due_at) {
          var n = daysLeft(t.due_at);
          due = '<div class="task-due' + (n < 0 ? ' late' : '') + '">' + (n < 0 ? 'Overdue by ' + Math.abs(n) + ' days' : 'Due in ' + n + ' days') + '</div>';
        }
        var last = t.submissions && t.submissions[0];
        var note = last && last.status === 'rejected' && last.reviewer_note
          ? '<div class="task-due late">' + esc(last.reviewer_note) + '</div>' : '';
        return '<div class="task"><div class="task-main"><div class="task-name">' + esc(t.label) + ' ' + taskChip(t) + '</div>' +
               (t.spec_summary ? '<div class="task-spec">' + esc(t.spec_summary) + '</div>' : '') + due + note +
               '</div><button class="ghost" data-task="' + esc(t.requirement_key) + '">' +
               (t.status === 'pending' ? 'Upload' : 'Replace') + '</button></div>';
      }).join('') : '<div class="empty">Nothing outstanding.</div>';
      h += '</div>';

      var b = d.badges;
      h += '<div class="card"><h2>Stand staff</h2><p class="sub">' + b.used + ' of ' + b.allowance + ' badges used</p>' +
           '<div class="bar"><i style="width:' + (b.allowance ? Math.min(100, b.used/b.allowance*100) : 0) + '%"></i></div>' +
           (b.staff.length ? b.staff.map(function(s){
             return '<div class="task"><div class="task-main"><div class="task-name">' + esc(s.full_name) +
                    (s.photo_url ? '' : ' <span class="note" style="font-weight:400">(no photo)</span>') + '</div>' +
                    '<div class="task-spec">' + esc(s.email) + '</div></div>' +
                    '<button class="ghost" data-editstaff="' + esc(s.id) + '">Edit</button>' +
                    '<button class="ghost" data-rmstaff="' + esc(s.id) + '">Remove</button></div>';
           }).join('') : '<div class="empty">No staff added yet.</div>') +
           (b.used < b.allowance ? '<button class="btn" id="addstaff" style="margin-top:12px">Add staff member</button>'
                                 : '<p class="note">You\\'ve used all your badges. Ask the organizer if you need more.</p>') +
           '</div>';
    }
    qs('#app').innerHTML = h;
  }

  function load(){
    return fetch('/api/exhibitor/me',{credentials:'include'})
      .then(function(r){ if (r.status === 401) { location.href = '/exhibitor'; throw new Error('signed out'); } return r.json(); })
      .then(function(d){ D = d; render(); });
  }

  document.addEventListener('click', function(e){
    var t = e.target;
    if (t.dataset && t.dataset.task) return taskModal(t.dataset.task);
    if (t.dataset && t.dataset.proof) return proofModal(t.dataset.proof);
    if (t.dataset && t.dataset.rmstaff) {
      if (!confirm('Remove this staff member?')) return;
      fetch('/api/exhibitor/staff/' + t.dataset.rmstaff, { method:'DELETE', credentials:'include' }).then(load);
      return;
    }
    if (t.dataset && t.dataset.editstaff) return editStaffModal(t.dataset.editstaff);
    if (t.id === 'addstaff') return staffModal();
    if (t.id === 'editprofile') return profileModal();
    if (t.hasAttribute && t.hasAttribute('data-close')) close();
  });

  function taskModal(key){
    var t = D.tasks.filter(function(x){ return x.requirement_key === key; })[0];
    if (!t) return;
    var isFile = ['graphic_print','graphic_digital','video','logo','document'].indexOf(t.kind) >= 0;
    open('<h3>' + esc(t.label) + '</h3>' +
      (t.spec_summary ? '<p class="sub">' + esc(t.spec_summary) + '</p>' : '') +
      (t.helper_text ? '<p class="note">' + esc(t.helper_text) + '</p>' : '') +
      (t.kind === 'graphic_print'
        ? '<p class="note" style="margin-bottom:10px"><a href="/api/exhibitor/tasks/' + encodeURIComponent(key) + '/template.pdf" target="_blank" rel="noopener" style="color:var(--p);font-weight:700">Download the template</a> — it has the trim, bleed and safe zone already marked. Design into it and your artwork will be the right size.</p>'
        : '') +
      (isFile
        ? '<label>File</label><input type="file" id="f" />' +
          '<p class="note">Large print files can take a while. Don\\'t close this tab until it finishes.</p>'
        : '<label>Your answer</label><textarea id="v" rows="4"></textarea>') +
      '<div class="err" id="e"></div>' +
      '<div style="display:flex;gap:8px;margin-top:16px"><button class="ghost" data-close>Cancel</button>' +
      '<button class="btn" id="go" style="flex:1">Submit</button></div>');
    qs('#go').addEventListener('click', function(){
      var body;
      if (isFile) {
        var f = qs('#f').files[0];
        if (!f) return fail('Choose a file first.');
        // Phase 4 replaces this with a resumable signed-URL upload direct to GCS.
        // Cloud Run caps request bodies at 32MB, so print artwork cannot go
        // through the server at all — this records the intent only.
        body = { file_object: 'pending://' + f.name, file_name: f.name, file_meta: { size: f.size, type: f.type } };
      } else {
        var v = qs('#v').value;
        if (!v.trim()) return fail('Enter something first.');
        body = { value: { text: v } };
      }
      qs('#go').disabled = true;
      fetch('/api/exhibitor/tasks/' + encodeURIComponent(key) + '/submit',
        { method:'POST', headers:{'Content-Type':'application/json'}, credentials:'include', body: JSON.stringify(body) })
        .then(function(r){ return r.json().then(function(d){ if (!r.ok) throw new Error(d.error); }); })
        .then(function(){ close(); return load(); })
        .catch(function(err){ fail(err.message); qs('#go').disabled = false; });
    });
  }

  function staffModal(){
    open('<h3>Add staff member</h3><p class="sub">They get a badge and can scan in at the door.</p>' +
      '<label>Full name *</label><input type="text" id="n" />' +
      '<label>Email *</label><input type="email" id="em" />' +
      '<div class="err" id="e"></div>' +
      '<div style="display:flex;gap:8px;margin-top:16px"><button class="ghost" data-close>Cancel</button>' +
      '<button class="btn" id="go" style="flex:1">Add</button></div>');
    qs('#go').addEventListener('click', function(){
      qs('#go').disabled = true;
      fetch('/api/exhibitor/staff', { method:'POST', headers:{'Content-Type':'application/json'}, credentials:'include',
        body: JSON.stringify({ full_name: qs('#n').value, email: qs('#em').value }) })
        .then(function(r){ return r.json().then(function(d){ if (!r.ok) throw new Error(d.error); }); })
        .then(function(){ close(); return load(); })
        .catch(function(err){ fail(err.message); qs('#go').disabled = false; });
    });
  }

  function editStaffModal(id){
    var s = D.badges.staff.filter(function(x){ return x.id === id; })[0];
    if (!s) return;
    open('<h3>Edit staff badge</h3>' +
      '<label>Full name *</label><input type="text" id="n" value="' + esc(s.full_name) + '" />' +
      '<label>Email *</label><input type="email" id="em" value="' + esc(s.email) + '" />' +
      '<label>Badge photo <span class="note" style="font-weight:400">(optional)</span></label>' +
      (s.photo_url ? '<img src="' + esc(s.photo_url) + '" style="width:64px;height:64px;object-fit:cover;border-radius:8px;margin-bottom:8px;display:block" />' : '') +
      '<input type="file" id="ph" accept="image/png,image/jpeg,image/webp" />' +
      '<div class="err" id="e"></div>' +
      '<div style="display:flex;gap:8px;margin-top:16px"><button class="ghost" data-close>Cancel</button>' +
      '<button class="btn" id="go" style="flex:1">Save</button></div>');
    qs('#go').addEventListener('click', function(){
      qs('#go').disabled = true;
      var fd = new FormData();
      fd.append('full_name', qs('#n').value);
      fd.append('email', qs('#em').value);
      var f = qs('#ph').files[0];
      if (f) fd.append('photo', f);
      fetch('/api/exhibitor/staff/' + id, { method:'PATCH', credentials:'include', body: fd })
        .then(function(r){ return r.json().then(function(d){ if (!r.ok) throw new Error(d.error); }); })
        .then(function(){ close(); return load(); })
        .catch(function(err){ fail(err.message); qs('#go').disabled = false; });
    });
  }

  // Links and handouts are edited as plain lines rather than a repeater widget —
  // "Label | https://…" per line is the whole UI, and a vendor filling this in
  // once a year doesn't need a drag-reorder list.
  function profileModal(){
    var x = D.exhibitor;
    var lines = function(arr, k){ return arr.map(function(i){ return (i[k]||'') + ' | ' + i.url; }).join('\\n'); };
    open('<h3>Your stand listing</h3><p class="sub">This is public — attendees see it on the floor plan.</p>' +
      '<label>Logo</label>' +
      (x.logo_url ? '<img id="lg" src="' + esc(x.logo_url) + '" style="max-width:120px;max-height:64px;object-fit:contain;display:block;margin-bottom:8px" />' : '<img id="lg" style="display:none" />') +
      '<input type="file" id="logo" accept="image/png,image/jpeg,image/webp,image/svg+xml" />' +
      '<label>About your company</label><textarea id="ds" rows="4">' + esc(x.description || '') + '</textarea>' +
      '<label>Links <span class="note" style="font-weight:400">one per line: Label | https://…</span></label>' +
      '<textarea id="lk" rows="3">' + esc(lines(x.links, 'label')) + '</textarea>' +
      '<label>Handouts <span class="note" style="font-weight:400">brochures attendees can download</span></label>' +
      (x.handouts.length ? '<div class="note">' + x.handouts.map(function(d){ return esc(d.name); }).join(', ') + '</div>' : '') +
      '<input type="file" id="doc" />' +
      '<div class="err" id="e"></div>' +
      '<div style="display:flex;gap:8px;margin-top:16px"><button class="ghost" data-close>Cancel</button>' +
      '<button class="btn" id="go" style="flex:1">Save</button></div>');

    function upload(file, kind){
      var fd = new FormData(); fd.append('file', file);
      return fetch('/api/exhibitor/profile/upload?kind=' + kind, { method:'POST', credentials:'include', body: fd })
        .then(function(r){ return r.json().then(function(d){ if (!r.ok) throw new Error(d.error); return d; }); });
    }
    qs('#go').addEventListener('click', function(){
      qs('#go').disabled = true;
      var body = {
        description: qs('#ds').value,
        links: qs('#lk').value.split('\\n').map(function(l){
          var p = l.split('|'); var url = (p.length > 1 ? p.slice(1).join('|') : p[0]).trim();
          return url ? { label: p.length > 1 ? p[0].trim() : '', url: url } : null;
        }).filter(Boolean),
      };
      var logoFile = qs('#logo').files[0], docFile = qs('#doc').files[0];
      Promise.resolve()
        .then(function(){ return logoFile ? upload(logoFile, 'logo').then(function(r){ body.logo_url = r.url; }) : null; })
        .then(function(){ return docFile ? upload(docFile, 'handout').then(function(r){
          body.handouts = x.handouts.concat([{ name: r.name, url: r.url }]); }) : null; })
        .then(function(){
          return fetch('/api/exhibitor/profile', { method:'PATCH', headers:{'Content-Type':'application/json'},
            credentials:'include', body: JSON.stringify(body) })
            .then(function(r){ return r.json().then(function(d){ if (!r.ok) throw new Error(d.error); }); });
        })
        .then(function(){ close(); return load(); })
        .catch(function(err){ fail(err.message); qs('#go').disabled = false; });
    });
  }

  function proofModal(pkgId){
    var p = D.packages.filter(function(x){ return x.id === pkgId; })[0];
    open('<h3>Send your transfer receipt</h3>' +
      '<p class="sub">Reference <b>' + esc(p.payment_reference || '') + '</b> · ' + esc(p.currency||'') + ' ' + money(p.total) + '</p>' +
      '<label>Receipt *</label><input type="file" id="f" />' +
      '<div class="row"><div><label>Amount sent</label><input type="number" id="amt" value="' + (p.total||'') + '" /></div>' +
      '<div><label>Transfer date</label><input type="date" id="dt" /></div></div>' +
      '<label>Reference you quoted</label><input type="text" id="ref" value="' + esc(p.payment_reference||'') + '" />' +
      '<div class="err" id="e"></div>' +
      '<div style="display:flex;gap:8px;margin-top:16px"><button class="ghost" data-close>Cancel</button>' +
      '<button class="btn" id="go" style="flex:1">Send</button></div>' +
      '<p class="note">We\\'ll check it against our bank statement and confirm by email. Your space stays held meanwhile.</p>');
    qs('#go').addEventListener('click', function(){
      var f = qs('#f').files[0];
      if (!f) return fail('Attach the receipt.');
      qs('#go').disabled = true;
      fetch('/api/exhibitor/orders/' + encodeURIComponent(p.order_id || '') + '/proof',
        { method:'POST', headers:{'Content-Type':'application/json'}, credentials:'include',
          body: JSON.stringify({ file_object:'pending://' + f.name, file_name:f.name,
            amount_claimed: Number(qs('#amt').value)||null, transfer_date: qs('#dt').value||null, reference: qs('#ref').value }) })
        .then(function(r){ return r.json().then(function(d){ if (!r.ok) throw new Error(d.error); }); })
        .then(function(){ close(); return load(); })
        .catch(function(err){ fail(err.message); qs('#go').disabled = false; });
    });
  }

  function fail(msg){ var e = qs('#e'); if (e) { e.textContent = msg; e.style.display = 'block'; } }
  load();
})();
</script></body></html>`;
}
