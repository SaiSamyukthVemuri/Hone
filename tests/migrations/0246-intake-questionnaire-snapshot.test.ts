import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const sql = readFileSync("supabase/migrations/0246_intake_questionnaire_snapshot.sql", "utf8");
const code = sql.replace(/^\s*--.*$/gm, "");

describe("0246 prospective-only snapshot boundary", () => {
  // Kept: the sole guard of the trigger function's EXECUTE revoke. Control PR
  // #1588 removed that revoke and no database test noticed.
  it("pins exact issue content and guards every update, including NULL adoption and service-role writes", () => {
    expect(code).toContain("approved constant jsonb := $catalogue$");
    expect(code).toContain("new.questionnaire_snapshot <> approved");
    expect(code).toContain("new.questionnaire_snapshot := approved");
    expect(code).toContain("new.questionnaire_snapshot is distinct from old.questionnaire_snapshot");
    expect(code).toContain("before insert or update on public.client_intake_forms");
    expect(code).toContain("from public, anon, authenticated, service_role");
    expect(code).not.toMatch(/auth\.role|session_user|current_user|disable\s+trigger|write_intake_revision/);
  });
  it("uses row-catalogue step limits on save, submit and assisted handoff", () => {
    const client = readFileSync("app/intake/[token]/actions.ts", "utf8");
    const assisted = readFileSync("app/(app)/clients/[id]/intake/actions.ts", "utf8");
    expect(client).toContain("catalogue.steps.some(s => s.id === step)");
    expect(client).toContain('step: catalogue.steps[catalogue.steps.length - 1].id, operation: "submit"');
    expect(assisted).toContain("const lastStep = loaded.catalogue.steps[loaded.catalogue.steps.length - 1].id");
    expect(assisted).toContain('step: lastStep, operation: "handoff"');
  });
  it("both trusted creators explicitly issue NULL until reader rollout; the export pins the version, never the whole snapshot", () => {
    const creators = readFileSync("lib/intake/queries.ts", "utf8");
    const opener = readFileSync("lib/intake/open-intake.ts", "utf8");
    expect([...opener.matchAll(/questionnaire_snapshot:\s*null/g)]).toHaveLength(1);
    expect(opener).toMatch(/\.insert\(\{\s*questionnaire_snapshot:\s*null,\s*\.\.\.row\s*\}\)/);
    expect(creators + opener).not.toContain("ISSUED_QUESTIONNAIRE");
    expect(creators).not.toMatch(/\.insert\(/);
    const ensure = creators.slice(creators.indexOf("export async function ensureIntakeForClient("),
      creators.indexOf("export async function createIntakeRequestForClient("));
    const reissue = creators.slice(creators.indexOf("export async function createIntakeRequestForClient("),
      creators.indexOf("export async function getIntakeHistoryForClient("));
    for (const body of [ensure, reissue]) {
      expect(body).toMatch(/await openIntake\(admin, \{/);
    }
    const registry = readFileSync("lib/export/resource-registry.ts", "utf8");
    expect(registry).toMatch(/client_intake_forms:\s*\{\s*kind: "exported",\s*file: "client_intake_forms\.csv"/);
    expect(registry).toMatch(/questionnaire_snapshot:\s*\{\s*headers: \["questionnaire_version"\]/);
  });
});
