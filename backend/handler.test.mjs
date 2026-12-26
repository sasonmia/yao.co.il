import assert from 'node:assert/strict';
import { makeHandler } from './handler.mjs';

const db = new Map();
const store = {
  async get(u) { const x = db.get(u); return x ? JSON.parse(JSON.stringify(x)) : null; },
  async put(item, ev) {
    const cur = db.get(item.user);
    if (ev === null ? cur : (!cur || cur.v !== ev)) return false;
    db.set(item.user, JSON.parse(JSON.stringify(item))); return true;
  },
  async delete(u) { db.delete(u); },
  async list() { return [...db.values()].map((x) => JSON.parse(JSON.stringify(x))); },
};
let t = 1_700_000_000_000;
const ADMIN = 'admin-key-1234567890';
const h = makeHandler({ store, secret: 'test-secret', adminKey: ADMIN, now: () => t });
const call = async (method, path, body, token, extra = {}) => {
  const r = await h({ requestContext: { http: { method } }, rawPath: path,
    headers: { ...(token ? { authorization: 'Bearer ' + token } : {}), ...(extra.headers || {}) },
    body: body === undefined ? undefined : JSON.stringify(body) });
  return { code: r.statusCode, ...JSON.parse(r.body) };
};
const admin = { headers: { 'x-admin-key': ADMIN } };
const reg = (u, e, p) => call('POST', '/api/register', { username: u, email: e, password: p });

