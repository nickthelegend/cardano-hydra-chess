// High-level game flows shared by the UI and the headless e2e test.
// Every function is side-effect-explicit: it drives the hydra node / L1 and
// resolves when the effect is OBSERVABLE in the snapshot (never trust events
// alone — see hydra-2x API notes).
import { HydraNode, waitHeadTag, waitSnapshot, lovelaceAt, type UTxOMap } from "./hydra.ts";
import { L1 } from "./l1.ts";
import { type PlayerWallet, asEnvelope } from "./wallet.ts";
import {
  buildGameStart, buildMove, buildSettle, buildTimeout, findEscrow, findOwnUtxo,
  loadCostModels, setSlotConfig, slotToPosix,
  type EscrowUtxo, type GameState, type Side,
} from "./escrow.ts";
import { chessRules, type GameResult } from "./rules.ts";
import { libLog, shortHash } from "./log.ts";

/** One-shot chain setup: cost models (script-data hash) + slot config (validity). */
export async function loadChainConfig(node: HydraNode, l1: L1): Promise<void> {
  await loadCostModels(() => node.protocolParameters());
  setSlotConfig(await l1.slotConfig());
}

export async function ensureHeadOpen(node: HydraNode): Promise<void> {
  const tag = await node.headTag();
  if (tag === "Open") return;
  if (tag === "Idle") {
    libLog(node.base, "hydra", "→ Init (opening head)");
    node.init();
    await waitHeadTag(node, "Open", 90_000);
    libLog(node.base, "hydra", "head is Open");
    return;
  }
  throw new Error(`head is ${tag}; reset the devnet (./run.sh down && up)`);
}

/** Deposit the player's whole L1 funds into the head unless already there. */
export async function depositStake(
  node: HydraNode, l1: L1, wallet: PlayerWallet, minLovelace: number,
): Promise<void> {
  const inHead = lovelaceAt(await node.snapshotUtxo(), wallet.address);
  if (inHead >= minLovelace) {
    libLog(node.base, "app", `already funded in-head (${(inHead / 1e6).toFixed(1)} ₳)`);
    return;
  }
  const utxo = await l1.utxoAt(wallet.address);
  const total = Object.values(utxo).reduce((s, o) => s + o.value.lovelace, 0);
  if (total < minLovelace) throw new Error(`${wallet.address} has only ${total} lovelace on L1`);
  libLog(node.base, "l1", `deposit: committing ${(total / 1e6).toFixed(1)} ₳ (${Object.keys(utxo).length} utxo) into the head`);
  const draft = await node.draftCommit(utxo);
  libLog(node.base, "tx", `deposit draft received (${draft.cborHex.length / 2}B) — signing…`);
  const signed = await wallet.signTx(draft.cborHex, true);
  const txid = await l1.submit(signed);
  libLog(node.base, "l1", `deposit tx submitted on L1: ${shortHash(txid)}`);
  await waitSnapshot(node, (u) => lovelaceAt(u, wallet.address) >= minLovelace,
    `deposit of ${minLovelace} by ${wallet.address.slice(0, 20)}…`, 120_000);
  libLog(node.base, "hydra", "deposit visible in head snapshot ✓");
}

export type GameConfig = {
  gameId: string;          // hex nonce
  stake: number;           // lovelace per player
  turnMs: number;          // per-move allowance (drives the timeout-forfeit)
  whiteAddress: string;
  blackAddress: string;
  whitePkh: string;
  blackPkh: string;
};

export const initialGameState = (cfg: GameConfig): GameState => ({
  white: cfg.whitePkh,
  black: cfg.blackPkh,
  stake: cfg.stake,
  toMove: "white",
  fen: chessRules.initialState(),
  gameId: cfg.gameId,
  turnMs: cfg.turnMs,
  // white's first clock starts now, plus grace for the 2-sig handshake
  deadline: Date.now() + cfg.turnMs + 30_000,
});

/** Build the unsigned game-start tx from the current snapshot. */
export async function buildGameStartFromSnapshot(node: HydraNode, cfg: GameConfig): Promise<string> {
  const snap = await node.snapshotUtxo();
  const w = findOwnUtxo(snap, cfg.whiteAddress);
  const b = findOwnUtxo(snap, cfg.blackAddress);
  if (!w || !b) throw new Error("both players must have an in-head UTxO before game start");
  libLog(node.base, "tx", `building game-start: escrow ${(2 * cfg.stake / 1e6).toFixed(0)} ₳ (2-sig), game ${cfg.gameId.slice(0, 8)}`);
  return buildGameStart({
    state: initialGameState(cfg),
    whiteUtxo: { txHash: w.txHash, index: w.index, lovelace: w.entry.value.lovelace, address: cfg.whiteAddress },
    blackUtxo: { txHash: b.txHash, index: b.index, lovelace: b.entry.value.lovelace, address: cfg.blackAddress },
  });
}

/** Submit a fully-signed L2 tx and wait until the game escrow reflects pred. */
export async function submitAndAwait(
  node: HydraNode, signedCbor: string, gameId: string,
  pred: (e: EscrowUtxo | null, u: UTxOMap) => boolean, what: string,
): Promise<EscrowUtxo | null> {
  libLog(node.base, "hydra", `→ NewTx (${signedCbor.length / 2}B) — ${what}`);
  node.newTx(asEnvelope(signedCbor));
  const invalid = node
    .waitFor((e) => e.tag === "TxInvalid", "TxInvalid", 25_000)
    .then((e) => { throw new Error(`TxInvalid: ${JSON.stringify((e as { validationError?: unknown }).validationError).slice(0, 300)}`); })
    .catch((err) => { if (String(err).includes("TxInvalid:")) throw err; return null; }); // timeout = fine
  const ok = waitSnapshot(node, (u) => pred(findEscrow(u, gameId), u), what, 30_000)
    .then((u) => findEscrow(u, gameId));
  return Promise.race([ok, invalid.then(() => ok)]);
}

