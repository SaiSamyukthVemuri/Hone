import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
// prettier-ignore
// @ts-expect-error - .mjs utility ships without type declarations
import { batchSeal, catalogBaselineFromG12, chainCheck, collapseInstallerNotes, due24h, dryRunListing, expectedPhrase, judge24h, latestApplied, parseConfPrompts, parseReconcileRecord, parseStagesManifest, pinsSeen, prepushCheck, sealEntries } from "../../scripts/ops/migration-runner/runner-lib.mjs";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const SEAL_A = "a".repeat(64);
const SEAL_B = "b".repeat(64);
const MANIFEST = `# stages manifest\nSTAGE 3 0389 0389-b03 ${SEAL_A}\nSTAGE 4 0406 0406-b07 ${SEAL_B}\n`;

describe("the stages manifest", () => {
  it("reads ordered STAGE lines", () => {
    expect(parseStagesManifest(MANIFEST)).toEqual([
      { n: 3, v: "0389", s: "0389-b03", seal: SEAL_A },
      { n: 4, v: "0406", s: "0406-b07", seal: SEAL_B },
    ]);
  });

  it.each([
    ["a malformed seal", `STAGE 3 0389 0389-b03 ${"a".repeat(63)}\n`],
    ["a package id that is not the version's", `STAGE 3 0389 0390-b03 ${SEAL_A}\n`],
    ["stages out of order", `STAGE 4 0406 0406-b07 ${SEAL_B}\nSTAGE 3 0389 0389-b03 ${SEAL_A}\n`],
    ["a repeated stage", `STAGE 3 0389 0389-b03 ${SEAL_A}\nSTAGE 3 0389 0389-b03 ${SEAL_A}\n`],
    ["an unknown line", `STAGE 3 0389 0389-b03 ${SEAL_A}\nAPPLY everything\n`],
    ["no stage at all", "# nothing\n"],
  ])("refuses %s", (_name, text) => {
    expect(() => parseStagesManifest(text)).toThrow();
  });
});

describe("the one confirmation phrase", () => {
  const stages = parseStagesManifest(MANIFEST);

  it("orders a batch by stage number, so a last stage with a lower version than an earlier one is accepted", () => {
    const tail = ["0433", "0436", "0440", "0441", "0435"].map((v, i) => `STAGE ${11 + i} ${v} ${v}-b0f ${SEAL_A}`).join("\n");
    const s = parseStagesManifest(tail);
    expect(s.map((x: { v: string }) => x.v)).toEqual(["0433", "0436", "0440", "0441", "0435"]);
    expect(expectedPhrase(s)).toMatch(/^APPLY BATCH 0433-0435 SEAL [0-9a-f]{64}$/);
    const h = (rows: number, max: string, md5: string) => ({ rows, max, list_md5: md5 });
    const cat = { entries: 1, md5: "c".repeat(32) };
    const meta = (v: string, before: object, after: object) => ({ v, expect: { history_before: before, history_after: after }, g12Baseline: cat, catalogAfter: cat });
    expect(chainCheck([meta("0441", h(316, "0440", "d".repeat(32)), h(317, "0441", "e".repeat(32))), meta("0435", h(317, "0441", "e".repeat(32)), h(318, "0441", "f".repeat(32)))])).toEqual([]);
  });

  it("is the stage phrase with the full seal for one stage", () => {
    expect(expectedPhrase(stages.slice(0, 1))).toBe(`APPLY 0389 SEAL ${SEAL_A}`);
  });

  it("names every seal of a batch through one batch seal over the ordered list", () => {
    const want = sha(`0389 0389-b03 ${SEAL_A}\n0406 0406-b07 ${SEAL_B}\n`);
    expect(batchSeal(stages)).toBe(want);
    expect(expectedPhrase(stages)).toBe(`APPLY BATCH 0389-0406 SEAL ${want}`);
  });

  it("changes when the order or any seal changes", () => {
    const swapped = [stages[1], stages[0]];
    expect(batchSeal(swapped)).not.toBe(batchSeal(stages));
    expect(batchSeal([stages[0], { ...stages[1], seal: "c".repeat(64) }])).not.toBe(batchSeal(stages));
  });
});