assert.equal((await call('GET', '/api/health')).ok, true);
// username must be English: letters/digits/_ . - , 3-20 chars
assert.equal((await reg('Dana דנה', 'a@b.co', 'secret1')).error, 'bad_username');
assert.equal((await reg('ab', 'a@b.co', 'secret1')).error, 'bad_username');
assert.equal((await reg('has space', 'a@b.co', 'secret1')).error, 'bad_username');
assert.equal((await reg('a'.repeat(21), 'a@b.co', 'secret1')).error, 'bad_username');
assert.equal((await reg('<b>x', 'a@b.co', 'secret1')).error, 'bad_username');
// email required and valid
assert.equal((await reg('Dana', '', 'secret1')).error, 'bad_email');
assert.equal((await reg('Dana', 'not-an-email', 'secret1')).error, 'bad_email');
assert.equal((await reg('Dana', 'a b@c.com', 'secret1')).error, 'bad_email');
assert.equal((await reg('Dana', 'a@b', 'secret1')).error, 'bad_email');
assert.equal((await reg('Dana', 'a@b.co', '123')).error, 'bad_password');
// open registration: account works immediately, no approval
let r = await reg('Dana_1', ' Parent@Example.COM ', 'secret1');
assert.equal(r.code, 201);
assert.equal(db.get('dana_1').email, 'parent@example.com');
assert.equal(db.get('dana_1').status, 'approved'); assert.equal(db.get('dana_1').freeAccess, true);
assert.equal((await reg('dana_1', 'x@y.com', 'other11')).code, 409, 'usernames are case-insensitive unique');
r = await call('POST', '/api/login', { username: 'DANA_1', password: 'secret1' });
assert.equal(r.code, 200); const tok = r.token;
assert.ok(db.get('dana_1').lastLogin > 0);
assert.equal((await call('POST', '/api/login', { username: 'dana_1', password: 'wrong11' })).code, 401);
assert.equal((await call('POST', '/api/login', { username: 'nobody', password: 'secret1' })).code, 401);
// progress works
r = await call('PUT', '/api/progress', { key: 'w0_1', stars: 2, miss: ['red', 'blue'] }, tok);
assert.equal(r.code, 200); assert.equal(r.stars.w0_1, 2);
assert.equal((await call('PUT', '/api/progress', { key: 'w0_1', stars: 1 }, tok)).stars.w0_1, 2);
assert.equal((await call('PUT', '/api/progress', { key: 'w0_1', stars: 7 }, tok)).code, 400);
// where the child stopped in each section: saved per key, bad entries ignored, returned on login and /me
assert.equal((await call('PUT', '/api/progress', { spots: { '3:abc': 'L.0.2', '3:last': 'U.words.4', '9:abc': 'L.0.1', '3:gram': '<script>' } }, tok)).code, 200);
await call('PUT', '/api/progress', { spots: { '3:gram': 'G.1.2' } }, tok);
assert.deepEqual((await call('GET', '/api/me', undefined, tok)).spots, { '3:abc': 'L.0.2', '3:last': 'U.words.4', '3:gram': 'G.1.2' });
assert.equal((await call('PUT', '/api/progress', { spots: Object.fromEntries(Array.from({ length: 61 }, (_, i) => ['k' + i, 'P.1'])) }, tok)).code, 400);
// grade level
assert.equal((await call('PUT', '/api/progress', { level: '9' }, tok)).code, 400);
assert.equal((await call('PUT', '/api/progress', { level: '2' }, tok)).code, 200);
assert.equal((await call('GET', '/api/me', undefined, tok)).level, '2');
r = await call('GET', '/api/me', null, tok);
assert.equal(r.name, 'Dana_1'); assert.ok(!JSON.stringify(r).includes('hash')); assert.ok(!JSON.stringify(r).includes('parent@'), 'email is not echoed to the client');
// admin table
assert.equal((await call('GET', '/api/admin/users')).code, 401);
assert.equal((await call('GET', '/api/admin/users', null, null, { headers: { 'x-admin-key': 'wrong-key-wrong-key' } })).code, 401);
r = await call('GET', '/api/admin/users', null, null, admin);
assert.equal(r.users.length, 1);
assert.deepEqual(Object.keys(r.users[0]).sort(), ['active', 'created', 'email', 'freeAccess', 'lastLogin', 'level', 'resetRequested', 'status', 'totalStars', 'username']);
assert.equal(r.users[0].email, 'parent@example.com'); assert.equal(r.users[0].active, true); assert.equal(r.users[0].totalStars, 2);
// legacy accounts (Hebrew name, no email, status pending) still work and show as approved
db.set('דנה', { user: 'דנה', name: 'דנה', salt: 's', hash: (await (await import('node:util')).promisify((await import('node:crypto')).scrypt)('secret1', 's', 32)).toString('hex'), status: 'pending', stars: {}, log: [], weak: {}, created: t, v: 0 });
assert.equal((await call('POST', '/api/login', { username: 'דנה', password: 'secret1' })).code, 200);
assert.equal((await call('GET', '/api/admin/users', null, null, admin)).users.find((u) => u.username === 'דנה').status, 'approved');
// "active" expires after 30 days
t += 31 * 24 * 3600 * 1000;
assert.equal((await call('GET', '/api/admin/users', null, null, admin)).users.find((u) => u.username === 'Dana_1').active, false);
assert.equal((await call('GET', '/api/me', null, tok)).code, 401, 'session expired');
t -= 20 * 24 * 3600 * 1000;
// owner can block / unblock and toggle freeAccess
const tok2 = (await call('POST', '/api/login', { username: 'dana_1', password: 'secret1' })).token;
r = await call('PUT', '/api/admin/user', { username: 'dana_1', status: 'rejected', freeAccess: false }, null, admin);
assert.equal(r.status, 'rejected'); assert.equal(r.freeAccess, false);
assert.equal((await call('GET', '/api/me', null, tok2)).code, 403, 'blocked user loses access at once');
assert.equal((await call('POST', '/api/login', { username: 'dana_1', password: 'secret1' })).error, 'rejected');
assert.equal((await call('PUT', '/api/admin/user', { username: 'dana_1', status: 'approved' }, null, admin)).status, 'approved');
assert.equal((await call('PUT', '/api/admin/user', { username: 'dana_1', status: 'pending' }, null, admin)).code, 400);
assert.equal((await call('PUT', '/api/admin/user', { username: 'ghost', status: 'approved' }, null, admin)).code, 404);
assert.equal((await call('PUT', '/api/admin/user', { username: 'dana_1', status: 'approved' })).code, 401);
// lockout
for (let i = 0; i < 5; i++) assert.equal((await call('POST', '/api/login', { username: 'dana_1', password: 'bad-pass' })).code, 401);
assert.equal((await call('POST', '/api/login', { username: 'dana_1', password: 'secret1' })).code, 429);
t += 5 * 60 * 1000 + 1;
assert.equal((await call('POST', '/api/login', { username: 'dana_1', password: 'secret1' })).code, 200);
// admin off when no key configured
const h3 = makeHandler({ store, secret: 's', now: () => t });
assert.equal((await h3({ requestContext: { http: { method: 'GET' } }, rawPath: '/api/admin/users', headers: { 'x-admin-key': '' } })).statusCode, 401);
console.log('backend tests OK');

