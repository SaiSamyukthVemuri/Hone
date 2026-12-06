import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

const BASE_REF =
  process.env.UI02_BASE_REF ?? "cec0234a9dbee31721df8e8978652f8b1b316cef";

const read = (p: string) => readFileSync(p, "utf8");
const code = (p: string) =>
  read(p)
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");

const NOTIF = code("app/(app)/notifications/page.tsx");
const ONBOARD = code("app/(app)/dashboard/onboarding/OnboardingProgressCard.tsx");

describe("UI-02: unread is no longer conveyed by colour alone", () => {
  it("the row carries the word in the accessibility tree", () => {
    expect(NOTIF).toMatch(/<span className="sr-only">Unread\. <\/span>/);
  });

  it("the decorative dot stays decorative — no double announcement", () => {
    expect(NOTIF).toMatch(/aria-hidden\s+className="mr-2 inline-block h-2 w-2 rounded-full bg-rose-600/);
  });

  it("the sr-only text sits INSIDE the row link, so it joins its accessible name", () => {
    const p = NOTIF.slice(NOTIF.indexOf("isUnread && ("));
    const srIdx = p.indexOf('sr-only">Unread');
    const titleIdx = p.indexOf("{notification.title}");
    expect(srIdx).toBeGreaterThan(-1);
    expect(titleIdx).toBeGreaterThan(srIdx);
  });
});

describe("UI-02: onboarding step status is no longer mark-only", () => {
  it("every status in the union has a text label", () => {
    expect(ONBOARD).toMatch(/done: "Done"/);
    expect(ONBOARD).toMatch(/skipped: "Skipped"/);
    expect(ONBOARD).toMatch(/todo: "Not started"/);
  });

  it("the label is rendered sr-only and the glyph stays aria-hidden", () => {
    expect(ONBOARD).toMatch(/<span className="sr-only">\{MARK_LABEL\[status\]/);
    expect(ONBOARD).toMatch(/<span aria-hidden className=\{`\$\{MARK_SHAPE\}/);
  });

  it("skipped and not-started are now DISTINGUISHABLE, which they were not", () => {
    expect(ONBOARD).not.toMatch(/skipped: "Not started"/);
    const labels = [...ONBOARD.matchAll(/(done|skipped|todo): "([^"]+)"/g)].map((m) => m[2]);
    expect(new Set(labels).size).toBe(labels.length);
  });
});

describe("UI-02: the slice stayed inside its boundary", () => {
  it("adds no dependency", () => {
    const pkg = JSON.parse(read("package.json")) as { dependencies: Record<string, string> };
    expect(Object.keys(pkg.dependencies).length).toBe(21);
    for (const banned of ["lucide-react", "framer-motion", "clsx", "tailwind-merge"]) {
      expect(Object.keys(pkg.dependencies)).not.toContain(banned);
    }
  });

  it("renders the SAME class set as before", () => {
    const BASE_DONE = new Set(
      "flex h-5 w-5 items-center justify-center rounded-full bg-emerald-600 text-[11px] text-white".split(/\s+/),
    );
    const BASE_QUIET = new Set(
      "flex h-5 w-5 items-center justify-center rounded-full border border-neutral-300 text-[11px] text-neutral-400 dark:border-neutral-700".split(/\s+/),
    );

    const shape = ONBOARD.match(/const MARK_SHAPE = "([^"]+)"/)?.[1] ?? "";
    const quiet = ONBOARD.match(/const MARK_QUIET =\s*\n?\s*"([^"]+)"/)?.[1] ?? "";
    const doneTone = ONBOARD.match(/"(bg-emerald-600 text-white)"/)?.[1] ?? "";
    expect(shape, "MARK_SHAPE must exist").not.toBe("");
    expect(quiet, "MARK_QUIET must exist").not.toBe("");
    expect(doneTone, "done tone must exist").not.toBe("");

    const set = (...parts: string[]) =>
      new Set(parts.join(" ").split(/\s+/).filter(Boolean));
    const eq = (a: Set<string>, b: Set<string>) =>
      a.size === b.size && [...a].every((x) => b.has(x));

    expect(
      eq(set(shape, doneTone), BASE_DONE),
      `done mark now emits {${[...set(shape, doneTone)].sort().join(" ")}}`,
    ).toBe(true);
    expect(
      eq(set(shape, quiet), BASE_QUIET),
      `quiet mark now emits {${[...set(shape, quiet)].sort().join(" ")}}`,
    ).toBe(true);

    expect(NOTIF).toContain("h-2 w-2 rounded-full bg-rose-600");
  });

  it("the pinned base sets still match real history, where history exists", (ctx) => {
    let before: string;
    try {
      before = execFileSync(
        "git",
        ["show", `${BASE_REF}:app/(app)/dashboard/onboarding/OnboardingProgressCard.tsx`],
        { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
      );
    } catch {
      ctx.skip(
        `base ${BASE_REF.slice(0, 10)} unreachable (shallow clone) — historical cross-check did NOT run`,
      );
      return;
    }

    const historical = [
      ...before.matchAll(/className=\{?[`"]([^`"]*h-5 w-5[^`"]*)[`"]/g),
    ].map((m) => new Set(m[1].split(/\s+/).filter(Boolean)));
    expect(historical.length, "base must contain the three marks").toBe(3);

    const BASE_DONE = new Set(
      "flex h-5 w-5 items-center justify-center rounded-full bg-emerald-600 text-[11px] text-white".split(/\s+/),
    );
    const BASE_QUIET = new Set(
      "flex h-5 w-5 items-center justify-center rounded-full border border-neutral-300 text-[11px] text-neutral-400 dark:border-neutral-700".split(/\s+/),
    );
    const eq = (a: Set<string>, b: Set<string>) =>
      a.size === b.size && [...a].every((x) => b.has(x));

    for (const h of historical) {
      expect(
        eq(h, BASE_DONE) || eq(h, BASE_QUIET),
        `history has a mark the pinned sets do not describe: {${[...h].sort().join(" ")}}`,
      ).toBe(true);
    }
  });

  it("components/ui is untouched — no primitive was invented for two call sites", () => {
    expect(NOTIF).not.toMatch(/from "@\/components\/ui\/(status-text|sr-status)/);
    expect(ONBOARD).not.toMatch(/from "@\/components\/ui\/(status-text|sr-status)/);
  });
});
