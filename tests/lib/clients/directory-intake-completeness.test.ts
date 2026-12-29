import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { readCurrentIntake, type DirectorySupabase } from "@/lib/clients/directory-read";

const stamp = "2030-01-01T10:00:00.123456+00:00";
const newer = "2030-01-01T10:00:00.123457+00:00";
const row = { client_id: "a", status: "reviewed", created_at: stamp };
const last = { ...row, client_id: "tail", status: "submitted" };

type Cut = { at: number; ceiling?: number; omit?: boolean; countOffset?: number; invalid?: boolean };

async function trial(scope: "studio" | "visible", n: number, cut?: Cut, replace = true) {
  const rows = [...Array<typeof row>(n - 1).fill(row), last];
  const reads: { start: number; limit: number; exact: boolean }[] = [];
  const db = createClient("https://test.invalid", "fixture", {
    global: {
      fetch: async (input, init) => {
        const url = new URL(String(input));
        const p = url.searchParams;
        expect(url.pathname).toBe("/rest/v1/client_intake_forms");
        expect(p.get("studio_id")).toBe("eq.s");
        expect(p.get("deleted_at")).toBe("is.null");
        expect(p.get("client_id")).toBe(scope === "studio" ? null : "in.(a,tail)");
        expect(p.get("select")).toBe("client_id,status,created_at");
        expect(p.get("order")).toBe("created_at.desc,id.desc");
        const start = Number(p.get("offset"));
        const limit = Number(p.get("limit"));
        const exact = new Headers(init?.headers).get("prefer")?.includes("count=exact") ?? false;
        reads.push({ start, limit, exact });
        if (replace && reads.length === 2) {
          rows.splice(999, 1);
          rows.unshift({ ...row, created_at: newer });
        }
        const filter = p.get("created_at");
        if (filter !== null) expect(filter).toBe(`lte.${stamp}`);
        const first = replace && filter ? 1 : 0;
        const change = reads.length === cut?.at ? cut : undefined;
        const size = Math.min(change?.ceiling ?? limit, limit);
        const data = rows.slice(first + start, first + start + size);
        const total = rows.length - first + (change?.countOffset ?? 0);
        const range = data.length ? `${start}-${start + data.length - 1}` : "*";
        const headers = { "Content-Range": `${range}/${exact && !change?.omit ? total : "*"}` };
        return Response.json(change?.invalid ? null : data, { headers });
      },
    },
  });
  const result = await readCurrentIntake(db as unknown as DirectorySupabase, "s", scope === "studio" ? undefined : ["a", "tail"]);
  expect(rows).toHaveLength(n);
  expect(rows.at(-1)).toBe(last);
  return { reads, result };
}

describe.each(["studio", "visible"] as const)("%s intake completeness", (scope) => {
  it.each([
    { n: 1_000, requests: 2, counts: [1, 2] },
    { n: 1_999, requests: 3, counts: [1, 2, 3] },
    { n: 49_950, requests: 50, counts: [1, 50] },
    { n: 49_951, requests: 51, counts: [1, 50, 51] },
    { n: 49_999, requests: 51, counts: [1, 50, 51] },
  ])("keeps the last client after a full page boundary at $n", async ({ n, requests, counts }) => {
    const { result, reads } = await trial(scope, n, undefined, false);
    expect(result?.get("tail")).toBe("submitted");
    expect(reads).toHaveLength(requests);
    expect(reads.flatMap((read, i) => read.exact ? [i + 1] : [])).toEqual(counts);
  });

  it.each([
    { n: 300, at: 1, ceiling: 200 },
    { n: 1501, at: 1, ceiling: 998 },
    { n: 1501, at: 2, ceiling: 500 },
    { n: 4000, at: 2, ceiling: 999 },
    { n: 49_999, at: 51, ceiling: 48 },
    { n: 50_000, at: 51, ceiling: 49 },
  ])("discards a partial map on a short page at $at of $n", async ({ n, at, ceiling }) => {
    const { result, reads } = await trial(scope, n, { at, ceiling });
    expect(reads).toHaveLength(at);
    expect(result).toBeNull();
  });

  it.each([
    { n: 300, at: 1, omit: true },
    { n: 300, at: 1, countOffset: -1 },
    { n: 300, at: 1, invalid: true },
    { n: 1501, at: 2, omit: true },
    { n: 1501, at: 2, countOffset: -1 },
    { n: 49_999, at: 50, omit: true },
    { n: 49_999, at: 51, omit: true },
  ])("discards the partial map without a valid ending at $at of $n", async (cut) => {
    const { result, reads } = await trial(scope, cut.n, cut);
    expect(reads).toHaveLength(cut.at);
    expect(result).toBeNull();
  });

  it.each([
    { n: 300, requests: 1 },
    { n: 1501, requests: 2 },
    { n: 12_500, requests: 13 },
    { n: 49_999, requests: 51 },
    { n: 50_000, requests: 51 },
  ])("preserves complete results and the cutoff at $n", async ({ n, requests }) => {
    const { result, reads } = await trial(scope, n);
    expect(reads).toHaveLength(requests);
    if (n < 50_000) expect(result?.get("tail")).toBe("submitted");
    else expect(result).toBeNull();
    const counts = requests === 51 ? [1, 50, 51] : requests === 1 ? [1] : [1, requests];
    expect(reads.flatMap((read, i) => read.exact ? [i + 1] : [])).toEqual(counts);
    if (requests === 51) expect(reads[50]).toEqual({ start: 49_950, limit: 50, exact: true });
  });
});
