import { createClient } from "@supabase/supabase-js";
import JSZip from "jszip";
import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";

import { GET } from "@/app/(app)/financials/books/export.zip/route";
import { DEFAULT_EXPENSE_CATEGORIES } from "@/lib/practice-finance/categories";
import { sumEntries } from "@/lib/practice-finance/revenue";
import { expense } from "../../lib/practice-finance/fixtures";

const studio = { id: "studio-a", name: "Example", timezone: "UTC" };
const who = vi.fn();
const readExpenses = vi.fn();
const fetchReceipt = vi.fn<typeof fetch>();
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: () => who() }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: () => createClient("https://synthetic.invalid", "synthetic", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: fetchReceipt },
  }),
}));
vi.mock("@/lib/billing/payment-jurisdiction-server", () => ({
  getStudioPaymentJurisdiction: () => ({ ok: true, jurisdiction: { currency: "cad", country: "CA" } }),
}));
vi.mock("@/lib/finance/quickbooks-read", () => ({ loadQuickbooksExport: () => ({ access: "granted", ok: true, rows: [] }) }));
vi.mock("@/lib/practice-finance/repository", () => ({
  readRecurring: () => [],
  readCategories: () => DEFAULT_EXPENSE_CATEGORIES,
  readExpenses: () => readExpenses(),
  readIncome: () => [],
  readRevenueBook: () => ({ entries: [], months: [{ month: "2026-11", status: "exact", totals: sumEntries([]) }] }),
}));

const get = () => GET(new NextRequest("https://synthetic.invalid/financials/books/export.zip?from=2026-11-01&to=2026-11-30"));
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
const entry = (id: string) => expense({ id, receiptId: id, vendor: "Store" });
const metadata = (id: string, byte_size: unknown) => ({ id, storage_path: `studio-a/${id}.pdf`, byte_size });

beforeEach(() => {
  who.mockReturnValue({ practitioner: { role: "owner" }, studio });
  fetchReceipt.mockReset();
});

it("downloads at most two receipts within 512 KiB, isolating unknown and large receipts", async () => {
  const sizes = [1, 1, 1, 1, 256 * 1024, 256 * 1024, 1, 512 * 1024, 1, 10 * 1024 * 1024, 1, undefined, 1, 0, 1, -1, 1, "1", 1];
  readExpenses.mockReturnValue(sizes.map((_, i) => entry(String(i))));
  const groups: string[][] = [];
  let active = 0;
  fetchReceipt.mockResolvedValueOnce(Response.json(sizes.map((n, i) => metadata(String(i), n)).reverse()));
  fetchReceipt.mockImplementation(async (input) => {
    if (active++ === 0) groups.push([]);
    groups[groups.length - 1].push(new URL(String(input)).pathname.split("/").pop()!);
    await tick();
    active--;
    return new Response("file");
  });
  expect((await get()).status).toBe(200);
  expect(groups.map((group) => group.sort())).toEqual([
    ["0.pdf", "1.pdf"], ["2.pdf", "3.pdf"], ["4.pdf", "5.pdf"], ["6.pdf"], ["7.pdf"],
    ["8.pdf"], ["9.pdf"], ["10.pdf"], ["11.pdf"], ["12.pdf"], ["13.pdf"], ["14.pdf"], ["15.pdf"], ["16.pdf"],
    ["17.pdf"], ["18.pdf"],
  ]);
});

