import { describe, expect, it, vi } from "vitest";
import { isValidElement, type ReactNode } from "react";
const item = (id: string, over: Record<string, unknown> = {}) => ({
  id, lot_number: `LOT-${id}`, item_description: `Item ${id}`, date_purchased: "2026-10-01", expiry_date: "2020-01-01",
  date_discarded: null, used_up_on: null, created_at: "2026-10-01T00:00:00Z", updated_at: "2026-10-01T00:00:00Z", ...over,
});
const ROWS: Record<string, unknown[]> = {
  record_keeping_sterile_items: [
    item("stock"),
    item("used", { used_up_on: "2026-11-01" }),
    item("gone", { date_discarded: "2026-11-02" }),
    item("both", { used_up_on: "2026-11-01", date_discarded: "2026-11-02" }),
  ],
  record_keeping_disinfectants: [{ id: "batch", disinfectant_name: "Batch one", date_prepared: "2026-10-01T00:00:00Z", date_discarded: null, created_at: "2026-10-01T00:00:00Z", updated_at: "2026-10-01T00:00:00Z" }],
};
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    const builder = (table: string): unknown => new Proxy({}, {
      get: (_t, prop) => {
        if (prop === "then") return (resolve: (v: unknown) => unknown) => Promise.resolve({ data: ROWS[table] ?? [], error: null }).then(resolve);
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: null, error: null });
        return () => builder(table);
      },
    });
    return { from: builder, rpc: (fn: string) => builder(`rpc:${fn}`) };
  },
}));
vi.mock("@/lib/supabase/queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/supabase/queries")>()),
  requirePractitionerWithStudio: async () => ({
    practitioner: { id: "prac-1", role: "owner", display_name: "Owner", email: "owner@example.test" },
    studio: { id: "studio-1", name: "Studio", slug: "studio", timezone: "UTC" },
  }),
}));
const { default: RecordsPage } = await import("@/app/(app)/records/page");

type Tab = { label: string; href: string; chosen: boolean };
async function open(sp: Record<string, string>) {
  let text = "";
  const tabs: Tab[] = [];
  const hidden: Record<string, unknown> = {};
  const walk = (n: unknown, inTabs = false): void => {
    if (typeof n === "string" || typeof n === "number") { text += `${n} `; return; }
    if (Array.isArray(n)) return n.forEach((x) => walk(x, inTabs));
    if (!isValidElement(n)) return;
    const props = n.props as Record<string, unknown>;
    if (typeof n.type === "function" && n.type.name === "StockFilters") return walk((n.type as (p: unknown) => ReactNode)(props), true);
    if (inTabs && typeof props.href === "string") tabs.push({ label: String(props.children), href: props.href, chosen: props["aria-current"] === "page" });
    if (props.type === "hidden") hidden[String(props.name)] = props.value;
    walk(props.children, inTabs);
  };
  walk(await RecordsPage({ searchParams: Promise.resolve(sp) }));
  return { text, tabs, hidden, shown: ["stock", "used", "gone", "both"].filter((id) => text.includes(`Item ${id} `)) };
}

describe("the sterile stock filter has a Used up choice (HON-307)", () => {
  it("offers All, In stock, Used up and Discarded, each on its own address", async () => {
    const { tabs, shown } = await open({ section: "sterile" });
    expect(tabs).toEqual([
      { label: "All", href: "/records?section=sterile", chosen: true },
      { label: "In stock", href: "/records?section=sterile&stock=current", chosen: false },
      { label: "Used up", href: "/records?section=sterile&stock=used_up", chosen: false },
      { label: "Discarded", href: "/records?section=sterile&stock=discarded", chosen: false },
    ]);
    expect(shown).toEqual(["stock", "used", "gone", "both"]);
  });

  it.each([["current", ["stock"]], ["used_up", ["used"]], ["discarded", ["gone", "both"]]])("%s lists only the items whose status reads that way", async (stock, ids) => {
    const { tabs, shown } = await open({ section: "sterile", stock });
    expect(shown).toEqual(ids);
    expect(tabs.filter((t) => t.chosen).map((t) => t.href)).toEqual([`/records?section=sterile&stock=${stock}`]);
  });

  it("keeps the choice through a lot search, and does not warn about expiry for used-up items", async () => {
    const used = await open({ section: "sterile", stock: "used_up" });
    expect(used.hidden.stock).toBe("used_up");
    expect(used.text).not.toContain("expired");
    expect((await open({ section: "sterile", stock: "current" })).text).toContain("1 expired");
  });

  it("disinfectants have no Used up, and an address asking for it shows every batch", async () => {
    const { tabs, text } = await open({ section: "disinfectants", stock: "used_up" });
    expect(tabs.map((t) => t.label)).toEqual(["All", "In use", "Discarded"]);
    expect(tabs.find((t) => t.chosen)?.label).toBe("All");
    expect(text).toContain("Batch one");
  });
});
