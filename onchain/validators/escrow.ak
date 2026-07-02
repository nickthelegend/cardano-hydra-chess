//// Hydra-Chess escrow validator (Plutus V3) — v2 with timeout-forfeit.
////
//// One escrow UTxO per game holds the pot (2 * stake) and the opaque game state.
////   MOVE    (1 sig, side-to-move): exactly one continuing output at this script,
////           pot lovelace conserved, datum transitions structurally (turn flips),
////           tx upper validity bound ≤ deadline (the move landed in time), and the
////           continuing deadline grants the opponent ≥ turn_ms from that bound.
////           Chess legality is NOT checked here — it lives off-chain.
////   SETTLE  (2-of-2): both players sign the exact payout tx; mutual agreement
////           is the only gate.
////   TIMEOUT (1 sig, the side NOT to move): once the tx lower validity bound is
////           past the deadline, the stalled mover forfeits and the opponent
////           takes the pot. Works identically on L1 after fanout (datum rides
////           along), so a dead peer only DELAYS the payout, never freezes it.
////
//// Safety: funds can never be stolen (extraction needs 2-of-2 or a proven
//// stall); the sore-loser "freeze" of v1 is closed by TIMEOUT.

use aiken/collection/list
use aiken/interval.{Finite}
use cardano/address.{Address, Script}
use cardano/assets
use cardano/transaction.{
  InlineDatum, Input, Output, OutputReference, Transaction, placeholder,
}
use hydra_chess/types.{
  Action, Black, GameDatum, Move, Player, Settle, Timeout, White, claimant_key,
  is_valid_move_transition, mover_key,
}

validator escrow {
  spend(
    datum: Option<GameDatum>,
    redeemer: Action,
    own_ref: OutputReference,
    self: Transaction,
  ) {
    expect Some(state) = datum
    when redeemer is {
      Move -> validate_move(state, own_ref, self)
      Settle -> validate_settle(state, self)
      Timeout -> validate_timeout(state, self)
    }
  }

  else(_) {
    fail
  }
}

/// A move advances the opaque state but cannot move funds — and must both land
/// before the mover's deadline and hand the opponent a fair new deadline.
fn validate_move(
  state: GameDatum,
  own_ref: OutputReference,
  self: Transaction,
) -> Bool {
  expect Some(own_input) =
    list.find(self.inputs, fn(i) { i.output_reference == own_ref })
  let script_address = own_input.output.address
  let pot = assets.lovelace_of(own_input.output.value)

  // exactly one continuing output back to the escrow script
  expect [cont] =
    list.filter(self.outputs, fn(o) { o.address == script_address })
  expect InlineDatum(cont_data) = cont.datum
  expect cont_state: GameDatum = cont_data

  // the tx must declare a finite upper bound — that bound proves "the move
  // happened no later than U", and U anchors the opponent's next deadline
  expect Finite(upper) = self.validity_range.upper_bound.bound_type

  and {
    // players / stake / game-id / turn_ms unchanged, turn alternates (FEN opaque)
    is_valid_move_transition(state, cont_state)?,
    // the pot cannot leave via a move
    (assets.lovelace_of(cont.value) == pot)?,
    // only the side to move may move
    list.has(self.extra_signatories, mover_key(state))?,
    // the move landed within the mover's time
    (upper <= state.deadline)?,
    // the opponent gets at least the full allowance from the anchor
    (cont_state.deadline >= upper + state.turn_ms)?,
  }
}

/// Funds leave only with BOTH players' signatures.
fn validate_settle(state: GameDatum, self: Transaction) -> Bool {
  and {
    list.has(self.extra_signatories, state.white)?,
    list.has(self.extra_signatories, state.black)?,
  }
}

/// The stalled mover forfeits: the opponent (and only the opponent) may spend
/// the escrow once the chain is provably past the deadline.
fn validate_timeout(state: GameDatum, self: Transaction) -> Bool {
  expect Finite(lower) = self.validity_range.lower_bound.bound_type
  and {
    (lower > state.deadline)?,
    list.has(self.extra_signatories, claimant_key(state))?,
  }
}

// ---------------------------------------------------------------------------
// Integration tests (build a Transaction and call the handler directly)
// ---------------------------------------------------------------------------

const white_key = #"aaaa"

const black_key = #"bbbb"

const turn = 60_000

const deadline = 1_000_000

