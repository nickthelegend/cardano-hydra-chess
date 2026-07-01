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

// --- devnet protocol params (fees zeroed by seed-devnet) ----------------------
// Only balancing-relevant fields matter; zeros make every tx fee-free.
export const DEVNET_PARAMS: Protocol = {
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
const EXUNITS = { mem: 10_000_000, steps: 5_000_000_000 };

export const newTxBuilder = () =>
  new MeshTxBuilder({ params: DEVNET_PARAMS });

// The ledger's scriptDataHash commits to the COST MODELS, so we must build
// with the devnet's models (from the head's /protocol-parameters), not Mesh's
// baked-in network defaults — else PPViewHashesDontMatch.
let COST_MODELS: number[][] | "preview" = "preview";
export async function loadCostModels(fetchPParams: () => Promise<Record<string, unknown>>): Promise<void> {
  const pp = await fetchPParams();
  const cm = (pp.costModels ?? {}) as Record<string, number[]>;
  COST_MODELS = [cm.PlutusV1 ?? [], cm.PlutusV2 ?? [], cm.PlutusV3 ?? []];
}
const applyNetwork = (b: MeshTxBuilder) =>
  b.setNetwork(COST_MODELS as unknown as Parameters<MeshTxBuilder["setNetwork"]>[0]);

// --- GameDatum codec -----------------------------------------------------------
export type Side = "white" | "black";
export type GameState = {
  white: string;   // pkh hex
  black: string;   // pkh hex
  stake: number;   // lovelace per player
  toMove: Side;
  fen: string;
  gameId: string;  // hex nonce
};

export const gameDatum = (s: GameState) =>
  mConStr0([
    s.white,
    s.black,
    s.stake,
    s.toMove === "white" ? mConStr0([]) : mConStr1([]),
    stringToHex(s.fen),
    s.gameId,
  ]);

export const MOVE_REDEEMER = mConStr0([]);
export const SETTLE_REDEEMER = mConStr1([]);

type CardanonicalDatum = {
  constructor: number;
  fields: Array<{ bytes?: string; int?: number; constructor?: number; fields?: unknown[] }>;
};

/** Parse the inlineDatum JSON hydra's /snapshot/utxo returns. */
export function parseGameDatum(d: unknown): GameState | null {
  const c = d as CardanonicalDatum | null;
  if (!c || c.constructor !== 0 || !Array.isArray(c.fields) || c.fields.length !== 6) return null;
  const [white, black, stake, toMove, fen, gameId] = c.fields;
  if (white?.bytes === undefined || black?.bytes === undefined || stake?.int === undefined) return null;
  return {
    white: white.bytes,
    black: black.bytes,
    stake: stake.int,
    toMove: (toMove as CardanonicalDatum).constructor === 0 ? "white" : "black",
    fen: hexToString(fen?.bytes ?? ""),
    gameId: gameId?.bytes ?? "",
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

/** MOVE: spend escrow with Move redeemer; continuing output = same pot, new datum. 1 signature (mover). */
export async function buildMove(opts: {
  escrow: EscrowUtxo;
  next: GameState;              // same players/stake/gameId, flipped toMove, new fen
  moverPkh: string;
  collateral: { txHash: string; index: number; lovelace: number; address: string };
}): Promise<string> {
  const { escrow, next, moverPkh, collateral } = opts;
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
    .changeAddress(collateral.address)
    ;
  applyNetwork(b);
  stampCollaterals(b);
  return b.complete();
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
