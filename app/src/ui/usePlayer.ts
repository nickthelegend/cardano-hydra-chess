// The per-player brain: boots the stack (hydra node + wallet + L1), runs the
// pairing/game/settle state machine, and exposes actions to the components.
import { useEffect, useMemo, useRef, useState, useCallback } from "react";
import { HydraNode, lovelaceAt, type HeadTag } from "../lib/hydra.ts";
import { L1 } from "../lib/l1.ts";
import { devnetWallet, asEnvelope, type PlayerWallet } from "../lib/wallet.ts";
import { findEscrow, type GameState, type Side } from "../lib/escrow.ts";
import { chessRules, type GameResult } from "../lib/rules.ts";
import {
  ensureHeadOpen, depositStake, buildGameStartFromSnapshot, submitAndAwait,
  playMove, buildSettleFromSnapshot, closeAndFanout, claimTimeout,
  loadChainConfig, type GameConfig,
} from "../lib/flows.ts";
import { DEVNET_KEYS } from "../generated/devnetKeys.ts";
import { GameChannel, type ChannelMsg } from "./channel.ts";
import { onLibLog, libLog, type LibLogEntry } from "../lib/log.ts";

export type ConsoleRow = { ts: number; kind: LibLogEntry["kind"]; msg: string };
const MAX_LOG_ROWS = 300;

/** Compact one-liner for a hydra WS event. */
function describeHydraEvent(e: Record<string, any>): string | null {
  switch (e.tag) {
    case "Greetings": return `Greetings — headStatus: ${e.headStatus}`;
    case "PeerConnected": return `PeerConnected ${e.peer ?? ""}`;
    case "PeerDisconnected": return `PeerDisconnected ${e.peer ?? ""}`;
    case "NetworkConnected": return "NetworkConnected (peer network up)";
    case "HeadIsOpen": return "HeadIsOpen — L2 live";
    case "CommitRecorded": return "CommitRecorded (deposit observed on L1)";
    case "CommitApproved": return "CommitApproved (snapshot signed off)";
    case "CommitFinalized": return "CommitFinalized (deposit is in the head)";
    case "TxValid": return `TxValid ${String(e.transactionId ?? e.transaction?.txId ?? "").slice(0, 10)}…`;
    case "TxInvalid": return `TxInvalid: ${JSON.stringify(e.validationError ?? "").slice(0, 120)}`;
    case "SnapshotConfirmed": return `SnapshotConfirmed #${e.snapshot?.number ?? "?"} (multi-sig by both players)`;
    case "PostTxOnChainFailed": return `PostTxOnChainFailed (${e.postTxError?.tag ?? "?"} — race, harmless)`;
    case "HeadIsClosed": return `HeadIsClosed — contestation deadline ${e.contestationDeadline ?? ""}`;
    case "ReadyToFanout": return "ReadyToFanout";
    case "HeadIsFinalized": return "HeadIsFinalized — distributed on L1";
    case "CommandFailed": return `CommandFailed (${e.clientInput?.tag ?? "?"})`;
    case "IgnoredHeadInitializing": return "IgnoredHeadInitializing";
    case "DecommitApproved": case "DecommitFinalized": case "DecommitRequested":
      return e.tag;
    default: return e.tag ? String(e.tag) : null;
  }
}

// --- reload-resume: the escrow UTxO is the real game state; all we must not
// lose across a refresh is WHICH game we're in --------------------------------
const cfgKey = (side: Side) => `hydra-chess:cfg:${side}`;
const saveCfg = (side: Side, cfg: GameConfig) =>
  localStorage.setItem(cfgKey(side), JSON.stringify(cfg));
const loadCfg = (side: Side): GameConfig | null => {
  try {
    const raw = localStorage.getItem(cfgKey(side));
    if (!raw) return null;
    const cfg = JSON.parse(raw) as GameConfig;
    return cfg.gameId && cfg.blackPkh && cfg.whitePkh ? cfg : null;
  } catch { return null; }
};
const clearCfg = (side: Side) => localStorage.removeItem(cfgKey(side));

export type Phase =
  | "boot" | "lobby" | "funding" | "waiting" | "starting"
  | "playing" | "gameover" | "settling" | "settled" | "fanout" | "done" | "error";

