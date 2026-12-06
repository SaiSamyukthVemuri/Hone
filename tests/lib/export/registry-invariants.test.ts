import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

import {
  EXPORT_RESOURCE_REGISTRY,
  auditEmissionContract,
  auditExportedFilenames,
  auditSelectedColumns,
  duplicateFilenameError,
  exportedResources,
  type ExportedDisposition,
  type RegistryEntry,
} from "@/lib/export/resource-registry";

function sound(overrides: Partial<ExportedDisposition> = {}): RegistryEntry<ExportedDisposition> {
  return {
    resource: "fixture_table",
    disposition: {
      kind: "exported",
      file: "fixture_table.csv",
      csvHeaders: ["id", "name", "owner_name"],
      includedColumns: ["id", "name"],
      excludedColumns: [{ column: "studio_id", reason: "tenant_key" }],
      derivedHeaders: { owner_name: "practitioners.display_name, joined in memory" },
      rowScope: "every row",
      sourceCountCheck: { kind: "none", reason: "fixture" },
      description: "fixture",
      ...overrides,
    },
  };
}

describe("the real registry satisfies every invariant", () => {
  it("emission contract: included means emitted, and no header is unexplained", () => {
    const audit = auditEmissionContract();
    expect(audit.problems, JSON.stringify(audit.problems, null, 2)).toEqual([]);
  });

  it("filenames are unique across exported resources", () => {
    const audit = auditExportedFilenames();
    expect(audit.duplicates).toEqual([]);
    expect(new Set(exportedResources().map((e) => e.disposition.file)).size).toBe(
      exportedResources().length,
    );
  });

  it("the only declared renames are the two laser flattenings and the decline answers' two function names, and they are documented", () => {
    const mapped = exportedResources().filter((e) => e.disposition.emittedAs);
    expect(mapped.map((e) => e.resource).sort()).toEqual(["laser_entries", "waitlist_decline_answers"]);
    const answers = mapped.find((e) => e.resource === "waitlist_decline_answers")!.disposition;
    expect(answers.rpcSource).toBeDefined();
    expect(answers.emittedAs!.followup_id.headers).toEqual(["answer_id", "followup_id"]);
    expect(answers.emittedAs!.erased_at.headers).toEqual(["answers_erased_at"]);
    for (const entry of Object.values(answers.emittedAs!)) expect(entry.note.trim().length).toBeGreaterThan(20);
    const m = mapped.find((e) => e.resource === "laser_entries")!.disposition.emittedAs!;
    expect(m.session_number.headers).toEqual(["treatment_number"]);
    expect(m.equipment_params.headers).toEqual(["fluence", "pulse_width", "spot_size"]);
    for (const entry of Object.values(m)) {
      expect(entry.note.trim().length).toBeGreaterThan(20);
    }
  });

  it("every derived header says where it comes from", () => {
    for (const { resource, disposition } of exportedResources()) {
      for (const [header, provenance] of Object.entries(disposition.derivedHeaders ?? {})) {
        expect(
          provenance.trim().length,
          `${resource}.${header} is declared derived with no provenance`,
        ).toBeGreaterThan(10);
      }
    }
  });
});

