import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { Button, buttonClasses } from "@/components/ui/button";
import {
  LEAF_CONTROL_PRESS,
  PRESS_TRANSITION
} from "@/components/ui/control-base";
const render = (el: Parameters<typeof renderToStaticMarkup>[0]) =>
  renderToStaticMarkup(el);
const read = (p: string) => readFileSync(p, "utf8");
function code(path: string): string {
  return read(path)
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
}
const attrs = (markup: string): string =>
  (/<button([^>]*)>/.exec(markup)?.[1] ?? "").replace(/class="[^"]*"/, "");
const isDisabled = (markup: string): boolean => /(^|\s)disabled(=|\s|$)/.test(attrs(markup));
const VARIANTS = ["primary", "secondary", "quiet", "danger"] as const;
describe("UI-R01 press acknowledgement: the state the app was missing", () => {
  it("EVERY Button family's PRESSED colour differs from its HOVER colour", () => {
    for (const variant of VARIANTS) {
      const cls = buttonClasses({ variant });
      const hover = /hover:bg-([a-z0-9-]+)/.exec(cls)?.[1];
      const active = /active:bg-([a-z0-9-]+)/.exec(cls)?.[1];
      expect(hover, `variant=${variant} must have a hover colour`).toBeTruthy();
      expect(active, `variant=${variant} must have an active colour`).toBeTruthy();
      expect(
        active,
        `variant=${variant} presses to "${active}" but already hovers to "${hover}". ` +
          `With prefers-reduced-motion the scale is suppressed, so a hovering ` +
          `mouse user gets NO press feedback at all.`,
      ).not.toBe(hover);
    }
  });
  it("EVERY Button family supplies the colour the leaf layer does not", () => {
    for (const variant of VARIANTS) {
      expect(
        render(createElement(Button, { variant }, "Go")),
        `variant=${variant} must carry its own active: colour — it is all that ` +
          `remains when prefers-reduced-motion drops the scale`,
      ).toMatch(/active:bg-/);
    }
  });
  it("the press marker is emitted exactly once on a Button", () => {
    expect(LEAF_CONTROL_PRESS).toContain(PRESS_TRANSITION);
    const occurrences = render(createElement(Button, {}, "Go")).split(PRESS_TRANSITION).length - 1;
    expect(occurrences).toBe(1);
  });
  it("the press transition animates the property Tailwind ACTUALLY emits — `scale`", () => {
    const css = read("app/globals.css");
    const block = css.slice(
      css.indexOf(".hone-transition-press,"),
      css.indexOf(".hone-transition-press {"),
    );
    const props = /transition-property:([^;]*);/.exec(block)?.[1] ?? "";
    expect(props, "no transition-property found in the shared marker block").not.toBe("");
    const listed = props.split(",").map((x) => x.trim());
    expect(listed).toContain("scale");
    expect(listed).toContain("transform");
  });
  it("reduced motion still collapses the shared markers to 1ms, not 0", () => {
    const css = read("app/globals.css");
    expect(css).toMatch(/prefers-reduced-motion: reduce/);
    expect(css).toMatch(/transition-duration:\s*1ms/);
  });
});
describe("UI-R01 pending: visible, guarded, and geometry-stable", () => {
  it("KEEPS the accessible name while busy — the label is not aria-hidden", () => {
    const html = render(createElement(Button, { pending: true }, "Export data"));
    const labelSpan = /<span class="opacity-0"[^>]*>/.exec(html)?.[0] ?? "";
    expect(labelSpan, "the label span must exist and be plain").not.toBe("");
    expect(labelSpan).not.toContain("aria-hidden");
    expect((html.match(/aria-hidden/g) ?? []).length).toBe(1);
  });
  it("marks itself busy and disables itself, so a double submit is impossible", () => {
    const html = render(createElement(Button, { pending: true }, "Save"));
    expect(html).toContain('aria-busy="true"');
    expect(isDisabled(html)).toBe(true);
    expect(html).toContain('data-pending="true"');
  });
  it("is pressable and not busy when idle", () => {
    const html = render(createElement(Button, {}, "Save"));
    expect(html).not.toContain("aria-busy");
    expect(isDisabled(html)).toBe(false);
    expect(html).toContain("disabled:");
    expect(html).not.toContain('data-pending-mark="true"');
  });
});
describe("UI-R01 PendingButton: the leaf that owns useFormStatus", () => {
  const src = code("components/pending-button.tsx");
  it("is a client leaf", () => {
    expect(read("components/pending-button.tsx").trimStart().startsWith('"use client"')).toBe(true);
  });
  it("imports nothing beyond the hook and the primitive — it is a leaf", () => {
    const imports = src.match(/^import .*$/gm) ?? [];
    expect(imports.length).toBeLessThanOrEqual(3);
  });
});
describe("UI-R01 proof surface: the migrated controls", () => {
  const tracking = code("app/(app)/settings/tracking/TrackingProviderForm.tsx");
  it("the destructive action cannot race the save it sits beside", () => {
    expect(tracking).toMatch(/variant="danger"[\s\S]{0,200}disabled=\{pending\}/);
  });
});
