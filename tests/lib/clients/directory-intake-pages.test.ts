import { createClient } from "@supabase/supabase-js";
import { expect, it } from "vitest";
import { readCurrentIntake, type DirectorySupabase } from "@/lib/clients/directory-read";

const newer = "2030-01-01T10:00:00.123457+00:00";
const boundary = "2030-01-01T10:00:00.123456+00:00";
const older = "2030-01-01T10:00:00.123455+00:00";

function forms(n: number, created_at: string) {
  return Array.from({ length: n }, (_, i) => ({ client_id: `${created_at}-${i}`, created_at, status: "submitted" }));
}

function counted(rows: unknown[], start: number, total: number) {
  const range = rows.length ? `${start}-${start + rows.length - 1}` : "*";
  return Response.json(rows, { headers: { "Content-Range": `${range}/${total}` } });
}

function pageOf(rows: { created_at: string }[], params: URLSearchParams) {
  const through = params.get("created_at")?.slice(4);
  const start = Number(params.get("offset"));
  const scoped = rows.filter((r) => !through || r.created_at <= through);
  return counted(scoped.slice(start, start + Number(params.get("limit"))), start, scoped.length);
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
    return pageOf(rows, params);
  });
  const result = await readCurrentIntake(db, "s");
  expect(result?.size).toBe(2002);
  expect(result?.get(`${boundary}-0`)).toBe("reviewed");
  expect(result?.get(`${boundary}-3`)).toBe("reviewed");
  expect(result?.get(`${older}-0`)).toBe("submitted");
  expect(reads.map((p) => [p.get("created_at"), p.get("offset")])).toEqual([
    [null, "0"], [`lte.${boundary}`, "1"], [`lte.${boundary}`, "1000"],
  ]);
  for (const params of reads) {
    expect(Object.fromEntries(params)).toMatchObject({
      select: "client_id,status,created_at", studio_id: "eq.s", deleted_at: "is.null",
      order: "created_at.desc,id.desc", limit: "1000",
    });
  }
});

it.each([1, 4])("keeps the next submission after a boundary deletion and newer insert (%i forms at the boundary)", async (tied) => {
  const rows = [...forms(1000 - tied, newer), ...forms(tied, boundary)];
  rows[999].status = "in_progress";
  rows.push(
    { client_id: "target", status: "submitted", created_at: tied === 1 ? older : boundary },
    { client_id: "target", status: "reviewed", created_at: "2030-01-01T09:00:00Z" },
  );
  const { db, reads } = directory((params, index) => {
    if (index === 1) {
      rows.splice(999, 1);
      rows.unshift({ client_id: "arrival", status: "in_progress", created_at: newer });
    }
    return pageOf(rows, params);
  });
  const result = await readCurrentIntake(db, "s");
  expect(result?.get("target")).toBe("submitted");
  expect(reads).toHaveLength(2);
});

it("resets the tie offset with the next timestamp and discards a partial result on failure", async () => {
  const { db, reads } = directory((_, i) => {
    if (i === 0) return counted(forms(1000, newer), 0, 2001);
    if (i === 1) return counted([...forms(999, boundary), ...forms(1, older)], 999, 2001);
    return Response.json({ code: "42501" }, { status: 403 });
  });
  expect(await readCurrentIntake(db, "s")).toBeNull();
  expect(reads[2].get("created_at")).toBe(`lte.${older}`);
  expect(reads[2].get("offset")).toBe("0");
});

it("keeps the page-scoped read on the same three columns and client IDs", async () => {
  const { db, reads } = directory((_, i) => i === 0 ? counted(forms(1000, newer), 0, 1000) : counted([], 999, 999));
  await readCurrentIntake(db, "s", ["a", "b"]);
  expect(Object.fromEntries(reads[1])).toEqual({
    select: "client_id,status,created_at", studio_id: "eq.s", deleted_at: "is.null", client_id: "in.(a,b)",
    order: "created_at.desc,id.desc", created_at: `lte.${newer}`, offset: "999", limit: "1000",
  });
});

it.each([49_950, 49_951, 49_999, 50_000, 50_001])("preserves the visible client cutoff with %i forms", async (count) => {
  const full = Array.from({ length: 1000 }, () => ({ client_id: "a", status: "submitted", created_at: boundary }));
  const { db, reads } = directory((params) => {
    const start = Number(params.get("offset"));
    return counted(full.slice(0, Math.min(Number(params.get("limit")), count - start)), start, count);
  });
  const result = await readCurrentIntake(db, "s", ["a"]);
  if (count < 50_000) expect(result?.get("a")).toBe("submitted");
  else expect(result).toBeNull();
  expect(reads).toHaveLength(count <= 49_950 ? 50 : 51);
  expect(reads.every((p) => p.get("client_id") === "in.(a)")).toBe(true);
  if (count > 49_950) {
    expect(reads[50].get("offset")).toBe("49950");
    expect(reads[50].get("limit")).toBe("50");
  }
});

it.each([49_950, 49_951, 49_999, 50_000, 50_001])("preserves the studio cutoff with %i forms at one timestamp", async (count) => {
  const rows = forms(count, boundary);
  const { db, reads } = directory((params) => {
    const start = Number(params.get("offset"));
    return counted(rows.slice(start, start + Number(params.get("limit"))), start, count);
  });
  const result = await readCurrentIntake(db, "s");
  if (count < 50_000) expect(result?.size).toBe(count);
  else expect(result).toBeNull();
  expect(reads).toHaveLength(count <= 49_950 ? 50 : 51);
  if (count > 49_950) {
    expect(reads[50].get("offset")).toBe("49950");
    expect(reads[50].get("limit")).toBe("50");
  }
});

