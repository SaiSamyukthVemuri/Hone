import { createClient } from "@supabase/supabase-js";
import { expect, it } from "vitest";
import { readCurrentIntake, type DirectorySupabase } from "@/lib/clients/directory-read";

const newer = "2030-01-01T10:00:00.123457+00:00";
const boundary = "2030-01-01T10:00:00.123456+00:00";
const older = "2030-01-01T10:00:00.123455+00:00";

function forms(n: number, created_at: string) {
  return Array.from({ length: n }, (_, i) => ({ client_id: `${created_at}-${i}`, created_at, status: "submitted" }));
}

function directory(page: (params: URLSearchParams, index: number) => Response) {
  const reads: URLSearchParams[] = [];
  const db = createClient("https://test.invalid", "fixture", {
    global: {
      fetch: async (input) => {
        const params = new URL(String(input)).searchParams;
        reads.push(params);
        return page(params, reads.length - 1);
      },
    },
  });
  return { db: db as unknown as DirectorySupabase, reads };
}

it("resumes within a timestamp tie, even after a newer form disappears and an unread form is reviewed", async () => {
  const rows = [...forms(998, newer), ...forms(1004, boundary), ...forms(1, older)];
  rows[998].status = "reviewed";
  rows[1002].client_id = rows[998].client_id;
  const { db, reads } = directory((params, index) => {
    if (index === 1) {
      rows[1001].status = "reviewed";
      rows.shift();
    }
    const through = params.get("created_at")?.slice(4);
    const start = Number(params.get("offset"));
    return Response.json(rows.filter((r) => !through || r.created_at <= through).slice(start, start + Number(params.get("limit"))));
  });
  const result = await readCurrentIntake(db, "s");
  expect(result?.size).toBe(2002);
  expect(result?.get(`${boundary}-0`)).toBe("reviewed");
  expect(result?.get(`${boundary}-3`)).toBe("reviewed");
  expect(result?.get(`${older}-0`)).toBe("submitted");
  expect(reads.map((p) => [p.get("created_at"), p.get("offset")])).toEqual([
    [null, "0"], [`lte.${boundary}`, "2"], [`lte.${boundary}`, "1002"],
  ]);
  for (const params of reads) {
    expect(Object.fromEntries(params)).toMatchObject({
      select: "client_id,status,created_at", studio_id: "eq.s", deleted_at: "is.null",
      order: "created_at.desc,id.desc", limit: "1000",
    });
  }
});

it("resets the tie offset with the next timestamp and discards a partial result on failure", async () => {
  const { db, reads } = directory((_, i) => {
    if (i === 0) return Response.json(forms(1000, newer));
    if (i === 1) return Response.json([...forms(999, boundary), ...forms(1, older)]);
    return Response.json({ code: "42501" }, { status: 403 });
  });
  expect(await readCurrentIntake(db, "s")).toBeNull();
  expect(reads[2].get("created_at")).toBe(`lte.${older}`);
  expect(reads[2].get("offset")).toBe("1");
});

it("keeps the page-scoped read on the same three columns and client IDs", async () => {
  const { db, reads } = directory((_, i) => Response.json(i === 0 ? forms(1000, newer) : []));
  await readCurrentIntake(db, "s", ["a", "b"]);
  expect(Object.fromEntries(reads[1])).toEqual({
    select: "client_id,status,created_at", studio_id: "eq.s", deleted_at: "is.null", client_id: "in.(a,b)",
    order: "created_at.desc,id.desc", offset: "1000", limit: "1000",
  });
});

it.each([999, 1000])("returns a map only if page 50 is short (%i rows)", async (last) => {
  const full = forms(1000, "2030-01-01T10:00:00.000Z");
  const { db, reads } = directory((_, i) => Response.json(i === 49 ? full.slice(0, last) : full));
  const result = await readCurrentIntake(db, "s");
  expect(reads).toHaveLength(50);
  expect(reads[49].get("offset")).toBe("49000");
  if (last === 1000) expect(result).toBeNull();
  else expect(result?.size).toBe(1000);
});
