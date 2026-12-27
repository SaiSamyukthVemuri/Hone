import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PERF_SPAN_IDS,
  buildPerfSummary,
  isPerfTimingEnabled,
  startPerfSpan,
  surfaceOf,
  timed,
  type PerfSpanId,
} from "@/lib/observability/perf-timing";
const CLIENT_NAME = "Nadia Fairbairn";
const CLIENT_EMAIL = "nadia.fairbairn@example.com";
const APPOINTMENT_ID = "6b1f2c9e-7a53-4c31-9d0e-8f2a1b4c5d6e";
const CLINICAL_NOTE = "upper lip, thermolysis 0.733s, mild erythema";
type Emitted = { line: string; payload: Record<string, unknown> };
const written: string[] = [];
let sinkThrows = false;
let errorSpy: { mockRestore: () => void };
const originalFlag = process.env.HONE_PERF_TIMING;
function enable(): void {
  process.env.HONE_PERF_TIMING = "1";
}
function disable(): void {
  delete process.env.HONE_PERF_TIMING;
}
function emitted(): Emitted[] {
  return written
    .filter((line) => line.startsWith("{"))
    .map((line) => ({
      line,
      payload: JSON.parse(line) as Record<string, unknown>,
    }));
}
function onlySpan(entry: Emitted): Record<string, unknown> {
  const spans = entry.payload.spans as Record<string, unknown>[];
  expect(spans).toHaveLength(1);
  return spans[0];
}
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
beforeEach(() => {
  written.length = 0;
  sinkThrows = false;
  errorSpy = vi
    .spyOn(console, "error")
    .mockImplementation((...args: unknown[]) => {
      if (sinkThrows) throw new Error("stderr unavailable");
      written.push(String(args[0]));
    });
  enable();
});
afterEach(() => {
  errorSpy.mockRestore();
  if (originalFlag === undefined) disable();
  else process.env.HONE_PERF_TIMING = originalFlag;
});
describe("records duration without PII", () => {
  it("emits a duration that reflects real elapsed time", async () => {
    const result = await timed("clients.domain", async () => {
      await sleep(25);
      return "done";
    });
    expect(result).toBe("done");
    const span = onlySpan(emitted()[0]);
    expect(typeof span.duration_ms).toBe("number");
    expect(span.duration_ms as number).toBeGreaterThanOrEqual(10);
    expect(Number.isInteger(span.duration_ms)).toBe(true);
  });
  it("cannot carry a client name, email, id, or note into the payload", async () => {
    await timed("client-profile.domain", async () => ({
      name: CLIENT_NAME,
      email: CLIENT_EMAIL,
      appointmentId: APPOINTMENT_ID,
      note: CLINICAL_NOTE,
    }));
    await expect(
      timed("client-profile.identity", async () => {
        throw new Error(`failed for ${CLIENT_EMAIL} / ${APPOINTMENT_ID}`);
      }),
    ).rejects.toThrow();
    const everything = emitted()
      .map((entry) => entry.line)
      .join("\n");
    for (const secret of [
      CLIENT_NAME,
      CLIENT_EMAIL,
      APPOINTMENT_ID,
      CLINICAL_NOTE,
      "failed for",
    ]) {
      expect(everything).not.toContain(secret);
    }
  });
  it("emits exactly the allowlisted payload keys and nothing else", async () => {
    await timed("calendar.domain", async () => null);
    const entry = emitted()[0];
    expect(Object.keys(entry.payload).sort()).toEqual(
      [
        "domain_total_ms",
        "dropped_spans",
        "event",
        "identity_elapsed_ms",
        "identity_resolutions",
        "identity_total_ms",
        "membership_resolutions",
        "membership_total_ms",
        "perf_timing",
        "shell_total_ms",
        "span_count",
        "spans",
        "surface",
        "timestamp",
      ].sort(),
    );
    expect(Object.keys(onlySpan(entry)).sort()).toEqual([
      "duration_ms",
      "outcome",
      "seq",
      "span",
      "start_ms",
    ]);
  });
  it("never records a URL or pathname", async () => {
    await timed("client-profile.domain", async () => "x");
    const entry = emitted()[0];
    expect(entry.payload.surface).toBe("client-profile");
    expect(entry.line).not.toContain("/clients/");
    expect(entry.line).not.toContain("http");
  });
});
describe("telemetry backend failure is contained", () => {
  it("returns normally when the log sink itself throws", async () => {
    sinkThrows = true;
    await expect(
      timed("records.domain", async () => "still fine"),
    ).resolves.toBe("still fine");
  });
  it("falls back to a fixed marker when the payload cannot be serialised", async () => {
    const stringifySpy = vi
      .spyOn(JSON, "stringify")
      .mockImplementation(() => {
        throw new Error("cannot serialise");
      });
    let result: string;
    try {
      result = await timed("records.identity", async () => "still fine");
    } finally {
      stringifySpy.mockRestore();
    }
    expect(result).toBe("still fine");
    expect(written).toContain("perf_timing_serialize_failed");
    expect(emitted()).toHaveLength(0);
  });
  it("still runs the work when the span recorder is disabled mid-flight", async () => {
    disable();
    await expect(timed("clients.domain", async () => "unmeasured")).resolves.toBe(
      "unmeasured",
    );
    expect(emitted()).toHaveLength(0);
  });
});
describe("nested and concurrent spans", () => {
  it("keeps concurrent spans independent", async () => {
    const [slow, fast] = await Promise.all([
      timed("clients.domain", async () => {
        await sleep(40);
        return "slow";
      }),
      timed("calendar.domain", async () => {
        await sleep(1);
        return "fast";
      }),
    ]);
    expect(slow).toBe("slow");
    expect(fast).toBe("fast");
    const byName = new Map(
      emitted().map((entry) => {
        const span = onlySpan(entry);
        return [span.span as string, span.duration_ms as number];
      }),
    );
    expect(byName.size).toBe(2);
    expect(byName.get("clients.domain")).toBeGreaterThan(
      byName.get("calendar.domain") as number,
    );
  });
  it("keeps a nested span's duration inside its parent's", async () => {
    const outer = await timed("shell.identity", async () => {
      await sleep(10);
      const inner = await timed("shell.memberships", async () => {
        await sleep(20);
        return "inner";
      });
      return `outer:${inner}`;
    });
    expect(outer).toBe("outer:inner");
    const byName = new Map(
      emitted().map((entry) => {
        const span = onlySpan(entry);
        return [span.span as string, span.duration_ms as number];
      }),
    );
    const parent = byName.get("shell.identity") as number;
    const child = byName.get("shell.memberships") as number;
    expect(parent).toBeGreaterThanOrEqual(child);
  });
  it("does not let a failing span corrupt a sibling that succeeds", async () => {
    const results = await Promise.allSettled([
      timed("clients.identity", async () => {
        throw new Error("boom");
      }),
      timed("clients.domain", async () => "ok"),
    ]);
    expect(results[0].status).toBe("rejected");
    expect(results[1]).toMatchObject({ status: "fulfilled", value: "ok" });
    const outcomes = new Map(
      emitted().map((entry) => {
        const span = onlySpan(entry);
        return [span.span as string, span.outcome as string];
      }),
    );
    expect(outcomes.get("clients.identity")).toBe("threw");
    expect(outcomes.get("clients.domain")).toBe("ok");
  });
});
describe("span ids are checked at runtime, not only at compile time", () => {
  const smuggled = CLIENT_EMAIL as unknown as PerfSpanId;
  it("drops an unknown span name instead of emitting it", async () => {
    await timed(smuggled, async () => "work ran");
    const lines = written.join("\n");
    expect(lines).not.toContain(CLIENT_EMAIL);
    expect(emitted()).toHaveLength(0);
  });
  it("never logs the rejected value, only that a rejection happened", async () => {
    const warned: string[] = [];
    const warnSpy = vi
      .spyOn(console, "warn")
      .mockImplementation((...args: unknown[]) => {
        warned.push(String(args[0]));
      });
    await timed(smuggled, async () => "work ran");
    startPerfSpan(smuggled).end();
    warnSpy.mockRestore();
    expect(warned.length).toBeGreaterThan(0);
    for (const line of warned) {
      expect(line).not.toContain(CLIENT_EMAIL);
      expect(JSON.parse(line)).toEqual({ event: "perf_span_rejected" });
    }
  });
  it("still runs the work exactly once when the span is rejected", async () => {
    const fn = vi.fn(async () => "work ran");
    await expect(timed(smuggled, fn)).resolves.toBe("work ran");
    expect(fn).toHaveBeenCalledTimes(1);
  });
  it("returns an inert handle for a rejected bracketed span", async () => {
    const handle = startPerfSpan(smuggled);
    expect(() => handle.end()).not.toThrow();
    expect(emitted()).toHaveLength(0);
  });
  it("still records every allowlisted span", async () => {
    for (const span of PERF_SPAN_IDS) {
      written.length = 0;
      await timed(span, async () => "ok");
      expect(emitted(), `span ${span} was dropped`).toHaveLength(1);
    }
  });
});
describe("span names are a closed set", () => {
  it("rejects a free-text span name at compile time", async () => {
    // @ts-expect-error - a client identifier is not a valid PerfSpanId
    await timed(`client-${APPOINTMENT_ID}`, async () => "x");
    // @ts-expect-error - arbitrary strings are not valid PerfSpanIds
    startPerfSpan(CLIENT_EMAIL).end();
  });
  it("derives the surface from the span name only", () => {
    expect(surfaceOf("shell.identity")).toBe("shell");
    expect(surfaceOf("client-profile.domain")).toBe("client-profile");
    expect(surfaceOf("records.identity")).toBe("records");
    expect(surfaceOf("analytics.appointments")).toBe("analytics");
    expect(surfaceOf("statements.domain")).toBe("statements");
    expect(surfaceOf("waitlist.identity")).toBe("waitlist");
    expect(surfaceOf("dashboard.identity")).toBe("dashboard");
  });
});
describe("return values are unchanged", () => {
  it("preserves object identity, undefined, null and arrays", async () => {
    const obj = { a: 1 };
    const arr = [1, 2, 3];
    expect(await timed("clients.domain", async () => obj)).toBe(obj);
    expect(await timed("clients.domain", async () => arr)).toBe(arr);
    expect(await timed("clients.domain", async () => undefined)).toBeUndefined();
    expect(await timed("clients.domain", async () => null)).toBeNull();
  });
  it("preserves the same values when timing is disabled", async () => {
    disable();
    const obj = { a: 1 };
    expect(await timed("clients.domain", async () => obj)).toBe(obj);
    expect(await timed("clients.domain", async () => undefined)).toBeUndefined();
    expect(await timed("clients.domain", async () => null)).toBeNull();
  });
  it("invokes the callback exactly once", async () => {
    const fn = vi.fn(async () => "once");
    await timed("calendar.identity", fn);
    expect(fn).toHaveBeenCalledTimes(1);
    disable();
    const fn2 = vi.fn(async () => "once");
    await timed("calendar.identity", fn2);
    expect(fn2).toHaveBeenCalledTimes(1);
  });
});
describe("control flow is untouched", () => {
  it("re-throws the original error instance", async () => {
    const original = new Error("original");
    await expect(
      timed("records.domain", async () => {
        throw original;
      }),
    ).rejects.toBe(original);
  });
  it("passes a Next redirect signal through unchanged", async () => {
    const redirectSignal = Object.assign(new Error("NEXT_REDIRECT"), {
      digest: "NEXT_REDIRECT;replace;/login;307;",
    });
    await expect(
      timed("shell.identity", async () => {
        throw redirectSignal;
      }),
    ).rejects.toBe(redirectSignal);
    const span = onlySpan(emitted()[0]);
    expect(span.outcome).toBe("threw");
  });
  it("is silent and allocation-free when disabled", async () => {
    disable();
    expect(isPerfTimingEnabled()).toBe(false);
    await timed("shell.identity", async () => "x");
    const handle = startPerfSpan("shell.support-reads");
    handle.end();
    handle.end();
    expect(emitted()).toHaveLength(0);
  });
  it("treats a repeated end() as a no-op", async () => {
    const handle = startPerfSpan("records.domain");
    handle.end();
    handle.end();
    handle.end();
    expect(emitted()).toHaveLength(1);
  });
});
describe("buildPerfSummary", () => {
  const request = [
    { span: "shell.identity", seq: 1, duration_ms: 40, startedAt: 1010, outcome: "ok" },
    { span: "shell.memberships", seq: 2, duration_ms: 35, startedAt: 1020, outcome: "ok" },
    { span: "shell.support-reads", seq: 3, duration_ms: 22, startedAt: 1030, outcome: "ok" },
    { span: "client-profile.identity", seq: 4, duration_ms: 38, startedAt: 1040, outcome: "ok" },
    { span: "client-profile.domain", seq: 5, duration_ms: 210, startedAt: 1050, outcome: "ok" },
  ] as const;
  it("counts how many times ONE request resolved identity", () => {
    const summary = buildPerfSummary([...request], 0, "2026-08-20T00:00:00Z");
    expect(summary.identity_resolutions).toBe(2);
    expect(summary.membership_resolutions).toBe(1);
    expect(summary.identity_total_ms).toBe(78);
    expect(summary.membership_total_ms).toBe(35);
  });
  it("counts concurrent identity checks only once and excludes gaps, regardless of completion order", () => {
    const spans = [
      { span: "dashboard.identity", seq: 2, duration_ms: 436, startedAt: 19, outcome: "ok" },
      { span: "shell.identity", seq: 1, duration_ms: 454, startedAt: 0, outcome: "ok" },
    ] as const;
    const at = "2026-12-26T00:00:00Z";
    expect(buildPerfSummary(spans, 0, at)).toMatchObject({ identity_total_ms: 890, identity_elapsed_ms: 455 });
    const additional = [
      ...spans,
      { span: "shell.identity", seq: 3, duration_ms: 60, startedAt: 90, outcome: "ok" },
      { span: "shell.identity", seq: 4, duration_ms: 25, startedAt: 500, outcome: "threw" },
    ] as const;
    expect(buildPerfSummary(additional, 0, at).identity_elapsed_ms).toBe(480);
    expect(buildPerfSummary([], 0, at).identity_elapsed_ms).toBe(0);
  });
  it("attributes time to shell versus page domain", () => {
    const summary = buildPerfSummary([...request], 0, "2026-08-20T00:00:00Z");
    expect(summary.shell_total_ms).toBe(97);
    expect(summary.domain_total_ms).toBe(210);
  });
  it("splits identity timing without double counting concurrent verification and membership reads", () => {
    const summary = buildPerfSummary([
      { span: "shell.identity", seq: 1, duration_ms: 98, startedAt: 1000, outcome: "ok" },
      { span: "shell.session-read", seq: 2, duration_ms: 8, startedAt: 1000, outcome: "ok" },
      { span: "shell.active-rows", seq: 3, duration_ms: 90, startedAt: 1008, outcome: "ok" },
      { span: "shell.verified-user", seq: 4, duration_ms: 80, startedAt: 1008, outcome: "ok" },
    ], 0, "2026-12-26T00:00:00Z");
    expect(summary.shell_total_ms).toBe(98);
    expect(summary.identity_total_ms).toBe(98);
    expect(summary.span_count).toBe(4);
  });
  it("does not count a nested span twice: a 100 ms window holding an 80 ms nested span totals 100", () => {
    const summary = buildPerfSummary(
      [
        { span: "shell.support-reads", seq: 1, duration_ms: 100, startedAt: 1010, outcome: "ok" },
        { span: "shell.waitlist-nav", seq: 2, duration_ms: 80, startedAt: 1020, outcome: "ok" },
      ],
      0,
      "2026-08-20T00:00:00Z",
    );
    expect(summary.shell_total_ms).toBe(100);
    expect((summary.spans as { span: string; duration_ms: number }[]).find((x) => x.span === "shell.waitlist-nav")?.duration_ms).toBe(80);
    expect(summary.span_count).toBe(2);
  });
  it("keeps the phase totals disjoint so they can be reasoned about", () => {
    const summary = buildPerfSummary([...request], 0, "2026-08-20T00:00:00Z");
    const phaseTotal =
      (summary.identity_total_ms as number) +
      (summary.membership_total_ms as number) +
      (summary.domain_total_ms as number);
    expect(phaseTotal).toBe(78 + 35 + 210);
    expect(summary.shell_total_ms).toBe(40 + 35 + 22);
  });
  it("labels the request by its page surface, not the shell", () => {
    const summary = buildPerfSummary([...request], 0, "2026-08-20T00:00:00Z");
    expect(summary.surface).toBe("client-profile");
  });
  it("falls back to the shell when no page span was recorded", () => {
    const summary = buildPerfSummary(
      [{ span: "shell.identity", seq: 1, duration_ms: 5, startedAt: 1010, outcome: "ok" }],
      0,
      "2026-08-20T00:00:00Z",
    );
    expect(summary.surface).toBe("shell");
  });
  it("reports dropped spans rather than hiding them", () => {
    const summary = buildPerfSummary([...request], 7, "2026-08-20T00:00:00Z");
    expect(summary.dropped_spans).toBe(7);
    expect(summary.span_count).toBe(5);
  });
  it("produces no output for an empty request", () => {
    const summary = buildPerfSummary([], 0, "2026-08-20T00:00:00Z");
    expect(summary.span_count).toBe(0);
    expect(summary.identity_resolutions).toBe(0);
  });
});
describe("start_ms", () => {
  const rec = (span: "shell.identity" | "clients.domain" | "records.domain", seq: number, startedAt: number, duration_ms: number) =>
    ({ span, seq, duration_ms, startedAt, outcome: "ok" }) as const;
  const spansOf = (s: Record<string, unknown>) => s.spans as { span: string; start_ms: number; duration_ms: number }[];
  it("is a non-negative integer and the earliest-starting span is 0, whatever order they completed in", () => {
    const out = spansOf(buildPerfSummary([rec("shell.identity", 1, 5000.4, 10), rec("clients.domain", 2, 4980.7, 90)], 0, "2026-08-20T00:00:00Z"));
    expect(out.map((x) => x.start_ms)).toEqual([20, 0]);
    for (const x of out) { expect(Number.isInteger(x.start_ms)).toBe(true); expect(x.start_ms).toBeGreaterThanOrEqual(0); }
  });
  it("shows a parallel pair as overlapping and a serial pair as not", () => {
    const parallel = spansOf(buildPerfSummary([rec("clients.domain", 1, 100, 80), rec("records.domain", 2, 105, 80)], 0, "t"));
    expect(parallel[1].start_ms).toBeLessThan(parallel[0].start_ms + parallel[0].duration_ms);
    const serial = spansOf(buildPerfSummary([rec("clients.domain", 1, 100, 80), rec("records.domain", 2, 180, 80)], 0, "t"));
    expect(serial[1].start_ms).toBeGreaterThanOrEqual(serial[0].start_ms + serial[0].duration_ms);
  });
  it("emits exactly {span, seq, duration_ms, start_ms, outcome} and never the raw start", () => {
    const out = buildPerfSummary([rec("shell.identity", 1, 123456.789, 10)], 0, "t");
    expect(Object.keys(spansOf(out)[0]).sort()).toEqual(["duration_ms", "outcome", "seq", "span", "start_ms"]);
    expect(JSON.stringify(out)).not.toContain("startedAt");
    expect(JSON.stringify(out)).not.toContain("123456");
  });
  it("is computed from performance.now(), not Date.now(): the wall clock is irrelevant, the monotonic clock decides", async () => {
    const wall = vi.spyOn(Date, "now").mockReturnValue(4102444800000);
    const mono = vi.spyOn(performance, "now").mockReturnValueOnce(7000).mockReturnValueOnce(7050);
    await timed("shell.identity", async () => "a");
    mono.mockRestore();
    wall.mockRestore();
    const span = onlySpan(emitted()[0]);
    expect(span.duration_ms).toBe(50);
    expect(span.start_ms).toBe(0);
  });
});
