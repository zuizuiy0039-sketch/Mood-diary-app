// Web Push (VAPID + aes128gcm) on WebCrypto, for Cloudflare Pages Functions.
// VAPID keys are derived deterministically from EDIT_PASSWORD, same as server.js,
// so existing followers keep working after the move.
const enc = new TextEncoder();
export const b64u = (buf) => {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
export const b64uDecode = (str) => {
  str = String(str).replace(/-/g, '+').replace(/_/g, '/');
  while (str.length % 4) str += '=';
  const bin = atob(str);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};
const concat = (...arrs) => {
  const len = arrs.reduce((a, b) => a + b.length, 0);
  const out = new Uint8Array(len);
  let o = 0;
  for (const a of arrs) { out.set(a, o); o += a.length; }
  return out;
};
// P-256 point multiplication (for deriving the VAPID public key from the scalar)
const P = BigInt('0xffffffff00000001000000000000000000000000ffffffffffffffffffffffff');
const A = P - 3n;
const Gx = BigInt('0x6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296');
const Gy = BigInt('0x4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5');
const mod = (x) => ((x % P) + P) % P;
const inv = (x) => { let e = P - 2n, r = 1n, b = mod(x); while (e) { if (e & 1n) r = mod(r * b); b = mod(b * b); e >>= 1n; } return r; };
function pointMul(k) {
  let rx = null, ry = null, ax = Gx, ay = Gy;
  const add = (x1, y1, x2, y2) => {
    if (x1 === null) return [x2, y2];
    let l;
    if (x1 === x2 && y1 === y2) l = mod(3n * x1 * x1 + A) * inv(2n * y1);
    else l = mod(y2 - y1) * inv(x2 - x1);
    l = mod(l);
    const x3 = mod(l * l - x1 - x2);
    return [x3, mod(l * (x1 - x3) - y1)];
  };
  while (k > 0n) {
    if (k & 1n) [rx, ry] = add(rx, ry, ax, ay);
    [ax, ay] = add(ax, ay, ax, ay);
    k >>= 1n;
  }
  return [rx, ry];
}
const bigTo32 = (v) => {
  const hex = v.toString(16).padStart(64, '0');
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
};
async function hkdf(ikm, salt, info, len) {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt, info: typeof info === 'string' ? enc.encode(info) : info }, key, len * 8);
  return new Uint8Array(bits);
}
let vapidCache = null;
export async function vapidKeys(editPassword) {
  if (!editPassword) return null;
  if (vapidCache && vapidCache.seed === editPassword) return vapidCache;
  const order = BigInt('0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551');
  let scalar = null;
  for (let i = 0; i < 100 && !scalar; i++) {
    const cand = await hkdf(enc.encode(editPassword), enc.encode('mood-diary-vapid-salt'), 'vapid-keypair-' + i, 32);
    const v = BigInt('0x' + [...cand].map((b) => b.toString(16).padStart(2, '0')).join(''));
    if (v > 0n && v < order) scalar = cand;
  }
  const k = BigInt('0x' + [...scalar].map((b) => b.toString(16).padStart(2, '0')).join(''));
  const [x, y] = pointMul(k);
  const pub = concat(new Uint8Array([4]), bigTo32(x), bigTo32(y));
  vapidCache = { seed: editPassword, scalar, pub, x: bigTo32(x), y: bigTo32(y), publicKey: b64u(pub) };
  return vapidCache;
}
async function vapidJwt(vapid, endpoint) {
  const aud = new URL(endpoint).origin;
  const header = b64u(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const payload = b64u(enc.encode(JSON.stringify({
    aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: 'mailto:zuizuiy0039@gmail.com',
  })));
  const unsigned = header + '.' + payload;
  const key = await crypto.subtle.importKey('jwk',
    { kty: 'EC', crv: 'P-256', x: b64u(vapid.x), y: b64u(vapid.y), d: b64u(vapid.scalar) },
    { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(unsigned));
  return unsigned + '.' + b64u(new Uint8Array(sig));
}
// RFC 8291 aes128gcm encryption
async function encryptPayload(sub, payloadText) {
  const uaPublic = b64uDecode(sub.keys.p256dh);
  const authSecret = b64uDecode(sub.keys.auth);
  const eph = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, eph.privateKey, 256));
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', eph.publicKey));
  const keyInfo = concat(enc.encode('WebPush: info\0'), uaPublic, asPublic);
  const ikm = await hkdf(shared, authSecret, keyInfo, 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(ikm, salt, 'Content-Encoding: aes128gcm\0', 16);
  const nonce = await hkdf(ikm, salt, 'Content-Encoding: nonce\0', 12);
  const aesKey = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const plaintext = concat(enc.encode(payloadText), new Uint8Array([2]));
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aesKey, plaintext));
  const header = new Uint8Array(16 + 4 + 1 + asPublic.length);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, 4096);
  header[20] = asPublic.length;
  header.set(asPublic, 21);
  return concat(header, ciphertext);
}
export async function sendPush(vapid, sub, payloadText) {
  const body = await encryptPayload(sub, payloadText);
  const jwt = await vapidJwt(vapid, sub.endpoint);
  const res = await fetch(sub.endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Encoding': 'aes128gcm',
      TTL: String(7 * 24 * 3600),
      Authorization: `vapid t=${jwt}, k=${vapid.publicKey}`,
    },
    body,
  });
  return res.status;
}
