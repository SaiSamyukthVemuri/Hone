import os from "node:os";
import path from "node:path";

export function resendLedgerPath(worktree: string, port: number | string): string {
  return path.join(os.tmpdir(), "hone-e2e-resend", `${path.basename(worktree)}-${port}.jsonl`);
}
