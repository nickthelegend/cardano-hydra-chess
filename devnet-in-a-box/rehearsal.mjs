#!/usr/bin/env node
// Money-grade Hydra Head rehearsal against the local devnet (hydra 2.1.0 API):
//   Init → commit funds (alice/bob/carol) → HeadIsOpen
//   → L2 tx: alice pays bob 10 ADA inside the head (TxValid + SnapshotConfirmed)
//   → Close → ReadyToFanout → Fanout → HeadIsFinalized
//   → verify the L2 transfer materialized on L1.
// GREEN = the entire L1↔L2 settlement machinery works end-to-end.
//
// 2.x API notes (learned the hard way):
//   - there is NO HeadIsInitializing output, and NO pre-open commit phase:
//     Init auto-commits empty for all parties and the head opens EMPTY in ~1s.
//   - funds enter via post-open INCREMENTAL DEPOSITS: POST /commit {utxo} while
//     Open → deposit tx draft → sign with funds key → submit on L1 →
//     DepositActivated → increment → CommitFinalized.
//   - head state via GET /head (tag: Idle → Open → Closed → Final…)
//   - server outputs: HeadIsOpen/Closed, ReadyToFanout, HeadIsFinalized,
//     TxValid/TxInvalid, SnapshotConfirmed, CommitRecorded/Approved/Finalized…
// Uses only node built-ins (WebSocket/fetch, node ≥ 22) + docker exec for
// cardano-cli inside the cardano-node container.
import { execFileSync } from "node:child_process";
import { writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const DEMO = process.env.DEMO_DIR ?? join(process.env.HOME, ".cache/hydra-chess/hydra/demo");
const NODES = [
  { name: "alice", port: 4001, fundsKey: "/devnet/credentials/alice-funds.sk", fundsVk: "/devnet/credentials/alice-funds.vk" },
  { name: "bob",   port: 4002, fundsKey: "/devnet/credentials/bob-funds.sk",   fundsVk: "/devnet/credentials/bob-funds.vk" },
  { name: "carol", port: 4003, fundsKey: "/devnet/credentials/carol-funds.sk", fundsVk: "/devnet/credentials/carol-funds.vk" },
];
const MAGIC = ["--testnet-magic", "42"];
const SOCKET = ["--socket-path", "/devnet/node.socket"];
const PAY_LOVELACE = 10_000_000; // alice → bob inside the head

const log = (m) => console.log(`▸ ${m}`);
const fail = (m) => { console.error(`✗ RED: ${m}`); process.exit(1); };

function ccli(...args) {
  return execFileSync("docker", ["compose", "exec", "-T", "cardano-node", "cardano-cli", ...args],
    { cwd: DEMO, encoding: "utf8" });
}
const addrOf = (node) =>
  ccli("conway", "address", "build", "--payment-verification-key-file", node.fundsVk, ...MAGIC).trim();
const l1Utxo = (addr) =>
  JSON.parse(ccli("conway", "query", "utxo", "--address", addr, ...MAGIC, ...SOCKET, "--out-file", "/dev/stdout"));
const lovelaceOf = (utxo) => Object.values(utxo).reduce((s, o) => s + (o.value?.lovelace ?? 0), 0);

// --- WS plumbing -----------------------------------------------------------
function connect(node) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${node.port}/`);
    const seen = [];
    const waiters = [];
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      seen.push(msg);
      if (["CommandFailed", "PostTxOnChainFailed", "TxInvalid", "InvalidInput"].includes(msg.tag))
        console.error(`  ! ${node.name}: ${msg.tag} ${JSON.stringify(msg.postTxError?.tag ?? msg.validationError ?? "").slice(0, 200)}`);
      for (let i = waiters.length - 1; i >= 0; i--)
        if (waiters[i].pred(msg)) waiters.splice(i, 1)[0].resolve(msg);
    };
    ws.onopen = () => resolve({
      node, ws, seen,
      send: (o) => ws.send(JSON.stringify(o)),
      waitFor: (pred, what, timeoutMs = 120_000) => new Promise((res, rej) => {
        const p = typeof pred === "string" ? (m) => m.tag === pred : pred;
        const hit = seen.find(p);
        if (hit) return res(hit);
        const t = setTimeout(() => rej(new Error(`${node.name}: timeout waiting for ${what ?? pred}`)), timeoutMs);
        waiters.push({ pred: p, resolve: (m) => { clearTimeout(t); res(m); } });
      }),
    });
    ws.onerror = (e) => reject(new Error(`${node.name}: ws error ${e.message ?? e}`));
  });
}

async function headTag(port = 4001) {
  const r = await fetch(`http://127.0.0.1:${port}/head`);
  return (await r.json()).tag;
}
async function waitHead(tagWanted, timeoutMs = 60_000) {
  const t0 = Date.now();
  for (;;) {
    const tag = await headTag();
    if (tag === tagWanted) return;
    if (Date.now() - t0 > timeoutMs) fail(`head never reached ${tagWanted} (still ${tag})`);
    await new Promise((r) => setTimeout(r, 1000));
  }
}

