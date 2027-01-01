// bb-plugin-lessons: the part that runs on each Mac, inside its bb daemon.
//
// Reads: readChat (one client's WhatsApp chat from this Mac's WhatsApp
// database), readGroup (one group chat), newest (the newest message of each
// watched chat), sharedGroups (the groups shared with some numbers),
// listPeople (every private chat's number, name and last message time),
// searchChats (the private chats that hold one of some words, never their text),
// studyRead (the instructor's own messages across every chat, for the
// one-time study), lookupName, readPhoto, and status (what this Mac says about itself before
// a send). Writes: send hands one job file to Lessons Sender,
// the separate app that presses Send; sendResult reads its result. create hands
// a make-a-group job the same way; createResult reads its result. repairLook
// reads what a repair may see: results, the sender's scrubbed log tail and the
// status time. This entry never types or clicks anything itself.
import { homedir } from "node:os";
import { experimental_defineHostEntry } from "@get-bb/plugin-sdk";
import { hostContract } from "./src/chat";
import { issuedTooLongAgo, readCreateResult, readRepairEvidence, readResult, writeCreateJob, writeJob } from "./src/job-files";
import { readMacState } from "./src/mac-status";
import { listPeople, lookupName, newestMessages, readChat, readGroup, readPhoto, searchChats, sharedGroups, studyRead } from "./src/wa-read";

export default experimental_defineHostEntry({
  contract: hostContract,
  handlers: {
    readChat: ({ phone, limit }, context) => readChat(phone, limit, { signal: context.signal }),
    readGroup: ({ jid, limit }, context) => readGroup(jid, limit, { signal: context.signal }),
    newest: ({ phones, groups }, context) => newestMessages(phones, groups, { signal: context.signal }),
    sharedGroups: ({ phones }, context) => sharedGroups(phones, { signal: context.signal }),
    studyRead: ({ skip, perChat }, context) => studyRead(skip, perChat, { signal: context.signal }),
    listPeople: (_input, context) => listPeople({ signal: context.signal }),
    searchChats: ({ words, days }, context) => searchChats(words, days, { signal: context.signal }),
    lookupName: ({ phone }, context) => lookupName(phone, { signal: context.signal }),
    readPhoto: ({ phone }, context) => readPhoto(phone, { signal: context.signal }),
    status: () => readMacState(),
    send: async ({ issued_at, ...job }, context) => {
      // A call that arrives late (or was given up on) writes nothing: the server already counts it as maybe sent.
      if (context.signal.aborted) throw new Error("The send was called off before it was written.");
      if (issuedTooLongAgo(issued_at, Date.now())) throw new Error("This send reached the Mac too late, so nothing was written.");
      await writeJob(homedir(), job, new Date());
      return { handed: true as const };
    },
    sendResult: ({ send_id, measure }) => readResult(homedir(), send_id, measure),
    repairLook: ({ send_ids, log_lines }) => readRepairEvidence(homedir(), send_ids, log_lines),
    create: async ({ issued_at, ...job }, context) => {
      // As send: a late or called-off call writes nothing, and the server counts it as maybe made.
      if (context.signal.aborted) throw new Error("Making the group was called off before it was written.");
      if (issuedTooLongAgo(issued_at, Date.now())) throw new Error("This reached the Mac too late, so nothing was written.");
      await writeCreateJob(homedir(), job, new Date());
      return { handed: true as const };
    },
    createResult: ({ create_id }) => readCreateResult(homedir(), create_id),
  },
});
