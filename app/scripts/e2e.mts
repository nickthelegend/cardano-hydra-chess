#!/usr/bin/env node --experimental-strip-types
// Headless end-to-end, TWO scenarios through the exact lib the UI uses:
//
//  A. CHECKMATE  — deposits → game-start (2-sig) → Fool's mate (4 L2 script
//     txs) → SETTLE (2-of-2) pays the winner → Close → Fanout → L1 deltas.
//  B. TIMEOUT    — fresh head → game-start with a 15s turn clock → white moves
//     → black STALLS → an early claim is REJECTED on-chain (proves in-head
//     validity-range enforcement) → past the deadline the claim SUCCEEDS →
//     Close → Fanout → L1 deltas.
//
// GREEN = the game is playable AND the pot is unfreezable.
import { webcrypto } from "node:crypto";
import { HydraNode, lovelaceAt } from "../src/lib/hydra.ts";
import { L1 } from "../src/lib/l1.ts";
import { devnetWallet, asEnvelope } from "../src/lib/wallet.ts";
import { escrowAddress, findEscrow, buildTimeout, findOwnUtxo } from "../src/lib/escrow.ts";
import { chessRules } from "../src/lib/rules.ts";
import {
  ensureHeadOpen, depositStake, buildGameStartFromSnapshot, submitAndAwait,
  playMove, buildSettleFromSnapshot, closeAndFanout, claimTimeout,
  loadChainConfig, type GameConfig,
} from "../src/lib/flows.ts";
import { DEVNET_KEYS } from "../src/generated/devnetKeys.ts";

const log = (m: string) => console.log(`▸ ${m}`);
const fail: (m: string) => never = (m) => { console.error(`✗ RED: ${m}`); process.exit(1); };
const gameId = () => Array.from(webcrypto.getRandomValues(new Uint8Array(8)))
  .map((b) => b.toString(16).padStart(2, "0")).join("");

const STAKE = 10_000_000;

const aliceNode = new HydraNode("http://127.0.0.1:4001");
const bobNode = new HydraNode("http://127.0.0.1:4002");
const l1 = new L1("http://127.0.0.1:1442", "http://127.0.0.1:1337");

const white = await devnetWallet(DEVNET_KEYS.white.skeyCbor); // alice
const black = await devnetWallet(DEVNET_KEYS.black.skeyCbor); // bob
log(`white(alice) ${white.address.slice(0, 24)}…  black(bob) ${black.address.slice(0, 24)}…`);
log(`escrow ${escrowAddress}`);

await Promise.all([aliceNode.connect(), bobNode.connect()]);
await ensureHeadOpen(aliceNode);
await loadChainConfig(aliceNode, l1);

const balances = async () => ({
  alice: await l1.lovelaceAt(white.address),
  bob: await l1.lovelaceAt(black.address),
});

async function setupGame(turnMs: number): Promise<GameConfig> {
  await ensureHeadOpen(aliceNode);
  await depositStake(aliceNode, l1, white, STAKE + 2_000_000);
  await depositStake(bobNode, l1, black, STAKE + 2_000_000);
  const cfg: GameConfig = {
    gameId: gameId(), stake: STAKE, turnMs,
    whiteAddress: white.address, blackAddress: black.address,
    whitePkh: white.pkh, blackPkh: black.pkh,
  };
  const unsigned = await buildGameStartFromSnapshot(aliceNode, cfg);
  const half = await white.signTx(unsigned, true);
  const full = await black.signTx(half, true);
  const started = await submitAndAwait(bobNode, full, cfg.gameId, (e) => e !== null, "escrow created");
  if (!started || started.lovelace !== 2 * STAKE) fail("escrow not created correctly");
  log(`★ escrow live — game ${cfg.gameId}, pot ${started.lovelace / 1e6} ADA, turn ${turnMs / 1000}s`);
  return cfg;
}

// ═══ Scenario A: checkmate ══════════════════════════════════════════════════
log("═══ scenario A: checkmate → settle ═══");
const balA0 = await balances();
const cfgA = await setupGame(5 * 60_000);

