import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { SettingsShell } from "@/components/settings/settings-shell";
import type { OverviewSection } from "@/lib/settings/overview";
const nav = vi.hoisted(() => ({ pathname: "/settings" }));
vi.mock("next/navigation", () => ({
  usePathname: () => nav.pathname,
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
}));
const links: { href: string; prefetch?: boolean }[] = [];
vi.mock("next/link", () => ({
  default: ({ href, prefetch, children, ...rest }: { href: string; prefetch?: boolean; children: ReactNode }) => {
    links.push({ href, prefetch });
    return createElement("a", { href, ...rest }, children);
  },
  useLinkStatus: () => ({ pending: false }),
}));
const sections: OverviewSection[] = [
  { name: "Booking & availability", links: [
    { label: "Booking link", href: "/settings/booking/link", keywords: "" },
    { label: "Booking window", href: "/settings/booking/window", keywords: "" },
  ] },
  { name: "My profile", links: [
    { label: "Personal details", href: "/settings/profile", keywords: "" },
  ] },
];
function render(pathname: string, visible = sections, reachable: {href: string; label: string}[] = []) {
  nav.pathname = pathname;
  links.length = 0;
  const props = { sections: visible, reachable, studioName: "Test studio", roleLabel: "Practitioner", children: null };
  return renderToStaticMarkup(createElement(SettingsShell, props));
}
describe("Settings category navigation", () => {
  it("defers category links but keeps the overview and active section tabs eligible for prefetch", () => {
    render("/settings/booking/window");
    expect(links.filter(link => link.prefetch === false).map(link => link.href))
      .toEqual(["/settings/booking/link", "/settings/profile"]);
    expect(links.filter(link => link.prefetch == null).map(link => link.href))
      .toEqual(["/settings", "/settings", "/settings/booking/link", "/settings/booking/window"]);
  });
  it("opens the first editor directly and marks the selected tab on a detail route", () => {
    const html = render("/settings/booking/window");
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    expect(html).toMatch(/href="\/settings\/booking\/window"[^>]*aria-current="page"/);
    expect(html).toMatch(/href="\/settings\/booking\/link"[^>]*aria-current="location"/);
    expect(html).toContain('aria-label="Settings sections"');
  });
});
