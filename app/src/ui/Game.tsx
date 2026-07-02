import { useEffect, useMemo, useRef, useState } from "react";
import { Chessboard } from "react-chessboard";
import { chessRules, deriveMove, type DerivedMove } from "../lib/rules.ts";
import type { PlayerModel } from "./usePlayer.ts";

const mmss = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

// per-game move history survives reloads alongside the resume cfg
const histKey = (gameId: string, side: string) => `hydra-chess:hist:${gameId}:${side}`;
const loadHist = (gameId: string, side: string): { fen: string; moves: DerivedMove[] } | null => {
  try { return JSON.parse(localStorage.getItem(histKey(gameId, side)) ?? "null"); } catch { return null; }
};
const saveHist = (gameId: string, side: string, fen: string, moves: DerivedMove[]) =>
  localStorage.setItem(histKey(gameId, side), JSON.stringify({ fen, moves }));

export function Game({ p }: { p: PlayerModel }) {
  const [selected, setSelected] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, []);

  const fen = p.optimisticFen ?? p.game?.fen ?? chessRules.initialState();
  const myTurn = p.phase === "playing" && !p.optimisticFen && p.game?.toMove === p.side;
  const pot = p.game ? (p.game.stake * 2) / 1e6 : 0;
  const remaining = p.game ? p.game.deadline - now : null;
  // opponent is on the clock and it ran out → I can claim the pot
  const canClaim =
    p.phase === "playing" && p.game !== null &&
    p.game.toMove !== p.side && remaining !== null && remaining <= -1500;

  // --- move history: derive moves by diffing confirmed FENs ------------------
  const [moves, setMoves] = useState<DerivedMove[]>([]);
  const histRef = useRef<{ gameId: string; fen: string } | null>(null);
  useEffect(() => {
    if (!p.game || !p.cfg) return;
    const { gameId } = p.cfg;
    const confirmedFen = p.game.fen;
    if (!histRef.current || histRef.current.gameId !== gameId) {
      const stored = loadHist(gameId, p.side);
      const startFen = chessRules.initialState();
      if (stored && stored.fen === confirmedFen) {
        histRef.current = { gameId, fen: stored.fen };
        setMoves(stored.moves);
      } else {
        histRef.current = { gameId, fen: startFen };
        setMoves([]);
      }
    }
    if (histRef.current.fen !== confirmedFen) {
      const mv = deriveMove(histRef.current.fen, confirmedFen);
      histRef.current = { gameId, fen: confirmedFen };
      setMoves((ms) => {
        const next = mv ? [...ms, mv] : ms;
        saveHist(gameId, p.side, confirmedFen, next);
        return next;
      });
    }
  }, [p.game?.fen, p.cfg?.gameId, p.side]);
  const lastMove = moves.length ? moves[moves.length - 1] : null;

  const squareStyles = useMemo(() => {
    const s: Record<string, React.CSSProperties> = {};
    if (lastMove && !p.optimisticFen) {
      s[lastMove.from] = { background: "rgba(242, 182, 76, .28)" };
      s[lastMove.to] = { background: "rgba(242, 182, 76, .45)" };
    }
    if (selected) s[selected] = { outline: "3px solid #f2b64c", outlineOffset: "-3px" };
    return s;
  }, [selected, lastMove, p.optimisticFen]);

  const attemptMove = (from: string, to: string): boolean => {
    setSelected(null);
    return p.tryMove(from, to);
  };

  const options = {
    id: `board-${p.side}`,
    position: fen,
    boardOrientation: p.side,
    allowDragging: myTurn,
    squareStyles,
    onPieceDrop: ({ sourceSquare, targetSquare }: { sourceSquare: string; targetSquare: string | null }) =>
      targetSquare ? attemptMove(sourceSquare, targetSquare) : false,
    // click-to-move: first click selects own piece, second click targets
    onSquareClick: ({ square, piece }: { square: string; piece: { pieceType: string } | null }) => {
      if (!myTurn) return;
      if (selected && square !== selected) {
        if (attemptMove(selected, square)) return;
      }
      const mine = piece && piece.pieceType.startsWith(p.side === "white" ? "w" : "b");
      setSelected(mine ? square : null);
    },
  };

  return (
    <div className="game">
      <div className="game-info">
        <span className="chip pot" data-testid={`pot-${p.side}`}>pot {pot} ₳</span>
        <span className={`chip turn ${myTurn ? "mine" : ""}`} data-testid={`turn-${p.side}`}>
          {p.result ? "game over"
            : p.optimisticFen ? "confirming…"
            : p.game?.toMove === p.side ? "your move" : "opponent's move"}
        </span>
        {p.phase === "playing" && remaining !== null && !p.result && (
          <span
            className={`chip clock ${remaining < 15_000 ? "low" : ""}`}
            data-testid={`clock-${p.side}`}
            title={p.game?.toMove === p.side ? "your clock" : "opponent's clock"}
          >
            ⏱ {mmss(remaining)}
          </span>
        )}
        {p.phase === "playing" && (
          <span className="actions">
            <button className="ghost" data-testid={`resign-${p.side}`} onClick={p.resign}>resign</button>
            <button className="ghost" onClick={p.offerDraw}>offer draw</button>
          </span>
        )}
      </div>

      {canClaim && (
        <div className="claim-strip" data-testid={`claim-strip-${p.side}`}>
          ⏱ opponent's clock ran out —
          <button className="primary" data-testid={`claim-pot-${p.side}`} onClick={p.claimPot}>
            claim the pot ({pot} ₳)
          </button>
        </div>
      )}

      <div className="board-wrap">
        <Chessboard options={options} />
      </div>

      {moves.length > 0 && (
        <div className="moves-panel" data-testid={`moves-${p.side}`}>
          {moves.map((m, i) =>
            i % 2 === 0 ? (
              <span key={i} className="move-pair">
                <span className="move-no">{i / 2 + 1}.</span> {m.san}
                {moves[i + 1] ? ` ${moves[i + 1].san}` : ""}
              </span>
            ) : null,
          )}
        </div>
      )}

      {p.drawOffered && (
        <div className="modal">
          <div className="modal-card">
            <h3>🤝 draw offered</h3>
            <p>split the pot {pot} ₳ ({pot / 2} ₳ each)?</p>
            <button className="primary" onClick={p.acceptDraw}>accept draw</button>
          </div>
        </div>
      )}

      {p.pendingSettle && (
        <div className="modal" data-testid={`settle-modal-${p.side}`}>
          <div className="modal-card">
            <h3>💰 settlement ready</h3>
            <p>
              result: <b>{p.pendingSettle.resultKind}</b> by {p.pendingSettle.reason}.<br />
              co-sign to release the pot ({pot} ₳) per this result.
            </p>
            <button className="primary" data-testid={`sign-settle-${p.side}`} onClick={p.signSettle}>
              sign settlement
            </button>
          </div>
        </div>
      )}

      {p.result && !p.pendingSettle && (
        <div className={`banner ${p.result.kind}`} data-testid={`result-${p.side}`}>
          {p.result.kind === "draw" ? "🤝 draw" :
            (p.result.kind === "white-wins") === (p.side === "white")
              ? `🏆 you win the pot (${pot} ₳)!` : "😞 you lost the wager"}
          <span className="reason"> — {p.result.reason}</span>
        </div>
      )}

      {(p.phase === "settled" || p.phase === "fanout" || p.phase === "done") && (
        <div className="settle-strip">
          {p.phase === "settled" && (
            <button className="primary" data-testid={`close-head-${p.side}`} onClick={p.closeHead}>
              close head → payout on L1
            </button>
          )}
          {p.phase === "fanout" && <span className="pulse">closing + fanout — funds travelling to L1…</span>}
          {p.phase === "done" && <span data-testid={`done-${p.side}`}>✅ settled on L1 — check your L1 balance above</span>}
        </div>
      )}
    </div>
  );
}
