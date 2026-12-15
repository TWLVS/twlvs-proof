// cd verifier && npm ci && npm test
// The verifier against the rule v1 test vectors, with every source faked
// offline: web_verify rows, the twlvs-proof file and commit, and drand (real
// quicknet rounds saved in drand_rounds.json, so BLS checks are real).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { verifyGame, PublicSources, parseGameId, main, SANDBOX, PRODUCTION } from "../verify.mjs";

const tv = JSON.parse(readFileSync(new URL("../../rule-v1/test_vectors.json", import.meta.url)));
const { rounds } = JSON.parse(readFileSync(new URL("./drand_rounds.json", import.meta.url)));

function rowFor(g, patch = {}) {
  const { slot } = parseGameId(g.game_id);
  return {
    game_id: g.game_id, status: "final",
    scheduled_start: new Date(Date.UTC(2026, 10, 22, 8) + (slot - 1) * 300000).toISOString(),
    home_score: g.final.home, away_score: g.final.away,
    anu_sha256: g.anu_sha256, anu_value: g.anu_value, published_commit: "c0ffee".padEnd(40, "0"),
    quarters: g.quarters.map((q) => ({ quarter: q.quarter, home: q.home, away: q.away, drand_round: q.round,
                                       drand_randomness: q.drand_randomness, revealed_late: false })),
    void_reason: null, advanced_team_id: null, ...patch,
  };
}

function fakeWorld({ rows, committedAt = "2026-11-15T08:05:12Z", commits = 1, file } = {}) {
  const byId = new Map(rows.map((r) => [r.game_id, r]));
  const commitmentFile = file ?? {
    rule: "twlvs-rule-v1", league_date: "2026-11-22", source: "anu-quantum-numbers", fetched_at_utc: "2026-11-15T08:05:10Z",
    commitments: tv.games.map((g) => ({ slot: parseGameId(g.game_id).slot, game_id: g.game_id, anu_sha256: g.anu_sha256 })),
  };
  const urls = [];
  const fetchImpl = async (url, init = {}) => {
    urls.push(url);
    const u = new URL(url);
    if (u.host === "uoxsghtwomtbfitlrwww.supabase.co") {
      assert.equal(init.headers.apikey, SANDBOX.key);
      const id = u.searchParams.get("game_id");
      if (id.startsWith("eq.")) return Response.json(byId.has(id.slice(3)) ? [byId.get(id.slice(3))] : []);
      return Response.json(rows.map((r) => ({ game_id: r.game_id })));
    }
    if (u.host === "raw.githubusercontent.com") {
      assert.equal(u.pathname, "/TWLVS/twlvs-proof/sandbox/commitments/2026/2026-11-22.json");
      return Response.json(commitmentFile);
    }
    if (u.host === "api.github.com") {
      return Response.json(Array.from({ length: commits }, (_, i) => ({ sha: `${i}`.padEnd(40, "a"), commit: { committer: { date: committedAt } } })));
    }
    const round = Number(u.pathname.split("/").pop());
    return rounds[round] ? Response.json(rounds[round]) : new Response("", { status: 404 });
  };
  return { src: new PublicSources(SANDBOX, fetchImpl), urls };
}

test("both test-vector games match: 8-5 and 7-9, with real BLS checks", async () => {
  const { src, urls } = fakeWorld({ rows: tv.games.map((g) => rowFor(g)) });
  for (const g of tv.games) {
    const r = await verifyGame(g.game_id, src);
    assert.equal(r.outcome, "match", JSON.stringify(r.checks.filter((c) => !c.ok)));
    assert.equal(r.score, `${g.final.away}-${g.final.home}`);
    assert.equal(r.checks.filter((c) => /BLS signature valid/.test(c.name)).length, 4);
  }
  assert.ok(urls.some((u) => u.startsWith("https://api.drand.sh/")), "drand is read directly, not from TWLVS");
});

test("a wrong published score is a mismatch", async () => {
  const g = tv.games[0];
  const bad = rowFor(g, { home_score: 9 });
  bad.quarters[2] = { ...bad.quarters[2], home: 0 };
  const r = await verifyGame(g.game_id, fakeWorld({ rows: [bad] }).src);
  assert.equal(r.outcome, "mismatch");
  const failed = r.checks.filter((c) => !c.ok).map((c) => c.name);
  assert.deepEqual(failed, ["Q3 home 3", "final 5-8 (away-home)"]);
});

