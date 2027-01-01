import "server-only";

import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";

function deployedEnvironmentSignal(env: NodeJS.ProcessEnv): string | null {
  if (env.VERCEL === "1") return "VERCEL";
  if (env.VERCEL_ENV) return `VERCEL_ENV=${env.VERCEL_ENV}`;
  if (env.AWS_REGION || env.AWS_EXECUTION_ENV) return "AWS";
  if (env.KUBERNETES_SERVICE_HOST) return "KUBERNETES";
  return null;
}

export function assertFakeResendNotRequestedInDeployment(
  env: NodeJS.ProcessEnv = process.env,
): void {
  if (env.HONE_E2E_FAKE_RESEND !== "1") return;
  const signal = deployedEnvironmentSignal(env);
  if (signal) {
    throw new Error(
      `HONE_E2E_FAKE_RESEND must never be set in a deployed environment (${signal}).`,
    );
  }
}

export function isE2eFakeResendEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return (
    env.HONE_E2E_FAKE_RESEND === "1" &&
    deployedEnvironmentSignal(env) === null
  );
}

export type FakeResendMode = "success" | "reject" | "throw" | "failonce" | "hold";

const KNOWN_MODES = new Set<FakeResendMode>([
  "success",
  "reject",
  "throw",
  "failonce",
  "hold",
]);

function asMode(value: string | undefined): FakeResendMode | null {
  return value && KNOWN_MODES.has(value as FakeResendMode)
    ? (value as FakeResendMode)
    : null;
}

export function fakeResendModeFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): FakeResendMode {
  return asMode(env.HONE_E2E_FAKE_RESEND_MODE) ?? "success";
}

export const HOLD_MS = 4_000;

export function fakeResendModeForRecipient(
  to: string,
  env: NodeJS.ProcessEnv = process.env,
): FakeResendMode {
  const forced = asMode(env.HONE_E2E_FAKE_RESEND_MODE);
  if (forced) return forced;
  const localPart = to.split("@")[0] ?? "";
  const prefix = localPart.split("+")[0]?.toLowerCase();
  const byPrefix = asMode(prefix);
  if (byPrefix) return byPrefix;
  return asMode(env.HONE_E2E_FAKE_RESEND_DEFAULT_MODE) ?? "success";
}

export type FakeResendLedgerRecord = {
  t: string;
  pid: number;
  mode: FakeResendMode;
  to: string | string[];
  subject: string;
  text?: string;
  html?: string;
  hrefs?: string[];
  text_sha256?: string;
  html_sha256?: string;
};

export const LEDGER_BODY_MAX_CHARS = 20_000;

export function fakeResendLedgerBodiesEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.HONE_E2E_FAKE_RESEND_LEDGER_BODIES === "1" && fakeResendLedgerPath(env) !== null;
}

export function isHarnessRecipient(to: unknown): boolean {
  return typeof to === "string" && /^[^\s,;<>@]+@harness\.local$/i.test(to);
}

const sha256 = (s: string): string => createHash("sha256").update(s).digest("hex");

