# Hydra-Chess — Design

Play chess between two parties **inside a Cardano Hydra Head (L2)**, wagering ADA that
settles trustlessly. First game is chess; the on-chain layer is deliberately
game-agnostic so other turn-based board games can follow.

> Status: **PLAYABLE (v2).** Full wagered games verified headless + in-browser,
> including the timeout-forfeit path. See [Build phases](#build-phases).

---

## The one insight

In a Hydra Head, **no state advances unless every Head member signs the snapshot.**
With the two players as the only members, your opponent's node co-signs every move —
a natural anti-cheat. But nodes **auto-sign** any ledger-valid snapshot; they don't
understand chess. So:

- **Chess legality is enforced off-chain** (`chess.js`). An illegal move is ledger-valid
  but harmless — the victim's client sees the bad FEN and simply stops.
- **Pot safety comes only from the escrow validator's signature rules**, not from the
  co-sign. Funds move only via a **2-of-2 SETTLE**.

Net: the pot can never be **stolen** (extraction needs both keys) — and since v2's
TIMEOUT path, never **frozen** either: a staller forfeits to the opponent, in-head
or on L1 after fanout.

---

## Architecture

```mermaid
flowchart LR
    subgraph App["Vite + React SPA (two tabs)"]
      UI["react-chessboard"]
      Rules["chess.js — GameRules port"]
      Mesh["MeshJS tx builder"]
      Wallet["Wallet iface: MeshWallet → CIP-30"]
    end
    UI --> Rules --> Mesh
    Wallet --> Mesh
    Mesh -- "NewTx (CBOR)" --> Node["hydra-node (WS API)"]
    Node <-- "Hydra network" --> Peer["peer hydra-node"]
    Node -- "L2 UTxO + datum" --> UI
    Node -- "Close / Fanout" --> L1[("Cardano L1")]
    Escrow[["escrow validator (plutus.json)"]] -. "guards the pot" .- Node
```

- **UI:** `react-chessboard` (board + drag/drop only) — no chess logic of its own.
- **Rules:** `chess.js` behind a thin `GameRules` port (`initialState / isLegal /
  isTerminal / result`). Chess is the first implementation; the validator is unaffected
  by swapping games.
- **Tx building:** MeshJS builds standard Cardano txs; the CBOR is submitted to the
  player's `hydra-node` over its WebSocket API (`NewTx`). No JS lib has native Hydra
  support — that wiring is ours.
- **State reads:** in-Head (L2) UTxO/datum come from the `hydra-node` API, **not** kupo
  (kupo/ogmios only index L1).

---

## On-chain: the escrow validator

One escrow UTxO per game holds the pot (`2 × stake`) and the opaque game state.
Script hash (current build): `048bc6c629181377c4a5d2174e4b6af2474b2d4f0e5c8351005a940e`.

**Datum** (`GameDatum`):

| field | type | purpose |
|---|---|---|
| `white`, `black` | `VerificationKeyHash` | the two players' payment keys |
| `stake` | `Int` | lovelace per player (pot = `2 × stake`) — on-chain record |
| `to_move` | `Player` (`White`/`Black`) | whose turn — enforces the mover |
| `fen` | `ByteArray` | **opaque** board encoding; the validator never parses it |
| `game_id` | `ByteArray` | nonce distinguishing concurrent games |
| `turn_ms` | `Int` | per-move time allowance (the chess clock with teeth) |
| `deadline` | `Int` | POSIX ms by which `to_move` must move, else forfeits |

**Redeemer** (`Action`): `Move`, `Settle`, or `Timeout`.

**MOVE** (1 signature, the side to move):
- exactly one continuing output back to the escrow script,
- continuing lovelace `==` input lovelace — **the pot cannot leave via a move**,
- structural datum transition: `white/black/stake/game_id/turn_ms` unchanged,
  `to_move` flips (FEN is free — legality is off-chain),
- **in time**: tx upper validity bound `≤ deadline`, and the continuing
  `deadline ≥ upper + turn_ms` (the opponent always gets the full allowance),
- signed by `mover_key(state)`.

**SETTLE** (2-of-2): both `white` and `black` sign. Cooperative payouts
(winner-take-all, or split on draw) are whatever both sign — mutual agreement
is the sole gate.

**TIMEOUT** (1 signature, the side *not* to move): spendable only when the tx
lower validity bound is strictly past `deadline` — the stalled mover forfeits
and the opponent takes the pot. Because fanout carries the escrow UTxO and its
datum to L1 intact, this path works identically on L1 after a head close: a
dead or malicious peer can only *delay* the payout, never freeze it.

Implemented in [`onchain/validators/escrow.ak`](onchain/validators/escrow.ak) with a
testable core in [`onchain/lib/hydra_chess/types.ak`](onchain/lib/hydra_chess/types.ak).
18 tests green, including `move_cannot_drain_pot`, `move_after_deadline_fails`,
`move_shortchanging_opponent_fails`, `timeout_too_early_fails`,
`timeout_by_stalled_mover_fails`, `settle_single_sig_fails`.

---

## The three flows

```mermaid
sequenceDiagram
    participant W as White (tab A)
    participant HW as hydra-node W
    participant HB as hydra-node B
    participant B as Black (tab B)

    Note over W,B: Lobby — agree game_id + stake
    W->>HW: Init head
    W->>HW: Commit stake
    B->>HB: Commit stake
    Note over HW,HB: Head Open
    W->>HW: NewTx game-start (2-of-2) → escrow UTxO (pot, startFEN)

    loop each move
        W->>HW: NewTx MOVE (1 sig, pot conserved, new FEN)
        HW-->>HB: snapshot (co-signed)
        HB-->>B: opponent moved → new FEN (chess.js validates)
    end

    Note over W,B: checkmate / resign / draw
    W->>HW: NewTx SETTLE (2-of-2 payout)
    B->>HB: co-sign SETTLE
    W->>HW: Close head
    Note over HW,HB: contest period
    HW->>L1: Fanout → winner paid on L1
```

1. **Open** — `Init` opens the head **empty in ~1s** (hydra 2.x auto-commits empty;
   there is no pre-open commit phase). Each player then **deposits** their stake via
   the node's `/commit` endpoint (incremental commit: draft deposit tx → sign with the
   player's key → submit on L1 → snapshot increment). The app verifies both stakes in
   `/snapshot/utxo`, then a 2-of-2 game-start tx locks them into the escrow UTxO with
   the initial datum. (Each node's internal wallet is separately funded to pay L1
   protocol-tx fees — distinct from the stake.)
2. **Move** — mover validates locally → MOVE tx → optimistic render (pending) → both
   nodes confirm → opponent's tab reads the new FEN and re-renders.
3. **End** — game-over modal → both co-sign SETTLE in-Head → app Close → Fanout → funds
   land on L1 for the winner.

---

## Trust model

| Threat | Mitigation |
|---|---|
| Opponent plays an illegal move | Off-chain `chess.js` rejects it; victim stops. Pot untouched. |
| Player tries to skim the pot in a "move" | MOVE requires continuing lovelace == input. Rejected on-chain. |
| Player forges a win to grab the pot | Payout needs 2-of-2 SETTLE; the loser never signs a false result. |
| Loser stalls instead of moving/signing | **TIMEOUT (v2)**: past the datum deadline, the opponent claims the pot with one signature. Verified in-head. |
| Mover shortchanges the opponent's clock | MOVE enforces `new deadline ≥ tx upper bound + turn_ms`; late moves (`upper > deadline`) rejected. |
| Player kills their node mid-game | Snapshots stop, but Close → contestation → **Fanout carries the escrow UTxO + datum to L1**, where the same TIMEOUT path pays the wronged player. The pot can be *delayed*, never *frozen*. |

---

## Scope

**In v1:** 2-party Head; equal ADA wager (chosen at New Game, must match); per-move L2
txs; FEN-in-datum; resign; draw-by-agreement + auto-draws; optimistic move UI;
auto-orient board; explicit 2-of-2 settle flow.

**In since v2:** per-move chess clock with on-chain teeth (timeout-forfeit).
**Still out:** spectator view; asymmetric stakes; matchmaking beyond a shared
game code; mainnet.

**Known limitation:** a stalling or crashed player freezes the pot — no unilateral
recovery. The additive fix (per-turn timeout-forfeit and/or co-signed abort→refund)
requires no redesign.

---

## Stack & topology

- **Onchain:** Aiken v1.1.21, stdlib v3.1.0, Plutus V3. Hydra 2.1.0 (newest
  release with aarch64 binaries — the devnet runs arm64-native on this machine).
- **App:** Vite + React + TypeScript SPA; `react-chessboard` + `chess.js`; MeshJS.
- **Wallet sequencing:** Phase 1 uses MeshJS's programmatic `MeshWallet` on a local
  devnet (browser wallets can't see a custom devnet); a `Wallet` interface lets CIP-30
  (Eternl/Lace) slot in on Preprod later with no rewrite.
- **Runtime:** one SPA, two browser tabs, each pointed at one of two local
  `hydra-node` WebSockets. Head lifecycle driven in-app; pairing via a shared game code.
- **Local stack:** `cardano-devnet-in-a-box` (cardano-node + hydra + ogmios + kupo).

---

## Build phases

| Phase | What | Status |
|---|---|---|
| 0 | Devnet up (`devnet-in-a-box`, arm64-native) | ✅ done — `./run.sh rehearsal` GREEN: Init→deposits→L2 pay→Close→Fanout, exact L1 settlement in ~50s |
| 1 | **Aiken escrow validator + tests** | ✅ done (11 checks green) |
| 2 | Head lifecycle + lobby (Init/deposit/Open/Close/Fanout) | ✅ done — in-app create/join, deposits, 2-sig game-start |
| 3 | Move loop (NewTx + WS subscribe + optimistic UI) | ✅ done — drag & click-to-move, ~1s L2 confirmation, headless e2e green |
| 4 | Settle / Close / Fanout payout flow | ✅ done — 2-of-2 settle modal, close→fanout, L1 chips update live |
| 5 | Polish (resign, draw, game-over, board orient) | ✅ done — resign, draw-offer/accept, auto-draws, per-side orientation |
| 6 | Flip to Preprod + real CIP-30 wallet | todo (wallet already behind an interface) |

**Verified 2026-07-02:** full wagered game played twice end-to-end — headless
(`pnpm e2e`, Fool's mate, exact L1 deltas) and in-browser (dual-pane UI,
click-to-move, settle modal, fanout; alice 90→80 ₳, bob 60→70 ₳).

## Repo layout

```
onchain/   Aiken validator (validators/escrow.ak, lib/hydra_chess/types.ak) + plutus.json
app/       Vite + React + TS SPA (Phase 2+)
devnet/    cardano-devnet-in-a-box config (Phase 0)
DESIGN.md  this document
```

## Running the on-chain tests

```bash
cd onchain
aiken check     # 11 tests
aiken build     # regenerates plutus.json
```
