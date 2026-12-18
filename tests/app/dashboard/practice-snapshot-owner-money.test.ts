import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { PracticeDashboardMetrics } from "@/lib/dashboard/practice-metrics";
vi.mock("@/components/pending-link", () => ({
  PendingLink: ({ children }: { children: unknown }) => children,
}));
const base: Omit<PracticeDashboardMetrics, "money"> = {
  period: "week",
  periodLabel: "this week",
  appointments: {
    total: 2, completed: 1, upcoming: 1, cancelled: 0, noShows: 0, lateCancellations: 0,
  },
  actions: {
    reviewedSessions: 0, incompleteRecords: 0, missingProbeLots: 0,
    aftercareNotMarked: 0, recordsMissingDetails: 0,
  } as PracticeDashboardMetrics["actions"],
  chartedWithin24h: { completedCount: 0, chartedWithin24hCount: 0 },
};
async function render(metrics: PracticeDashboardMetrics): Promise<string> {
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { PracticeSnapshot } = await import("@/app/(app)/dashboard/practice-snapshot");
  return renderToStaticMarkup(
    PracticeSnapshot({ metrics, periodHref: (p) => `/financials/snapshot?period=${p}` }) as never,
  );
}
describe("HON-44 practice snapshot money is owner-only", () => {
  it("renders no service value or payment figures without a money object", async () => {
    const html = await render({ ...base, money: null });
    expect(html).toContain("Appointments this week");
    expect(html).not.toMatch(/Service value|service value|Payments charged|Refunds|\$/);
  });
  it("the page requests money only for the owner", () => {
    const page = readFileSync("app/(app)/dashboard/page.tsx", "utf8");
    expect(page).toMatch(
      /(?<![!\w])isOwner\s*\?\s*(?:timed\("dashboard\.practice-metrics",\s*\(\)\s*=>\s*)?getPracticeDashboardMetrics\(\s*studio\.id,\s*studio\.timezone,\s*period,\s*\{\s*viewerIsOwner:\s*true,?\s*\}\s*\)\)?\s*:\s*Promise\.resolve\(null\)/,
    );
  });
});
