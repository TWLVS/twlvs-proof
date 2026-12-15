#!/usr/bin/env node
// TWLVS result verifier: rechecks finished games from public data only.
// (Public copy of scripts/verify.mjs in the TWLVS site repo; the two are kept in step.)
//
//   node verifier/verify.mjs 1-20261213-001            one game (twlvs.live)
//   node verifier/verify.mjs --day 2026-12-13          every game on a League Time date
//   node verifier/verify.mjs --sandbox --day 2026-12-06   the sandbox (dev.twlvs.live) instead
//   options: --sandbox, --proof-ref sandbox|main, --supabase-url, --key, --json
//   (default: production, proof branch main; --sandbox switches all three to the sandbox)
//
// Follows "How to verify a game" in docs/rule-v1.md, using the rule v1
// reference code (rule-v1/twlvs_rule_v1.mjs) unchanged:
//   1. game ID -> date and slot
//   2. the commitment file in TWLVS/twlvs-proof was committed before kickoff
//   3. SHA-256 of the published ANU value equals the slot's committed hash
//   4-5. each quarter's drand quicknet round, fetched from drand (not from TWLVS),
//        has a valid BLS signature and randomness = SHA-256(signature)
//   6-7. recompute the 8 quarter scores and both totals, and compare with the result
// Reads: the website's read API (web_verify, with the public publishable key),
// raw files and commit dates from GitHub, and drand's public API. No secrets.
//
// Exit code: 0 all match, 1 any mismatch, 2 nothing checkable or an error.

import { quarterRound, quarterScore, anuCommitment } from "../rule-v1/twlvs_rule_v1.mjs";
import { fetchRound } from "./drand.js";

// Public values, as in wrangler.jsonc (top level = production, env.dev = sandbox).
export const PRODUCTION = {
  supabaseUrl: "https://ydnxjvtesqkezpaijmyk.supabase.co",
  key: "sb_publishable_99B8-VCIs8pyeA-_twzWIA_dftW639U",
  proofRef: "main",
};
export const SANDBOX = {
  supabaseUrl: "https://uoxsghtwomtbfitlrwww.supabase.co",
  key: "sb_publishable_5bKHVshIEsnu8qVPxyeJxA_vS4l_rzZ",
  proofRef: "sandbox",
};
const PROOF_REPO = "TWLVS/twlvs-proof";

export function parseGameId(gameId) {
  const m = /^1-(\d{4})(\d{2})(\d{2})-(\d{3})$/.exec(gameId);
  if (!m) throw new Error(`Not a game ID: ${gameId} (expected 1-YYYYMMDD-nnn)`);
  const slot = Number(m[4]);
  if (slot < 1 || slot > 288) throw new Error(`Slot ${slot} is outside 1-288`);
  return { date: `${m[1]}-${m[2]}-${m[3]}`, slot };
}

export class PublicSources {
  constructor({ supabaseUrl, key, proofRef }, fetchImpl = fetch) {
    Object.assign(this, { supabaseUrl, key, proofRef, fetchImpl });
    this.files = new Map();
  }
  async json(url, headers = {}) {
    const res = await this.fetchImpl(url, { headers, signal: AbortSignal.timeout(20000) });
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    return res.json();
  }
  api(path) {
    return this.json(`${this.supabaseUrl}/rest/v1/${path}`, { apikey: this.key });
  }
  async verifyRow(gameId) {
    const rows = await this.api(`web_verify?game_id=eq.${encodeURIComponent(gameId)}`);
    return rows[0] ?? null;
  }
  async gameIdsOn(date) {
    const rows = await this.api(`web_verify?select=game_id&game_id=like.1-${date.replaceAll("-", "")}-*&order=game_id`);
    return rows.map((r) => r.game_id);
  }
  // The commitment file and the time of the commit that added it (files are never edited).
  commitmentFile(date) {
    if (!this.files.has(date)) {
      const path = `commitments/${date.slice(0, 4)}/${date}.json`;
      this.files.set(date, (async () => {
        const file = await this.json(`https://raw.githubusercontent.com/${PROOF_REPO}/${this.proofRef}/${path}`);
        const commits = await this.json(
          `https://api.github.com/repos/${PROOF_REPO}/commits?path=${encodeURIComponent(path)}&sha=${encodeURIComponent(this.proofRef)}`,
          { Accept: "application/vnd.github+json", "User-Agent": "twlvs-verifier" });
        if (!commits.length) throw new Error(`No commit found for ${path} on ${this.proofRef}`);
        const first = commits[commits.length - 1];
        return { path, file, commit: first.sha, committedAt: first.commit.committer.date, commitCount: commits.length };
      })());
    }
    return this.files.get(date);
  }
  drandRound(round) {
    return fetchRound(round, { fetchImpl: this.fetchImpl });
  }
}

