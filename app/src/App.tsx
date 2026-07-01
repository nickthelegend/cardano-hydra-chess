// Entry layout. Modes:
//   /?player=white   one tab per player (BroadcastChannel pairs the tabs)
//   /?player=black
//   /?dual=1         both players side-by-side in one window (demo/testing)
import { PlayerPane } from "./ui/PlayerPane.tsx";

export default function App() {
  const params = new URLSearchParams(location.search);
  const dual = params.get("dual") === "1" || !params.get("player");
  const player = (params.get("player") === "black" ? "black" : "white") as "white" | "black";

  return (
    <div className="shell">
      <header className="topbar">
        <h1>♟️ Hydra Chess</h1>
        <span className="tagline">wagered chess inside a Cardano Hydra head — every move is an L2 transaction</span>
      </header>
      {dual ? (
        <div className="dual">
          <PlayerPane side="white" />
          <PlayerPane side="black" />
        </div>
      ) : (
        <div className="single">
          <PlayerPane side={player} />
        </div>
      )}
    </div>
  );
}