it("discards the entire map if the final overlap request fails", async () => {
  const full = forms(1000, boundary);
  const { db, reads } = directory((params, i) => i === 50
    ? Response.json({ code: "42501" }, { status: 403 })
    : counted(full, Number(params.get("offset")), 50_000));
  expect(await readCurrentIntake(db, "s")).toBeNull();
  expect(reads).toHaveLength(51);
});

it.each([1, 4])("rewinds again when the second boundary disappears (%i tied)", async (tied) => {
  const rows = [...forms(1999 - tied, newer), ...forms(tied, boundary)];
  rows[1998].status = "in_progress";
  rows.push(
    { client_id: "target", status: "submitted", created_at: tied === 1 ? older : boundary },
    { client_id: "target", status: "reviewed", created_at: "2030-01-01T09:00:00Z" },
  );
  const { db, reads } = directory((params, index) => {
    if (index === 2) {
      rows.splice(1998, 1);
      rows.unshift({ client_id: "arrival", status: "in_progress", created_at: newer });
    }
    return pageOf(rows, params);
  });
  const result = await readCurrentIntake(db, "s");
  expect(result?.get("target")).toBe("submitted");
  expect(reads).toHaveLength(3);
  expect(reads[2].get("offset")).toBe(String(tied - 1));
});

it.each([1, 4])("does not skip a visible client's new submission when a page-scoped boundary disappears (%i tied)", async (tied) => {
  const rows = Array.from({ length: 1000 }, (_, i) => ({
    client_id: "frequent",
    status: "reviewed",
    created_at: i < 1000 - tied ? newer : boundary,
  }));
  rows.push(
    { client_id: "target", status: "submitted", created_at: tied === 1 ? older : boundary },
    { client_id: "target", status: "reviewed", created_at: "2030-01-01T09:00:00Z" },
  );
  const { db, reads } = directory((params, index) => {
    if (index === 1) rows.splice(999, 1);
    return pageOf(rows, params);
  });
  const result = await readCurrentIntake(db, "s", ["frequent", "target"]);
  expect(result?.get("target")).toBe("submitted");
  expect(result?.get("frequent")).toBe("reviewed");
  expect(reads).toHaveLength(2);
  for (const params of reads) expect(params.get("client_id")).toBe("in.(frequent,target)");
});

it.each([
  { scope: "studio", tied: false, count: 49_999 },
  { scope: "studio", tied: false, count: 50_000 },
  { scope: "studio", tied: true, count: 50_000 },
  { scope: "visible", tied: true, count: 49_999 },
  { scope: "visible", tied: true, count: 50_000 },
  { scope: "visible", tied: false, count: 50_000 },
])("keeps the $scope cutoff after a boundary replacement at $count forms, tied=$tied", async ({ scope, tied, count }) => {
  const rows = Array.from({ length: count }, (_, i) => ({
    client_id: "a",
    created_at: tied || i < 1000 ? boundary : older,
    status: "reviewed",
  }));
  rows[count - 1] = { client_id: "tail", created_at: tied ? boundary : older, status: "submitted" };
  const { db, reads } = directory((params, index) => {
    if (index === 1) {
      rows.splice(999, 1);
      rows.unshift({ client_id: "a", created_at: newer, status: "submitted" });
    }
    return pageOf(rows, params);
  });
  const result = await readCurrentIntake(db, "s", scope === "visible" ? ["a", "tail"] : undefined);
  expect(reads).toHaveLength(51);
  expect(reads.every((p) => p.get("client_id") === (scope === "visible" ? "in.(a,tail)" : null))).toBe(true);
  expect(reads[50].has("created_at")).toBe(false);
  expect(reads[50].get("offset")).toBe("49950");
  expect(reads[50].get("limit")).toBe("50");
  if (count < 50_000) expect(result?.get("tail")).toBe("submitted");
  else expect(result).toBeNull();
});

it.each([
  { total: 1_002, scope: "studio" },
  { total: 1_002, scope: "visible" },
  { total: 49_999, scope: "studio" },
  { total: 49_999, scope: "visible" },
])("rejects a stale reviewed result after two tied deletions at $total forms ($scope)", async ({ total, scope }) => {
  const submitted = { client_id: "a", status: "submitted", created_at: boundary };
  const rows: (typeof submitted)[] = [
    ...Array(1_000).fill(submitted),
    { ...submitted, client_id: "target" },
    { client_id: "target", status: "reviewed", created_at: older },
    ...Array(total - 1_002).fill({ ...submitted, created_at: "2030-01-01T09:00:00Z" }),
  ];
  const { db, reads } = directory((params, index) => {
    if (index === 1) {
      // The unfiltered count stays constant, but the next offset skips the untouched submission.
      rows.splice(998, 2);
      rows.unshift({ ...submitted, created_at: newer }, { ...submitted, created_at: newer });
    }
    return pageOf(rows, params);
  });
  const result = await readCurrentIntake(db, "s", scope === "visible" ? ["a", "target"] : undefined);
  expect(reads[1].get("created_at")).toBe(`lte.${boundary}`);
  expect(reads[1].get("offset")).toBe("999");
  expect(result).toBeNull();
});
