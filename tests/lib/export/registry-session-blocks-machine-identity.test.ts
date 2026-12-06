import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { exportedResources } from "@/lib/export/resource-registry";

const root = path.resolve(__dirname, "../../..");
const REGISTRY = readFileSync(path.join(root, "lib/export/resource-registry.ts"), "utf8");
const ACTIONS = readFileSync(path.join(root, "app/(app)/settings/data/actions.ts"), "utf8");

describe("session_blocks machine identity and the studio export", () => {
  it("the identity columns are never EMITTED by the export, except as the readings file's own columns", () => {
    for (const col of ["machine_profile_id", "studio_machine_id", "machine_mode_key"]) {
      for (const r of exportedResources()) {
        if (r.resource === "treatment_setup_readings" && col !== "machine_mode_key") continue;
        expect(r.disposition.csvHeaders, `${r.resource} header ${col}`).not.toContain(col);
      }
    }
    const readings = exportedResources().find((r) => r.resource === "treatment_setup_readings")!;
    expect(readings.disposition.csvHeaders).toContain("machine_profile_id");
    expect(readings.disposition.csvHeaders).toContain("studio_machine_id");
    const code = ACTIONS.split("\n").filter((l) => !/^\s*\/\//.test(l)).join("\n");
    const uses = (col: string) => code.match(new RegExp(`.*${col}.*`, "g")) ?? [];
    expect(uses("machine_profile_id").length, uses("machine_profile_id").join(" | ")).toBe(3);
    expect(uses("studio_machine_id").length, uses("studio_machine_id").join(" | ")).toBe(4);
    expect(uses("machine_mode_key").length, uses("machine_mode_key").join(" | ")).toBe(2);
    expect(code).toMatch(/pulse_count: isNativeMachineBlock\(b\) \? null : e\.pulse_count/);
  });
  it("the pending session_blocks entry names all three columns as not exported", () => {
    const at = REGISTRY.indexOf("  session_blocks: {");
    const entry = REGISTRY.slice(at, REGISTRY.indexOf("  session_block_areas: {", at));
    for (const col of ["machine_profile_id", "studio_machine_id", "machine_mode_key"]) {
      expect(entry, col).toContain(col);
    }
    expect(entry).toMatch(/kind: "pending"/);
  });
});
