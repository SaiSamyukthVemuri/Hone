import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";

import { Button, buttonClasses } from "@/components/ui/button";
import {
  LEAF_CONTROL_PRESS,
  PRESS_TRANSITION
} from "@/components/ui/control-base";

// UI-R01 — the interaction foundations, proved structurally.
//
// WHAT THIS FILE IS FOR, AND WHAT IT DELIBERATELY IS NOT
// -----------------------------------------------------
// These are SOURCE-CONTRACT proofs: they prove what the primitives SAY.
// Timing — CLICK_TO_ACK and CLICK_TO_VISIBLE_PENDING — is proved in the
// browser, in e2e/perceived-speed.spec.ts, because a millisecond claim made by
// a string comparison would be a lie. This file's job is the half a browser
// test is bad at: that every variant carries the vocabulary, that no call site
// can quietly opt out, and that the geometry contract is structural rather
// than a matter of review discipline.

const render = (el: Parameters<typeof renderToStaticMarkup>[0]) =>
  renderToStaticMarkup(el);
const read = (p: string) => readFileSync(p, "utf8");

/**
 * A file's EXECUTABLE text: line comments, block comments and JSX comments
 * stripped.
 *
 * Every source assertion below goes through this, and the first draft of this
 * file is why. Asserting `not.toContain("<button")` against raw source failed
 * on the migrated files — because the migration comments EXPLAIN what was
 * removed and therefore quote it. The same trap the repo already documented
 * for the `--linked` scan in tests/scripts/db-harness-guardrails.test.ts:
 * comments may name the very thing the rule forbids.
 */
function code(path: string): string {
  return read(path)
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
}

/** The rendered <button ...> attribute text, without its class list. */
const attrs = (markup: string): string =>
  (/<button([^>]*)>/.exec(markup)?.[1] ?? "").replace(/class="[^"]*"/, "");

/**
 * The disabled ATTRIBUTE, never the substring.
 *
 * An enabled Button still carries "disabled" in its class attribute, via
 * `disabled:cursor-not-allowed disabled:opacity-50`. ui-foundations.test.ts
 * documents this exact trap; repeating the substring check here would have
 * made the idle-state proof vacuous.
 */
const isDisabled = (markup: string): boolean => /(^|\s)disabled(=|\s|$)/.test(attrs(markup));

const VARIANTS = ["primary", "secondary", "quiet", "danger"] as const;

describe("UI-R01 press acknowledgement: the state the app was missing", () => {

  // ── The vocabulary, after the architecture correction ────────────────────
  //
  // There is NO universal press class, and these guards no longer pretend to
  // establish one. Three attempts each traded one requirement for another —
  // `scale` and `opacity` both created a stacking context, a background change
  // fixed that and broke contrast on filled controls, and removing the
  // background from the leaf layer removed reduced-motion feedback.
  //
  // WHAT THESE GUARDS DELIBERATELY NO LONGER CLAIM: an earlier version held a
  // blacklist of stacking-context-creating CSS properties and called it
  // exhaustive. It was not (clip-path, mask, container-type,
  // view-transition-name and z-index were all absent), and more importantly a
  // property blacklist CANNOT prove that arbitrary future CSS is safe for blind
  // adoption. That is not a gap to widen — it is a claim to withdraw. These
  // guards now pin the CONTRACTS WE ACTUALLY SHIP, and nothing beyond them.

  it("EVERY Button family's PRESSED colour differs from its HOVER colour", () => {
    // THE GUARD THAT SHOULD HAVE EXISTED. Its predecessor asserted only that an
    // `active:bg-*` was PRESENT — a class exists — when the property is that
    // PRESSING PRODUCES A VISIBLE CHANGE. It could not tell `active:bg-X` from
    // `hover:bg-X`, so it passed while primary and danger both repeated their
    // hover fill and a mouse user under prefers-reduced-motion saw nothing:
    // the tactile scale is suppressed, and the colour was already painted.
    //
    // Touch was never affected — :hover does not fire there — which is exactly
    // why the overlap survived until a reduced-motion proof looked for it.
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
    // This is the guard that makes the leaf layer safe to use: under reduced
    // motion the scale is a no-op, so the family's active colour is the ENTIRE
    // acknowledgement. A variant without one would be silent on press for
    // reduced-motion users.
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
    // THIS GUARD WAS VACUOUS AND REVIEW CAUGHT IT.
    //
    // It asserted the transition-property list contained `transform`. But
    // Tailwind v4 compiles `active:scale-[0.98]` to the STANDALONE `scale:`
    // property — the compiled stylesheet emits
    //   active\:scale-\[0\.98\]:active{scale:.98}
    // — so `transform` is not the property that needs transitioning, and
    // deleting `scale` from the list (the exact regression this exists to
    // catch) left the guard green. Proven by mutation before this rewrite.
    //
    // It now asserts the load-bearing property. `transform` is asserted too,
    // because the list carries it deliberately for any call site that sets a
    // transform directly — but it is no longer a stand-in for `scale`.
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

describe("UI-R01 spinner: one spinner, stable box, legible when still", () => {

  it("ships no third-party package", () => {
    const src = code("components/ui/spinner.tsx");
    expect(src).not.toMatch(/from "(clsx|tailwind-merge|cva|class-variance-authority|framer-motion)"/);
  });
});

describe("UI-R01 pending: visible, guarded, and geometry-stable", () => {

  it("KEEPS the accessible name while busy — the label is not aria-hidden", () => {
    // Caught by review: the first draft hid the label from the a11y tree, so
    // the button's accessible name collapsed to empty for exactly as long as it
    // was aria-busy. "Busy" about a control that no longer says what it is.
    //
    // Asserting `toContain("Export data")` above does NOT catch this — the text
    // is in the DOM either way. The property is whether it is EXPOSED, so that
    // is what this asserts: the label span carries no aria-hidden, and the only
    // hidden thing is the decorative mark.
    const html = render(createElement(Button, { pending: true }, "Export data"));
    const labelSpan = /<span class="opacity-0"[^>]*>/.exec(html)?.[0] ?? "";
    expect(labelSpan, "the label span must exist and be plain").not.toBe("");
    expect(labelSpan).not.toContain("aria-hidden");
    // Exactly one aria-hidden in the pending markup: the spinner.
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
    // The ATTRIBUTE, not the substring — an enabled Button's class list
    // contains "disabled:" by design.
    expect(isDisabled(html)).toBe(false);
    expect(html).toContain("disabled:"); // guards the guard
    expect(html).not.toContain('data-pending-mark="true"');
  });

});

describe("UI-R01 PendingButton: the leaf that owns useFormStatus", () => {
  const src = code("components/pending-button.tsx");

  it("is a client leaf", () => {
    // RAW source: the directive is not a comment and must be the first thing
    // in the file.
    expect(read("components/pending-button.tsx").trimStart().startsWith('"use client"')).toBe(true);
  });

  it("imports nothing beyond the hook and the primitive — it is a leaf", () => {
    const imports = src.match(/^import .*$/gm) ?? [];
    // The hook, the primitive, and the GET-form pending flag (HON-109): a GET form has no action for useFormStatus to read, so it shares its own.
    expect(imports.length).toBeLessThanOrEqual(3);
  });
});

describe("UI-R01 proof surface: the migrated controls", () => {
  const tracking = code("app/(app)/settings/tracking/TrackingProviderForm.tsx");

  it("the destructive action cannot race the save it sits beside", () => {
    expect(tracking).toMatch(/variant="danger"[\s\S]{0,200}disabled=\{pending\}/);
  });

});
