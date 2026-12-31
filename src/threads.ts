// The few bb thread calls the Agent needs, over the plugin SDK (bb.sdk.threads):
// start a hidden thread, send it a message, read its events, its status, its
// context size, archive it. Messages travel as SDK arguments, never through a
// command line, so nothing in them is ever run by a shell.
import type { BbPluginApi } from "@get-bb/plugin-sdk";

export type ThreadEvent = { seq: number; createdAt: number; type: string; data: Record<string, unknown> };
/** A thread's status and whether it was archived; null when it is missing or deleted. */
export type ThreadInfo = { status: string; archived: boolean };

export type ThreadApi = {
  spawn(a: { title: string; model: string; workspace: string; prompt: string }): Promise<string>;
  tell(threadId: string, text: string): Promise<void>;
  events(threadId: string): Promise<ThreadEvent[]>;
  info(threadId: string): Promise<ThreadInfo | null>;
  contextTokens(threadId: string): Promise<number>;
  archive(threadId: string): Promise<void>;
};

type Threads = BbPluginApi["sdk"]["threads"];

/** Ending a thread for good. Archiving is no hard stop (bb lets a running turn go on for 30 seconds), so it is stopped first. */
export type ThreadEnds = {
  stop(threadId: string): Promise<void>;
  /** The threads, hidden ones too and archived ones not, that work in exactly this folder. */
  inFolder(path: string): Promise<string[]>;
};
export function threadEnds(threads: Threads): ThreadEnds {
  return {
    async stop(threadId) {
      await threads.stop({ threadId });
    },
    async inFolder(path) {
      const out: string[] = [];
      for (let offset = 0; ; offset += LIST_PAGE) {
        const page = await threads.list({ includeHidden: true, limit: LIST_PAGE, offset });
        for (const t of page) if (t.environmentPath === path && t.archivedAt === null) out.push(t.id);
        if (page.length < LIST_PAGE) return out;
      }
    },
  };
}
const PAGE = 100;
const LIST_PAGE = 200;
const NOT_FOUND = /not ?found|no such thread|unknown thread|\b404\b/i;

/** The thread calls for the Agent: threads in `projectId`, run on `hostId` in the locked-down workspace. */
export function sdkThreadApi(threads: Threads, where: { projectId: string; hostId: string }): ThreadApi {
  return {
    async spawn({ title, model, workspace, prompt }) {
      const t = (await threads.spawn({
        projectId: where.projectId,
        environment: { type: "host", hostId: where.hostId, workspace: { type: "unmanaged", path: workspace } },
        providerId: "claude-code",
        model,
        title,
        visibility: "hidden",
        // Never "full": the workspace's settings and guard hook decide every tool call.
        permissionMode: "auto",
        prompt,
      } as Parameters<Threads["spawn"]>[0])) as { id?: unknown };
      if (typeof t?.id !== "string") throw new Error("bb did not return a thread id");
      return t.id;
    },
    async tell(threadId, text) {
      await threads.send({ threadId, input: [{ type: "text", text }], mode: "auto" } as Parameters<Threads["send"]>[0]);
    },
    async events(threadId) {
      const out: ThreadEvent[] = [];
      let after: number | null = null;
      for (;;) {
        const page = (await threads.events.list({ threadId, limit: String(PAGE), order: "asc", ...(after === null ? {} : { afterSeq: String(after) }) })) as unknown as ThreadEvent[];
        for (const e of page) out.push({ seq: Number(e.seq), createdAt: Number(e.createdAt), type: String(e.type), data: (e.data ?? {}) as Record<string, unknown> });
        if (page.length < PAGE) return out;
        after = out[out.length - 1].seq;
      }
    },
    async info(threadId) {
      try {
        const r = (await threads.get({ threadId })) as Record<string, unknown>;
        const t = (typeof r.thread === "object" && r.thread !== null ? r.thread : r) as Record<string, unknown>;
        if (t.deletedAt !== null && t.deletedAt !== undefined) return null;
        return { status: String(t.status ?? "idle"), archived: t.archivedAt !== null && t.archivedAt !== undefined };
      } catch (cause) {
        if (NOT_FOUND.test(cause instanceof Error ? cause.message : String(cause))) return null;
        throw cause;
      }
    },
    async contextTokens(threadId) {
      const r = (await threads.context({ threadId })) as { usage?: { usedTokens?: unknown } | null };
      const used = r?.usage?.usedTokens;
      return typeof used === "number" && Number.isFinite(used) ? used : 0;
    },
    async archive(threadId) {
      await threads.archive({ threadId });
    },
  };
}
