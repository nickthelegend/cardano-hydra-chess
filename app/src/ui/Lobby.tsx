import { useState } from "react";
import type { PlayerModel } from "./usePlayer.ts";

export function Lobby({ p }: { p: PlayerModel }) {
  const [stake, setStake] = useState(10);
  const busy = p.phase === "funding" || p.phase === "waiting" || p.phase === "boot";

  return (
    <div className="lobby">
      <div className="board-placeholder">
        <div className="big-piece">{p.side === "white" ? "♔" : "♚"}</div>
        {p.phase === "waiting" && <div className="pulse">broadcasting game offer…</div>}
        {p.phase === "funding" && <div className="pulse">depositing stake…</div>}
      </div>

      {p.side === "white" ? (
        <div className="lobby-controls">
          <label>
            stake (₳ each)
            <input
              type="number" min={2} max={40} value={stake} data-testid="stake-input"
              onChange={(e) => setStake(Number(e.target.value))} disabled={busy}
            />
          </label>
          <button
            className="primary" data-testid="create-game"
            onClick={() => p.createGame(stake)} disabled={busy || p.phase !== "lobby"}
          >
            {p.phase === "waiting" ? "waiting for opponent…" : `create game · ${stake} ₳`}
          </button>
          <p className="hint">the pot ({stake * 2} ₳) locks into the Aiken escrow; winner takes it.</p>
        </div>
      ) : (
        <div className="lobby-controls">
          {p.offeredCfg ? (
            <button className="primary" data-testid="join-game" onClick={p.joinGame} disabled={busy || p.phase !== "lobby"}>
              join game · stake {(p.offeredCfg.stake / 1e6).toFixed(0)} ₳
            </button>
          ) : (
            <p className="hint pulse">waiting for white to create a game…</p>
          )}
        </div>
      )}
    </div>
  );
}
