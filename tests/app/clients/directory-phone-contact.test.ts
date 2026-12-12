// @vitest-environment jsdom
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

const EMAIL = "synthetic.contact@example.test";
const PHONE = "555-010-0142";
const source = [
  projectStaffRow({ id: "c1", name: "Synthetic Contact", preferred_name: null, pronouns: null, email: EMAIL, phone: PHONE, archived_at: null }),
  projectStaffRow({ id: "c2", name: "Synthetic Nocontact", preferred_name: null, pronouns: null, email: null, phone: null, archived_at: null }),
];
const none = { nextAppointments: new Map<string, string>(), intake: new Map() };

function rows(view: "active" | "archived"): HTMLElement {
  const state = view === "active"
    ? { view, q: "", filters: [], sort: "next" as const, lastVisit: "3" as const, page: 1 }
    : { view, q: "", filters: [], sort: "archived" as const, lastVisit: "3" as const, page: 1 };
  const data = queryDirectory(source, none, parseDirectoryParams({}));
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(createElement(DirectoryResults, { state: state as never, data, lastVisits: new Map(), selectedId: null }));
  return host;
}

const PHONE_RANK: Record<string, number> = { "": 5, "max-xl": 4, "max-lg": 3, "max-md": 2, "max-sm": 1 };
const HIDERS: Record<string, string> = { hidden: "display", "sr-only": "sr", invisible: "visibility", collapse: "visibility" };
const RESTORERS: Record<string, string> = {
  block: "display", flex: "display", grid: "display", inline: "display", "inline-block": "display",
  "inline-flex": "display", "inline-grid": "display", contents: "display", table: "display",
  "not-sr-only": "sr", visible: "visibility",
};

function split(token: string): [string, string] {
  const i = token.lastIndexOf(":");
  return i === -1 ? ["", token] : [token.slice(0, i), token.slice(i + 1)];
}

function phoneHider(tokens: string[]): string | null {
  for (const hider of tokens) {
    const [variant, utility] = split(hider);
    const property = HIDERS[utility];
    if (!property || !(variant in PHONE_RANK || variant === "sm" || variant === "md")) continue;
    const rank = PHONE_RANK[variant] ?? 0;
    const restored = tokens.some((t) => {
      const [v, u] = split(t);
      return t !== hider && RESTORERS[u] === property && v in PHONE_RANK && PHONE_RANK[v] <= rank;
    });
    if (!restored) return hider;
  }
  return null;
}

function hiddenOnPhone(el: Element, stop: Element): string | null {
  for (let n: Element | null = el; n && n !== stop.parentElement; n = n.parentElement) {
    const hider = phoneHider([...n.classList]);
    if (hider) return `${n.tagName.toLowerCase()}.${hider}`;
    if (n.hasAttribute("hidden") || n.getAttribute("aria-hidden") === "true") return `${n.tagName.toLowerCase()}[hidden]`;
  }
  return null;
}

function textNode(li: Element, text: string): Element {
  const hit = [...li.querySelectorAll("*")].find((e) => [...e.childNodes].some((c) => c.nodeType === 3 && c.textContent?.includes(text)));
  expect(hit, text).toBeTruthy();
  return hit!;
}

describe("the directory card shows contact details at phone width (HON-103 review)", () => {
  for (const view of ["active", "archived"] as const) {
    it(`${view}: email and phone render in the row and nothing hides them below the lg breakpoint`, () => {
      const li = rows(view).querySelector("#client-c1")!;
      expect(li).toBeTruthy();
      for (const value of [EMAIL, PHONE]) {
        expect(hiddenOnPhone(textNode(li, value), li), value).toBeNull();
      }
    });
    it(`${view}: a client with no contact says so, visibly on a phone`, () => {
      const li = rows(view).querySelector("#client-c2")!;
      expect(hiddenOnPhone(textNode(li, "No contact on file"), li)).toBeNull();
    });
  }
  it("the detector catches a phone hider on an element that also sets a base display", () => {
    expect(phoneHider(["flex", "max-lg:hidden"])).toBe("max-lg:hidden");
    expect(phoneHider(["flex", "max-md:invisible"])).toBe("max-md:invisible");
    expect(phoneHider(["hidden", "lg:block"])).toBe("hidden");
    expect(phoneHider(["max-lg:hidden", "max-sm:flex"])).toBeNull();
    expect(phoneHider(["sr-only", "max-lg:not-sr-only"])).toBeNull();
    expect(phoneHider(["flex", "lg:hidden"])).toBeNull();
  });
});
