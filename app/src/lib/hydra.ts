// Hydra-node client (2.x API) — WS events + REST.
// Verified against hydra-node 2.1.0 on the local devnet (see rehearsal.mjs):
//  - no HeadIsInitializing; Init opens an EMPTY head in ~1s
//  - funds enter via post-open deposits: POST /commit with the BARE utxo map
//  - deposit ground truth = /snapshot/utxo contents (events are head-level)
//  - L2 txs: {"tag":"NewTx","transaction":<TextEnvelope>} → TxValid → SnapshotConfirmed

export type HydraEvent = { tag: string; [k: string]: unknown };
export type UTxOEntry = {
  address: string;
  value: { lovelace: number; [asset: string]: unknown };
  inlineDatum?: unknown;
  inlineDatumRaw?: string | null;
  datum?: string | null;
  datumhash?: string | null;
  referenceScript?: unknown;
};
export type UTxOMap = Record<string, UTxOEntry>;

export type HeadTag = "Idle" | "Initial" | "Open" | "Closed" | "Final" | string;

export class HydraNode {
  readonly base: string; // e.g. "/node1" (vite proxy) or "http://127.0.0.1:4001"
  private ws?: WebSocket;
  private listeners = new Set<(e: HydraEvent) => void>();
  private wsUrl: string;

  constructor(base: string) {
    this.base = base;
    // ws URL: same-origin proxy path (browser) or absolute (node scripts)
    if (base.startsWith("http")) {
      this.wsUrl = base.replace(/^http/, "ws");
    } else if (typeof location !== "undefined") {
      const proto = location.protocol === "https:" ? "wss:" : "ws:";
      this.wsUrl = `${proto}//${location.host}${base}`;
    } else {
      this.wsUrl = base; // caller passed a ws:// url
    }
  }

  connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;
      ws.onopen = () => resolve();
      ws.onerror = () => reject(new Error(`WS connect failed: ${this.wsUrl}`));
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(typeof ev.data === "string" ? ev.data : "");
          for (const l of this.listeners) l(msg);
        } catch { /* non-JSON frame — ignore */ }
      };
    });
  }

  onEvent(fn: (e: HydraEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Resolves on the first event matching pred; rejects on timeout. */
  waitFor<T extends HydraEvent>(pred: (e: HydraEvent) => boolean, what: string, timeoutMs = 60_000): Promise<T> {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { off(); reject(new Error(`timeout waiting for ${what}`)); }, timeoutMs);
      const off = this.onEvent((e) => {
        if (pred(e)) { clearTimeout(t); off(); resolve(e as T); }
      });
    });
  }

  send(input: Record<string, unknown>): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) throw new Error("hydra WS not connected");
    this.ws.send(JSON.stringify(input));
  }

  /** Tear down the WS + listeners (client-side only; nothing on-chain). */
  disconnect(): void {
    this.listeners.clear();
    this.ws?.close();
  }

  // --- REST ---------------------------------------------------------------
  private async get<T>(path: string): Promise<T> {
    const r = await fetch(`${this.base}${path}`);
    if (!r.ok) throw new Error(`GET ${path} → ${r.status}`);
    return r.json() as Promise<T>;
  }

  headTag(): Promise<HeadTag> {
    return this.get<{ tag: HeadTag }>("/head").then((h) => h.tag);
  }
  snapshotUtxo(): Promise<UTxOMap> {
    return this.get<UTxOMap>("/snapshot/utxo");
  }
  protocolParameters(): Promise<Record<string, unknown>> {
    return this.get("/protocol-parameters");
  }

  /** Draft a deposit (incremental commit) tx for the given L1 utxo. */
  async draftCommit(utxo: UTxOMap): Promise<{ type: string; description: string; cborHex: string }> {
    const r = await fetch(`${this.base}/commit`, { method: "POST", body: JSON.stringify(utxo) });
    if (!r.ok) throw new Error(`POST /commit → ${r.status}: ${await r.text()}`);
    return r.json();
  }

  /** Submit an L2 tx (signed TextEnvelope) into the head. */
  newTx(envelope: { type: string; description: string; cborHex: string }): void {
    this.send({ tag: "NewTx", transaction: envelope });
  }

  init(): void { this.send({ tag: "Init" }); }
  close(): void { this.send({ tag: "Close" }); }
  fanout(): void { this.send({ tag: "Fanout" }); }
}

/** Poll until the head reaches a state tag. */
export async function waitHeadTag(node: HydraNode, wanted: HeadTag, timeoutMs = 60_000): Promise<void> {
  const t0 = Date.now();
  for (;;) {
    const tag = await node.headTag();
    if (tag === wanted) return;
    if (Date.now() - t0 > timeoutMs) throw new Error(`head never reached ${wanted} (still ${tag})`);
    await new Promise((r) => setTimeout(r, 1000));
  }
}

/** Poll until pred(snapshotUtxo) is truthy; returns the utxo map. */
export async function waitSnapshot(
  node: HydraNode,
  pred: (u: UTxOMap) => boolean,
  what: string,
  timeoutMs = 120_000,
): Promise<UTxOMap> {
  const t0 = Date.now();
  for (;;) {
    const u = await node.snapshotUtxo();
    if (pred(u)) return u;
    if (Date.now() - t0 > timeoutMs) throw new Error(`timeout waiting for snapshot: ${what}`);
    await new Promise((r) => setTimeout(r, 800));
  }
}

export const lovelaceAt = (utxo: UTxOMap, address: string): number =>
  Object.values(utxo).filter((o) => o.address === address)
    .reduce((s, o) => s + (o.value?.lovelace ?? 0), 0);