/** Validate + build + sign + submit one chess move. Resolves on snapshot confirmation. */
export async function playMove(
  node: HydraNode, wallet: PlayerWallet, mySide: Side, gameId: string,
  from: string, to: string, promotion?: string,
): Promise<GameState> {
  const snap = await node.snapshotUtxo();
  const escrow = findEscrow(snap, gameId);
  if (!escrow) throw new Error("no escrow UTxO for this game");
  if (escrow.state.toMove !== mySide) throw new Error("not your turn");
  const nextFen = chessRules.applyMove(escrow.state.fen, from, to, promotion);
  if (!nextFen) throw new Error(`illegal move ${from}→${to}`);
  const collateral = findOwnUtxo(snap, wallet.address);
  if (!collateral) throw new Error("no in-head UTxO to use as collateral");
  libLog(node.base, "tx", `MOVE ${from}→${to}: spending escrow ${shortHash(escrow.txHash)}#${escrow.index} (redeemer Move, pot conserved)`);
  const { cbor, next } = await buildMove({
    escrow, nextFen, moverPkh: wallet.pkh,
    collateral: { txHash: collateral.txHash, index: collateral.index, lovelace: collateral.entry.value.lovelace, address: wallet.address },
  });
  libLog(node.base, "tx", `MOVE built: opponent deadline ${new Date(next.deadline).toLocaleTimeString()} — signing…`);
  const signed = await wallet.signTx(cbor, true);
  const after = await submitAndAwait(node, signed, gameId, (e) => e !== null && e.state.fen === nextFen, `move ${from}${to} confirmed`);
  if (!after) throw new Error("move did not confirm");
  return after.state;
}

/** Claim the pot from a stalled opponent (their deadline has passed).
 *  Waits until the chain time is past the tx's lower bound, then submits. */
export async function claimTimeout(
  node: HydraNode, wallet: PlayerWallet, mySide: Side, gameId: string,
): Promise<void> {
  const snap = await node.snapshotUtxo();
  const escrow = findEscrow(snap, gameId);
  if (!escrow) throw new Error("no escrow UTxO for this game");
  if (escrow.state.toMove === mySide) throw new Error("it's YOUR move — you can't claim a timeout on yourself");
  const collateral = findOwnUtxo(snap, wallet.address);
  if (!collateral) throw new Error("no in-head UTxO to use as collateral");
  libLog(node.base, "tx", `TIMEOUT claim: opponent stalled past ${new Date(escrow.state.deadline).toLocaleTimeString()} — building`);
  const { cbor, lowerSlot } = await buildTimeout({
    escrow, claimantPkh: wallet.pkh, claimantAddress: wallet.address,
    collateral: { txHash: collateral.txHash, index: collateral.index, lovelace: collateral.entry.value.lovelace, address: wallet.address },
  });
  // don't submit before the head's clock reaches the lower bound (+ margin)
  const readyAt = slotToPosix(lowerSlot) + 1_000;
  const wait = readyAt - Date.now();
  if (wait > 0) {
    libLog(node.base, "app", `waiting ${(wait / 1000).toFixed(1)}s for chain time to pass the deadline slot…`);
    await new Promise((r) => setTimeout(r, wait));
  }
  const signed = await wallet.signTx(cbor, true);
  await submitAndAwait(node, signed, gameId, (e) => e === null, "timeout claimed (escrow spent)");
}

/** Build the unsigned SETTLE tx paying out per result. */
export async function buildSettleFromSnapshot(
  node: HydraNode, cfg: GameConfig, result: NonNullable<GameResult>, builderAddress: string,
): Promise<string> {
  const snap = await node.snapshotUtxo();
  const escrow = findEscrow(snap, cfg.gameId);
  if (!escrow) throw new Error("no escrow UTxO to settle");
  const pot = escrow.lovelace;
  const payouts =
    result.kind === "white-wins" ? [{ address: cfg.whiteAddress, lovelace: pot }]
    : result.kind === "black-wins" ? [{ address: cfg.blackAddress, lovelace: pot }]
    : [
        { address: cfg.whiteAddress, lovelace: Math.floor(pot / 2) },
        { address: cfg.blackAddress, lovelace: pot - Math.floor(pot / 2) },
      ];
  const collateral = findOwnUtxo(snap, builderAddress);
  if (!collateral) throw new Error("no collateral utxo for settle");
  return buildSettle({
    escrow, payouts,
    whitePkh: cfg.whitePkh, blackPkh: cfg.blackPkh,
    collateral: { txHash: collateral.txHash, index: collateral.index, lovelace: collateral.entry.value.lovelace, address: builderAddress },
  });
}

/** Close the head and fan out; resolves when finalized on L1. */
export async function closeAndFanout(node: HydraNode): Promise<void> {
  const fin = node.waitFor((e) => e.tag === "HeadIsFinalized", "HeadIsFinalized", 300_000);
  const ready = node.waitFor((e) => e.tag === "ReadyToFanout", "ReadyToFanout", 180_000);
  libLog(node.base, "hydra", "→ Close (posting close tx on L1)");
  node.close();
  await node.waitFor((e) => e.tag === "HeadIsClosed", "HeadIsClosed", 120_000);
  libLog(node.base, "hydra", "HeadIsClosed — contestation period…");
  await ready;
  libLog(node.base, "hydra", "→ Fanout (distributing final snapshot on L1)");
  node.fanout();
  await fin;
  libLog(node.base, "l1", "HeadIsFinalized — funds settled on L1 ✓");
}