// ---- password reset / change / delete ----
{
  await reg('Resetme', 'r@x.co', 'oldpass1');
  let tk = (await call('POST', '/api/login', { username: 'resetme', password: 'oldpass1' })).token;
  // forgot password: same answer for wrong email / unknown user, flag set only when email matches
  assert.equal((await call('POST', '/api/reset-request', { username: 'resetme', email: 'wrong@x.co' })).code, 200);
  assert.equal((await call('POST', '/api/reset-request', { username: 'nobody', email: 'r@x.co' })).code, 200);
  let rows = (await call('GET', '/api/admin/users', undefined, undefined, admin)).users;
  assert.equal(rows.find((x) => x.username === 'Resetme').resetRequested, false);
  assert.equal((await call('POST', '/api/reset-request', { username: 'RESETME', email: 'R@x.co' })).code, 200);
  rows = (await call('GET', '/api/admin/users', undefined, undefined, admin)).users;
  assert.equal(rows.find((x) => x.username === 'Resetme').resetRequested, true);
  // admin issues a temporary password
  const r = await call('PUT', '/api/admin/user', { username: 'resetme', resetPassword: true }, undefined, admin);
  assert.equal(r.code, 200); assert.ok(r.tempPassword && r.tempPassword.length === 10); assert.equal(r.resetRequested, false);
  assert.equal((await call('POST', '/api/login', { username: 'resetme', password: 'oldpass1' })).code, 401);
  tk = (await call('POST', '/api/login', { username: 'resetme', password: r.tempPassword })).token;
  assert.ok(tk);
  // user changes password
  assert.equal((await call('PUT', '/api/password', { oldPassword: 'wrongpass', newPassword: 'newpass22' }, tk)).code, 401);
  assert.equal((await call('PUT', '/api/password', { oldPassword: r.tempPassword, newPassword: 'abc' }, tk)).code, 400);
  assert.equal((await call('PUT', '/api/password', { oldPassword: r.tempPassword, newPassword: 'newpass22' }, tk)).code, 200);
  assert.equal((await call('POST', '/api/login', { username: 'resetme', password: 'newpass22' })).code, 200);
  // delete account
  assert.equal((await call('POST', '/api/delete-account', { password: 'nope1234' }, tk)).code, 401);
  assert.equal((await call('POST', '/api/delete-account', { password: 'newpass22' }, tk)).code, 200);
  assert.equal((await call('POST', '/api/login', { username: 'resetme', password: 'newpass22' })).code, 401);
  // admin delete
  await reg('Gonner', 'g@x.co', 'secret11');
  assert.equal((await call('PUT', '/api/admin/user', { username: 'gonner', delete: true }, undefined, admin)).deleted, true);
  assert.equal((await call('PUT', '/api/admin/user', { username: 'gonner', delete: true }, undefined, admin)).code, 404);
  // Hebrew usernames are allowed (registered last so earlier counts are unaffected)
assert.equal((await reg('רוני', 'heb@example.com', 'secret1')).error, undefined);
assert.equal((await reg('רוני', 'heb2@example.com', 'secret1')).error, 'taken');
assert.equal((await call('POST', '/api/login', { username: 'רוני', password: 'secret1' })).name, 'רוני');
console.log('reset/change/delete OK');
}

