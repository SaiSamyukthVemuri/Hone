import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { subscriptionCronJobs } from "../../scripts/billing/subscription-cron-jobs.mjs";

const sandbox = "https://hone-staging-kappa.vercel.app";

describe("subscription external scheduler", () => {
  it("generates disabled, authenticated jobs for both existing workers on the chosen host", () => {
    const [notices, changes] = subscriptionCronJobs(sandbox).map(({ job }) => job);
    expect(notices.url).toBe(`${sandbox}/api/cron/subscription-emails`);
    expect(notices.schedule.minutes).toEqual([0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55]);
    expect(changes.url).toBe(`${sandbox}/api/cron/subscription-changes`);
    expect(changes.schedule.minutes).toEqual(Array.from({ length: 60 }, (_, minute) => minute));
    for (const job of [notices, changes]) {
      expect(job).toMatchObject({ enabled: false, requestMethod: 0, saveResponses: false });
      expect(job.extendedData.headers.Authorization).toBe("Bearer <target CRON_SECRET>");
      expect(job.schedule).toMatchObject({ timezone: "UTC", hours: [-1], mdays: [-1], months: [-1], wdays: [-1] });
      const path = new URL(job.url).pathname;
      expect(readFileSync(`app${path}/route.ts`, "utf8")).toMatch(/if\s*\(!isAuthorizedCronRequest\((?:req|request)\)\) return new Response\(null, \{ status: 401 \}\)/);
    }
  });

  it.each(["http://hone.care", "https://hone.care/some-path", "https://u@hone.care", "https://hone.care/#fragment"])(
    "refuses an unsafe or non-origin URL %s", origin => {
      expect(() => subscriptionCronJobs(origin)).toThrow("verified HTTPS application origin");
    },
  );
});
