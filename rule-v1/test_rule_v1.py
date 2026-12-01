"""Checks rule v1 against test_vectors.json, or another file in the same shape:
    python3 rule-v1/test_rule_v1.py [path/to/file.json]"""
import json, pathlib, sys
from twlvs_rule_v1 import quarter_round, quarter_score, quarter_hash, anu_commitment
path = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else pathlib.Path(__file__).parent / "test_vectors.json"
tv = json.loads(path.read_text(encoding="utf-8"))
checked = 0
for g in tv["games"]:
    if not g.get("final"):
        print(f"skipped {g['game_id']}: no final score (No result, or not finished)")
        continue
    assert anu_commitment(g["anu_value"]) == g["anu_sha256"], ("commitment", g["game_id"])
    tot = {"home": 0, "away": 0}
    for row in g["quarters"]:
        assert quarter_round(g["game_id"], row["quarter"]) == row["round"], ("round", g["game_id"])
        for side in ("home", "away"):
            s = quarter_score(g["game_id"], side, row["quarter"], g["anu_value"], row["drand_randomness"])
            assert s == row[side], ("score", g["game_id"], side, row["quarter"])
            if row.get(f"{side}_hash"):
                h = quarter_hash(g["game_id"], side, row["quarter"], g["anu_value"], row["drand_randomness"])
                assert h == row[f"{side}_hash"], ("hash", g["game_id"], side, row["quarter"])
            tot[side] += s
    assert tot == g["final"], (g["game_id"], tot)
    checked += 1
assert checked, "no finished games to check"
n = checked
print(f"rule v1 test vectors: all pass ({n} game{'' if n == 1 else 's'})")
