import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
// prettier-ignore
// @ts-expect-error - .mjs utility ships without type declarations
import { batchSummary, gateChecks, markerStage, permsCheck, permsPin, readbackGuard, verdict24h } from "../../scripts/ops/migration-runner/runner-lib.mjs";

// The decisions driver.exp takes at the push gate, at a batch stop, before a hand-run reconcile and for the 24-hour read.
// The driver only asks runner-lib.mjs for them, so these tests drive the same command line it calls.
const LIB = path.join(process.cwd(), "scripts/ops/migration-runner/runner-lib.mjs");
const cli = (...args: string[]) => {
  try {
    return { rc: 0, out: execFileSync("node", [LIB, ...args], { encoding: "utf8" }) };
  } catch (e) {
    const x = e as { status: number; stdout: string };
    return { rc: x.status, out: x.stdout };
  }
};
const tmp = () => mkdtempSync(path.join(tmpdir(), "hone-migrate-"));
const SEAL = "c".repeat(64);
const STAGES = ["0389 0389-b03", "0406 0406-b07", "0407 0407-b0f"].map((x, i) => `STAGE ${i + 3} ${x} ${SEAL}`).join("\n") + "\n";
const BEFORE = { rows: 306, max: "0408", list_md5: "b".repeat(32) };
const G02 = [{ applied_count: 306, hosted_max: "0408", list_md5: "b".repeat(32), rows_0406: 0 }];
const G12 = [{ catalog_baseline_ok: true, fk_ok: true }];
const DRY = "x\nDRY RUN RESULT\nWould push these migrations:\n • 0406_subscription_cancel_keeps_pending_change.sql\n";
const MIG = "0406_subscription_cancel_keeps_pending_change.sql";

describe("the push gate", () => {
  const ok = { v: "0406", mig: MIG, transcript: DRY, onlineDirs: ["online.a"], before: BEFORE, g02: G02, g12: G12 };

  it("lets the push through only when the dry run lists exactly the stage's file and production is the previous stage's end state", () => {
    expect(gateChecks(ok).ok).toBe(true);
  });

  it.each([
    ["the dry run lists another file too", { transcript: `${DRY} • 0407_release_hone_checkout_generation.sql\n` }],
    ["the dry run lists nothing", { transcript: "DRY RUN RESULT\nnothing\n" }],
    ["no pre-push read folder", { onlineDirs: [] }],
    ["two pre-push read folders", { onlineDirs: ["online.a", "online.b"] }],
    ["one extra history row", { g02: [{ ...G02[0], applied_count: 307 }] }],
    ["a different version list", { g02: [{ ...G02[0], list_md5: "e".repeat(32) }] }],
    ["the stage already in history", { g02: [{ ...G02[0], rows_0406: 1 }] }],
    ["a catalog that is not the previous stage's", { g12: [{ catalog_baseline_ok: false, fk_ok: true }] }],
    ["a false preflight column", { g12: [{ catalog_baseline_ok: true, fk_ok: false }] }],
  ])("refuses the push when %s", (_n, change) => {
    const g = gateChecks({ ...ok, ...change });
    expect(g.ok).toBe(false);
    expect(g.reason).toBeTruthy();
  });
});

describe("the batch summary after a stop", () => {
  const order = ["0389", "0406", "0407", "0413"];
  const PASS = "APPLIED+VERIFIED, pins YES";

  it("passes only when every stage is APPLIED+VERIFIED with pins YES", () => {
    const b = batchSummary(order, order.map((v) => [v, PASS]));
    expect(b.ok).toBe(true);
    expect(b.outcome).toBe("every stage APPLIED+VERIFIED with the sealed pins");
  });

  it("stops at the first stage that is not a pass and lists everything after it as NOT RUN", () => {
    const b = batchSummary(order, [["0389", PASS], ["0406", "NOT APPLIED (the phrase did not match)"]]);
    expect(b.ok).toBe(false);
    expect(b.stopped).toBe("0406");
    expect(b.lines).toEqual(["  0389: APPLIED+VERIFIED, pins YES", "  0406: NOT APPLIED (the phrase did not match)", "  0407: NOT RUN (the batch stopped at 0406)", "  0413: NOT RUN (the batch stopped at 0406)"]);
  });

  it("never lists a stage whose push started as NOT RUN: its provisional UNKNOWN is the stop", () => {
    const b = batchSummary(order, [["0389", PASS], ["0406", "UNKNOWN -> reconcile (provisional: the push was started)"]]);
    expect(b.lines[1]).toBe("  0406: UNKNOWN -> reconcile (provisional: the push was started)");
    expect(b.stopped).toBe("0406");
    expect(b.ok).toBe(false);
  });

  it("is what the driver prints from its results file, the latest entry per stage winning", () => {
    const d = tmp();
    writeFileSync(path.join(d, "stages.conf"), STAGES);
    writeFileSync(path.join(d, "RESULTS.tsv"), `0389\t${PASS}\n0406\tUNKNOWN -> reconcile (provisional)\n0406\tAPPLIED+VERIFIED, pins NO\n`);
    const r = cli("summary", path.join(d, "stages.conf"), path.join(d, "RESULTS.tsv"));
    expect(r.out).toBe(`  0389: ${PASS}\n  0406: APPLIED+VERIFIED, pins NO\n  0407: NOT RUN (the batch stopped at 0406)\nOUTCOME STOPPED at 0406. Nothing after the stop ran.\n`);
  });
});

