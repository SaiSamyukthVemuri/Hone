import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileForVersion } from "./helpers/migration-state";
import { EXPORT_RESOURCE_REGISTRY } from "@/lib/export/resource-registry";

const VERSION = "0192";
const FILE = fileForVersion(VERSION);
const SQL = readFileSync(
  path.resolve(__dirname, "../../supabase/migrations", FILE),
  "utf8",
);

const CODE = SQL.split("\n")
  .filter((l) => !/^\s*--/.test(l))
  .join("\n");

describe("0192 — every table it creates has an EXPORT DISPOSITION on the record", () => {
  const created = [
    ...CODE.matchAll(/create table if not exists\s+public\.(\w+)/g),
  ].map((m) => m[1]);

  it("every created table has a disposition — a missing one is a BUILD failure, not a discovery", () => {
    for (const table of created) {
      const disposition = EXPORT_RESOURCE_REGISTRY[table];
      expect(
        disposition,
        `${table} is created by 0192 but has no entry in EXPORT_RESOURCE_REGISTRY. ` +
          `Nothing is allowed to reach the database without someone deciding whether ` +
          `a departing studio gets it.`,
      ).toBeDefined();
      expect(["exported", "excluded", "pending"]).toContain(disposition.kind);
    }
  });

  it("the round table is PENDING, with a ticket and a tier — never silently EXPORTED or EXCLUDED", () => {
    const d = EXPORT_RESOURCE_REGISTRY["studio_waitlist_admission_rounds"];
    expect(d.kind).toBe("pending");
    if (d.kind !== "pending") throw new Error("unreachable: narrowed above");
    expect(d.ticket).toBeTruthy();
    expect(d.tier).toBeTypeOf("number");
    expect(d.reason.length).toBeGreaterThan(80);
    expect(d.fieldReviewRequired ?? false).toBe(false);
  });
});