// --- incremental deposit (the 2.x way to get funds into an open head) -------
async function deposit(conn) {
  const { node } = conn;
  const utxo = l1Utxo(addrOf(node));
  if (Object.keys(utxo).length === 0) fail(`${node.name}-funds has no L1 UTxO`);
  log(`${node.name}: depositing ${lovelaceOf(utxo) / 1e6} ADA into the open head…`);
  // 2.x SimpleCommitRequest = the bare UTxO map (no {"utxo": …} wrapper)
  const res = await fetch(`http://127.0.0.1:${node.port}/commit`, { method: "POST", body: JSON.stringify(utxo) });
  if (!res.ok) fail(`${node.name}: /commit → HTTP ${res.status}: ${await res.text()}`);
  const draft = await res.json();
  const dir = mkdtempSync(join(tmpdir(), `commit-${node.name}-`));
  writeFileSync(join(dir, "d.json"), JSON.stringify(draft));
  execFileSync("docker", ["compose", "cp", join(dir, "d.json"), `cardano-node:/devnet/commit-${node.name}.draft`], { cwd: DEMO });
  ccli("conway", "transaction", "sign", "--tx-file", `/devnet/commit-${node.name}.draft`,
    "--signing-key-file", node.fundsKey, "--out-file", `/devnet/commit-${node.name}.signed`);
  ccli("conway", "transaction", "submit", "--tx-file", `/devnet/commit-${node.name}.signed`, ...MAGIC, ...SOCKET);
  // CommitFinalized is a HEAD-LEVEL broadcast (any deposit fires it on every
  // conn), so waiting on the tag races. Ground truth = the deposited value
  // showing up in the head's snapshot UTxO at this node's address.
  const addr = addrOf(node);
  const want = lovelaceOf(utxo);
  const t0 = Date.now();
  for (;;) {
    const snap = await (await fetch(`http://127.0.0.1:${node.port}/snapshot/utxo`)).json();
    const inHead = Object.values(snap).filter((o) => o.address === addr)
      .reduce((s, o) => s + (o.value?.lovelace ?? 0), 0);
    if (inHead >= want) break;
    if (Date.now() - t0 > 120_000) fail(`${node.name}: deposit never appeared in snapshot UTxO`);
    await new Promise((r) => setTimeout(r, 1000));
  }
  log(`${node.name}: deposit visible in snapshot UTxO ✓`);
}

