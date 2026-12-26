// Making a WhatsApp group from the page: the booking's newest create (create_check), starting one
// (create_start, once per tap), the question when only a Mac in use is left, watching it while it
// runs, and I checked after a Maybe made.
import { useCallback, useEffect, useRef, useState } from "react";
import type { CreateRow, CreateStart } from "../server";
import type { Rpc } from "../app";

const POLL_MS = 3000;
/** How long a maybe-made job can still run on its Mac (the server's CREATE_WAIT_MS). */
export const CREATE_WAIT_MS = 7 * 60_000;

export type CreateAsk = { hostId: string; mac: string; question: string };
export const isRunning = (r: CreateRow | null): r is CreateRow => r !== null && (r.state === "handing" || r.state === "handed");

export type CreateApi = ReturnType<typeof useCreate>;

export function useCreate(rpc: Rpc, booking: string, refetch: () => void, enabled = true) {
  const [row, setRow] = useState<CreateRow | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ask, setAsk] = useState<CreateAsk | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  /** The create this page started (its id), so an old row's result is never shown as this tap's. */
  const [mine, setMine] = useState<string | null>(null);
  const asked = useRef<{ name: string; guests: string[] } | null>(null);
  const [tick, setTick] = useState(0);

  const read = useCallback(async (): Promise<CreateRow | null> => {
    const out = (await rpc.call("create_check", { booking })) as { row: CreateRow | null } | null;
    return out?.row ?? null;
  }, [rpc, booking]);

  useEffect(() => {
    if (!enabled) return;
    let live = true;
    read().then(
      (r) => {
        if (live) setRow(r);
      },
      () => undefined, // the next look tries again
    );
    return () => {
      live = false;
    };
  }, [read, enabled]);

  // While a create runs, read its row every few seconds; when it lands, refresh the booking.
  useEffect(() => {
    if (!isRunning(row)) return;
    const t = setTimeout(async () => {
      try {
        const next = await read();
        setRow(next);
        if (!isRunning(next)) refetch();
      } catch {
        setTick((n) => n + 1);
      }
    }, POLL_MS);
    return () => clearTimeout(t);
  }, [row, tick, read, refetch]);

  const start = async (name: string, guests: string[], confirm?: string) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      const out = (await rpc.call("create_start", confirm === undefined ? { booking, name, guests } : { booking, name, guests, confirm })) as CreateStart;
      if ("ask" in out) {
        asked.current = { name, guests };
        setAsk(out.ask);
        return;
      }
      setAsk(null);
      asked.current = null;
      setMine(out.row.create_id);
      setRow(out.row);
      if (!isRunning(out.row)) refetch();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  /** The question's yes: the same name and people, from the Mac that was asked about. */
  const confirm = () => {
    if (ask === null || asked.current === null) return;
    void start(asked.current.name, asked.current.guests, ask.hostId);
  };
  const cancelAsk = () => {
    setAsk(null);
    asked.current = null;
  };
  const clearError = () => setError(null);

  /** I checked, after a Maybe made. True when it was accepted. */
  const checked = async (): Promise<boolean> => {
    if (row === null) return false;
    try {
      const out = (await rpc.call("create_checked", { create_id: row.create_id })) as { row: CreateRow };
      setRow(out.row);
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      return false;
    }
  };

  return { row, error, ask, busy, mine, start, confirm, cancelAsk, clearError, checked };
}
