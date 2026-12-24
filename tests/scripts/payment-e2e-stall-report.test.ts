import { describe, expect, it } from "vitest";
import { stallLines, type ActionCall } from "@/e2e-payment/helpers/stall-report";

const done: ActionCall = { action: "aaaa11112222", sentMs: 100, answeredMs: 180, status: 200, finishedMs: 200 };

describe("payment browser tests: the report printed when a checkout stalls", () => {
  it("names a call that never got an answer, and how long it waited", () => {
    const lines = stallLines([done, { action: "bbbb33334444", sentMs: 1_000 }], 31_000, "Checkout");
    expect(lines[0]).toContain("2 server action call(s), 1 still open when the test stopped at 31000ms");
    expect(lines[2]).toContain("33334444 sent 1000ms: STILL OPEN, no answer after 30000ms");
  });

  it("tells an answer that started but never finished apart from no answer", () => {
    const [, line] = stallLines([{ action: "cccc55556666", sentMs: 10, answeredMs: 40, status: 200 }], 900, "");
    expect(line).toContain("STILL OPEN, 200 started at 40ms and never finished");
  });

  it("shows when every call finished, so the missing step was never sent", () => {
    const lines = stallLines([done], 31_000, "");
    expect(lines[0]).toContain("0 still open");
    expect(lines.at(-1)).toContain("no checkout open");
  });

  it("prints a refused connection, and keeps the log short", () => {
    const failed: ActionCall = { action: "dddd77778888", sentMs: 5, finishedMs: 9, failed: "net::ERR_ABORTED" };
    const lines = stallLines(Array.from({ length: 40 }, () => failed), 50, "x".repeat(5_000));
    expect(lines).toHaveLength(17);
    expect(lines[1]).toContain("FAILED (net::ERR_ABORTED) at 9ms");
    expect(lines.at(-1)!.length).toBeLessThan(640);
  });
});
