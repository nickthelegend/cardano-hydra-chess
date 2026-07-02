// Tiny pub-sub logger so the UI consoles can show EXACTLY what the lib does:
// every hydra input/output, every tx built/signed/submitted, every L1 action.
// `src` attributes an entry to a node ("/node1", "/node2") so each pane's
// console shows its own player's activity; "*" entries show on both.

export type LibLogEntry = {
  ts: number;
  src: string;          // "/node1" | "/node2" | "*"
  kind: "hydra" | "tx" | "l1" | "app" | "error";
  msg: string;
};

const listeners = new Set<(e: LibLogEntry) => void>();

export function libLog(src: string, kind: LibLogEntry["kind"], msg: string): void {
  const e: LibLogEntry = { ts: Date.now(), src, kind, msg };
  for (const fn of listeners) fn(e);
}

export function onLibLog(fn: (e: LibLogEntry) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export const shortHash = (h: string, n = 10): string => (h.length > n ? `${h.slice(0, n)}…` : h);
