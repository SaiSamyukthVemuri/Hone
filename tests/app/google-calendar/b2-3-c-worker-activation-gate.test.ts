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
