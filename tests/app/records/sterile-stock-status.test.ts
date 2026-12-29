// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import RecordsPage from "@/app/(app)/records/page";

const lot = { id: "lot", item_description: "Probes", lot_number: "A", date_purchased: "2026-01-02" };
const records = [
  { ...lot, id: "a", expiry_date: "2027-01-12" },
  { ...lot, id: "b", expiry_date: "2026-01-02", used_up_on: "2026-01-02" },
  { ...lot, id: "c", expiry_date: "2026-01-02", used_up_on: "2026-01-02", date_discarded: "2026-01-03" },
  { ...lot, id: "d", expiry_date: "2026-02-01" },
  { ...lot, id: "e", expiry_date: "2026-02-09" },
  { ...lot, id: "f", expiry_date: "2026-02-10" },
];
vi.mock("next/navigation", () => ({ useRouter: () => ({}) }));
vi.mock("@/lib/booking/tz", async (orig) => ({
  ...(await orig<typeof import("@/lib/booking/tz")>()),
  todayInTz: () => "2026-02-09",
}));
vi.mock("@/lib/supabase/queries", () => ({
  requirePractitionerWithStudio: async () => ({
    studio: { id: "studio", name: "Studio", timezone: "UTC" },
    practitioner: { id: "staff", role: "practitioner" },
  }),
}));
vi.mock("@/lib/record-keeping/queries", () => ({
  normalizeLotSearch: (value: string) => value,
  normalizeProcedureRecordFilter: () => ({}),
  getAuditEventsByRecord: async () => ({ byRecord: new Map(), unavailableRecordIds: new Set() }),
  getSterileItemRecords: async () => records,
  getLotTraceability: async () => ({ lot: "A", sterileItems: records, usages: [] }),
}));

it.each([undefined, "A"])("distinguishes stock and expiry in the register and lot details (lot %s)", async (lot) => {
  const page = await RecordsPage({ searchParams: Promise.resolve({ section: "sterile", lot }) });
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(page);
  const statuses = Array.from(host.querySelectorAll("li")).filter(row => row.textContent?.includes("Probes"));
  const expected = [
    ["In stock", "success"],
    ["Used up", "info"],
    ["Discarded", "danger"],
    ["Expired", "danger"],
    ["Expires today", "warning"],
    ["Expires soon", "warning"],
  ];
  expect(statuses).toHaveLength(expected.length);
  const icons = expected.map(([label, tone], i) => {
    const pill = statuses[i].querySelector(`.bg-${tone}-surface.text-${tone}-fg`);
    expect(pill?.textContent).toBe(label);
    const path = pill?.querySelector('svg[aria-hidden="true"] path')?.getAttribute("d");
    expect(path).toBeTruthy();
    return path;
  });
  expect(new Set(icons).size).toBe(expected.length);
});
