import { PostgrestClient } from "@supabase/postgrest-js";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import DataSettingsPage from "@/app/(app)/settings/data/page";

const { client, identity } = vi.hoisted(() => ({ client: vi.fn(), identity: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: client }));
vi.mock("@/lib/supabase/queries", () => ({ requirePractitionerWithStudio: identity }));
vi.mock("@/app/(app)/settings/data/ExportButton", () => ({ ExportButton: () => null }));

function fixture(studio: string, failure?: { table: string; response: Response }) {
  identity.mockResolvedValue({ practitioner: { role: "owner" }, studio: { id: studio, name: "Example" } });
  const reads: Request[] = [];
  const counts: Record<string, Record<string, number>> = {
    clients: { a: 2, b: 1 },
    sessions: { a: 3, b: 1 },
    electrolysis_entries: { a: 1200, b: 0 },
    laser_entries: { a: 4, b: 1 },
  };
  client.mockResolvedValue(new PostgrestClient("https://fixture.test/rest/v1", {
    fetch: async (input, init) => {
      const request = new Request(input, init);
      reads.push(request);
      const url = new URL(request.url);
      const table = url.pathname.split("/").at(-1)!;
      if (failure?.table === table) return failure.response;
      const query = url.searchParams;
      const entry = table.endsWith("_entries");
      const filter = query.get(entry ? "sessions.studio_id" : "studio_id");
      const scoped = !entry || query.get("select")?.includes("sessions!inner(");
      const count = scoped && filter?.startsWith("eq.")
        ? counts[table][filter.slice(3)]
        : counts[table].a + counts[table].b;
      const returned = Math.min(count, Number(query.get("limit") ?? 1000));
      const range = returned ? `0-${returned - 1}` : "*";
      return new Response(null, {
        status: returned < count ? 206 : 200,
        headers: { "Content-Range": `${range}/${count}` },
      });
    },
  }));
  return reads;
}

describe("Your data counts", () => {
  it.each([
    ["a", `2 clients, 3 sessions, and ${(1204).toLocaleString()} entries`],
    ["b", "1 client, 1 session, and 1 entry"],
  ])("counts only studio %s for an owner with two memberships", async (studio, totals) => {
    const reads = fixture(studio);
    expect(renderToStaticMarkup(await DataSettingsPage())).toContain(`Example has ${totals} in Hone.`);
    expect(reads).toHaveLength(4);
    for (const request of reads) {
      expect(request.method).toBe("HEAD");
      expect(request.headers.get("prefer")).toContain("count=exact");
      expect(request.url).not.toContain("deleted_at");
    }
  });

  it.each([
    ["electrolysis_entries", new Response(null, { status: 400 })],
    ["laser_entries", new Response(null, { status: 300 })],
    ["laser_entries", new Response(null, { status: 404 })],
    ["sessions", new Response(null)],
    ["clients", new Response(null, { headers: { "Content-Range": "*/*" } })],
  ] as const)("refuses an incomplete total when %s cannot be counted", async (table, response) => {
    fixture("a", { table, response });
    await expect(DataSettingsPage()).rejects.toThrow("Failed to load studio counts");
  });
});