// ---- Sign in with Google (signed with a test key instead of Google's) ----
{
  const { generateKeyPairSync, createSign } = await import('node:crypto');
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'test', alg: 'RS256' };
  const CID = 'test.apps.googleusercontent.com';
  const gh = makeHandler({ store, secret: 'test-secret', adminKey: ADMIN, googleClientId: CID, googleKeys: async () => [jwk], now: () => t });
  const gcall = async (method, path, body, token, headers = {}) => {
    const r = await gh({ requestContext: { http: { method } }, rawPath: path,
      headers: { ...(token ? { authorization: 'Bearer ' + token } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
    return { code: r.statusCode, ...JSON.parse(r.body) };
  };
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const idToken = (claims = {}, key = privateKey) => {
    const data = enc({ alg: 'RS256', kid: 'test' }) + '.' + enc({ iss: 'https://accounts.google.com', aud: CID, sub: '111', email: 'P@Gmail.com', email_verified: true, exp: t / 1000 + 3600, ...claims });
    return data + '.' + createSign('RSA-SHA256').update(data).sign(key).toString('base64url');
  };

  assert.equal((await gcall('GET', '/api/health')).googleClientId, CID);
  assert.equal((await call('GET', '/api/health')).googleClientId, undefined, 'no client id: the button stays hidden');
  assert.equal((await call('POST', '/api/google', { credential: idToken() })).code, 404);
  // forged, expired, other site, unverified email
  const other = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  for (const bad of ['', 'a.b.c', idToken({}, other), idToken({ exp: t / 1000 - 1 }), idToken({ aud: 'someone-else' }), idToken({ iss: 'evil' }), idToken({ email_verified: false })])
    assert.equal((await gcall('POST', '/api/google', { credential: bad })).code, 401);
  // first time: asks for a nickname and stores nothing
  const before = db.size;
  assert.equal((await gcall('POST', '/api/google', { credential: idToken() })).needProfile, true);
  assert.equal(db.size, before);
  assert.equal((await gcall('POST', '/api/google', { credential: idToken(), username: 'x' })).error, 'bad_username');
  assert.equal((await gcall('POST', '/api/google', { credential: idToken(), username: 'Dana_1' })).error, 'taken');
  let r = await gcall('POST', '/api/google', { credential: idToken(), username: 'גוגלי' });
  assert.equal(r.code, 200); assert.equal(r.name, 'גוגלי'); assert.equal(r.google, true);
  assert.deepEqual(db.get('g#111').profiles, ['גוגלי']);
  assert.equal((await gcall('PUT', '/api/progress', { key: 'w0_1', stars: 3 }, r.token)).stars.w0_1, 3);
  r = await gcall('POST', '/api/google', { credential: idToken() });
  assert.equal(r.name, 'גוגלי'); assert.equal(r.stars.w0_1, 3); const gtok = r.token;
  // no password way in, and no error page for it
  assert.equal((await gcall('POST', '/api/login', { username: 'גוגלי', password: 'secret1' })).code, 401);
  assert.equal((await gcall('POST', '/api/login', { username: 'g#111', password: 'secret1' })).code, 401);
  assert.equal((await gcall('PUT', '/api/password', { oldPassword: 'secret1', newPassword: 'secret2' }, gtok)).code, 401);
  const adm = { 'x-admin-key': ADMIN };
  assert.equal((await gcall('PUT', '/api/admin/user', { username: 'גוגלי', resetPassword: true }, null, adm)).error, 'google_account');
  const users = (await gcall('GET', '/api/admin/users', null, null, adm)).users;
  assert.ok(users.some((u) => u.username === 'גוגלי' && u.email === 'p@gmail.com'));
  assert.ok(users.every((u) => u.username), 'account items are not listed as users');
  // deleting needs a fresh sign-in of the same Google account
  assert.equal((await gcall('POST', '/api/delete-account', {}, gtok)).code, 401);
  assert.equal((await gcall('POST', '/api/delete-account', { credential: idToken({ sub: '222' }) }, gtok)).code, 401);
  assert.equal((await gcall('POST', '/api/delete-account', { credential: idToken() }, gtok)).code, 200);
  assert.equal(db.has('g#111'), false); assert.equal(db.has('גוגלי'), false);
  // admin delete also clears the Google account
  await gcall('POST', '/api/google', { credential: idToken(), username: 'again' });
  await gcall('PUT', '/api/admin/user', { username: 'again', delete: true }, null, adm);
  assert.equal(db.has('g#111'), false);
  console.log('google sign-in OK');

  // several children under one Google account
  const me = (o = {}) => gcall('POST', '/api/google', { credential: idToken({ sub: '333' }), ...o });
  const first = await me({ username: 'kid_one' });
  assert.equal((await me()).name, 'kid_one', 'one child: straight in');
  assert.equal((await me({ list: true })).profiles.length, 1);
  assert.equal((await me({ username: 'kid_two' })).name, 'kid_two');
  let l = await me();
  assert.equal(l.choose, true); assert.equal(l.token, undefined);
  assert.deepEqual(l.profiles.map((p) => p.id), ['kid_one', 'kid_two']);
  await gcall('PUT', '/api/progress', { key: 'w0_1', stars: 2 }, first.token);
  assert.equal((await me({ profile: 'kid_one' })).stars.w0_1, 2);
  assert.deepEqual((await me({ profile: 'kid_two' })).stars, {}, 'each child has their own stars');
  // another account cannot enter these children, and a password user is not anyone's child
  await gcall('POST', '/api/google', { credential: idToken({ sub: '444' }), username: 'other_kid' });
  assert.equal((await me({ profile: 'other_kid' })).code, 404);
  assert.equal((await me({ profile: 'dana_1' })).code, 404);
  for (const n of ['kid_3', 'kid_4', 'kid_5', 'kid_6']) assert.equal((await me({ username: n })).code, 200);
  assert.equal((await me({ username: 'kid_7' })).error, 'too_many');
  assert.equal(db.has('kid_7'), false);
  // deleting one child keeps the others
  const two = (await me({ profile: 'kid_two' })).token;
  assert.equal((await gcall('POST', '/api/delete-account', { credential: idToken({ sub: '333' }) }, two)).code, 200);
  l = await me();
  assert.deepEqual(l.profiles.map((p) => p.id), ['kid_one', 'kid_3', 'kid_4', 'kid_5', 'kid_6']);
  console.log('google children OK');

  // connecting Google to an existing password user keeps everything
  await gcall('POST', '/api/register', { username: 'oldtimer', email: 'o@x.co', password: 'secret11' });
  const old = (await gcall('POST', '/api/login', { username: 'oldtimer', password: 'secret11' })).token;
  await gcall('PUT', '/api/progress', { key: 'w0_1', stars: 3 }, old);
  const cred = idToken({ sub: '555' });
  const link = (b, tk = old) => gcall('POST', '/api/google-link', b, tk);
  assert.equal((await link({ credential: cred, password: 'wrong111' })).code, 401);
  assert.equal((await link({ credential: 'a.b.c', password: 'secret11' })).code, 401);
  assert.equal((await gcall('POST', '/api/google-link', { credential: cred, password: 'secret11' })).code, 401, 'must be signed in');
  assert.equal((await link({ credential: cred, password: 'secret11' })).google, true);
  assert.equal((await link({ credential: cred, password: 'secret11' })).code, 200, 'again is harmless');
  assert.equal((await link({ credential: idToken({ sub: '666' }), password: 'secret11' })).error, 'linked');
  assert.deepEqual(db.get('g#555').profiles, ['oldtimer']);
  let g = await gcall('POST', '/api/google', { credential: cred });
  assert.equal(g.name, 'oldtimer'); assert.equal(g.stars.w0_1, 3); assert.equal(g.password, true);
  assert.equal((await gcall('POST', '/api/login', { username: 'oldtimer', password: 'secret11' })).code, 200, 'password still works');
  assert.equal(db.get('oldtimer').email, 'o@x.co');
  assert.equal((await gcall('PUT', '/api/password', { oldPassword: 'secret11', newPassword: 'secret22' }, old)).code, 200);
  assert.equal((await gcall('PUT', '/api/admin/user', { username: 'oldtimer', resetPassword: true }, null, adm)).code, 200);
  const temp = db.get('oldtimer').hash; assert.ok(temp);
  await gcall('PUT', '/api/password', {}, old);
  // disconnect: Google no longer opens this user, the stars stay
  const t2 = (await gcall('PUT', '/api/admin/user', { username: 'oldtimer', resetPassword: true }, null, adm)).tempPassword;
  assert.equal((await link({ unlink: true, password: 'wrong111' })).code, 401);
  assert.equal((await link({ unlink: true, password: t2 })).google, false);
  assert.equal(db.has('g#555'), false);
  assert.equal((await gcall('POST', '/api/google', { credential: cred })).needProfile, true);
  assert.equal(db.get('oldtimer').stars.w0_1, 3);
  // a linked user deletes with the password, and leaves the Google account
  await link({ credential: cred, password: t2 });
  assert.equal((await gcall('POST', '/api/delete-account', { password: t2 }, old)).code, 200);
  assert.equal(db.has('g#555'), false);
  console.log('google link OK');
}
