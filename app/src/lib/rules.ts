// GameRules port — the ONLY chess-aware module. The on-chain escrow treats the
// state blob (FEN) as opaque, so adding another board game = another
// implementation of this interface + its own state encoding. (Platform vision.)
import { Chess } from "chess.js";

export type GameResult =
  | { kind: "white-wins"; reason: string }
  | { kind: "black-wins"; reason: string }
  | { kind: "draw"; reason: string }
  | null;

export interface GameRules {
  initialState(): string;
  /** Apply a move; returns the new state or null if illegal. */
  applyMove(state: string, from: string, to: string, promotion?: string): string | null;
  /** Whose turn is it in this state? */
  sideToMove(state: string): "white" | "black";
  /** Terminal check. */
  outcome(state: string): GameResult;
  /** Is the state string itself well-formed and reachable-looking? */
  isValidState(state: string): boolean;
}

export const chessRules: GameRules = {
  initialState: () => new Chess().fen(),

  applyMove(state, from, to, promotion = "q") {
    try {
      const c = new Chess(state);
      const mv = c.move({ from, to, promotion });
      return mv ? c.fen() : null;
    } catch {
      return null;
    }
  },

  sideToMove(state) {
    return state.split(" ")[1] === "b" ? "black" : "white";
  },

  outcome(state) {
    try {
      const c = new Chess(state);
      if (c.isCheckmate())
        return c.turn() === "w"
          ? { kind: "black-wins", reason: "checkmate" }
          : { kind: "white-wins", reason: "checkmate" };
      if (c.isStalemate()) return { kind: "draw", reason: "stalemate" };
      if (c.isThreefoldRepetition()) return { kind: "draw", reason: "threefold repetition" };
      if (c.isInsufficientMaterial()) return { kind: "draw", reason: "insufficient material" };
      if (c.isDraw()) return { kind: "draw", reason: "50-move rule" };
      return null;
    } catch {
      return null;
    }
  },

  isValidState(state) {
    try {
      new Chess(state);
      return true;
    } catch {
      return false;
    }
  },
};

export type DerivedMove = { san: string; from: string; to: string };

/** The chain stores POSITIONS (FEN), not moves — recover the move that turned
 *  `prevFen` into `nextFen` by searching the legal moves of the position. */
export function deriveMove(prevFen: string, nextFen: string): DerivedMove | null {
  try {
    const c = new Chess(prevFen);
    for (const m of c.moves({ verbose: true })) {
      const t = new Chess(prevFen);
      t.move(m);
      if (t.fen() === nextFen) return { san: m.san, from: m.from, to: m.to };
    }
    return null;
  } catch {
    return null;
  }
}
