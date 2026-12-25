// 管理台设置与登录鉴权（WebCrypto）：PBKDF2 密码哈希 + HMAC 会话 Cookie。
export const COOKIE_NAME = 'tvbox_admin';
export const SESSION_TTL = 7 * 86400;
const PBKDF2_ROUNDS = 50000;
export const MIN_PASSWORD_LEN = 6;
const PW_ALPHABET = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const SETTINGS_KEY = 'settings';

const te = new TextEncoder();

export function b64u(bytes) {
  let bin = '';
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (let i = 0; i < arr.length; i++) bin += String.fromCharCode(arr[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function ub64u(str) {
  const s = String(str || '').replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(s + '='.repeat((4 - (s.length % 4)) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function ub64uText(str) {
  try { return new TextDecoder().decode(ub64u(str)); } catch (e) { return ''; }
}

export function toHex(bytes) {
  return Array.from(new Uint8Array(bytes)).map(b => b.toString(16).padStart(2, '0')).join('');
}

function fromHex(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
  return out;
}

export function randHex(nBytes) {
  const b = new Uint8Array(nBytes);
  crypto.getRandomValues(b);
  return toHex(b);
}

export function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function pbkdf2(password, salt, rounds) {
  const key = await crypto.subtle.importKey('raw', te.encode(String(password)), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: rounds }, key, 256);
  return toHex(bits);
}

export async function hashPassword(password, saltHex) {
  const salt = saltHex ? fromHex(saltHex) : ub64u(randHex(16));
  const hash = await pbkdf2(password, salt, PBKDF2_ROUNDS);
  return `pbkdf2_sha256$${PBKDF2_ROUNDS}$${toHex(salt)}$${hash}`;
}

export async function verifyPassword(password, stored) {
  try {
    const [algo, rounds, saltHex, want] = String(stored || '').split('$');
    if (algo !== 'pbkdf2_sha256') return false;
    const got = await pbkdf2(password, fromHex(saltHex), parseInt(rounds, 10) || PBKDF2_ROUNDS);
    return safeEqual(got, want);
  } catch (e) {
    return false;
  }
}

async function hmacHex(secret, text) {
  const key = await crypto.subtle.importKey('raw', te.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, te.encode(text));
  return toHex(sig);
}

export async function loadSettings(store) {
  return await store.get(SETTINGS_KEY, {}) || {};
}

// 首次启动初始化：secret / 初始密码（env.ADMIN_PASSWORD 优先，否则随机生成并打印到 Worker 日志）
export async function ensureSettings(store, env, saveSettings) {
  const s = await loadSettings(store);
  let dirty = false;
  if (!s.secret) { s.secret = randHex(32); dirty = true; }
  if (!s.password_hash) {
    let pw = String((env && env.ADMIN_PASSWORD) || '').trim();
    let generated = false;
    if (!pw) {
      pw = Array.from(crypto.getRandomValues(new Uint8Array(12))).map(b => PW_ALPHABET[b % PW_ALPHABET.length]).join('');
      generated = true;
    }
    s.password_hash = await hashPassword(pw);
    s.password_set_at = Math.floor(Date.now() / 1000);
    dirty = true;
    if (generated) console.log('[tvbox-spider] ADMIN_PASSWORD 未设置，已生成初始管理密码: ' + pw + '（请登录后在「系统设置」修改）');
  }
  if (!s.public_base_url) {
    const envBase = String((env && env.PUBLIC_BASE_URL) || '').trim().replace(/\/+$/, '');
    if (envBase) { s.public_base_url = envBase; dirty = true; }
  }
  if (!s.cat_overrides || typeof s.cat_overrides !== 'object') s.cat_overrides = {};
  if (dirty) await saveSettings(s);
  return s;
}

export async function setSettings(store, s) {
  await store.put(SETTINGS_KEY, s);
}

export async function passwordVersion(s) {
  const buf = await crypto.subtle.digest('SHA-256', te.encode(String(s.password_hash || '')));
  return toHex(buf).slice(0, 12);
}

export async function makeToken(s, ttl = SESSION_TTL) {
  const payload = b64u(te.encode(JSON.stringify({ u: 'admin', exp: Math.floor(Date.now() / 1000) + ttl, v: await passwordVersion(s) })));
  const sig = b64u(fromHex(await hmacHex(s.secret, payload)));
  return payload + '.' + sig;
}

export async function verifyToken(s, token) {
  try {
    const [payload, sig] = String(token || '').split('.');
    if (!payload || !sig) return false;
    const want = b64u(fromHex(await hmacHex(s.secret, payload)));
    if (!safeEqual(sig, want)) return false;
    const data = JSON.parse(new TextDecoder().decode(ub64u(payload)));
    if (data.u !== 'admin' || Number(data.exp || 0) < Math.floor(Date.now() / 1000)) return false;
    return data.v === await passwordVersion(s);
  } catch (e) {
    return false;
  }
}

export function parseCookies(header) {
  const out = {};
  String(header || '').split(';').forEach(part => {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  });
  return out;
}

export function cookieFromToken(token, secure) {
  return `${COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_TTL}` + (secure ? '; Secure' : '');
}

export function clearCookie() {
  return `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}