export type PlayerModel = {
  side: Side;
  phase: Phase;
  status: string;
  headTag: HeadTag | "?";
  l1Balance: number | null;
  inHeadBalance: number | null;
  address: string;
  game: GameState | null;
  cfg: GameConfig | null;
  optimisticFen: string | null;
  result: (NonNullable<GameResult> & { settled?: boolean }) | null;
  pendingSettle: { cbor: string; resultKind: string; reason: string } | null;
  drawOffered: boolean;
  error: string | null;
  logs: ConsoleRow[];
  // actions
  createGame: (stakeAda: number, turnSeconds?: number) => void;
  joinGame: () => void;
  tryMove: (from: string, to: string) => boolean;
  resign: () => void;
  offerDraw: () => void;
  acceptDraw: () => void;
  signSettle: () => void;
  claimPot: () => void;
  closeHead: () => void;
  offeredCfg: GameConfig | null;
};

export function usePlayer(side: Side): PlayerModel {
  const [phase, setPhase] = useState<Phase>("boot");
  const [status, setStatus] = useState("booting…");
  const [headTag, setHeadTag] = useState<HeadTag | "?">("?");
  const [l1Balance, setL1Balance] = useState<number | null>(null);
  const [inHeadBalance, setInHead] = useState<number | null>(null);
  const [address, setAddress] = useState("");
  const [game, setGame] = useState<GameState | null>(null);
  const [cfg, setCfg] = useState<GameConfig | null>(null);
  const [offeredCfg, setOfferedCfg] = useState<GameConfig | null>(null);
  const [optimisticFen, setOptimisticFen] = useState<string | null>(null);
  const [result, setResult] = useState<PlayerModel["result"]>(null);
  const [pendingSettle, setPendingSettle] = useState<PlayerModel["pendingSettle"]>(null);
  const [drawOffered, setDrawOffered] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [logs, setLogs] = useState<ConsoleRow[]>([]);
  const pushLog = useCallback((kind: ConsoleRow["kind"], msg: string) => {
    setLogs((ls) => [...ls.slice(-(MAX_LOG_ROWS - 1)), { ts: Date.now(), kind, msg }]);
  }, []);

  const ref = useRef<{
    node: HydraNode; l1: L1; wallet: PlayerWallet; chan: GameChannel;
    cfg: GameConfig | null; phase: Phase; busy: boolean;
  } | null>(null);

  const fail = useCallback((e: unknown) => {
    console.error(`[${side}]`, e);
    setError(String((e as Error)?.message ?? e));
    setPhase("error");
  }, [side]);

  // --- boot ------------------------------------------------------------------
  useEffect(() => {
    let dead = false;
    const offs: Array<() => void> = [];
    let bootNode: HydraNode | null = null;
    (async () => {
      const node = new HydraNode(side === "white" ? "/node1" : "/node2");
      bootNode = node;
      const l1 = new L1("/kupo", "/ogmios");
      const wallet = await devnetWallet(DEVNET_KEYS[side].skeyCbor);
      if (dead) return;
      const chan = new GameChannel();
      ref.current = { node, l1, wallet, chan, cfg: null, phase: "boot", busy: false };
      setAddress(wallet.address);
      // console feeds: this pane's hydra WS events + this node's lib actions
      // (unsubscribed on unmount — StrictMode double-mounts otherwise duplicate)
      offs.push(node.onEvent((e) => {
        if (dead) return;
        const line = describeHydraEvent(e as Record<string, unknown>);
        if (line) pushLog("hydra", `← ${line}`);
      }));
      offs.push(onLibLog((entry) => {
        if (dead) return;
        if (entry.src === node.base || entry.src === "*") pushLog(entry.kind, entry.msg);
      }));
      pushLog("app", `wallet ${wallet.address.slice(0, 28)}… (signing key in-browser)`);
      pushLog("app", `connecting to hydra-node ${node.base} …`);
      await node.connect();
      setStatus("ensuring head open…");
      await ensureHeadOpen(node);
      await loadChainConfig(node, l1);
      if (dead) return;
      chan.on(onMsg);
      // reload-resume: if we were mid-game and the escrow still lives in the
      // head, jump straight back to the board
      const saved = loadCfg(side);
      if (saved) {
        const snap = await node.snapshotUtxo().catch(() => ({} as Awaited<ReturnType<HydraNode["snapshotUtxo"]>>));
        const escrow = findEscrow(snap, saved.gameId);
        if (escrow) {
          ref.current!.cfg = saved;
          setCfg(saved);
          setGame(escrow.state);
          setPhase("playing");
          setStatus("game resumed after reload");
          return;
        }
        clearCfg(side);
      }
      setPhase("lobby");
      setStatus("in lobby");
    })().catch(fail);
    return () => {
      dead = true;
      for (const off of offs) off();
      bootNode?.disconnect();
      ref.current?.chan.close();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [side]);

  // keep refs in sync for the message handler
  useEffect(() => { if (ref.current) { ref.current.cfg = cfg; ref.current.phase = phase; } }, [cfg, phase]);

  // --- polling: balances, head tag, game state --------------------------------
  useEffect(() => {
    const t = setInterval(async () => {
      const r = ref.current;
      if (!r) return;
      try {
        const [tag, snap, l1bal] = await Promise.all([
          r.node.headTag(),
          r.node.snapshotUtxo().catch(() => ({})),
          r.l1.lovelaceAt(r.wallet.address).catch(() => null),
        ]);
        setHeadTag(tag);
        if (l1bal !== null) setL1Balance(l1bal);
        setInHead(lovelaceAt(snap, r.wallet.address));
        if (r.cfg) {
          const escrow = findEscrow(snap, r.cfg.gameId);
          if (escrow) {
            setGame(escrow.state);
            setOptimisticFen((o) => (o && o === escrow.state.fen ? null : o));
            const out = chessRules.outcome(escrow.state.fen);
            if (out && r.phase === "playing") { setResult(out); setPhase("gameover"); }
            else if (r.phase === "starting") setPhase("playing");
          } else if (r.phase === "settling" || r.phase === "gameover") {
            // escrow gone = settle landed
            clearCfg(side);
            setPhase("settled");
            setStatus("pot paid in-head — close the head to settle on L1");
          } else if (r.phase === "playing") {
            // escrow vanished mid-game = a TIMEOUT claim landed. Whoever was
            // on the clock forfeited (that's the only unilateral spend).
            setGame((g) => {
              if (g) {
                const iForfeited = g.toMove === side;
                setResult({
                  kind: iForfeited
                    ? side === "white" ? "black-wins" : "white-wins"
                    : side === "white" ? "white-wins" : "black-wins",
                  reason: "timeout forfeit",
                });
              }
              return g;
            });
            clearCfg(side);
            setPhase("settled");
            setStatus("timeout claim executed — close the head to settle on L1");
          }
        }
      } catch { /* transient */ }
    }, 1500);
    return () => clearInterval(t);
  }, []);

  // --- channel handler ---------------------------------------------------------
  const onMsg = useCallback((m: ChannelMsg) => {
    const r = ref.current;
    if (!r) return;
    (async () => {
      switch (m.t) {
        case "offer":
          if (side === "black") setOfferedCfg(m.cfg);
          break;
        case "accept":
          if (side === "white" && r.cfg?.gameId === m.gameId && !r.cfg.blackPkh) {
            const full: GameConfig = { ...r.cfg, blackAddress: m.address, blackPkh: m.pkh };
            r.cfg = full; setCfg(full); saveCfg(side, full);
            setStatus("opponent joined — creating escrow (2-sig)…");
            setPhase("starting");
            const unsigned = await buildGameStartFromSnapshot(r.node, full);
            const half = await r.wallet.signTx(unsigned, true);
            r.chan.send({ t: "start-tx", gameId: full.gameId, cbor: half });
            setStatus("waiting for opponent's signature…");
          }
          break;
        case "start-tx":
          if (side === "black" && r.cfg?.gameId === m.gameId) {
            setStatus("counter-signing game start…");
            setPhase("starting");
            pushLog("tx", "received half-signed game-start from opponent — adding my signature");
            const full = await r.wallet.signTx(m.cbor, true);
            await submitAndAwait(r.node, full, m.gameId, (e) => e !== null, "escrow created");
            setStatus("escrow live — game on!");
          }
          break;
        case "resign":
          if (r.cfg?.gameId === m.gameId && m.side !== side) {
            const res: NonNullable<GameResult> = m.side === "white"
              ? { kind: "black-wins", reason: "resignation" }
              : { kind: "white-wins", reason: "resignation" };
            setResult(res); setPhase("gameover");
            await buildAndSendSettle(res); // winner builds
          }
          break;
        case "draw-offer":
          if (r.cfg?.gameId === m.gameId && m.from !== side) setDrawOffered(true);
          break;
        case "draw-accept":
          if (r.cfg?.gameId === m.gameId) {
            const res: NonNullable<GameResult> = { kind: "draw", reason: "agreement" };
            setResult(res); setPhase("gameover");
            if (side === "white") await buildAndSendSettle(res); // white builds draw settles
          }
          break;
        case "settle-tx":
          if (r.cfg?.gameId === m.gameId) {
            setPendingSettle({ cbor: m.cbor, resultKind: m.resultKind, reason: m.reason });
            setPhase("gameover");
          }
          break;
      }
    })().catch(fail);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [side]);

  // --- settle plumbing ---------------------------------------------------------
  const buildAndSendSettle = useCallback(async (res: NonNullable<GameResult>) => {
    const r = ref.current;
    if (!r?.cfg) return;
    setStatus("building settlement…");
    const unsigned = await buildSettleFromSnapshot(r.node, r.cfg, res, r.wallet.address);
    pushLog("tx", `SETTLE built (${res.kind} by ${res.reason}) — signing my half, sending to opponent`);
    const half = await r.wallet.signTx(unsigned, true);
    r.chan.send({ t: "settle-tx", gameId: r.cfg.gameId, cbor: half, resultKind: res.kind, reason: res.reason });
    setPhase("settling");
    setStatus("waiting for opponent to sign the payout…");
  }, []);

  // when a natural result appears (mate/draw detected), the WINNER builds the
  // settle (white builds on draws) — exactly one side initiates
  useEffect(() => {
    if (phase !== "gameover" || !result || pendingSettle) return;
    const iBuild =
      (result.kind === "white-wins" && side === "white") ||
      (result.kind === "black-wins" && side === "black") ||
      (result.kind === "draw" && result.reason !== "agreement" && side === "white");
    if (iBuild) void buildAndSendSettle(result).catch(fail);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, result?.kind]);

  // --- actions -----------------------------------------------------------------
  const createGame = useCallback((stakeAda: number, turnSeconds = 300) => {
    const r = ref.current;
    if (!r || side !== "white") return;
    (async () => {
      setPhase("funding");
      const stake = Math.round(stakeAda * 1e6);
      const turnMs = Math.max(15, turnSeconds) * 1000;
      setStatus("depositing stake into the head…");
      await depositStake(r.node, r.l1, r.wallet, stake + 2_000_000);
      const gameId = Array.from(crypto.getRandomValues(new Uint8Array(8)))
        .map((b) => b.toString(16).padStart(2, "0")).join("");
      const newCfg: GameConfig = {
        gameId, stake, turnMs,
        whiteAddress: r.wallet.address, blackAddress: "",
        whitePkh: r.wallet.pkh, blackPkh: "",
      };
      setCfg(newCfg); r.cfg = newCfg;
      setPhase("waiting");
      setStatus("waiting for an opponent to join…");
      // (re)broadcast the offer every 2s until someone accepts
      const iv = setInterval(() => {
        if (ref.current?.phase === "waiting") r.chan.send({ t: "offer", cfg: newCfg });
        else clearInterval(iv);
      }, 2000);
      r.chan.send({ t: "offer", cfg: newCfg });
    })().catch(fail);
  }, [side, fail]);

  const joinGame = useCallback(() => {
    const r = ref.current;
    if (!r || side !== "black" || !offeredCfg) return;
    (async () => {
      setPhase("funding");
      setStatus("depositing stake into the head…");
      await depositStake(r.node, r.l1, r.wallet, offeredCfg.stake + 2_000_000);
      const full: GameConfig = { ...offeredCfg, blackAddress: r.wallet.address, blackPkh: r.wallet.pkh };
      setCfg(full); r.cfg = full; saveCfg(side, full);
      r.chan.send({ t: "accept", gameId: full.gameId, address: r.wallet.address, pkh: r.wallet.pkh });
      setPhase("starting");
      setStatus("joined — waiting for escrow…");
    })().catch(fail);
  }, [side, offeredCfg, fail]);

  const tryMove = useCallback((from: string, to: string): boolean => {
    const r = ref.current;
    if (!r?.cfg || !game || phase !== "playing" || r.busy) return false;
    if (game.toMove !== side) return false;
    const nextFen = chessRules.applyMove(optimisticFen ?? game.fen, from, to);
    if (!nextFen) return false;
    setOptimisticFen(nextFen); // instant board update (pending)
    r.busy = true;
    setStatus(`move ${from}→${to} pending…`);
    playMove(r.node, r.wallet, side, r.cfg.gameId, from, to)
      .then(() => setStatus("move confirmed"))
      .catch((e) => { setOptimisticFen(null); setStatus(`move rejected: ${e.message}`); })
      .finally(() => { r.busy = false; });
    return true;
  }, [game, phase, side, optimisticFen]);

  const resign = useCallback(() => {
    const r = ref.current;
    if (!r?.cfg) return;
    const res: NonNullable<GameResult> = side === "white"
      ? { kind: "black-wins", reason: "resignation" }
      : { kind: "white-wins", reason: "resignation" };
    setResult(res); setPhase("gameover");
    r.chan.send({ t: "resign", gameId: r.cfg.gameId, side });
    setStatus("resigned — opponent claims the pot");
  }, [side]);

  const offerDraw = useCallback(() => {
    const r = ref.current;
    if (!r?.cfg) return;
    r.chan.send({ t: "draw-offer", gameId: r.cfg.gameId, from: side });
    setStatus("draw offered…");
  }, [side]);

  const acceptDraw = useCallback(() => {
    const r = ref.current;
    if (!r?.cfg) return;
    setDrawOffered(false);
    r.chan.send({ t: "draw-accept", gameId: r.cfg.gameId });
    const res: NonNullable<GameResult> = { kind: "draw", reason: "agreement" };
    setResult(res); setPhase("gameover");
    if (side === "white") void buildAndSendSettle(res).catch(fail);
  }, [side, buildAndSendSettle, fail]);

  const signSettle = useCallback(() => {
    const r = ref.current;
    if (!r?.cfg || !pendingSettle) return;
    (async () => {
      setStatus("signing settlement…");
      pushLog("tx", "co-signing settlement (2-of-2) — my signature releases the pot");
      const full = await r.wallet.signTx(pendingSettle.cbor, true);
      await submitAndAwait(r.node, full, r.cfg!.gameId, (e) => e === null, "escrow spent");
      clearCfg(side);
      setPendingSettle(null);
      setPhase("settled");
      setStatus("pot paid in-head — close the head to settle on L1");
    })().catch(fail);
  }, [pendingSettle, fail]);

  const claimPot = useCallback(() => {
    const r = ref.current;
    if (!r?.cfg) return;
    (async () => {
      setStatus("claiming the pot — opponent timed out…");
      await claimTimeout(r.node, r.wallet, side, r.cfg!.gameId);
      clearCfg(side);
      setResult({
        kind: side === "white" ? "white-wins" : "black-wins",
        reason: "timeout forfeit",
      });
      setPhase("settled");
      setStatus("pot claimed — close the head to settle on L1");
    })().catch((e) => setStatus(`claim failed: ${(e as Error).message}`));
  }, [side]);

  const closeHead = useCallback(() => {
    const r = ref.current;
    if (!r) return;
    (async () => {
      setPhase("fanout");
      setStatus("closing head — contestation period…");
      await closeAndFanout(r.node);
      setPhase("done");
      setStatus("settled on L1 🎉");
    })().catch(fail);
  }, [fail]);

  return useMemo(() => ({
    side, phase, status, headTag, l1Balance, inHeadBalance, address,
    game, cfg, optimisticFen, result, pendingSettle, drawOffered, error, offeredCfg, logs,
    createGame, joinGame, tryMove, resign, offerDraw, acceptDraw, signSettle, claimPot, closeHead,
  }), [side, phase, status, headTag, l1Balance, inHeadBalance, address, game, cfg,
    optimisticFen, result, pendingSettle, drawOffered, error, offeredCfg, logs,
    createGame, joinGame, tryMove, resign, offerDraw, acceptDraw, signSettle, claimPot, closeHead]);
}
