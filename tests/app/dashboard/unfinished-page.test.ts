import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import UnfinishedVisitsPage from "@/app/(app)/dashboard/unfinished/page";
import type { UnfinishedPage } from "@/lib/dashboard/unfinished-visits";

const reads = vi.hoisted(() => ({
  identity: vi.fn(async () => ({
    studio: { id: "studio", timezone: "UTC" },
    practitioner: { id: "viewer", role: "practitioner" },
  })),
  list: vi.fn<() => Promise<UnfinishedPage>>(),
  team: vi.fn(async () => true),
}));

vi.mock("@/lib/supabase/queries", () => ({ requirePractitionerWithStudio: reads.identity }));
vi.mock("@/lib/dashboard/unfinished-visits", async (original) => ({
  ...await original<typeof import("@/lib/dashboard/unfinished-visits")>(),
  loadUnfinishedPage: reads.list,
}));
vi.mock("@/app/(app)/dashboard/has-multiple-active-practitioners", () => ({
  hasMultipleActivePractitioners: reads.team,
}));

const openPage = () => UnfinishedVisitsPage({ searchParams: Promise.resolve({ page: "2" }) });

beforeEach(() => {
  vi.clearAllMocks();
});

it("starts neither unfinished page read if access is refused", async () => {
  reads.identity.mockRejectedValueOnce(new Error("no access"));
  await expect(openPage()).rejects.toThrow("no access");
  expect(reads.list).not.toHaveBeenCalled();
  expect(reads.team).not.toHaveBeenCalled();
});

it("checks the team while the scoped page is pending and handles both failures", async () => {
  const list = Promise.withResolvers<UnfinishedPage>();
  reads.list.mockReturnValueOnce(list.promise);
  reads.team.mockRejectedValueOnce(new Error("team unavailable"));
  const page = openPage();
  try {
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(reads.list).toHaveBeenCalledWith("studio", expect.any(String), 2, "viewer");
    expect(reads.team).toHaveBeenCalledWith("studio");
  } finally {
    list.reject(new Error("list unavailable"));
    await page;
  }
  const html = renderToStaticMarkup(await page);
  expect(html).toContain("unfinished-list-unavailable");
  expect(html).not.toContain("roster-scope");
});

it("keeps the scope switch when starting the list throws", async () => {
  reads.list.mockImplementationOnce(() => { throw new Error("list unavailable"); });
  const html = renderToStaticMarkup(await openPage());
  expect(html).toContain("unfinished-list-unavailable");
  expect(html).toContain("roster-scope");
});