describe("negative control: a column declared included but never emitted", () => {
  it("RED when the included column is in no header and has no mapping", () => {
    const broken = sound({
      includedColumns: ["id", "name", "contraindications"],
      excludedColumns: [],
    });
    const audit = auditEmissionContract([broken]);
    expect(audit.ok).toBe(false);
    expect(audit.problems).toContainEqual({
      resource: "fixture_table",
      kind: "included_not_emitted",
      detail:
        '"contraindications" is declared included but reaches no header: it is not in csvHeaders and has no emittedAs mapping',
    });
  });

  it("RED when a rename points at a header the file does not emit", () => {
    const broken = sound({
      includedColumns: ["id", "name", "session_number"],
      emittedAs: {
        session_number: { headers: ["treatment_number"], note: "renamed" },
      },
    });
    const audit = auditEmissionContract([broken]);
    expect(audit.ok).toBe(false);
    expect(audit.problems.map((p) => p.kind)).toContain("emitted_as_missing_header");
  });

  it("RED when a rename names a column that is not included", () => {
    const broken = sound({
      emittedAs: { ghost: { headers: ["owner_name"], note: "n/a" } },
    });
    const audit = auditEmissionContract([broken]);
    expect(audit.ok).toBe(false);
    expect(audit.problems.map((p) => p.kind)).toContain("emitted_as_unknown_column");
  });

  it("GREEN when the rename is declared and lands on a real header", () => {
    const ok = sound({
      csvHeaders: ["id", "name", "owner_name", "treatment_number"],
      includedColumns: ["id", "name", "session_number"],
      emittedAs: {
        session_number: { headers: ["treatment_number"], note: "renamed for the practitioner" },
      },
    });
    expect(auditEmissionContract([ok]).ok).toBe(true);
  });

  it("RED when a column is called excluded while the file emits it", () => {
    const broken = sound({
      includedColumns: ["id"],
      excludedColumns: [
        { column: "studio_id", reason: "tenant_key" },
        { column: "name", reason: "pending_review", note: "claimed absent" },
      ],
    });
    const audit = auditEmissionContract([broken]);
    expect(audit.ok).toBe(false);
    expect(audit.problems.map((p) => p.kind)).toContain("excluded_but_emitted");
  });

  it("RED when a header is neither a column, a rename target, nor a declared derivation", () => {
    const broken = sound({ derivedHeaders: {} });
    const audit = auditEmissionContract([broken]);
    expect(audit.ok).toBe(false);
    expect(audit.problems).toContainEqual({
      resource: "fixture_table",
      kind: "unexplained_header",
      detail:
        'header "owner_name" is neither an included column, an emittedAs target, nor a declared derivation',
    });
  });

  it("RED when a derivation is used to paper over a real column of the table", () => {
    const broken = sound({
      csvHeaders: ["id", "name"],
      includedColumns: ["id"],
      excludedColumns: [
        { column: "studio_id", reason: "tenant_key" },
        { column: "name", reason: "pending_review", note: "claimed absent" },
      ],
      derivedHeaders: { name: "pretend this comes from somewhere else" },
    });
    const audit = auditEmissionContract([broken]);
    expect(audit.ok).toBe(false);
    expect(audit.problems.map((p) => p.kind)).toContain("derived_header_shadows_column");
  });
});

describe("negative control: a column declared included but never selected", () => {
  const fixture = sound();

  it("GREEN when the exporter asks for every included column", () => {
    expect(auditSelectedColumns({ fixture_table: ["id", "name", "studio_id"] }, [fixture]).ok).toBe(
      true,
    );
  });

  it("RED when an included column is missing from the SELECT", () => {
    const audit = auditSelectedColumns({ fixture_table: ["id"] }, [fixture]);
    expect(audit.ok).toBe(false);
    expect(audit.notSelected).toEqual(["fixture_table.name"]);
  });

  it("RED when no SELECT was observed at all for an exported resource", () => {
    const audit = auditSelectedColumns({}, [fixture]);
    expect(audit.ok).toBe(false);
    expect(audit.notObserved).toEqual(["fixture_table"]);
  });
});

describe("negative control: two exported resources sharing a filename", () => {
  const a = sound();
  const b: RegistryEntry<ExportedDisposition> = {
    resource: "other_table",
    disposition: { ...sound().disposition, file: "fixture_table.csv" },
  };

  it("RED before any Set or archive operation can collapse them", () => {
    const audit = auditExportedFilenames([a, b]);
    expect(audit.ok).toBe(false);
    expect(audit.duplicates).toEqual([
      { file: "fixture_table.csv", resources: ["fixture_table", "other_table"] },
    ]);
  });

  it("the refusal names both resources and says what would have happened", () => {
    const message = duplicateFilenameError(auditExportedFilenames([a, b]));
    expect(message).toContain("fixture_table.csv");
    expect(message).toContain("fixture_table and other_table");
    expect(message).toMatch(/overwrite/);
    expect(message).toMatch(/No export was produced/);
  });

  it("GREEN once the collision is removed", () => {
    const fixed: RegistryEntry<ExportedDisposition> = {
      resource: "other_table",
      disposition: { ...sound().disposition, file: "other_table.csv" },
    };
    expect(auditExportedFilenames([a, fixed]).ok).toBe(true);
  });
});

const REGISTRY_SRC = readFileSync(
  path.resolve(__dirname, "../../../lib/export/resource-registry.ts"),
  "utf8",
);

const REGISTRY_PROSE = REGISTRY_SRC.split("\n")
  .filter((line) => /^\s*(\/\/|\/\*|\*)/.test(line))
  .join("\n");

