import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { INTAKE_STEPS } from "@/lib/intake/questions";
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
const PUBLIC_ACTIONS = "app/intake/[token]/actions.ts";
const SHARED_SANITIZER = "lib/intake/responses.ts";
const PROVENANCE = "lib/intake/entry-provenance.ts";
const EDITOR = "app/(app)/clients/[id]/intake/assist/AssistedIntakeEditor.tsx";
const ASSIST_PAGE = "app/(app)/clients/[id]/intake/assist/page.tsx";
const REVIEW = "app/(app)/clients/[id]/intake/page.tsx";

const KEY = PRACTITIONER_ASSISTED_ENTRY.id;

function functionBody(src: string, name: string): string {
  const start = src.indexOf(`export async function ${name}`);
  expect(start, `${name} not found`).toBeGreaterThan(-1);
  const after = src.indexOf("\nexport ", start + 1);
  return src.slice(start, after === -1 ? undefined : after);
}

describe("the client cannot author practitioner provenance", () => {
  it("the shared sanitizer never mentions the provenance key", () => {
    expect(codeOnly(read(SHARED_SANITIZER))).not.toContain(KEY);
    expect(codeOnly(read(SHARED_SANITIZER))).not.toMatch(
      /PRACTITIONER_ASSISTED_ENTRY/,
    );
  });

  it("the PUBLIC token actions never mention the provenance key", () => {
    const code = codeOnly(read(PUBLIC_ACTIONS));
    expect(code).not.toContain(KEY);
    expect(code).not.toMatch(/PRACTITIONER_ASSISTED_ENTRY|entry-provenance/);
  });

  it("the public wizard never mentions the provenance key", () => {
    const code = codeOnly(read("app/intake/[token]/IntakeWizard.tsx"));
    expect(code).not.toContain(KEY);
    expect(code).not.toMatch(/PRACTITIONER_ASSISTED_ENTRY|entry-provenance/);
  });

  it("the public sanitizer admits exactly ONE non-question carve-out", () => {
    const body = read(PUBLIC_ACTIONS).slice(
      read(PUBLIC_ACTIONS).indexOf("function sanitizeResponses"),
    );
    const head = body.slice(0, body.indexOf("\nexport "));
    const assignments = head.match(/out\[[^\]]+\]\s*=/g) ?? [];
    expect(assignments).toHaveLength(1);
    expect(assignments[0]).toContain("INTAKE_CONSENT_RESPONSES.id");
    expect(head).not.toContain("ELECTROLYSIS_ACKNOWLEDGEMENT");
  });
});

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
  it("save and handoff require the explicit revision the editor saw", () => {
    expect(saveBody).toContain("intakeRevision(payload.expectedRevision)");
    expect(handoffBody).toContain('formData.get("expected_revision")');
    expect(read(EDITOR)).toContain("expectedRevision: revision");
    expect(read(EDITOR)).toContain('fd.set("expected_revision", revision)');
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

  it("no assisted path returns raw provider text", () => {
    const code = codeOnly(read(PRACTITIONER_ACTIONS));
    expect(code).not.toMatch(/error:\s*[a-zA-Z]*[eE]rr(or)?\.message/);
  });
});

