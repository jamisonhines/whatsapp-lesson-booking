// The version of bb on the Mac the server runs on (`bb --version`), for the daily check's record.
import { execFile } from "node:child_process";

/** The first x.y.z `bb --version` prints; null on any error. */
export async function bbVersion(): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      execFile(process.env.BB_CLI || "bb", ["--version"], { timeout: 5_000 }, (error, stdout) => {
        if (error) return resolve(null);
        resolve(/\d+\.\d+\.\d+/.exec(String(stdout))?.[0] ?? null);
      });
    } catch {
      resolve(null);
    }
  });
}
