import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { PRACTITIONER_ASSISTED_ENTRY } from "@/lib/intake/entry-provenance";
const ROOT = path.resolve(__dirname, "../..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");
const codeOnly = (src: string) =>
  src
    .split("\n")
    .filter((l) => !/^\s*\/\//.test(l))
    .join("\n")
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "");
const PRACTITIONER_ACTIONS = "app/(app)/clients/[id]/intake/actions.ts";
const EDITOR = "app/(app)/clients/[id]/intake/assist/AssistedIntakeEditor.tsx";
const ASSIST_PAGE = "app/(app)/clients/[id]/intake/assist/page.tsx";
const KEY = PRACTITIONER_ASSISTED_ENTRY.id;
function functionBody(src: string, name: string): string {
  const start = src.indexOf(`export async function ${name}`);
  expect(start, `${name} not found`).toBeGreaterThan(-1);
  const after = src.indexOf("\nexport ", start + 1);
  return src.slice(start, after === -1 ? undefined : after);
}
describe("the assisted writer authorizes through RLS before the governed service-only CAS", () => {
  const src = read(PRACTITIONER_ACTIONS);
  const saveBody = functionBody(src, "saveAssistedIntakeStepAction");
  const handoffBody = functionBody(src, "handOffAssistedIntakeAction");
  it("the save can use the service client only for the exact authorized save command", () => {
    const code = codeOnly(saveBody);
    expect(code.match(/createAdminClient\(\)/g)).toHaveLength(1);
    expect(code).toContain("writeIntakeRevision(createAdminClient(), {");
    expect(code).toContain('operation: "save"');
    expect(code).not.toContain('operation: "submit"');
    expect(code).not.toMatch(/createAdminClient\(\)\.from/);
    expect(code).not.toMatch(/operation:\s*payload/);
  });
  it("the session-authorized snapshot is checked before the privileged call", () => {
    const authority = saveBody.indexOf("await loadAssistedIntake");
    const refused = saveBody.indexOf("if (!loaded.ok) return loaded");
    const writer = saveBody.indexOf("writeIntakeRevision(createAdminClient()");
    expect(authority).toBeGreaterThan(-1);
    expect(refused).toBeGreaterThan(authority);
    expect(writer).toBeGreaterThan(refused);
  });
  it("the shared loader authorises before its RLS-scoped intake read", () => {
    const loader = src.slice(src.indexOf("async function loadAssistedIntake"), src.indexOf("export async function saveAssistedIntakeStepAction"));
    expect(loader.indexOf('.from("client_intake_forms")')).toBeGreaterThan(loader.indexOf("loadAuthorisedClient"));
    expect(codeOnly(loader)).toContain("await createClient()");
    expect(codeOnly(loader)).not.toContain("createAdminClient");
  });
  it("handoff can only CAS a draft and stamp link metadata after that winner", () => {
    const code = codeOnly(handoffBody);
    expect(code.match(/createAdminClient\(\)/g)).toHaveLength(2);
    expect(code).toContain('operation: "handoff"');
    expect(code).not.toContain('operation: "submit"');
    expect(code.indexOf("stampIntakeLinkIssued(createAdminClient()")).toBeGreaterThan(code.indexOf("if (!written.ok) return written"));
  });
  it("both callers supply resolved scope and the command retains every database predicate", () => {
    for (const body of [saveBody, handoffBody]) {
      expect(body).toContain("studioId: loaded.studioId, clientId, expectedRevision");
      expect(body).toContain("if (loaded.revision !== expectedRevision)");
    }
    const sql = read("supabase/migrations/0243_intake_revision_cas_and_profile_sync.sql");
    expect(sql).toMatch(/f\.id = p_intake_id and f\.studio_id = p_studio_id\s+and f\.client_id = p_client_id and f\.deleted_at is null/);
    expect(sql).toContain("f.status = 'in_progress' and f.revision = p_expected_revision");
    expect(sql).toMatch(/revoke execute on function public\.write_intake_revision[^;]+from public, anon, authenticated;/);
  });
  it("neither assisted write can set status or submitted_at", () => {
    for (const body of [saveBody, handoffBody]) {
      const code = codeOnly(body);
      expect(code).not.toMatch(/status:\s*["']submitted["']/);
      expect(code).not.toMatch(/submitted_at:/);
      expect(code).not.toMatch(/reviewed_by:/);
      expect(code).not.toMatch(/reviewed_at:/);
    }
  });
  it("the actor is never read from the request payload", () => {
    for (const body of [saveBody, handoffBody]) {
      const code = codeOnly(body);
      expect(code).not.toMatch(/payload\.(practitioner|studio|actor)/i);
      expect(code).not.toMatch(/formData\.get\("(practitioner|studio|actor)/i);
    }
  });
});
describe("the assisted UI never claims to be the client", () => {
  const surfaces = [EDITOR, ASSIST_PAGE];
  for (const rel of surfaces) {
    it(`${rel} uses no impersonation language`, () => {
      const code = codeOnly(read(rel));
      expect(code).not.toMatch(/on behalf of/i);
      expect(code).not.toMatch(/acting as (the )?client/i);
      expect(code).not.toMatch(/sign(ing)? for (the )?client/i);
      expect(code).not.toMatch(/submit(ting)? for (the )?client/i);
      expect(code).not.toMatch(/as the client\b/i);
    });
    it(`${rel} collects no signature and touches no consent record`, () => {
      const code = codeOnly(read(rel));
      expect(code).not.toMatch(/signature_name|signatureName|typedName/);
      expect(code).not.toMatch(/client_consent_signatures/);
    });
  }
});
describe("no schema change", () => {
  it("no migration mentions the provenance key", () => {
    const dir = "supabase/migrations";
    const offenders = readdirSync(path.join(ROOT, dir))
      .filter((f) => f.endsWith(".sql"))
      .filter((f) => read(`${dir}/${f}`).includes(KEY));
    expect(offenders).toEqual([]);
  });
  it("this feature did not author migration 0172", () => {
    const files = readdirSync(path.join(ROOT, "supabase/migrations")).filter(
      (f) => f.endsWith(".sql"),
    );
    const claimed = files.filter((f) => f.startsWith("0172"));
    expect(claimed).toHaveLength(1);
    const sql = read(`supabase/migrations/${claimed[0]}`);
    expect(sql).not.toContain(KEY);
    expect(sql).not.toMatch(/intake/i);
    expect(sql).not.toMatch(/create table|alter table|add column/i);
  });
});
