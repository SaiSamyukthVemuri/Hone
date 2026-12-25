import { describe, expect, it } from "vitest";
import { directoryHref, directoryQuery, findStudios, groundOf, PAGE_SIZE, planGroup } from "@/lib/admin/studio-directory";
import type { LifecycleKey } from "@/lib/admin/lifecycle";
import type { StudioRevenue } from "@/lib/admin/business/studio-revenue";
import type { StudioRecord } from "@/lib/admin/studios";
import { inDays, NOW, record } from "./fixtures";

const studios = [
  record({ id: "a", name: "Birch studio", ownerName: "Ana Example", ownerEmail: "ana@example.test", slug: "birch", lastActivityAt: inDays(-2), createdAt: inDays(-10) }),
  record({ id: "b", name: "alder studio", ownerName: null, ownerEmail: "bo@example.test", slug: null, lastActivityAt: null, createdAt: inDays(-1), lifecycle: { key: "invited", stopsAt: null } }),
  record({ id: "c", name: "Cedar studio", lastActivityAt: "unknown", createdAt: inDays(-5), kind: { key: "paid", label: "Solo, paid", tone: "success", detail: null } }),
];
const found = (params: Record<string, string>) => findStudios(studios, directoryQuery(params)).shown.map((s) => s.id);

const group = (kind: StudioRecord["kind"]["key"], lifecycle: LifecycleKey = "active") =>
  planGroup(record({ kind: { key: kind, label: "", tone: "neutral", detail: null }, lifecycle: { key: lifecycle, stopsAt: null } }));

it("a closed studio is closed whatever its plan, and an unread closure is never an open studio", () => {
  const free = { key: "complimentary" as const, label: "", tone: "neutral" as const, detail: null };
  const ground = (lifecycle: LifecycleKey, read = true) => groundOf(record({ kind: free, lifecycle: { key: lifecycle, stopsAt: null } }), read);
  expect([ground("active"), ground("suspended"), ground("archived"), ground("unknown", false)]).toEqual(["free", "suspended", "archived", "closure_unread"]);
});

