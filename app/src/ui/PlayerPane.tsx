import { usePlayer } from "./usePlayer.ts";
import { Lobby } from "./Lobby.tsx";
import { Game } from "./Game.tsx";
import { Console } from "./Console.tsx";

const fmt = (l: number | null) => (l === null ? "…" : `${(l / 1e6).toFixed(1)} ₳`);

export function PlayerPane({ side }: { side: "white" | "black" }) {
  const p = usePlayer(side);

  return (
    <section className={`pane ${side}`} data-testid={`pane-${side}`}>
      <div className="pane-head">
        <span className={`chip side-chip ${side}`}>{side === "white" ? "♔ White · alice" : "♚ Black · bob"}</span>
        <span className="chip">head: {p.headTag}</span>
        <span className="chip">L1 {fmt(p.l1Balance)}</span>
        <span className="chip">in-head {fmt(p.inHeadBalance)}</span>
      </div>

      {p.phase === "error" ? (
        <div className="error-box" data-testid={`error-${side}`}>💥 {p.error}</div>
      ) : ["boot", "lobby", "funding", "waiting"].includes(p.phase) ? (
        <Lobby p={p} />
      ) : (
        <Game p={p} />
      )}

      <div className="statusbar" data-testid={`status-${side}`}>{p.status}</div>
      <Console side={side} logs={p.logs} />
    </section>
  );
}
