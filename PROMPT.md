# PROMPT.md — how this repo was built, and how to rebuild it

This entire project — Aiken validator, Hydra devnet harness, TypeScript lib,
React UI, e2e suites, the works — was built by **Claude (Fable 5)** in one
overnight session plus one evening, from the prompts below. No starter
template, no copy-pasted dApp boilerplate. Fable 5 is a killer model —
point it at a hard, multi-layer systems problem, go to sleep, wake up to
green tests. 😴→✅

Steal these prompts. That's what this file is for.

---

## Prompt 1 — the kickoff (design interview)

Paste into Claude Code with the Cardano/Hydra skills installed:

```
I want to build "Chess on Hydra": two players play chess inside a Cardano
Hydra Head (L2), wagering ADA that settles trustlessly — winner takes the
pot. Use github.com/Clariity/react-chessboard for the UI. The platform
should be extensible to other board games later.

Interview me relentlessly about every aspect of this plan until we reach a
shared understanding. Walk down each branch of the design tree resolving
dependencies between decisions one by one. If a question can be answered by
exploring the codebase, explore the codebase instead. For each question,
provide your recommended answer.
```

**Why this works:** the interview forces the load-bearing decisions to the
top *before* any code. The recommended answers mean you can just hit accept
on most of them. The decisions that shaped this repo:

- **Hybrid trust model** — chess legality off-chain (chess.js); the on-chain
  validator guards ONLY the pot. This is the insight that keeps the
  validator ~100 lines and game-agnostic.
- Every move = one L2 transaction updating an escrow UTxO (datum carries the
  FEN + whose turn + a chess clock).
- Escrow paths: MOVE (1 sig, pot conserved, clock enforced), SETTLE
  (2-of-2), TIMEOUT (opponent claims a staller's pot after the on-chain
  deadline — this is what makes the pot unfreezable).
- 2-party head: the players ARE the only head members.
- Local devnet first (programmatic wallet), CIP-30 browser wallets later,
  behind one 3-method wallet interface.
- Stack: Aiken (Plutus V3) · hydra-node 2.1.0 · Vite+React+TS · MeshJS ·
  chess.js + react-chessboard · ogmios + kupo for L1.

## Prompt 2 — the overnight build

```
i am sleeping. if you are stuck continue... no questions asked.. just do
the recommended stuff.. deliver me the full playable hydra activated chess
game. good night claude.. also commit me
```

Yes, really. That prompt produced: the validator + 18 tests, the arm64
devnet harness, the money-grade rehearsal, the TS lib, a headless e2e
playing Fool's mate for real money, the full two-pane UI, browser-automation
verification, and clean commits — by morning. The follow-ups were just
`continue building!!!` and feature asks ("add a console under each board",
"make sure nothing is mocked").

**The technique that matters:** demand *green gates*, not code. The model
holds itself to: aiken tests green → hydra lifecycle rehearsal green →
headless e2e with exact L1 balance assertions green → THEN UI, verified by
driving a real browser. Every claim in this repo traces to one of those.

## The trap list (hand this to the model — saves hours)

If you rebuild from scratch, these are the eight dragons in the cave. Each
one cost real debugging time; each is now encoded in this repo:

1. Official `hydra-node` docker images are **amd64-only**, and the embedded
   etcd (Go) **crashes under QEMU** on Apple Silicon → build an arm64 image
   from the `hydra-aarch64-linux` release zip + compile IOG libsodium, blst,
   secp256k1 (see `devnet-in-a-box/run.sh ensure_image`).
2. Upstream demo scripts break on **paths with spaces** → vendor hydra to
   `~/.cache`, never bind-mount from the repo.
3. **hydra 2.x API ≠ old docs**: no `HeadIsInitializing`; heads open EMPTY
   in ~1s; funds enter via post-open `/commit` **deposits** (body = bare
   UTxO map, NOT `{"utxo": ...}`); confirm deposits by polling
   `/snapshot/utxo` — the Commit* events are head-level broadcasts and race.
4. The in-head ledger **enforces min-UTxO** (utxoCostPerByte stays 4310) —
   keep every output ≥ ~1.5₳, select largest own UTxOs.
5. **MeshJS 1.9**: pass `scriptSize=0` on every txIn; stamp collaterals the
   same way; load cost models from the head's `/protocol-parameters` and
   apply via `setNetwork([V1,V2,V3])` or you get `PPViewHashesDontMatch`;
   derive the enterprise address from the pkh yourself; and DON'T give the
   builder the real utxoCostPerByte (its selector then demands change
   headroom on exactly-balanced txs → "UTxO Fully Depleted").
6. **kupo emits `coins` as strings** — `Number()` them or sums concatenate.
7. The upstream devnet genesis has **0.5-second epochs** (`epochLength: 5`)
   which exhausts the ledger's slot→time forecast horizon ~11 min after
   node start → every tx with a validity bound fails `OutsideForecast`.
   Patch genesis to `epochLength: 43200`. (Fresh-devnet tests hide this!)
8. Tx validity ranges **are enforced in-head** — that's a feature: it's
   what makes the on-chain chess clock (timeout-forfeit) work on L2.

## Rebuild order (what actually worked)

1. `aiken new` → escrow validator + tests (**trust-critical core first** —
   it's testable in isolation and everything else builds against it)
2. Devnet harness → prove the raw hydra lifecycle with a scripted rehearsal
   (deposits → L2 payment → close → fanout → exact L1 balances)
3. Framework-free TS lib + **headless e2e that plays a full wagered game**
   — this is the hard 20%; once it's green the UI is just rendering
4. React UI on top of the exact same lib; verify by driving the browser
5. Timeout-forfeit upgrade (datum clock + TIMEOUT redeemer + countdown UI)
6. Polish: reload-resume, move history via FEN-diff, per-pane consoles

## Run what's already here

```bash
devnet-in-a-box/run.sh up --infra    # L1 + 2-party hydra head + ogmios/kupo
cd app && pnpm install && pnpm dev   # http://localhost:5173/?dual=1
pnpm e2e                             # the proof: two full games, exact L1 deltas
```

---

*Built with Claude Code. Model: Fable 5 (and Opus 4.8 on the design
interview). If you're reading this to rebuild it: trust the trap list,
demand green gates, and let the model cook.* 🔥
