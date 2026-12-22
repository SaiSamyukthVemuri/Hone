import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DAILY_JOBS } from "@/lib/ops/job-health/jobs";

const h = vi.hoisted(() => ({ tracked: [] as string[], events: [] as string[] }));
vi.mock("@/lib/ops/job-health/track", () => ({
  withJobRun: async (key: string, run: () => Promise<Response>) => (h.tracked.push(key), run()),
  trackJobRun: (key: string) => (h.tracked.push(key), h.events.push("start"), { answer: (r: Response) => r, finish: async () => { h.events.push("finish"); } }),
}));

vi.mock("@/lib/google-calendar/sync/worker-runtime", async (original) => {
  const real = await original<typeof import("@/lib/google-calendar/sync/worker-runtime")>();
  const runtime = { claim: async () => { h.events.push("work"); return []; }, handle: async () => ({ code: "ok" as const }), record: async () => "done" };
  return { ...real, handleWorkerRoute: (req: Request, opts: object) => real.handleWorkerRoute(req, { runtime, ...opts }) };
});
vi.mock("@/lib/cron/reminder-heartbeat", async (original) => ({ ...(await original<object>()), recordReminderSchedulerHealthAlert: async () => undefined }));
vi.mock("@/lib/waitlist/retention-run", async (original) => ({ ...(await original<object>()), checkRetentionHealthForCron: async () => undefined }));

const root = path.resolve(__dirname, "../../../..");
beforeEach(() => {
  h.tracked = [];
  h.events = [];
  vi.stubEnv("CRON_SECRET", "right-secret");
});

describe.each(DAILY_JOBS.map((job) => job.key))("/api/cron/%s", (key) => {
  it("keeps a record under its own name", () => {
    const src = readFileSync(path.join(root, "app/api/cron", key, "route.ts"), "utf8");
    expect([...src.matchAll(/(?:withJobRun|trackJobRun)\("([^"]+)"/g)].map((m) => m[1])).toEqual([key]);
  });
  it("records nothing for a request without the secret", async () => {
    const { GET } = (await import(`../../../../app/api/cron/${key}/route.ts`)) as { GET: (req: Request) => Promise<Response> };
    const res = await GET(new Request(`https://hone.test/api/cron/${key}`, { headers: { authorization: "Bearer wrong" } }));
    expect(res.status).toBe(401);
    expect(h.tracked).toEqual([]);
  });
});

describe("/api/cron/calendar-sync", () => {
  const call = async (query = "") => {
    const { GET } = await import("@/app/api/cron/calendar-sync/route");
    return GET(new Request(`https://hone.test/api/cron/calendar-sync${query}`, { headers: { authorization: "Bearer right-secret" } }));
  };
  it("notes the start before the work, so a run that is cut off is not mistaken for one that never ran", async () => {
    expect((await call()).status).toBe(200);
    expect(h.events).toEqual(["start", "work", "finish"]);
  });
  it("records nothing for a request it refuses", async () => {
    expect((await call("?limit=1")).status).toBe(400);
    expect(h.events).toEqual([]);
  });
});
