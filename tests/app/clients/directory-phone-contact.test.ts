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

const HIDES_BELOW_LG = /^(?:(?:max-(?:sm|md|lg|xl)|sm|md):)?(?:hidden|sr-only|invisible|collapse)$/;
const UNHIDES_AT_BASE = /^(?:block|flex|grid|inline|inline-block|contents|not-sr-only|visible)$/;

function hiddenOnPhone(el: Element, stop: Element): string | null {
  for (let n: Element | null = el; n && n !== stop.parentElement; n = n.parentElement) {
    const tokens = [...n.classList];
    const hider = tokens.find((t) => HIDES_BELOW_LG.test(t));
    if (hider && !(hider.includes(":") && tokens.some((t) => UNHIDES_AT_BASE.test(t)))) return `${n.tagName.toLowerCase()}.${hider}`;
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
});
