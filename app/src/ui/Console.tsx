// Per-player live console: this pane's hydra WS events, tx building/signing,
// L1 submissions — the raw truth behind the pretty board.
import { useEffect, useRef, useState } from "react";
import type { ConsoleRow } from "./usePlayer.ts";

const KIND_LABEL: Record<ConsoleRow["kind"], string> = {
  hydra: "HYDRA",
  tx: "TX",
  l1: "L1",
  app: "APP",
  error: "ERR",
};

const hhmmss = (ts: number) => {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}`;
};

export function Console({ side, logs }: { side: string; logs: ConsoleRow[] }) {
  const [open, setOpen] = useState(true);
  const bodyRef = useRef<HTMLDivElement>(null);
  const pinnedRef = useRef(true);

  // autoscroll unless the user scrolled up to read
  useEffect(() => {
    const el = bodyRef.current;
    if (el && pinnedRef.current) el.scrollTop = el.scrollHeight;
  }, [logs, open]);

  return (
    <div className={`console ${open ? "open" : ""}`} data-testid={`console-${side}`}>
      <button className="console-head" onClick={() => setOpen((o) => !o)}>
        <span className="console-dot" /> console
        <span className="console-count">{logs.length}</span>
        <span className="console-toggle">{open ? "▾" : "▸"}</span>
      </button>
      {open && (
        <div
          className="console-body"
          ref={bodyRef}
          onScroll={(e) => {
            const el = e.currentTarget;
            pinnedRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
          }}
        >
          {logs.map((l, i) => (
            <div key={i} className={`console-row k-${l.kind}`}>
              <span className="console-ts">{hhmmss(l.ts)}</span>
              <span className={`console-kind k-${l.kind}`}>{KIND_LABEL[l.kind]}</span>
              <span className="console-msg">{l.msg}</span>
            </div>
          ))}
          {logs.length === 0 && <div className="console-row k-app"><span className="console-msg">— no activity yet —</span></div>}
        </div>
      )}
    </div>
  );
}
