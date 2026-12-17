import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
const render = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);
const read = (p: string) => readFileSync(p, "utf8");
const code = (p: string) =>
  read(p)
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
describe("UI-R02 Card: one surface", () => {
  it("padded is opt-out, so a divided list keeps its own geometry", () => {
    expect(render(createElement(Card, { children: "x" }))).toMatch(/px-5 py-4/);
    expect(render(createElement(Card, { padded: false, children: "x" }))).not.toMatch(/px-5 py-4/);
  });
  it("renders a semantic element when asked", () => {
    expect(render(createElement(Card, { as: "ul", children: "x" }))).toMatch(/^<ul/);
  });
});
describe("UI-R02 PageHeader: heading DEPTH is a property of the page, not the primitive", () => {
  it("defaults to h1 — /notifications has no ancestor heading and relies on it", () => {
    const html = render(createElement(PageHeader, { title: "Notifications" }));
    expect(html).toMatch(/<h1[^>]*>Notifications<\/h1>/);
  });
  it("renders the level it is given", () => {
    const html = render(createElement(PageHeader, { title: "Your data", headingLevel: 2 }));
    expect(html).toMatch(/<h2[^>]*>Your data<\/h2>/);
    expect(html).not.toMatch(/<h1/);
  });
  it("the level changes the OUTLINE and not the typography", () => {
    const asH1 = render(createElement(PageHeader, { title: "T" }));
    const asH2 = render(createElement(PageHeader, { title: "T", headingLevel: 2 }));
    const cls = (html: string) => /class="([^"]*)"[^>]*>T</.exec(html)?.[1];
    expect(cls(asH2)).toBe(cls(asH1));
    expect(cls(asH1)).toContain("text-3xl");
  });
  it("/notifications PageHeader takes the default h1 — nothing above it supplies one", () => {
    const src = code("app/(app)/notifications/page.tsx");
    expect(src).toMatch(/<PageHeader\s+title="Notifications"/);
    expect(code("app/(app)/layout.tsx")).not.toMatch(/<h1/);
  });
  it("the notifications EMPTY STATE actually adopts the heading API", () => {
    const src = code("app/(app)/notifications/page.tsx");
    expect(src).toMatch(/headingLevel=\{2\}/);
    const html = render(
      createElement(EmptyState, {
        title: "No notifications yet.",
        description: "d",
        headingLevel: 2,
      }),
    );
    expect(html).toMatch(/<h2[^>]*>No notifications yet\.<\/h2>/);
  });
});
describe("UI-R02 EmptyState: an empty state must say what fills it", () => {
  it("description is a REQUIRED prop, not an optional one", () => {
    const src = read("components/ui/empty-state.tsx");
    expect(src).toMatch(/description: ReactNode;/);
    expect(src).not.toMatch(/description\?: ReactNode;/);
  });
  it("headingLevel=2 renders a real h2", () => {
    const html = render(
      createElement(EmptyState, { title: "Nothing here", description: "d", headingLevel: 2 }),
    );
    expect(html).toMatch(/<h2[^>]*>Nothing here<\/h2>/);
  });
  it("headingLevel=3 renders a real h3", () => {
    const html = render(
      createElement(EmptyState, { title: "Nothing here", description: "d", headingLevel: 3 }),
    );
    expect(html).toMatch(/<h3[^>]*>Nothing here<\/h3>/);
  });
  it("OMITTING headingLevel preserves the non-heading <p> exactly", () => {
    const html = render(createElement(EmptyState, { title: "Nothing here", description: "d" }));
    expect(html).toMatch(/<p[^>]*>Nothing here<\/p>/);
    expect(html).not.toMatch(/<h[1-6]/);
  });
  it("the level changes the OUTLINE and not the typography", () => {
    const asP = render(createElement(EmptyState, { title: "T", description: "d" }));
    const asH2 = render(createElement(EmptyState, { title: "T", description: "d", headingLevel: 2 }));
    const cls = (html: string) => /class="([^"]*)"[^>]*>T</.exec(html)?.[1];
    expect(cls(asH2)).toBe(cls(asP));
    expect(cls(asP)).toContain("text-sm font-medium text-fg");
  });
  it("h1 and malformed levels are unrepresentable — the TYPE is the guard", () => {
    const src = read("components/ui/empty-state.tsx");
    expect(src).toMatch(/headingLevel\?: 2 \| 3 \| 4 \| 5 \| 6;/);
    expect(src).not.toMatch(/headingLevel\?: number/);
  });
  it("stays server-safe and dependency-free after the change", () => {
    const src = code("components/ui/empty-state.tsx");
    expect(src).not.toMatch(/^\s*["']use client["']/m);
    for (const hook of ["useState", "useEffect", "useRef", "useTransition"]) {
      expect(src).not.toContain(hook);
    }
    expect(src).not.toMatch(/window\.|document\.|navigator\./);
    const imports = src.match(/^import .*$/gm) ?? [];
    expect(imports).toHaveLength(2);
    expect(imports.join(" ")).toContain('from "react"');
    expect(imports.join(" ")).toContain('from "./control-base"');
  });
});
