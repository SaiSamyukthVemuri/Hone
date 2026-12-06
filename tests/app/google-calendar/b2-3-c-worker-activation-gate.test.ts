import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join } from "node:path";
import {
  CALENDAR_RECONCILE_CRON_SCHEDULE,
  CALENDAR_SYNC_CRON_SCHEDULE,
} from "@/lib/cron/calendar-cron-schedule";

const ROOT = process.cwd();
const APPROVED_OPS_MODULE = join("lib", "google-calendar", "sync", "operations.ts");
const APPROVED_SEAM = join("lib", "google-calendar", "sync", "worker-runtime.ts");
const APPROVED_ROUTE = join("app", "api", "cron", "calendar-sync", "route.ts");

function walk(dir: string): string[] {
  const abs = join(ROOT, dir);
  let entries: string[];
  try {
    entries = readdirSync(abs);
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const name of entries) {
    const rel = join(dir, name);
    const st = statSync(join(ROOT, rel));
    if (st.isDirectory()) {
      if (name === "node_modules" || name === ".next") continue;
      out.push(...walk(rel));
    } else if (/\.(ts|tsx)$/.test(name)) {
      out.push(rel);
    }
  }
  return out;
}
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
const nonTest = (rel: string) => !/\.(test|spec)\.(ts|tsx)$/.test(rel);