describe("the questionnaire is not re-implemented", () => {
  it("the assisted editor renders through the shared authority", () => {
    const code = read(EDITOR);
    expect(code).toMatch(/visibleQuestionsForStep/);
    expect(code).toMatch(/validateVisibleAnswers/);
    expect(code).toMatch(/IntakeQuestionField/);
  });

  it("the assisted editor hard-codes no question key, label or option", () => {
    const code = codeOnly(read(EDITOR));
    for (const step of INTAKE_STEPS) {
      for (const q of step.questions) {
        expect(code, `editor names question key ${q.key}`).not.toContain(
          `"${q.key}"`,
        );
        const fragment = q.label.slice(0, 40);
        if (fragment.length >= 20) {
          expect(code, `editor inlines label for ${q.key}`).not.toContain(
            fragment,
          );
        }
      }
    }
  });

  it("the assisted editor never calls the public token actions", () => {
    const code = read(EDITOR);
    expect(code).not.toMatch(/saveIntakeStepAction|submitIntakeAction/);
    expect(code).not.toMatch(/app\/intake\/\[token\]/);
  });

  it("only known surfaces may render intake controls", () => {
    const roots = ["app", "components", "lib"];
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
        if (e.name === "node_modules" || e.name === ".next") continue;
        const rel = `${dir}/${e.name}`;
        if (e.isDirectory()) walk(rel);
        else if (/\.tsx?$/.test(e.name) && read(rel).includes("intake-question-field")) {
          hits.push(rel);
        }
      }
    };
    for (const r of roots) walk(r);

    expect(hits.sort()).toEqual(
      [
        "app/intake/[token]/IntakeWizard.tsx",
        EDITOR,
      ].sort(),
    );
  });

  it("no file re-exports the control renderer, so the importer walk cannot be bypassed", () => {
    const RENDERER = "components/intake/intake-question-field.tsx";
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
        if (e.name === "node_modules" || e.name === ".next") continue;
        const rel = `${dir}/${e.name}`;
        if (e.isDirectory()) {
          walk(rel);
          continue;
        }
        if (!/\.tsx?$/.test(e.name) || rel === RENDERER) continue;
        const code = codeOnly(read(rel));
        const reExportsSymbol =
          /export\s*\{[^}]*\bIntakeQuestionField\b[^}]*\}/.test(code);
        const reExportsStar =
          /export\s+\*\s+from\s+["'][^"']*intake-question-field["']/.test(code);
        if (reExportsSymbol || reExportsStar) offenders.push(rel);
      }
    };
    for (const r of ["app", "components", "lib"]) walk(r);
    expect(offenders).toEqual([]);
  });

  it("the assisted editor's step set structurally excludes the client's step", () => {
    const code = codeOnly(read(EDITOR));
    expect(code).toMatch(/PRACTITIONER_ENTERABLE_STEPS\.map\(\(s\) => s\.id\)/);
    expect(code).not.toMatch(/INTAKE_STEPS/);
    expect(code).not.toMatch(/ACKNOWLEDGEMENTS_STEP_ID/);
  });

  it("the practitioner REVIEW page renders no intake form control", () => {
    const src = read(REVIEW);
    expect(src).not.toContain("intake-question-field");
    for (const name of ["IntakeEntrySummary", "ElectrolysisAcknowledgementSummary"]) {
      const start = src.indexOf(`function ${name}`);
      expect(start, `${name} not found`).toBeGreaterThan(-1);
      const after = src.indexOf("\nfunction ", start + 1);
      const body = codeOnly(src.slice(start, after === -1 ? undefined : after));
      expect(body, `${name} must emit no form control`).not.toMatch(
        /<input|<textarea|<select|<button/,
      );
    }
  });

  it("exactly one component renders intake controls", () => {
    const wizard = read("app/intake/[token]/IntakeWizard.tsx");
    expect(wizard).toContain("IntakeQuestionField");
    expect(codeOnly(wizard)).not.toContain("function renderControl");
    expect(codeOnly(read(EDITOR))).not.toContain("function renderControl");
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

  it("the editor states who completes the acknowledgements", () => {
    const code = read(EDITOR);
    expect(code).toMatch(/Completing with client/);
    expect(code).toMatch(/Client confirmation required/);
    expect(code).toMatch(/Hand to client/);
  });

  it("the review surface renders the STORED snapshot, not a current lookup", () => {
    const src = read(REVIEW);
    const start = src.indexOf("function IntakeEntrySummary");
    expect(start).toBeGreaterThan(-1);
    const after = src.indexOf("\nfunction ", start + 1);
    const body = src.slice(start, after === -1 ? undefined : after);
    expect(body).toMatch(/view\.startedBy\.display_name/);
    expect(codeOnly(body)).not.toMatch(/practitionerName\(/);
    expect(codeOnly(body)).not.toMatch(/getPractitionersForStudio/);
    expect(codeOnly(body)).not.toMatch(/practitioners\.find/);
  });

  it("the review surface keeps entry provenance separate from the acknowledgement", () => {
    const code = read(REVIEW);
    const entry = code.indexOf("IntakeEntrySummary");
    const ack = code.indexOf("ElectrolysisAcknowledgementSummary");
    expect(entry).toBeGreaterThan(-1);
    expect(ack).toBeGreaterThan(-1);
    expect(code).toMatch(/function IntakeEntrySummary/);
    expect(code).toMatch(/function ElectrolysisAcknowledgementSummary/);
  });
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

  it("the provenance lives in the existing responses jsonb", () => {
    const save = functionBody(read(PRACTITIONER_ACTIONS), "saveAssistedIntakeStepAction");
    expect(save).toMatch(/merged\[PRACTITIONER_ASSISTED_ENTRY\.id\]/);
    expect(save).toMatch(/responses: merged, step, operation: "save"/);
  });

  it("the provenance module declares no column or table", () => {
    const code = read(PROVENANCE);
    expect(code).not.toMatch(/alter table|create table|add column/i);
  });
});