// --- L2 payment ------------------------------------------------------------
async function l2Pay(conns, from, to, lovelace) {
  const fromAddr = addrOf(from.node), toAddr = addrOf(to.node);
  const snap = await (await fetch(`http://127.0.0.1:${from.node.port}/snapshot/utxo`)).json();
  const mine = Object.entries(snap).filter(([, o]) => o.address === fromAddr);
  if (mine.length === 0) fail(`no in-head UTxO for ${from.node.name}`);
  const [txin, out] = mine[0];
  const change = out.value.lovelace - lovelace;
  log(`L2: ${from.node.name} pays ${to.node.name} ${lovelace / 1e6} ADA (in-head fee = 0)…`);
  ccli("conway", "transaction", "build-raw",
    "--tx-in", txin,
    "--tx-out", `${toAddr}+${lovelace}`,
    "--tx-out", `${fromAddr}+${change}`,
    "--fee", "0",
    "--out-file", "/devnet/l2pay.raw");
  ccli("conway", "transaction", "sign", "--tx-file", "/devnet/l2pay.raw",
    "--signing-key-file", from.node.fundsKey, "--out-file", "/devnet/l2pay.signed");
  const signed = JSON.parse(execFileSync("docker",
    ["compose", "exec", "-T", "cardano-node", "cat", "/devnet/l2pay.signed"], { cwd: DEMO, encoding: "utf8" }));
  from.send({ tag: "NewTx", transaction: signed });
  await from.waitFor("TxValid", "TxValid", 30_000);
  await Promise.all(conns.map((c) => c.waitFor("SnapshotConfirmed", "SnapshotConfirmed", 30_000)));
  log("L2 payment confirmed by snapshot on all nodes ★");
}

// --- rehearsal -------------------------------------------------------------
const t0 = Date.now();
log("connecting to hydra-node APIs…");
const conns = await Promise.all(NODES.map(connect));
await Promise.all(conns.map((c) => c.waitFor("Greetings", "Greetings", 15_000)));

const balBefore = Object.fromEntries(NODES.map((n) => [n.name, lovelaceOf(l1Utxo(addrOf(n)))]));
log(`L1 balances before: ${JSON.stringify(balBefore)}`);

let st = await headTag();
if (st === "Idle") {
  log("Init… (2.x: auto-commits empty, head opens immediately)");
  conns[0].send({ tag: "Init" });
  await waitHead("Open");
} else if (st !== "Open") {
  fail(`head is ${st} — run ./run.sh down && ./run.sh up for a fresh devnet`);
}
const preUtxo = await (await fetch("http://127.0.0.1:4001/snapshot/utxo")).json();
if (Object.keys(preUtxo).length > 0) fail("head already holds UTxO — want a fresh empty head");
log("★ HeadIsOpen (empty) — depositing funds…");

for (const c of conns) await deposit(c);

await l2Pay(conns, conns[0], conns[1], PAY_LOVELACE);

log("Close…");
conns[0].send({ tag: "Close" });
await Promise.all(conns.map((c) => c.waitFor("HeadIsClosed", "HeadIsClosed", 120_000)));
log("HeadIsClosed — contestation period…");
await conns[0].waitFor("ReadyToFanout", "ReadyToFanout", 180_000);
conns[0].send({ tag: "Fanout" });
await Promise.all(conns.map((c) => c.waitFor("HeadIsFinalized", "HeadIsFinalized", 120_000)));
log("HeadIsFinalized — funds are back on L1");

const balAfter = Object.fromEntries(NODES.map((n) => [n.name, lovelaceOf(l1Utxo(addrOf(n)))]));
log(`L1 balances after:  ${JSON.stringify(balAfter)}`);
const aliceDelta = balAfter.alice - balBefore.alice;
const bobDelta = balAfter.bob - balBefore.bob;
if (bobDelta !== PAY_LOVELACE) fail(`bob's L1 delta ${bobDelta} ≠ ${PAY_LOVELACE} — L2 payment did not settle`);
if (aliceDelta !== -PAY_LOVELACE) fail(`alice's L1 delta ${aliceDelta} ≠ -${PAY_LOVELACE}`);

console.log(`\n✅ GREEN: Init→Commit→Open→L2 pay→Close→Fanout→L1 settled (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
console.log(`   alice ${aliceDelta / 1e6} ADA, bob +${bobDelta / 1e6} ADA — the head settled real value on L1.`);
process.exit(0);
