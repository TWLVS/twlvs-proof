// TWLVS rule v1 reference implementation for browsers and Node 18+ (Web Crypto).
export const RULE = "twlvs-rule-v1", GENESIS = 1692803367, PERIOD = 3;
const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const bytes = (h) => Uint8Array.from(h.match(/../g), (x) => parseInt(x, 16));
export function slotStart(gameId) {
  const [, ymd, slot] = gameId.split("-");
  return Date.UTC(+ymd.slice(0, 4), +ymd.slice(4, 6) - 1, +ymd.slice(6), 8) / 1000 + (+slot - 1) * 300;
}
export const quarterRound = (gameId, q) => Math.floor((slotStart(gameId) + q * 60 - GENESIS) / PERIOD) + 2;
export const anuCommitment = async (anuHex) => hex(await crypto.subtle.digest("SHA-256", bytes(anuHex)));
// The exact text that is hashed for one side of one quarter.
export const quarterMessage = (gameId, side, q, anuHex, drandRandomnessHex) =>
  `${RULE}|${gameId}|${side}|${q}|${anuHex.toLowerCase()}|${drandRandomnessHex.toLowerCase()}`;
// SHA-256 of that text (UTF-8), as 64 lowercase hex characters.
export const quarterHash = async (gameId, side, q, anuHex, drandRandomnessHex) =>
  hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(quarterMessage(gameId, side, q, anuHex, drandRandomnessHex))));
// Goals (0-3) = the first 2 bits of the hash.
export async function quarterScore(gameId, side, q, anuHex, drandRandomnessHex) {
  const h = await quarterHash(gameId, side, q, anuHex, drandRandomnessHex);
  return parseInt(h.slice(0, 2), 16) >> 6;
}
