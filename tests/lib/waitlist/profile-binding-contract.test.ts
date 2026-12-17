import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  COMPLETION_REFUSALS,
  NO_PROFILE_ADAPTER
} from "@/lib/waitlist/profile-binding-contract";
const SOURCE = readFileSync(
  path.join(process.cwd(), "lib/waitlist/profile-binding-contract.ts"),
  "utf8",
);
function code(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/^\s*\/\/.*$/gm, " ");
}
describe("the binding contract describes a binding — it is not one", () => {
  const body = code(SOURCE);
  it("NON-VACUITY — stripping comments leaves real code", () => {
    expect(body).toContain("export interface WaitlistProfileAdapter");
    expect(body).toContain("joinWithProfile");
    expect(body.length).toBeGreaterThan(600);
  });
  it("imports no database client of any kind", () => {
    for (const forbidden of [
      "@/lib/supabase",
      "supabase-js",
      "createAdminClient",
      "createClient",
      "server-only",
    ]) {
      expect(body).not.toContain(forbidden);
    }
  });
  it("names no RPC, table or SQL", () => {
    expect(body).not.toMatch(/\.rpc\(|\.from\(|insert\s+into|update\s+public\./i);
    expect(body).not.toMatch(/new_client_waitlist_entries/);
  });
  it("declares no executable command — every member is a TYPE", () => {
    expect(body).not.toMatch(/\basync\s+function\b/);
    expect(body).not.toMatch(/\bawait\b/);
  });
  it("ships UNBOUND", () => {
    expect(NO_PROFILE_ADAPTER).toBeNull();
  });
});
describe("the refusal vocabulary cannot become an oracle", () => {
  it("has ONE code for every unusable token", () => {
    expect(COMPLETION_REFUSALS).toContain("not_authorized");
    for (const leaky of [
      "token_expired",
      "token_revoked",
      "already_completed",
      "entry_not_found",
      "unknown_entry",
    ]) {
      expect(COMPLETION_REFUSALS as ReadonlyArray<string>).not.toContain(leaky);
    }
  });
});
