// @vitest-environment jsdom
import { buttonClasses } from "@/components/ui/button";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { beforeAll, describe, expect, it } from "vitest";
import type { AtRule, Declaration, Root, Rule } from "postcss";

// Compiled through Tailwind, because that is what a browser is served.
let css: Root;
const source = readFileSync("app/motion.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

beforeAll(async () => {
  const [{ default: postcss }, { default: tailwind }] = await Promise.all([import("postcss"), import("@tailwindcss/postcss")]);
  const input = readFileSync("app/globals.css", "utf8")
    .replace('@import "tailwindcss";', '@import "tailwindcss" source(none);')
    .replace('@import "./motion.css";', '@import "./motion.css";\n@source inline("transition transition-colors");');
  css = (await postcss([tailwind({ base: process.cwd(), optimize: false })]).process(input, { from: path.resolve("app/__probe.css") })).root as Root;
}, 60_000);

const around = (node: { parent?: unknown }): string => {
  const out: string[] = [];
  for (let p = node.parent as AtRule | undefined; p && p.type as string !== "root"; p = p.parent as AtRule | undefined) {
    if (p.type === "atrule") out.push(`@${p.name} ${p.params}`);
  }
  return out.join(" ");
};
const flat = (s: string) => s.replace(/\s+/g, " ").trim();
const declared = (prop: string) => {
  const found: Array<{ value: string; selector: string; at: string }> = [];
  css.walkDecls(prop, (d: Declaration) => {
    found.push({ value: flat(d.value), selector: flat((d.parent as Rule).selector ?? ""), at: around(d) });
  });
  return found;
};
const rule = (test: (r: Rule) => boolean): Rule => {
  let hit: Rule | undefined;
  css.walkRules((r) => { if (!hit && test(r)) hit = r; });
  if (!hit) throw new Error("rule not found");
  return hit;
};
const value = (r: Rule, prop: string) => flat(r.nodes.find((n): n is Declaration => n.type === "decl" && n.prop === prop)?.value ?? "");
const controls = () => rule((r) => r.selector.includes("a[href]") && r.selector.includes("summary"));

describe("one scale", () => {
  it("three durations, and every bare transition utility resolves to the UI duration", () => {
    const token = (n: string) => declared(`--hone-duration-${n}`).find((d) => d.at === "")!.value;
    expect([token("press"), token("ui"), token("overlay")]).toEqual(["32ms", "48ms", "64ms"]);
    expect(declared("--default-transition-duration")[0]!.value).toBe("var(--hone-duration-ui)");
    expect(declared("--default-transition-timing-function")[0]!.value).toBe("ease-out");
    const util = rule((r) => r.selector === ".transition");
    expect(value(util, "transition-duration")).toContain("var(--default-transition-duration)");
    expect(value(util, "transition-property").split(", ")).toEqual(expect.arrayContaining(["scale", "translate", "rotate"]));
  });
  it("the layer invents no other duration", () => {
    const own = source.replace(/\.marketing-surface \{[^}]*\}/, "");
    expect((own.match(/(?<![\w.-])[\d.]+m?s\b/g) ?? []).filter((d) => d !== "0s")).toEqual([]);
  });
  it("the public website keeps Tailwind's own defaults", () => {
    const at = (prop: string) => declared(prop).find((d) => d.selector === ".marketing-surface")!.value;
    expect([at("--hone-duration-press"), at("--hone-duration-ui"), at("--hone-duration-overlay")]).toEqual(["120ms", "180ms", "240ms"]);
    expect(at("--default-transition-duration")).toBe("150ms");
    expect(at("--default-transition-timing-function")).toBe("cubic-bezier(0.4, 0, 0.2, 1)");
  });
  it("reduced motion turns all three down to 1ms, and leaves the public website to its own rules", () => {
    for (const [name, ms] of [["press", "120ms"], ["ui", "180ms"], ["overlay", "240ms"]] as const) {
      const reduced = declared(`--hone-duration-${name}`).filter((d) => d.at.includes("prefers-reduced-motion: reduce"));
      expect(reduced.map((d) => [d.selector, d.value])).toEqual([[":root", "1ms"], [".marketing-surface", ms]]);
    }
  });
});

