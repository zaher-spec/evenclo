// Badge kiosk (phase 2): QZ signing, scan resolution, dedupe window, reprint
// policy + override, check-in-on-print at the kiosk, and check-in role scoping.
import express from 'express'; import pg from 'pg'; import jwt from 'jsonwebtoken'; import crypto from 'crypto';
import badgeRoutes from '../routes/badges.js';
import { qzSign, qzConfigured } from '../qz-signing.js';
import { execFileSync } from 'child_process'; import fs from 'fs'; import os from 'os'; import path from 'path';
process.env.JWT_SECRET='test-secret';
// No QZ pair in the environment: make a throwaway one, so the signing checks
// run anywhere and no key ever lives in the repo.
if(!process.env.QZ_PRIVATE_KEY||!process.env.QZ_CERTIFICATE){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qz-'));
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=qz-test',
    '-keyout',path.join(dir,'key.pem'),'-out',path.join(dir,'cert.pem')],{stdio:'ignore'});
  process.env.QZ_PRIVATE_KEY=fs.readFileSync(path.join(dir,'key.pem'),'utf8');
  process.env.QZ_CERTIFICATE=fs.readFileSync(path.join(dir,'cert.pem'),'utf8');
  fs.rmSync(dir,{recursive:true,force:true});
}
const pool=new pg.Pool({host:'/tmp',port:5433,user:'postgres',database:'evenclo'});
const app=express(); app.use(express.json()); app.use('/dashboard/api', badgeRoutes(pool));
const srv=app.listen(4860);
const {rows:[ev]}=await pool.query(`SELECT * FROM events WHERE slug='payment-test'`);
const mkTok=async(role)=>{ const email=`kiosk_${role}@t.test`; await pool.query(`DELETE FROM users WHERE email=$1`,[email]);
  const {rows:[u]}=await pool.query(`INSERT INTO users (tenant_id,email,role,password_hash,is_active,first_name,last_name) VALUES ($1,$2,$3,'x',true,'Test','Staff') RETURNING id`,[ev.tenant_id,email,role]);
  return jwt.sign({id:u.id,tenant_id:ev.tenant_id,type:'tenant_user'},'test-secret'); };
const admTok=await mkTok('admin'), chkTok=await mkTok('checkin'), viewTok=await mkTok('viewer');
const call=async(tok,m,p,b)=>{const r=await fetch('http://localhost:4860/dashboard/api'+p,{method:m,headers:{'Content-Type':'application/json',Authorization:`Bearer ${tok}`},body:b?JSON.stringify(b):undefined});const ct=r.headers.get('content-type')||'';return{status:r.status,data:ct.includes('json')?await r.json():await r.text()};};
let ok=0,fail=0;const t=(n,c)=>{if(c){console.log('  ok  '+n);ok++;}else{console.log('  FAIL '+n);fail++;process.exitCode=1;}};

// fixtures
for(const q of ['badge_prints','badge_templates','badge_settings']) await pool.query(`DELETE FROM ${q} WHERE event_id=$1`,[ev.id]);
await pool.query(`DELETE FROM registrants WHERE event_id=$1`,[ev.id]);
const {rows:[reg]}=await pool.query(`INSERT INTO registrants (event_id,email,full_name,status,qr_code) VALUES ($1,'k@x.com','Kiosk Tester','confirmed','KIOSK-QR-1') RETURNING *`,[ev.id]);
const {rows:[cancelled]}=await pool.query(`INSERT INTO registrants (event_id,email,full_name,status,qr_code) VALUES ($1,'c@x.com','Cancelled Guy','cancelled','KIOSK-QR-2') RETURNING *`,[ev.id]);
const {rows:[tpl]}=await pool.query(`INSERT INTO badge_templates (event_id,name,width_mm,height_mm,is_default) VALUES ($1,'K',86,54,true) RETURNING *`,[ev.id]);

console.log('\nQZ signing');
t('qz configured from env', qzConfigured()===true);
const sig=qzSign('hello-qz'); t('sign returns base64', typeof sig==='string' && /^[A-Za-z0-9+/=]+$/.test(sig));
t('signature verifies against the cert', crypto.createVerify('RSA-SHA512').update('hello-qz').verify(process.env.QZ_CERTIFICATE, sig, 'base64'));
let r=await call(chkTok,'POST','/badge/sign',{request:'x'}); t('checkin role may sign', r.status===200 && r.data.signature);
r=await call(admTok,'GET','/badge/qz-cert'); t('cert endpoint returns PEM', r.status===200 && String(r.data).includes('BEGIN CERTIFICATE'));

