// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { contrastRatio } from "@/lib/email/render/contrast";
import { DESIGN_KEYS } from "@/lib/email/render/types";
import { renderPreview } from "@/lib/email/render/preview";
import { TEMPLATE_KEYS } from "@/lib/email/render/registry";
import type { HexColor } from "@/lib/email/render/types";

const studio = { name: "Northside Electrolysis", timezone: "America/Toronto", address: "1 Main St", contactEmail: "desk@northside.example", treatmentTime: true };

type Rules = Array<{ selectors: string[]; color?: string; background?: string }>;
function rulesFrom(css: string): Rules {
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, sel, body]) => ({
    selectors: sel.split(",").map((s) => s.trim()),
    color: /(?:^|[;\s])color:\s*(#[0-9A-Fa-f]{6}) !important/.exec(body)?.[1],
    background: /background:\s*(#[0-9A-Fa-f]{6}) !important/.exec(body)?.[1],
  }));
}
const weight = (s: string) => (s.match(/[.[]/g)?.length ?? 0) * 100 + (s.match(/(?:^|\s)[a-z][a-z0-9]*/g)?.length ?? 0);
function forced(el: Element, rules: Rules, prop: "color" | "background"): string | null {
  let best: { value: string; w: number } | null = null;
  for (const r of rules) for (const s of r.selectors) {
    const value = r[prop];
    if (value && el.matches(s) && (!best || weight(s) >= best.w)) best = { value, w: weight(s) };
  }
  return best?.value ?? null;
}
const inline = (el: Element, prop: string) => new RegExp(`(?:^|;)\\s*${prop}:\\s*(#[0-9A-Fa-f]{6})`).exec(el.getAttribute("style") ?? "")?.[1] ?? null;

function unreadable(html: string, dark: "media" | "outlook"): string[] {
  const style = /<style>([\s\S]*?)<\/style>/.exec(html)![1];
  const css = dark === "media"
    ? /@media \(prefers-color-scheme: dark\) \{([\s\S]*?\})\s*\}/.exec(style)![1]
    : style.slice(style.indexOf("[data-ogsb]"));
  const doc = new DOMParser().parseFromString(html, "text/html");
  if (dark === "outlook") { doc.documentElement.setAttribute("data-ogsc", ""); doc.documentElement.setAttribute("data-ogsb", ""); }
  const rules = rulesFrom(css);
  const up = (el: Element, prop: "color" | "background"): string => {
    for (let e: Element | null = el; e; e = e.parentElement) {
      const v = forced(e, rules, prop) ?? inline(e, prop);
      if (v) return v;
    }
    return prop === "color" ? "#000000" : "#FFFFFF";
  };
  const bad: string[] = [];
  const walker = doc.createTreeWalker(doc.querySelector(".hone-card")!, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const text = walker.currentNode.textContent!.trim();
    const el = walker.currentNode.parentElement!;
    if (!text) continue;
    const [fg, bg] = [up(el, "color"), up(el, "background")];
    if (contrastRatio(fg as HexColor, bg as HexColor) < 4.5) bad.push(`${fg} on ${bg}: ${text.slice(0, 40)}`);
  }
  return bad;
}

describe("every email stays readable in dark mode", () => {
  for (const designKey of DESIGN_KEYS) for (const dark of ["media", "outlook"] as const) {
    it.each([undefined, "#F6E7A1", "#1F3B5B"])(`${designKey}, ${dark}, brand colour %s`, (primaryColor) => {
      const bad = TEMPLATE_KEYS.flatMap((templateKey) => {
        const { html } = renderPreview({ templateKey, designKey, source: "studio", studio, test: false, assetOrigin: null, branding: primaryColor ? { designKey, primaryColor: primaryColor as HexColor } : undefined });
        return unreadable(html, dark).map((b) => `${templateKey}: ${b}`);
      });
      expect(bad).toEqual([]);
    });
  }
  it("positive control: the check sees unreadable text", () => {
    const html = `<style>@media (prefers-color-scheme: dark) { .hone-card p { color: #E8ECEA !important; } }</style><table class="hone-card"><tr><td style="background:#FFFFFF"><p>Hi</p></td></tr></table>`;
    expect(unreadable(html, "media")).toHaveLength(1);
  });
});
