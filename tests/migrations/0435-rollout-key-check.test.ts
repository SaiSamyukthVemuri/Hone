import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const keysIn = (file: string) =>
  [...readFileSync(file, "utf8").matchAll(/add constraint platform_rollouts_key_check check \(key in \(([^)]*)\)\)/g)].map((m) =>
    m[1]!.split(",").map((k) => k.trim().replace(/^'|'$/g, "")),
  );

describe("0435 edits platform_rollouts_key_check by exactly one key", () => {
  it("the forward file keeps 0432's four keys, in order, and adds only machine_switches; the down file restores 0432's four", () => {
    const [before] = keysIn("supabase/migrations/0432_studio_taxes.sql");
    expect(before).toEqual(["charting_new_view_xcell", "front_desk", "split_payments", "studio_taxes"]);
    expect(keysIn("supabase/migrations/0435_machine_switches.sql")).toEqual([[...before!, "machine_switches"]]);
    expect(keysIn("supabase/rollbacks/0435_machine_switches.down.sql")).toEqual([before]);
  });
});
