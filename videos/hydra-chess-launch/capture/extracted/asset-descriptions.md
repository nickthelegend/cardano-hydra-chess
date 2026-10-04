# Asset descriptions

- `assets/app-lobby-dual.png` (1920x1080 view, dark) — REAL screenshot of the live Hydra Chess app in dual-player lobby mode: two panes (♔ White · alice / ♚ Black · bob), header chips showing head:Open + L1 balances (110.0₳ / 40.0₳), stake input (10₳), turn-time select (5 min/move), amber "create game · 10 ₳" CTA button, and live per-player consoles at the bottom showing real log lines (wallet address, "connecting to hydra-node /node1", "← Greetings — headStatus: Open"). Dark theme #0e1116, amber accent #f2b64c. Safe for full-bleed or framed-browser presentation; content is crisp at 1x.

No other raster assets were captured (the app is a live SPA; boards/pieces are DOM-rendered).
Action states (mid-game board with clocks, settle modal, claim-pot strip, console streams)
should be recreated as pixel-faithful HTML using the design tokens — exact CSS variables
are in tokens.json and real console/tx line samples are in visible-text.txt.
