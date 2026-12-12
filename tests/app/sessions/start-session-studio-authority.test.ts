import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
const FILE = "app/(app)/clients/[id]/sessions/new/actions.ts";
const SRC = readFileSync(join(__dirname, "..", "..", "..", FILE), "utf8");
const CODE = SRC.split("\n")
  .filter((l) => !l.trim().startsWith("//") && !l.trim().startsWith("*"))
  .join("\n");
function startSessionRpcCall(): string {
  const at = CODE.indexOf('supabase.rpc("start_session"');
  expect(at).toBeGreaterThan(-1);
  const open = CODE.indexOf("{", at);
  const close = CODE.indexOf("});", open);
  expect(close).toBeGreaterThan(open);
  return CODE.slice(open, close);
}
describe("startSessionAction — explicit studio authority", () => {
  it("passes p_studio_id to the start_session RPC", () => {
    expect(startSessionRpcCall()).toMatch(/p_studio_id\s*:/);
  });
  it("sources the studio from the server-resolved practitioner context", () => {
    expect(startSessionRpcCall()).toMatch(/p_studio_id\s*:\s*studio\.id/);
    expect(CODE).toMatch(
    /const\s*\{[^}]*studio[^}]*\}\s*=\s*await\s+(?:timed\(\s*"[^"]+",\s*\(\)\s*=>\s*getCurrentPractitionerWithStudio\(\)\s*,?\s*\)|getCurrentPractitionerWithStudio\(\))\s*;/,
    );
  });
  it("still sends the other four command arguments", () => {
    const call = startSessionRpcCall();
    for (const arg of [
      "p_client_id",
      "p_modality",
      "p_appointment_id",
      "p_coalesce_minutes",
    ]) {
      expect(call).toContain(arg);
    }
  });
});
describe("startSessionAction — the browser never chooses tenant scope", () => {
  it("never reads a studio id from FormData", () => {
    expect(CODE).not.toMatch(/formData\.get\(\s*["'`][^"'`]*studio/i);
  });
  it("never reads a studio id from search params or any client input", () => {
    expect(CODE).not.toMatch(/searchParams[\s\S]{0,40}studio/i);
    expect(CODE).not.toMatch(/p_studio_id\s*:\s*(formData|sp|searchParams|params)\b/i);
  });
  it("only ever reads client_id, modality and appointment_id from the form", () => {
    const reads = [...CODE.matchAll(/formData\.get\(\s*["'`]([^"'`]+)["'`]\s*\)/g)].map(
      (m) => m[1],
    );
    expect(new Set(reads)).toEqual(
      new Set(["client_id", "modality", "appointment_id"]),
    );
  });
});
describe("startSessionAction — reverse-skew floor (new app, old database)", () => {
  it("falls back to the four-argument signature ONLY on PGRST202", () => {
    expect(CODE).toMatch(/startErr\?\.code === "PGRST202"/);
    expect(CODE).not.toMatch(/startErr\?\.code\s*!==\s*["'`]/);
  });
  it("retries at most once, and the retry omits p_studio_id", () => {
    const calls = [...CODE.matchAll(/rpc\("start_session"/g)];
    expect(calls).toHaveLength(2);
    const second = CODE.slice(
      CODE.indexOf('rpc("start_session"', calls[0].index! + 1),
    );
    const body = second.slice(0, second.indexOf("})"));
    expect(body).toMatch(/p_client_id/);
    expect(body).toMatch(/p_modality/);
    expect(body).toMatch(/p_appointment_id/);
    expect(body).toMatch(/p_coalesce_minutes/);
    expect(body).not.toMatch(/p_studio_id/);
  });
  it("emits a structural operational signal carrying no identity", () => {
    expect(CODE).toMatch(/start_session_studio_aware_signature_missing/);
    const at = CODE.indexOf("start_session_studio_aware_signature_missing");
    const evt = CODE.slice(at, CODE.indexOf("}),", at));
    expect(evt).not.toMatch(/clientId|client_id|practitioner|studio\.id|studioId/);
    expect(evt).toMatch(/errorClass/);
    expect(evt).not.toMatch(/errorName/);
  });
  it("still throws on every non-PGRST202 error rather than swallowing it", () => {
    const block = CODE.match(/if \(startErr\) \{[\s\S]*?\n  \}/)?.[0] ?? "";
    expect(block).toMatch(/throw new Error\(`Failed to start session: \$\{mapSessionCommandError\(startErr\)\}`\)/);
    expect(block).toMatch(
      /if \(appointmentId && mapSessionCommandError\(startErr\) === ASSIGNED_ELSEWHERE_RAISED\) \{\s*redirect\(sessionStartRefusalHref\(clientId, appointmentId, "assigned_elsewhere"\)\);\s*\}/,
    );
    expect(block).toMatch(/if \(isBillingLockError\(startErr\)\) redirect\(sessionStartBillingPausedHref\(clientId, appointmentId\)\);/);
    expect((block.match(/redirect\(/g) ?? []).length).toBe(2);
  });
});