describe("the seal file", () => {
  it("maps each listed path to its sha256 and refuses a malformed line", () => {
    expect(sealEntries(`${SEAL_A}  ../out/x/EXPECT.json\n${SEAL_B}  ./make.sh\n`)).toEqual(
      new Map([
        ["../out/x/EXPECT.json", SEAL_A],
        ["./make.sh", SEAL_B],
      ]),
    );
    expect(() => sealEntries(`${SEAL_A} one-space\n`)).toThrow();
  });
});

const G12 = `-- catalog_baseline_ok: the public catalog equals the fingerprint expected BEFORE this step (634eaf9696bcbf26e7541ced0a0c2f8f, 5103 entries).\nselect 1;\n`;

describe("the static chain between consecutive stages", () => {
  const h = (rows: number, max: string, md5: string) => ({ rows, max, list_md5: md5 });
  const first = {
    v: "0388",
    expect: { migration: "0388_x.sql", history_before: h(304, "0408", "1".repeat(32)), history_after: h(305, "0408", "2".repeat(32)) },
    catalogAfter: { md5: "634eaf9696bcbf26e7541ced0a0c2f8f", entries: 5103 },
    g12Baseline: { md5: "9".repeat(32), entries: 5001 },
  };
  const second = {
    v: "0389",
    expect: { migration: "0389_y.sql", history_before: h(305, "0408", "2".repeat(32)), history_after: h(306, "0408", "3".repeat(32)) },
    catalogAfter: { md5: "4".repeat(32), entries: 5127 },
    g12Baseline: catalogBaselineFromG12(G12),
  };

  it("reads the catalog baseline the sealed preflight pins", () => {
    expect(catalogBaselineFromG12(G12)).toEqual({ md5: "634eaf9696bcbf26e7541ced0a0c2f8f", entries: 5103 });
    expect(() => catalogBaselineFromG12("select 1;")).toThrow();
  });

  it("passes when each stage starts exactly where the previous one ends", () => {
    expect(chainCheck([first, second])).toEqual([]);
  });

  it("names a history break", () => {
    const broken = { ...second, expect: { ...second.expect, history_before: h(305, "0408", "5".repeat(32)) } };
    expect(chainCheck([first, broken]).join(" ")).toMatch(/0389.*history.*0388/);
  });

  it("names a catalog break", () => {
    const broken = { ...second, g12Baseline: { md5: "634eaf9696bcbf26e7541ced0a0c2f8f", entries: 5104 } };
    expect(chainCheck([first, broken]).join(" ")).toMatch(/0389.*catalog.*0388/);
  });
});

describe("the pre-push check against the previous stage's post-apply pins", () => {
  const before = { rows: 305, max: "0408", list_md5: "717ac599fa7071b426ca7f9705f953fa" };
  const g02 = [{ applied_count: 305, hosted_max: "0408", list_md5: "717ac599fa7071b426ca7f9705f953fa", rows_0389: 0 }];
  const g12 = [{ at_hosted_0408: 1, catalog_baseline_ok: true, new_objects_absent: true }];

  it("passes on the exact pins", () => {
    expect(prepushCheck({ v: "0389", before, g02, g12 })).toEqual([]);
  });

  it.each([
    ["rows", { applied_count: 306 }],
    ["max", { hosted_max: "0409" }],
    ["version-list md5", { list_md5: "0".repeat(32) }],
    ["the stage already present", { rows_0389: 1 }],
  ])("stops on a %s mismatch", (_n, patch) => {
    expect(prepushCheck({ v: "0389", before, g02: [{ ...g02[0], ...patch }], g12 })).not.toEqual([]);
  });

  it("stops when the catalog fingerprint check is not true", () => {
    expect(prepushCheck({ v: "0389", before, g02, g12: [{ ...g12[0], catalog_baseline_ok: false }] }).join(" ")).toMatch(/catalog_baseline_ok/);
    expect(prepushCheck({ v: "0389", before, g02, g12: [{ at_hosted_0408: 1, new_objects_absent: true }] }).join(" ")).toMatch(/catalog_baseline_ok/);
  });

  it("stops on any false preflight column and on a missing result", () => {
    expect(prepushCheck({ v: "0389", before, g02, g12: [{ ...g12[0], new_objects_absent: "f" }] })).not.toEqual([]);
    expect(prepushCheck({ v: "0389", before, g02: null, g12 })).not.toEqual([]);
    expect(prepushCheck({ v: "0389", before, g02: [], g12 })).not.toEqual([]);
  });
});

