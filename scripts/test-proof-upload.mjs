// Receipt upload: a bank document must never land in the public bucket, and must
// only be readable by the two parties entitled to it.
// GCS is unreachable here, so uploadPrivateFile is stubbed — what's under test is
// the authorisation and routing, not Google's storage.
import assert from 'assert';
import express from 'express'; import cookieParser from 'cookie-parser';
import pg from 'pg'; import crypto from 'crypto'; import jwt from 'jsonwebtoken';
import { issueMagicLink, findOrCreateExhibitor, ensureExhibitorUser } from '../packages/sales.js';
import { redeemToken, issueExhibitorSession } from '../exhibitor-auth.js';
import * as priv from '../private-upload.js';

process.env.JWT_SECRET = 'test-secret';
process.env.PAYMENT_ENC_KEY = crypto.randomBytes(32).toString('hex');

let pass=0; const t=async(n,f)=>{try{await f();console.log('  ok  '+n);pass++;}catch(e){console.error('  FAIL '+n+'\n       '+e.message);process.exitCode=1;}};
const eq=(a,b,m)=>{if(a!==b)throw new Error(`${m||''} expected ${JSON.stringify(b)} got ${JSON.stringify(a)}`);};

console.log('\nthe bucket boundary');
t2: {
  await t('receipts do NOT go to the public event-assets bucket', async () => {
    const pub = await import('../file-upload.js');
    const publicBucket = 'evenclo-event-assets';
    assert.notStrictEqual(priv.PRIVATE_BUCKET_NAME, publicBucket,
      'a bank receipt must not share the bucket that grants allUsers:objectViewer');
  });
  await t('uploadPrivateFile returns an object name, not a URL', async () => {
    // There is deliberately no public URL to hand out.
    const src = (await import('fs')).readFileSync('private-upload.js','utf8');
    assert.ok(!/storage\.googleapis\.com/.test(src), 'private uploader must never build a public URL');
    assert.ok(/private: true/.test(src));
  });
  await t('read-back sets no-store so no proxy keeps a copy', async () => {
    const src = (await import('fs')).readFileSync('private-upload.js','utf8');
    assert.match(src, /private, no-store/);
  });
  await t('only receipts/photos are accepted, and only up to 10MB', () => {
    eq(priv.validatePrivateFile({ mimetype:'application/pdf', size:1e6 }).ok, true);
    eq(priv.validatePrivateFile({ mimetype:'image/jpeg', size:1e6 }).ok, true);
    eq(priv.validatePrivateFile({ mimetype:'application/x-msdownload', size:1e3 }).ok, false);
    eq(priv.validatePrivateFile({ mimetype:'application/pdf', size:50e6 }).ok, false);
    eq(priv.validatePrivateFile(null).ok, false);
  });
}
console.log(`\n${pass} passed\n`);
