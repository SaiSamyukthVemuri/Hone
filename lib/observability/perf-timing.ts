import "server-only";
import { cache } from "react";
import { after } from "next/server";
import * as Sentry from "@sentry/nextjs";

export const PERF_SPAN_IDS = [
  "shell.identity",
  "shell.session-read",
  "shell.verified-user",
  "shell.active-rows",
  "shell.memberships",
  "shell.support-reads",
  "shell.waitlist-nav",
  "clients.identity",
  "clients.domain",
  "client-profile.identity",
  "client-profile.domain",
  "calendar.identity",
  "calendar.domain",
  "records.identity",
  "records.domain",
  "analytics.identity",
  "analytics.domain",
  "analytics.appointments",
  "analytics.money",
  "analytics.people",
  "analytics.names",
  "analytics.build",
  "statements.identity",
  "statements.domain",
  "waitlist.identity",
  "waitlist.domain",
  "dashboard.identity",
  "dashboard.roster",
  "dashboard.boundary",
  "dashboard.bulk",
  "dashboard.linked-sessions",
  "dashboard.session-blocks",
  "dashboard.attention-sources",
  "dashboard.readiness",
  "dashboard.staff-managed",
  "dashboard.practice-metrics",
  "dashboard.upcoming-clients",
  "dashboard.personal-charting",
  "dashboard.clients-attention",
  "dashboard.followups",
  "dashboard.supplies",
  "dashboard.getting-started",
  "dashboard.payment-states",
  "dashboard.before-today",
  "dashboard.prep-loads",
  "dashboard.plans",
  "dashboard.tiles-days-ahead",
  "dashboard.tiles-no-next",
  "dashboard.tiles-open-time",
  "session-start.identity",
  "session-start.lineage",
  "session-start.rpc",
  "session-start.appointment-complete",
  "session-start.postcare",
  "session-start.revalidate",
  "session-chart.identity",
  "session-chart.core",
  "session-chart.recent-entry",
  "session-chart.audit",
  "session-chart.tags",
  "session-chart.clinical-notes",
  "session-chart.payment-eligibility",
  "session-chart.payment-amount",
  "session-chart.treatment-counts",
  "session-chart.settlements",
  "session-chart.appointment",
  "session-chart.plans",
  "session-chart.previous-note",
  "session-chart.last-treatment",
  "session-chart.copy-descriptor",
  "session-chart.sale-tax",
  "session-chart.chart-edited",
  "session-chart.visit-bill",
  "session-chart.aftercare",
  "session-chart.view",
  "session-chart.pinned",
  "session-chart.payment-state",
  "session-chart.linkable-visits",
  "session-chart.electrolysis-context",
  "session-chart.photos",
  "session-chart.domain",
] as const;

export type PerfSpanId = (typeof PERF_SPAN_IDS)[number];

const KNOWN_SPAN_IDS: ReadonlySet<string> = new Set(PERF_SPAN_IDS);

export type PerfSurface =
  | "shell"
  | "clients"
  | "client-profile"
  | "calendar"
  | "records"
  | "analytics"
  | "statements"
  | "waitlist"
  | "dashboard"
  | "session-start"
  | "session-chart";

type PerfOutcome = "ok" | "threw";

type PerfSpanRecord = {
  span: PerfSpanId;
  seq: number;
  duration_ms: number;
  startedAt: number;
  outcome: PerfOutcome;
};

type PerfStore = {
  spans: PerfSpanRecord[];
  completed: number;
  dropped: number;
  flushScheduled: boolean;
};

const MAX_SPANS_PER_REQUEST = 64;

const SENTRY_OP = "hone.perf";

const LOG_EVENT = "perf_route_timing";

export function isPerfTimingEnabled(): boolean {
  return process.env.HONE_PERF_TIMING === "1";
}

function rejectUnknownSpan(): void {
  try {
    console.warn(JSON.stringify({ event: "perf_span_rejected" }));
  } catch {
  }
}

function isKnownSpan(span: string): boolean {
  return KNOWN_SPAN_IDS.has(span);
}

const requestStore = cache(
  (): PerfStore => ({
    spans: [],
    completed: 0,
    dropped: 0,
    flushScheduled: false,
  }),
);

export function surfaceOf(span: PerfSpanId): PerfSurface {
  const prefix = span.slice(0, span.indexOf("."));
  return prefix as PerfSurface;
}

const NESTED_SPANS: ReadonlySet<PerfSpanId> = new Set<PerfSpanId>([
  "shell.waitlist-nav", "shell.session-read", "shell.verified-user", "shell.active-rows",
]);

function phaseOf(span: PerfSpanId): string {
  return span.slice(span.indexOf(".") + 1);
}

function elapsedMs(records: PerfSpanRecord[]): number {
  let end = Number.NEGATIVE_INFINITY;
  let elapsed = 0;
  for (const record of records.sort((a, b) => a.startedAt - b.startedAt)) {
    const next = record.startedAt + record.duration_ms;
    elapsed += Math.max(0, next - Math.max(record.startedAt, end));
    end = Math.max(end, next);
  }
  return Math.round(elapsed);
}

