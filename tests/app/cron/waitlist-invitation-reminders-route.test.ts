// HON-311 email 3: the reminder sweep route. It ships unscheduled and inert.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const h = vi.hoisted(() => ({ sweep: vi.fn() }));
vi.mock("@/lib/waitlist/client-notices", () => ({ runWaitlistInvitationReminderSweep: h.sweep }));
import { GET } from "@/app/api/cron/waitlist-invitation-reminders/route";

beforeEach(() => {
  vi.clearAllMocks();
  process.env.CRON_SECRET = "synthetic-secret";
  h.sweep.mockResolvedValue({ activated: false, considered: 0, outcomes: {} });
});
afterEach(() => { delete process.env.CRON_SECRET; });

describe("waitlist invitation reminder route", () => {
  it("refuses a request without the cron secret and runs nothing", async () => {
    expect((await GET(new Request("https://x.test/a"))).status).toBe(401);
    expect(h.sweep).not.toHaveBeenCalled();
  });

  it("returns counts only", async () => {
    const res = await GET(new Request("https://x.test/a", { headers: { authorization: "Bearer synthetic-secret" } }));
    expect(await res.json()).toEqual({ ok: true, activated: false, considered: 0, outcomes: {} });
  });

  it("is not scheduled: scheduling it is part of the activation decision", () => {
    const vercel = JSON.parse(readFileSync(join(process.cwd(), "vercel.json"), "utf8")) as { crons?: Array<{ path: string }> };
    expect((vercel.crons ?? []).map((c) => c.path)).not.toContain("/api/cron/waitlist-invitation-reminders");
  });
});
