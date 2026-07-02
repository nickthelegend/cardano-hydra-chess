// L1 access for the devnet: kupo (UTxO queries) + ogmios (tx submission).
// Reached via vite proxy paths (/kupo, /ogmios) in the browser, or absolute
// URLs from node scripts.
import type { UTxOMap } from "./hydra.ts";

export class L1 {
  readonly kupoBase: string;
  readonly ogmiosBase: string;
  constructor(kupoBase = "/kupo", ogmiosBase = "/ogmios") {
    this.kupoBase = kupoBase;
    this.ogmiosBase = ogmiosBase;
  }

  /** Unspent L1 UTxO at an address, in the cardanonical map shape hydra's /commit expects. */
  async utxoAt(address: string): Promise<UTxOMap> {
    const r = await fetch(`${this.kupoBase}/matches/${address}?unspent`);
    if (!r.ok) throw new Error(`kupo matches → ${r.status}`);
    const matches = (await r.json()) as Array<{
      transaction_id: string;
      output_index: number;
      address: string;
      value: { coins: number; assets: Record<string, number> };
      datum_hash: string | null;
      script_hash: string | null;
    }>;
    const utxo: UTxOMap = {};
    for (const m of matches) {
      // native assets would need policy.name mapping; devnet stakes are ADA-only
      utxo[`${m.transaction_id}#${m.output_index}`] = {
        address: m.address,
        // kupo emits coins as a STRING — coerce or sums concatenate
        value: { lovelace: Number(m.value.coins) },
        datum: null,
        datumhash: null,
        inlineDatum: null,
        inlineDatumRaw: null,
        referenceScript: null,
      };
    }
    return utxo;
  }

  async lovelaceAt(address: string): Promise<number> {
    const u = await this.utxoAt(address);
    return Object.values(u).reduce((s, o) => s + o.value.lovelace, 0);
  }

  /** Shelley genesis slot parameters (for slot ↔ POSIX-ms conversion). */
  async slotConfig(): Promise<{ systemStartMs: number; slotLengthMs: number }> {
    const r = await fetch(this.ogmiosBase, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        method: "queryNetwork/genesisConfiguration",
        params: { era: "shelley" },
        id: 1,
      }),
    });
    const j = await r.json();
    if (j.error) throw new Error(`ogmios genesisConfiguration: ${JSON.stringify(j.error).slice(0, 200)}`);
    return {
      systemStartMs: Date.parse(j.result.startTime),
      slotLengthMs: j.result.slotLength.milliseconds,
    };
  }

  /** Submit a signed tx (cborHex) to L1 via ogmios JSON-RPC over HTTP. */
  async submit(cborHex: string): Promise<string> {
    const r = await fetch(this.ogmiosBase, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        method: "submitTransaction",
        params: { transaction: { cbor: cborHex } },
        id: 1,
      }),
    });
    const j = await r.json();
    if (j.error) throw new Error(`ogmios submit: ${JSON.stringify(j.error).slice(0, 400)}`);
    return j.result?.transaction?.id ?? "";
  }
}