describe("the PINS SEEN line", () => {
  const after = { rows: 306, max: "0408", list_md5: "b533ec0468ae6b03b99fa6609e1472be" };
  const catalog = { md5: "6ff4439808e4b2cde8c78c7e70ef5ffa", entries: 5127 };
  const hist = [{ applied_count: "306", hosted_max: "0408", list_md5: "b533ec0468ae6b03b99fa6609e1472be", rows_0389: 1 }];
  const cat = [{ md5: "6ff4439808e4b2cde8c78c7e70ef5ffa", entries: 5127 }];

  it("says YES only when every value equals the sealed pins", () => {
    const r = pinsSeen({ v: "0389", after, catalog, history: hist, catalogRows: cat });
    expect(r.ok).toBe(true);
    expect(r.line).toBe(
      "history applied_count:306 hosted_max:0408 list_md5:b533ec0468ae6b03b99fa6609e1472be rows_0389:1 | catalog entries:5127 md5:6ff4439808e4b2cde8c78c7e70ef5ffa | all equal the sealed pins: YES",
    );
  });

  it("says NO on any difference or a missing file", () => {
    expect(pinsSeen({ v: "0389", after, catalog, history: hist, catalogRows: [{ ...cat[0], entries: 5128 }] }).line).toMatch(/: NO$/);
    expect(pinsSeen({ v: "0389", after, catalog, history: null, catalogRows: cat }).line).toMatch(/history not found.*: NO$/);
  });
});

describe("the 24-hour judgement of one stage", () => {
  const expected = ["ok column a exists", "ok function b is security definer"];
  const rows = expected.map((k) => ({ k }));

  it("passes on the exact sealed check list, every line ok, in any order", () => {
    expect(judge24h({ c01: [...rows].reverse(), expected }).pass).toBe(true);
  });

  it.each([
    ["a check that is not ok", [{ k: "ok column a exists" }, { k: "BAD function b is security definer" }]],
    ["a missing check", [{ k: "ok column a exists" }]],
    ["an extra check", [...rows, { k: "ok column c exists" }]],
    ["a different check", [{ k: "ok column a exists" }, { k: "ok function z is security definer" }]],
    ["no results file", null],
  ])("fails on %s", (_n, c01) => {
    expect(judge24h({ c01, expected }).pass).toBe(false);
  });
});

describe("the 24-hour due time", () => {
  it("is due only at or after the apply time plus 24 hours", () => {
    const t = "2026-12-08T10:00:00Z";
    expect(due24h(t, Date.parse("2026-12-09T09:59:59Z")).due).toBe(false);
    expect(due24h(t, Date.parse("2026-12-09T10:00:00Z"))).toEqual({ due: true, dueAt: "2026-12-09T10:00:00Z" });
    expect(() => due24h("yesterday", 0)).toThrow();
  });
});