describe("B2.3-c worker activation gate (c2)", () => {
  it("the ONLY module defining a live operations map literal is the approved dormant ops module", () => {
    const offenders: string[] = [];
    for (const rel of [...walk("app"), ...walk("lib")]) {
      if (!nonTest(rel)) continue;
      if (/["']event\.(create|update|delete)["']\s*:\s*(async|\()/.test(read(rel))) offenders.push(rel);
    }
    expect(offenders).toEqual([APPROVED_OPS_MODULE]);
  });

  it("the ONLY module wiring createCalendarSyncOperations is the approved server-only seam", () => {
    const wirers: string[] = [];
    for (const rel of [...walk("app"), ...walk("lib")]) {
      if (!nonTest(rel) || rel === APPROVED_OPS_MODULE) continue;
      if (/createCalendarSyncOperations\s*\(/.test(read(rel))) wirers.push(rel);
    }
    expect(wirers).toEqual([APPROVED_SEAM]);
  });

  it("the ONLY app route referencing the seam or the ops map is /api/cron/calendar-sync", () => {
    const importers: string[] = [];
    for (const rel of walk("app")) {
      if (!nonTest(rel)) continue;
      if (/sync\/worker-runtime|sync\/operations|createCalendarSyncOperations/.test(read(rel))) importers.push(rel);
    }
    expect(importers).toEqual([APPROVED_ROUTE]);
  });

  it("no browser/client path imports the seam or the operations map", () => {
    const offenders: string[] = [];
    for (const rel of [...walk("app"), ...walk("lib")]) {
      if (!nonTest(rel)) continue;
      const src = read(rel);
      const isClient = /^\s*["']use client["']/m.test(src);
      if (isClient && /sync\/worker-runtime|sync\/operations|createCalendarSyncOperations/.test(src)) offenders.push(rel);
    }
    expect(offenders).toEqual([]);
  });

  it("the seam is server-only and wires claim -> handle -> record + the Upstash refresh coordinator + the mandatory invalidator", () => {
    const seam = read(APPROVED_SEAM);
    expect(seam).toMatch(/^import "server-only";/m);
    expect(seam).toMatch(/isAuthorizedCronRequest/);
    expect(seam).toMatch(/claim_calendar_sync_op/);
    expect(seam).toMatch(/handleCalendarSyncJob/);
    expect(seam).toMatch(/record_calendar_sync_result/);
    expect(seam).toMatch(/createCalendarSyncOperations/);
    expect(seam).toMatch(/createUpstashRefreshCoordinator/);
    expect(seam).toMatch(/invalidateAccessToken/);
    expect(seam).toMatch(/processAccessTokenCache/);
  });

  it("the production route/runtime does NOT use pg / in-process / a fake provider", () => {
    for (const rel of [APPROVED_SEAM, APPROVED_ROUTE]) {
      const src = read(rel);
      expect(src).not.toMatch(/inProcessOnlyCoordinator/);
      expect(src).not.toMatch(/createPgRefreshCoordinator/);
      expect(src).not.toMatch(/from ["']pg["']/);
      expect(src).not.toMatch(/fetchImpl\s*:/);
    }
  });

  it("the route is Node-runtime, force-dynamic, and accepts NO caller-selected tenant/provider target", () => {
    const route = read(APPROVED_ROUTE);
    expect(route).toMatch(/export const runtime = "nodejs"/);
    expect(route).toMatch(/export const dynamic = "force-dynamic"/);
    expect(route).not.toMatch(/searchParams\.get|studio_id|connection_id|batch_size|appointment_id|event_id|link_id|calendar_id/);
  });

  it("the platform ceiling is pinned as a LITERAL maxDuration in the route, NOT via vercel.json", () => {
    const route = read(APPROVED_ROUTE);
    expect(route).toMatch(/export const maxDuration = 180/);
    const vercel = read("vercel.json");
    expect(vercel).not.toMatch(/maxDuration/);
  });

  it("c3: the calendar cron routes are registered as DAILY schedules; dormancy is via worker_enabled/flags, not scheduling", () => {
    const vercel = JSON.parse(read("vercel.json")) as { crons?: { path: string; schedule: string }[] };
    const byPath = new Map((vercel.crons ?? []).map((c) => [c.path, c.schedule]));
    expect(byPath.get("/api/cron/calendar-sync")).toBe(CALENDAR_SYNC_CRON_SCHEDULE);
    expect(byPath.get("/api/cron/calendar-reconcile")).toBe(CALENDAR_RECONCILE_CRON_SCHEDULE);
    expect(CALENDAR_SYNC_CRON_SCHEDULE).not.toMatch(/\*\//);
    expect(CALENDAR_RECONCILE_CRON_SCHEDULE).not.toMatch(/\*\//);
    expect(byPath.get("/api/cron/materialize-recurring-breaks")).toBe("0 8 * * *");
    const paths = (vercel.crons ?? []).map((c) => c.path);
    expect(paths.length).toBe(new Set(paths).size);
  });

  it("c3: both calendar cron routes exist and are gated by isAuthorizedCronRequest (fail-closed auth)", () => {
    const worker = read(APPROVED_ROUTE);
    const seam = read(APPROVED_SEAM);
    const reconcile = read(join("app", "api", "cron", "calendar-reconcile", "route.ts"));
    expect(existsSync(join(ROOT, "app", "api", "cron", "calendar-sync", "route.ts"))).toBe(true);
    expect(existsSync(join(ROOT, "app", "api", "cron", "calendar-reconcile", "route.ts"))).toBe(true);
    expect(worker).toMatch(/handleWorkerRoute/);
    expect(seam).toMatch(/isAuthorizedCronRequest/);
    expect(reconcile).toMatch(/isAuthorizedCronRequest/);
    expect(worker).toMatch(/export const maxDuration = 180/);
  });

  it("no production module enables the worker or a studio sync flag", () => {
    const offenders: string[] = [];
    for (const rel of [...walk("app"), ...walk("lib")]) {
      if (!nonTest(rel)) continue;
      const src = read(rel);
      if (/worker_enabled\s*[:=]\s*true/.test(src)) offenders.push(rel);
      if (/google_calendar_(outbound_sync|inbound_busy|two_way_updates)_enabled\s*[:=]\s*true/.test(src)) offenders.push(rel);
    }
    expect(offenders).toEqual([]);
  });

  it("each c2 activation prerequisite is backed by a DIRECT behavioural test (not 'inherits coverage')", () => {
    const required = [
      "tests/lib/google-calendar/sync/upstash-refresh-coordinator.test.ts", // fail-closed Upstash mutex, ownership-safe release, TTL, privacy
      "tests/lib/google-calendar/sync/worker-runtime.test.ts", // bounded drain accounting + shared-cache composition + Upstash default
      "tests/lib/google-calendar/sync/worker-heartbeat.test.ts", // fail-open PHI-free heartbeat
      "tests/app/google-calendar/calendar-sync-route.test.ts", // auth, targeting, no-work, sabotage, PHI-free response
      "tests/db/google-calendar-c2-worker-route.db.test.ts", // §23 concurrency + §24 claim->handle->record + §25 worker-off
    ];
    for (const f of required) expect(existsSync(join(ROOT, f))).toBe(true);
  });

  it("the design doc records the placeholder=event.update create-and-bind contract and the c2 route amendment", () => {
    const doc = read(join("docs", "integrations", "google-calendar-sync.md"));
    expect(doc).toMatch(/event\.update/);
    expect(doc).toMatch(/create-and-bind/i);
    expect(doc).not.toMatch(/re-drive.{0,40}create/i);
    expect(doc).toMatch(/B2\.3-c2/);
    expect(doc).toMatch(/Upstash/);
  });
});
