// @vitest-environment jsdom
import { PostgrestClient } from "@supabase/postgrest-js";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import DataSettingsPage from "@/app/(app)/settings/data/page";
import { RESOURCES_BY_DIVERGENT_MIGRATION } from "@/lib/export/resource-inventory";

const inventoryProbes: string[] = Object.values(RESOURCES_BY_DIVERGENT_MIGRATION).map(([table]) => table);
const { client, identity } = vi.hoisted(() => ({ client: vi.fn(), identity: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: client }));
vi.mock("@/lib/supabase/queries", () => ({ requirePractitionerWithStudio: identity }));
vi.mock("@/app/(app)/settings/data/actions", () => ({ exportStudioDataAction: vi.fn() }));

function fixture(studio: string, failure?: { table: string; response: Response | Error }) {
  identity.mockResolvedValue({ practitioner: { role: "owner" }, studio: { id: studio, name: "Example" } });
  const reads: Request[] = [];
  const counts: Record<string, Record<string, number>> = {
    clients: { a: 2, b: 1 },
    sessions: { a: 3, b: 1 },
    electrolysis_entries: { a: 1200, b: 0 },
    laser_entries: { a: 4, b: 1 },
  };
  client.mockResolvedValue(new PostgrestClient("https://fixture.test/rest/v1", {
    retry: false,
    fetch: async (input, init) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      const table = url.pathname.split("/").at(-1)!;
      if (!inventoryProbes.includes(table)) reads.push(request);
      if (failure?.table === table) {
        if (failure.response instanceof Error) throw failure.response;
        return failure.response;
      }
      if (inventoryProbes.includes(table)) return new Response("[]", { headers: { "content-type": "application/json" } });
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

async function renderOwnerPage() {
  const page = document.createElement("div");
  page.innerHTML = renderToStaticMarkup(await DataSettingsPage());
  const buttons = Array.from(page.querySelectorAll("button:enabled"));
  expect(buttons.some(button => button.textContent === "Export data")).toBe(true);
  expect(page.querySelector('a[href="/settings/import"]')?.textContent).toBe("How importing works");
  return page;
}

describe("the list of records the export leaves out", () => {
  it("names only the record types this database has", async () => {
    fixture("a", {
      table: "client_id_photos",
      response: Response.json({ code: "PGRST205", message: "Could not find the table 'public.client_id_photos' in the schema cache" }, { status: 404 }),
    });
    const page = await renderOwnerPage();
    const listed = Array.from(page.querySelectorAll("details li > span:first-child")).map((e) => e.textContent);
    expect(listed).toContain("permission_audit");
    expect(listed.filter((r) => (RESOURCES_BY_DIVERGENT_MIGRATION["0375"] as readonly string[]).includes(r ?? ""))).toEqual([]);
  });
  it("says the list could not be loaded, and still shows the counts, when that is unknown", async () => {
    fixture("a", { table: "client_id_photos", response: Response.json({ code: "57014", message: "timeout" }, { status: 500 }) });
    const page = await renderOwnerPage();
    expect(page.querySelector('[role="alert"]')?.textContent).toBe("We couldn’t load the list of records this export leaves out.");
    expect(page.textContent).toContain("2 clients");
    expect(page.textContent).not.toContain("Not included yet");
  });
});

describe("Your data counts", () => {
  it.each([
    ["a", `2 clients, 3 sessions, and ${(1204).toLocaleString()} entries`],
    ["b", "1 client, 1 session, and 1 entry"],
  ])("counts only studio %s for an owner with two memberships", async (studio, totals) => {
    const reads = fixture(studio);
    const page = await renderOwnerPage();
    expect(page.textContent).toContain(`Example has ${totals} in Hone.`);
    expect(page.querySelector('[role="alert"]')).toBeNull();
    expect(page.textContent).not.toContain("Retry counts");
    expect(reads).toHaveLength(4);
    for (const request of reads) {
      expect(request.method).toBe("HEAD");
      expect(request.headers.get("prefer")).toContain("count=exact");
      expect(request.url).not.toContain("deleted_at");
    }
  });

  it.each([
    ["electrolysis_entries", new Response("PGRST200 private detail", { status: 400 })],
    ["laser_entries", new Response(null, { status: 300 })],
    ["laser_entries", new Response(null, { status: 404 })],
    ["laser_entries", new TypeError("private detail")],
    ["sessions", new Response(null)],
    ["clients", new Response(null, { headers: { "Content-Range": "*/*" } })],
    ["clients", new Response(null, { headers: { "Content-Range": "*/-1" } })],
  ] as const)("keeps owner controls and offers a retry when %s cannot be counted", async (table, response) => {
    fixture("a", { table, response });
    const page = await renderOwnerPage();
    expect(page.querySelector('[role="alert"]')?.textContent).toContain("record counts for Example");
    expect(page.textContent).not.toMatch(/Example has|NaN|PGRST200|private detail/);
    expect(page.querySelector("form")).toBeNull();
    const retry = page.querySelector('a[href="/settings/data"]');
    expect(retry?.getAttribute("target")).toBeNull();
    expect(retry?.getAttribute("aria-disabled")).toBeNull();
    expect(retry?.textContent).toBe("Retry counts");
  });

  it("checks ownership again before loading counts or rendering any owner control", async () => {
    const reads = fixture("a");
    identity.mockResolvedValueOnce({ practitioner: { role: "practitioner" }, studio: { id: "a" } });
    const html = renderToStaticMarkup(await DataSettingsPage());
    expect(html).toContain("Only studio owners");
    expect(html).not.toMatch(/Export data|How importing works|Retry counts/);
    expect(reads).toHaveLength(0);
  });

  it("propagates an identity refusal before counting", async () => {
    const reads = fixture("a");
    identity.mockRejectedValueOnce(new Error("Studio switched"));
    await expect(DataSettingsPage()).rejects.toThrow("Studio switched");
    expect(reads).toHaveLength(0);
  });
});