describe("which stage an APPLY-STATE marker belongs to", () => {
  const MARKER = "IN-FLIGHT 2026-12-07T22:24:43Z head=abc run=/x/s1apply.Q";
  const RUN = (s: string) => `S1 online apply run started 2026-12-07T22:24:40Z\nbundle sha256 ${"d".repeat(64)} (migrations-stage${s}.tar) list sha256 x\n`;

  it("reads the stage from the sealed run record the marker names", () => {
    expect(markerStage(MARKER, RUN("0407-b0f"))).toBe("0407-b0f");
    expect(markerStage(MARKER, "no bundle line")).toBeNull();
    expect(markerStage("garbage", RUN("0407-b0f"))).toBeNull();
  });

  it("reconciles only the stage the marker belongs to", () => {
    expect(readbackGuard({ marker: MARKER, runTxt: RUN("0407-b0f"), inflight: "0407 0407-b0f 2026-12-07T22:24:40Z", s: "0407-b0f" })).toMatchObject({ reconcile: true, refuse: null });
  });

  it.each([
    ["the sealed run record names another stage", { runTxt: RUN("0407-b0f"), inflight: null, s: "0406-b07" }],
    ["the runner's in-flight record names another stage", { runTxt: null, inflight: "0407 0407-b0f 2026-12-07T22:24:40Z", s: "0406-b07" }],
    ["the two records disagree", { runTxt: RUN("0406-b07"), inflight: "0407 0407-b0f 2026-12-07T22:24:40Z", s: "0406-b07" }],
    ["nothing identifies the stage", { runTxt: null, inflight: null, s: "0406-b07" }],
  ])("refuses when %s", (_n, x) => {
    const g = readbackGuard({ marker: MARKER, ...x });
    expect(g.reconcile).toBe(false);
    expect(g.refuse).toBeTruthy();
  });

  it("reads back without reconciling when no marker is present", () => {
    expect(readbackGuard({ marker: null, runTxt: null, inflight: null, s: "0406-b07" })).toMatchObject({ reconcile: false, refuse: null });
  });

  it("refuses through the command line the driver calls when the marker is another stage's", () => {
    const root = tmp();
    mkdirSync(path.join(root, "s1-apply"));
    mkdirSync(path.join(root, "s1apply.Q"));
    mkdirSync(path.join(root, "runner-v2"));
    writeFileSync(path.join(root, "s1-apply/APPLY-STATE"), `IN-FLIGHT 2026-12-07T22:24:43Z head=abc run=${root}/s1apply.Q\n`);
    writeFileSync(path.join(root, "s1apply.Q/run.txt"), RUN("0407-b0f"));
    const wrong = cli("rbguard", root, "0406-b07");
    expect(wrong.rc).toBe(1);
    expect(wrong.out).toMatch(/^REFUSE the APPLY-STATE marker belongs to 0407-b0f/);
    expect(cli("rbguard", root, "0407-b0f").out).toMatch(/^RBGUARD RECONCILE /);
  });
});