describe("base rules for controls", () => {
  const reached = (el: Element) => el.matches(flat(controls().selector));
  const matches = (html: string) => {
    document.body.innerHTML = html;
    return reached(document.querySelector("[data-t]")!);
  };
  it("sit in the base layer, off paper, and list the property Tailwind really emits for a press", () => {
    expect(around(controls())).toBe("@media not print @layer base");
    expect(value(controls(), "transition-property").split(", ")).toContain("scale");
    expect(value(controls(), "transition-duration")).toBe("var(--hone-duration-ui)");
  });
  it.each([
    ["a link", '<a data-t href="/x">x</a>'],
    ["a button", "<button data-t>x</button>"],
    ["a summary", "<details><summary data-t>x</summary></details>"],
    ["a tab", '<div data-t role="tab">x</div>'],
    ["a standalone switch", '<input data-t type="checkbox" role="switch">'],
    ["a switch row", '<label data-t><input type="checkbox" role="switch">x</label>'],
    ["a radio tile", '<label data-t><input type="radio">x</label>'],
  ])("reach %s", (_, html) => expect(matches(html)).toBe(true));
  it.each([
    ["plain text", "<p data-t>x</p>"],
    ["a card", '<div data-t class="rounded-lg border">x</div>'],
    ["an anchor that goes nowhere", "<a data-t>x</a>"],
    ["the label of a text field", '<label data-t>Name <input type="text"></label>'],
    ["a busy switch row", '<label data-t><input type="checkbox" aria-disabled="true" aria-busy="true"></label>'],
    ["a disabled option", '<label data-t><input type="radio" disabled></label>'],
    ["a closed menu", '<div inert><button data-t>x</button></div>'],
    ["a disabled button", "<button data-t disabled>x</button>"],
    ["an aria-disabled link", '<a data-t href="/x" aria-disabled="true">x</a>'],
    ["the public website", '<div class="marketing-surface"><button data-t>x</button></div>'],
    ["the calendar's drag surface and appointment blocks", '<button data-t class="absolute inset-0">x</button>'],
    ["a drag handle", '<button data-t class="touch-none">x</button>'],
    ["something draggable", '<button data-t draggable="true">x</button>'],
    ["something moved by an inline transform", '<button data-t style="transform:translateY(4px)">x</button>'],
    ["the same, after another style", '<button data-t style="top: 0px; transform: none;">x</button>'],
  ])("leave %s alone", (_, html) => expect(matches(html)).toBe(false));
  // A control placed over something else is transparent, so a pressed fill on it hides
  // what lies below: on a dashboard row that is the allergy and caution words.
  it("leave every positioned link, button and summary of the app alone, in whatever way its class is written", () => {
    const placed: string[] = [];
    const files = ["app", "components"].flatMap((dir) => readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".tsx")).map((f) => path.join(dir, f)));
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      if (!/absolute|fixed/.test(text)) continue;
      const code = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
      const named = new Map<string, ts.Expression>();
      const strings = (node: ts.Node, seen: readonly string[] = []): string[] => {
        if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node)) return [node.text];
        if (ts.isIdentifier(node) && named.has(node.text) && !seen.includes(node.text)) return strings(named.get(node.text)!, [...seen, node.text]);
        const out: string[] = [];
        node.forEachChild((child) => { out.push(...strings(child, seen)); });
        return out;
      };
      const each = (node: ts.Node, visit: (n: ts.Node) => void): void => { visit(node); node.forEachChild((child) => each(child, visit)); };
      each(code, (n) => { if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer) named.set(n.name.text, n.initializer); });
      each(code, (n) => {
        if (!ts.isJsxOpeningElement(n) && !ts.isJsxSelfClosingElement(n)) return;
        const attributes = n.attributes.properties.filter(ts.isJsxAttribute);
        const role = attributes.find((a) => a.name.getText() === "role")?.initializer?.getText() ?? "";
        if (!/^(a|button|summary|label)$|(Link|Button)$/.test(n.tagName.getText()) && !/button|tab"/.test(role)) return;
        const at = `${file}:${code.getLineAndCharacterOfPosition(n.getStart()).line + 1}`;
        for (const a of attributes) {
          if (!a.initializer) continue;
          if (a.name.getText() === "style" && /position:\s*["'](absolute|fixed)/.test(a.initializer.getText())) placed.push(`${at} style`);
          if (!/class(Name)?$/i.test(a.name.getText())) continue;
          for (const c of strings(a.initializer).join(" ").split(/\s+/)) {
            const [, variants, form] = /^((?:[^\s:[\]]+:|\[[^\]]*\]:)*)(!?(?:absolute|fixed|\[position:(?:absolute|fixed)\])!?)$/.exec(c) ?? [];
            if (form && !/(before|after|file|marker|placeholder|backdrop):|&/.test(variants!)) placed.push(`${at} ${c}`);
          }
        }
      });
    }
    const forms = new Set(placed.map((p) => p.split(" ").at(-1)!));
    expect([...forms]).toEqual(expect.arrayContaining(["absolute", "absolute!"]));
    const filled = placed.filter((p) => {
      const around = document.createElement("div");
      around.className = p.startsWith("app/_components/marketing/") ? "marketing-surface" : "";
      const link = around.appendChild(document.createElement("a"));
      link.href = "/x";
      link.className = p.split(" ").at(-1)!;
      return reached(link);
    });
    expect(filled).toEqual([]);
  }, 30_000);
  it("the grey iOS tap flash is off", () => {
    expect(declared("-webkit-tap-highlight-color").map((d) => d.value)).toEqual(["transparent"]);
  });
  it("a press scales only when motion is welcome", () => {
    const scaled = declared("scale").filter((d) => d.at.includes("@layer base"));
    expect(scaled).toHaveLength(1);
    expect(scaled[0]!.value).toBe("0.98");
    expect(scaled[0]!.at).toContain("prefers-reduced-motion: no-preference");
  });
  it("protects 44px touch targets and restores the normal box when pending", () => {
    expect(buttonClasses().split(" ")).toContain("pointer-coarse:scale-none");
    const pending = rule((r) => r.selector.includes(".hone-press-target:is(") && r.selector.includes("data-link-pending"));
    expect(pending.selector).toContain(":disabled");
    expect(pending.selector).toContain("aria-busy");
    expect(value(pending, "transition-property").split(", ")).toContain("opacity");
    expect(value(pending, "transition-property").split(", ")).not.toContain("scale");
  });
});

