#!/usr/bin/env node --experimental-strip-types
// Headless end-to-end: a full WAGERED chess game over Hydra, using the exact
// same lib the UI uses. GREEN = the game is playable and the money is real.
//
//   ensure head open → both players deposit → game-start (2-sig) locks 2×stake
//   into the Aiken escrow → Fool's mate (4 moves, each an L2 script tx)
//   → chess.js declares black-wins → SETTLE (2-of-2) pays bob the pot
//   → Close → Fanout → verify L1 deltas: alice -stake, bob +stake.
import { webcrypto } from "node:crypto";
import { HydraNode, lovelaceAt } from "../src/lib/hydra.ts";
import { L1 } from "../src/lib/l1.ts";
import { devnetWallet, asEnvelope } from "../src/lib/wallet.ts";
import { escrowAddress, findEscrow } from "../src/lib/escrow.ts";
import { chessRules } from "../src/lib/rules.ts";
import {
  ensureHeadOpen, depositStake, buildGameStartFromSnapshot, submitAndAwait,
  playMove, buildSettleFromSnapshot, closeAndFanout, type GameConfig,
} from "../src/lib/flows.ts";
import { DEVNET_KEYS } from "../src/generated/devnetKeys.ts";

const log = (m: string) => console.log(`▸ ${m}`);
// note: explicit function-type annotation on the const enables TS control-flow
// narrowing after `fail(...)` calls (never-returning CFA)
const fail: (m: string) => never = (m) => { console.error(`✗ RED: ${m}`); process.exit(1); };

const STAKE = 10_000_000; // 10 tADA each — pot 20

const aliceNode = new HydraNode("http://127.0.0.1:4001");
const bobNode = new HydraNode("http://127.0.0.1:4002");
const l1 = new L1("http://127.0.0.1:1442", "http://127.0.0.1:1337");

const white = await devnetWallet(DEVNET_KEYS.white.skeyCbor); // alice
const black = await devnetWallet(DEVNET_KEYS.black.skeyCbor); // bob
log(`white(alice) ${white.address.slice(0, 24)}… pkh ${white.pkh.slice(0, 12)}…`);
log(`black(bob)   ${black.address.slice(0, 24)}… pkh ${black.pkh.slice(0, 12)}…`);
log(`escrow       ${escrowAddress}`);

await Promise.all([aliceNode.connect(), bobNode.connect()]);

const l1Before = { alice: await l1.lovelaceAt(white.address), bob: await l1.lovelaceAt(black.address) };
log(`L1 before: alice ${l1Before.alice / 1e6} ADA, bob ${l1Before.bob / 1e6} ADA`);

log("ensuring head open…");
await ensureHeadOpen(aliceNode);
const { loadCostModels } = await import("../src/lib/escrow.ts");
await loadCostModels(() => aliceNode.protocolParameters());

log("deposits…");
await depositStake(aliceNode, l1, white, STAKE);
await depositStake(bobNode, l1, black, STAKE);
log("both players funded in-head ✓");

const gameId = Array.from(webcrypto.getRandomValues(new Uint8Array(8)))
  .map((b) => b.toString(16).padStart(2, "0")).join("");
const cfg: GameConfig = {
  gameId, stake: STAKE,
  whiteAddress: white.address, blackAddress: black.address,
  whitePkh: white.pkh, blackPkh: black.pkh,
};
log(`game ${gameId}, stake ${STAKE / 1e6} ADA each`);

log("game-start: build (white) → sign white → sign black → submit…");
const unsignedStart = await buildGameStartFromSnapshot(aliceNode, cfg);
const half = await white.signTx(unsignedStart, true);
const full = await black.signTx(half, true);
const started = await submitAndAwait(bobNode, full, gameId, (e) => e !== null, "escrow UTxO created");
if (!started || started.lovelace !== 2 * STAKE) fail(`escrow wrong: ${JSON.stringify(started)}`);
log(`★ escrow live with pot ${started.lovelace / 1e6} ADA, white to move`);

// Fool's mate: 1.f3 e5 2.g4 Qh4#
const moves: Array<[HydraNode, typeof white, "white" | "black", string, string]> = [
  [aliceNode, white, "white", "f2", "f3"],
  [bobNode,   black, "black", "e7", "e5"],
  [aliceNode, white, "white", "g2", "g4"],
  [bobNode,   black, "black", "d8", "h4"],
];
let lastState = started.state;
for (const [node, wallet, side, from, to] of moves) {
  const t = Date.now();
  lastState = await playMove(node, wallet, side, gameId, from, to);
  log(`move ${from}→${to} confirmed in-head (${Date.now() - t}ms) — fen: ${lastState.fen.split(" ")[0]}`);
}

const result = chessRules.outcome(lastState.fen);
if (!result || result.kind !== "black-wins") fail(`expected black-wins by mate, got ${JSON.stringify(result)}`);
log(`♛ ${result.kind} by ${result.reason}`);

log("SETTLE: build (black/winner) → sign black → sign white → submit…");
const unsignedSettle = await buildSettleFromSnapshot(bobNode, cfg, result, black.address);
const settleHalf = await black.signTx(unsignedSettle, true);
const settleFull = await white.signTx(settleHalf, true);
await submitAndAwait(bobNode, settleFull, gameId, (e) => e === null, "escrow spent (pot paid)");
const postSettle = await bobNode.snapshotUtxo();
log(`pot paid in-head: bob now holds ${lovelaceAt(postSettle, black.address) / 1e6} ADA in-head`);

log("Close → Fanout…");
await closeAndFanout(aliceNode);

const l1After = { alice: await l1.lovelaceAt(white.address), bob: await l1.lovelaceAt(black.address) };
log(`L1 after:  alice ${l1After.alice / 1e6} ADA, bob ${l1After.bob / 1e6} ADA`);
const dA = l1After.alice - l1Before.alice;
const dB = l1After.bob - l1Before.bob;
if (dA !== -STAKE) fail(`alice delta ${dA} ≠ ${-STAKE}`);
if (dB !== STAKE) fail(`bob delta ${dB} ≠ ${STAKE}`);

console.log(`\n✅ GREEN: full wagered chess game on Hydra — bob won ${STAKE / 1e6} ADA from alice, settled on L1.`);
process.exit(0);
