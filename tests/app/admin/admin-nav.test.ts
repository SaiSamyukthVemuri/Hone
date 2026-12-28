import { readdirSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
const at = vi.hoisted(() => ({ path: "/admin" }));
vi.mock("next/navigation", () => ({ usePathname: () => at.path }));
import { AdminNav, currentAdminPage } from "@/app/admin/admin-nav";

const html = (pathname: string) => { at.path = pathname; return renderToStaticMarkup(createElement(AdminNav, null, null)); };
const links = [...html("/admin").matchAll(/href="([^"]+)"/g)].map((m) => m[1]);

describe("the admin navigation", () => {
  it("every entry opens a page that exists", () => {
    const pages = (dir: string): string[] => readdirSync(path.resolve(__dirname, "../../../app", dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? pages(dir + "/" + e.name) : e.name === "page.tsx" ? ["/" + dir] : []));
    const real = pages("admin");
    for (const href of links) expect(real).toContain(href);
  });
  it("marks one current page, also on the pages below it", () => {
    for (const [pathname, page] of [["/admin", "/admin"], ["/admin/studios", "/admin/studios"], ["/admin/studios/some-id", "/admin/studios"], ["/admin/subscriptions", "/admin/subscriptions"], ["/admin/leads", "/admin/leads"], ["/admin/studios/new", "/admin/onboarding"], ["/admin/studios/some-id/offer", "/admin/onboarding"], ["/admin/payments/manual-review", "/admin/ops-alerts"], ["/admin/audit", "/admin/audit"]]) {
      expect(currentAdminPage(pathname), pathname).toBe(page);
      expect(html(pathname).match(/aria-current="page"/g), pathname).toHaveLength(1);
    }
  });
});
