import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";

const update = readFileSync("app/(app)/clients/[id]/actions.ts", "utf8");
const create = readFileSync("app/(app)/clients/new/actions.ts", "utf8");
const legal = readFileSync("app/(app)/clients/[id]/legal-identity-actions.ts", "utf8");

describe("no automatic name changes", () => {
  it("the edit writes preferred_name only inside the submitted-field guard", () => {
    const plan = readFileSync("lib/clients/profile-baseline.ts", "utf8");
    expect(plan).toMatch(/if \(!formData\.has\(key\)\) continue;/);
    expect(plan).toMatch(/clear_preferred_name"\) !== "yes"/);
    expect(update).toMatch(/planProfileUpdate\(/);
    expect((update.match(/preferred_name:/g) ?? []).length).toBe(1);
  });
  it("saving a legal name never touches the clients table", () => {
    expect(legal).not.toMatch(/from\("clients"\)\s*\.(update|insert|upsert)/);
    expect(legal).toMatch(/from\("client_legal_identities"\)/);
    expect(legal).not.toMatch(/\.upsert\(/);
    expect(legal).not.toMatch(/preferred_name/);
  });
  it("the legal identity is staff entry only: source is fixed, nothing infers or imports it", () => {
    expect(legal).toMatch(/source: "staff_entry"/);
    const code = legal.split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
    expect(code).not.toMatch(/insurer|backfill|csv/i);
  });
  it("creating a client stores what staff typed: name as given, preferred name or null", () => {
    expect(create).toMatch(/preferred_name: preferred\.value,/);
  });
  it("no migration in this change set exists for names (the S1 files arrive via the record PR)", () => {
    const migs = readdirSync("supabase/migrations").filter((f) => /hon58|legal_name|preferred/i.test(f));
    for (const f of migs) expect(f).toMatch(/^(0258_hon58_identity|0266_legal_name_receptionist_access|0272_hon58_legal_identity_hardening|0353_waitlist_single_legal_name)\.sql$/);
  });
  it("0353 (waitlist single legal name) never updates, inserts into or deletes from clients", () => {
    const sql = readFileSync("supabase/migrations/0353_waitlist_single_legal_name.sql", "utf8")
      .split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
    expect(sql).not.toMatch(/\bupdate\s+(only\s+)?(public\.)?clients\b/i);
    expect(sql).not.toMatch(/\binsert\s+into\s+(public\.)?clients\b/i);
    expect(sql).not.toMatch(/\bdelete\s+from\s+(public\.)?clients\b/i);
    expect(sql).not.toMatch(/\balter\s+table\s+(only\s+)?(public\.)?clients\b/i);
  });
});
