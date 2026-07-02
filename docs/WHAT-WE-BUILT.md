# What We Built — Hydra-Chess, explained

> Two players play chess **inside a Cardano Hydra Head**. Every move is a real
> Plutus transaction confirmed in ~800ms for zero fees. The wager sits in an
> Aiken escrow that makes the pot **impossible to steal and impossible to
> freeze** — and the final payout lands on Cardano L1. Nothing is mocked.

This document explains the system top-to-bottom: what runs where, why the
design is shaped the way it is, and what we learned building it.

---

## 1. The product

- **Lobby** — White picks a stake (₳) and a turn time (30s–30m) and creates a
  game; Black joins. Each deposits their stake into the Hydra head.
- **Play** — a two-board UI (`react-chessboard`), drag or click-to-move, live
  turn clocks, move history, last-move highlights. Each pane has a **live
  console** streaming the raw hydra events, transaction builds/signatures, and
  L1 submissions behind the pretty board.
- **Win** — checkmate/draws are auto-detected; resign and draw-offer built in.
  The winner's client builds the settlement; the loser co-signs in one click.
- **Stall?** — if your opponent lets their clock run out, a **claim the pot**
  button appears. One signature, the pot is yours. On-chain enforced.
- **Cash out** — close the head; funds fan out to Cardano L1. The balance
  chips update from a real L1 indexer.

Run it: `devnet-in-a-box/run.sh up --infra`, then `cd app && pnpm dev`, open
`http://localhost:5173/?dual=1` (both players side-by-side — the demo mode) or
`?player=white` / `?player=black` in two tabs.

---

## 2. The architecture

```
┌─ Browser (Vite + React SPA) ──────────────────────────────────┐
│  react-chessboard   chess.js (GameRules)   per-pane console   │
│  MeshWallet (ed25519 key, signs everything client-side)       │
│  MeshTxBuilder (game-start / MOVE / SETTLE / TIMEOUT txs)     │
└──────────────┬────────────────────────────────────────────────┘
        WS + REST (vite proxy)
┌──────────────▼──────────────┐   ┌───────────────────────────┐
│ hydra-node (per player)     │◄──► hydra-node (opponent)      │
│ 2-party head: the players   │   │  co-signs every snapshot   │
│ ARE the head members        │   └───────────────────────────┘
└──────────────┬──────────────┘
               │ deposits / close / fanout
┌──────────────▼───────────────────────────────────────────────┐
│ cardano-node (devnet L1)  +  ogmios (submit)  +  kupo (query)│
└──────────────────────────────────────────────────────────────┘
```

**The one insight everything hangs on:** hydra nodes auto-sign any
ledger-valid snapshot — they don't know chess. So chess legality lives
**off-chain** (chess.js), and the **money** is guarded by a tiny on-chain
validator that never parses the board. That split keeps the validator ~100
lines, game-agnostic (any turn-based game can reuse it by swapping the client
rules module), and lets moves stay fast.

## 3. The on-chain escrow (Aiken, Plutus V3)

One UTxO per game holds the pot (2×stake) and the state. Datum:
`{white, black, stake, to_move, fen (opaque), game_id, turn_ms, deadline}`.

Three spend paths — 18 unit tests green:

| path | signatures | enforces |
|---|---|---|
| **MOVE** | 1 (side to move) | pot conserved to the lovelace; players/stake/game/turn unchanged; turn alternates; tx upper validity bound ≤ deadline (moved in time); new deadline ≥ bound + turn_ms (opponent gets a full clock) |
| **SETTLE** | 2-of-2 | nothing else — mutual signatures ARE the agreement (winner-take-all or split) |
| **TIMEOUT** | 1 (side NOT to move) | tx lower validity bound strictly past the deadline — the staller forfeits |

**Why the pot is unfreezable:** hydra's fanout carries the escrow UTxO *with
its datum* back to L1. So if your opponent kills their node entirely, you
close the head, fan out, and run the same TIMEOUT claim on L1. A hostile
opponent can delay your payout, never deny it.

## 4. The off-chain lib (`app/src/lib`)

Framework-free TypeScript, shared verbatim by the React UI and the headless
e2e — what's tested is what ships:

- `hydra.ts` — hydra-node 2.x client (WS events + REST: `/head`,
  `/snapshot/utxo`, `/commit`, `NewTx`)