describe("a keyboard user's focus ring", () => {
  it("is there on the first frame of every shared control, not faded in with its shadow", () => {
    const eased = declared("transition-duration").filter((d) => /^\.hone-transition-(press|ui)$/.test(d.selector) && d.at === "").map((d) => d.selector);
    expect(eased.sort()).toEqual([".hone-transition-press", ".hone-transition-ui"]);
    const instant = rule((r) => r.selector.includes(".hone-transition-ui:focus-visible"));
    expect(instant.selector).toContain(".hone-transition-press:focus-visible");
    expect(value(instant, "transition-duration")).toBe("0s");
    expect(around(instant)).toBe("");
  });
});

describe("a layer that opens", () => {
  const ruleOf = (d: Declaration): string => {
    let p: unknown = d.parent;
    while (p && (p as Rule).type !== "rule") p = (p as Rule).parent;
    return flat((p as Rule | undefined)?.selector ?? "");
  };
  const entering = (prop: string) => {
    const found: Array<{ selector: string }> = [];
    css.walkDecls(prop, (d) => { if (around(d).includes("@starting-style") && /data-motion|dialog/.test(ruleOf(d))) found.push({ selector: ruleOf(d) }); });
    return found;
  };
  it("never enters smaller than it is, so a 44px control inside is 44px from its first frame", () => {
    expect(entering("opacity").length).toBeGreaterThanOrEqual(2);
    expect(entering("scale").map((d) => d.selector)).toEqual([]);
  });
  it("only a side drawer and a notice travel in: a dialog, sheet or menu is where it will stay before it can be pressed", () => {
    const moved = entering("translate").map((d) => /data-motion="(\w+)"/.exec(d.selector)?.[1] ?? d.selector);
    expect([...new Set(moved)].sort()).toEqual(["drawer", "toast"]);
  });
  it("reopened while it was still leaving, it is back at full size at once", () => {
    const props = new Map(declared("transition-property").map((d) => [d.selector, d.value]));
    expect(props.get('[data-presence="open"] :is([data-motion="panel"], [data-motion="menu"], [data-motion="sheet"])')).toBe("opacity");
    expect(props.get(":where(dialog[open]):where(:not(.marketing-surface *))")).toBe("opacity");
  });
  it("takes no press while it leaves, which is the only time a dialog, sheet or menu moves", () => {
    const inert = declared("pointer-events").filter((d) => d.value === "none").map((d) => d.selector);
    expect(inert).toEqual(expect.arrayContaining(['[data-presence="closing"]', expect.stringContaining("dialog:not([open])")]));
  });
});

