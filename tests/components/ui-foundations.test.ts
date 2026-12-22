import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

// UI0 foundations contract.
//
// This is a GUARD, not a snapshot. The repository has repeatedly shipped
// controls under 44px and controls with their focus outline removed, and each
// time the fix was pinned by a bespoke assertion naming one testid — so the
// tests encoded the fix and never the rule. These assertions encode the RULE,
// against the primitive that is supposed to guarantee it.
//
// It deliberately does NOT ban raw <button> elements elsewhere in the tree.
// 281 interactive elements are currently under the floor; migrating them is a
// later phase, and a gate that fails on day one gets disabled.

const UI_DIR = path.resolve(__dirname, "../../components/ui");
const GLOBALS_CSS = readFileSync(
  path.resolve(__dirname, "../../app/globals.css"),
  "utf8",
);

function uiSource(file: string): string {
  return readFileSync(path.join(UI_DIR, file), "utf8");
}

function codeOnly(src: string): string {
  // Strip JSX {/* */} and /* */ blocks then // lines, so the explanatory prose
  // in these files (which legitimately discusses "outline-none" and "use
  // client" when explaining what the primitives avoid) never trips a negative
  // source assertion.
  return src
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .filter((line) => !/^\s*\/\//.test(line))
    .join("\n");
}

const { createElement } = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const { Button, buttonClasses } = await import("@/components/ui/button");
const { fieldControlClass } = await import("@/components/ui/field");
const { StatusPill } = await import("@/components/ui/status-pill");
const { SectionLabel } = await import("@/components/ui/section-label");

const VARIANTS = ["primary", "secondary", "quiet", "danger"] as const;

function classAttr(markup: string): string {
  return /class="([^"]*)"/.exec(markup)?.[1] ?? "";
}

// Boolean-attribute assertions are derived from the INSTALLED renderer rather
// than assuming a serialization. React 19 emits `disabled=""`; if that ever
// changes, this follows it instead of silently going vacuous.
const DISABLED_ATTR = (() => {
  const probe = renderToStaticMarkup(
    createElement("button", { disabled: true }),
  );
  const attrs = /<button([^>]*)>/.exec(probe)?.[1]?.trim() ?? "";
  if (!attrs) {
    throw new Error("could not derive the disabled attribute serialization");
  }
  return attrs;
})();

/**
 * The rendered <button>'s attribute region with `class="..."` stripped out.
 *
 * This strip is the whole point. buttonClasses() always emits
 * `disabled:cursor-not-allowed disabled:opacity-50` — Tailwind VARIANT class
 * names — so a substring test for "disabled" against the raw markup is true for
 * every Button ever rendered, enabled or not. That is exactly how the previous
 * assertion here stayed green while claiming to prove the opposite.
 */
function buttonAttributes(markup: string): string {
  const attrs = /<button([^>]*)>/.exec(markup)?.[1] ?? "";
  return attrs.replace(/\sclass="[^"]*"/g, "");
}

/** True when the real DOM attribute is present, never inferred from CSS. */
function isDisabled(markup: string): boolean {
  return buttonAttributes(markup).includes(DISABLED_ATTR);
}

/** The rendered aria-busy value, or null when the attribute is absent. */
function ariaBusy(markup: string): string | null {
  return /aria-busy="([^"]*)"/.exec(buttonAttributes(markup))?.[1] ?? null;
}

function renderButton(props: { disabled?: boolean; pending?: boolean }): string {
  return renderToStaticMarkup(
    createElement(Button, { ...props, children: "Save" }),
  );
}

describe("Focus indicator survives forced-colors mode (proved against compiled CSS)", () => {
  // This does NOT assert a spelling. It runs the focus classes the primitives
  // actually ship through the INSTALLED Tailwind compiler and asserts on the
  // CSS that comes out — because the whole defect was that the source looked
  // correct while the emitted rule lacked the fallback.
  //
  // Mutation contract: restore `focus-visible:outline-none` in
  // components/ui/control-base.ts and this block turns red, because v4's
  // `outline-none` emits no forced-colors fallback.
  async function compile(classes: string): Promise<string> {
    const [{ default: postcss }, { default: tw }] = await Promise.all([
      import("postcss"),
      import("@tailwindcss/postcss"),
    ]);
    const base = path.resolve(__dirname, "../../");
    // `source(none)` + `@source inline(...)` keeps this to the exact candidates
    // under test instead of scanning the repo. The two @theme entries only need
    // to EXIST for the ring utilities to resolve; the assertions below are
    // about outline geometry and box-shadow, not about the colour values.
    const input = [
      '@import "tailwindcss" source(none);',
      `@source inline("${classes}");`,
      "@theme { --color-focus-ring: oklch(20.5% 0 0); --color-surface: #fff; }",
    ].join("\n");
    const out = await postcss([tw({ base })]).process(input, {
      from: path.join(base, "__focus-probe.css"),
    });
    return out.css;
  }

  it("emits a forced-colors outline fallback for the shipped Button focus classes", async () => {
    const css = await compile(buttonClasses());
    expect(css).toContain("forced-colors: active");
    // A transparent outline that forced-colors repaints in a system colour,
    // restoring a real indicator where box-shadow cannot survive.
    expect(css).toMatch(/outline:\s*2px solid transparent/);
  });

  it("emits the same fallback for every field control", async () => {
    const css = await compile(fieldControlClass());
    expect(css).toContain("forced-colors: active");
    expect(css).toMatch(/outline:\s*2px solid transparent/);
  });

});

