// Yuli API – AWS Lambda (HTTP API payload v2) + DynamoDB.
// Open registration: a child/parent picks an English username, an email and a password and can log in at once.
// DynamoDB item fields (all English): user, name, email, salt, hash, status, freeAccess, created, lastLogin,
//   stars, spots (where the child stopped in each section), log, weak, fails, lockUntil, v
// "Sign in with Google": a learner profile is an item like the above with googleSub instead of salt/hash.
// A password user who connects Google has both, and can sign in either way.
// The Google account is a separate item, user = "g#<sub>", that lists its profiles: one per child.
import crypto from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(crypto.scrypt);
const TOKEN_TTL_S = 30 * 24 * 3600;
const ACTIVE_MS = 30 * 24 * 3600 * 1000; // "active" = logged in during the last 30 days
const MAX_FAILS = 5;
const LOCK_MS = 5 * 60 * 1000;
const MAX_LOG = 300;
const MAX_WEAK = 200;
const MAX_CHILDREN = 6;   // learner profiles under one Google account
const KEY_RE = /^[a-z0-9_]{1,12}$/;
const WORD_RE = /^[A-Za-z0-9' ,.?!-]{1,40}$/;
const SPOT_KEY_RE = /^[1-6]:(abc|basic|gram|prac|v|s|h|x|last)$/;
const SPOT_RE = /^(U\.(words|stories|listening|grammar)|L|W|SW|A|G|P)(\.\d{1,3}){1,2}$/;
const USERNAME_RE = /^[A-Za-z\u05D0-\u05EA0-9_.-]{3,20}$/;   // Hebrew or English letters, digits, _ . - (no spaces)
const EMAIL_RE = /^[A-Za-z0-9._%+'-]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,24}$/;
const STATUSES = ['approved', 'rejected'];            // "rejected" = blocked by the site owner
const GOOGLE_ISSUERS = ['accounts.google.com', 'https://accounts.google.com'];

// Google's public signing keys, kept for an hour
let certs = { keys: [], until: 0 };
async function fetchGoogleKeys() {
  if (Date.now() < certs.until) return certs.keys;
  const r = await fetch('https://www.googleapis.com/oauth2/v3/certs', { signal: AbortSignal.timeout(5000) });
  if (!r.ok) throw new Error('google_certs');
  certs = { keys: (await r.json()).keys, until: Date.now() + 3600 * 1000 };
  return certs.keys;
}

export function makeHandler({ store, secret, adminKey = '', googleClientId = '', googleKeys = fetchGoogleKeys, now = () => Date.now() }) {
  const json = (code, obj) => ({
    statusCode: code,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
    body: JSON.stringify(obj),
  });

  const b64 = (s) => Buffer.from(s).toString('base64url');
  const mac = (p) => crypto.createHmac('sha256', secret).update(p).digest('base64url');
  const sessionToken = (user) => { const p = b64(JSON.stringify({ k: 's', u: user, e: Math.floor(now() / 1000) + TOKEN_TTL_S })); return p + '.' + mac(p); };
  const sessionUser = (t) => {
    if (!t || typeof t !== 'string' || !t.includes('.')) return null;
    const [p, s] = t.split('.');
    const a = Buffer.from(s || ''), b = Buffer.from(mac(p));
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    try { const o = JSON.parse(Buffer.from(p, 'base64url').toString()); return o.k === 's' && o.e > now() / 1000 ? o.u : null; } catch { return null; }
  };

  const norm = (n) => String(n ?? '').normalize('NFC').replace(/\s+/g, ' ').trim();
  const keyOf = (n) => norm(n).toLowerCase();
  const validNewName = (n) => USERNAME_RE.test(String(n ?? ''));
  const validLoginName = (n) => { n = norm(n); return n.length >= 2 && n.length <= 20 && !/[<>&"'\\/]/.test(n); }; // lenient: old accounts may not be English
  const validEmail = (e) => typeof e === 'string' && e.length <= 254 && EMAIL_RE.test(e);
  const validPassword = (p) => typeof p === 'string' && p.length >= 6 && p.length <= 64;
  const hashPw = async (pw, salt) => (await scrypt(pw, salt, 32)).toString('hex');
  const safeEq = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
  const blocked = (it) => it.status === 'rejected';

  const publicView = (it) => ({
    name: it.name,
    level: it.level || '',
    stars: it.stars || {},
    spots: it.spots || {},
    google: !!it.googleSub,
    password: !!it.hash,
    created: it.created,
    updated: it.updated,
    log: (it.log || []).slice(-50),
    weak: Object.entries(it.weak || {}).sort((a, b) => b[1] - a[1]).slice(0, 20).map(([w, n]) => ({ w, n })),
  });
  const adminRow = (it) => ({
    username: it.name,
    email: it.email || '',
    level: it.level || '',
    status: blocked(it) ? 'rejected' : 'approved',   // legacy "pending" accounts count as approved
    active: !!it.lastLogin && now() - it.lastLogin <= ACTIVE_MS,
    freeAccess: !!it.freeAccess,
    created: it.created || null,
    lastLogin: it.lastLogin || null,
    resetRequested: !!it.resetRequested,
    totalStars: Object.values(it.stars || {}).reduce((a, b) => a + b, 0),
  });

  async function mutate(user, fn) {
    for (let i = 0; i < 4; i++) {
      const it = await store.get(user);
      if (!it) return null;
      const next = JSON.parse(JSON.stringify(it));
      fn(next);
      next.updated = now();
      next.v = it.v + 1;
      if (await store.put(next, it.v)) return next;
    }
    throw new Error('conflict');
  }

  async function register(body) {
    const name = String(body.username ?? '').trim();
    const email = String(body.email ?? '').trim().toLowerCase();
    if (!validNewName(name)) return json(400, { error: 'bad_username' });
    if (!validEmail(email)) return json(400, { error: 'bad_email' });
    if (!validPassword(body.password)) return json(400, { error: 'bad_password' });
    const user = keyOf(name);
    const salt = crypto.randomBytes(16).toString('hex');
    const it = { user, name, email, salt, hash: await hashPw(body.password, salt), status: 'approved', freeAccess: true,
                 fails: 0, lockUntil: 0, stars: {}, log: [], weak: {}, created: now(), lastLogin: 0, updated: now(), v: 0 };
    if (!(await store.put(it, null))) return json(409, { error: 'taken' });
    return json(201, { ok: true });
  }

  async function login(body) {
    const name = norm(body.username);
    if (!validLoginName(name) || !validPassword(body.password)) return json(400, { error: 'bad_input' });
    const user = keyOf(name);
    const it = await store.get(user);
    if (!it || !it.hash) return json(401, { error: 'bad_credentials' });   // Google profiles have no password
    if ((it.lockUntil || 0) > now()) return json(429, { error: 'locked', retryMs: it.lockUntil - now() });
    if (!safeEq(await hashPw(body.password, it.salt), it.hash)) {
      const upd = { ...it, fails: (it.fails || 0) + 1, v: it.v + 1 };
      if (upd.fails >= MAX_FAILS) { upd.fails = 0; upd.lockUntil = now() + LOCK_MS; }
      await store.put(upd, it.v);
      return json(401, { error: 'bad_credentials' });
    }
    if (blocked(it)) return json(403, { error: 'rejected' });
    const res = await mutate(user, (x) => { x.fails = 0; x.lockUntil = 0; x.lastLogin = now(); });
    return json(200, { token: sessionToken(user), ...publicView(res) });
  }

  // The ID token Google's button gives the page: signed by Google, meant for this site, not expired
  async function googleIdentity(credential) {
    try {
      const [h, p, s] = String(credential).split('.');
      const head = JSON.parse(Buffer.from(h, 'base64url').toString());
      const jwk = head.alg === 'RS256' && (await googleKeys()).find((k) => k.kid === head.kid);
      if (!jwk) return null;
      const key = crypto.createPublicKey({ key: jwk, format: 'jwk' });
      if (!crypto.verify('RSA-SHA256', Buffer.from(h + '.' + p), key, Buffer.from(s, 'base64url'))) return null;
      const c = JSON.parse(Buffer.from(p, 'base64url').toString());
      const ok = GOOGLE_ISSUERS.includes(c.iss) && c.aud === googleClientId && c.exp > now() / 1000 && c.sub && c.email_verified === true;
      return ok ? { sub: String(c.sub), email: String(c.email || '').toLowerCase() } : null;
    } catch (e) {
      if (e.message === 'google_certs') throw e;
      return null;
    }
  }
  const accountKey = (sub) => 'g#' + sub;
  async function profilesOf(account) {
    const out = [];
    for (const k of account?.profiles || []) { const it = await store.get(k); if (it && it.googleSub && accountKey(it.googleSub) === account.user) out.push(it); }
    return out;
  }
  async function enter(it) {
    if (blocked(it)) return json(403, { error: 'rejected' });
    const res = await mutate(it.user, (x) => { x.lastLogin = now(); });
    return json(200, { token: sessionToken(it.user), ...publicView(res) });
  }
  // { credential }                 one child: signs in. none: asks for a nickname. several: returns the list to choose from
  // { credential, list: true }     always returns the list (to switch child or add one)
  // { credential, profile }        signs in as that child of this account
  // { credential, username }       adds a child with this nickname and signs in
  async function googleSignIn(body) {
    if (!googleClientId) return json(404, { error: 'not_found' });
    const who = await googleIdentity(body.credential);
    if (!who) return json(401, { error: 'bad_google' });
    const account = await store.get(accountKey(who.sub));
    const children = await profilesOf(account);
    if (body.profile !== undefined) {
      const chosen = children.find((c) => c.user === body.profile);
      return chosen ? enter(chosen) : json(404, { error: 'no_user' });
    }
    if (body.username === undefined) {
      if (!children.length) return json(200, { needProfile: true });
      if (children.length === 1 && !body.list) return enter(children[0]);
      return json(200, { choose: true, max: MAX_CHILDREN, profiles: children.map((c) => ({ id: c.user, name: c.name, level: c.level || '' })) });
    }
    if (children.length >= MAX_CHILDREN) return json(400, { error: 'too_many' });
    const name = String(body.username).trim();
    if (!validNewName(name)) return json(400, { error: 'bad_username' });
    const user = keyOf(name);
    const it = { user, name, email: who.email, googleSub: who.sub, status: 'approved', freeAccess: true,
                 fails: 0, lockUntil: 0, stars: {}, log: [], weak: {}, created: now(), lastLogin: 0, updated: now(), v: 0 };
    if (!(await store.put(it, null))) return json(409, { error: 'taken' });
    const next = { user: accountKey(who.sub), profiles: [...children.map((c) => c.user), user], v: account ? account.v + 1 : 0 };
    if (!(await store.put(next, account ? account.v : null))) { await store.delete(user); return json(409, { error: 'retry' }); }
    return enter(it);
  }
  // connects (or disconnects) Google and an existing password user; the password proves it is theirs
  async function googleLink(user, me, body) {
    if (!googleClientId) return json(404, { error: 'not_found' });
    if (!(await checkPw(me, body.password))) return json(401, { error: 'bad_credentials' });
    if (body.unlink === true) {
      if (me.googleSub) {
        await dropFromAccount(me);
        await mutate(user, (x) => { delete x.googleSub; });
      }
      return json(200, { ok: true, google: false });
    }
    const who = await googleIdentity(body.credential);
    if (!who) return json(401, { error: 'bad_google' });
    if (me.googleSub) return me.googleSub === who.sub ? json(200, { ok: true, google: true }) : json(409, { error: 'linked' });
    const account = await store.get(accountKey(who.sub));
    const children = await profilesOf(account);
    if (children.length >= MAX_CHILDREN) return json(400, { error: 'too_many' });
    const next = { user: accountKey(who.sub), profiles: [...children.map((c) => c.user), user], v: account ? account.v + 1 : 0 };
    if (!(await store.put(next, account ? account.v : null))) return json(409, { error: 'retry' });
    await mutate(user, (x) => { x.googleSub = who.sub; });
    return json(200, { ok: true, google: true });
  }
  // takes a learner out of its Google account; an account with no learners left is removed
  async function dropFromAccount(it) {
    const account = await store.get(accountKey(it.googleSub));
    if (!account) return;
    const profiles = account.profiles.filter((k) => k !== it.user);
    if (profiles.length) await store.put({ ...account, profiles, v: account.v + 1 }, account.v);
    else await store.delete(account.user);
  }
  // removes a learner; a Google account with no learners left is removed too
  async function removeUser(it) {
    await store.delete(it.user);
    if (it.googleSub) await dropFromAccount(it);
  }

  async function progress(user, body) {
    const key = body.key, stars = body.stars;
    if (key !== undefined && (!KEY_RE.test(String(key)) || !Number.isInteger(stars) || stars < 1 || stars > 3)) return json(400, { error: 'bad_input' });
    const level = body.level;
    if (level !== undefined && !/^[1-6]$/.test(String(level))) return json(400, { error: 'bad_input' });
    const merge = body.merge && typeof body.merge === 'object' ? Object.entries(body.merge) : [];
    if (merge.length > 400) return json(400, { error: 'bad_input' });
    const miss = Array.isArray(body.miss) ? body.miss.filter((w) => typeof w === 'string' && WORD_RE.test(w)).slice(0, 20) : [];
    const spots = body.spots && typeof body.spots === 'object' ? Object.entries(body.spots) : [];
    if (spots.length > 60) return json(400, { error: 'bad_input' });
    const res = await mutate(user, (it) => {
      it.spots ||= {};
      for (const [k, v] of spots) if (SPOT_KEY_RE.test(k) && typeof v === 'string' && SPOT_RE.test(v)) it.spots[k] = v;
      it.stars ||= {}; it.log ||= []; it.weak ||= {};
      if (level !== undefined) it.level = String(level);
      for (const [k, v] of merge) if (KEY_RE.test(k) && Number.isInteger(v) && v >= 1 && v <= 3) it.stars[k] = Math.max(it.stars[k] || 0, v);
      if (key !== undefined) {
        it.stars[key] = Math.max(it.stars[key] || 0, stars);
        it.log.push({ k: key, s: stars, t: Math.floor(now() / 1000), ...(miss.length ? { m: miss } : {}) });
        if (it.log.length > MAX_LOG) it.log = it.log.slice(-MAX_LOG);
      }
      for (const w of miss) it.weak[w] = (it.weak[w] || 0) + 1;
      const ws = Object.entries(it.weak);
      if (ws.length > MAX_WEAK) it.weak = Object.fromEntries(ws.sort((a, b) => b[1] - a[1]).slice(0, MAX_WEAK));
    });
    if (!res) return json(404, { error: 'no_user' });
    return json(200, { ok: true, stars: res.stars });
  }

  const checkPw = async (it, pw) => !!it.hash && validPassword(pw) && safeEq(await hashPw(pw, it.salt), it.hash);
  const newCreds = async (pw) => { const salt = crypto.randomBytes(16).toString('hex'); return { salt, hash: await hashPw(pw, salt) }; };
  const applyCreds = (x, c) => { x.salt = c.salt; x.hash = c.hash; x.fails = 0; x.lockUntil = 0; delete x.resetRequested; };
  const tempPassword = () => { const A = 'abcdefghjkmnpqrstuvwxyz23456789'; let o = ''; for (const b of crypto.randomBytes(10)) o += A[b % A.length]; return o; };

  // "forgot password": records a request for the site owner (no email is sent). Same answer whether or not the account exists.
  async function resetRequest(body) {
    const user = keyOf(body.username), email = String(body.email ?? '').trim().toLowerCase();
    if (validLoginName(user) && validEmail(email)) {
      const it = await store.get(user);
      if (it && (it.email || '').toLowerCase() === email) await mutate(user, (x) => { x.resetRequested = now(); });
    }
    return json(200, { ok: true });
  }
  async function changePassword(user, me, body) {
    if (!(await checkPw(me, body.oldPassword))) return json(401, { error: 'bad_credentials' });
    if (!validPassword(body.newPassword)) return json(400, { error: 'bad_password' });
    const c = await newCreds(body.newPassword);
    await mutate(user, (x) => applyCreds(x, c));
    return json(200, { ok: true });
  }
  async function deleteAccount(user, me, body) {
    // a profile without a password confirms with a fresh Google sign-in instead
    const confirmed = !me.hash ? (await googleIdentity(body.credential))?.sub === me.googleSub : await checkPw(me, body.password);
    if (!confirmed) return json(401, { error: 'bad_credentials' });
    await removeUser(me);
    return json(200, { ok: true });
  }

  const isAdmin = (event) => {
    const k = event.headers?.['x-admin-key'] || event.headers?.['X-Admin-Key'] || '';
    return !!adminKey && adminKey.length >= 16 && safeEq(k, adminKey);
  };

  return async function handler(event) {
    try {
      const method = event.requestContext?.http?.method || event.httpMethod;
      const path = event.rawPath || event.path || '';
      if (method === 'GET' && path === '/api/health') return json(200, { ok: true, ...(googleClientId ? { googleClientId } : {}) });

      let body = {};
      if (event.body) {
        const raw = event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString() : event.body;
        if (raw.length > 20000) return json(413, { error: 'too_large' });
        try { body = JSON.parse(raw); } catch { return json(400, { error: 'bad_json' }); }
      }

      if (method === 'POST' && path === '/api/register') return await register(body);
      if (method === 'POST' && path === '/api/login') return await login(body);
      if (method === 'POST' && path === '/api/google') return await googleSignIn(body);
      if (method === 'POST' && path === '/api/reset-request') return await resetRequest(body);

      if (path.startsWith('/api/admin/')) {
        if (!isAdmin(event)) return json(401, { error: 'unauthorized' });
        if (method === 'GET' && path === '/api/admin/users') {
          const rows = (await store.list()).filter((it) => it.name).map(adminRow).sort((a, b) => (b.created || 0) - (a.created || 0));
          return json(200, { users: rows });
        }
        if (method === 'PUT' && path === '/api/admin/user') {
          const user = keyOf(body.username);
          if (body.status !== undefined && !STATUSES.includes(body.status)) return json(400, { error: 'bad_input' });
          if (body.freeAccess !== undefined && typeof body.freeAccess !== 'boolean') return json(400, { error: 'bad_input' });
          if (body.delete === true) {
            const gone = await store.get(user);
            if (!gone?.name) return json(404, { error: 'no_user' });
            await removeUser(gone);
            return json(200, { ok: true, deleted: true });
          }
          let creds = null, temp = null;
          const target = body.resetPassword === true ? await store.get(user) : null;
          if (target?.googleSub && !target.hash) return json(400, { error: 'google_account' });
          if (body.resetPassword === true) { temp = tempPassword(); creds = await newCreds(temp); }
          const res = await mutate(user, (it) => {
            if (body.status !== undefined) it.status = body.status;
            if (body.freeAccess !== undefined) it.freeAccess = body.freeAccess;
            if (creds) applyCreds(it, creds);
          });
          return res ? json(200, { ...adminRow(res), ...(temp ? { tempPassword: temp } : {}) }) : json(404, { error: 'no_user' });
        }
        return json(404, { error: 'not_found' });
      }

      const auth = event.headers?.authorization || event.headers?.Authorization || '';
      const user = sessionUser(auth.replace(/^Bearer\s+/i, ''));
      if (!user) return json(401, { error: 'unauthorized' });
      const me = await store.get(user);
      if (!me || blocked(me)) return json(403, { error: 'blocked' });

      if (method === 'GET' && path === '/api/me') return json(200, publicView(me));
      if (method === 'PUT' && path === '/api/progress') return await progress(user, body);
      if (method === 'PUT' && path === '/api/password') return await changePassword(user, me, body);
      if (method === 'POST' && path === '/api/google-link') return await googleLink(user, me, body);
      if (method === 'POST' && path === '/api/delete-account') return await deleteAccount(user, me, body);
      return json(404, { error: 'not_found' });
    } catch (e) {
      console.error('handler error', e?.name, e?.message);
      return json(500, { error: 'server' });
    }
  };
}

// ---- DynamoDB adapter (AWS SDK v3 is bundled in the Node.js Lambda runtime) ----
async function ddbStore(table) {
  const { DynamoDBClient } = await import('@aws-sdk/client-dynamodb');
  const { DynamoDBDocumentClient, GetCommand, PutCommand, ScanCommand, DeleteCommand } = await import('@aws-sdk/lib-dynamodb');
  const c = DynamoDBDocumentClient.from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } });
  return {
    async get(user) { return (await c.send(new GetCommand({ TableName: table, Key: { user } }))).Item || null; },
    async put(item, expectedV) {
      const cond = expectedV === null
        ? { ConditionExpression: 'attribute_not_exists(#u)', ExpressionAttributeNames: { '#u': 'user' } }
        : { ConditionExpression: 'v = :v', ExpressionAttributeValues: { ':v': expectedV } };
      try { await c.send(new PutCommand({ TableName: table, Item: item, ...cond })); return true; }
      catch (e) { if (e.name === 'ConditionalCheckFailedException') return false; throw e; }
    },
    async delete(user) { await c.send(new DeleteCommand({ TableName: table, Key: { user } })); },
    async list() {
      const out = []; let key;
      do {
        const r = await c.send(new ScanCommand({ TableName: table, ExclusiveStartKey: key,
          ProjectionExpression: '#u, #n, email, #s, freeAccess, created, lastLogin, stars, #l, resetRequested',
          ExpressionAttributeNames: { '#u': 'user', '#n': 'name', '#s': 'status', '#l': 'level' } }));
        out.push(...(r.Items || [])); key = r.LastEvaluatedKey;
      } while (key);
      return out;
    },
  };
}

let cached;
export const handler = async (event) => {
  cached ??= makeHandler({ store: await ddbStore(process.env.TABLE), secret: process.env.TOKEN_SECRET, adminKey: process.env.ADMIN_KEY, googleClientId: process.env.GOOGLE_CLIENT_ID });
  return cached(event);
};