describe("a choice that turns from dark on light to light on dark", () => {
  // Easing both colours passes through grey words on a grey ground.
  const colour = /(^|, )(color|background-color|all)(,|$)/;
  const compiled = () => {
    const out: Array<{ selector: string; eases: boolean; base: boolean }> = [];
    css.walkDecls("transition-property", (d) => {
      let selector = "";
      for (let p = d.parent as Rule | undefined; p && (p.type as string) !== "root"; p = p.parent as Rule | undefined) {
        if (p.type === "rule") selector = selector ? selector.replaceAll("&", flat(p.selector)) : flat(p.selector);
      }
      if (!/::|data-|dialog|hone-chart|group-open|focus/.test(selector)) out.push({ selector, eases: colour.test(flat(d.value)), base: around(d).includes("@layer base") });
    });
    return out;
  };
  // The last matching rule wins here: every base rule has zero specificity, and the shared classes sit outside the layers.
  const easesColour = (el: Element) => {
    const hit = compiled().filter((r) => el.matches(r.selector));
    return (hit.filter((r) => !r.base).at(-1) ?? hit.at(-1))?.eases;
  };
  const eases = (html: string) => {
    document.body.innerHTML = html;
    return easesColour(document.querySelector("[data-t]")!);
  };
  it("only switches off colour easing for direct siblings as the current choice moves", () => {
    document.body.innerHTML = `
      <nav>
        <button>First</button><span>or</span><a href="/next">Next</a>
        <div><button>Nested</button></div>
      </nav>
      <button>Outside</button>`;
    const controls = Array.from(document.querySelectorAll("button, a"));
    const [first, next, nested] = controls;
    expect(controls.map(easesColour)).toEqual([true, true, true, true]);
    first.setAttribute("aria-current", "page");
    expect(controls.map(easesColour)).toEqual([false, false, true, true]);
    first.removeAttribute("aria-current");
    next.setAttribute("aria-current", "page");
    expect(controls.map(easesColour)).toEqual([false, false, true, true]);
    next.remove();
    expect(easesColour(first)).toBe(true);
    nested.parentElement!.setAttribute("aria-current", "page");
    expect(easesColour(first)).toBe(false);
    expect(easesColour(nested)).toBe(true);
  });
  it.each([
    ["a toggle, chosen", '<button data-t aria-pressed="true">x</button>'],
    ["a toggle, no longer chosen", '<button data-t aria-pressed="false">x</button>'],
    ["the current page's button", '<nav><button data-t aria-current="page">x</button><button>y</button></nav>'],
    ["the button that was current, which has no attribute left", '<nav><button aria-current="page">x</button><button data-t>y</button></nav>'],
    ["a day in a calendar grid", '<button data-t role="gridcell" aria-selected="false">1</button>'],
    ["a radio tile", '<label data-t><input type="radio">x</label>'],
    ["a toggle with the shared UI class", '<button data-t aria-pressed="true" class="hone-transition-ui">x</button>'],
    ["a toggle with the shared press class", '<button data-t aria-pressed="false" class="hone-transition-press">x</button>'],
    ["a toggle with a Tailwind transition", '<button data-t aria-pressed="false" class="transition">x</button>'],
    ["the same, colours only", '<button data-t aria-pressed="true" class="transition-colors">x</button>'],
  ])("%s changes colour at once", (_, html) => expect(eases(html)).toBe(false));
  it.each([
    ["a button", "<button data-t>x</button>"],
    ["a button with the shared press class", '<button data-t class="hone-transition-press">x</button>'],
    ["a link", '<a data-t href="/x">x</a>'],
    ["a tab whose words stay dark", '<button data-t role="tab" aria-selected="true" class="hone-transition-ui">x</button>'],
  ])("%s still eases its hover colour", (_, html) => expect(eases(html)).toBe(true));
});