export function extractLedgerHrefs(html: string, text: string): string[] {
  const out: string[] = [];
  const add = (u: string) => {
    const v = u.replace(/&amp;/g, "&");
    if (v && !out.includes(v)) out.push(v);
  };
  for (const m of html.matchAll(/href\s*=\s*["']([^"']+)["']/gi)) add(m[1]);
  for (const m of `${html}\n${text}`.matchAll(/https?:\/\/[^\s"'<>)]+/g)) add(m[0]);
  return out;
}

export function fakeResendLedgerPath(
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const raw = env.HONE_E2E_FAKE_RESEND_LEDGER;
  if (!raw || !isE2eFakeResendEnabled(env)) return null;
  // Security: Reject traversal before resolve normalizes it, even when the checkout lives under TMPDIR.
  if (!path.isAbsolute(raw) || raw.split(path.sep).includes("..")) return null;
  const resolved = path.resolve(raw);
  const roots = [os.tmpdir(), "/tmp", "/var/tmp"].map((r) => path.resolve(r) + path.sep);
  if (!roots.some((root) => resolved.startsWith(root)) || !resolved.endsWith(".jsonl")) return null;
  return resolved;
}

export function recordFakeResendSend(
  record: FakeResendLedgerRecord,
  env: NodeJS.ProcessEnv = process.env,
): void {
  const file = fakeResendLedgerPath(env);
  if (!file) return;
  try {
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    appendFileSync(file, `${JSON.stringify(record)}\n`, { mode: 0o600 });
  } catch {
  }
}

export type MinimalEmailTransport = {
  emails: {
    send: (args: {
      from: string;
      to: string | string[];
      subject: string;
      html: string;
      text: string;
      replyTo?: string;
      attachments?: ReadonlyArray<{ filename: string; content: Buffer }>;
    }, options?: { idempotencyKey: string }) => Promise<{
      data?: { id?: string } | null;
      error: { message: string; name?: string; statusCode?: number } | null;
    }>;
  };
};

const failedOnceRecipients = new Set<string>();

export const FAKE_MESSAGE_ID = "fake-resend-message-id";

export function ledgerRecipients(to: string | string[]): string | string[] {
  if (!Array.isArray(to)) return to;
  if (to.every((a) => isHarnessRecipient(a))) return to;
  return to.map((a) => `sha256:${sha256(String(a).trim().toLowerCase()).slice(0, 12)}`);
}

export function createFakeResendTransport(): MinimalEmailTransport {
  return {
    emails: {
      send: async ({ to, subject, html, text }) => {
        const mode = fakeResendModeForRecipient(Array.isArray(to) ? (to[0] ?? "") : to);
        const bodies = fakeResendLedgerBodiesEnabled()
          ? {
              ...(isHarnessRecipient(to)
                ? {
                    text: String(text ?? "").slice(0, LEDGER_BODY_MAX_CHARS),
                    html: String(html ?? "").slice(0, LEDGER_BODY_MAX_CHARS),
                    hrefs: extractLedgerHrefs(String(html ?? ""), String(text ?? "")),
                  }
                : {}),
              text_sha256: sha256(String(text ?? "")),
              html_sha256: sha256(String(html ?? "")),
            }
          : {};
        const recoveryMail = typeof to === "string" && isHarnessRecipient(to)
          && to === process.env.HONE_E2E_PORTAL_RECOVERY_MAILBOX && fakeResendLedgerPath()
          ? { hrefs: extractLedgerHrefs(html, text).filter((link) =>
              /^http:\/\/localhost:\d+\/portal\/verify\/[A-Za-z0-9_-]{43}$/.test(link)) }
          : {};
        const signupMail = mode === "success" && typeof to === "string" && isHarnessRecipient(to)
          && to === process.env.HONE_E2E_PORTAL_SIGNUP_MAILBOX && fakeResendLedgerPath()
          ? { hrefs: extractLedgerHrefs(html, text).filter((link) =>
              /^http:\/\/localhost:\d+\/portal\/signup\/[A-Za-z0-9_-]{43}$/.test(link)) }
          : {};
        recordFakeResendSend({
          t: new Date().toISOString(), pid: process.pid, mode, to: ledgerRecipients(to), subject, ...recoveryMail, ...signupMail, ...bodies,
        });
        if (mode === "hold") {
          await new Promise((resolve) => setTimeout(resolve, HOLD_MS));
          return { data: { id: FAKE_MESSAGE_ID }, error: null };
        }
        if (mode === "throw") {
          throw new Error("fake resend network exception");
        }
        if (mode === "reject") {
          return {
            data: null,
            error: {
              message: "fake resend rejected",
              name: "validation_error",
              statusCode: 422,
            },
          };
        }
        if (mode === "failonce") {
          const onceKey = Array.isArray(to) ? to.join(",") : to;
          if (!failedOnceRecipients.has(onceKey)) {
            failedOnceRecipients.add(onceKey);
            throw new Error("fake resend network exception (first attempt)");
          }
          return { data: { id: FAKE_MESSAGE_ID }, error: null };
        }
        return { data: { id: FAKE_MESSAGE_ID }, error: null };
      },
    },
  };
}
