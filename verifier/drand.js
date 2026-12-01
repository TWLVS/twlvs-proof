// drand quicknet rounds, as rule v1 fixes them (docs/rule-v1.md, constants).
// A round is used only if its BLS signature verifies against the quicknet
// public key and its randomness is SHA-256 of the signature.

import { bls12_381 as bls } from "@noble/curves/bls12-381";

export const CHAIN_HASH = "52db9ba70e0cc0f6eaf7803dd07447a1f5477735fd3f661792ba94600c84e971";
export const PUBLIC_KEY =
  "83cf0f2896adee7eb8b5f01fcad3912212c437e0073e911fb90022d3e760183c8c4b450b6a0a6c3ac6a5776a2d1064510d1fec758c921cc22b0e17e63aaf4bcb5ed66304de9cf809bd274ca73bab4af5a6e9c76a4bc09e76eae8991ef5ece45a";
export const GENESIS = 1692803367;
export const PERIOD = 3;
// Scheme bls-unchained-g1-rfc9380: signatures on G1, message = SHA-256(round as 8-byte big-endian).
const DST = "BLS_SIG_BLS12381G1_XMD:SHA-256_SSWU_RO_NUL_";

export const RELAYS = [
  "https://api.drand.sh",
  "https://api2.drand.sh",
  "https://api3.drand.sh",
  "https://drand.cloudflare.com",
];

// Unix seconds at which round r is published.
export const roundTime = (r) => GENESIS + (r - 1) * PERIOD;

const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const bytes = (h) => Uint8Array.from(h.match(/../g), (x) => parseInt(x, 16));
const sha256 = async (u8) => new Uint8Array(await crypto.subtle.digest("SHA-256", u8));

// Throws unless the round checks out completely.
export async function verifyRound({ round, randomness, signature }) {
  if (!/^[0-9a-f]{96}$/.test(signature)) throw new Error(`round ${round}: signature is not 48 bytes of hex`);
  if (hex(await sha256(bytes(signature))) !== randomness) {
    throw new Error(`round ${round}: randomness is not SHA-256 of the signature`);
  }
  const msg = new Uint8Array(8);
  new DataView(msg.buffer).setBigUint64(0, BigInt(round));
  const point = bls.G1.hashToCurve(await sha256(msg), { DST });
  if (!bls.verifyShortSignature(signature, point, PUBLIC_KEY)) {
    throw new Error(`round ${round}: BLS signature does not verify against the quicknet public key`);
  }
}

// Fetches round r from the first relay that serves it, and verifies it.
// Returns null if no relay has it yet (too early, or drand is down).
export async function fetchRound(r, { fetchImpl = fetch, timeoutMs = 4000 } = {}) {
  const errors = [];
  for (const relay of RELAYS) {
    try {
      const res = await fetchImpl(`${relay}/${CHAIN_HASH}/public/${r}`, { signal: AbortSignal.timeout(timeoutMs) });
      if (!res.ok) { errors.push(`${relay}: HTTP ${res.status}`); continue; }
      const body = await res.json();
      const out = {
        round: Number(body.round),
        randomness: String(body.randomness).toLowerCase(),
        signature: String(body.signature).toLowerCase(),
      };
      if (out.round !== r) { errors.push(`${relay}: returned round ${out.round}`); continue; }
      await verifyRound(out);
      return out;
    } catch (e) {
      errors.push(`${relay}: ${e.message}`);
    }
  }
  return { missing: true, errors };
}
