// Escrow on-chain interface: script loading, GameDatum codec, and the three
// tx shapes (game-start / MOVE / SETTLE) built with MeshTxBuilder against the
// zero-fee in-head protocol parameters.
//
// Mirrors onchain/lib/hydra_chess/types.ak:
//   GameDatum { white: VKH, black: VKH, stake: Int, to_move: Player, fen: Bytes, game_id: Bytes }
//   Action = Move | Settle      Player = White | Black
import {
  MeshTxBuilder,
  applyParamsToScript,
  serializePlutusScript,
  mConStr0,
  mConStr1,
  mConStr2,
  stringToHex,
  hexToString,
  type Protocol,
} from "@meshsdk/core";
import blueprint from "../generated/blueprint.ts";
import type { UTxOMap, UTxOEntry } from "./hydra.ts";

// --- script ------------------------------------------------------------------
const compiled = (blueprint as unknown as { validators: Array<{ title: string; compiledCode: string }> })
  .validators.find((v) => v.title === "escrow.escrow.spend");
if (!compiled) throw new Error("escrow validator not found in plutus.json");

export const escrowScript = {
  code: applyParamsToScript(compiled.compiledCode, []),
  version: "V3" as const,
};
export const escrowAddress: string = serializePlutusScript(escrowScript, undefined, 0).address;

// --- protocol params for the tx BUILDER --------------------------------------
// Balancing/fee inputs for MeshTxBuilder. The ledger enforces the real ones
// regardless; these are LIVE-MAPPED from the head's /protocol-parameters at
// loadCostModels() time — the constants below are only a pre-load fallback.
const FALLBACK_PARAMS: Protocol = {
  epoch: 0,
  coinsPerUtxoSize: 0,
  priceMem: 0,
  priceStep: 0,
  minFeeA: 0,
  minFeeB: 0,
  keyDeposit: 2000000,
  maxTxSize: 16384,
  maxValSize: 5000,
  poolDeposit: 500000000,
  maxCollateralInputs: 3,
  decentralisation: 0,
  maxBlockSize: 65536,
  collateralPercent: 150,
  maxBlockHeaderSize: 1100,
  minPoolCost: "0",
  maxTxExMem: "14000000",
  maxTxExSteps: "10000000000",
  maxBlockExMem: "62000000",
  maxBlockExSteps: "20000000000",
  minFeeRefScriptCostPerByte: 0,
};
// Declared execution budget for our tiny validator (well under devnet's
// 14M/10B max; prices are 0 in-head so the fee stays 0 — the ledger still
// RUNS the script and checks the budget for real).
const EXUNITS = { mem: 10_000_000, steps: 5_000_000_000 };

let LIVE_PARAMS: Protocol | null = null;

export const newTxBuilder = () =>
  new MeshTxBuilder({ params: LIVE_PARAMS ?? FALLBACK_PARAMS });

// The ledger's scriptDataHash commits to the COST MODELS, so we must build
// with the devnet's models (from the head's /protocol-parameters), not Mesh's
// baked-in network defaults — else PPViewHashesDontMatch.
let COST_MODELS: number[][] | "preview" = "preview";
export async function loadCostModels(fetchPParams: () => Promise<Record<string, unknown>>): Promise<void> {
  const pp = await fetchPParams() as Record<string, any>; // cardano-cli-shaped JSON
  const cm = (pp.costModels ?? {}) as Record<string, number[]>;
  COST_MODELS = [cm.PlutusV1 ?? [], cm.PlutusV2 ?? [], cm.PlutusV3 ?? []];
  // map the head's REAL parameters onto Mesh's Protocol shape (nothing baked in)
  LIVE_PARAMS = {
    ...FALLBACK_PARAMS,
    minFeeA: pp.txFeePerByte ?? 0,
    minFeeB: pp.txFeeFixed ?? 0,
    priceMem: pp.executionUnitPrices?.priceMemory ?? 0,
    priceStep: pp.executionUnitPrices?.priceSteps ?? 0,
    // deliberately 0 for the BUILDER (not a mock): our txs balance exactly
    // (escrow in == escrow out; changes explicit and ≥ MIN_CHANGE), and with
    // the real utxoCostPerByte Mesh's selector demands min-UTxO headroom for a
    // change output that doesn't exist → "UTxO Fully Depleted". The LEDGER
    // still enforces the real minimum on every output we emit.
    coinsPerUtxoSize: 0,
    maxTxSize: pp.maxTxSize ?? FALLBACK_PARAMS.maxTxSize,
    maxValSize: pp.maxValueSize ?? FALLBACK_PARAMS.maxValSize,
    collateralPercent: pp.collateralPercentage ?? FALLBACK_PARAMS.collateralPercent,
    maxCollateralInputs: pp.maxCollateralInputs ?? FALLBACK_PARAMS.maxCollateralInputs,
    maxTxExMem: String(pp.maxTxExecutionUnits?.memory ?? FALLBACK_PARAMS.maxTxExMem),
    maxTxExSteps: String(pp.maxTxExecutionUnits?.steps ?? FALLBACK_PARAMS.maxTxExSteps),
    keyDeposit: pp.stakeAddressDeposit ?? FALLBACK_PARAMS.keyDeposit,
    poolDeposit: pp.stakePoolDeposit ?? FALLBACK_PARAMS.poolDeposit,
    minFeeRefScriptCostPerByte: pp.minFeeRefScriptCostPerByte ?? 0,
  };
}
const applyNetwork = (b: MeshTxBuilder) =>
  b.setNetwork(COST_MODELS as unknown as Parameters<MeshTxBuilder["setNetwork"]>[0]);

