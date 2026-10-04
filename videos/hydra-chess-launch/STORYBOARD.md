---
format: 1920x1080
message: "Real-money chess at the speed of thought — every move a Cardano transaction"
arc: Hook → Problem → Product → How it works → Show the UI → Killer feature → Proof → CTA
audience: Cardano builders, chess players, crypto-curious devs on X
music: minimal electronic, premium, understated, confident pulse — no drops, no risers
music_volume: 0.05
sfx_volume: 0.2
sfx_policy: transition clicks ONLY — one soft UI click at each frame boundary; NO clock ticking, no whooshes
language: en
---

## Video direction

- Ink canvas (#0e1116) everywhere; amber (#f2b64c) is the ONLY loud color — it marks money and action. Green/red appear only as semantic chips (turn / flagged clock).
- Type: Cinzel for display (tournament-poster gravitas, uppercase, tight), mono (IBM Plex Mono per frame.md chrome) for anything "chain-truth": tx hashes, console lines, labels like `MOVE · 1 sig`. Chess glyphs (♔♕♖♗♘♙♟) are graphic primitives — oversized, cropped, watermark-low contrast or amber-hot, never clipart-sized.
- Motion doctrine: smooth long-tail settles (power3), no bouncy overshoot except the two sanctioned pops (Frame 3 chip, Frame 8 "YOUR MOVE."). Camera micro-drift on holds; sequential reveals paced to the VO — nothing front-loads.
- Every frame's ground is its own full-duration background clip (never on #root).
- Captions ride the bottom band: keep the lower 160px clear of essential content.
- SFX: exactly one soft UI click at each frame's t=0 (the transition), 20% mix. NO clock ticks, no whooshes, no risers. BGM at 5% — barely-there pulse.

## Frame 1 — Hook

- src: compositions/frames/01-hook.html
- scene: "THIS IS CHESS." punches in beat by beat; "CHESS." swaps to "MONEY." with an amber stamp
- duration: 5.0s
- poster: 3s
- transition_in: cut
- status: animated
- blueprint: kinetic-type-beats
- voiceover: "This is chess — with real money on the board."
- sfx: soft-click at 0s (transition)
- asset_candidates: none — pure kinetic type + chess glyphs (♔ ♟) from the design system

Shot sequence:
- Scene 1 (0.0–1.6s): Ink ground with a faint oversized ♔ watermark (right third, cropped by frame edge, ~8% contrast). "THIS IS" then "CHESS." assemble center-left as per-word staggered reveals in Cinzel 900 uppercase (~62% width, single depth layer, left-aligned block) — each word lands on its own beat with a smooth long-tail settle, timed under "This is chess".
- Scene 2 (1.6–3.2s): On "real money" — hard-cut word-swap: "CHESS." is struck by an amber block that stamps in behind it (spring-pop entrance, minimal overshoot) and the word swaps to "MONEY." in ink-dark text ON the amber block. The ♔ watermark crossfades to ♟.
- Scene 3 (3.2–5.0s): Camera push (multi-phase, gentle) toward the lockup; a thin amber rule draws on (SVG self-draw) under the full line "THIS IS MONEY." while a small mono kicker fades up top-left: "WAGERED CHESS · CARDANO HYDRA L2". Hold with micro-drift.

## Frame 2 — Problem

- src: compositions/frames/02-problem.html
- scene: two pain lines land alone on bare ink; "TOO SLOW" stamps heavy and drags
- duration: 7.0s
- poster: 4s
- transition_in: cut
- status: animated
- blueprint: kinetic-type-beats
- voiceover: "Online wagers run on trust. And blockchains? Too slow for a game of speed."
- sfx: soft-click at 0s (transition)
- asset_candidates: none — type only, one cracked pawn glyph

Shot sequence:
- Scene 1 (0.0–2.8s): Bare ink. "WAGERS RUN ON TRUST." lands as a kinetic beat-slam (centered, ~55% width, one depth layer) word-cluster by word-cluster under the VO; "TRUST." gets a marker underline scribble in muted gray (css-marker emphasis, not amber — trust is the weak thing here). A faint ♟ watermark bottom-right, tilted, low contrast.
- Scene 2 (2.8–5.4s): Hard cut to the second pain: "AND BLOCKCHAINS?" per-word reveal upper-center; beat; then "TOO SLOW" stamps OVERSIZED (~80% width, Cinzel 900) with a deliberately heavy, slow settle — the motion itself drags to make the point — while the letters carry a subtle motion-blur streak on entry.
- Scene 3 (5.4–8.0s): Under "for a game of speed" — the words "FOR A GAME OF SPEED." type on in mono beneath (type-on with caret), small and quick, the contrast of scales making the joke. Everything holds with micro-drift; the ♟ watermark shows a hairline crack (two-piece split, 1px offset).

## Frame 3 — Product intro

- src: compositions/frames/03-product.html
- scene: the wordmark assembles: ♞ HYDRA-CHESS locks up, amber rule draws, spec chip pops
- duration: 9.0s
- poster: 5s
- transition_in: cut
- status: animated
- blueprint: logo-assemble-lockup
- voiceover: "Hydra-Chess. Every move is a real Cardano transaction — confirmed inside a Hydra head, in under a second."
- sfx: soft-click at 0s (transition)
- asset_candidates: none — wordmark built from type + knight glyph; "~800ms" chip pops

Shot sequence:
- Scene 1 (0.0–2.2s): On "Hydra-Chess." — letters cascade into "HYDRA-CHESS" (per-word staggered reveal at character granularity, Cinzel 900, centered, ~70% width) while an amber ♞ knight glyph flips in 3D (3D char flip-decode, single glyph) and docks left of the wordmark. An amber rule draws on beneath (SVG self-draw).
- Scene 2 (2.2–5.2s): On "every move is a real Cardano transaction" — the lockup eases up-frame 12% (camera drift) and three mono tokens reveal sequentially below, each on its VO word: `1 MOVE = 1 TX` → `INSIDE A HYDRA HEAD` → `ZERO FEES` (grid-row assemble, left-to-right, ~50% width, mono uppercase on hairline-border chips).
- Scene 3 (5.2–8.0s): On "in under a second" — a hero chip spring-pops center-right: `~800ms` in amber with a value-scaled counter counting 0→800 fast then locking; ambient glow blooms faintly behind the lockup. Hold with micro-drift.

## Frame 4 — How it works

- src: compositions/frames/04-how-it-works.html
- scene: three stations traversed left→right: STAKE → ESCROW (pot 20₳) → the three spend paths
- duration: 9.0s
- poster: 5s
- transition_in: cut
- status: animated
- blueprint: spatial-pan-stations
- voiceover: "Both players stake into an on-chain escrow. Moves can't touch the pot. Only signatures move money."
- sfx: soft-click at 0s (transition)
- asset_candidates: none — diagram from design-system chips/cards: two player cards, amber escrow vault card, path labels MOVE / SETTLE / TIMEOUT

Shot sequence:
- Scene 1 (0.0–3.0s): One oversized canvas (world wrapper), camera framed on station A: two player cards ("♔ WHITE · alice" / "♚ BLACK · bob", real pane-header style: dark panel, hairline border, mono chips) slide a `10 ₳` amber chip each toward center (cluster→outward in reverse — chips converge) as the VO says "both players stake". Asymmetric 40/60 layout, 2 depth layers.
- Scene 2 (3.0–6.0s): Camera pans right (viewport-change, smooth) to station B on "escrow": an ESCROW card (amber 2px border, ♜ rook glyph, `pot 20 ₳` in Cinzel, tiny mono datum readout `fen · to_move · deadline`) absorbs both chips (scale-swap handoff — chips shrink into it as it brightens). On "moves can't touch the pot" a mono label stamps beneath: `MOVE · 1 SIG · POT CONSERVED`.
- Scene 3 (6.0–9.0s): Camera pans right again on "only signatures move money" to station C: two more path labels reveal sequentially (per-row staggered): `SETTLE · 2-OF-2 · MUTUAL` (amber text) and `TIMEOUT · CLAIM A STALLER` (muted), each with a hairline connector drawing from the escrow card (SVG self-draw). Land held on the escrow + paths, micro-drift.

## Frame 5 — Show the product

- src: compositions/frames/05-show-product.html
- scene: the REAL app — dual-pane lobby screenshot in a framed browser, then a recreated live pane: board + clock + console lines typing on
- duration: 9.0s
- poster: 6s
- transition_in: crossfade
- status: animated
- blueprint: device-surface-showcase
- voiceover: "Two boards. Live clocks. And a console streaming every transaction, every signature — right under the board."
- sfx: soft-click at 0s (transition)
- asset_candidates: assets/app-lobby-dual.png (REAL captured UI — dual lobby with consoles, balances 110/40₳, amber CTA)

Shot sequence:
- Scene 1 (0.0–3.0s): On "two boards" — the REAL screenshot (assets/app-lobby-dual.png) floats centered in a minimal browser chrome (dark frame, traffic-light dots, mono URL bar reading `localhost:5173/?dual=1`), ~78% width, 2 depth layers over the ink ground; slow continuous camera push (multi-phase camera, no drift stop). A small amber tag pops top-right: `REAL UI · NOT A MOCK`.
- Scene 2 (3.0–5.5s): On "live clocks" — a recreated game-pane card slides in from the right (cut-the-curve seam: screenshot eases left as the pane arrives at matched velocity), showing a mid-game board region (CSS-drawn 8×8 with a few Unicode pieces, Sicilian shape), the pot chip `pot 20 ₳`, the green `your move` chip, and the ⏱ `4:51` clock chip.
- Scene 3 (5.5–9.0s): On "a console streaming every transaction" — the pane's console section expands upward and REAL log lines type on sequentially (type-on, mono, color-coded prefixes): `TX    MOVE e2→e4: spending escrow 3c73592c…#0 (redeemer Move, pot conserved)` → `HYDRA → NewTx (1975B)` → `HYDRA ← TxValid e258725f9f…` → `HYDRA ← SnapshotConfirmed #4 (multi-sig by both players)`. The final line's `SnapshotConfirmed` gets a keyword glow in amber. Hold.

## Frame 6 — Killer feature: the clock with teeth

- src: compositions/frames/06-clock-teeth.html
- scene: clock chip flips 0:07 → 0:00 and flashes red; the amber claim strip slams in
- duration: 8.0s
- poster: 5s
- transition_in: cut
- status: animated
- blueprint: kinetic-type-beats
- voiceover: "A chess clock with teeth: stall, and your opponent claims the pot. Enforced by the chain — not by goodwill."
- sfx: soft-click at 0s (transition)
- asset_candidates: none — recreated clock chip + claim strip from the design system (⏱ chip, red flash, amber claim banner with dark text)

Shot sequence:
- Scene 1 (0.0–2.6s): On "a chess clock with teeth" — an oversized ⏱ clock chip (recreated UI chip style but 5× scale, centered, tabular numerals) reads `0:07` and counts DOWN visually 07→00 (discrete value swaps, one per ~300ms — silent; no tick SFX by policy). Around it, faint mono text rails drift (depth layer behind): `deadline: POSIX ms · upper ≤ deadline`.
- Scene 2 (2.6–5.0s): At `0:00` the chip flips red (hard color swap + one subtle shake) as the VO hits "stall"; "STALL = FORFEIT" stamps in Cinzel 900 above (kinetic beat-slam, 2 clusters). On "claims the pot" — the REAL claim-strip recreation slams in beneath (spring-pop, fast): amber-bordered banner `⏱ opponent's clock ran out —` + solid amber button `claim the pot (20 ₳)` in ink-dark text.
- Scene 3 (5.0–8.0s): On "enforced by the chain" — a mono footnote reveals under everything (per-word stagger): `TIMEOUT redeemer · lower bound > deadline · works on L1 after fanout`. A cursor glides in (cursor click + ripple) and presses the claim button — compression + ripple — the button flashes confirm-green for one beat. Hold with micro-drift.

## Frame 7 — Proof: exact settlement

- src: compositions/frames/07-proof.html
- scene: ♛ CHECKMATE stamps; two balance chips count in opposite directions — 100→90 and 50→60
- duration: 6.0s
- poster: 4s
- transition_in: cut
- status: animated
- blueprint: dataviz-countup
- voiceover: "Checkmate settles to Cardano layer one. Exactly. To the lovelace."
- sfx: soft-click at 0s (transition)
- asset_candidates: none — L1 balance chips recreated from the design system; ♛ checkmate glyph

Shot sequence:
- Scene 1 (0.0–2.2s): On "checkmate" — "♛ CHECKMATE" stamps center (kinetic beat-slam, glyph + word as two clusters, Cinzel 900, ~60% width) with a brief ambient glow bloom behind the queen glyph.
- Scene 2 (2.2–5.0s): On "settles to Cardano layer one" — the stamp eases up 15%; two real-style pane-header chips slide in side-by-side (split-tilt cards, shallow tilt, 45%/45%): `♔ alice · L1 100.0 ₳` and `♚ bob · L1 50.0 ₳`. Their numbers run value-scaled counters in OPPOSITION — 100.0→90.0 (dimming slightly) and 50.0→60.0 (brightening, amber flash on land) — locked tabular numerals, synced to finish together on "layer one".
- Scene 3 (5.0–7.0s): On "Exactly. To the lovelace." — a thin amber rule draws under both chips and the mono line `SETTLED ON L1 · Δ ±10.000000 ₳` types on beneath. Full stop stillness — everything freezes except micro-drift.

## Frame 8 — CTA

- src: compositions/frames/08-cta.html
- scene: lockup condenses to an amber terminal card: the repo URL types on; "YOUR MOVE." stamps; ♟→♛ flip
- duration: 6.0s
- poster: 4s
- transition_in: cut
- status: animated
- blueprint: cta-morph-press
- voiceover: "Hydra-Chess. Open source. Nothing mocked. Your move."
- sfx: soft-click at 0s (transition)
- asset_candidates: none — type lockup + terminal-style URL card: github.com/nickthelegend/cardano-hydra-chess

Shot sequence:
- Scene 1 (0.0–1.8s): On "Hydra-Chess." — the ♞ HYDRA-CHESS lockup from Frame 3 re-forms centered but smaller (scale-swap arrival, ~40% width, upper-center), amber rule intact.
- Scene 2 (1.8–3.8s): On "open source, nothing mocked" — an amber card morphs open beneath the lockup (card morph-anchor: grows from a dot to a wide terminal card) and the repo URL types on in ink-dark mono behind a caret: `github.com/nickthelegend/cardano-hydra-chess`; two tiny mono badges pop beside it: `OPEN SOURCE` · `NOTHING MOCKED`.
- Scene 3 (3.8–6.0s): On "your move" — "YOUR MOVE." stamps big under everything (the sanctioned spring-pop with slight overshoot, Cinzel 900) while a ♟ pawn glyph left of it flips in 3D and resolves as ♛ queen (3D char flip-decode, one glyph swap — the promotion). Final hold, micro-drift, glow bloom fading.