describe("content that replaces other content", () => {
  const frames = () => {
    const out: Array<{ name: string; props: Array<[string, string]> }> = [];
    css.walkAtRules("keyframes", (k) => {
      if (!k.params.startsWith("hone-swap-")) return;
      const props: Array<[string, string]> = [];
      k.walkDecls((d) => { props.push([d.prop, flat(d.value)]); });
      out.push({ name: k.params, props });
    });
    return out;
  };
  it("is readable from its first frame: the ground behind it changes, the words are never faded", () => {
    expect(frames().map((f) => f.name).sort()).toEqual(["hone-swap-even", "hone-swap-odd"]);
    // visual-kit-tokens.test.ts holds every text colour to 4.5:1 on this ground.
    for (const f of frames()) expect(f.props).toEqual([["background-color", "var(--color-surface-sunken)"]]);
  });
});

describe("limits", () => {
  it("animates paint, never layout, so nothing under a finger moves between a press and its release", () => {
    const layout = /(^|[\s,])(height|width|top|left|right|bottom|margin|padding|inset|grid-template-rows|max-height|min-height|block-size|max-block-size|all)(?=[\s,]|$)/;
    const own = source.split("}").flatMap((block) => {
      const [selector = "", body = ""] = [block.slice(0, block.lastIndexOf("{")), block.slice(block.lastIndexOf("{") + 1)];
      const props = [...body.matchAll(/transition(?:-property)?:([^;]*)/g)].map((m) => m[1]!);
      return props.some((p) => layout.test(p)) ? [flat(selector)] : [];
    });
    expect(own).toEqual([]);
  });
  it("a section stands at its full height at once and only fades", () => {
    const props = new Set<string>();
    css.walkRules(/::details-content$/, (r) => { r.walkDecls((d) => { props.add(d.prop); }); });
    expect([...props].sort()).toEqual(["opacity", "transition"]);
    expect(declared("transition").filter((d) => d.selector.endsWith("::details-content")).map((d) => d.value)).toEqual(["opacity var(--hone-duration-ui) ease-out", "none"]);
  });
  it("a section animates only where the browser can do it, never on paper, and has no entry style for a page load", () => {
    const parts: string[] = [];
    css.walkRules(/details-content/, (r) => { parts.push(around(r)); });
    expect(parts.length).toBeGreaterThan(0);
    for (const at of parts) {
      expect(at).toContain("@supports selector(::details-content)");
      expect(at).toContain("@media not print");
      expect(at).not.toContain("starting-style");
    }
  });
  it("the drawn tick is static under reduced motion", () => {
    const off = declared("animation").find((d) => d.selector === ".hone-check-draw" && d.value === "none")!;
    expect(off.at).toContain("prefers-reduced-motion: reduce");
  });
});
