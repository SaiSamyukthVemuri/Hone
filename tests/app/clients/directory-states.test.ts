// @vitest-environment jsdom
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/components/pending-button", () => ({ PendingButton: () => null }));
vi.mock("@/app/(app)/clients/[id]/actions", () => ({ unarchiveClientAction: async () => {} }));
import { DirectoryResults } from "@/app/(app)/clients/ClientsDirectory";
import { DirectoryControls } from "@/app/(app)/clients/DirectoryControls";
import { parseDirectoryParams, queryDirectory, type DirectoryPage } from "@/lib/clients/directory-query";
import { projectStaffRow } from "@/lib/clients/directory-rules";

const source = ["Alex Test", "Blair Test", "Casey Test"].map((name, i) =>
  projectStaffRow({ id: `c${i + 1}`, name, preferred_name: null, pronouns: null, email: null, phone: null, archived_at: null }),
);
const intake = new Map([["c1", "submitted" as const], ["c2", "reviewed" as const]]);
const base = { view: "active" as const, q: "", filters: [], sort: "name" as const, lastVisit: "any" as const, page: 1 };
const data = queryDirectory(source, { nextAppointments: new Map(), intake }, parseDirectoryParams({}));

function show(over: Partial<DirectoryPage> = {}, state: object = {}, selectedId: string | null = null) {
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(
    createElement(DirectoryResults, { state: { ...base, ...state }, data: { ...data, ...over }, lastVisits: new Map(), selectedId, overview: selectedId ? "overview" : null }),
  );
  return host;
}
const pill = (host: HTMLElement, id: string, text: string) => [...host.querySelectorAll(`#client-${id} span`)].find((s) => s.textContent === text && !s.children.length)!;

describe("the client list says what a state means", () => {
  it("colours intake by meaning: amber waits on the studio, green is done, grey is neither", () => {
    const host = show();
    expect(pill(host, "c1", "Awaiting review").className).toContain("bg-warning-surface");
    expect(pill(host, "c2", "Reviewed").className).toContain("bg-success-surface");
    expect(pill(host, "c3", "Not submitted").className).toContain("bg-status-neutral-surface");
  });

  it("turns the arrow only on the open row", () => {
    const host = show({}, {}, "c2");
    const arrow = (id: string) => host.querySelector(`#client-${id} a[aria-expanded] svg`)!.getAttribute("class");
    expect(arrow("c2")).toContain("rotate-90");
    expect(arrow("c1")).not.toContain("rotate-90");
  });

  it("offers the next step from an empty list, a search with no match, and a failed filter", () => {
    expect(show({ directoryEmpty: true }).querySelector('a[href="/clients/new"]')).not.toBeNull();
    expect(show({ directoryEmpty: true }, { view: "archived", sort: "archived" }).querySelector("a")).toBeNull();
    expect(show({ total: 0 }, { q: "zzz" }).querySelector("a")!.textContent).toContain("Clear search and filters");
    expect(show({ total: 0 }, { q: "zzz" }).textContent).toContain("Check the spelling, or search by email or phone instead.");
    const filteredOnly = show({ total: 0 }, { filters: ["no_upcoming"] });
    expect(filteredOnly.textContent).toContain("No client fits the filters you set.");
    expect(filteredOnly.textContent).not.toContain("spelling");
    const failed = show({ blockedFilters: ["no_upcoming"] }, { filters: ["no_upcoming"] });
    expect(failed.querySelector('[role="alert"]')!.textContent).toContain("We couldn't check upcoming appointments just now");
    expect(failed.querySelector('[role="alert"]')!.textContent).toContain("Remove the filter or try again.");
    expect(failed.querySelector("a")!.getAttribute("href")).toBe("/clients?filter=no_upcoming");
  });
});

describe("a search that finds nobody on one tab", () => {
  const SEPARATE = "Active, Paused and Archived are searched separately.";
  it.each(["active", "paused", "archived"] as const)("%s: says the three tabs are searched separately", (view) => {
    expect(show({ total: 0 }, { view, q: "zzz" }).textContent).toContain(SEPARATE);
    expect(show({ directoryEmpty: true }, { view, q: "zzz" }).textContent).toContain(SEPARATE);
  });
  it("says nothing about tabs when there was no search", () => {
    expect(show({ total: 0 }, { filters: ["no_upcoming"] }).textContent).not.toContain(SEPARATE);
    expect(show({ directoryEmpty: true }).textContent).not.toContain(SEPARATE);
    expect(show({}, { q: "alex" }).textContent).not.toContain(SEPARATE);
  });
});

describe("a filter that is on looks on", () => {
  const controls = (state: object) => {
    const host = document.createElement("div");
    host.innerHTML = renderToStaticMarkup(createElement(DirectoryControls, { state: { ...base, ...state } }));
    return host;
  };
  it("outlines a chosen last-visit range and leaves Any plain", () => {
    const select = (state: object) => controls(state).querySelector('select[name="lastvisit"]')!.className;
    expect(select({ lastVisit: "3" })).toContain("border-fg");
    expect(select({})).not.toContain("border-fg");
  });
  it("keeps each filter's name as plain text, with the tick hidden from screen readers", () => {
    const label = controls({ filters: ["no_upcoming"] }).querySelector('input[value="no_upcoming"]')!.closest("label")!;
    expect(label.textContent).toBe("No upcoming appointment");
    expect(label.querySelector("[data-tick]")!.getAttribute("aria-hidden")).toBe("true");
  });
});
