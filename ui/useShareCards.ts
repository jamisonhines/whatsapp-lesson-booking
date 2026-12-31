// What he typed and tapped in the sharing box of each instructor's card. Held by the page, not by the
// card: a card is drawn anew when he looks at another tab or a booking, or when it moves to the settled ones,
// and a share that is on its way must not read as "off" then.
import { useRef, useState, type RefObject } from "react";
import type { Rpc } from "../app";
import type { ShareState } from "../src/share-rpc";

type ShareCard = {
  /** The Google address he typed and has not saved; null: nothing typed. */
  text: string | null;
  /** The box for it is open. */
  open: boolean;
  /** The switch: what was sent and is not answered yet. */
  going: "on" | "off" | null;
  /** Share was sent and has no answer yet, also when turning off was sent after it: it may still reach the server. */
  sharing: boolean;
  /** What the last tap left, until an answer to a read begun after it: `over` is the last read begun before. */
  did: { over: number; state: "starting" | "off" | "cant-check" } | null;
  /** The last refusal. `google`: the address that was sent. */
  failed: { turning: "on" | "off"; why: string; google: string | null } | null;
};
const FRESH: ShareCard = { text: null, open: false, going: null, sharing: false, did: null, failed: null };

export const UNANSWERED = "Your first request to share is still unanswered.";

/** The page's reads of share_state, numbered as they begin: `asked` the last one begun, `shown` the one `share` came with. */
export type Reads = { asked: RefObject<number>; shown: number };

export const words = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

export function useShareCards(rpc: Rpc, refetch: () => void, share: ShareState | null, reads?: Reads) {
  const [cards, setCards] = useState<Record<string, ShareCard>>({});
  // Without numbers every new answer counts as a read begun after the last.
  const own = useRef({ share, shown: 0 });
  if (own.current.share !== share) own.current = { share, shown: own.current.shown + 1 };
  const shown = reads?.shown ?? own.current.shown;
  const asked = () => reads?.asked.current ?? own.current.shown;
  const flights = useRef(new Map<string, { on: boolean; off: boolean; turn: number }>());
  const change = (id: string, patch: (was: ShareCard) => Partial<ShareCard>) =>
    setCards((all) => {
      const was = all[id] ?? FRESH;
      return { ...all, [id]: { ...was, ...patch(was) } };
    });

  /** `email`: whom to share with; null turns it off, also while turning on is still on its way. One of each at a time. */
  const send = async (id: string, email: string | null): Promise<void> => {
    const turning = email === null ? "off" : "on";
    const flight = flights.current.get(id) ?? { on: false, off: false, turn: 0 };
    flights.current.set(id, flight);
    if (flight[turning]) {
      // Turning off is said by the switch already.
      if (email !== null) change(id, () => ({ failed: { turning, why: UNANSWERED, google: email } }));
      return;
    }
    flight[turning] = true;
    const mine = ++flight.turn;
    change(id, () => ({ going: turning, failed: null, ...(email === null ? {} : { sharing: true }) }));
    let refused: string | null = null;
    try {
      if (email === null) await rpc.call("share_off", { id });
      else await rpc.call("share_on", { id, email });
    } catch (cause) {
      refused = words(cause);
    }
    flight[turning] = false;
    if (email !== null) change(id, () => ({ sharing: false }));
    const over = asked();
    if (flight.turn === mine) {
      // A refusal may be a lost answer: the server may have done it all the same, so nothing is known until it is read anew.
      change(id, () => ({
        going: null,
        did: { over, state: refused !== null ? "cant-check" : turning === "on" ? "starting" : "off" },
        failed: refused === null ? null : { turning, why: refused, google: email },
      }));
    } else if (!flight.off) {
      // Share answered after the turning off that followed it: which of the two came last is for Google to say.
      change(id, () => ({ did: { over, state: "cant-check" } }));
    }
    refetch();
  };

  const of = (id: string): ShareCard => {
    const card = cards[id] ?? FRESH;
    return card.did !== null && card.did.over < shown ? { ...card, did: null } : card;
  };
  return { of, change, send };
}
export type ShareCards = ReturnType<typeof useShareCards>;