const moves: Array<[HydraNode, typeof white, "white" | "black", string, string]> = [
  [aliceNode, white, "white", "f2", "f3"],
  [bobNode,   black, "black", "e7", "e5"],
  [aliceNode, white, "white", "g2", "g4"],
  [bobNode,   black, "black", "d8", "h4"],
];
let last = null as Awaited<ReturnType<typeof playMove>> | null;
for (const [node, wallet, side, from, to] of moves) {
  const t = Date.now();
  last = await playMove(node, wallet, side, cfgA.gameId, from, to);
  log(`move ${from}→${to} confirmed (${Date.now() - t}ms)`);
}
const result = chessRules.outcome(last!.fen);
if (!result || result.kind !== "black-wins") fail(`expected black-wins, got ${JSON.stringify(result)}`);
log(`♛ ${result.kind} by ${result.reason}`);

const settleUnsigned = await buildSettleFromSnapshot(bobNode, cfgA, result, black.address);
const settleFull = await white.signTx(await black.signTx(settleUnsigned, true), true);
await submitAndAwait(bobNode, settleFull, cfgA.gameId, (e) => e === null, "escrow settled");
log("pot paid in-head — closing…");
await closeAndFanout(aliceNode);

const balA1 = await balances();
if (balA1.alice - balA0.alice !== -STAKE) fail(`A: alice delta ${balA1.alice - balA0.alice} ≠ ${-STAKE}`);
if (balA1.bob - balA0.bob !== STAKE) fail(`A: bob delta ${balA1.bob - balA0.bob} ≠ ${STAKE}`);
log(`✔ scenario A settled on L1: alice ${-STAKE / 1e6}, bob +${STAKE / 1e6} ADA`);

// ═══ Scenario B: stall → timeout forfeit ════════════════════════════════════
log("═══ scenario B: stall → timeout claim ═══");
const TURN = 15_000;
const balB0 = await balances();
const cfgB = await setupGame(TURN);

await playMove(aliceNode, white, "white", cfgB.gameId, "e2", "e4");
log("white played e2→e4 — black now STALLS…");

// (1) prove the ledger rejects an EARLY claim: craft a timeout tx whose lower
// bound is now (before black's deadline) — the validator must refuse it
{
  const snap = await aliceNode.snapshotUtxo();
  const escrow = findEscrow(snap, cfgB.gameId);
  if (!escrow) fail("B: escrow missing");
  const coll = findOwnUtxo(snap, white.address);
  if (!coll) fail("B: no collateral");
  const early = await buildTimeout({
    escrow: { ...escrow, state: { ...escrow.state, deadline: Date.now() - 5_000 } }, // forged deadline → early lower bound
    claimantPkh: white.pkh, claimantAddress: white.address,
    collateral: { txHash: coll.txHash, index: coll.index, lovelace: coll.entry.value.lovelace, address: white.address },
  });
  const signedEarly = await white.signTx(early.cbor, true);
  const verdict = await new Promise<string>((resolve) => {
    const t = setTimeout(() => resolve("no-response"), 15_000);
    aliceNode.waitFor((e) => e.tag === "TxInvalid" || e.tag === "SnapshotConfirmed", "verdict", 15_000)
      .then((e) => { clearTimeout(t); resolve(e.tag as string); })
      .catch(() => resolve("no-response"));
    aliceNode.newTx(asEnvelope(signedEarly));
  });
  if (verdict !== "TxInvalid") fail(`B: early claim should be TxInvalid, got ${verdict}`);
  log("✔ early claim rejected on-chain (validity range enforced in-head)");
}

// (2) wait out black's clock, then claim for real
const snapB = await aliceNode.snapshotUtxo();
const deadline = findEscrow(snapB, cfgB.gameId)!.state.deadline;
log(`waiting out black's clock (${Math.max(0, deadline - Date.now()) / 1000}s + margin)…`);
await claimTimeout(aliceNode, white, "white", cfgB.gameId);
log("★ pot claimed by white — stalled opponent forfeited");

await closeAndFanout(aliceNode);
const balB1 = await balances();
if (balB1.alice - balB0.alice !== STAKE) fail(`B: alice delta ${balB1.alice - balB0.alice} ≠ ${STAKE}`);
if (balB1.bob - balB0.bob !== -STAKE) fail(`B: bob delta ${balB1.bob - balB0.bob} ≠ ${-STAKE}`);
log(`✔ scenario B settled on L1: alice +${STAKE / 1e6}, bob ${-STAKE / 1e6} ADA`);

console.log("\n✅ GREEN ×2: checkmate settles AND a stalled opponent forfeits — the pot is unfreezable.");
process.exit(0);
