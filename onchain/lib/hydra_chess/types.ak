//// Core types + pure logic for the Hydra-Chess escrow.
////
//// Design note: this escrow is GAME-AGNOSTIC. It never interprets the board.
//// Chess legality is enforced OFF-chain (chess.js) and made honest by Hydra's
//// unanimous snapshot co-sign. The on-chain job is only to protect the POT:
////   - MOVE   : a single player advances the opaque state; funds cannot leave.
////   - SETTLE : funds leave with BOTH players' signatures (mutual agreement).
////   - TIMEOUT: if the side to move stalls past its deadline, the OPPONENT
////              claims the pot unilaterally. Because the escrow UTxO fans out
////              to L1 with its datum intact, this path also works on L1 after
////              a head close — the pot can be delayed, never frozen.
//// Because the state is opaque, swapping chess for another turn-based board
//// game needs no change here — only the off-chain rules module changes.

use aiken/crypto.{VerificationKeyHash}

pub type Player {
  White
  Black
}

/// The escrow UTxO's datum. `fen` is an opaque board encoding the validator
/// never parses. `stake` is lovelace-per-player (pot == 2 * stake), kept for
/// the on-chain record. `game_id` is a nonce distinguishing concurrent games.
/// `turn_ms` is the per-move allowance; `deadline` (POSIX ms) is when the
/// side to move forfeits.
pub type GameDatum {
  white: VerificationKeyHash,
  black: VerificationKeyHash,
  stake: Int,
  to_move: Player,
  fen: ByteArray,
  game_id: ByteArray,
  turn_ms: Int,
  deadline: Int,
}

/// Redeemer. `Move` advances the game (1 sig, pot conserved); `Settle` pays
/// out (2-of-2); `Timeout` forfeits a stalled mover (opponent's sig, only
/// after `deadline`). No result is trusted on-chain.
pub type Action {
  Move
  Settle
  Timeout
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

/// The key that may claim a TIMEOUT: the side NOT to move (the wronged party).
pub fn claimant_key(state: GameDatum) -> VerificationKeyHash {
  when state.to_move is {
    White -> state.black
    Black -> state.white
  }
}

/// Structural check for a MOVE datum transition. Chess legality is intentionally
/// NOT verified — only the invariants the pot depends on: players, stake, game
/// identity and time allowance are unchanged, and the turn strictly alternates.
/// FEN is opaque; the new deadline is checked in the validator (needs tx range).
pub fn is_valid_move_transition(before: GameDatum, after: GameDatum) -> Bool {
  and {
    after.white == before.white,
    after.black == before.black,
    after.stake == before.stake,
    after.game_id == before.game_id,
    after.turn_ms == before.turn_ms,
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
    turn_ms: 60_000,
    deadline: 1_000_000,
  }
}

test opponent_flips() {
  opponent(White) == Black && opponent(Black) == White
}

test mover_is_side_to_move() {
  let d = sample()
  mover_key(d) == #"aa" && mover_key(GameDatum { ..d, to_move: Black }) == #"bb"
}

test claimant_is_other_side() {
  let d = sample()
  claimant_key(d) == #"bb" && claimant_key(GameDatum { ..d, to_move: Black }) == #"aa"
}

test valid_transition_flips_turn_and_may_change_fen() {
  let before = sample()
  let after =
    GameDatum { ..before, to_move: Black, fen: "after-e4", deadline: 1_070_000 }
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

test rejects_turn_allowance_tamper() {
  let before = sample()
  // mover tries to shrink the opponent's future time allowance
  let after = GameDatum { ..before, to_move: Black, turn_ms: 1 }
  !is_valid_move_transition(before, after)
}
