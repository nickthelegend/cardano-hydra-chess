// Tab-to-tab (or pane-to-pane) coordination for pairing and multi-sig
// handshakes. BroadcastChannel reaches every other same-origin context —
// two tabs, or the two panes of dual mode — but never echoes to the sender.
// Moves do NOT go through here: the head snapshot itself is the state sync.
import type { GameConfig } from "../lib/flows.ts";

export type ChannelMsg =
  | { t: "offer"; cfg: GameConfig }                       // white → all: game available
  | { t: "accept"; gameId: string; address: string; pkh: string } // black → white: joined & funded
  | { t: "start-tx"; gameId: string; cbor: string }       // white → black: half-signed game-start
  | { t: "resign"; gameId: string; side: "white" | "black" }
  | { t: "draw-offer"; gameId: string; from: "white" | "black" }
  | { t: "draw-accept"; gameId: string }
  | { t: "settle-tx"; gameId: string; cbor: string; resultKind: string; reason: string };

export class GameChannel {
  private bc: BroadcastChannel;
  private handlers = new Set<(m: ChannelMsg) => void>();

  constructor(name = "hydra-chess") {
    this.bc = new BroadcastChannel(name);
    this.bc.onmessage = (ev) => {
      for (const h of this.handlers) h(ev.data as ChannelMsg);
    };
  }
  send(m: ChannelMsg): void {
    this.bc.postMessage(m);
  }
  on(fn: (m: ChannelMsg) => void): () => void {
    this.handlers.add(fn);
    return () => this.handlers.delete(fn);
  }
  close(): void {
    this.bc.close();
  }
}