describe("Button: press, pending and submit semantics", () => {

  it("defaults to type=button so it cannot submit a form by accident", () => {
    const markup = renderToStaticMarkup(createElement(Button, {}, "Label"));
    expect(markup).toContain('type="button"');
  });

  // disabled x pending, asserted against the RENDERED attribute in every
  // combination. `pending` is the sole in-flight guard at two migrated call
  // sites — QuickImport's "Confirm import" (disabled={zeroGroups}
  // pending={isPending}) and SaveButton (pending only, no disabled prop) — so
  // if `disabled={disabled || pending}` in button.tsx ever loses its `||
  // pending`, case 3 below is what catches it. The previous version of this
  // test could not: it matched the substring "disabled", which the
  // `disabled:` variant classes put in every Button's class attribute.
  const DISABLED_TABLE = [
    { disabled: false, pending: false, expectDisabled: false, expectBusy: null },
    { disabled: true, pending: false, expectDisabled: true, expectBusy: null },
    { disabled: false, pending: true, expectDisabled: true, expectBusy: "true" },
    { disabled: true, pending: true, expectDisabled: true, expectBusy: "true" },
  ] as const;

  for (const row of DISABLED_TABLE) {
    it(`disabled=${row.disabled} pending=${row.pending} -> disabled attribute ${row.expectDisabled ? "present" : "absent"}, aria-busy ${row.expectBusy ?? "absent"}`, () => {
      const markup = renderButton({
        disabled: row.disabled,
        pending: row.pending,
      });
      expect(
        isDisabled(markup),
        `rendered <button> attributes: ${buttonAttributes(markup).trim()}`,
      ).toBe(row.expectDisabled);
      expect(ariaBusy(markup)).toBe(row.expectBusy);
    });
  }

  it("proves the attribute check is not satisfied by the disabled:* variant classes", () => {
    // Guards the guard: an ENABLED Button still carries the substring
    // "disabled" in its class attribute. If this ever stops being true the
    // table above is testing less than it appears to.
    const enabled = renderButton({ disabled: false, pending: false });
    expect(classAttr(enabled)).toContain("disabled:");
    expect(enabled).toContain("disabled");
    expect(isDisabled(enabled)).toBe(false);
  });

});

describe("StatusPill: shape is shared, meaning is not", () => {

  it("gives every tone a distinct surface + foreground pair", () => {
    const tones = ["neutral", "info", "success", "warning", "danger"] as const;
    const seen = tones.map((tone) =>
      classAttr(
        renderToStaticMarkup(
          createElement(StatusPill, { tone, children: "x" }),
        ),
      ),
    );
    expect(new Set(seen).size).toBe(tones.length);
    for (const cls of seen) {
      expect(cls).toMatch(/bg-[a-z-]+-surface/);
      expect(cls).toMatch(/text-[a-z-]+-fg/);
    }
  });

  it.each(["status-pill.tsx", "status-tone.ts"])("%s exposes no clinical vocabulary — callers own their own state machines", (file) => {
    const code = codeOnly(uiSource(file));
    for (const domainWord of [
      "intake",
      "appointment",
      "consent",
      "allergy",
      "card_on_file",
      "no_show",
    ]) {
      expect(code.toLowerCase()).not.toContain(domainWord);
    }
  });
});

describe("SectionLabel + Skeleton", () => {

  it("SectionLabel can render real heading markup", () => {
    expect(
      renderToStaticMarkup(
        createElement(SectionLabel, { as: "h3", children: "Payments" }),
      ),
    ).toMatch(/^<h3/);
  });

});

