/**
 * Builds the exact byte structures a browser authenticator sends for
 * WebAuthn ceremonies, with real WebCrypto keys — shared by the passkey
 * unit tests and the route tests.
 */
import { b64urlDecode, b64urlEncode } from '../server/passkeys.js';

export const RP_ID = 'tinyloops.app';
export const ORIGIN = 'https://tinyloops.app';
export const CHALLENGE = b64urlEncode(new TextEncoder().encode('x'.repeat(32)));

export const utf8 = (s) => new TextEncoder().encode(s);

export async function sha256(bytes) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
}

export function clientData(type, challenge = CHALLENGE, origin = ORIGIN) {
  return b64urlEncode(utf8(JSON.stringify({ type, challenge, origin })));
}

/** authenticatorData: sha256(rpId) ‖ flags ‖ 4-byte counter. */
// flags default to UP | UV (0x01 | 0x04): what a real Face ID / PIN prompt reports
export async function authData({ rpId = RP_ID, flags = 0x05, counter = 0 } = {}) {
  const out = new Uint8Array(37);
  out.set(await sha256(utf8(rpId)));
  out[32] = flags;
  new DataView(out.buffer).setUint32(33, counter);
  return b64urlEncode(out);
}

/** WebCrypto signs raw r||s; the wire format is DER — encode like a browser. */
export function rawToDer(raw) {
  const int = (bytes) => {
    let i = 0;
    while (i < bytes.length - 1 && bytes[i] === 0) i++;
    let v = bytes.slice(i);
    if (v[0] & 0x80) v = new Uint8Array([0, ...v]);
    return new Uint8Array([0x02, v.length, ...v]);
  };
  const r = int(raw.slice(0, 32));
  const s = int(raw.slice(32));
  return new Uint8Array([0x30, r.length + s.length, ...r, ...s]);
}

export async function makeCredential(alg = -7) {
  const pair = await crypto.subtle.generateKey(
    alg === -7
      ? { name: 'ECDSA', namedCurve: 'P-256' }
      : { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048,
          publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true, ['sign', 'verify']);
  const spki = new Uint8Array(await crypto.subtle.exportKey('spki', pair.publicKey));
  return {
    alg,
    privateKey: pair.privateKey,
    publicKey: btoa(String.fromCharCode(...spki)),
  };
}

export async function makeAssertion(cred, userId, {
  challenge = CHALLENGE, origin = ORIGIN, rpId = RP_ID, counter = 0, tamper = false,
} = {}) {
  const cdj = clientData('webauthn.get', challenge, origin);
  const ad = await authData({ rpId, counter });
  const adBytes = b64urlDecode(ad);
  const cdHash = await sha256(b64urlDecode(cdj));
  const signed = new Uint8Array([...adBytes, ...cdHash]);
  if (tamper) signed[0] ^= 0xff;
  // ES256 travels as DER; RS256 signatures are used as-is
  const sig = new Uint8Array(await crypto.subtle.sign(
    cred.alg === -7 ? { name: 'ECDSA', hash: 'SHA-256' } : 'RSASSA-PKCS1-v1_5',
    cred.privateKey, signed));
  return {
    id: 'cred-1',
    clientDataJSON: cdj,
    authenticatorData: ad,
    signature: b64urlEncode(cred.alg === -7 ? rawToDer(sig) : sig),
    userHandle: b64urlEncode(utf8(userId)),
  };
}