console.log('\nkiosk resolve');
r=await call(chkTok,'POST',`/events/${ev.id}/badge/kiosk-resolve`,{qr_code:'KIOSK-QR-1'});
t('resolve returns attendee + template + dims', r.status===200 && r.data.registrant.full_name==='Kiosk Tester' && r.data.template_id===tpl.id && r.data.width_mm===86);
t('unknown code → 404', (await call(chkTok,'POST',`/events/${ev.id}/badge/kiosk-resolve`,{qr_code:'NOPE'})).status===404);
t('cancelled registration → 409', (await call(chkTok,'POST',`/events/${ev.id}/badge/kiosk-resolve`,{qr_code:'KIOSK-QR-2'})).status===409);

console.log('\nrole scoping');
t('checkin CAN resolve', (await call(chkTok,'POST',`/events/${ev.id}/badge/kiosk-resolve`,{qr_code:'KIOSK-QR-1'})).status===200);
t('checkin CANNOT create templates', (await call(chkTok,'POST',`/events/${ev.id}/badge-templates`,{name:'X'})).status===403);
t('checkin CANNOT edit settings', (await call(chkTok,'PUT',`/events/${ev.id}/badge-settings`,{check_in_on_print:true})).status===403);
t('viewer CANNOT resolve (not kiosk staff)', (await call(viewTok,'POST',`/events/${ev.id}/badge/kiosk-resolve`,{qr_code:'KIOSK-QR-1'})).status===403);

console.log('\ndedupe + reprint policy');
// record a print, then an immediate re-scan should be deduped (429)
await call(chkTok,'POST',`/events/${ev.id}/badge-prints`,{registrant_id:reg.id,template_id:tpl.id,method:'kiosk'});
r=await call(chkTok,'POST',`/events/${ev.id}/badge/kiosk-resolve`,{qr_code:'KIOSK-QR-1'});
t('re-scan inside dedupe window → 429', r.status===429 && r.data.dedupe===true);
// age the print out of the dedupe window
await pool.query(`UPDATE badge_prints SET printed_at=now()-interval '1 hour' WHERE registrant_id=$1`,[reg.id]);
r=await call(chkTok,'POST',`/events/${ev.id}/badge/kiosk-resolve`,{qr_code:'KIOSK-QR-1'});
t('after window: allowed, flagged already_printed', r.status===200 && r.data.already_printed===true);
// switch policy to block
await call(admTok,'PUT',`/events/${ev.id}/badge-settings`,{check_in_on_print:false,reprint_policy:'block',dedupe_seconds:10});
r=await call(chkTok,'POST',`/events/${ev.id}/badge/kiosk-resolve`,{qr_code:'KIOSK-QR-1'});
t('reprint blocked by policy → 409 with can_override', r.status===409 && r.data.can_override===true);
r=await call(chkTok,'POST',`/events/${ev.id}/badge/kiosk-resolve`,{qr_code:'KIOSK-QR-1',override:true});
t('operator override prints anyway', r.status===200);

console.log('\ncheck-in on print at the kiosk');
await pool.query(`UPDATE registrants SET checked_in_at=NULL WHERE id=$1`,[reg.id]);
r=await call(chkTok,'POST',`/events/${ev.id}/badge-prints`,{registrant_id:reg.id,template_id:tpl.id,method:'kiosk',check_in:true});
t('kiosk print with check_in:true checks the attendee in', r.status===201 && r.data.checked_in_now===true);
t('registrant now checked in', (await pool.query(`SELECT checked_in_at FROM registrants WHERE id=$1`,[reg.id])).rows[0].checked_in_at!==null);

console.log('\nlane (gate) on the print-triggered check-in');
// The Check-in / check-out report has a Gate column and a "By gate" chart; a
// print-triggered check-in must land in the same breakdown as a door scan.
const scanGates=async()=>(await pool.query(
  `SELECT gate FROM checkin_scans WHERE registrant_id=$1 AND method='badge_print' ORDER BY scanned_at DESC`,[reg.id])).rows.map(r=>r.gate);
await pool.query(`DELETE FROM checkin_scans WHERE event_id=$1`,[ev.id]);
await pool.query(`UPDATE registrants SET checked_in_at=NULL WHERE id=$1`,[reg.id]);
r=await call(chkTok,'POST',`/events/${ev.id}/badge-prints`,{registrant_id:reg.id,template_id:tpl.id,method:'kiosk',check_in:true,gate:'Hall B door'});
t('print check-in is logged with its lane', r.data.checked_in_now===true && (await scanGates())[0]==='Hall B door');

