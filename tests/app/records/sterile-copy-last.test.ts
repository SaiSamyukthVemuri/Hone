import { createClient } from "@supabase/supabase-js";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import RecordsPage from "@/app/(app)/records/page";
import RecordsPrintPage from "@/app/(app)/records/print/page";

const { client, form } = vi.hoisted(() => ({
  client: vi.fn(),
  form: vi.fn<(props: { lastRecord: unknown }) => null>(() => null),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: client }));
vi.mock("@/lib/supabase/queries", () => ({
  requirePractitionerWithStudio: async () => ({
    practitioner: { id: "staff", role: "practitioner" },
    studio: { id: "studio", timezone: "UTC" },
  }),
}));
vi.mock("@/app/(app)/records/record-forms", () => ({ AddSterileItemForm: form }));
vi.mock("@/app/(app)/records/refresh-retry-button", () => ({ RefreshRetryButton: () => null }));

const purchase = {
  date_purchased: "2026-10-01", item_description: "Probes", manufacturer_name: "Ballet",
  amount_purchased: "25", expiry_date: null, notes: "Sealed", probe_key: null,
};
const latest = { ...purchase, lot_number: "Private lot", created_at: "2026-10-02T00:00:00.123456Z" };
const tied = { ...latest, item_description: "Other purchase" };
const reads: URL[] = [];

beforeEach(() => {
  reads.length = 0;
  form.mockClear();
});

function serve(reply: (limit: number) => Response) {
  client.mockResolvedValue(createClient("https://records.invalid", "fixture", {
    global: {
      fetch: async input => {
        const url = new URL(String(input));
        if (url.pathname.endsWith("/record_keeping_audit_events")) return Response.json([]);
        reads.push(url);
        return reply(Number(url.searchParams.get("limit")));
      },
    },
  }));
}

function expectReads(...limits: number[]) {
  expect(reads.map(url => [url.pathname, Object.fromEntries(url.searchParams)])).toEqual(
    limits.map(limit => ["/rest/v1/record_keeping_sterile_items", {
      select: "*", studio_id: "eq.studio", order: "date_purchased.desc,created_at.desc", limit: String(limit),
    }]),
  );
}

async function add() {
  const searchParams = Promise.resolve({ section: "sterile", view: "add" });
  return renderToStaticMarkup(await RecordsPage({ searchParams }));
}

it.each([
  { history: "no purchases", rows: [] },
  { history: "one purchase", rows: [latest] },
  { history: "one microsecond apart", rows: [latest, { ...tied, created_at: "2026-10-02T00:00:00.123455Z" }] },
  { history: "different dates", rows: [latest, { ...tied, date_purchased: "2026-09-30" }] },
])("reads at most two purchases for Add with $history", async ({ rows }) => {
  serve(() => Response.json(rows));
  await add();
  expectReads(2);
  expect(form.mock.calls[0]?.[0].lastRecord).toEqual(rows.length ? purchase : null);
});

it("uses the purchase log's first entry when both order keys tie", async () => {
  serve(limit => Response.json(limit === 200 ? [latest, tied] : [tied, latest]));
  await add();
  expectReads(2, 200);
  expect(form.mock.calls[0]?.[0].lastRecord).toEqual(purchase);
});

it.each([2, 200])("keeps the form unavailable when the %i-row read fails", async failed => {
  serve(limit => limit === failed
    ? Response.json({ code: "42501" }, { status: 403 })
    : Response.json([tied, latest]));
  expect(await add()).toContain("records-section-unavailable");
  expectReads(...(failed === 2 ? [2] : [2, 200]));
  expect(form).not.toHaveBeenCalled();
});

it("keeps one full log read each for the register and print", async () => {
  serve(() => Response.json([]));
  const searchParams = Promise.resolve({ section: "sterile" });
  await RecordsPage({ searchParams });
  await RecordsPrintPage({ searchParams });
  expectReads(200, 200);
});
