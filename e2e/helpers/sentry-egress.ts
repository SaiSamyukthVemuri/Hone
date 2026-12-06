import { closeSync, existsSync, fstatSync, openSync, readSync } from "node:fs";
import { E2E_SENTRY_EGRESS_GUARD, E2E_SENTRY_EGRESS_LOG } from "./local-env";

export type EgressException = {
  type?: string;
  value?: string;
  mechanism?: { type?: string; handled?: boolean } | null;
};

export type EgressItem = {
  type: string;
  platform?: string;
  transaction?: string;
  message?: string;
  logentry?: string;
  exceptions?: EgressException[];
};

export type EgressRecord = {
  t: string;
  pid: number;
  kind: "envelope" | "refused" | "sink-error";
  via?: string;
  host?: string | null;
  path?: string;
  userAgent?: string | null;
  forwardedHost?: string | null;
  items?: EgressItem[];
};

export type EgressErrorEvent = { record: EgressRecord; item: EgressItem };

export type EgressMark = { offset: number };

export function markSentryEgress(): EgressMark {
  if (!existsSync(E2E_SENTRY_EGRESS_LOG)) return { offset: 0 };
  const fd = openSync(E2E_SENTRY_EGRESS_LOG, "r");
  try {
    return { offset: fstatSync(fd).size };
  } finally {
    closeSync(fd);
  }
}

export function readSentryEgress(mark: EgressMark): EgressRecord[] {
  if (!existsSync(E2E_SENTRY_EGRESS_LOG)) return [];
  const fd = openSync(E2E_SENTRY_EGRESS_LOG, "r");
  let text: string;
  try {
    const size = fstatSync(fd).size;
    if (size <= mark.offset) return [];
    const buffer = Buffer.alloc(size - mark.offset);
    readSync(fd, buffer, 0, buffer.length, mark.offset);
    text = buffer.toString("utf8");
  } finally {
    closeSync(fd);
  }
  const complete = text.slice(0, text.lastIndexOf("\n") + 1);
  return complete
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as EgressRecord);
}

export function errorEvents(records: EgressRecord[]): EgressErrorEvent[] {
  return records.flatMap((record) =>
    (record.items ?? []).filter((item) => item.type === "event").map((item) => ({ record, item })),
  );
}

export function eventTexts(item: EgressItem): string[] {
  return [item.message, item.logentry, ...(item.exceptions ?? []).map((e) => e.value)].filter(
    (t): t is string => typeof t === "string",
  );
}

export function assertSentryEgressGuardWired(
  serverEnv: Record<string, string> | undefined,
): void {
  if ((serverEnv?.NODE_OPTIONS ?? "").includes(E2E_SENTRY_EGRESS_GUARD)) return;
  throw new Error(
    [
      "",
      "=".repeat(72),
      "E2E SENTRY EGRESS GUARD NOT WIRED - refusing to run",
      "=".repeat(72),
      "",
      "  This lane's web server would start without",
      `  ${E2E_SENTRY_EGRESS_GUARD}`,
      "  so everything it sends would reach the operational Sentry project.",
      "  Its environment must carry withSentryEgressGuard(...) as NODE_OPTIONS",
      "  (E2E_WEB_SERVER_ENV in e2e/helpers/local-env.ts, which every lane spreads).",
      "=".repeat(72),
      "",
    ].join("\n"),
  );
}

export const SENTRY_EGRESS_MARK_ENV = "HONE_E2E_SENTRY_EGRESS_MARK";

export function sentryEgressReport(since: EgressMark): string[] {
  return formatSentryEgressReport(readSentryEgress(since));
}

export function formatSentryEgressReport(records: EgressRecord[]): string[] {
  const held = records.filter((r) => r.kind === "envelope").length;
  const refused = records.filter((r) => r.kind === "refused").length;
  const lines = [
    `[sentry egress guard] held ${held} envelope(s) bound for Sentry and refused ` +
      `${refused} raw connection(s) to it during this run.`,
  ];
  const counts = new Map<string, number>();
  for (const { item } of errorEvents(records)) {
    const text = (eventTexts(item)[0] ?? "(no message)").replace(/\s+/g, " ").slice(0, 160);
    const key = `${item.platform ?? "unknown"}: ${text}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  if (counts.size > 0) {
    const total = [...counts.values()].reduce((a, b) => a + b, 0);
    lines.push(`[sentry egress guard] ${total} error event(s) were raised during the run:`);
    for (const [key, n] of counts) lines.push(`    ${n} x ${key}`);
  }
  return lines;
}

export async function waitForSentryEgress<T>(
  pick: (records: EgressRecord[]) => T | undefined,
  { since, timeoutMs = 20_000 }: { since: EgressMark; timeoutMs?: number },
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const found = pick(readSentryEgress(since));
    if (found !== undefined) return found;
    if (Date.now() > deadline) {
      throw new Error(
        `no matching Sentry egress record within ${timeoutMs}ms (log: ${E2E_SENTRY_EGRESS_LOG})`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}
