// @vitest-environment jsdom
import { createElement } from "react";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
vi.mock("@/components/pending-link", () => ({
  PendingLink: ({ href, children, pendingLabel, className, ...rest }: { href: string; children?: unknown; pendingLabel?: string; className?: string; [k: string]: unknown }) =>
    createElement("a", { href, "data-pending-label": pendingLabel, className, ...rest }, children as never),
}));
vi.mock("@/components/pending-button", () => ({ PendingButton: () => null }));
vi.mock("@/components/formatted-date-time", () => ({ FormattedDateTime: () => null }));
vi.mock("@/app/(app)/clients/[id]/actions", () => ({ unarchiveClientAction: async () => {} }));
import { DirectoryResults } from "@/app/(app)/clients/ClientsDirectory";
import { queryDirectory, parseDirectoryParams } from "@/lib/clients/directory-query";
import { projectStaffRow } from "@/lib/clients/directory-rules";
import { findPossibleDuplicateClient } from "@/lib/clients/possible-duplicate";

const STORED = "Zachary Quill";
const PREFERRED = "Mia Bern";
const mia = { id: "m1", name: STORED, preferred_name: PREFERRED, pronouns: null, email: null, phone: null, archived_at: null };

function directoryHtml(q: string, client?: string): string {
  const source = [projectStaffRow(mia)];
  const params = parseDirectoryParams({ q, ...(client ? { client } : {}) });
  const data = queryDirectory(source, { nextAppointments: new Map(), intake: new Map() }, params);
  const state = { view: "active", q, filters: [], sort: "next", lastVisit: "3", page: 1 };
  return renderToStaticMarkup(createElement(DirectoryResults, { state: state as never, data, lastVisits: new Map(), selectedId: null }));
}

function expectNoStoredName(html: string) {
  expect(html).not.toContain("Zachary");
  expect(html).not.toContain("Quill");
}

describe("preferred name only: the /clients directory", () => {
  it("shows Mia Bern with MB initials, no Name on file caption and no empty-contact placeholder", () => {
    const html = directoryHtml("");
    expect(html).toContain(PREFERRED);
    expect(html).toMatch(/data-testid="client-row-initials"[^>]*>MB</);
    expect(html).not.toContain("Name on file");
    expect(html).not.toContain("No contact on file");
    expect(html).not.toContain("Contact: ");
    expectNoStoredName(html);
  });
  it("a search for the stored name finds the client (HON-58) and still shows only the preferred name", () => {
    const html = directoryHtml("quill");
    expect(html).toContain(PREFERRED);
    expectNoStoredName(html);
  });
  it("a client with no stored name difference and no contact shows no placeholder", () => {
    const html = directoryHtml("");
    expect(html).not.toContain("None on file");
  });
});

describe("preferred name only: the duplicate warning names the other client by the preferred name", () => {
  it("reads preferred_name and returns Mia Bern", async () => {
    const selects: string[] = [];
    const page = (data: unknown[]) => ({ data, error: null });
    let served = false;
    const chain = {
      select(cols: string) { selects.push(cols); return chain; },
      eq() { return chain; },
      gt() { return chain; },
      order() { return chain; },
      range() { const d = served ? [] : [{ id: "m1", name: STORED, preferred_name: PREFERRED, archived_at: null }]; served = true; return Promise.resolve(page(d)); },
    };
    const db = { from: () => chain } as never;
    const result = await findPossibleDuplicateClient(db, "s1", { name: "Someone Else", phone: "4165550100", dateOfBirth: null });
    expect(JSON.stringify(result)).toContain(PREFERRED);
    expect(JSON.stringify(result)).not.toContain("Zachary");
    expect(selects.every((s) => s.includes("preferred_name"))).toBe(true);
  });
});

const src = (f: string) => readFileSync(f, "utf8");

describe("preferred name only: surfaces whose name comes through the canonical helper", () => {
  it.each([
    ["app/(app)/clients/[id]/page.tsx", /const clientDisplay = clientDisplayName\(client\)/],
    ["app/(app)/clients/[id]/edit/page.tsx", /<ArchiveClientControl clientId=\{id\} clientName=\{clientDisplayName\(/],
    ["app/(app)/calendar/QuickBookDrawer.tsx", /\{clientDisplayName\(c\)\}/],
    ["app/(app)/calendar/QuickBookDrawer.tsx", /\{clientDisplayName\(selectedClient\)\}/],
    ["app/(app)/calendar/page.tsx", /clientName: displayNameOf\(drawerClients\.find/],
    ["app/(app)/records/page.tsx", /clientDisplayName\(\{ name: r\.clientName, preferred_name: r\.clientPreferredName \}\)/],
    ["app/(app)/global-search-actions.ts", /title: clientDisplayName\(\{ name: client\?\.name \?\? "", preferred_name: client\?\.preferred_name \}\) \|\| "Appointment"/],
    ["lib/billing/quick-checkout.ts", /const clientName = clientDisplayName\(/],
    ["lib/billing/manual-fee-eligibility.ts", /name: clientDisplayName\(client\)/],
    ["lib/dashboard/owner-capacity.ts", /name: clientDisplayName\(row\)/],
    ["lib/portal/queries.ts", /const fullName = clientDisplayName\(/],
    ["app/(app)/clients/[id]/clinical-notes/print/page.tsx", /Clinical notes: \{clientDisplayName\(client\)\}/],
  ])("%s", (file, needle) => {
    expect(src(file)).toMatch(needle);
  });
  it("the profile header carries no Name on file caption", () => {
    expect(src("app/(app)/clients/[id]/page.tsx")).not.toContain("Name on file");
  });
  it("the desk visit details show no empty phone or email placeholder", () => {
    const desk = src("app/(desk)/desk/DeskVisitDetails.tsx");
    expect(desk).not.toContain("No phone on file");
    expect(desk).not.toContain("No email on file");
  });
  it("the calendar drawer clients carry preferred_name so the drawer can show it and search either name", () => {
    expect(src("app/(app)/calendar/page.tsx")).toMatch(/preferred_name: c\.preferred_name \?\? null/);
  });
});
