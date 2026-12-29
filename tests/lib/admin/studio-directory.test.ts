import { describe, expect, it } from "vitest";
import { directoryHref, directoryQuery, findStudios, PAGE_SIZE, planGroup } from "@/lib/admin/studio-directory";
import type { LifecycleKey } from "@/lib/admin/lifecycle";
import type { StudioRecord } from "@/lib/admin/studios";
import { inDays, record } from "./fixtures";

const studios = [
  record({ id: "a", name: "Birch studio", ownerName: "Ana Example", ownerEmail: "ana@example.test", slug: "birch", lastActivityAt: inDays(-2), createdAt: inDays(-10) }),
  record({ id: "b", name: "alder studio", ownerName: null, ownerEmail: "bo@example.test", slug: null, lastActivityAt: null, createdAt: inDays(-1), lifecycle: { key: "invited", stopsAt: null } }),
  record({ id: "c", name: "Cedar studio", lastActivityAt: "unknown", createdAt: inDays(-5), kind: { key: "paid", label: "Solo, paid", tone: "success", detail: null } }),
];
const found = (params: Record<string, string>) => findStudios(studios, directoryQuery(params)).shown.map((s) => s.id);

const group = (kind: StudioRecord["kind"]["key"], lifecycle: LifecycleKey = "active") =>
  planGroup(record({ kind: { key: kind, label: "", tone: "neutral", detail: null }, lifecycle: { key: lifecycle, stopsAt: null } }));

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
    expect(found({ sort: "newest" })).toEqual(["b", "c", "a"]);
    expect(found({ sort: "activity" })[0]).toBe("a");
  });
  it("ignores a filter nobody knows", () => {
    expect(directoryQuery({ status: "toString", plan: ["paid"], sort: "x", page: "-3" })).toEqual({ q: "", status: null, plan: null, sort: "name", page: 1 });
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
