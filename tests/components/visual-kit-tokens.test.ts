import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { DATA_COLOR, DATA_TEXT, STATUS_DATA_TONE, type DataTone } from "@/components/ui/data-tone";

const css = readFileSync("app/globals.css", "utf8");
const token = (name: string): string => {
  const hex = new RegExp(`--color-${name}:\\s*(#[0-9a-f]{3,6})\\b`).exec(css)?.[1];
  if (!hex) throw new Error(`--color-${name} is not a hex token`);
  return hex.length === 4 ? "#" + [...hex.slice(1)].map((c) => c + c).join("") : hex;
};
const luminance = (hex: string): number => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const contrast = (a: string, b: string): number => {
  const [hi, lo] = [luminance(token(a)), luminance(token(b))].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};

const PAGE_SURFACES = ["surface", "canvas", "surface-sunken"];
const TONES = Object.keys(DATA_COLOR) as DataTone[];

describe("data colour tokens", () => {
  it("the calculation agrees with two known ratios", () => {
    expect(contrast("fg", "surface")).toBeGreaterThan(16);
    expect(contrast("surface", "surface")).toBe(1);
  });

  it.each(TONES.flatMap((tone) => PAGE_SURFACES.map((s) => [tone, s] as const)))("%s words reach 4.5:1 on %s", (tone, surface) => {
    expect(contrast(DATA_TEXT[tone].replace("text-", ""), surface)).toBeGreaterThanOrEqual(4.5);
  });

  it.each(TONES.filter((t) => DATA_TEXT[t].endsWith("-fg")))("%s has its own word colour because the solid fails somewhere", (tone) => {
    expect(Math.min(...PAGE_SURFACES.map((s) => contrast(`data-${tone}`, s)))).toBeLessThan(4.5);
  });

  it.each(["info", "success", "warning", "danger", "status-neutral"])("%s pill words reach 4.5:1 on their own surface", (tone) => {
    expect(contrast(`${tone}-fg`, `${tone}-surface`)).toBeGreaterThanOrEqual(4.5);
  });

  it.each([["fg-muted", "surface-sunken"], ["fg", "surface"], ["on-accent", "accent"]])("%s on %s, used by the segmented control, switch and options, reaches 4.5:1", (words, ground) => {
    expect(contrast(words, ground)).toBeGreaterThanOrEqual(4.5);
  });

  it.each(["surface", "surface-sunken"])("the edge of an unselected switch or option reaches 3:1 on %s", (ground) => {
    expect(contrast("neutral-400", ground)).toBeGreaterThanOrEqual(3);
  });

  it("pairs every pill tone with a different chart tone", () => {
    expect(new Set(Object.values(STATUS_DATA_TONE)).size).toBe(5);
  });
});

describe("Books and Business analytics read the tokens", () => {
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((n) => {
      const p = join(dir, n);
      return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(n) ? [p] : [];
    });
  const sources = ["components/practice-finance", "app/(app)/financials/analytics", "components/charts", "components/ui"].flatMap(files);

  it("no source there carries a literal hex colour", () => {
    expect(sources.length).toBeGreaterThan(40);
    const hex = sources.flatMap((f) => (readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "").match(/#[0-9a-fA-F]{3,8}\b/g) ?? []).map((h) => `${f}: ${h}`));
    expect(hex).toEqual([]);
  });
});
