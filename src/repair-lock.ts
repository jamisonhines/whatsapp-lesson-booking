// Two locks in the repairs folder, so that the plugin's server and the watchdog (and an old and a new server) never do
// the same thing at once. "state" is held for one read and write of a file there; "drive" for as long as someone moves
// repairs on: main, its build, the plugin's reload, a new repair. The system holds a lock for the program that has the
// file open, so one that stops or is killed never leaves it behind. Node-only; macOS, as the sender and the sandbox are.
import { closeSync, constants, mkdirSync, openSync } from "node:fs";
import { dirname, join } from "node:path";

/** open(2) on macOS: the file is opened together with its exclusive lock. node has no name for it. */
const O_EXLOCK = 0x20;
const LOOK_MS = 20;
const WAIT_MS = 10_000;

export const lockPath = (ownData: string, name: "state" | "drive") => join(ownData, "repairs", `${name}.lock`);

export type FileLock = {
  /** False when another holder has it. One that has it already may enter again. */
  enter: () => boolean;
  leave: () => void;
  /** Given up at once, however often it was entered. */
  drop: () => void;
  /** Waits for its turn, then does `work` with the lock. */
  during: <T>(work: () => Promise<T>, waitMs?: number) => Promise<T>;
};

export function fileLock(path: string): FileLock {
  let fd: number | null = null;
  let times = 0;

  const drop = () => {
    times = 0;
    if (fd !== null) closeSync(fd);
    fd = null;
  };
  const enter = () => {
    if (fd === null) {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      try {
        fd = openSync(path, constants.O_RDWR | constants.O_CREAT | constants.O_NONBLOCK | O_EXLOCK, 0o600);
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code === "EAGAIN") return false;
        throw cause;
      }
    }
    times++;
    return true;
  };
  const leave = () => {
    if (times > 0 && --times === 0) drop();
  };
  return {
    enter,
    leave,
    drop,
    during: async (work, waitMs = WAIT_MS) => {
      for (let waited = 0; !enter(); waited += LOOK_MS) {
        if (waited >= waitMs) throw new Error("another program is writing the repair's files");
        await new Promise((r) => setTimeout(r, LOOK_MS));
      }
      try {
        return await work();
      } finally {
        leave();
      }
    },
  };
}
