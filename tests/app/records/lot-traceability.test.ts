import { describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import {
  escapeIlikeExact,
  normalizeLotSearch,
} from "@/lib/record-keeping/queries";
describe("lot matching (pure)", () => {
  it("normalizes by trimming; blank means no search", () => {
    expect(normalizeLotSearch("  460941 ")).toBe("460941");
    expect(normalizeLotSearch("")).toBeNull();
    expect(normalizeLotSearch("   ")).toBeNull();
    expect(normalizeLotSearch(undefined)).toBeNull();
  });
  it("ILIKE wildcards are escaped so the match is literal, not fuzzy", () => {
    expect(escapeIlikeExact("460941")).toBe("460941");
    expect(escapeIlikeExact("lot%1")).toBe("lot\\%1");
    expect(escapeIlikeExact("lot_1")).toBe("lot\\_1");
    expect(escapeIlikeExact("a\\b")).toBe("a\\\\b");
  });
});
describe("security", () => {
  it("no public/booking/intake/portal/email/cron/API exposure", () => {
    const out = execSync(
      'grep -rl "getLotTraceability\\|LotTraceability" app/book app/portal app/intake app/cancel app/reschedule lib/email app/api 2>/dev/null || true',
      { cwd: process.cwd() },
    )
      .toString()
      .trim();
    expect(out).toBe("");
  });
});
