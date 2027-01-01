import { createClient } from "@supabase/supabase-js";
import { expect, it, vi } from "vitest";
import { getClinicalNoteHistory } from "@/lib/clinical-notes/queries";
import { buildClinicalNoteSections } from "@/lib/clinical-notes/section-data";

const serverClient = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/server", () => ({ createClient: serverClient }));

function trackReads(page: () => Response) {
  const reads: URL[] = [];
  serverClient.mockResolvedValue(createClient("https://notes.invalid", "fixture", {
    global: {
      fetch: async input => {
        const url = new URL(String(input));
        reads.push(url);
        if (url.pathname.endsWith("/practitioners")) {
          return Response.json([{ id: "author", display_name: "Original author" }]);
        }
        if (url.searchParams.get("select") === "supersedes_note_id") {
          return Response.json([{ supersedes_note_id: "original" }]);
        }
        return page();
      },
    },
  }));
  return reads;
}

it("reads only the two scoped pages when both note sections are empty", async () => {
  const reads = trackReads(() => Response.json([]));
  expect(await buildClinicalNoteSections("client")).toMatchObject([
    { kind: "consultation", notes: [], total: 0 },
    { kind: "skin_hair_analysis", notes: [], total: 0 },
  ]);
  expect(reads.map(url => url.searchParams.get("kind")).sort()).toEqual([
    "eq.consultation", "eq.skin_hair_analysis",
  ]);
  for (const url of reads) {
    expect(url.searchParams.get("client_id")).toBe("eq.client");
    expect(url.searchParams.get("limit")).toBe("25");
  }
});

it("keeps the exact total without fetching revisions past the last note", async () => {
  const reads = trackReads(() => Response.json([], { headers: { "Content-Range": "*/2" } }));
  const result = await getClinicalNoteHistory("client", "consultation", { offset: 2 });
  expect(result).toEqual({ notes: [], total: 2 });
  expect(reads).toHaveLength(1);
  expect(reads[0].searchParams.get("offset")).toBe("2");
});

it("resolves the original author and a correction outside the visible page", async () => {
  const original = { id: "original", practitioner_id: "author", supersedes_note_id: null };
  const reads = trackReads(() => Response.json([original], { headers: { "Content-Range": "1-1/2" } }));
  const result = await getClinicalNoteHistory("client", "consultation", { offset: 1, limit: 1 });
  expect(result).toEqual({
    notes: [{ ...original, author_name: "Original author", is_superseded: true }],
    total: 2,
  });
  expect(reads).toHaveLength(3);
  const links = reads.find(url => url.searchParams.get("select") === "supersedes_note_id");
  expect(links?.searchParams.get("client_id")).toBe("eq.client");
  expect(links?.searchParams.get("kind")).toBe("eq.consultation");
  expect(links?.searchParams.has("offset")).toBe(false);
});

it("keeps the existing revision lookup when a failed page returns null data", async () => {
  const reads = trackReads(() => Response.json({ code: "42501" }, { status: 403 }));
  expect(await getClinicalNoteHistory("client", "consultation")).toEqual({ notes: [], total: 0 });
  expect(reads).toHaveLength(2);
  expect(reads[1].searchParams.get("select")).toBe("supersedes_note_id");
});