const CARDINAL =
  "\\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|" +
  "thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty";

const FORBIDDEN: ReadonlyArray<{ readonly why: string; readonly pattern: RegExp }> = [
  { why: "claims the payload is frozen", pattern: /byte-for-byte/i },
  {
    why: "claims the slice adds nothing",
    pattern: /adds no file, no table and no column/i,
  },
  {
    why: "hard-codes how many files the export carries",
    pattern: new RegExp(
      `\\b(?:${CARDINAL})\\s+(?:of\\s+the\\s+(?:${CARDINAL})\\s+)?exported\\s+files\\b`,
      "i",
    ),
  },
  {
    why: "hard-codes how many files rename or flatten",
    pattern: new RegExp(`\\b(?:${CARDINAL})\\s+files\\s+that\\s+rename`, "i"),
  },
  {
    why: "asserts a region of the registry cannot change the payload",
    pattern:
      /\bnothing\s+(?:below|here|above|in\s+this\s+\w+)\s+(?:changes|alters|affects|modifies|touches)\s+the\s+(?:payload|export|archive|zip)\b/i,
  },
];

describe("the registry's prose cannot go stale about the payload", () => {
  it("the extracted prose is really the registry's comments", () => {
    expect(REGISTRY_PROSE.length).toBeGreaterThan(5_000);
    expect(REGISTRY_PROSE).toMatch(/THE EXPORT RESOURCE REGISTRY/);
  });

  for (const { why, pattern } of FORBIDDEN) {
    it(`no comment ${why}`, () => {
      const offending = REGISTRY_PROSE.split("\n").filter((l) => pattern.test(l));
      expect(offending, `registry prose ${why}: ${offending.join(" | ")}`).toEqual([]);
    });
  }

  it("NEGATIVE CONTROL - every shape trips on the prose it replaced", () => {
    const wasInTheRegistry = [
      "The payload is byte-for-byte what it was.",
      "It adds no file, no table and no column to the export.",
      "Nine of the fifteen exported files have no source-side count query today,",
      "the two files that rename or flatten would have had to be exempted",
      "// EXPORTED - in the ZIP today. Nothing below changes the payload.",
      "Nothing below alters the payload.",
    ];
    for (const line of wasInTheRegistry) {
      const caught = FORBIDDEN.some(({ pattern }) => pattern.test(line));
      expect(caught, `no guard would have caught: ${line}`).toBe(true);
    }
  });

  it("POSITIVE CONTROL - legitimate payload statements are not rejected", () => {
    const mustStayLegal = [
      "These entries DEFINE the payload: changing one may legitimately change what ships",
      "changing this entry changes the payload",
      "It does not freeze the payload. A slice is free to promote a resource",
      "TRUTH-01A introduced this mechanism and deliberately changed no payload",
      "it went on asserting an unchanged payload long after TRUTH-01B-1",
      "A payload-changing PR is legitimate; an unaccountable one is not.",
    ];
    for (const line of mustStayLegal) {
      const tripped = FORBIDDEN.filter(({ pattern }) => pattern.test(line));
      expect(
        tripped.map((t) => t.why),
        `guard wrongly rejects a legitimate statement: ${line}`,
      ).toEqual([]);
    }
  });

  it("the source-count split is derivable from the registry itself", () => {
    const exported = exportedResources();
    const kinds = exported.map(({ disposition }) => disposition.sourceCountCheck.kind);
    expect(exported.length).toBeGreaterThan(0);
    expect(kinds.length).toBe(exported.length);
    for (const kind of kinds) {
      expect(["studio_scoped", "via_parent", "none"]).toContain(kind);
    }
  });
});

describe("routine clinical reading history export disposition", () => {
  it("keeps clinical diffs and actor snapshots pending field review and out of exports", () => {
    const disposition = EXPORT_RESOURCE_REGISTRY.treatment_reading_change_events;
    expect(disposition).toMatchObject({
      kind: "pending", ticket: "TRUTH-01B", tier: 1, fieldReviewRequired: true,
    });
    if (disposition.kind !== "pending") {
      throw new Error("Clinical reading history must remain pending field review.");
    }
    expect(disposition.reason).toContain("NOT EXPORTED");
    expect(disposition.reason).toContain("no new export authority or retention policy");
    expect(exportedResources().some(({ resource }) => resource === "treatment_reading_change_events")).toBe(false);
  });
});
