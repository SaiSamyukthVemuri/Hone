import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const h = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock("@/lib/rebooking/reminder-run", async (orig) => ({
  ...(await orig<typeof import("@/lib/rebooking/reminder-run")>()),
  runRebookingReminders: h.run,
}));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({}) }));
import { GET } from "@/app/api/cron/rebooking-reminders/route";
import {
  REBOOKING_REMINDERS_ROUTE_MAX_DURATION_SECONDS,
  REBOOKING_REMINDERS_RUN_BUDGET_MS,
} from "@/lib/rebooking/reminder-run";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

beforeEach(() => {
  vi.clearAllMocks();
  process.env.CRON_SECRET = "synthetic-secret";
  h.run.mockResolvedValue({ ok: true, studios: 0, sent: 0, failed: 0, skipped: 0 });
});
afterEach(() => {
  delete process.env.CRON_SECRET;
});

describe("rebooking reminders cron route", () => {
  it("refuses a request without the cron secret and runs nothing", async () => {
    expect((await GET(new Request("https://x.test/a"))).status).toBe(401);
    expect((await GET(new Request("https://x.test/a", { headers: { authorization: "Bearer wrong" } }))).status).toBe(401);
    expect(h.run).not.toHaveBeenCalled();
  });
  it("returns counts only", async () => {
    const res = await GET(new Request("https://x.test/a", { headers: { authorization: "Bearer synthetic-secret" } }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, studios: 0, sent: 0, failed: 0, skipped: 0 });
  });
  it("declares a literal maxDuration the run budget fits inside", () => {
    expect(read("app/api/cron/rebooking-reminders/route.ts")).toContain(
      `export const maxDuration = ${REBOOKING_REMINDERS_ROUTE_MAX_DURATION_SECONDS};`,
    );
    expect(REBOOKING_REMINDERS_RUN_BUDGET_MS + 30_000).toBeLessThan(REBOOKING_REMINDERS_ROUTE_MAX_DURATION_SECONDS * 1000);
  });
  it("is scheduled once a day in vercel.json", () => {
    const crons = JSON.parse(read("vercel.json")).crons as Array<{ path: string; schedule: string }>;
    const mine = crons.filter((c) => c.path === "/api/cron/rebooking-reminders");
    expect(mine).toHaveLength(1);
    expect(mine[0].schedule).toMatch(/^\d+ \d+ \* \* \*$/);
  });
});
