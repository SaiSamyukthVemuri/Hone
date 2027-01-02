import { describe, expect, it } from "vitest";
// @ts-expect-error - .mjs utilities ship without type declarations
import { EXTENDED_SHARDS } from "../../scripts/browser-groups.mjs";
import { listTests, shardArgs } from "@/tests/helpers/browser-shard-coverage";

describe("native-only case-level sharding preserves both 3G models", () => {
  it("all24 native cases are disjoint and exhaustive across the EXTENDED_SHARDS runners", { timeout: 120_000 }, () => {
    const specs = ["e2e/machine-create-mode-journey.spec.ts"];
    const args = ["--grep=native 3G (durability|text durability|uncommitted recovery)", "--fully-parallel", "--workers=1"];
    const all = listTests(specs, undefined, args);
    const shards = shardArgs(EXTENDED_SHARDS).map((shard) => listTests(specs, shard, args));
    expect(all).toHaveLength(24);
    expect(all.some((name) => name.includes("Senior 3G"))).toBe(true);
    expect(all.some((name) => name.includes("Junior 3G"))).toBe(true);
    const desktopReload = all.filter((name) => name.includes("native 3G text durability desktop initial reload"));
    expect(desktopReload).toHaveLength(2);
    expect(desktopReload.filter((name) => name.includes("Senior 3G") && name.includes(" / blend:"))).toHaveLength(1);
    expect(desktopReload.filter((name) => name.includes("Junior 3G") && name.includes(" / blend:"))).toHaveLength(1);
    expect(shards.map((shard) => shard.length)).toEqual(Array.from({ length: EXTENDED_SHARDS }, () => 24 / EXTENDED_SHARDS));
    expect(shards.flat().sort()).toEqual(all);
    expect(new Set(shards.flat()).size).toBe(all.length);
  });
});
