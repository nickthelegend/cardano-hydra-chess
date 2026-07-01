# hydra-chess app

Vite + React SPA where two players play **wagered chess inside a Cardano Hydra
head** — every move is an L2 Plutus transaction against the Aiken escrow.

## Prereqs

The local devnet must be up **with infra** (ogmios + kupo):

```bash
../devnet-in-a-box/run.sh up --infra
```

## Run

```bash
pnpm install
pnpm dev          # syncs devnet demo keys + blueprint, then serves :5173
```

Open:
- `http://localhost:5173/?dual=1` — both players side-by-side (demo mode)
- `http://localhost:5173/?player=white` and `…?player=black` — one tab per
  player (tabs pair via BroadcastChannel; same browser profile)

## Play

1. **White** picks a stake and hits *create game* — deposits into the head,
   broadcasts the offer.
2. **Black** hits *join game* — deposits, accepts.
3. White's tab builds the **game-start tx**; both sign; the pot (2×stake)
   locks into the escrow UTxO. Boards go live.
4. **Move** by drag or click-click. Each move is a MOVE-redeemer script tx:
   validated by chess.js locally, value-conserved by the validator on-chain,
   confirmed by the head snapshot (~1s). Optimistic UI shows "confirming…".
5. Checkmate/stalemate auto-detected (resign & draw-offer buttons too).
   The winner's tab builds the **SETTLE (2-of-2)**; the loser co-signs in a
   modal; the pot pays out in-head.
6. *close head → payout on L1* runs Close → contestation → Fanout. The L1
   balance chips update — the wager has settled for real.

## Headless e2e

```bash
pnpm e2e   # full game (Fool's mate) through both hydra nodes + L1 assertions
```

## Layout

```
src/lib/     framework-free core (also used by e2e):
  hydra.ts     hydra-node 2.x client (WS events + REST)
  l1.ts        kupo utxo queries + ogmios submission
  wallet.ts    MeshWallet cli-key wallet (devnet) behind a tiny interface
  escrow.ts    GameDatum codec + game-start/MOVE/SETTLE builders (MeshTxBuilder)
  rules.ts     GameRules port — chess.js impl (the ONLY chess-aware module)
  flows.ts     high-level flows: deposit, start, move, settle, close+fanout
src/ui/      React: usePlayer state machine, Lobby, Game, PlayerPane, channel
scripts/     sync-devnet-keys.mjs (keys + blueprint → src/generated), e2e.mts
```

Demo keys only — the generated `src/generated/` is gitignored and rebuilt from
the running devnet on every `pnpm dev`.
