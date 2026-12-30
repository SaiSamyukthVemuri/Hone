import { PostgrestClient } from "@supabase/postgrest-js";
import JSZip from "jszip";
import { beforeEach, expect, it, vi } from "vitest";
import { exportStudioDataAction } from "@/app/(app)/settings/data/actions";
import { exportSpec } from "@/lib/export/resource-registry";

const tables = ["electrolysis_entries", "laser_entries"];
const audit = vi.hoisted(() => vi.fn(async () => ({ error: null })));
const requests = vi.fn<typeof fetch>();
vi.mock("@/lib/supabase/server", () => ({
  createClient: () => new PostgrestClient("https://studio.example.test", { fetch: requests }),
}));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({
    practitioner: { active: true, role: "owner", user_id: "owner" },
    studio: { id: "selected", name: "Synthetic" },
  }),
}));
vi.mock("@/lib/waitlist/followups-owner", () => ({
  exportDeclineAnswersPage: async () => ({ data: [], error: null }),
}));
vi.mock("@/lib/audit/governed-writes", () => ({
  recordStudioExportAudit: audit,
}));

const deletedAt = "2026-01-05T00:00:00Z";
const rows = Array.from({ length: 1002 }, (_, i) => ({
  id: String(i).padStart(4, "0"),
  session_id: "saved",
  created_at: "2026-01-01T00:00:00Z",
  deleted_at: i === 1001 ? deletedAt : null,
}));
rows[999].session_id = "deleted-parent";
rows[1000].session_id = "other-studio";

function respond(failTable?: string): typeof fetch {
  return async (input, init) => {
    const url = new URL(String(input));
    const table = url.pathname.slice(1);
    if (init?.method === "HEAD") {
      return new Response(null, { headers: { "content-range": table === "sessions" ? "*/1" : "*/0" } });
    }
    if (table === "sessions") return Response.json([{ id: "saved" }]);
    if (!tables.includes(table)) return Response.json([]);
    const offset = Number(url.searchParams.get("offset"));
    if (table === failTable && offset > 0) {
      return Response.json({ code: "42501", message: "private details" }, { status: 403 });
    }
    return Response.json(rows.slice(offset, offset + Number(url.searchParams.get("limit"))));
  };
}

beforeEach(() => {
  audit.mockClear();
  requests.mockReset();
});

it("scopes every page to the selected studio and keeps historical entries for exported sessions", async () => {
  requests.mockImplementation(respond());
  const result = await exportStudioDataAction();
  if (!result.ok) throw new Error(result.error);
  const zip = await JSZip.loadAsync(Buffer.from(result.base64, "base64"));
  const manifest = JSON.parse(await zip.files["manifest.json"].async("string"));
  for (const table of tables) {
    const pages = requests.mock.calls
      .map(([url]) => new URL(String(url)))
      .filter((url) => url.pathname === `/${table}`)
      .map((url) => url.searchParams);
    expect(pages.map((page) => page.get("offset"))).toEqual(["0", "999"]);
    const spec = exportSpec(table);
    for (const page of pages) {
      const { select, ...filters } = Object.fromEntries(page);
      expect(select.split(",").sort()).toEqual([...spec.includedColumns, "sessions!inner()"].sort());
      expect(filters).toEqual({
        "sessions.studio_id": "eq.selected",
        order: "created_at.desc,id.asc",
        limit: "1000",
        offset: expect.any(String),
      });
    }
    const csv = await zip.files[spec.file].async("string");
    const lines = csv.trimEnd().split(/\r?\n/).slice(1);
    expect(lines.map((line) => line.split(",")[0])).toEqual([
      ...rows.slice(0, 999).map((row) => row.id),
      "1001",
    ]);
    expect(lines.at(-1)).toContain(deletedAt);
    expect(manifest.files[spec.file]).toBe(1000);
  }
  expect(audit).toHaveBeenCalledWith(expect.objectContaining({
    expectedStudioId: "selected",
    rowCounts: expect.objectContaining({ electrolysis_entries: 1000, laser_entries: 1000 }),
  }));
});

it.each(tables)("withholds the ZIP and audit if a later %s page fails", async (table) => {
  requests.mockImplementation(respond(table));
  const result = await exportStudioDataAction();
  expect(result).toEqual({ ok: false, error: expect.stringContaining("Nothing was exported") });
  expect(audit).not.toHaveBeenCalled();
});