describe("the studio directory", () => {
  it("finds by name, booking address, owner and email, with every word", () => {
    expect(found({})).toEqual(["b", "a", "c"]);
    expect(found({ q: "  BIRCH ana " })).toEqual(["a"]);
    expect(found({ q: "bo@example" })).toEqual(["b"]);
    expect(found({ q: "birch bo@" })).toEqual([]);
  });
  it("filters by status and plan, and sorts", () => {
    expect(found({ status: "invited" })).toEqual(["b"]);
    expect(found({ plan: "paid" })).toEqual(["c"]);
    expect(found({ status: "active", plan: "none" })).toEqual(["a"]);
    expect(found({ sort: "added-desc" })).toEqual(["b", "c", "a"]);
    expect(found({ sort: "added-asc" })).toEqual(["a", "c", "b"]);
    expect(found({ sort: "name-desc" })).toEqual(["c", "a", "b"]);
    expect(found({ sort: "activity-desc" })[0]).toBe("a");
    expect(found({ sort: "activity-asc" })[0]).toBe("a");
  });
  it("an unknown or missing last activity stands last both ways", () => {
    expect(found({ sort: "activity-asc" })).toEqual(["a", "b", "c"]);
    expect(found({ sort: "activity-desc" })).toEqual(["a", "b", "c"]);
  });
  it("sorts by what a studio paid Hone, and a studio without a known amount stands last both ways", () => {
    const value = (amount: number) => ({ state: "value" as const, amount });
    const sum = (total: number) => ({ subscription: value(total), fees: value(0), total: value(total) });
    const row = (id: string, total: number, over: Partial<StudioRevenue> = {}): StudioRevenue => ({ id, name: id, currency: "USD", addedAt: null, lastActivityAt: null, period: sum(0), lifetime: sum(total), firstPaidAt: null, lastPaidAt: null, tenureDays: null, history: "complete", plan: null, ...over });
    const by = (sort: string, rows: StudioRevenue[]) => findStudios(studios, directoryQuery({ sort }), NOW, new Map(rows.map((r) => [r.id!, r]))).shown.map((s) => s.id);
    expect([by("total-desc", [row("a", 500), row("c", 900)]), by("total-asc", [row("a", 500), row("c", 900)])]).toEqual([["c", "a", "b"], ["a", "c", "b"]]);
    expect(by("subscription-asc", [row("a", 0, { history: "partial" }), row("b", 0), row("c", 900)])).toEqual(["b", "c", "a"]);
    expect(by("paid-asc", [row("a", 1, { lastPaidAt: "2026-12-02T00:00:00Z" }), row("c", 1, { lastPaidAt: "2026-11-02T00:00:00Z" })])).toEqual(["c", "a", "b"]);
    expect(by("tenure-desc", [row("a", 1, { tenureDays: 4 }), row("c", 1, { tenureDays: 90 })])).toEqual(["c", "a", "b"]);
  });
  it("a link keeps the currency only where money is sorted", () => {
    expect(directoryHref(directoryQuery({ sort: "total-desc", currency: "CAD" }))).toBe("/admin/studios?sort=total-desc&currency=CAD");
    expect(directoryHref(directoryQuery({ sort: "added-desc", currency: "CAD" }))).toBe("/admin/studios?sort=added-desc");
  });
  it("filters by plan, arrangement, country, last work and setup", () => {
    const rows = [
      record({ id: "a", plan: "studio", country: "US", kind: { key: "complimentary", label: "", tone: "neutral", detail: null }, lastActivityAt: inDays(-20) }),
      record({ id: "b", country: null, missing: ["services"], lastActivityAt: null }), record({ id: "c", joined: false, lastActivityAt: "unknown", kind: { key: "unreadable", label: "", tone: "neutral", detail: null } }),
    ];
    const by = (params: Record<string, string>) => findStudios(rows, directoryQuery(params), NOW).shown.map((s) => s.id);
    expect([by({ seats: "studio" }), by({ seats: "none" })]).toEqual([["a"], ["b", "c"]]);
    expect([by({ deal: "complimentary" }), by({ deal: "none" })]).toEqual([["a"], ["b"]]);
    expect([by({ country: "US" }), by({ country: "CA" }), by({ country: "none" })]).toEqual([["a"], ["c"], ["b"]]);
    expect([by({ used: "week" }), by({ used: "month" }), by({ used: "never" })]).toEqual([[], ["a"], ["b"]]);
    expect([by({ setup: "done" }), by({ setup: "open" }), by({ setup: "waiting" })]).toEqual([["a"], ["b"], ["c"]]);
  });
  it("ignores a filter nobody knows", () => {
    expect(directoryQuery({ status: "toString", plan: ["paid"], sort: "x", page: "-3" })).toEqual({ q: "", status: null, plan: null, seats: null, deal: null, country: null, used: null, setup: null, sort: "name-asc", currency: "USD", page: 1 });
  });
  it("pages, and a page past the end shows the last one", () => {
    const many = Array.from({ length: PAGE_SIZE + 1 }, (_, i) => record({ id: String(i), name: "Studio " + String(i).padStart(3, "0") }));
    expect(findStudios(many, directoryQuery({ page: "9" }))).toMatchObject({ page: 2, pages: 2, total: PAGE_SIZE + 1, shown: [{ id: String(PAGE_SIZE) }] });
  });
  it("a link keeps the filter", () => {
    expect(directoryHref({})).toBe("/admin/studios");
    expect(directoryHref(directoryQuery({ q: "a b", status: "active", page: "2" }))).toBe("/admin/studios?q=a+b&status=active&page=2");
  });
  it("an unread plan is unknown, not no plan", () => {
    expect(group("unreadable")).toBe("unknown");
    expect(group("ending")).toBe("free");
    expect(group("offer")).toBe("none");
  });
  it("counts a studio as paying or free only while that holds", () => {
    expect(group("paid")).toBe("paid");
    expect(group("paid", "paused")).toBe("unpaid");
    for (const kind of ["ending", "free_until"] as const) expect(group(kind, "ended")).toBe("ended");
    for (const kind of ["paid", "complimentary"] as const) expect(group(kind, "unknown")).toBe("unknown");
    expect(found({ plan: "unpaid" })).toEqual([]);
  });
});