test("an ANU value that doesn't match the commitment is a mismatch", async () => {
  const g = tv.games[0];
  const r = await verifyGame(g.game_id, fakeWorld({ rows: [rowFor(g, { anu_value: tv.games[1].anu_value })] }).src);
  assert.equal(r.outcome, "mismatch");
  assert.ok(r.checks.some((c) => !c.ok && c.name.startsWith("SHA-256 of the ANU value")));
});

test("a commitment committed after kickoff, or edited, is a mismatch", async () => {
  const g = tv.games[0];
  const late = await verifyGame(g.game_id, fakeWorld({ rows: [rowFor(g)], committedAt: "2026-11-22T08:00:01Z" }).src);
  assert.ok(late.checks.some((c) => !c.ok && c.name === "committed before kickoff"));
  const edited = await verifyGame(g.game_id, fakeWorld({ rows: [rowFor(g)], commits: 2 }).src);
  assert.ok(edited.checks.some((c) => !c.ok && c.name === "commitment file was never edited"));
});

test("a published round or randomness that isn't drand's is a mismatch", async () => {
  const g = tv.games[1];
  const row = rowFor(g);
  row.quarters[0] = { ...row.quarters[0], drand_round: row.quarters[0].drand_round + 1, drand_randomness: "00".repeat(32) };
  const r = await verifyGame(g.game_id, fakeWorld({ rows: [row] }).src);
  assert.deepEqual(r.checks.filter((c) => !c.ok).map((c) => c.name), ["Q1 uses round 34205733", "Q1 randomness matches drand's"]);
});

test("void, live and unknown games are reported, not recomputed", async () => {
  const [g1, g2] = tv.games;
  const { src } = fakeWorld({ rows: [
    rowFor(g1, { status: "void", void_reason: "Random data permanently lost", home_score: null, away_score: null }),
    rowFor(g2, { status: "live", anu_value: null }),
  ] });
  assert.equal((await verifyGame(g1.game_id, src)).outcome, "void");
  assert.equal((await verifyGame(g2.game_id, src)).outcome, "not-final");
  assert.equal((await verifyGame("1-20261122-100", src)).outcome, "missing");
  assert.throws(() => parseGameId("g1-20261122-001"), /Not a game ID/);
});

test("--day checks every game and exits 0 only when all match", async () => {
  const origFetch = globalThis.fetch;
  const lines = [];
  globalThis.fetch = fakeWorld({ rows: tv.games.map((g) => rowFor(g)) }).src.fetchImpl;
  try {
    assert.equal(await main(["--sandbox", "--day", "2026-11-22"], (l) => lines.push(l)), 0);
    assert.match(lines.join("\n"), /MATCH {5}1-20261122-001 {2}5-8/);
    assert.match(lines.join("\n"), /2 match, 0 mismatch/);
    globalThis.fetch = fakeWorld({ rows: [rowFor(tv.games[0], { away_score: 6 })] }).src.fetchImpl;
    assert.equal(await main(["--sandbox", "1-20261122-001"], () => {}), 1);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("defaults to production (twlvs.live, proof branch main); --sandbox switches", async () => {
  const origFetch = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (url, init) => { seen.push({ url, key: init?.headers?.apikey }); return Response.json([]); };
  try {
    const lines = [];
    assert.equal(await main(["1-20261213-001"], (l) => lines.push(l)), 2);
    assert.ok(seen[0].url.startsWith(`${PRODUCTION.supabaseUrl}/rest/v1/web_verify`));
    assert.equal(seen[0].key, PRODUCTION.key);
    assert.match(lines.join("\n"), /proof branch: main/);
    seen.length = 0;
    assert.equal(await main(["--sandbox", "1-20261213-001"], () => {}), 2);
    assert.ok(seen[0].url.startsWith(`${SANDBOX.supabaseUrl}/rest/v1/web_verify`));
  } finally {
    globalThis.fetch = origFetch;
  }
});