describe("the reconcile record", () => {
  it("gives the class, the marker word and the apply time from the marker", () => {
    const rec = "reconcile ALL 2026-12-08T10:05:00Z\nmarker: APPLIED-UNVERIFIED 2026-12-08T10:01:02Z head=abc run=/x/s1apply.1\nmarker sha256 x\nevidence: /x/s1read.Ab12\nverdict sha256 y\n";
    expect(parseReconcileRecord(rec)).toEqual({ cls: "ALL", markerWord: "APPLIED-UNVERIFIED", markerTime: "2026-12-08T10:01:02Z", evidence: "/x/s1read.Ab12" });
    expect(() => parseReconcileRecord("reconcile ALL\n")).toThrow();
  });

  it("orders the latest applied stage by the manifest", () => {
    expect(latestApplied(["0389", "0406", "0407"], new Set(["0389", "0406"]))).toBe("0406");
    expect(latestApplied(["0389", "0406"], new Set())).toBe(null);
  });
});

describe("the dry-run listing", () => {
  const shown = [
    "=========== DRY RUN RESULT (nothing has been written) ===========",
    "Would push these migrations:",
    " • 0389_subscription_self_service.sql",
    "The dry run lists exactly ONE migration, 0389_subscription_self_service.sql, and no other.",
  ].join("\n");

  it("reads every migration file the result block names", () => {
    expect(dryRunListing(shown)).toEqual(["0389_subscription_self_service.sql"]);
    expect(dryRunListing(`${shown}\n 0390_other.sql`)).toEqual(["0389_subscription_self_service.sql", "0390_other.sql"]);
  });

  it("is empty when no result block was printed", () => {
    expect(dryRunListing("0389_subscription_self_service.sql")).toEqual([]);
  });
});

describe("the installer's leftover-conf notes", () => {
  it("collapses only the leftover stage-conf notes into one count line", () => {
    const out = [
      "OK       runner/run.exp",
      "NOTE     /u/hone-s1/runner/stages/0254.conf exists and is not part of the pinned set (left in place; tell OPS)",
      "NOTE     /u/hone-s1/runner/stages/0388-b01.conf exists and is not part of the pinned set (left in place; tell OPS)",
      "NOTE     /u/hone-s1/window-reads-x/extra.sql exists and is not part of the pinned set (left in place; tell OPS)",
      "INSTALLED 21 of 21 pinned files, each re-checked in place",
    ].join("\n");
    const r = collapseInstallerNotes(out);
    expect(r.confs).toEqual(["/u/hone-s1/runner/stages/0254.conf", "/u/hone-s1/runner/stages/0388-b01.conf"]);
    expect(r.text).not.toMatch(/0254\.conf/);
    expect(r.text).toMatch(/2 leftover runner\/stages\/\*\.conf files from earlier stages/);
    expect(r.text).toMatch(/window-reads-x\/extra\.sql exists/);
    expect(r.text).toMatch(/INSTALLED 21 of 21/);
  });
});

describe("the sealed stage conf prompts", () => {
  it("reads the six prompts in order and refuses anything else", () => {
    const conf = [
      "PROMPT=approve|Type  APPLY  to run this now (nothing has connected yet): <END>",
      "PROMPT=secret-token|Supabase access token (not shown): <END>",
      "PROMPT=secret-password|Database password (not shown): <END>",
      "PROMPT=approve|The dry run above lists exactly 0389. Type  APPLY  to PUSH it now (anything else stops, nothing applied; 10 minutes at most): <END>",
      "PROMPT=secret-token|Supabase access token (not shown): <END>",
      "PROMPT=secret-password|Database password (not shown; only its presence is used here): <END>",
    ].join("\n");
    const p = parseConfPrompts(conf);
    expect(p.map((x: { kind: string }) => x.kind)).toEqual(["approve", "secret-token", "secret-password", "approve", "secret-token", "secret-password"]);
    expect(p[3].text).toBe("The dry run above lists exactly 0389. Type  APPLY  to PUSH it now (anything else stops, nothing applied; 10 minutes at most): ");
    expect(() => parseConfPrompts(conf.replace("secret-token|Supabase access token (not shown): <END>", "approve|x <END>"))).toThrow();
  });
});
