import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const host = vi.hoisted(() => ({
  cached: new Map<unknown, unknown>(),
  deferred: [] as Array<() => void>,
  afterUnavailable: false,
}));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    cache: (factory: (...args: unknown[]) => unknown) =>
      (...args: unknown[]) => {
        if (!host.cached.has(factory)) {
          host.cached.set(factory, factory(...args));
        }
        return host.cached.get(factory);
      },
  };
});

vi.mock("next/server", () => ({
  after: (work: () => void) => {
    if (host.afterUnavailable) {
      throw new Error("`after` was called outside a request scope.");
    }
    host.deferred.push(work);
  },
}));

const { PERF_SPAN_IDS, startPerfSpan, timed } = await import(
  "@/lib/observability/perf-timing"
);

type Payload = Record<string, unknown>;

const written: string[] = [];
let sinkThrowsFor = 0;
let errorSpy: { mockRestore: () => void };
const originalFlag = process.env.HONE_PERF_TIMING;

function beginRequest(): void {
  host.cached.clear();
  host.deferred.length = 0;
}

function endRequest(): void {
  const queue = [...host.deferred];
  host.deferred.length = 0;
  for (const work of queue) work();
}

function lines(): Payload[] {
  return written
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line) as Payload);
}

beforeEach(() => {
  written.length = 0;
  sinkThrowsFor = 0;
  host.afterUnavailable = false;
  errorSpy = vi
    .spyOn(console, "error")
    .mockImplementation((...args: unknown[]) => {
      if (sinkThrowsFor > 0) {
        sinkThrowsFor -= 1;
        throw new Error("stderr unavailable");
      }
      written.push(String(args[0]));
    });
  process.env.HONE_PERF_TIMING = "1";
  beginRequest();
});

afterEach(() => {
  errorSpy.mockRestore();
  if (originalFlag === undefined) delete process.env.HONE_PERF_TIMING;
  else process.env.HONE_PERF_TIMING = originalFlag;
});

describe("one request produces one line", () => {
  it("accumulates every span of a request into a single summary", async () => {
    await timed("shell.identity", async () => "a");
    await timed("shell.memberships", async () => "b");
    await timed("shell.support-reads", async () => "c");
    await timed("client-profile.identity", async () => "d");
    const domain = startPerfSpan("client-profile.domain");
    domain.end();

    expect(lines()).toHaveLength(0);

    endRequest();

    const all = lines();
    expect(all).toHaveLength(1);
    const summary = all[0];
    expect(summary.span_count).toBe(5);
    expect(summary.surface).toBe("client-profile");
    expect(summary.identity_resolutions).toBe(2);
    expect(summary.membership_resolutions).toBe(1);
  });

  it("numbers spans in completion order within the request", async () => {
    await timed("shell.identity", async () => "a");
    await timed("shell.memberships", async () => "b");
    await timed("records.identity", async () => "c");
    endRequest();

    const spans = lines()[0].spans as Array<Record<string, unknown>>;
    expect(spans.map((s) => s.seq)).toEqual([1, 2, 3]);
    expect(spans.map((s) => s.span)).toEqual([
      "shell.identity",
      "shell.memberships",
      "records.identity",
    ]);
  });

  it("schedules exactly one flush no matter how many spans run", async () => {
    const some = PERF_SPAN_IDS.slice(0, 60);
    for (const span of some) {
      await timed(span, async () => "x");
    }
    expect(host.deferred).toHaveLength(1);

    endRequest();
    expect(lines()).toHaveLength(1);
    expect(lines()[0].span_count).toBe(some.length);
  });

  it("keeps separate requests in separate lines", async () => {
    await timed("clients.identity", async () => "a");
    endRequest();

    beginRequest();
    await timed("calendar.identity", async () => "b");
    await timed("calendar.domain", async () => "c");
    endRequest();

    const all = lines();
    expect(all).toHaveLength(2);
    expect(all[0].span_count).toBe(1);
    expect(all[0].surface).toBe("clients");
    expect(all[1].span_count).toBe(2);
    expect(all[1].surface).toBe("calendar");
    const secondSpans = all[1].spans as Array<Record<string, unknown>>;
    expect(secondSpans.map((s) => s.span)).toEqual([
      "calendar.identity",
      "calendar.domain",
    ]);
  });
});

describe("the per-request span cap", () => {
  it("bounds retained spans and reports what it dropped", async () => {
    for (let i = 0; i < 70; i += 1) {
      await timed("records.domain", async () => i);
    }
    endRequest();

    const summary = lines()[0];
    expect(summary.span_count).toBe(64);
    expect(summary.dropped_spans).toBe(6);
  });
});

describe("the Dashboard's spans and the shell's spans share the cap", () => {
  it("a full Dashboard request (every shell and dashboard span once) fits under the cap with nothing dropped", async () => {
    const shell = PERF_SPAN_IDS.filter((s) => s.startsWith("shell."));
    const dash = PERF_SPAN_IDS.filter((s) => s.startsWith("dashboard."));
    for (const span of [...shell, ...dash]) await timed(span, async () => "x");
    endRequest();
    const summary = lines()[0];
    expect(summary.dropped_spans).toBe(0);
    expect(summary.span_count).toBe(shell.length + dash.length);
    expect(shell.length + dash.length, "headroom under the 64 cap").toBeLessThanOrEqual(48);
    const kept = (summary.spans as Array<{ span: string }>).map((s) => s.span);
    for (const span of shell) expect(kept).toContain(span);
  });

  it("past the cap the LATER Dashboard spans are dropped and counted; the shell spans that completed first are kept", async () => {
    const shell = PERF_SPAN_IDS.filter((s) => s.startsWith("shell."));
    for (const span of shell) await timed(span, async () => "x");
    for (let i = 0; i < 70; i += 1) await timed("dashboard.roster", async () => i);
    endRequest();
    const summary = lines()[0];
    expect(summary.span_count).toBe(64);
    expect(summary.dropped_spans).toBe(shell.length + 70 - 64);
    const kept = (summary.spans as Array<{ span: string; seq: number }>);
    expect(kept.slice(0, shell.length).map((s) => s.span)).toEqual(shell);
    expect(kept.map((s) => s.seq)).toEqual(kept.map((_, i) => i + 1));
  });
});

describe("a failing emit does not disable the collector", () => {
  it("re-arms after the flush throws, instead of latching dead", async () => {
    sinkThrowsFor = 2;
    await timed("shell.identity", async () => "a");
    endRequest();
    expect(lines()).toHaveLength(0);

    await timed("clients.domain", async () => "b");
    expect(host.deferred).toHaveLength(1);
    endRequest();

    const all = lines();
    expect(all).toHaveLength(1);
    expect(all[0].span_count).toBe(1);
    expect((all[0].spans as Array<Record<string, unknown>>)[0].span).toBe(
      "clients.domain",
    );
  });
});

describe("when after() is unavailable", () => {
  it("still emits, flushing synchronously per span", async () => {
    host.afterUnavailable = true;

    await timed("shell.identity", async () => "a");
    await timed("clients.domain", async () => "b");

    const all = lines();
    expect(all).toHaveLength(2);
    expect(all[0].span_count).toBe(1);
    expect(all[1].span_count).toBe(1);
    expect(all[0].identity_resolutions).toBe(1);
  });
});
