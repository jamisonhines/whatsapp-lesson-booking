// The general Agent's window: one Agent over every booking and chat, opened from
// the robot in the list. Each draft an Agent wrote and nobody has changed or sent has
// a button to its chat, where the user reads and sends it.
import type { Booking } from "../server";
import type { Rpc } from "../app";
import { draftSource } from "../src/draft-by";
import { GENERAL_AGENT, GENERAL_NAME } from "../src/general-agent";
import { AgentWindow } from "./DispatchScreen";

export function GeneralAgent({ chats, onOpen, ...rest }: { /** Every booking and instructor's chat. */ chats: Booking[]; onOpen: (id: string) => void; rpc: Rpc; timeZone: string; report: (e: unknown) => void; refetch: () => void; onBack: () => void }) {
  return (
    <AgentWindow
      {...rest}
      id={GENERAL_AGENT}
      title={`Agent · ${GENERAL_NAME}`}
      hint="Ask where the chats and lessons stand, or say what changed. It can read every chat, update bookings, check your free days and write drafts. It never sends anything."
      backLabel="Back"
      drafts={chats.filter((b) => draftSource(b) === "agent").map((b) => ({ id: b.id, label: `See draft: ${b.client}`, open: () => onOpen(b.id) }))}
    />
  );
}
