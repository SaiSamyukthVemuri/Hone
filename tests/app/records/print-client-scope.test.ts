import { createClient } from "@supabase/supabase-js";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import RecordKeepingPrintPage from "@/app/(app)/records/print/page";

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => supabase }));
vi.mock("@/lib/supabase/queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/supabase/queries")>()),
  requirePractitionerWithStudio: async () => ({
    practitioner: { role: "owner" },
    studio: { id: "studio-1", name: "Studio", timezone: "UTC" },
  }),
}));
vi.mock("@/app/(app)/records/refresh-retry-button", () => ({ RefreshRetryButton: () => "Try again" }));

const client = { id: "0b9f3c64-1111-4222-8333-444455556666", name: "Alex Gray" };
const fetchRows = vi.fn<typeof fetch>();
const supabase = createClient("https://fixture.invalid", "fixture", {
  global: { fetch: fetchRows },
  auth: { persistSession: false, autoRefreshToken: false },
});

async function print(
  clientId?: string,
  section = "procedures",
  result = Response.json([client], { headers: { "content-range": "0-0/1" } }),
) {
  const reads: { query: Record<string, string>; prefer: string | null }[] = [];
  fetchRows.mockImplementation(async (url, init) => {
    const { pathname, searchParams } = new URL(String(url));
    if (!pathname.endsWith("/clients")) return Response.json([]);
    reads.push({ query: Object.fromEntries(searchParams), prefer: new Headers(init?.headers).get("prefer") });
    return result;
  });
  const page = await RecordKeepingPrintPage({ searchParams: Promise.resolve({ section, clientId }) });
  return { html: renderToStaticMarkup(page), reads };
}

describe("procedure print scope", () => {
  it("requests only the selected active client's name and ID even with no matching sessions", async () => {
    const { html, reads } = await print(client.id);
    expect(html).toContain("Filtered: client Alex Gray");
    expect(html).toContain("No recorded sessions match this filter.");
    expect(reads).toEqual([{
      query: { select: "id,name", studio_id: "eq.studio-1", id: `eq.${client.id}`, archived_at: "is.null" },
      prefer: null,
    }]);
  });

  it("keeps the not-found heading for an absent row or a differently cased UUID", async () => {
    const absent = await print(client.id, "procedures", Response.json([]));
    const uppercase = await print(client.id.toUpperCase());
    for (const { html } of [absent, uppercase]) {
      expect(html).toContain("Filtered: client (not found in this studio)");
      expect(html).not.toContain(client.name);
    }
  });

  it("skips the lookup without a valid client filter or outside procedures", async () => {
    expect((await print()).reads).toEqual([]);
    expect((await print("invalid")).reads).toEqual([]);
    expect((await print(client.id, "sterile")).reads).toEqual([]);
  });

  it("withholds the entire printout when the client read fails", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const { html } = await print(client.id, "procedures", Response.json({ code: "57014" }, { status: 400 }));
      expect(html).toContain("No log was generated.");
      expect(html).not.toContain("Print / Save PDF");
      expect(html).not.toContain("not found in this studio");
    } finally {
      log.mockRestore();
    }
  });
});
