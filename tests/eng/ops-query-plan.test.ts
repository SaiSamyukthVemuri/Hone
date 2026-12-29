import { describe, expect, it } from "vitest";
import { checkReadPlan } from "./ops-query-plan";

const scan = {
  "Node Type": "Index Scan", "Relation Name": "clients", "Actual Rows": 5, "Actual Loops": 1,
};
const explain = (...children: unknown[]) => [{
  Plan: { "Node Type": "Limit", "Actual Rows": 5, Plans: children },
}];

describe("local read plan budgets", () => {
  it.each(["Index Scan", "Index Only Scan", "Bitmap Heap Scan"])("allows %s with a small filter", (kind) => {
    const json = explain({ ...scan, "Node Type": kind, "Rows Removed by Filter": 1 });
    expect(checkReadPlan(json, "clients", 5, 6).examined).toBe(6);
  });

  it("rejects a broad scan even alongside a selective one", () => {
    const json = explain(scan, { ...scan, "Node Type": "Seq Scan" });
    expect(() => checkReadPlan(json, "clients", 5, 20)).toThrow(/Seq Scan/);
  });

  it("charges reruns, rechecks and filtered records against the same budget", () => {
    const json = explain({ ...scan, "Actual Loops": 3, "Rows Removed by Filter": 2, "Rows Removed by Index Recheck": 4 });
    expect(() => checkReadPlan(json, "clients", 5, 32)).toThrow(/examined 33/);
  });

  it("requires execution evidence for the right table and result count", () => {
    expect(() => checkReadPlan(explain(scan), "appointments", 5, 6)).toThrow(/No scan/);
    expect(() => checkReadPlan(explain(scan), "clients", 4, 6)).toThrow(/expected 4/);
    expect(() => checkReadPlan(explain({ ...scan, "Actual Loops": null }), "clients", 5, 6)).toThrow(/Actual Loops/);
    expect(() => checkReadPlan(explain({ ...scan, "Actual Rows": undefined }), "clients", 5, 6)).toThrow(/Actual Rows/);
    expect(() => checkReadPlan([], "clients", 5, 6)).toThrow(/EXPLAIN/);
    expect(() => checkReadPlan(explain(null), "clients", 5, 6)).toThrow(/Invalid/);
  });
});