export function buildPerfSummary(
  spans: readonly PerfSpanRecord[],
  dropped: number,
  timestamp: string,
): Record<string, unknown> {
  const earliestStart = spans.reduce((min, record) => Math.min(min, record.startedAt), Number.POSITIVE_INFINITY);
  const identitySpans: PerfSpanRecord[] = [];
  let membershipResolutions = 0;
  let identityTotalMs = 0;
  let membershipTotalMs = 0;
  let domainTotalMs = 0;
  let shellTotalMs = 0;

  let pageSurface: PerfSurface | null = null;

  for (const record of spans) {
    const surface = surfaceOf(record.span);
    const phase = phaseOf(record.span);

    if (surface === "shell") {
      if (!NESTED_SPANS.has(record.span)) shellTotalMs += record.duration_ms;
    } else {
      pageSurface = surface;
    }

    if (phase === "identity") {
      identitySpans.push(record);
      identityTotalMs += record.duration_ms;
    } else if (phase === "memberships") {
      membershipResolutions += 1;
      membershipTotalMs += record.duration_ms;
    } else if (phase === "domain") {
      domainTotalMs += record.duration_ms;
    }
  }

  return {
    event: LOG_EVENT,
    perf_timing: true,
    surface: pageSurface ?? "shell",
    identity_resolutions: identitySpans.length,
    identity_elapsed_ms: elapsedMs(identitySpans),
    membership_resolutions: membershipResolutions,
    identity_total_ms: Math.round(identityTotalMs),
    membership_total_ms: Math.round(membershipTotalMs),
    domain_total_ms: Math.round(domainTotalMs),
    shell_total_ms: Math.round(shellTotalMs),
    span_count: spans.length,
    dropped_spans: dropped,
    spans: spans.map((record) => ({
      span: record.span,
      seq: record.seq,
      duration_ms: record.duration_ms,
      start_ms: Math.round(record.startedAt - earliestStart),
      outcome: record.outcome,
    })),
    timestamp,
  };
}

function emitStructured(payload: Record<string, unknown>): void {
  try {
    console.error(JSON.stringify(payload));
  } catch {
    console.error("perf_timing_serialize_failed");
  }
}

function flush(store: PerfStore): void {
  if (store.spans.length === 0) return;
  try {
    emitStructured(
      buildPerfSummary(store.spans, store.dropped, new Date().toISOString()),
    );
  } catch {
  } finally {
    store.spans = [];
    store.dropped = 0;
    store.flushScheduled = false;
  }
}

function scheduleFlush(store: PerfStore): void {
  if (store.flushScheduled) return;
  store.flushScheduled = true;
  try {
    after(() => flush(store));
  } catch {
    flush(store);
  }
}

function record(
  span: PerfSpanId,
  startedAt: number,
  durationMs: number,
  outcome: PerfOutcome,
): void {
  try {
    const store = requestStore();
    store.completed += 1;
    if (store.spans.length >= MAX_SPANS_PER_REQUEST) {
      store.dropped += 1;
      return;
    }
    store.spans.push({
      span,
      seq: store.completed,
      duration_ms: Math.round(durationMs),
      startedAt,
      outcome,
    });
    scheduleFlush(store);
  } catch {
  }
}

async function runWithSentrySpan<T>(
  span: PerfSpanId,
  fn: () => Promise<T>,
): Promise<T> {
  const startSpan = (
    Sentry as unknown as {
      startSpan?: (
        options: { name: string; op: string },
        callback: () => Promise<T>,
      ) => Promise<T>;
    }
  )?.startSpan;

  if (typeof startSpan !== "function") return fn();

  let started = false;
  let work: Promise<T> | undefined;
  try {
    return await startSpan({ name: span, op: SENTRY_OP }, () => {
      started = true;
      work = fn();
      return work;
    });
  } catch (err) {
    if (!started) return fn();
    if (work !== undefined) return work;
    throw err;
  }
}

function beginInactiveSentrySpan(span: PerfSpanId): { end?: () => void } | null {
  try {
    const startInactiveSpan = (
      Sentry as unknown as {
        startInactiveSpan?: (options: { name: string; op: string }) => {
          end?: () => void;
        };
      }
    )?.startInactiveSpan;
    if (typeof startInactiveSpan !== "function") return null;
    return startInactiveSpan({ name: span, op: SENTRY_OP }) ?? null;
  } catch {
    return null;
  }
}

function endInactiveSentrySpan(span: { end?: () => void } | null): void {
  try {
    span?.end?.();
  } catch {
  }
}

export async function timed<T>(
  span: PerfSpanId,
  fn: () => Promise<T>,
): Promise<T> {
  if (!isPerfTimingEnabled()) return fn();
  if (!isKnownSpan(span)) {
    rejectUnknownSpan();
    return fn();
  }

  const startedAt = performance.now();
  try {
    const result = await runWithSentrySpan(span, fn);
    record(span, startedAt, performance.now() - startedAt, "ok");
    return result;
  } catch (err) {
    record(span, startedAt, performance.now() - startedAt, "threw");
    throw err;
  }
}

export type PerfSpanHandle = { end: () => void };

const INERT_SPAN: PerfSpanHandle = { end: () => {} };

export function startPerfSpan(span: PerfSpanId): PerfSpanHandle {
  if (!isPerfTimingEnabled()) return INERT_SPAN;
  if (!isKnownSpan(span)) {
    rejectUnknownSpan();
    return INERT_SPAN;
  }

  const startedAt = performance.now();
  const sentrySpan = beginInactiveSentrySpan(span);
  let ended = false;
  return {
    end: () => {
      if (ended) return;
      ended = true;
      endInactiveSentrySpan(sentrySpan);
      record(span, startedAt, performance.now() - startedAt, "ok");
    },
  };
}
