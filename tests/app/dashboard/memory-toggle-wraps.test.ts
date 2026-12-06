import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const src = readFileSync("app/(app)/dashboard/dashboard-treatment-memory.tsx", "utf8");
const toggle = /data-testid="dashboard-memory-toggle"[\s\S]*?className="([^"]+)"/.exec(src)?.[1] ?? "";

describe("the Last treatment toggle wraps a long client name itself", () => {
  it("can shrink and break an unbroken word", () => {
    expect(toggle).toContain("min-w-0");
    expect(toggle).toContain("max-w-full");
    expect(toggle).toContain("[overflow-wrap:anywhere]");
  });
});