await pool.query(`DELETE FROM checkin_scans WHERE event_id=$1`,[ev.id]);
await pool.query(`UPDATE registrants SET checked_in_at=NULL WHERE id=$1`,[reg.id]);
await call(chkTok,'POST',`/events/${ev.id}/badge-prints`,{registrant_id:reg.id,template_id:tpl.id,method:'kiosk',check_in:true,gate:'   '});
t('a blank lane stores NULL, not an empty string', (await scanGates())[0]===null);

await pool.query(`DELETE FROM checkin_scans WHERE event_id=$1`,[ev.id]);
await pool.query(`UPDATE registrants SET checked_in_at=NULL WHERE id=$1`,[reg.id]);
await call(chkTok,'POST',`/events/${ev.id}/badge-prints`,{registrant_id:reg.id,template_id:tpl.id,method:'kiosk',check_in:true});
t('an omitted lane still checks in', (await scanGates()).length===1);

console.log('\noffline pack (the kiosk printing with no connection)');
// the fixture template has no elements; give it the default card (name, type, QR)
const { DEFAULT_DESIGN }=await import('../badges.js');
Object.assign(tpl,(await pool.query(`UPDATE badge_templates SET design_json=$2 WHERE id=$1 RETURNING *`,[tpl.id,JSON.stringify(DEFAULT_DESIGN)])).rows[0]);
await pool.query(`UPDATE registrants SET checked_in_at=NULL WHERE id=$1`,[reg.id]);
r=await call(chkTok,'GET',`/events/${ev.id}/badge/offline-pack`);
t('checkin role may fetch the offline pack', r.status===200);
const pk=r.data, pa=pk.attendees.find(x=>x.id===reg.id), pc=pk.attendees.find(x=>x.id===cancelled.id);
t('attendee carries its template, values and QR', pa && pa.tpl===tpl.id && pa.v.full_name==='Kiosk Tester' && !!pa.q['KIOSK-QR-1']);
t('only the values its template prints (no email)', pa && !('email' in pa.v));
t('cancelled attendee carries no badge data', pc && pc.status==='cancelled' && !pc.v && !pc.tpl);
t('the template and the reprint policy ride along', !!pk.templates[tpl.id] && pk.settings.reprint_policy==='block');
{
  const R=await import('../badge-render.js'), B=await import('../badges.js'), QR=(await import('qrcode')).default;
  const offline=await R.renderBadgeFromValues(pk.templates[tpl.id], pa.v, async q=>R.qrMatrixSvg(pa.q[q]));
  const online=await B.renderBadge(tpl, reg, ev, {});
  const noImg=h=>h.replace(/<img src="[^"]*"/g,'<img src=""');
  t('offline badge is the server badge, QR image aside', noImg(offline)===noImg(online));
  const m=QR.create('KIOSK-QR-1',{errorCorrectionLevel:'M'}).modules;
  const svg=decodeURIComponent(R.qrMatrixSvg(pa.q['KIOSK-QR-1']).split(',')[1]);
  t('offline QR has every dark module of the real code', (svg.match(/M/g)||[]).length===m.data.reduce((n,b)=>n+b,0) && svg.includes(`viewBox="0 0 ${m.size} ${m.size}"`));
}
const when=new Date(Date.now()-30*60e3).toISOString();
r=await call(chkTok,'POST',`/events/${ev.id}/badge-prints`,{registrant_id:reg.id,template_id:tpl.id,method:'kiosk',check_in:true,printed_at:when});
t('a replayed offline print keeps its time', r.status===201 && Math.abs(new Date(r.data.printed_at)-new Date(when))<1000);
t('and checks in at that time', Math.abs((await pool.query(`SELECT checked_in_at FROM registrants WHERE id=$1`,[reg.id])).rows[0].checked_in_at-new Date(when))<1000);
r=await call(chkTok,'POST',`/events/${ev.id}/badge-prints`,{registrant_id:reg.id,template_id:tpl.id,method:'kiosk',printed_at:new Date(Date.now()+3600e3).toISOString()});
t('a time in the future is not trusted', Math.abs(new Date(r.data.printed_at)-Date.now())<60e3);

await pool.query(`DELETE FROM checkin_scans WHERE event_id=$1`,[ev.id]);
for(const q of ['badge_prints','badge_templates','badge_settings']) await pool.query(`DELETE FROM ${q} WHERE event_id=$1`,[ev.id]);
await pool.query(`DELETE FROM registrants WHERE event_id=$1`,[ev.id]);
await pool.query(`DELETE FROM users WHERE email LIKE 'kiosk_%@t.test'`);
console.log(`\n${ok} passed${fail?', '+fail+' failed':''}`);
srv.close();await pool.end();
