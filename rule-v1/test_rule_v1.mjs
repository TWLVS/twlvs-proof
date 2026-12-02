// Checks rule v1 against test_vectors.json, or against another file in the same shape:
//   node rule-v1/test_rule_v1.mjs [path/to/file.json]
// (e.g. the evidence JSON downloaded from a Verify Result page).
import { readFileSync } from "node:fs";
import { quarterRound, quarterScore, quarterHash, anuCommitment } from "./twlvs_rule_v1.mjs";
const file = process.argv[2] ?? new URL("./test_vectors.json", import.meta.url);
const tv = JSON.parse(readFileSync(file));
let checked = 0;
for (const g of tv.games) {
  if (!g.final) { console.log(`skipped ${g.game_id}: no final score (No result, or not finished)`); continue; }
  if ((await anuCommitment(g.anu_value)) !== g.anu_sha256) throw new Error("commitment " + g.game_id);
  const tot = { home: 0, away: 0 };
  for (const r of g.quarters) {
    if (quarterRound(g.game_id, r.quarter) !== r.round) throw new Error("round " + g.game_id);
    for (const side of ["home", "away"]) {
      const s = await quarterScore(g.game_id, side, r.quarter, g.anu_value, r.drand_randomness);
      if (s !== r[side]) throw new Error(`score ${g.game_id} ${side} q${r.quarter}`);
      const h = await quarterHash(g.game_id, side, r.quarter, g.anu_value, r.drand_randomness);
      if (r[`${side}_hash`] && r[`${side}_hash`] !== h) throw new Error(`hash ${g.game_id} ${side} q${r.quarter}`);
      tot[side] += s;
    }
  }
  if (tot.home !== g.final.home || tot.away !== g.final.away) throw new Error("final " + g.game_id);
  checked++;
}
if (!checked) throw new Error("no finished games to check");
console.log(`rule v1 test vectors: all pass (${checked} game${checked === 1 ? "" : "s"})`);
