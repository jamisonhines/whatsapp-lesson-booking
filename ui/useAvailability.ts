// Busy and free from the Timeline and the Calendar. A tap shows at once; the server writes
// it (Google takes a few seconds), then the page reads what is really there. A refusal puts
// the toggle back and says why.
import { useCallback, useMemo, useRef, useState } from "react";
import type { Rpc } from "../app";
import { blocksAt, changeDays, keptReason, type Block, type Ctx, type DayChange } from "../src/availability";

export function useAvailability(o: { rpc: Rpc; refetch: () => void | Promise<void>; report: (cause: unknown) => void; off: Block[]; ctx: Ctx | null }): { off: Block[]; change: (c: DayChange) => void } {
  const { rpc, refetch, report, off, ctx } = o;
  const [waiting, setWaiting] = useState<{ n: number; c: DayChange }[]>([]);
  const count = useRef(0);
  /** The reasons of what he opened, so a second tap brings them back. */
  const reasons = useRef(new Map<string, string>());
  const shown = useMemo(() => (ctx === null ? off : waiting.reduce((now, { c }) => changeDays(c, now, ctx), off)), [off, ctx, waiting]);
  const change = useCallback(
    async (c: DayChange) => {
      if (ctx === null) return;
      const key = `${c.from} ${c.to} ${c.start ?? ""}`;
      const was = c.from === c.to ? keptReason(c.start === null ? shown.filter((b) => b.date === c.from) : blocksAt(shown, c.from, c.start, ctx.rules.lessonMinutes)) : undefined;
      const back = reasons.current.get(key);
      reasons.current.delete(key);
      if (c.open && was !== undefined) reasons.current.set(key, was);
      const sent = c.open || back === undefined ? c : { ...c, what: back };
      const n = ++count.current;
      setWaiting((w) => [...w, { n, c: sent }]);
      let failed: { cause: unknown } | null = null;
      try {
        await rpc.call("availability_set", sent);
      } catch (cause) {
        failed = { cause };
      }
      await refetch();
      setWaiting((w) => w.filter((x) => x.n !== n));
      if (failed === null) return;
      // It is still open, so the next tap closes it with the same reason.
      if (sent.what !== undefined) reasons.current.set(key, sent.what);
      // After the read: a read that works clears the page's last error.
      report(failed.cause);
    },
    [rpc, refetch, report, shown, ctx],
  );
  return { off: shown, change: (c) => void change(c) };
}