// Checks one game. Returns { gameId, outcome: 'match'|'mismatch'|'void'|'not-final'|'missing', checks: [...] }.
export async function verifyGame(gameId, src) {
  const checks = [];
  const check = (name, ok, detail = "") => { checks.push({ name, ok, detail }); return ok; };
  const result = (outcome, extra = {}) => ({ gameId, outcome, checks, ...extra });

  const { date, slot } = parseGameId(gameId);
  const row = await src.verifyRow(gameId);
  if (!row) return result("missing", { note: "no such game in web_verify" });
  if (row.status === "void") {
    return result("void", { note: `No result: ${row.void_reason ?? "no reason given"}${row.advanced_team_id ? `; ${row.advanced_team_id} advances` : ""}` });
  }
  if (row.status !== "final") return result("not-final", { note: `status ${row.status}; the full check is available when the game ends` });
  if (!row.anu_sha256) return result("missing", { note: "final, but it has no ANU commitment: it wasn't scored under rule v1" });
  if (!row.anu_value) return result("not-final", { note: "final, but its ANU value isn't released yet (usually within a minute)" });

  // Step 2: the commitment existed before kickoff.
  const proof = await src.commitmentFile(date);
  const entry = proof.file.commitments?.find((c) => c.slot === slot);
  check("commitment file lists this game", entry?.game_id === gameId, `${proof.path} slot ${slot}`);
  check("commitment file was never edited", proof.commitCount === 1, `${proof.commitCount} commit(s)`);
  check("committed before kickoff", new Date(proof.committedAt) < new Date(row.scheduled_start),
        `commit ${proof.commit.slice(0, 12)} at ${proof.committedAt}, kickoff ${row.scheduled_start}`);
  check("published hash matches the database's", entry?.anu_sha256 === row.anu_sha256);

  // Step 3: the ANU value matches its commitment.
  check("SHA-256 of the ANU value = committed hash", (await anuCommitment(row.anu_value)) === entry?.anu_sha256);

  // Steps 4-7.
  const published = new Map((row.quarters ?? []).map((q) => [Number(q.quarter), q]));
  const total = { home: 0, away: 0 };
  for (let q = 1; q <= 4; q++) {
    const round = quarterRound(gameId, q);
    const pub = published.get(q);
    check(`Q${q} uses round ${round}`, Number(pub?.drand_round) === round, pub ? `published round ${pub.drand_round}` : "quarter not published");
    const r = await src.drandRound(round);
    if (r.missing) { check(`Q${q} round ${round} from drand, BLS signature valid`, false, r.errors.join("; ")); continue; }
    check(`Q${q} round ${round} from drand, BLS signature valid`, true);
    check(`Q${q} randomness matches drand's`, pub?.drand_randomness === r.randomness);
    // Away first, home second, as on the site (Decision Log, 14 Dec 2026).
    for (const side of ["away", "home"]) {
      const score = await quarterScore(gameId, side, q, row.anu_value, r.randomness);
      total[side] += score;
      check(`Q${q} ${side} ${score}`, Number(pub?.[side]) === score, `published ${pub?.[side]}`);
    }
  }
  check(`final ${total.away}-${total.home} (away-home)`, Number(row.home_score) === total.home && Number(row.away_score) === total.away,
        `published ${row.away_score}-${row.home_score}`);
  const late = (row.quarters ?? []).filter((q) => q.revealed_late).map((q) => `Q${q.quarter}`);
  return result(checks.every((c) => c.ok) ? "match" : "mismatch",
                { score: `${total.away}-${total.home}`, revealedLate: late });
}

function parseArgs(argv) {
  const opts = { ...(argv.includes("--sandbox") ? SANDBOX : PRODUCTION), json: false, day: null, gameIds: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--sandbox") continue;
    else if (a === "--day") opts.day = argv[++i];
    else if (a === "--proof-ref") opts.proofRef = argv[++i];
    else if (a === "--supabase-url") opts.supabaseUrl = argv[++i];
    else if (a === "--key") opts.key = argv[++i];
    else if (a === "--json") opts.json = true;
    else if (a.startsWith("-")) throw new Error(`Unknown option ${a}`);
    else opts.gameIds.push(a);
  }
  if (opts.day && !/^\d{4}-\d{2}-\d{2}$/.test(opts.day)) throw new Error("--day needs YYYY-MM-DD");
  if (!opts.day && !opts.gameIds.length) throw new Error("Give a game ID or --day YYYY-MM-DD");
  return opts;
}

export async function main(argv, out = console.log) {
  const opts = parseArgs(argv);
  const src = new PublicSources(opts);
  const ids = opts.day ? await src.gameIdsOn(opts.day) : opts.gameIds;
  if (!ids.length) { out(`No games found for ${opts.day}`); return 2; }
  const results = [];
  for (const id of ids) {
    let r;
    try { r = await verifyGame(id, src); } catch (e) { r = { gameId: id, outcome: "error", note: e.message, checks: [] }; }
    results.push(r);
    if (!opts.json) {
      const label = { match: "MATCH", mismatch: "MISMATCH", void: "NO RESULT", "not-final": "NOT FINAL", missing: "NOT FOUND", error: "ERROR" }[r.outcome];
      out(`${label.padEnd(9)} ${id}${r.score ? `  ${r.score}` : ""}${r.revealedLate?.length ? `  (revealed late: ${r.revealedLate.join(", ")})` : ""}${r.note ? `  ${r.note}` : ""}`);
      for (const c of r.checks.filter((c) => !c.ok)) out(`          failed: ${c.name}${c.detail ? ` (${c.detail})` : ""}`);
    }
  }
  const count = (o) => results.filter((r) => r.outcome === o).length;
  const summary = { checked: results.length, match: count("match"), mismatch: count("mismatch"), void: count("void"),
                    notFinal: count("not-final"), missing: count("missing"), error: count("error"), proofRef: opts.proofRef };
  if (opts.json) out(JSON.stringify({ summary, results }, null, 2));
  else out(`\nScores are away-home. ${summary.match} match, ${summary.mismatch} mismatch, ${summary.void} no result, ${summary.notFinal} not final, ${summary.missing + summary.error} not checked (proof branch: ${opts.proofRef})`);
  if (summary.mismatch) return 1;
  return summary.match ? 0 : 2;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (e) => { console.error(e.message); process.exit(2); });
}
