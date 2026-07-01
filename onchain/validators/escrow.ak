//// Hydra-Chess escrow validator (Plutus V3).
////
//// One escrow UTxO per game holds the pot (2 * stake) and the opaque game state.
////   MOVE   (1 sig, side-to-move): exactly one continuing output at this script,
////           pot lovelace conserved, datum transitions structurally (turn flips).
////           Chess legality is NOT checked here — it lives off-chain.
////   SETTLE (2-of-2): the ONLY way funds leave. Both players sign the exact
////           payout tx, so the distribution IS their mutual agreement.
////
//// Safety: the pot can never be STOLEN (extraction needs both keys); worst case
//// it is FROZEN (a party refuses to sign) — the accepted cooperate-only limit.

use aiken/collection/list
use cardano/address.{Address, Script}
use cardano/assets
use cardano/transaction.{
  InlineDatum, Input, Output, OutputReference, Transaction, placeholder,
}
use hydra_chess/types.{
  Action, Black, GameDatum, Move, Player, Settle, White,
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
    }
  }
}

/// A move advances the opaque state but cannot move funds.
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

  and {
    // players / stake / game-id unchanged, turn strictly alternates (FEN opaque)
    is_valid_move_transition(state, cont_state)?,
    // the pot cannot leave via a move
    (assets.lovelace_of(cont.value) == pot)?,
    // only the side to move may move
    list.has(self.extra_signatories, mover_key(state))?,
  }
}

/// Funds leave only with BOTH players' signatures.
fn validate_settle(state: GameDatum, self: Transaction) -> Bool {
  and {
    list.has(self.extra_signatories, state.white)?,
    list.has(self.extra_signatories, state.black)?,
  }
}

// ---------------------------------------------------------------------------
// Integration tests (build a Transaction and call the handler directly)
// ---------------------------------------------------------------------------

const white_key = #"aaaa"

const black_key = #"bbbb"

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

test move_happy_path() {
  let before = game(White, "pos1")
  let after = game(Black, "pos2")
  let oref = a_ref()
  let tx =
    Transaction {
      ..placeholder,
      inputs: [escrow_utxo(oref, 20, before)],
      outputs: [cont_out(20, after)],
      extra_signatories: [white_key],
    }
  escrow.spend(Some(before), Move, oref, tx)
}

test move_cannot_drain_pot() {
  let before = game(White, "pos1")
  let after = game(Black, "pos2")
  let oref = a_ref()
  // continuing output keeps only 5 of the 20 lovelace pot -> must fail
  let tx =
    Transaction {
      ..placeholder,
      inputs: [escrow_utxo(oref, 20, before)],
      outputs: [cont_out(5, after)],
      extra_signatories: [white_key],
    }
  !escrow.spend(Some(before), Move, oref, tx)
}

test move_wrong_player_fails() {
  let before = game(White, "pos1")
  let after = game(Black, "pos2")
  let oref = a_ref()
  // it's White's turn but only Black signed
  let tx =
    Transaction {
      ..placeholder,
      inputs: [escrow_utxo(oref, 20, before)],
      outputs: [cont_out(20, after)],
      extra_signatories: [black_key],
    }
  !escrow.spend(Some(before), Move, oref, tx)
}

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
