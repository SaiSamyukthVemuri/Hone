import { closeSync, existsSync, fstatSync, openSync, readSync } from "node:fs";
import { E2E_WEB_SERVER_ENV } from "./local-env";

// SCH-001. Reads what the lane's server tried to email, as recorded by the fake
// Resend transport. The file is append-only and outlives a run, so a reader
// takes a MARK (the file's length) before acting and reads only what was
// appended after it. Recipient and subject always; when the lane arms HONE_E2E_FAKE_RESEND_LEDGER_BODIES=1 a line also carries link targets and body
// hashes, and the text/html bodies for @harness.local recipients only. The file is 0600 in a 0700 directory.

export type ResendLedgerRecord = {
  t: string;
  pid: number;
  mode: "success" | "reject" | "throw" | "failonce" | "hold";
  to: string;
  subject: string;
  text?: string;
  html?: string;
  hrefs?: string[];
  text_sha256?: string;
  html_sha256?: string;
};

export type ResendLedgerMark = { offset: number };

function ledgerPath(): string {
  const file = E2E_WEB_SERVER_ENV.HONE_E2E_FAKE_RESEND_LEDGER;
  if (!file) {
    throw new Error(
      "HONE_E2E_FAKE_RESEND_LEDGER is not set in E2E_WEB_SERVER_ENV: the fake Resend ledger is not wired for this lane.",
    );
  }
  return file;
}

export function markResendLedger(): ResendLedgerMark {
  const file = ledgerPath();
  if (!existsSync(file)) return { offset: 0 };
  const fd = openSync(file, "r");
  try {
    return { offset: fstatSync(fd).size };
  } finally {
    closeSync(fd);
  }
}

/**
 * Whose mail a reader may see. The ledger is shared by every Playwright worker
 * on the lane's server, so an unscoped read also returns other workers' sends.
 * `to` is one exact recipient (case-insensitive); `runId` is every recipient
 * whose address carries a seed's run id, which all seeded addresses do.
 */
export type ResendLedgerScope = { to: string } | { runId: string };

function inScope(scope: ResendLedgerScope): (record: ResendLedgerRecord) => boolean {
  if ("to" in scope) {
    const to = scope.to.toLowerCase();
    return (record) => record.to.toLowerCase() === to;
  }
  const runId = scope.runId.toLowerCase();
  if (!runId) throw new Error("readResendLedger: an empty runId would match every recipient.");
  return (record) => record.to.toLowerCase().includes(runId);
}

/** Every complete record appended since `mark` whose recipient is in `scope`. */
export function readResendLedger(mark: ResendLedgerMark, scope: ResendLedgerScope): ResendLedgerRecord[] {
  const file = ledgerPath();
  if (!existsSync(file)) return [];
  const fd = openSync(file, "r");
  let text: string;
  try {
    const size = fstatSync(fd).size;
    const length = Math.max(0, size - mark.offset);
    const buf = Buffer.alloc(length);
    if (length > 0) readSync(fd, buf, 0, length, mark.offset);
    text = buf.toString("utf8");
  } finally {
    closeSync(fd);
  }
  const complete = text.slice(0, text.lastIndexOf("\n") + 1);
  return complete
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Omit<ResendLedgerRecord, "to"> & { to: string | string[] })
    // An operator email (critical ops alert, HON-84 signup alert) is ONE send to a list; the ledger stores its `to` as an array.
    // Joined here, so every reader keeps comparing a string and a one-address list reads as that address.
    .map((r) => ({ ...r, to: Array.isArray(r.to) ? r.to.join(",") : r.to }))
    .filter(inScope(scope));
}
