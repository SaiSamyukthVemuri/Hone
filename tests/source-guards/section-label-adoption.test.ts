import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

import ts from "typescript";
import { describe, expect, it } from "vitest";

const REPO_ROOT = path.resolve(__dirname, "../..");
const PRIMITIVE = "components/ui/section-label.tsx";
const PRIMITIVE_SOURCE = readFileSync(path.join(REPO_ROOT, PRIMITIVE), "utf8");
const CONVERTED: readonly string[] = [
  "app/(app)/settings/availability/AvailabilityClient.tsx",
  "app/(app)/settings/availability/RecurringBreaksSection.tsx",
  "app/(app)/settings/availability/ScopeField.tsx",
  "app/(app)/settings/availability/TimedBlocksSection.tsx",
  "app/(app)/settings/booking/BookingLinkCard.tsx",
  "app/(app)/settings/consent/ConsentTemplatesEditor.tsx",
  "app/(app)/settings/forms/intake-preview/page.tsx",
  "app/(app)/settings/services/page.tsx",
  "app/(app)/settings/tracking/TrackingProviderSelector.tsx",
  "app/(app)/clients/[id]/sessions/[sessionId]/block-setup-form.tsx",
  "app/(app)/clients/[id]/sessions/[sessionId]/page.tsx",
  "app/(app)/clients/[id]/sessions/[sessionId]/session-blocks-view.tsx",
  "app/(app)/clients/[id]/sessions/[sessionId]/simplified-entry-form.tsx",
  "app/(app)/clients/[id]/sessions/new/page.tsx",
];

const LAYOUT_DECORATED_LABEL =
  "scroll-mt-24 text-xs font-medium uppercase tracking-wider text-neutral-500";
const ROOTS = ["app", "components"];

function contractFromPrimitive(): {
  typography: Set<string>;
  muted: Set<string>;
  sizes: Set<string>;
} {
  const shared = /"([^"]*\bfont-medium\b[^"]*\buppercase\b[^"]*\btracking-wider\b[^"]*)"/.exec(
    PRIMITIVE_SOURCE,
  );
  const tone = /tone === "muted" && "([a-z0-9-]+)"/.exec(PRIMITIVE_SOURCE);
  const sizeBlock = /const SIZE = \{([\s\S]*?)\} as const;/.exec(PRIMITIVE_SOURCE);
  expect(shared, `${PRIMITIVE} no longer states its shared class string`).toBeTruthy();
  expect(tone, `${PRIMITIVE} no longer states its muted tone class`).toBeTruthy();
  expect(sizeBlock, `${PRIMITIVE} no longer declares a SIZE map`).toBeTruthy();
  return {
    typography: new Set(shared![1].split(/\s+/).filter(Boolean)),
    muted: new Set([tone![1], "text-neutral-500"]),
    sizes: new Set([...sizeBlock![1].matchAll(/:\s*"([^"]+)"/g)].map((m) => m[1])),
  };
}

const CONTRACT = contractFromPrimitive();

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === ".next") continue;
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.tsx$/.test(entry)) out.push(full);
  }
  return out;
}

