import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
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

const source = [
  projectStaffRow({ id: "c1", name: "Synthetic Stored Person", preferred_name: "Robin Example", pronouns: null, email: null, phone: null, archived_at: null }),
  projectStaffRow({ id: "c2", name: "Alex Test", preferred_name: null, pronouns: null, email: "alex@example.test", phone: null, archived_at: null }),
  projectStaffRow({ id: "c3", name: "", preferred_name: null, pronouns: null, email: null, phone: null, archived_at: null }),
];
const none = { nextAppointments: new Map<string, string>(), intake: new Map() };
const active = { view: "active" as const, q: "rob", filters: ["no_upcoming" as const], sort: "next" as const, lastVisit: "3" as const, page: 1 };

function render(state: typeof active | (Omit<typeof active, "view" | "sort"> & { view: "archived"; sort: "archived" })) {
  const data = queryDirectory(source, none, parseDirectoryParams({}));
  return renderToStaticMarkup(createElement(DirectoryResults, { state, data, lastVisits: new Map(), selectedId: null }));
}

function rowHtml(html: string, id: string): string {
  const start = html.indexOf(`<li id="client-${id}"`);
  expect(start, id).toBeGreaterThan(-1);
  return html.slice(start, html.indexOf("</li>", start));
}

function initials(row: string): string | null {
  const m = row.match(/<span aria-hidden="true" data-testid="client-row-initials"[^>]*>([^<]*)<\/span>/);
  return m ? m[1] : null;
}

describe("HON-103: initials beside each client in the directory", () => {
  const html = render(active);

  it("every row shows initials, from the name staff see (preferred first), never the stored name", () => {
    expect(initials(rowHtml(html, "c1"))).toBe("RE");
    expect(initials(rowHtml(html, "c2"))).toBe("AT");
  });

  it("a blank name shows a neutral placeholder, never an empty circle", () => {
    expect(initials(rowHtml(html, "c3"))).toBe("?");
  });

  it("initials are decorative and sit outside the profile link, so the link's name stays the client's name", () => {
    const row = rowHtml(html, "c1");
    const link = row.match(/<a href="\/clients\/c1"[^>]*>([\s\S]*?)<\/a>/);
    expect(link).not.toBeNull();
    expect(link![1]).toBe("Robin Example");
    expect(row).toContain('data-testid="client-row-initials"');
    expect(row.indexOf('data-testid="client-row-initials"')).toBeLessThan(row.indexOf('href="/clients/c1"'));
  });

  it("the archived view shows initials too", () => {
    const archivedHtml = render({ ...active, view: "archived", sort: "archived" });
    expect(initials(rowHtml(archivedHtml, "c2"))).toBe("AT");
  });
});

describe("HON-103: portrait held, so no image is rendered and no portrait is read", () => {
  it("no row renders an image of any kind", () => {
    expect(render(active)).not.toMatch(/<img\b/);
  });

  const FORBIDDEN =
    /portrait|identification[_ -]?(photo|image)|id[_-]photo|client_id_photo|treatment_images|signedClientPortraitUrl|clientPortraitEnabled|<img\b/i;
  const strip = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const files = [
    "app/(app)/clients/page.tsx",
    "app/(app)/clients/ClientsDirectory.tsx",
    "app/(app)/clients/DirectoryControls.tsx",
    "app/(app)/clients/OverviewFrame.tsx",
    "lib/clients/profile-avatar.ts",
    ...readdirSync("lib/clients").filter((f) => f.startsWith("directory-")).map((f) => join("lib/clients", f)),
  ];
  it.each(files)("%s reads and renders no portrait or treatment photo", (f) => {
    expect(strip(readFileSync(f, "utf8"))).not.toMatch(FORBIDDEN);
  });
});

describe("HON-103: phone cards are labelled; desktop columns match the approved layout", () => {
  const row = rowHtml(render(active), "c2");

  it.each(["Last visit", "Next appointment"])("%s is a visible label on phone and screen-reader-only on desktop", (label) => {
    expect(row).toContain(`<div class="text-[11px] font-medium uppercase tracking-wide text-neutral-500 lg:sr-only">${label}</div>`);
  });

  it("contact sits under the client's name, inside the Client column", () => {
    const client = row.slice(0, row.indexOf("Last visit"));
    expect(client).toContain("alex@example.test");
    expect(rowHtml(render(active), "c1")).not.toContain("No contact on file");
    expect(rowHtml(render(active), "c1")).not.toContain("Contact: ");
  });

  it("the desktop header names each column in data order, with no separate Contact column", () => {
    const html = render(active);
    const header = html.match(/<div class="hidden gap-4[^"]*lg:grid[^"]*" aria-hidden="true">([\s\S]*?)<\/div>/);
    expect(header).not.toBeNull();
    expect([...header![1].matchAll(/<span>([^<]+)<\/span>/g)].map((m) => m[1])).toEqual([
      "Client", "Last visit", "Next appointment", "Intake",
    ]);
  });
});

describe("HON-103: search state survives the row and paging links (Back returns to the same list)", () => {
  it("Details keeps q, filter, sort and last-visit filter", () => {
    const row = rowHtml(render(active), "c1");
    const details = row.match(/<a href="([^"]+)"[^>]*aria-label="Details for Robin Example"/);
    expect(details).not.toBeNull();
    const url = new URL(details![1].replace(/&amp;/g, "&"), "https://x.test");
    expect(url.pathname).toBe("/clients");
    expect(url.searchParams.get("q")).toBe("rob");
    expect(url.searchParams.get("filter")).toBe("no_upcoming");
    expect(url.searchParams.get("sort")).toBe("next");
    expect(url.searchParams.get("lastvisit")).toBe("3");
    expect(url.searchParams.get("client")).toBe("c1");
  });
});