// Slot ↔ POSIX-ms conversion (validators compare POSIX ms; txs declare slots).
// Loaded once from ogmios' genesisConfiguration (systemStart is re-stamped on
// every devnet prepare, so it can never be baked in).
export type SlotConfig = { systemStartMs: number; slotLengthMs: number };
let SLOTS: SlotConfig | null = null;
export function setSlotConfig(cfg: SlotConfig): void { SLOTS = cfg; }
export function slotConfig(): SlotConfig {
  if (!SLOTS) throw new Error("slot config not loaded — call setSlotConfig first");
  return SLOTS;
}
export const posixToSlot = (posixMs: number): number => {
  const { systemStartMs, slotLengthMs } = slotConfig();
  return Math.floor((posixMs - systemStartMs) / slotLengthMs);
};
export const slotToPosix = (slot: number): number => {
  const { systemStartMs, slotLengthMs } = slotConfig();
  return systemStartMs + slot * slotLengthMs;
};

// --- GameDatum codec -----------------------------------------------------------
export type Side = "white" | "black";
export type GameState = {
  white: string;    // pkh hex
  black: string;    // pkh hex
  stake: number;    // lovelace per player
  toMove: Side;
  fen: string;
  gameId: string;   // hex nonce
  turnMs: number;   // per-move time allowance
  deadline: number; // POSIX ms by which `toMove` must move (else forfeits)
};

export const gameDatum = (s: GameState) =>
  mConStr0([
    s.white,
    s.black,
    s.stake,
    s.toMove === "white" ? mConStr0([]) : mConStr1([]),
    stringToHex(s.fen),
    s.gameId,
    s.turnMs,
    s.deadline,
  ]);

export const MOVE_REDEEMER = mConStr0([]);
export const SETTLE_REDEEMER = mConStr1([]);
export const TIMEOUT_REDEEMER = mConStr2([]);

type CardanonicalDatum = {
  constructor: number;
  fields: Array<{ bytes?: string; int?: number; constructor?: number; fields?: unknown[] }>;
};

/** Parse the inlineDatum JSON hydra's /snapshot/utxo returns. */
export function parseGameDatum(d: unknown): GameState | null {
  const c = d as CardanonicalDatum | null;
  if (!c || c.constructor !== 0 || !Array.isArray(c.fields) || c.fields.length !== 8) return null;
  const [white, black, stake, toMove, fen, gameId, turnMs, deadline] = c.fields;
  if (white?.bytes === undefined || black?.bytes === undefined || stake?.int === undefined) return null;
  return {
    white: white.bytes,
    black: black.bytes,
    stake: stake.int,
    toMove: (toMove as CardanonicalDatum).constructor === 0 ? "white" : "black",
    fen: hexToString(fen?.bytes ?? ""),
    gameId: gameId?.bytes ?? "",
    turnMs: turnMs?.int ?? 0,
    deadline: deadline?.int ?? 0,
  };
}

export type EscrowUtxo = { txHash: string; index: number; lovelace: number; state: GameState };

