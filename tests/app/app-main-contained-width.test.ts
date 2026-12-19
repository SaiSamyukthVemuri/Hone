import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { WAITLIST_PATH } from "@/lib/waitlist/paths";
const route = vi.hoisted(() => ({ pathname: "/" }));
vi.mock("next/navigation", () => ({ usePathname: () => route.pathname }));
const { AppMain } = await import("@/app/(app)/AppMain");
function layoutAt(pathname: string) {
  route.pathname = pathname;
  const html = renderToStaticMarkup(AppMain({ children: null }) as React.ReactElement);
  return { width: /data-width="([^"]+)"/.exec(html)?.[1], wideColumn: html.includes("max-w-[86rem]") };
}
describe("AppMain: which pages get the wider contained column", () => {
  const CONTAINED = ["/dashboard", "/records", WAITLIST_PATH, "/settings/messages/email-templates"];
  for (const path of CONTAINED) {
    it(`${path} is contained and wide-columned (also with a trailing slash)`, () => {
      expect(layoutAt(path)).toEqual({ width: "contained", wideColumn: true });
      expect(layoutAt(`${path}/`)).toEqual({ width: "contained", wideColumn: true });
    });
  }
  it("the client directory uses the reference 1290px wrap with 34px vertical padding", () => {
    for (const path of ["/clients", "/clients/"]) {
      route.pathname = path;
      const html = renderToStaticMarkup(AppMain({ children: null }) as React.ReactElement);
      expect(html).toContain("max-w-[1290px]");
      expect(html).toContain('data-width="contained"');
      expect(html).not.toContain("max-w-[86rem]");
    }
  });
  it("the calendar is full width, not the contained column", () => {
    expect(layoutAt("/calendar")).toEqual({ width: "full", wideColumn: false });
  });
  it.each(["/settings", "/settings/", "/settings/services", "/settings/payments/fees"])(
    "%s shares the standard width with Notifications",
    (path) => expect(layoutAt(path)).toEqual(layoutAt("/notifications")),
  );
  it("a similarly named path keeps the normal width", () => {
    expect(layoutAt("/settings-help")).toEqual({ width: "contained", wideColumn: false });
  });
  it("a detail page keeps the default column", () => {
    expect(layoutAt("/records/print")).toEqual({ width: "contained", wideColumn: false });
    expect(layoutAt("/clients/new")).toEqual({ width: "contained", wideColumn: false });
    expect(layoutAt("/clients/groups")).toEqual({ width: "contained", wideColumn: false });
    expect(layoutAt("/clients/some-client-id/edit")).toEqual({ width: "contained", wideColumn: false });
  });
  it("the client profile uses the approved 1200px profile column (the reference final CSS: .profile{max-width:1200px})", () => {
    route.pathname = "/clients/some-client-id";
    const html = renderToStaticMarkup(AppMain({ children: null }) as React.ReactElement);
    expect(html).toContain("max-w-[1200px]");
    expect(html).toContain('data-width="contained"');
  });
});