function classNameLiterals(source: string, fileName: string): string[] {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const out: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isJsxAttribute(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === "className" &&
      node.initializer &&
      ts.isStringLiteral(node.initializer)
    ) {
      out.push(node.initializer.text);
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(sf, visit);
  return out;
}

function duplicates(file: string): string[] {
  const full = path.join(REPO_ROOT, file);
  let source: string;
  try {
    source = readFileSync(full, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return [];
    throw error;
  }
  return classNameLiterals(source, file).filter(isHandRolledDuplicate);
}

function hasPrimitiveTypography(literal: string): boolean {
  const set = new Set(literal.split(/\s+/).filter(Boolean));
  return [...CONTRACT.typography].every((c) => set.has(c));
}

function isLayoutDecoratedDuplicate(literal: string): boolean {
  const classes = [...new Set(literal.split(/\s+/).filter(Boolean))];
  const set = new Set(classes);
  if (![...CONTRACT.typography].every((c) => set.has(c))) return false;
  if (!classes.some((c) => CONTRACT.muted.has(c))) return false;
  if (classes.filter((c) => CONTRACT.sizes.has(c)).length !== 1) return false;
  return classes.some(
    (c) => !CONTRACT.typography.has(c) && !CONTRACT.muted.has(c) && !CONTRACT.sizes.has(c),
  );
}

function isHandRolledDuplicate(literal: string): boolean {
  const classes = [...new Set(literal.split(/\s+/).filter(Boolean))];
  const set = new Set(classes);
  if (![...CONTRACT.typography].every((c) => set.has(c))) return false;
  if (!classes.some((c) => CONTRACT.muted.has(c))) return false;
  if (classes.filter((c) => CONTRACT.sizes.has(c)).length !== 1) return false;
  return !classes.some(
    (c) => !CONTRACT.typography.has(c) && !CONTRACT.muted.has(c) && !CONTRACT.sizes.has(c),
  );
}

function exceedsBaseline(actual: number, baseline: number): boolean {
  return actual > baseline;
}

function isAbsent(file: string): boolean {
  try {
    readFileSync(path.join(REPO_ROOT, file), "utf8");
    return false;
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return true;
    throw error;
  }
}

function baselineIsStale(file: string, actual: number, baseline: number): boolean {
  if (isAbsent(file)) return false;
  return actual < baseline;
}

function entryIsOrphaned(file: string): boolean {
  return isAbsent(file);
}

const LEGACY_BASELINE: ReadonlyArray<readonly [string, number]> = [
  ["app/(app)/calendar/AppointmentNotesEditor.tsx", 1],
  ["app/(app)/calendar/AppointmentOutcomeRepair.tsx", 1],
  ["app/(app)/calendar/PractitionerCancelForm.tsx", 1],
  ["app/(app)/calendar/QuickBookDrawer.tsx", 5],
  ["app/(app)/calendar/[id]/ManualFeeChargeCard.tsx", 1],
  ["app/(app)/calendar/[id]/page.tsx", 14],
  ["app/(app)/clients/[id]/BookAppointment.tsx", 6],
  ["app/(app)/clients/[id]/intake/page.tsx", 1],
  ["app/(app)/clients/[id]/page.tsx", 1],
  ["app/(app)/dashboard/practice-snapshot.tsx", 2],
  ["app/(app)/records/page.tsx", 0],
  ["components/appointment/postcare-section.tsx", 1],
  ["components/clinical-notes-section.tsx", 3],
  ["components/consultation-notes-card.tsx", 2],
  ["components/log-electrolysis-entry-form.tsx", 2],
  ["components/multi-area-editor.tsx", 1],
  ["components/payment/payment-summary-card.tsx", 1],
  ["components/portal-messages-card.tsx", 2],
  ["components/probe-picker.tsx", 3],
  ["components/profile-tab-bar.tsx", 1],
  ["components/selected-observations.tsx", 1],
  ["components/treatment-intelligence-card.tsx", 1],
  ["components/treatment-plans-card.tsx", 3],
];

export function toRepoPath(relative: string, sep: string = path.sep): string {
  return sep === "/" ? relative : relative.split(sep).join("/");
}

export function unnormalizedUnder(
  files: readonly string[],
  sep: string = path.sep,
): string[] {
  return sep === "/" ? [] : files.filter((f) => f.includes(sep));
}

const BASELINE = new Map(LEGACY_BASELINE.map(([f, n]) => [f, n]));
const FILES = ROOTS.flatMap((root) => walk(path.join(REPO_ROOT, root))).map((f) =>
  toRepoPath(path.relative(REPO_ROOT, f)),
);
const ADOPTED = CONVERTED;

describe("UX-02: SectionLabel adoption at the converted Settings and session-charting sites", () => {
  it("4. the contract is read from the primitive, not restated here", () => {
    for (const c of ["font-medium", "uppercase", "tracking-wider"]) {
      expect(CONTRACT.typography.has(c), `contract lost ${c}`).toBe(true);
    }
    expect(CONTRACT.muted.has("text-fg-muted"), "the primitive's muted token went unread").toBe(
      true,
    );
    expect(CONTRACT.sizes.size, "the primitive's SIZE map went unread").toBeGreaterThan(0);
  });

  it("1. every converted file uses SectionLabel", () => {
    expect(ADOPTED.length, "the converted set disappeared").toBe(14);
    for (const file of ADOPTED) {
      expect(FILES, `${file} is no longer in the tree`).toContain(file);
    }
    const without = ADOPTED.filter(
      (file) => !readFileSync(path.join(REPO_ROOT, file), "utf8").includes("<SectionLabel"),
    );
    expect(without, "converted files must render the primitive").toEqual([]);
  });

  it("2. no converted file still hand-rolls the duplicate", () => {
    for (const file of ADOPTED) {
      expect(duplicates(file), `${file} still hand-rolls the label`).toEqual([]);
      expect(BASELINE.has(file), `${file} should not be on the legacy baseline`).toBe(false);
    }
  });

  it("2b. the conversion is complete — 41 sites across the fourteen converted files", () => {
    const total = ADOPTED.reduce(
      (sum, file) =>
        sum +
        (readFileSync(path.join(REPO_ROOT, file), "utf8").match(/<SectionLabel[\s>]/g) ?? []).length,
      0,
    );
    expect(total, "the converted site count moved").toBe(41);
  });

  it("5. the detector's blind spot is REAL, and is stated here rather than hidden", () => {
    expect(
      hasPrimitiveTypography(LAYOUT_DECORATED_LABEL),
      "the control shape must really spell the primitive's typography, or it proves nothing",
    ).toBe(true);
    expect(
      isHandRolledDuplicate(LAYOUT_DECORATED_LABEL),
      "the detector silently ignores a layout-decorated label — say so, do not claim completeness",
    ).toBe(false);
    expect(
      isLayoutDecoratedDuplicate(LAYOUT_DECORATED_LABEL),
      "the control must be a real duplicate of the primitive, not a lookalike",
    ).toBe(true);
    expect(
      isLayoutDecoratedDuplicate(
        "rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-medium uppercase tracking-wider text-emerald-800",
      ),
      "a status pill is not a duplicate of the primitive",
    ).toBe(false);

    const withoutLayout = LAYOUT_DECORATED_LABEL.replace("scroll-mt-24 ", "");
    expect(
      isHandRolledDuplicate(withoutLayout),
      "the blind spot must be caused by the extra utility, not by a broken detector",
    ).toBe(true);
  });

  it("5b. nothing here claims the adoption is finished", () => {
    const remaining = FILES.filter((file) => duplicates(file).length > 0);
    expect(
      remaining.length,
      "the known remaining census is not empty and must not be asserted as such",
    ).toBeGreaterThan(0);

    const settingsFiles = FILES.filter((file) => file.startsWith("app/(app)/settings/"));
    expect(settingsFiles.length, "no Settings files found — vacuous").toBeGreaterThan(9);
    const undercounted = settingsFiles.filter((file) =>
      classNameLiterals(readFileSync(path.join(REPO_ROOT, file), "utf8"), file).some(
        isLayoutDecoratedDuplicate,
      ),
    );
    expect(undercounted, "Settings headings should use SectionLabel for this typography").toEqual([]);
  });

  it("3. legacy occurrence counts never increase from the baseline", () => {
    const grown: string[] = [];
    for (const [file, baseline] of LEGACY_BASELINE) {
      const actual = duplicates(file).length;
      if (exceedsBaseline(actual, baseline)) {
        grown.push(`${file}: baseline ${baseline}, found ${actual}`);
      }
    }
    expect(grown, "a legacy file gained hand-rolled labels").toEqual([]);
  });

    it("3a. the baseline RATCHETS DOWN — a reduced file must record its reduction", () => {
      const stale: string[] = [];
      for (const [file, baseline] of LEGACY_BASELINE) {
        const actual = duplicates(file).length;
        if (baselineIsStale(file, actual, baseline)) {
          stale.push(`${file}: baseline ${baseline}, found ${actual} — lower it to ${actual}`);
        }
      }
      expect(
        stale,
        "a legacy file has FEWER hand-rolled labels than its recorded baseline. " +
          "Lower the baseline in the same change that earned the reduction, or the " +
          "removed duplicate can be reintroduced later and still pass.",
      ).toEqual([]);
    });

    it("3a-bis. a DELETED path must RETIRE its entry, not keep its allowance", () => {
      const orphaned = LEGACY_BASELINE.filter(([file]) => entryIsOrphaned(file)).map(
        ([file, baseline]) => `${file}: entry allows ${baseline} but the path is gone`,
      );
      expect(
        orphaned,
        "a baseline entry outlived its file. Remove the entry in the same change " +
          "that deleted the path — deletion is a retirement only when the allowance " +
          "goes with it, otherwise recreating the path reinherits the old budget.",
      ).toEqual([]);
    });

  describe("3c. the shrink-only rule's file-absence edge", () => {
    const [sampleFile, sampleBaseline] = LEGACY_BASELINE[0];

    it("0..N all pass and only N+1 fails — including shrink to ZERO", () => {
      const N = sampleBaseline;
      expect(N, "the sample entry needs a baseline above zero to be meaningful").toBeGreaterThan(0);
      for (let actual = 0; actual <= N; actual += 1) {
        expect(exceedsBaseline(actual, N), `${actual} of ${N} must be allowed`).toBe(false);
      }
      expect(exceedsBaseline(N + 1, N), "N+1 must be rejected").toBe(true);
    });

    it("a fully adopted file — zero left — is a PASS, not a floor violation", () => {
      expect(exceedsBaseline(0, sampleBaseline)).toBe(false);
      expect(exceedsBaseline(0, 0)).toBe(false);
    });

    it("the real sample is within its baseline", () => {
      const actual = duplicates(sampleFile).length;
      expect(
        exceedsBaseline(actual, sampleBaseline),
        `${sampleFile}: baseline ${sampleBaseline}, found ${actual}`,
      ).toBe(false);
    });

    it("a deleted baseline file counts as zero", () => {
      expect(duplicates("app/(app)/settings/availability/__deleted__.tsx")).toEqual([]);
    });

    it("a read failure that is NOT absence still throws", () => {
      expect(() => duplicates("app/(app)/settings/availability")).toThrow();
    });
  });

  it("3b. no file outside the baseline introduces the duplicate", () => {
    const offenders: string[] = [];
    for (const file of FILES) {
      if (file === PRIMITIVE || BASELINE.has(file)) continue;
      const hits = duplicates(file);
      if (hits.length > 0) offenders.push(`${file}: ${hits.length}x "${hits[0]}"`);
    }
    expect(offenders, "use <SectionLabel> — this is exactly what it renders").toEqual([]);
  });

  it("reads literals from the AST, so a comment is not a call site", () => {
    const commented = `
      export function X() {
        // <span className="text-xs font-medium uppercase tracking-wider text-neutral-500">
        return <div>{/* <span className="text-xs font-medium uppercase tracking-wider text-neutral-500" /> */}</div>;
      }
    `;
    expect(classNameLiterals(commented, "commented.tsx")).toEqual([]);
  });
});

describe("discovered paths are normalized before comparison", () => {
  it("a Windows-style discovered path becomes the canonical repository path", () => {
    expect(toRepoPath("app\\(app)\\settings\\availability\\page.tsx", "\\")).toBe(
      "app/(app)/settings/availability/page.tsx",
    );
    expect(toRepoPath("components\\probe-picker.tsx", "\\")).toBe(
      "components/probe-picker.tsx",
    );
  });

  it("a POSIX path is returned unchanged", () => {
    expect(toRepoPath("components/probe-picker.tsx", "/")).toBe(
      "components/probe-picker.tsx",
    );
  });

  it("a backslash in a POSIX filename is NOT rewritten", () => {
    expect(toRepoPath("components/odd\\name.tsx", "/")).toBe(
      "components/odd\\name.tsx",
    );
  });

  it("normalized discovery actually matches the canonical lists", () => {
    const windowsShaped = "components\\probe-picker.tsx";
    expect(BASELINE.has(toRepoPath(windowsShaped, "\\"))).toBe(true);
    expect(BASELINE.has(windowsShaped)).toBe(false);
  });

  it("the live discovery carries no UNNORMALIZED platform separator", () => {
    expect(FILES.length, "no files discovered — vacuous").toBeGreaterThan(0);
    expect(
      unnormalizedUnder(FILES),
      `a discovered path still carries the platform separator ${JSON.stringify(path.sep)}`,
    ).toEqual([]);
  });

  it("POSIX semantics: a legal backslash filename is normalized AND not rejected", () => {
    const legal = "components/odd\\name.tsx";
    expect(toRepoPath(legal, "/"), "POSIX: the normalizer leaves it alone").toBe(legal);
    expect(
      unnormalizedUnder([legal], "/"),
      "POSIX: a legal filename was rejected as a bad path",
    ).toEqual([]);
  });

  it("WINDOWS semantics: an unnormalized separator is normalized AND caught", () => {
    const unnormalized = "app\\(app)\\settings\\availability\\page.tsx";
    expect(unnormalized.includes("\\"), "the fixture must be unnormalized").toBe(true);
    expect(
      unnormalizedUnder([unnormalized], "\\"),
      "Windows: an unnormalized path was not caught",
    ).toEqual([unnormalized]);
    expect(toRepoPath(unnormalized, "\\")).toBe("app/(app)/settings/availability/page.tsx");
    expect(unnormalizedUnder([toRepoPath(unnormalized, "\\")], "\\")).toEqual([]);
  });

  it("every semantic call states its separator EXPLICITLY", () => {
    const self = readFileSync(__filename, "utf8");
    const sf = ts.createSourceFile(__filename, self, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const HELPERS = ["toRepoPath", "unnormalizedUnder"] as const;

    const testBody = (prefix: string): ts.Node => {
      let found: ts.Node | undefined;
      const visit = (node: ts.Node): void => {
        if (
          !found &&
          ts.isCallExpression(node) &&
          ts.isIdentifier(node.expression) &&
          node.expression.text === "it" &&
          node.arguments.length >= 2 &&
          ts.isStringLiteralLike(node.arguments[0]) &&
          node.arguments[0].text.startsWith(prefix)
        ) {
          found = node.arguments[1];
          return;
        }
        ts.forEachChild(node, visit);
      };
      ts.forEachChild(sf, visit);
      expect(found, `could not locate the ${prefix} test`).toBeTruthy();
      return found!;
    };

    const callsTo = (root: ts.Node, name: string): ts.CallExpression[] => {
      const out: ts.CallExpression[] = [];
      const visit = (node: ts.Node): void => {
        if (
          ts.isCallExpression(node) &&
          ts.isIdentifier(node.expression) &&
          node.expression.text === name
        ) {
          out.push(node);
        }
        ts.forEachChild(node, visit);
      };
      visit(root);
      return out;
    };

    for (const [prefix, expected] of [
      ["POSIX semantics:", "/"],
      ["WINDOWS semantics:", "\\"],
    ] as const) {
      const body = testBody(prefix);
      for (const helper of HELPERS) {
        const calls = callsTo(body, helper);
        expect(
          calls.length,
          `${prefix} contains no ${helper} call to check — the rule would pass vacuously`,
        ).toBeGreaterThan(0);

        for (const call of calls) {
          const sep = call.arguments[1];
          expect(
            sep,
            `${prefix} calls ${helper} with no second argument, so it falls back to ` +
              `the runner's path.sep — green here, broken on the other platform`,
          ).toBeTruthy();
          expect(
            sep && ts.isStringLiteralLike(sep),
            `${prefix} passes ${helper} a computed separator instead of a literal`,
          ).toBe(true);
          expect(
            (sep as ts.StringLiteralLike).text,
            `${prefix} calls ${helper} whose OWN separator is not ${JSON.stringify(expected)}`,
          ).toBe(expected);
        }
      }
    }
  });

  it("the two semantics genuinely differ on the same input", () => {
    const legal = "components/odd\\name.tsx";
    expect(unnormalizedUnder([legal], "/")).toEqual([]);
    expect(unnormalizedUnder([legal], "\\")).toEqual([legal]);
  });
});

describe("the normalization is actually wired into discovery", () => {
  it("discovery passes its relative paths through toRepoPath", () => {
    const self = readFileSync(__filename, "utf8");
    const discovery = /const FILES = [\s\S]{0,200}?;/.exec(self)?.[0] ?? "";
    expect(discovery, "could not locate the discovery expression").toContain("path.relative");
    expect(
      discovery,
      "discovery compares raw platform paths against the canonical lists again",
    ).toContain("toRepoPath(");
  });
});
