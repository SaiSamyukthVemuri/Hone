import { setImmediate } from "node:timers/promises";
import { createClient } from "@supabase/supabase-js";
import { unstable_rethrow } from "next/navigation";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import RecordsPage from "@/app/(app)/records/page";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => supabase }));
vi.mock("@/lib/supabase/queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/supabase/queries")>()),
  requirePractitionerWithStudio: vi.fn(async () => ({
    practitioner: { id: "me", role: "practitioner" },
    studio: { id: "studio", timezone: "UTC" },
  })),
}));
vi.mock("next/navigation", async (orig) => {
  const navigation = await orig<typeof import("next/navigation")>();
  return { ...navigation, useRouter: () => ({}), unstable_rethrow: vi.fn(navigation.unstable_rethrow) };
});

const batches = "record_keeping_disinfectants";
const audit = "record_keeping_audit_events";
const olderId = "40000001-9000-4000-8000-000000000001";
const batch = { id: "latest", disinfectant_name: "New batch", date_prepared: "2026-12-01", operator_practitioner_id: "other" };
const staff = [
  { id: "me", display_name: "  Alex  " },
  { id: "other", display_name: " ", email: "other@example.test" },
];
const requests: string[] = [];
const failures = new Set<string>();
const supabase = createClient("https://fixture.invalid", "fixture", {
  auth: { persistSession: false, autoRefreshToken: false },
  global: {
    fetch: async (url) => {
      const { pathname, searchParams } = new URL(String(url));
      const table = pathname.split("/").at(-1)!;
      const focus = table === batches && searchParams.has("id");
      requests.push(focus ? "focus" : table);
      if (table === "practitioners") {
        await setImmediate();
        requests.push("staff reply");
      }
      if (failures.has(table)) return Response.json({ code: "57014" }, { status: 400 });
      if (table === "practitioners") return Response.json(staff);
      if (focus) return Response.json([{ ...batch, id: olderId, disinfectant_name: "Older batch" }]);
      return Response.json(table === batches ? [batch] : []);
    },
  },
});

async function render(params: { record?: string; view?: string; stock?: string } = {}) {
  const searchParams = Promise.resolve({ section: "disinfectants", ...params });
  return renderToStaticMarkup(await RecordsPage({ searchParams }));
}

beforeEach(() => {
  requests.length = 0;
  failures.clear();
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); });

describe("disinfectant log reads", () => {
  it("requests batches while staff are pending, then loads the focused batch and history", async () => {
    const html = await render({ record: olderId, stock: "discarded" });
    expect(requests.slice(0, 2)).toEqual(expect.arrayContaining(["practitioners", batches]));
    expect(requests.slice(2)).toEqual(["staff reply", "focus", audit]);
    expect(html).toContain("Older batch");
    expect(html).toContain("New batch");
    expect(html).toContain('<details open=""');
    expect(html).toContain('value="other" selected="">other@example.test');
  });

  it("on Add, reads staff and open batches together, without focus or history, and selects the current practitioner", async () => {
    const html = await render({ view: "add", record: olderId });
    expect(requests.slice(0, 2)).toEqual(expect.arrayContaining(["practitioners", batches]));
    expect(requests.slice(2)).toEqual(["staff reply"]);
    expect(html).toContain('value="me" selected="">Alex (you)');
  });

  it("never starts either read when access is denied", async () => {
    vi.mocked(requirePractitionerWithStudio).mockRejectedValueOnce(new Error("denied"));
    await expect(render()).rejects.toThrow("denied");
    expect(requests).toEqual([]);
  });

  it.each([
    [[batches], "Failed to load disinfectant records"],
    [["practitioners"], "Failed to load practitioners: 57014"],
    [[batches, "practitioners"], "Failed to load practitioners: 57014"],
  ] as const)("recovers once without focus or history when %j fails", async (tables, message) => {
    for (const table of tables) failures.add(table);
    const html = await render({ record: olderId });
    expect(requests.slice(0, 2)).toEqual(expect.arrayContaining(["practitioners", batches]));
    expect(requests.slice(2)).toEqual(["staff reply"]);
    expect(unstable_rethrow).toHaveBeenCalledExactlyOnceWith(new Error(message));
    expect(html).toContain("Try again");
    expect(html).not.toContain("New batch");
  });
});
