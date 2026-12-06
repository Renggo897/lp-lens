// Minimal Solana helpers: base58, PDA derivation, Metaplex metadata parsing.
// Zero-dependency (BigInt + node:crypto only).

const crypto = require('crypto');

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

function b58decode(s) {
  let n = 0n;
  for (const ch of s) {
    const i = B58.indexOf(ch);
    if (i < 0) throw new Error('bad base58');
    n = n * 58n + BigInt(i);
  }
  let hex = n.toString(16);
  if (hex.length % 2) hex = '0' + hex;
  let bytes = Buffer.from(hex, 'hex');
  const pad = s.match(/^1*/)[0].length;
  if (pad) bytes = Buffer.concat([Buffer.alloc(pad), bytes]);
  return bytes;
}

// ed25519 curve constants for the off-curve check (PDA derivation).
const P = 2n ** 255n - 19n;
const D = (() => {
  // d = -121665 * inv(121666) mod p
  const mod = (a) => ((a % P) + P) % P;
  const inv = (a) => powmod(a, P - 2n);
  return mod(-121665n * inv(121666n));
})();

function powmod(base, exp) {
  let r = 1n, b = ((base % P) + P) % P, e = exp;
  while (e > 0n) {
    if (e & 1n) r = (r * b) % P;
    b = (b * b) % P;
    e >>= 1n;
  }
  return r;
}

// Is a 32-byte little-endian string a valid ed25519 point? (libsodium-style
// check: y < p, top bit is x sign, and x^2 = (y^2-1)/(d*y^2+1) must be square.)
function isOnCurve(bytes) {
  if (bytes.length !== 32) return false;
  const yBytes = Buffer.from(bytes);
  yBytes[31] &= 0x7f;
  const y = BigInt('0x' + Buffer.from(yBytes).reverse().toString('hex'));
  if (y >= P) return false;
  const y2 = (y * y) % P;
  const num = (y2 - 1n + P) % P;
  const den = (D * y2 + 1n) % P;
  const x2 = (num * powmod(den, P - 2n)) % P;
  if (x2 === 0n) return true;
  // Legendre symbol: x2 is a square iff x2^((p-1)/2) == 1
  return powmod(x2, (P - 1n) / 2n) === 1n;
}

function createProgramAddress(seeds, programId) {
  const h = crypto.createHash('sha256');
  for (const s of seeds) h.update(s);
  h.update(programId);
  h.update('ProgramDerivedAddress');
  const out = h.digest();
  if (isOnCurve(out)) throw new Error('on curve');
  return out;
}

function findProgramAddress(seeds, programId) {
  for (let bump = 255; bump >= 0; bump--) {
    try {
      return createProgramAddress([...seeds, Buffer.from([bump])], programId);
    } catch (_) { /* on curve, try next bump */ }
  }
  throw new Error('no PDA');
}

const METAPLEX_PROGRAM = b58decode('metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s');

// Metaplex Token Metadata PDA for a mint: seeds ["metadata", program, mint].
function metadataPda(mintAddress) {
  return findProgramAddress([Buffer.from('metadata'), METAPLEX_PROGRAM, b58decode(mintAddress)], METAPLEX_PROGRAM);
}

// Parse name + symbol out of a Metaplex Metadata account buffer.
// Layout: key(1) updateAuthority(32) mint(32) nameLen(u32le) name(32 padded)
//         symbolLen(u32le) symbol(10 padded) ...
function parseMetadata(buf) {
  if (!buf || buf.length < 1 + 32 + 32 + 4) return null;
  let off = 1 + 32 + 32;
  const nameLen = buf.readUInt32LE(off); off += 4;
  if (nameLen > 40 || off + nameLen + 4 > buf.length) return null;
  const name = buf.slice(off, off + nameLen).toString('utf8').replace(/[\x00 ]+$/, '');
  off += nameLen;
  const symLen = buf.readUInt32LE(off); off += 4;
  if (symLen > 20 || off + symLen > buf.length) return null;
  const symbol = buf.slice(off, off + symLen).toString('utf8').replace(/[\x00 ]+$/, '');
  return { name: name || null, symbol: symbol || null };
}

function b58encode(buf) {
  let n = 0n;
  for (const b of buf) n = n * 256n + BigInt(b);
  let s = '';
  while (n > 0n) { const r = n % 58n; n /= 58n; s = B58[Number(r)] + s; }
  let pad = 0;
  while (pad < buf.length && buf[pad] === 0) pad++;
  return '1'.repeat(pad) + s;
}

module.exports = { b58decode, b58encode, findProgramAddress, metadataPda, parseMetadata };