describe("the 24-hour verdict (Sam, 7 Dec 2026: the last stage's PASS covers the batch)", () => {
  const order = ["0389", "0406", "0407"];
  const judge = { pass: true, n: 58, why: "58 checks, 58 ok, list equals the sealed list" };

  it("covers every earlier applied stage when the last stage passes, perms included", () => {
    const v = verdict24h({ order, applied: order, latest: "0407", judge, overall: true, perms: { ok: true } });
    expect(v.pass).toBe(true);
    expect(v.lines.slice(0, 2)).toEqual(["0389: covered by 0407 24h PASS", "0406: covered by 0407 24h PASS"]);
    expect(v.lines[2]).toMatch(/^0407: PASS 24-hour read: all 58 derived checks/);
  });

  it.each([
    ["the derived checks fail", { judge: { ...judge, pass: false } }],
    ["the sealed read-back does not say OVERALL PASS", { overall: false }],
    ["the perms fingerprint differs", { perms: { ok: false } }],
  ])("never prints a pass or a cover when %s", (_n, change) => {
    const v = verdict24h({ order, applied: order, latest: "0407", judge, overall: true, perms: { ok: true }, ...change });
    expect(v.pass).toBe(false);
    expect(v.lines.join("\n")).not.toMatch(/covered by|PASS 24-hour read/);
    expect(v.lines[0]).toBe("0389: NOT A PASS (not covered: the 0407 24-hour read did not pass)");
  });

  it("judges a single stage by itself, with no perms read", () => {
    const v = verdict24h({ order: ["0407"], applied: ["0407"], latest: "0407", judge, overall: true });
    expect(v.pass).toBe(true);
    expect(v.lines).toHaveLength(1);
  });

  it("names stages that were never applied", () => {
    const v = verdict24h({ order, applied: ["0389"], latest: "0389", judge, overall: true, perms: { ok: true } });
    expect(v.lines.slice(1)).toEqual(["0406: not applied: no 24-hour read", "0407: not applied: no 24-hour read"]);
  });
});

describe("the perms fingerprint pins", () => {
  const pins = JSON.parse(readFileSync(path.join(process.cwd(), "scripts/ops/migration-runner/perms-expected.json"), "utf8"));
  const BASE = "305|0408|717ac599fa7071b426ca7f9705f953fa";
  const AFTER = "313|0432|49f64920267e37de7ea05e91823a5f07";

  it("pins one value for the production-identical start and one for the end of stages 3-10", () => {
    expect(permsPin(pins, BASE)).toMatchObject({ md5: expect.stringMatching(/^[0-9a-f]{32}$/) });
    expect(permsPin(pins, AFTER)).toMatchObject({ md5: expect.stringMatching(/^[0-9a-f]{32}$/) });
    expect(permsPin(pins, BASE)).not.toEqual(permsPin(pins, AFTER));
    expect(permsPin(pins, "1|0001|x")).toBeNull();
  });

  it("starts from the production read of 2026-12-08, with the hosted snapshot_appointment_buffer() grants", () => {
    expect(permsPin(pins, BASE)).toEqual({ md5: "24aceb280540840adeeae502ad63e2b5", entries: 1497 });
    expect(permsPin(pins, AFTER)).toEqual({ md5: "f77a598748412ea12cd3d82f33644c64", entries: 1557 });
  });

  it("pins the end of the tail batch too, one value per exact final history", () => {
    expect(permsPin(pins, "317|0441|389e2ea10a979d08c4a857fdae49538b")).toEqual({ md5: "22acb99df68cba5ee05dd75fd4f53feb", entries: 1566 });
    expect(permsPin(pins, "318|0441|979f21590c9cdcbbe304060e03cace4f")).toEqual({ md5: "f8e18099d278329c45da159532f8c1fa", entries: 1585 });
    const keys = pins.states.map((s: { history: string }) => s.history);
    expect(new Set(keys).size).toBe(keys.length);
    expect(new Set(keys.map((k: string) => k.split("|").slice(0, 2).join("|"))).size).toBe(keys.length);
  });

  it("is equal only when both the md5 and the entry count match", () => {
    const pin = permsPin(pins, AFTER);
    expect(permsCheck([{ md5: pin.md5, entries: String(pin.entries) }], pin, AFTER).ok).toBe(true);
    expect(permsCheck([{ md5: pin.md5, entries: pin.entries + 1 }], pin, AFTER).ok).toBe(false);
    expect(permsCheck([{ md5: "0".repeat(32), entries: pin.entries }], pin, AFTER).ok).toBe(false);
    expect(permsCheck(null, pin, AFTER).ok).toBe(false);
  });
});
