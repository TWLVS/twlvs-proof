# TWLVS verifier

Rechecks finished TWLVS games from public data only, following "How to verify a game" in `docs/rule-v1.md`. It needs no account, key or secret, and it doesn't trust TWLVS for anything it can check elsewhere:

1. The game's ANU commitment is in this repo's `commitments/` file for its date, committed once and before kickoff.
2. SHA-256 of the released ANU value equals that commitment.
3. Each quarter's drand quicknet round is fetched from drand's own relays, and its BLS signature is checked against the quicknet public key.
4. The eight quarter scores and the final score are recomputed with the rule v1 reference code (`rule-v1/twlvs_rule_v1.mjs`) and compared with the published result.

## Run it

Needs Node.js 18 or later.

```bash
cd verifier
npm ci
node verify.mjs 1-20261213-001            # one game on twlvs.live
node verify.mjs --day 2026-12-13          # every game on a League Time date
node verify.mjs --day 2026-12-13 --json   # machine-readable
```

Each game prints `MATCH`, `MISMATCH`, `NO RESULT` (a void game), `NOT FINAL` or `NOT FOUND`. The exit code is 0 when every game checked matches, 1 if any mismatch, 2 if nothing could be checked.

`--sandbox` checks TWLVS's test site and the `sandbox` branch of this repo instead. Test games there are not real results.

## Check a downloaded file

A Verify Result page's evidence download can be rechecked offline (scores and commitment only, no network):

```bash
node rule-v1/test_rule_v1.mjs path/to/evidence.json
python3 rule-v1/test_rule_v1.py path/to/evidence.json
```

## Tests

```bash
cd verifier && npm ci && npm test
```

The tests use saved real quicknet rounds, so the BLS checks are real, and every other source is faked offline.