/** Find this game's escrow UTxO in the head snapshot. */
export function findEscrow(utxo: UTxOMap, gameId: string): EscrowUtxo | null {
  for (const [ref, entry] of Object.entries(utxo)) {
    if (entry.address !== escrowAddress) continue;
    const state = parseGameDatum(entry.inlineDatum);
    if (!state || state.gameId !== gameId) continue;
    const [txHash, ix] = ref.split("#");
    return { txHash, index: Number(ix), lovelace: entry.value.lovelace, state };
  }
  return null;
}

/** LARGEST vkey-owned utxo at address (for inputs/collateral).
 *  Largest matters: the L2 ledger enforces min-UTxO (utxoCostPerByte is NOT
 *  zeroed in-head), so small fragments make bad game-start inputs. */
export function findOwnUtxo(utxo: UTxOMap, address: string): { txHash: string; index: number; entry: UTxOEntry } | null {
  let best: { txHash: string; index: number; entry: UTxOEntry } | null = null;
  for (const [ref, entry] of Object.entries(utxo)) {
    if (entry.address !== address) continue;
    if (best && entry.value.lovelace <= best.entry.value.lovelace) continue;
    const [txHash, ix] = ref.split("#");
    best = { txHash, index: Number(ix), entry };
  }
  return best;
}

/** Outputs below this are rejected by the in-head ledger (min-UTxO ≈ 0.85 ADA). */
export const MIN_CHANGE = 1_500_000;

const ada = (lovelace: number) => [{ unit: "lovelace", quantity: String(lovelace) }];

// Mesh 1.9 quirk: txInCollateral never records a scriptSize, so the builder
// deems collaterals "incomplete" and demands a fetcher. Our collaterals are
// plain vkey utxos (no ref script) — stamp scriptSize=0 before complete().
function stampCollaterals(b: MeshTxBuilder): void {
  const anyB = b as unknown as {
    collateralQueueItem?: { txIn: { scriptSize?: number } };
    meshTxBuilderBody: { collaterals: Array<{ txIn: { scriptSize?: number } }> };
  };
  if (anyB.collateralQueueItem) anyB.collateralQueueItem.txIn.scriptSize = 0;
  for (const c of anyB.meshTxBuilderBody.collaterals) c.txIn.scriptSize = 0;
}

// --- tx builders (all return unsigned tx cborHex) ------------------------------

/** Game-start: both players' in-head utxos → escrow(2×stake) + changes. 2 signatures. */
export async function buildGameStart(opts: {
  state: GameState; // initial state (toMove=white, fen=start)
  whiteUtxo: { txHash: string; index: number; lovelace: number; address: string };
  blackUtxo: { txHash: string; index: number; lovelace: number; address: string };
}): Promise<string> {
  const { state, whiteUtxo, blackUtxo } = opts;
  const pot = 2 * state.stake;
  // each player must keep a change utxo ≥ min-UTxO — it doubles as their
  // collateral for later MOVE/SETTLE script txs
  for (const [who, u] of [["white", whiteUtxo], ["black", blackUtxo]] as const) {
    if (u.lovelace < state.stake + MIN_CHANGE)
      throw new Error(`${who}'s utxo (${u.lovelace}) must be ≥ stake + ${MIN_CHANGE} lovelace`);
  }
  const b = newTxBuilder();
  b.txIn(whiteUtxo.txHash, whiteUtxo.index, ada(whiteUtxo.lovelace), whiteUtxo.address, 0)
    .txIn(blackUtxo.txHash, blackUtxo.index, ada(blackUtxo.lovelace), blackUtxo.address, 0)
    .txOut(escrowAddress, ada(pot))
    .txOutInlineDatumValue(gameDatum(state), "Mesh")
    .txOut(whiteUtxo.address, ada(whiteUtxo.lovelace - state.stake))
    .txOut(blackUtxo.address, ada(blackUtxo.lovelace - state.stake))
    .changeAddress(whiteUtxo.address)
    ;
  applyNetwork(b);
  return b.complete();
}

/** MOVE: spend escrow with Move redeemer; continuing output = same pot, new
 *  datum. 1 signature (mover). The tx carries an upper validity bound U ≤ the
 *  mover's deadline; the opponent's new deadline anchors to U + turn_ms.
 *  Returns the signed-ready cbor and the fen/deadline actually encoded. */