fn escrow_address() -> Address {
  Address { payment_credential: Script(#"5c4177"), stake_credential: None }
}

fn game(to_move: Player, fen: ByteArray) -> GameDatum {
  GameDatum {
    white: white_key,
    black: black_key,
    stake: 10,
    to_move,
    fen,
    game_id: #"77",
    turn_ms: turn,
    deadline,
  }
}

fn escrow_utxo(oref: OutputReference, lovelace: Int, d: GameDatum) -> Input {
  Input {
    output_reference: oref,
    output: Output {
      address: escrow_address(),
      value: assets.from_lovelace(lovelace),
      datum: InlineDatum(d),
      reference_script: None,
    },
  }
}

fn cont_out(lovelace: Int, d: GameDatum) -> Output {
  Output {
    address: escrow_address(),
    value: assets.from_lovelace(lovelace),
    datum: InlineDatum(d),
    reference_script: None,
  }
}

fn a_ref() -> OutputReference {
  OutputReference { transaction_id: #"0000", output_index: 0 }
}

// -- MOVE -------------------------------------------------------------------

test move_happy_path() {
  let before = game(White, "pos1")
  // in-time move (upper 950k ≤ 1M) granting black a fresh 60s from the anchor
  let after = GameDatum { ..game(Black, "pos2"), deadline: 950_000 + turn }
  let oref = a_ref()
  let tx =
    Transaction {
      ..placeholder,
      inputs: [escrow_utxo(oref, 20, before)],
      outputs: [cont_out(20, after)],
      extra_signatories: [white_key],
      validity_range: interval.between(900_000, 950_000),
    }
  escrow.spend(Some(before), Move, oref, tx)
}

test move_cannot_drain_pot() {
  let before = game(White, "pos1")
  let after = GameDatum { ..game(Black, "pos2"), deadline: 950_000 + turn }
  let oref = a_ref()
  // continuing output keeps only 5 of the 20 lovelace pot -> must fail
  let tx =
    Transaction {
      ..placeholder,
      inputs: [escrow_utxo(oref, 20, before)],
      outputs: [cont_out(5, after)],
      extra_signatories: [white_key],
      validity_range: interval.between(900_000, 950_000),
    }
  !escrow.spend(Some(before), Move, oref, tx)
}

test move_wrong_player_fails() {
  let before = game(White, "pos1")
  let after = GameDatum { ..game(Black, "pos2"), deadline: 950_000 + turn }
  let oref = a_ref()
  // it's White's turn but only Black signed
  let tx =
    Transaction {
      ..placeholder,
      inputs: [escrow_utxo(oref, 20, before)],
      outputs: [cont_out(20, after)],
      extra_signatories: [black_key],
      validity_range: interval.between(900_000, 950_000),
    }
  !escrow.spend(Some(before), Move, oref, tx)
}

test move_after_deadline_fails() {
  let before = game(White, "pos1")
  let after = GameDatum { ..game(Black, "pos2"), deadline: 1_200_000 + turn }
  let oref = a_ref()
  // upper bound 1.2M is past the 1M deadline — the move came too late
  let tx =
    Transaction {
      ..placeholder,
      inputs: [escrow_utxo(oref, 20, before)],
      outputs: [cont_out(20, after)],
      extra_signatories: [white_key],
      validity_range: interval.between(1_100_000, 1_200_000),
    }
  !escrow.spend(Some(before), Move, oref, tx)
}

test move_shortchanging_opponent_fails() {
  let before = game(White, "pos1")
  // grants black less than turn_ms from the anchor (950k + 60k > 980k)
  let after = GameDatum { ..game(Black, "pos2"), deadline: 980_000 }
  let oref = a_ref()
  let tx =
    Transaction {
      ..placeholder,
      inputs: [escrow_utxo(oref, 20, before)],
      outputs: [cont_out(20, after)],
      extra_signatories: [white_key],
      validity_range: interval.between(900_000, 950_000),
    }
  !escrow.spend(Some(before), Move, oref, tx)
}

// -- SETTLE -----------------------------------------------------------------

test settle_with_both_sigs_ok() {
  let state = game(Black, "checkmate")
  let oref = a_ref()
  let tx =
    Transaction {
      ..placeholder,
      inputs: [escrow_utxo(oref, 20, state)],
      extra_signatories: [white_key, black_key],
    }
  escrow.spend(Some(state), Settle, oref, tx)
}

test settle_single_sig_fails() {
  let state = game(Black, "checkmate")
  let oref = a_ref()
  let tx =
    Transaction {
      ..placeholder,
      inputs: [escrow_utxo(oref, 20, state)],
      extra_signatories: [white_key],
    }
  !escrow.spend(Some(state), Settle, oref, tx)
}

// -- TIMEOUT ----------------------------------------------------------------

test timeout_claim_after_deadline_ok() {
  // White is to move and stalled; Black claims once provably past the deadline
  let state = game(White, "pos9")
  let oref = a_ref()
  let tx =
    Transaction {
      ..placeholder,
      inputs: [escrow_utxo(oref, 20, state)],
      extra_signatories: [black_key],
      validity_range: interval.between(1_000_001, 1_100_000),
    }
  escrow.spend(Some(state), Timeout, oref, tx)
}

test timeout_too_early_fails() {
  let state = game(White, "pos9")
  let oref = a_ref()
  // lower bound is still before the deadline — "now" is not provably late
  let tx =
    Transaction {
      ..placeholder,
      inputs: [escrow_utxo(oref, 20, state)],
      extra_signatories: [black_key],
      validity_range: interval.between(999_999, 1_100_000),
    }
  !escrow.spend(Some(state), Timeout, oref, tx)
}

test timeout_by_stalled_mover_fails() {
  // White stalled and then tries to claim its own forfeit — only Black may
  let state = game(White, "pos9")
  let oref = a_ref()
  let tx =
    Transaction {
      ..placeholder,
      inputs: [escrow_utxo(oref, 20, state)],
      extra_signatories: [white_key],
      validity_range: interval.between(1_000_001, 1_100_000),
    }
  !escrow.spend(Some(state), Timeout, oref, tx)
}
