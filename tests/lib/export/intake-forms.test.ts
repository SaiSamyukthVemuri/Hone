import { describe, expect, it } from "vitest";
import {
  buildIntakeExportRows,
  buildIntakeQuestionnaireCatalogue,
  INTAKE_LEGACY_VERSION,
  INTAKE_QUESTIONNAIRES_MANIFEST_KEY,
  type IntakeExportSource,
} from "@/lib/export/intake-forms";
import { exportSpec, pendingResources } from "@/lib/export/resource-registry";
import { ISSUED_QUESTIONNAIRE } from "@/lib/intake/questionnaire";
import { INTAKE_STEPS } from "@/lib/intake/questions";
import { PRACTITIONER_ASSISTED_ENTRY } from "@/lib/intake/entry-provenance";
import { rowsToCsv } from "@/lib/csv";

const pinned = JSON.parse(JSON.stringify(ISSUED_QUESTIONNAIRE)) as Record<string, unknown>;

function source(over: Partial<IntakeExportSource>): IntakeExportSource {
  return {
    id: "intake-a",
    client_id: "client-a",
    status: "submitted",
    current_step: 5,
    responses: { legal_name: "A, \"B\"\nC", areas_of_concern: ["face"] },
    questionnaire_snapshot: pinned,
    started_at: "2026-11-01T10:00:00Z",
    submitted_at: "2026-11-01T10:30:00Z",
    reviewed_at: null,
    practitioner_notes: null,
    requested_at: "2026-10-31T09:00:00Z",
    revision: 3,
    created_at: "2026-10-31T09:00:00Z",
    updated_at: "2026-11-01T10:30:00Z",
    ...over,
  };
}

describe("intake export rows carry the questionnaire version they were answered on", () => {
  it("emits the pinned catalogue_version, not the whole snapshot", () => {
    const [row] = buildIntakeExportRows([source({})]);
    expect(row.questionnaire_version).toBe(ISSUED_QUESTIONNAIRE.catalogue_version);
    expect(row).not.toHaveProperty("questionnaire_snapshot");
  });

  it("marks an intake issued before pinning as legacy", () => {
    const [row] = buildIntakeExportRows([source({ questionnaire_snapshot: null })]);
    expect(row.questionnaire_version).toBe(INTAKE_LEGACY_VERSION);
  });

  it("writes every declared header and keeps the answers intact through the CSV writer", () => {
    const spec = exportSpec("client_intake_forms");
    const rows = buildIntakeExportRows([source({})]);
    for (const header of spec.csvHeaders) expect(rows[0]).toHaveProperty(header);
    const csv = rowsToCsv(spec.csvHeaders, rows);
    const responsesCell = csv.split("\n").slice(1).join("\n");
    expect(responsesCell).toContain(JSON.stringify({ legal_name: "A, \"B\"\nC", areas_of_concern: ["face"] }).replace(/"/g, '""'));
  });
});

describe("practitioner-assisted entry provenance is not exported as actor attribution", () => {
  const stamped = {
    mode: "practitioner_assisted",
    version: "v1",
    started_at: "2026-11-01T10:00:00Z",
    started_by: { practitioner_id: "practitioner-x", display_name: "Fixture Practitioner" },
    last_updated_at: "2026-11-01T10:05:00Z",
    last_updated_by: { practitioner_id: "practitioner-x", display_name: "Fixture Practitioner" },
  };
  it("strips the provenance key from the answers and says only that the entry was assisted", () => {
    const [row] = buildIntakeExportRows([source({ responses: { legal_name: "A", [PRACTITIONER_ASSISTED_ENTRY.id]: stamped } })]);
    expect(row.responses).toEqual({ legal_name: "A" });
    expect(row.practitioner_assisted).toBe(true);
    expect(JSON.stringify(row)).not.toContain("practitioner-x");
    expect(JSON.stringify(row)).not.toContain("Fixture Practitioner");
  });
  it("a client-completed intake is not assisted and its answers are untouched", () => {
    const answers = { legal_name: "A", areas_of_concern: ["face"] };
    const [row] = buildIntakeExportRows([source({ responses: answers })]);
    expect(row.responses).toEqual(answers);
    expect(row.practitioner_assisted).toBe(false);
  });
  it("is a declared derived header", () => {
    const spec = exportSpec("client_intake_forms");
    expect(spec.csvHeaders).toContain("practitioner_assisted");
    expect(spec.derivedHeaders?.practitioner_assisted).toMatch(/practitioner_assisted_entry/);
  });
});

describe("the questionnaire catalogue decodes every exported version exactly once", () => {
  it("lists each pinned version once, from the stored snapshot, and the legacy form with its caveat", () => {
    const catalogue = buildIntakeQuestionnaireCatalogue([
      source({}),
      source({ id: "intake-b" }),
      source({ id: "intake-c", questionnaire_snapshot: null }),
    ]);
    const versions = catalogue.questionnaires.map((q) => q.questionnaire_version);
    expect(versions).toEqual([ISSUED_QUESTIONNAIRE.catalogue_version, INTAKE_LEGACY_VERSION]);
    const known = catalogue.questionnaires[0];
    expect(known.pinned).toBe(true);
    expect(known.content_digest).toBe(ISSUED_QUESTIONNAIRE.content_digest);
    expect(known.steps).toEqual(ISSUED_QUESTIONNAIRE.catalogue.steps);
    const legacy = catalogue.questionnaires[1];
    expect(legacy.pinned).toBe(false);
    expect(legacy.steps).toEqual(INTAKE_STEPS);
    expect(legacy.note).toMatch(/not a pinned copy/i);
  });

  it("omits the legacy entry when no exported intake needs it", () => {
    const catalogue = buildIntakeQuestionnaireCatalogue([source({})]);
    expect(catalogue.questionnaires.map((q) => q.pinned)).toEqual([true]);
  });

  it("is carried in manifest.json under a fixed key", () => {
    expect(INTAKE_QUESTIONNAIRES_MANIFEST_KEY).toBe("intake_questionnaires");
  });
});

describe("registry: client intake forms are exported", () => {
  it("is no longer pending", () => {
    expect(pendingResources().map((p) => p.resource)).not.toContain("client_intake_forms");
  });

  it("maps the snapshot to questionnaire_version and withholds tenant key, actors and link mechanics", () => {
    const spec = exportSpec("client_intake_forms");
    expect(spec.file).toBe("client_intake_forms.csv");
    expect(spec.emittedAs?.questionnaire_snapshot?.headers).toEqual(["questionnaire_version"]);
    const excluded = Object.fromEntries(spec.excludedColumns.map((c) => [c.column, c.reason]));
    expect(excluded).toMatchObject({
      studio_id: "tenant_key",
      reviewed_by: "pending_review",
      requested_by: "pending_review",
      intake_link_last_sent_at: "delivery_mechanics",
      intake_link_expires_at: "delivery_mechanics",
      intake_link_send_count: "delivery_mechanics",
      deleted_at: "internal_state",
    });
  });
});
