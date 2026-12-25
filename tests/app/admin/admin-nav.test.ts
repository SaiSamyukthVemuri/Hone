import { readdirSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
const at = vi.hoisted(() => ({ path: "/admin", search: "" }));
vi.mock("next/navigation", () => ({ usePathname: () => at.path, useSearchParams: () => new URLSearchParams(at.search) }));
import { AdminNav, currentAdminPage } from "@/app/admin/admin-nav";

const html = (pathname: string, search = "") => { Object.assign(at, { path: pathname, search }); return renderToStaticMarkup(createElement(AdminNav, { newStudio: null, badge: "3 waiting", foot: null })); };
const links = [...html("/admin").matchAll(/href="([^"]+)"/g)].map((m) => m[1]);

describe("the admin navigation", () => {
  it("every entry opens a page that exists", () => {
    const pages = (dir: string): string[] => readdirSync(path.resolve(__dirname, "../../../app", dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? pages(dir + "/" + e.name) : e.name === "page.tsx" ? ["/" + dir] : []));
    const real = pages("admin");
    for (const href of links) expect(real).toContain(href);
  });
  it("keeps the period and the currency between the four business pages, and nothing else", () => {
    const kept = [...html("/admin/revenue", "period=30d&currency=CAD&q=Linden&page=2").matchAll(/href="([^"]+)"/g)].map((m) => m[1]!.replaceAll("&amp;", "&")).filter((href) => href.includes("?"));
    expect(kept).toEqual(["/admin", "/admin/revenue", "/admin/subscriptions", "/admin/taxes"].map((href) => href + "?period=30d&currency=CAD"));
  });
  it("shows the count beside Operations", () => expect(html("/admin")).toMatch(/Operations<\/span>3 waiting/));
  it("marks one current page, also on the pages below it", () => {
    for (const [pathname, page] of [["/admin", "/admin"], ["/admin/studios", "/admin/studios"], ["/admin/studios/some-id", "/admin/studios"], ["/admin/subscriptions", "/admin/subscriptions"], ["/admin/leads", "/admin/leads"], ["/admin/users", "/admin/studios"], ["/admin/studios/new", "/admin/onboarding"], ["/admin/studios/some-id/offer", "/admin/onboarding"], ["/admin/payments/manual-review", "/admin/ops-alerts"], ["/admin/audit", "/admin/audit"]]) {
      expect(currentAdminPage(pathname), pathname).toBe(page);
      expect(html(pathname).match(/aria-current="page"/g), pathname).toHaveLength(1);
    }
  });
});
