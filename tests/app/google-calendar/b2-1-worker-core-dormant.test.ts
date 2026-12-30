import { deploymentSchedules } from "@/tests/helpers/kappa-targets";
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
const ROOT = process.cwd();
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
describe("B2.1 worker core is not activated", () => {
  it("no app/ route imports the low-level DRAIN primitives directly (they go through the server-only seam)", () => {
    const workerImports = ["sync/handler", "sync/adapters", "runCalendarSyncCronBatch", "runCalendarSyncWorkerLoop"];
    const offenders = walk("app").filter((f) => {
      const src = readFileSync(join(ROOT, f), "utf8");
      return workerImports.some((w) => src.includes(w));
    });
    expect(offenders).toEqual([]);
  });
  it("c3: the calendar crons are registered as DAILY schedules; the worker stays gated by worker_enabled, not by scheduling", () => {
    const vercel = deploymentSchedules(readFileSync(join(ROOT, "vercel.json"), "utf8")).production as {
      crons?: { path: string; schedule: string }[];
    };
    const byPath = new Map((vercel.crons ?? []).map((c) => [c.path, c.schedule]));
    expect(byPath.get("/api/cron/calendar-sync")).toBe("30 9 * * *");
    expect(byPath.get("/api/cron/calendar-reconcile")).toBe("0 9 * * *");
    for (const p of ["/api/cron/calendar-sync", "/api/cron/calendar-reconcile"]) {
      expect(byPath.get(p)).not.toMatch(/\*\//);
    }
    expect(byPath.get("/api/cron/materialize-recurring-breaks")).toBe("0 8 * * *");
  });
  it("the two calendar cron routes exist and are registered only at the approved daily schedules", () => {
    const cronRoutes = walk(join("app", "api", "cron")).filter((f) => /calendar/i.test(f));
    expect(cronRoutes.some((f) => /calendar-sync/.test(f))).toBe(true);
    expect(cronRoutes.some((f) => /calendar-reconcile/.test(f))).toBe(true);
    expect(cronRoutes.length).toBe(2);
    const crons =
      (deploymentSchedules(readFileSync(join(ROOT, "vercel.json"), "utf8")).production as {
        crons?: { path: string; schedule: string }[];
      }).crons ?? [];
    const byPath = new Map(crons.map((c) => [c.path, c.schedule]));
    expect(byPath.get("/api/cron/calendar-reconcile")).toBe("0 9 * * *");
    expect(byPath.get("/api/cron/calendar-sync")).toBe("30 9 * * *");
    const entries = crons.map((c) => `${c.path} ${c.schedule}`);
    expect(entries.length).toBe(new Set(entries).size);
    expect(crons.filter((c) => c.path.startsWith("/api/cron/calendar-"))).toHaveLength(2);
  });
  it("every sync module is server-only", () => {
    const mods = walk(join("lib", "google-calendar", "sync"));
    expect(mods.length).toBeGreaterThan(5);
    for (const m of mods) {
      expect(readFileSync(join(ROOT, m), "utf8").startsWith('import "server-only"'), `${m} must be server-only`).toBe(true);
    }
  });
  it("the handler enforces the DESTINATION event scope at execution (not broad calendar.events)", () => {
    const handler = readFileSync(join(ROOT, "lib", "google-calendar", "sync", "handler.ts"), "utf8");
    expect(handler).toMatch(/hasRequiredEventScopes\(\s*conn\.destinationMode\s*,\s*conn\.grantedScopes\s*\)/);
    expect(handler).not.toContain("REQUIRED_OUTBOUND_SCOPE");
    expect(handler).not.toMatch(/["']https:\/\/www\.googleapis\.com\/auth\/calendar\.events["']/);
  });
  it("the REST client uses fetch (no googleapis dependency)", () => {
    const client = readFileSync(join(ROOT, "lib", "google-calendar", "sync", "google-rest-client.ts"), "utf8");
    expect(client).not.toMatch(/from ['"]googleapis['"]/);
  });
});
