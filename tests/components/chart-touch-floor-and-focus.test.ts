// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import postcss, { type AtRule } from "postcss";
import { describe, expect, it } from "vitest";

const CHART = "app/(app)/clients/[id]/sessions/[sessionId]";
const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

type Rule = { media: string; selector: string; declarations: Record<string, string> };
const rules: Rule[] = [];
postcss.parse(read(`${CHART}/workspace.module.css`)).walkRules((rule) => {
  const declarations: Record<string, string> = {};
  rule.walkDecls((d) => { declarations[d.prop] = d.value; });
  const parent = rule.parent;
  rules.push({ media: parent?.type === "atrule" ? (parent as AtRule).params : "", selector: rule.selector, declarations });
});

describe("the chart's chips and probe actions are 44 px for a finger", () => {
  it("the shared chip", () => {
    expect(read("lib/sessions/charting-input-styles.ts")).toMatch(/CHIP_BASE =\s*"min-h-11 pointer-fine:min-h-0 /);
  });

  it.each(["simplified-entry-form.tsx", "block-setup-form.tsx"])("the finding chips in %s, chosen or not", (file) => {
    const src = read(`${CHART}/${file}`);
    expect(src).toContain("<FindingPicker");
    const picker = read("components/finding-picker.tsx");
    expect(picker).toContain("onChange(toggleFindingChip(chips, c))");
    expect(picker).toContain('${CHIP_BASE} min-w-11');
    expect(picker).toContain("${selected ? CHIP_ON : CHIP_OFF}");
  });

  it.each(["Change", "Clear", "Done"])("probe %s", (label) => {
    const src = read("components/probe-picker.tsx");
    const at = src.search(new RegExp(`\\n\\s+${label}\\n\\s+</button>`));
    expect(at).toBeGreaterThan(0);
    expect(src.slice(src.lastIndexOf("<button", at), at)).toContain("PROBE_ACTION");
  });
});

describe("every control of the current view is 44 px for a finger", () => {
  const styles = (view: string, control: string) => {
    document.body.innerHTML = `<div data-charting-view="${view}"><div class="page">${control}</div></div>`;
    const node = document.querySelector("[data-control]")!;
    return Object.assign({}, ...rules.filter((r) => r.media === "(pointer: coarse)"
      && node.matches(r.selector.replace(/:global\(([^)]*)\)/g, "$1"))).map((r) => r.declarations)) as Record<string, string>;
  };

  it.each([
    "<button data-control>Chin</button>",
    "<input data-control>",
    "<select data-control></select>",
    "<details><summary data-control>More</summary></details>",
    '<div class="header"><p><button data-control>Edit</button></p></div>',
    '<div data-probe-lot><a data-control href="/x">Manage probe inventory</a></div>',
  ])("%s", (control) => {
    expect(styles("current", control)["min-height"]).toBe("2.75rem");
  });

  it("the way back is as tall by its padding, in both views", () => {
    for (const view of ["new", "current"]) {
      expect(styles(view, '<div class="header"><a data-control href="/x">Back</a></div>')["padding-block"]).toBe(".9375rem");
    }
  });

  it.each(['<input type="checkbox" data-control>', '<input type="radio" data-control>', "<textarea data-control></textarea>"])(
    "%s keeps its own size", (control) => {
      expect(styles("current", control)).toEqual({});
    });
});

describe("keyboard focus in the new view", () => {
  const ring = (view: string, control: string) => {
    document.body.innerHTML = `<div data-charting-view="${view}"><div class="page">${control}</div></div>`;
    const node = document.querySelector("[data-control]")!;
    return rules.filter((r) => r.selector.includes(":focus-visible") && r.declarations.outline?.startsWith("2px solid")
      && node.matches(r.selector.replace(/:focus-visible/g, "").replace(/:global\(([^)]*)\)/g, "$1")));
  };

  it.each(["<button data-control>Edit</button>", "<select data-control></select>", "<input data-control>", "<textarea data-control></textarea>", "<details><summary data-control>More</summary></details>"])(
    "%s has a ring, and the classic view keeps its own", (control) => {
      expect(ring("new", control).length).toBeGreaterThan(0);
      expect(ring("current", control)).toEqual([]);
    });
});

describe("money still owed is drawn in full weight on the chart", () => {
  it.each([".paymentDue h2", '[data-charting-view="new"] .badgeGroup[data-done="false"][data-testid="header-state-payment"]'])("%s", (selector) => {
    const rule = rules.find((r) => r.selector === selector && r.media === "")!;
    expect(rule.declarations["font-weight"]).toMatch(/^[67]00$/);
    expect(rule.declarations["font-synthesis-weight"]).toBe("auto");
  });
});
