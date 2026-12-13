import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isRepoMax } from "./helpers/migration-state";

const up = readFileSync("supabase/migrations/0481_paid_signup_expired_operator_invitations.sql", "utf8");
const down = readFileSync("supabase/rollbacks/0481_paid_signup_expired_operator_invitations.down.sql", "utf8");

describe("0481 expired operator invitations", () => {
  it("pins the repository maximum for this migration", () => {
    expect(isRepoMax("0481")).toBe(true);
  });

  it("guards the 0447 column and the exact functions before replacing or restoring them", () => {
    expect(up).toContain("and atttypid = 'pg_catalog.timestamptz'::regtype and attnotnull");
    const predecessor = ["7b987190f47a9965d35c6f6816fb2970", "db07c17f3ffcf30d1163b885e6059dca", "5af28c541018d60a4f12b5e23c30ff7b"];
    const replacement = ["8c0cae77994b96099166622617c024f0", "0e37c75e2b1afcaac58381197db26bf8", "20b6e6242d85404460a096316a40f249"];
    for (const [file, guards, readback] of [[up, predecessor, replacement], [down, replacement, predecessor]] as const) {
      const firstDefinition = file.indexOf("create or replace function");
      const lastDefinition = file.lastIndexOf("create or replace function");
      for (const digest of guards) {
        expect(file.indexOf(digest)).toBeGreaterThan(file.indexOf("begin;"));
        expect(file.indexOf(digest)).toBeLessThan(firstDefinition);
      }
      for (const digest of readback) {
        expect(file.indexOf(digest)).toBeGreaterThan(lastDefinition);
        expect(file.indexOf(digest)).toBeLessThan(file.lastIndexOf("commit;"));
      }
      expect(file).not.toMatch(/\b(?:grant|revoke)\s+(?:all|execute)\b/i);
    }
  });
});