export async function buildMove(opts: {
  escrow: EscrowUtxo;
  nextFen: string;
  moverPkh: string;
  collateral: { txHash: string; index: number; lovelace: number; address: string };
  nowMs?: number;
}): Promise<{ cbor: string; next: GameState }> {
  const { escrow, nextFen, moverPkh, collateral } = opts;
  const now = opts.nowMs ?? Date.now();
  if (now > escrow.state.deadline) throw new Error("your time is up — the move would be rejected on-chain");
  // upper bound: tight (it anchors the opponent's new deadline, so slack is a
  // gift to the opponent) but with enough headroom to confirm; never past the
  // mover's own deadline
  const upperSlot = posixToSlot(Math.min(now + 20_000, escrow.state.deadline));
  const next: GameState = {
    ...escrow.state,
    toMove: escrow.state.toMove === "white" ? "black" : "white",
    fen: nextFen,
    deadline: slotToPosix(upperSlot) + escrow.state.turnMs,
  };
  const b = newTxBuilder();
  b.spendingPlutusScriptV3()
    .txIn(escrow.txHash, escrow.index, ada(escrow.lovelace), escrowAddress, 0)
    .txInInlineDatumPresent()
    .txInRedeemerValue(MOVE_REDEEMER, "Mesh", EXUNITS)
    .txInScript(escrowScript.code)
    .txOut(escrowAddress, ada(escrow.lovelace))
    .txOutInlineDatumValue(gameDatum(next), "Mesh")
    .txInCollateral(collateral.txHash, collateral.index, ada(collateral.lovelace), collateral.address)
    .requiredSignerHash(moverPkh)
    .invalidHereafter(upperSlot)
    .changeAddress(collateral.address)
    ;
  applyNetwork(b);
  stampCollaterals(b);
  return { cbor: await b.complete(), next };
}

/** TIMEOUT: the wronged side (NOT to move) claims the whole pot once the tx
 *  lower validity bound is provably past the stalled mover's deadline. */
export async function buildTimeout(opts: {
  escrow: EscrowUtxo;
  claimantPkh: string;
  claimantAddress: string;
  collateral: { txHash: string; index: number; lovelace: number; address: string };
}): Promise<{ cbor: string; lowerSlot: number }> {
  const { escrow, claimantPkh, claimantAddress, collateral } = opts;
  // strictly-after slot: slotToPosix(lowerSlot) > deadline
  const lowerSlot = posixToSlot(escrow.state.deadline) + 1;
  const b = newTxBuilder();
  b.spendingPlutusScriptV3()
    .txIn(escrow.txHash, escrow.index, ada(escrow.lovelace), escrowAddress, 0)
    .txInInlineDatumPresent()
    .txInRedeemerValue(TIMEOUT_REDEEMER, "Mesh", EXUNITS)
    .txInScript(escrowScript.code)
    .txOut(claimantAddress, ada(escrow.lovelace))
    .txInCollateral(collateral.txHash, collateral.index, ada(collateral.lovelace), collateral.address)
    .requiredSignerHash(claimantPkh)
    .invalidBefore(lowerSlot)
    .changeAddress(claimantAddress)
    ;
  applyNetwork(b);
  stampCollaterals(b);
  return { cbor: await b.complete(), lowerSlot };
}

/** SETTLE: spend escrow with Settle redeemer; payouts per result. 2 signatures. */
export async function buildSettle(opts: {
  escrow: EscrowUtxo;
  payouts: Array<{ address: string; lovelace: number }>; // winner-takes-pot or split
  whitePkh: string;
  blackPkh: string;
  collateral: { txHash: string; index: number; lovelace: number; address: string };
}): Promise<string> {
  const { escrow, payouts, whitePkh, blackPkh, collateral } = opts;
  const b = newTxBuilder();
  b.spendingPlutusScriptV3()
    .txIn(escrow.txHash, escrow.index, ada(escrow.lovelace), escrowAddress, 0)
    .txInInlineDatumPresent()
    .txInRedeemerValue(SETTLE_REDEEMER, "Mesh", EXUNITS)
    .txInScript(escrowScript.code);
  for (const p of payouts) if (p.lovelace > 0) b.txOut(p.address, ada(p.lovelace));
  b.txInCollateral(collateral.txHash, collateral.index, ada(collateral.lovelace), collateral.address)
    .requiredSignerHash(whitePkh)
    .requiredSignerHash(blackPkh)
    .changeAddress(payouts[0].address)
    ;
  applyNetwork(b);
  stampCollaterals(b);
  return b.complete();
}
