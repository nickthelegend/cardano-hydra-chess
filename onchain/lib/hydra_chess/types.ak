//// Core types + pure logic for the Hydra-Chess escrow.
////
//// Design note: this escrow is GAME-AGNOSTIC. It never interprets the board.
//// Chess legality is enforced OFF-chain (chess.js) and made honest by Hydra's
//// unanimous snapshot co-sign. The on-chain job is only to protect the POT:
////   - MOVE  : a single player advances the opaque state; funds cannot leave.
////   - SETTLE: funds leave ONLY with BOTH players' signatures (mutual agreement).
//// Because the state is opaque, swapping chess for another turn-based board game
//// needs no change here — only the off-chain rules module changes.

use aiken/crypto.{VerificationKeyHash}

pub type Player {
  White
  Black
}

/// The escrow UTxO's datum. `fen` is an opaque board encoding the validator
/// never parses. `stake` is lovelace-per-player (pot == 2 * stake), kept for the
/// on-chain record. `game_id` is a nonce distinguishing concurrent games.
pub type GameDatum {
  white: VerificationKeyHash,
  black: VerificationKeyHash,
  stake: Int,
  to_move: Player,
  fen: ByteArray,
  game_id: ByteArray,
}

/// Redeemer. `Move` advances the game (1 sig, pot conserved); `Settle` pays out
/// (2-of-2). No result is trusted on-chain — payout is gated purely by both sigs.
pub type Action {
  Move
  Settle
}

pub fn opponent(p: Player) -> Player {
  when p is {
    White -> Black
    Black -> White
  }
}

/// The key that must sign a MOVE: the side whose turn it is.
pub fn mover_key(state: GameDatum) -> VerificationKeyHash {
  when state.to_move is {
    White -> state.white
    Black -> state.black
  }
}

/// Structural check for a MOVE datum transition. Chess legality is intentionally
/// NOT verified — only the invariants the pot depends on: players, stake and game
/// identity are unchanged, and the turn strictly alternates. FEN is opaque.
pub fn is_valid_move_transition(before: GameDatum, after: GameDatum) -> Bool {
  and {
    after.white == before.white,
    after.black == before.black,
    after.stake == before.stake,
    after.game_id == before.game_id,
    after.to_move == opponent(before.to_move),
  }
}

// ---------------------------------------------------------------------------
// Pure unit tests (run with `aiken check`)
// ---------------------------------------------------------------------------

fn sample() -> GameDatum {
  GameDatum {
    white: #"aa",
    black: #"bb",
    stake: 10,
    to_move: White,
    fen: "startpos",
    game_id: #"77",
  }
}

test opponent_flips() {
  opponent(White) == Black && opponent(Black) == White
}

test mover_is_side_to_move() {
  let d = sample()
  mover_key(d) == #"aa" && mover_key(GameDatum { ..d, to_move: Black }) == #"bb"
}

test valid_transition_flips_turn_and_may_change_fen() {
  let before = sample()
  let after = GameDatum { ..before, to_move: Black, fen: "after-e4" }
  is_valid_move_transition(before, after)
}

test rejects_stake_tamper() {
  let before = sample()
  let after = GameDatum { ..before, to_move: Black, stake: 999 }
  !is_valid_move_transition(before, after)
}

test rejects_player_swap() {
  let before = sample()
  let after = GameDatum { ..before, to_move: Black, white: #"cc" }
  !is_valid_move_transition(before, after)
}

test rejects_non_alternating_turn() {
  let before = sample()
  // turn did not flip
  let after = GameDatum { ..before, fen: "after-e4" }
  !is_valid_move_transition(before, after)
}