- `l1.ts` — kupo UTxO queries, ogmios tx submission + genesis slot config
- `wallet.ts` — MeshWallet over an ed25519 cli-key behind a 3-method interface
  (CIP-30 browser wallets slot in here for testnet)
- `escrow.ts` — datum/redeemer codecs, script address, the four tx builders,
  slot↔POSIX math, live protocol-parameter loading
- `rules.ts` — the ONLY chess-aware module (`GameRules` port + FEN-diff move
  derivation for the history panel)
- `flows.ts` — deposit → game-start → move → settle/claim → close/fanout,
  every step logged and confirmed against the snapshot (never trust events)

## 5. Verification — nothing declared done without a green

- `onchain`: 18 Aiken tests (`aiken check`) covering every validator branch,
  including the adversarial ones (pot-drain, wrong signer, late move,
  clock-shortchange, early claim, self-claim).
- `devnet-in-a-box/run.sh rehearsal`: money-grade hydra lifecycle check
  (deposits → L2 payment → close → fanout → exact L1 balances).
- `app pnpm e2e`: **two full games through both nodes** — Fool's mate
  (checkmate → 2-of-2 settle) and a stall (early claim **rejected on-chain**,
  post-deadline claim pays) — both asserting exact L1 deltas.
- Browser automation: complete games played through the real UI (create/join,
  click-to-move, settle modal, timeout claim, close/fanout, reload-resume),
  with the L1 chips checked after fanout.

## 6. Dragons we slayed (read before rebuilding!)

1. **Apple Silicon**: official hydra-node images are amd64-only and the
   *embedded etcd* (Go) crashes under QEMU. We build an arm64-native image
   from the release binaries + hand-compiled crypto libs (IOG libsodium,
   blst, secp256k1). `run.sh` does it automatically.
2. **Paths with spaces** break the upstream demo scripts — the harness vendors
   hydra into `~/.cache/hydra-chess` instead of the repo.
3. **hydra 2.x ≠ the old docs**: no `HeadIsInitializing`; `Init` opens an
   EMPTY head in ~1s; funds enter via post-open `/commit` deposits (bare UTxO
   map body); deposit confirmation = poll `/snapshot/utxo`, never tags
   (they're head-level broadcasts and race).
4. **The in-head ledger enforces min-UTxO** (`utxoCostPerByte` is not zeroed)
   — every output ≥ ~0.85₳; we keep changes ≥ 1.5₳ and pick largest UTxOs.
5. **MeshJS 1.9 quirks**: `txIn` needs `scriptSize=0` or it demands a fetcher;
   collaterals need the same stamp; cost models must be loaded from the head
   and applied via `setNetwork([V1,V2,V3])` or scripts die with
   `PPViewHashesDontMatch`; the enterprise address must be derived explicitly.
6. **kupo returns `coins` as strings** — sum them raw and you get phantom
   billions.
7. **The devnet genesis has 0.5-second epochs** (`epochLength: 5`), which
   exhausts the ledger's slot→time forecast horizon ~11 minutes after node
   start — after which every clock-carrying tx fails with `OutsideForecast`.
   Patched to 43200. This one only appears on aged devnets: fresh-devnet test
   suites hide it.
8. **Validity ranges ARE enforced in-head** (proven: an early timeout claim is
   rejected on-chain) — which is exactly what makes the on-chain chess clock
   possible on L2.

## 7. Honest limitations

- Chess legality is client-side by design; a malicious client can write a
  nonsense FEN — it can't touch the pot, and the victim's client refuses the
  position. (Both-sides-agree is the game; the money never depends on it.)
- Devnet wallet = embedded demo keys (real signing, worthless money). CIP-30
  browser wallets are the next phase; the interface is already in place.
- 3s contestation period is a devnet setting; real deployments tune it.
- One head per pair per session; matchmaking is a shared browser channel.

## 8. Numbers

- Validator: ~100 lines of Aiken, 18 tests, executes in ~55K mem units.
- Move latency: **~820ms** submit→multi-sig-confirmed on the local head.
- Fees inside the head: **0**. L1 settlement: one fanout tx.
- App bundle: 35KB own code (deps chunked separately).
- Built overnight + one evening by one human giving direction and one model
  doing the work. See [PROMPT.md](../PROMPT.md) for how to rebuild it.