it("keeps the studio scope, duplicate links, expense order and last file for a name collision", async () => {
  readExpenses.mockReturnValue([
    entry("12345678-first"), entry("12345678-last"), { ...entry("other"), receiptId: "12345678-first" },
    expense({ receiptId: "void", voidedAt: "2026-11-11" }), expense(),
  ]);
  fetchReceipt.mockResolvedValueOnce(Response.json([metadata("12345678-last", 4), metadata("12345678-first", 5)]));
  fetchReceipt.mockImplementation(async (input) => {
    if (String(input).endsWith("first.pdf")) await tick();
    return new Response(String(input).endsWith("first.pdf") ? "first" : "last");
  });
  const result = await get();
  expect(result.status).toBe(200);
  expect(result.headers.get("Cache-Control")).toBe("no-store, private");
  const [query, ...files] = fetchReceipt.mock.calls.map(([url]) => new URL(String(url)));
  expect(query.pathname).toBe("/rest/v1/practice_expense_receipts");
  expect(query.searchParams.get("studio_id")).toBe("eq.studio-a");
  expect(query.searchParams.get("id")).toBe("in.(12345678-first,12345678-last)");
  expect(query.searchParams.get("select")?.split(",")).toContain("byte_size");
  expect(files.map((f) => f.pathname).sort()).toEqual(["12345678-first", "12345678-first", "12345678-last"]
    .map((id) => `/storage/v1/object/practice-receipts/studio-a/${id}.pdf`));
  const zip = await JSZip.loadAsync(await result.arrayBuffer(), { checkCRC32: true });
  const name = "receipts/2026-11-10-Store-12345678.pdf";
  const other = "receipts/2026-11-10-Store-other.pdf";
  expect(zip.file(/\.pdf$/).map((file) => file.name)).toEqual([name, other]);
  expect(await zip.file(name)?.async("string")).toBe("last");
  expect(await zip.file(other)?.async("string")).toBe("first");
  expect(await zip.file("expenses.csv")?.async("string")).toContain(other);
  const csv = await zip.file("expenses.csv")!.async("string");
  expect(csv.match(/receipts\/[^"\r\n,]+\.pdf/g)).toEqual([other, name, other]);
});

it.each(["download", "conversion"])("preserves the first expense's %s error when its sibling rejects first", async (failure) => {
  const ids = ["a", "b", "c", "d", "e"];
  readExpenses.mockReturnValue(ids.map(entry));
  fetchReceipt.mockResolvedValueOnce(Response.json(ids.map((id) => metadata(id, 1))));
  const first = new Error("first interrupted body");
  const finished: string[] = [];
  fetchReceipt.mockImplementation(async (input) => {
    const id = String(input).split("/").pop()!;
    const response = new Response();
    response.blob = async () => {
      if (id !== "b.pdf") await tick();
      finished.push(id);
      if (id === "a.pdf" && failure === "conversion") {
        const blob = new Blob(["a"]);
        blob.arrayBuffer = async () => { throw first; };
        return blob;
      }
      throw id === "a.pdf" ? first : new Error(id);
    };
    return response;
  });
  await expect(get()).rejects.toBe(first);
  expect(finished.sort()).toEqual(["a.pdf", "b.pdf"]);
});

it.each(["download", "conversion"])("surfaces the first %s error while a sibling is stalled and handles its later rejection", async (failure) => {
  const ids = ["a", "b", "c", "d"];
  readExpenses.mockReturnValue(ids.map(entry));
  fetchReceipt.mockResolvedValueOnce(Response.json(ids.map((id) => metadata(id, 1))));
  const first = new Error("interrupted");
  const stall = Promise.withResolvers<void>();
  let siblingRejected = false;
  fetchReceipt.mockImplementation(async (input) => {
    const response = new Response();
    response.blob = async () => {
      if (String(input).endsWith("b.pdf")) {
        await stall.promise;
        siblingRejected = true;
        throw new Error("late rejection");
      }
      if (failure === "download") throw first;
      const blob = new Blob(["a"]);
      blob.arrayBuffer = async () => { throw first; };
      return blob;
    };
    return response;
  });
  const result = get().catch((error) => error);
  try {
    expect(await Promise.race([result, tick()])).toBe(first);
    expect(fetchReceipt).toHaveBeenCalledTimes(3);
    expect(siblingRejected).toBe(false);
  } finally {
    stall.resolve();
    await tick();
  }
  expect(siblingRejected).toBe(true);
});

it("reports every missing file across groups, including missing rows and failed downloads", async () => {
  const ids = ["a", "b", "c", "d", "e"];
  readExpenses.mockReturnValue([...ids, "missing"].map(entry));
  fetchReceipt.mockResolvedValueOnce(Response.json(ids.map((id) => metadata(id, 1))));
  fetchReceipt.mockImplementation(async (input) => {
    if (String(input).endsWith("a.pdf")) throw new TypeError("disconnected");
    if (String(input).endsWith("c.pdf")) return Response.json({}, { status: 429 });
    if (String(input).endsWith("e.pdf")) return Response.json({}, { status: 404 });
    return new Response("file");
  });
  const result = await get();
  expect(result.status).toBe(409);
  expect(await result.json()).toEqual({ error: "incomplete", problems: ["4 receipt files couldn't be included."] });
  expect(fetchReceipt).toHaveBeenCalledTimes(1 + ids.length);
});

it("reads the next batch serially after each HTTP 429 and resumes pairs without retrying", async () => {
  const ids = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"];
  readExpenses.mockReturnValue(ids.map(entry));
  fetchReceipt.mockResolvedValueOnce(Response.json(ids.map((id) => metadata(id, 1))));
  const groups: string[][] = [];
  let active = 0;
  fetchReceipt.mockImplementation(async (input) => {
    const file = new URL(String(input)).pathname.split("/").pop()!;
    if (active++ === 0) groups.push([]);
    groups[groups.length - 1].push(file);
    await tick();
    active--;
    if (file === "a.pdf") return Response.json({ code: "busy" }, { status: 429 });
    if (file === "d.pdf") return new Response("busy", { status: 429 });
    if (file === "g.pdf") return Response.json({ statusCode: "429" }, { status: 404 });
    return new Response("file");
  });
  const result = await get();
  expect(result.status).toBe(409);
  expect(await result.json()).toEqual({ error: "incomplete", problems: ["3 receipt files couldn't be included."] });
  expect(groups.map((group) => group.sort())).toEqual([
    ["a.pdf", "b.pdf"], ["c.pdf"], ["d.pdf"], ["e.pdf"], ["f.pdf"], ["g.pdf", "h.pdf"], ["i.pdf", "j.pdf"],
  ]);
});

it("stops a throttled export on a thrown body error before starting the next receipt", async () => {
  const ids = ["a", "b", "c", "d"];
  readExpenses.mockReturnValue(ids.map(entry));
  fetchReceipt.mockResolvedValueOnce(Response.json(ids.map((id) => metadata(id, 1))));
  const failure = new Error("interrupted");
  fetchReceipt.mockImplementation(async (input) => {
    if (String(input).endsWith("b.pdf")) return Response.json({}, { status: 429 });
    const response = new Response("file");
    if (String(input).endsWith("c.pdf")) response.blob = async () => { throw failure; };
    return response;
  });
  await expect(get()).rejects.toBe(failure);
  expect(fetchReceipt).toHaveBeenCalledTimes(4);
});

it("refuses staff before any receipt read and reports a failed metadata query to the owner", async () => {
  who.mockReturnValueOnce({ practitioner: { role: "staff" }, studio });
  expect((await get()).status).toBe(403);
  expect(fetchReceipt).not.toHaveBeenCalled();
  readExpenses.mockReturnValue([entry("one")]);
  fetchReceipt.mockResolvedValueOnce(Response.json({}, { status: 400 }));
  expect((await get()).status).toBe(503);
  expect(fetchReceipt).toHaveBeenCalledTimes(1);
});

it("keeps each receipt linked to its own expense when the short names collide", async () => {
  const ids = ["12345678-1000-4010-8000-111111111111", "12345678-2000-4020-8000-222222222222"];
  readExpenses.mockReturnValue(ids.map(entry));
  fetchReceipt.mockResolvedValueOnce(Response.json(ids.map((id) => metadata(id, 64))));
  fetchReceipt.mockImplementation(async (input) =>
    new Response(String(input).endsWith(ids[0] + ".pdf") ? "first receipt" : "second receipt"));
  const result = await get();
  expect(result.status).toBe(200);
  const zip = await JSZip.loadAsync(await result.arrayBuffer(), { checkCRC32: true });
  const csv = await zip.file("expenses.csv")!.async("string");
  const names = csv.match(/receipts\/[^"\r\n,]+\.pdf/g) ?? [];
  expect(names).toHaveLength(2);
  expect(new Set(names).size).toBe(2);
  if (!names[0] || !names[1]) throw new Error("Missing receipt entry");
  expect(await zip.file(names[0])?.async("string")).toBe("first receipt");
  expect(await zip.file(names[1])?.async("string")).toBe("second receipt");
  expect(zip.file(/\.pdf$/)).toHaveLength(2);
});
