import "server-only";
import { existsSync, readFileSync, appendFileSync, writeFileSync, renameSync, rmSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  assertE2eFakeStripeAllowed,
  isValidE2eRunId,
} from "@/lib/stripe/e2e-fake-guard";
import type { FakeStripeCall } from "@/lib/stripe/e2e-fake-stripe";

const PREFIX = "hone-e2e-stripe-";

function assertAllowed(runId: string): void {
  assertE2eFakeStripeAllowed(process.env);
  if (!isValidE2eRunId(runId)) throw new Error("Invalid E2E run id for ledger access.");
}

function ledgerPath(runId: string): string {
  return join(tmpdir(), `${PREFIX}${runId}.jsonl`);
}
function configPath(runId: string): string {
  return join(tmpdir(), `${PREFIX}${runId}.config.json`);
}
function piStatePath(runId: string, id: string): string {
  return join(tmpdir(), `${PREFIX}${runId}.pi.${id.replace(/[^A-Za-z0-9_-]/g, "_")}.json`);
}
function piStatePrefix(runId: string): string {
  return `${PREFIX}${runId}.pi.`;
}
function removePiStateFiles(runId: string): void {
  const prefix = piStatePrefix(runId);
  for (const name of readdirSync(tmpdir())) {
    if (name.startsWith(prefix) && name.endsWith(".json")) rmSync(join(tmpdir(), name), { force: true });
  }
}

export type FakeOutcome = "success" | "decline" | "processing";

export function appendFakeCallToLedger(runId: string, call: FakeStripeCall): void {
  assertAllowed(runId);
  const line = JSON.stringify({ runId, ...call, at: undefined }).slice(0, 2000) + "\n";
  appendFileSync(ledgerPath(runId), line, { mode: 0o600 });
}

export function readFakeOutcome(runId: string, selector: string): FakeOutcome {
  try {
    assertAllowed(runId);
  } catch {
    return "success";
  }
  const p = configPath(runId);
  if (!existsSync(p)) return "success";
  try {
    const cfg = JSON.parse(readFileSync(p, "utf8")) as {
      default?: FakeOutcome;
      bySelector?: Record<string, FakeOutcome>;
    };
    return cfg.bySelector?.[selector] ?? cfg.default ?? "success";
  } catch {
    return "success";
  }
}

export function readFakeStripeCalls(runId: string): FakeStripeCall[] {
  assertAllowed(runId);
  const p = ledgerPath(runId);
  if (!existsSync(p)) return [];
  return readFileSync(p, "utf8")
    .split("\n")
    .filter((l) => l.trim().length > 0)
    .map((l) => JSON.parse(l) as FakeStripeCall);
}

export function setFakeStripeBehavior(
  runId: string,
  selector: string | null,
  outcome: FakeOutcome,
): void {
  assertAllowed(runId);
  const p = configPath(runId);
  let cfg: { default?: FakeOutcome; bySelector?: Record<string, FakeOutcome> } = {};
  if (existsSync(p)) {
    try {
      cfg = JSON.parse(readFileSync(p, "utf8"));
    } catch {
      cfg = {};
    }
  }
  if (selector === null) {
    cfg.default = outcome;
  } else {
    cfg.bySelector = { ...(cfg.bySelector ?? {}), [selector]: outcome };
  }
  const tmp = `${p}.${Math.abs(hashRun(runId))}.tmp`;
  writeFileSync(tmp, JSON.stringify(cfg), { mode: 0o600 });
  renameSync(tmp, p);
}

export type FakeWebhookTiming = "after" | "before_return";
export function readFakeWebhookTiming(runId: string): FakeWebhookTiming {
  try {
    assertAllowed(runId);
    const p = configPath(runId);
    if (!existsSync(p)) return "after";
    const cfg = JSON.parse(readFileSync(p, "utf8")) as { webhookTiming?: string };
    return cfg.webhookTiming === "before_return" ? "before_return" : "after";
  } catch {
    return "after";
  }
}

export function setFakeStripeWebhookTiming(runId: string, timing: FakeWebhookTiming): void {
  assertAllowed(runId);
  const p = configPath(runId);
  let cfg: Record<string, unknown> = {};
  if (existsSync(p)) {
    try {
      cfg = JSON.parse(readFileSync(p, "utf8"));
    } catch {
      cfg = {};
    }
  }
  cfg.webhookTiming = timing;
  const tmp = `${p}.${Math.abs(hashRun(runId))}.tmp`;
  writeFileSync(tmp, JSON.stringify(cfg), { mode: 0o600 });
  renameSync(tmp, p);
}

export function writeFakePiState(runId: string, pi: { id: string } & Record<string, unknown>): void {
  assertAllowed(runId);
  const p = piStatePath(runId, pi.id);
  const tmp = `${p}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, JSON.stringify(pi), { mode: 0o600 });
  renameSync(tmp, p);
}

export function readFakePiState(runId: string, id: string): Record<string, unknown> | null {
  assertAllowed(runId);
  const p = piStatePath(runId, id);
  if (!existsSync(p)) return null;
  try {
    const pi = JSON.parse(readFileSync(p, "utf8")) as unknown;
    return pi && typeof pi === "object" ? (pi as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function clearFakeStripeBehavior(runId: string): void {
  assertAllowed(runId);
  const p = configPath(runId);
  if (existsSync(p)) rmSync(p, { force: true });
}

export function resetFakeStripeLedger(runId: string): void {
  assertAllowed(runId);
  const p = ledgerPath(runId);
  if (existsSync(p)) rmSync(p, { force: true });
  removePiStateFiles(runId);
}

export function cleanupFakeStripeFiles(runId: string): void {
  assertAllowed(runId);
  for (const p of [ledgerPath(runId), configPath(runId)]) {
    if (existsSync(p)) rmSync(p, { force: true });
  }
  removePiStateFiles(runId);
}

function hashRun(runId: string): number {
  let h = 0;
  for (let i = 0; i < runId.length; i++) h = (h * 31 + runId.charCodeAt(i)) | 0;
  return h;
}
