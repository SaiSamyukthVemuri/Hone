import { describe, expect, it } from "vitest";
import { execSync } from "node:child_process";

describe("payment-seed fixture is test-only (no production import)", () => {
  it("no app/lib/components file imports the seed harness", () => {
    let hits = "";
    try {
      hits = execSync(
        "grep -rEl \"db/helpers/payment-seed|helpers/payment-seed\" app lib components middleware.ts 2>/dev/null || true",
        { cwd: process.cwd(), encoding: "utf8" },
      ).trim();
    } catch {
      hits = "";
    }
    expect(hits).toBe("");
  });
});