describe("Foundations do not widen the client boundary", () => {
  it("no primitive declares 'use client'", () => {
    for (const file of readdirSync(UI_DIR)) {
      expect(uiSource(file), `${file} must stay server-compatible`).not.toMatch(
        /^\s*["']use client["']/m,
      );
    }
  });

  it("no primitive imports a browser-only or stateful React API", () => {
    for (const file of readdirSync(UI_DIR)) {
      const code = codeOnly(uiSource(file));
      for (const hook of [
        "useState",
        "useEffect",
        "useRef",
        "useTransition",
        "useFormStatus",
      ]) {
        expect(code, `${file} must not use ${hook}`).not.toContain(hook);
      }
    }
  });

  it("adds no runtime dependency — no clsx, cva, tailwind-merge or motion", () => {
    for (const file of readdirSync(UI_DIR)) {
      const code = codeOnly(uiSource(file));
      for (const dep of [
        "clsx",
        "class-variance-authority",
        "tailwind-merge",
        "framer-motion",
        "motion/react",
        "@radix-ui",
      ]) {
        expect(code, `${file} must not import ${dep}`).not.toContain(dep);
      }
    }
  });
});

describe("globals.css backs the primitives", () => {

  it("defines every semantic colour token the primitives consume", () => {
    for (const token of [
      "--color-surface:",
      "--color-surface-sunken:",
      "--color-line:",
      "--color-line-strong:",
      "--color-fg:",
      "--color-fg-muted:",
      "--color-accent:",
      "--color-accent-hover:",
      "--color-on-accent:",
      "--color-focus-ring:",
      "--color-info-surface:",
      "--color-info-fg:",
      "--color-success-surface:",
      "--color-success-fg:",
      "--color-warning-surface:",
      "--color-warning-fg:",
      "--color-danger-surface:",
      "--color-danger-fg:",
      "--color-status-neutral-surface:",
      "--color-status-neutral-fg:",
      "--color-danger-solid:",
      "--color-danger-solid-hover:",
    ]) {
      expect(GLOBALS_CSS, `${token} missing`).toContain(token);
    }
  });

  it("keeps practitioner identity colour out of the semantic token layer", () => {
    // Identity colour is DATA (a practitioner picks it); status colour is
    // meaning. They must not share an authority.
    const tokenBlock = GLOBALS_CSS.slice(
      GLOBALS_CSS.indexOf("HONE UI FOUNDATIONS"),
      GLOBALS_CSS.indexOf("--hone-duration-press"),
    );
    expect(tokenBlock).not.toMatch(/--color-practitioner|--color-service-/);
  });
});

describe("Button: a disabled or pending button does not react to a hover or a press", () => {
  // CONTROL_DISABLED only dims the control, so each variant's hover and active fills would still paint on it. Each fill utility must have a `disabled:` twin that
  // restores the RESTING value; the test derives the pairs from the rendered class list rather than naming them, so a new variant or a new fill is checked too.
  const fillUtilities = (cls: string, state: "hover" | "active") =>
    cls.split(/\s+/).filter((c) => c.startsWith(`${state}:`) && /^(hover|active):(bg|text)-/.test(c)).map((c) => c.slice(state.length + 1));

  for (const variant of VARIANTS) {
    for (const state of ["hover", "active"] as const) {
      it(`variant=${variant}: every ${state} fill has a disabled:${state} restore`, () => {
        const cls = classAttr(renderToStaticMarkup(createElement(Button, { variant, disabled: true }, "Label")));
        const utilities = fillUtilities(cls, state);
        expect(utilities.length, "the variant has a fill to restore, so the loop below is not vacuous").toBeGreaterThan(0);
        const tokens = new Set(cls.split(/\s+/));
        for (const u of utilities) {
          const restores = [...tokens].filter((t) => t.startsWith(`disabled:${state}:${u.split("-")[0]}-`));
          expect(restores.length, `${state}:${u} is cancelled for a disabled button`).toBeGreaterThan(0);
        }
      });
    }
  }

  it("a pending button takes the same restore, because pending disables it", () => {
    const html = renderToStaticMarkup(createElement(Button, { pending: true }, "Label"));
    expect(isDisabled(html)).toBe(true);
    expect(classAttr(html)).toContain("disabled:hover:bg-surface");
  });
});

describe("faked bold is off, except where emphasis is patient safety", () => {
  const css = GLOBALS_CSS.replace(/\/\*[\s\S]*?\*\//g, "");
  const CAUTION_SOURCES = [
    "app/(app)/clients/[id]/page.tsx",
    "app/(app)/clients/[id]/intake/page.tsx",
    "app/(app)/clients/[id]/_profile/tabs/HealthTab.tsx",
    "app/(app)/calendar/[id]/page.tsx",
    "app/(app)/dashboard/page.tsx",
    "app/(app)/dashboard/row-safety-lines.tsx",
  ];
  it("every light-theme rose tone a caution is painted in keeps its full weight", () => {
    expect(css).toMatch(/:where\(html\)\s*\{\s*font-synthesis-weight: none;/);
    const kept = css.match(/:where\(([^)]*)\)\s*\{\s*font-synthesis-weight: auto;/)?.[1] ?? "";
    const used = new Set(
      CAUTION_SOURCES.flatMap((f) =>
        [...readFileSync(path.resolve(__dirname, "../..", f), "utf8").matchAll(/(?<![\w:-])(?:text-rose-\d+|bg-rose-(?:50|100))(?![\w/])/g)].map((m) => m[0]),
      ),
    );
    expect(used.size).toBeGreaterThan(3);
    expect([...used].filter((c) => !kept.includes(`.${c}`))).toEqual([]);
  });
});
