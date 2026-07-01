# ♟️ Hydra-Chess

Two players play **chess inside a Cardano Hydra Head (L2)**, wagering ADA that settles
trustlessly — winner takes the pot. Every move is an L2 Plutus transaction; the
on-chain layer is game-agnostic, so other turn-based board games can follow.

**Status: v1 PLAYABLE.** Full wagered games verified end-to-end on the local devnet —
headless (`pnpm e2e`) and in-browser (two-pane UI: stake → escrow → click-to-move →
checkmate → 2-of-2 settle → fanout → L1 payout).

## Quickstart — play a game

```bash
devnet-in-a-box/run.sh up --infra   # cardano-node + 3 hydra-nodes + ogmios + kupo
cd app && pnpm install && pnpm dev  # serves :5173
# open http://localhost:5173/?dual=1  (or ?player=white / ?player=black in two tabs)
```

- 📄 Full design & trust model: **[DESIGN.md](DESIGN.md)**
- 🔒 Validator: [`onchain/validators/escrow.ak`](onchain/validators/escrow.ak)

## Why Hydra

Chess doesn't need money — but a *wager* does need trusted settlement, and that's what
Hydra provides cheaply on L2. Moves are validated off-chain (`chess.js`); the on-chain
escrow only guards the pot: **MOVE** conserves funds (1 sig), **SETTLE** pays out
(2-of-2). The pot can never be stolen, only frozen if someone refuses to sign
(a documented v1 limit). See [DESIGN.md](DESIGN.md).

## Layout

```
onchain/   Aiken validator + plutus.json   (Phase 1 ✅)
app/       Vite + React + TS SPA           (Phase 2+)
devnet/    cardano-devnet-in-a-box config  (Phase 0)
```

## Quickstart — on-chain tests

```bash
cd onchain
aiken check     # 11 tests: move/settle guards + structural invariants
aiken build     # regenerates plutus.json blueprint
```

## Roadmap

`0` devnet up · `1` ✅ escrow validator · `2` head lifecycle + lobby ·
`3` move loop · `4` settle/close/fanout · `5` polish · `6` Preprod + CIP-30

## Stack

Aiken (Plutus V3) · Hydra · `cardano-devnet-in-a-box` · Vite + React + TS ·
[react-chessboard](https://github.com/Clariity/react-chessboard) · chess.js · MeshJS
