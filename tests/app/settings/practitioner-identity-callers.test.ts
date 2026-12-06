import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const root = path.resolve(__dirname, "../../../");
const read = (rel: string) => readFileSync(path.join(root, rel), "utf8");
const codeOnly = (src: string) =>
  src
    .split("\n")
    .filter((l) => !/^\s*\/\//.test(l) && !/^\s*\*/.test(l))
    .join("\n");

const PROFILE = read("app/(app)/settings/profile/actions.ts");
const BLOCKS = read("app/(app)/clients/[id]/sessions/[sessionId]/block-actions.ts");
const OPS = read("app/admin/ops-alerts/actions.ts");

describe("0178 — the practitioner direct writers are gone", () => {
  it("no runtime module writes public.practitioners directly any more", () => {
    for (const [name, src] of [
      ["profile actions", PROFILE],
      ["block actions", BLOCKS],
      ["ops alerts", OPS],
    ] as const) {
      const code = codeOnly(src);
      const chains = [...code.matchAll(/\.from\(\s*["']practitioners["']\s*\)([\s\S]{0,220})/g)];
      for (const [, tail] of chains) {
        expect(tail, `${name}: direct practitioner write`).not.toMatch(
          /\.(update|insert|upsert|delete)\(/,
        );
      }
    }
  });

  it("profile actions call the governed commands and pass an explicit studio", () => {
    const code = codeOnly(PROFILE);
    expect(code).toContain('supabase.rpc(\n    "update_own_practitioner_profile"');
    expect(code).toContain('supabase.rpc(\n    "set_own_calendar_feed_token_hash"');
    expect((code.match(/p_studio_id: studio\.id/g) ?? []).length).toBe(4);
    expect(code).not.toMatch(/p_practitioner_id|practitioner\.id/);
  });

  it("a zero-row preference write is NEVER reported as success", () => {
    const code = codeOnly(PROFILE);
    expect(code).toMatch(/if \(!updatedId\) \{\s*\n\s*return actionFailed\("Your account is no longer active[^"]*so the change was not saved/);
    expect(code.match(/if \(!updatedId\) \{\s*\n\s*return actionFailed\(/g)?.length).toBe(2);
    expect(code).toMatch(/if \(error \|\| !rotatedId\)/);
    expect(code).toMatch(/if \(error \|\| !clearedId\)/);
  });

  it("machine frequency uses the authenticated command, not the admin bypass, and stays best-effort", () => {
    const fn =
      BLOCKS.match(/async function rememberMachineFrequencyDefault[\s\S]*?\n\}/)?.[0] ?? "";
    expect(fn).not.toBe("");
    expect(fn).toContain('supabase.rpc("set_own_default_machine_frequency"');
    expect(fn).not.toMatch(/createAdminClient/);
    expect(fn).toMatch(/try \{[\s\S]*\} catch \{[\s\S]*\}/);
  });
});

describe("0178 — the ops resolver's lookup-failure log is bounded", () => {
  it("logs a BOUNDED diagnostic — an event name and a code, never row or user data", () => {
    const src = codeOnly(OPS);
    expect(src).toContain("ops_alert_resolver_practitioner_lookup_failed");
    expect(src).toMatch(/code: dbErrorCode\(practitionerLookupError\)/);
    expect(src).not.toMatch(/practitionerLookupError\.message|practitionerLookupError\.details/);
  });
});
