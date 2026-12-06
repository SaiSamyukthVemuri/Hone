import { describe, expect, it } from "vitest";
import ts from "typescript";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";

import {
  WAITLIST_ENTRY_STATUSES,
  actionAvailability,
  type AdmissionContext,
  type WaitlistEntryStatus,
} from "@/lib/waitlist/admission-model";
import {
  ALLOWED_DAYS_PRESET_VALUES,
  invitationHasRunOut,
  normalizeInvitationContext,
  practitionerStatusDetail,
  BOOKING_WINDOW_PRESETS,
  INVITE_TO_BOOK_STATUSES,
  ACTION_CAPABILITIES,
  PRACTITIONER_ACTIONS,
  PRACTITIONER_ACTION_LABEL,
  PRACTITIONER_STATUS_LABEL,
  UNKNOWN_INVITATION_FAILS_CLOSED,
  WEEKDAYS_IN_DISPLAY_ORDER,
  activeAllowedDaysPreset,
  activeWindowPreset,
  controlState,
  delegateFor,
  draftToInviteInput,
  DEFAULT_BOOKING_WINDOW_DAYS,
  emptyDraft,
  entryActionSurface,
  practitionerActionAvailability,
  practitionerStatusLabel,
  readyToBind,
  sendState,
  validateDraft,
  waitlistDomId,
  type InviteDraft,
  type PractitionerAction,
  type PractitionerActionItem,
} from "@/lib/waitlist/b4-invitation-draft";
import { RESEND_MINTS_A_NEW_LINK } from "@/lib/waitlist/invite-to-book-contract";
import type { AdapterCapabilities } from "@/lib/waitlist/invite-to-book-contract";

const ROOT = process.cwd();

const APPLICATION_EXTENSIONS = ["ts", "tsx", "js", "jsx", "mjs", "cjs"] as const;

const APPLICATION_FILE = new RegExp(`\\.(${APPLICATION_EXTENSIONS.join("|")})$`);

function walk(dir: string): string[] {
  let entries: string[];
  try {
    entries = readdirSync(join(ROOT, dir));
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const name of entries) {
    const rel = join(dir, name);
    if (statSync(join(ROOT, rel)).isDirectory()) {
      if (name === "node_modules" || name === ".next") continue;
      out.push(...walk(rel));
    } else if (APPLICATION_FILE.test(name)) {
      out.push(rel);
    }
  }
  return out;
}

const CONTEXTS: ReadonlyArray<{ name: string; context: AdmissionContext }> = [
  { name: "no invitation facts", context: {} },
  { name: "live, unused", context: { invitationElapsed: false, invitationRedeemed: false } },
  { name: "elapsed", context: { invitationElapsed: true, invitationRedeemed: false } },
  { name: "redeemed", context: { invitationRedeemed: true } },
  { name: "facts unreadable", context: { invitationFactsUnknown: true } },
  {
    name: "elapsed AND unreadable (incoherent input)",
    context: { invitationElapsed: true, invitationFactsUnknown: true },
  },
];

function surfaceItems(
  status: WaitlistEntryStatus,
  context: AdmissionContext,
): PractitionerActionItem[] {
  const surface = entryActionSurface(status, context);
  return [...(surface.primary ? [surface.primary] : []), ...surface.secondary];
}

const PROTOTYPE_ENTRY_POINTS = [
  "lib/waitlist/b4-invitation-draft.ts",
  "lib/waitlist/invite-to-book-contract.ts",
  "components/waitlist/admission-row.tsx",
  "components/waitlist/invite-composer.tsx",
] as const;

function importSpecifiers(file: string, text: string): string[] {
  const source = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
     false,
    file.endsWith(".tsx") || file.endsWith(".jsx")
      ? ts.ScriptKind.TSX
      : ts.ScriptKind.TS,
  );
  const specs: string[] = [];
  for (const ref of source.referencedFiles) {
    specs.push(ref.fileName.startsWith(".") ? ref.fileName : `./${ref.fileName}`);
  }
  const literal = (node: ts.Node | undefined): void => {
    if (node && ts.isStringLiteralLike(node)) specs.push(node.text);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      literal(node.moduleSpecifier);
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference)
    ) {
      literal(node.moduleReference.expression);
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const isDynamicImport = callee.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire = ts.isIdentifier(callee) && callee.text === "require";
      if (isDynamicImport || isRequire) literal(node.arguments[0]);
    } else if (ts.isImportTypeNode(node)) {
      literal(node.argument.kind === ts.SyntaxKind.LiteralType
        ? (node.argument as ts.LiteralTypeNode).literal
        : undefined);
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(source, visit);
  return specs;
}

const COMPILER_OPTIONS: ts.CompilerOptions = (() => {
  const raw = ts.readConfigFile(join(ROOT, "tsconfig.json"), ts.sys.readFile);
  const options = ts.parseJsonConfigFileContent(raw.config ?? {}, ts.sys, ROOT).options;
  return { ...options, allowJs: true };
})();

const RESOLUTION_CACHE = ts.createModuleResolutionCache(
  ROOT,
  (x) => x,
  COMPILER_OPTIONS,
);

const RESOLUTION_MEMO = new Map<string, string | null>();

function resolveSpecifier(fromFile: string, spec: string): string | null {
  if (!spec.startsWith("@/") && !spec.startsWith(".")) return null;

  const key = `${dirname(fromFile)}\u0000${spec}`;
  const memo = RESOLUTION_MEMO.get(key);
  if (memo !== undefined) return memo;

  const resolved = ts.resolveModuleName(
    spec,
    join(ROOT, fromFile),
    COMPILER_OPTIONS,
    ts.sys,
    RESOLUTION_CACHE,
  );
  const target = resolved.resolvedModule;
  let rel =
    !target || target.isExternalLibraryImport
      ? null
      : relative(ROOT, target.resolvedFileName);
  if (rel === null && spec.startsWith(".")) {
    const literal = join(dirname(fromFile), spec);
    try {
      if (statSync(join(ROOT, literal)).isFile()) rel = literal;
    } catch {
      // not a file; leave unresolved
    }
  }
  const answer =
    rel === null || rel.startsWith("..") || rel.split(sep).includes("node_modules")
      ? null
      : rel;
  RESOLUTION_MEMO.set(key, answer);
  return answer;
}

const SPECIAL_ROOT_BASENAMES = [
  "middleware",
  "instrumentation",
  "instrumentation-client",
] as const;

function specialRootCandidates(): string[] {
  return SPECIAL_ROOT_BASENAMES.flatMap((base) =>
    APPLICATION_EXTENSIONS.map((ext) => `${base}.${ext}`),
  );
}

function shippedApplicationRoots(): string[] {
  const roots = [...walk("app")];
  for (const rel of specialRootCandidates()) {
    try {
      if (statSync(join(ROOT, rel)).isFile()) roots.push(rel);
    } catch {
      // not present in this tree
    }
  }
  return roots;
}

function reachableFromApp(): Map<string, string[]> {
  const reached = new Map<string, string[]>();
  const queue: string[] = [];
  for (const entry of shippedApplicationRoots()) {
    reached.set(entry, [entry]);
    queue.push(entry);
  }
  while (queue.length > 0) {
    const current = queue.shift()!;
    const path = reached.get(current)!;
    let text: string;
    try {
      text = readFileSync(join(ROOT, current), "utf8");
    } catch {
      continue;
    }
    for (const spec of importSpecifiers(current, text)) {
      const target = resolveSpecifier(current, spec);
      if (target === null || reached.has(target)) continue;
      reached.set(target, [...path, target]);
      queue.push(target);
    }
  }
  return reached;
}

const specifierCache = new Map<string, string[]>();

function cachedImportSpecifiers(file: string): string[] {
  const hit = specifierCache.get(file);
  if (hit !== undefined) return hit;
  let specs: string[];
  try {
    specs = importSpecifiers(file, readFileSync(join(ROOT, file), "utf8"));
  } catch {
    specs = [];
  }
  specifierCache.set(file, specs);
  return specs;
}

function rootsReachingEachModule(): Map<string, Set<string>> {
  const roots = new Map<string, Set<string>>();
  const queue: string[] = [];
  for (const entry of shippedApplicationRoots()) {
    roots.set(entry, new Set([entry]));
    queue.push(entry);
  }
  while (queue.length > 0) {
    const current = queue.shift()!;
    const mine = roots.get(current)!;
    for (const spec of cachedImportSpecifiers(current)) {
      const target = resolveSpecifier(current, spec);
      if (target === null) continue;
      const theirs = roots.get(target);
      if (theirs === undefined) {
        roots.set(target, new Set(mine));
        queue.push(target);
        continue;
      }
      const before = theirs.size;
      for (const r of mine) theirs.add(r);
      if (theirs.size !== before) queue.push(target);
    }
  }
  return roots;
}

const CONTRACT_MODULE = "lib/waitlist/invite-to-book-contract.ts";

type LiteralIndex = {
  locals: Map<string, ts.ObjectLiteralExpression>;
  imported: Map<string, { spec: string; exported: string }>;
};

function literalIndexOf(source: ts.SourceFile): LiteralIndex {
  const locals = new Map<string, ts.ObjectLiteralExpression>();
  const imported = new Map<string, { spec: string; exported: string }>();
  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      ts.isObjectLiteralExpression(node.initializer)
    ) {
      locals.set(node.name.text, node.initializer);
    } else if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const spec = node.moduleSpecifier.text;
      const bindings = node.importClause?.namedBindings;
      if (bindings && ts.isNamedImports(bindings)) {
        for (const el of bindings.elements) {
          imported.set(el.name.text, { spec, exported: (el.propertyName ?? el.name).text });
        }
      }
      if (node.importClause?.name) {
        imported.set(node.importClause.name.text, { spec, exported: "default" });
      }
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      node.exportClause &&
      ts.isNamedExports(node.exportClause)
    ) {
      for (const el of node.exportClause.elements) {
        imported.set(el.name.text, {
          spec: node.moduleSpecifier.text,
          exported: (el.propertyName ?? el.name).text,
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(source, visit);
  return { locals, imported };
}

function exportedMemberNames(
  fromRel: string,
  binding: { spec: string; exported: string },
  seen: Set<unknown>,
): string[] {
  const target = resolveSpecifier(fromRel, binding.spec);
  if (target === null) return [];
  const key = `${target}#${binding.exported}`;
  if (seen.has(key)) return [];
  seen.add(key);
  let text: string;
  try {
    text = readFileSync(join(ROOT, target), "utf8");
  } catch {
    return [];
  }
  const source = ts.createSourceFile(
    target,
    text,
    ts.ScriptTarget.Latest,
    false,
    target.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const index = literalIndexOf(source);
  const local = index.locals.get(binding.exported);
  if (local) return literalMemberNames(local, target, index, seen);
  const reExported = index.imported.get(binding.exported);
  return reExported ? exportedMemberNames(target, reExported, seen) : [];
}

function literalMemberNames(
  literal: ts.ObjectLiteralExpression,
  rel: string,
  index: LiteralIndex,
  seen: Set<unknown>,
): string[] {
  if (seen.has(literal)) return [];
  seen.add(literal);
  const out: string[] = [];
  for (const prop of literal.properties) {
    if (ts.isSpreadAssignment(prop)) {
      if (ts.isObjectLiteralExpression(prop.expression)) {
        out.push(...literalMemberNames(prop.expression, rel, index, seen));
      } else if (ts.isIdentifier(prop.expression)) {
        const local = index.locals.get(prop.expression.text);
        if (local) {
          out.push(...literalMemberNames(local, rel, index, seen));
        } else {
          const binding = index.imported.get(prop.expression.text);
          if (binding) out.push(...exportedMemberNames(rel, binding, seen));
        }
      }
    } else if (
      prop.name &&
      (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name))
    ) {
      out.push(prop.name.text);
    }
  }
  return out;
}

function adapterSignals(
  rel: string,
  text: string,
  members: ReadonlyArray<string>,
): string[] {
  if (
    !text.includes(members[0]) &&
    !text.includes("WaitlistInvitationAdapter") &&
    !/\.\.\.\s*[A-Za-z_$]/.test(text)
  ) {
    return [];
  }
  const source = ts.createSourceFile(
    rel,
    text,
    ts.ScriptTarget.Latest,
    false,
    rel.endsWith(".tsx") || rel.endsWith(".jsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const found: string[] = [];

  const index = literalIndexOf(source);

  const names = (
    list: ReadonlyArray<{ name?: ts.PropertyName | ts.BindingName }>,
  ): string[] =>
    list
      .map((m) =>
        m.name && (ts.isIdentifier(m.name) || ts.isStringLiteral(m.name))
          ? m.name.text
          : null,
      )
      .filter((n): n is string => n !== null);
  const mentionsType = (node: ts.Node | undefined): boolean =>
    node !== undefined && /\bWaitlistInvitationAdapter\b/.test(node.getText(source));

  const visit = (node: ts.Node): void => {
    if (ts.isObjectLiteralExpression(node)) {
      const declared = literalMemberNames(node, rel, index, new Set());
      if (members.every((m) => declared.includes(m))) found.push(`${rel} (shape)`);
    } else if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) {
      const declared = names(node.members);
      if (members.every((m) => declared.includes(m))) found.push(`${rel} (shape)`);
      for (const heritage of node.heritageClauses ?? []) {
        if (heritage.token === ts.SyntaxKind.ImplementsKeyword && mentionsType(heritage)) {
          found.push(`${rel} (implements)`);
        }
      }
    } else if (ts.isVariableDeclaration(node) && mentionsType(node.type)) {
      found.push(`${rel} (annotation)`);
    } else if (ts.isSatisfiesExpression(node) && mentionsType(node.type)) {
      found.push(`${rel} (satisfies)`);
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(source, visit);
  return found;
}

function adapterMemberNames(): string[] {
  const source = ts.createSourceFile(
    CONTRACT_MODULE,
    readFileSync(join(ROOT, CONTRACT_MODULE), "utf8"),
    ts.ScriptTarget.Latest,
    false,
    ts.ScriptKind.TS,
  );
  let names: string[] = [];
  ts.forEachChild(source, (node) => {
    if (
      ts.isInterfaceDeclaration(node) &&
      node.name.text === "WaitlistInvitationAdapter"
    ) {
      names = node.members
        .map((m) => (m.name && ts.isIdentifier(m.name) ? m.name.text : null))
        .filter((n): n is string => n !== null);
    }
  });
  if (names.length === 0) {
    throw new Error("WaitlistInvitationAdapter has no readable members");
  }
  return names;
}

describe("this module is UNREACHABLE from the application", () => {
  const EXPECTED_SUPPORTED_APPLICATION_EXTENSIONS = [
    "ts",
    "tsx",
    "js",
    "jsx",
    "mjs",
    "cjs",
  ] as const;

  const EXPECTED_SPECIAL_ROOT_NAMES = [
    "middleware",
    "instrumentation",
    "instrumentation-client",
  ] as const;

  it("the walker vocabulary is EXACTLY the supported vocabulary", () => {
    expect(
      [...APPLICATION_EXTENSIONS].sort(),
      "APPLICATION_EXTENSIONS drifted from the supported application vocabulary",
    ).toEqual([...EXPECTED_SUPPORTED_APPLICATION_EXTENSIONS].sort());

    for (const ext of EXPECTED_SUPPORTED_APPLICATION_EXTENSIONS) {
      expect(APPLICATION_FILE.test(`probe.${ext}`), `${ext} must be walked`).toBe(true);
    }
    expect(APPLICATION_FILE.test("probe.md")).toBe(false);
    expect(APPLICATION_FILE.test("probe.json")).toBe(false);
  });

  it("special roots are the full cross product of NAMES x SUPPORTED EXTENSIONS", () => {
    const expected = EXPECTED_SPECIAL_ROOT_NAMES.flatMap((name) =>
      EXPECTED_SUPPORTED_APPLICATION_EXTENSIONS.map((ext) => `${name}.${ext}`),
    );
    expect(expected).toContain("middleware.js");
    expect(expected.length).toBe(18);

    expect(
      [...specialRootCandidates()].sort(),
      "a supported shipped entry point spelling is no longer enumerated as a root",
    ).toEqual([...expected].sort());

    expect([...SPECIAL_ROOT_BASENAMES].sort()).toEqual(
      [...EXPECTED_SPECIAL_ROOT_NAMES].sort(),
    );

    expect(
      specialRootCandidates().some(
        (c) => c.startsWith("scripts/") || c.startsWith("tests/"),
      ),
    ).toBe(false);
  });

  const SANCTIONED_INTEGRATION_ENTRY = [
    "app/(app)/settings/waitlist/invite-actions.ts",
    "app/(app)/settings/waitlist/page.tsx",
    "app/(app)/waitlist/page.tsx",
    "app/(app)/settings/waitlist/over-invite/actions.ts",
    "app/(app)/settings/waitlist/over-invite/page.tsx",
    "app/(app)/waitlist/over-invite/page.tsx", // same owner page, at the standalone route
    "app/api/cron/waitlist-invitation-batches/route.ts",
  ];

  it("no prototype entry point is reachable from the SHIPPED APPLICATION, at ANY depth", { timeout: 30_000 }, () => {
    const reached = reachableFromApp();

    expect(reached.size, "the import graph walk found almost nothing").toBeGreaterThan(200);
    const liveModel = reached.get("lib/waitlist/admission-model.ts");
    expect(liveModel, "the live model is no longer reachable from the shipped application").toBeDefined();
    expect(liveModel!.length).toBeGreaterThan(1);
    const deepest = Math.max(...[...reached.values()].map((p) => p.length));
    expect(deepest, "the walk never went beyond a single hop").toBeGreaterThan(3);

    const rootsByModule = rootsReachingEachModule();
    for (const entry of PROTOTYPE_ENTRY_POINTS) {
      const rootSet = rootsByModule.get(entry);
      if (rootSet === undefined) continue;
      const unsanctioned = [...rootSet]
        .filter((r) => !SANCTIONED_INTEGRATION_ENTRY.includes(r))
        .sort();
      expect(
        unsanctioned.length === 0 ? null : unsanctioned.join("\n  "),
        `UNSANCTIONED shipped roots now reach ${entry}`,
      ).toBeNull();
    }

    const draft = reached.get("lib/waitlist/b4-invitation-draft.ts");
    expect(
      draft,
      "the practitioner binding is gone: nothing shipped reaches the composer's draft",
    ).toBeDefined();
    expect(SANCTIONED_INTEGRATION_ENTRY).toContain(draft![0]);
  });

  it("reads imports from the syntax tree, not from a pattern", () => {
    const cases: ReadonlyArray<[string, string, string]> = [
      ["plain static", 'import { A } from "@/x/a";', "@/x/a"],
      ["comment before specifier", 'import { A } from /* why */ "@/x/a";', "@/x/a"],
      ["comment and newline", 'import { A } from\n  // note\n  "@/x/a";', "@/x/a"],
      ["side-effect", 'import "@/x/a";', "@/x/a"],
      ["re-export", 'export { A } from "@/x/a";', "@/x/a"],
      ["export star", 'export * from "@/x/a";', "@/x/a"],
      ["dynamic", 'const f = () => import("@/x/a");', "@/x/a"],
      ["require", 'const a = require("@/x/a");', "@/x/a"],
      ["import equals", 'import a = require("@/x/a");', "@/x/a"],
      ["type-only", 'import type { A } from "@/x/a";', "@/x/a"],
      ["single quotes", "import { A } from '@/x/a';", "@/x/a"],
      ["import-type node", 'type E = import("@/x/a").Thing;', "@/x/a"],
      ["import-type, nested in a generic", 'type E = Array<import("@/x/a").Thing>;', "@/x/a"],
      ["triple-slash reference", '/// <reference path="./a.tsx" />\nexport const v = 1;', "./a.tsx"],
      [
        "reference without a ./ prefix",
        '/// <reference path="sub/a.tsx" />\nexport const v = 1;',
        "./sub/a.tsx",
      ],
    ];
    for (const [label, source, expected] of cases) {
      expect(importSpecifiers("probe.ts", source), `${label} produced no edge`).toContain(
        expected,
      );
    }

    const tsx = 'import { A } from "@/x/a";\nexport const V = () => <div a={1 as number} />;';
    expect(importSpecifiers("probe.tsx", tsx)).toContain("@/x/a");

    const notImports = [
      'const s = "import { A } from \'@/x/fake\'";',
      "// import { A } from \"@/x/fake\";",
      '/* import { A } from "@/x/fake"; */',
    ].join("\n");
    expect(importSpecifiers("probe.ts", notImports)).not.toContain("@/x/fake");
  });

  it("the fast path rests on a tsconfig property, not on a guess", () => {
    expect(COMPILER_OPTIONS.baseUrl).toBeUndefined();
    expect(Object.keys(COMPILER_OPTIONS.paths ?? {})).toEqual(["@/*"]);
    for (const bare of ["lib/waitlist/b4-invitation-draft", "components/waitlist/admission-row"]) {
      const resolved = ts.resolveModuleName(
        bare,
        join(ROOT, "app/probe.ts"),
        COMPILER_OPTIONS,
        ts.sys,
      );
      expect(resolved.resolvedModule?.resolvedFileName, `${bare} reached a repo file`).toBeUndefined();
    }
  });

  it("resolves specifiers with the compiler, not a candidate list", () => {
    const from = "app/(app)/settings/waitlist/page.tsx";

    expect(resolveSpecifier(from, "@/components/waitlist/admission-row.js")).toBe(
      "components/waitlist/admission-row.tsx",
    );
    expect(resolveSpecifier(from, "@/components/waitlist/admission-row")).toBe(
      "components/waitlist/admission-row.tsx",
    );
    expect(resolveSpecifier(from, "@/lib/waitlist/admission-model")).toBe(
      "lib/waitlist/admission-model.ts",
    );
    expect(resolveSpecifier(from, "@/lib/waitlist/admission-model.js")).toBe(
      "lib/waitlist/admission-model.ts",
    );
    expect(
      resolveSpecifier(
        "components/waitlist/admission-row.tsx",
        "@/lib/waitlist/b4-invitation-draft",
      ),
    ).toBe("lib/waitlist/b4-invitation-draft.ts");

    expect(resolveSpecifier(from, "react")).toBeNull();
    expect(resolveSpecifier(from, "next/link")).toBeNull();
    expect(resolveSpecifier(from, "@/does/not/exist")).toBeNull();
  });

  it("guards the COMPONENTS, not only the modules they import", () => {
    for (const component of [
      "components/waitlist/admission-row.tsx",
      "components/waitlist/invite-composer.tsx",
    ]) {
      const text = readFileSync(join(ROOT, component), "utf8");
      const specs = importSpecifiers(component, text);
      expect(
        specs.some((s) => s.includes("b4-invitation-draft")),
        `${component} no longer imports the prototype model`,
      ).toBe(true);
      expect(PROTOTYPE_ENTRY_POINTS as ReadonlyArray<string>).toContain(component);
    }
  });

  it("no SHIPPED APPLICATION path binds an adapter for this surface", { timeout: 30_000 }, () => {
    const members = adapterMemberNames();
    expect(members).toContain("inviteToBook");
    expect(members.length).toBeGreaterThan(4);

    const reachable = [...reachableFromApp().keys()];
    expect(reachable.length).toBeGreaterThan(200);

    const SANCTIONED_ADAPTER = [
      "lib/waitlist/invite-to-book-adapter.ts",
      "app/(app)/settings/waitlist/invite-actions.ts",
      "app/(app)/settings/waitlist/page.tsx",
    ];
    const offenders = reachable.flatMap((rel) =>
      rel === CONTRACT_MODULE || SANCTIONED_ADAPTER.includes(rel)
        ? []
        : adapterSignals(rel, readFileSync(join(ROOT, rel), "utf8"), members),
    );

    expect(
      [...new Set(offenders)].sort(),
      "a module the shipped application can reach is an invitation adapter",
    ).toEqual([]);

    expect(
      adapterSignals(
        SANCTIONED_ADAPTER[0],
        readFileSync(join(ROOT, SANCTIONED_ADAPTER[0]), "utf8"),
        members,
      ).length,
      "the integration adapter no longer looks like an adapter",
    ).toBeGreaterThan(0);
  });
});

describe("the adapter detector, exercised on sources that ARE adapters", () => {
  const M = adapterMemberNames();
  const CAPS =
    "capabilities: { enforcesScope: true, canResend: true, canCancel: true, canReturnToWaitlist: true, canRemove: true },";
  const LITERAL_BODY = [CAPS, ...M.filter((m) => m !== "capabilities").map((m) => `async ${m}() { return null as never; },`)].join("\n");
  const MID = Math.ceil(M.length / 2);
  const memberLine = (m: string) =>
    m === "capabilities" ? CAPS : `async ${m}() { return null as never; },`;
  const HALF_A = M.slice(0, MID).map(memberLine).join("\n");
  const HALF_B = M.slice(MID).map(memberLine).join("\n");
  const CLASS_BODY = [
    "capabilities = { enforcesScope: true, canResend: true, canCancel: true, canReturnToWaitlist: true, canRemove: true };",
    ...M.filter((m) => m !== "capabilities").map((m) => `async ${m}() { return null as never; }`),
  ].join("\n");

  it("catches every shape a real adapter can take", () => {
    const adapters: ReadonlyArray<[string, string]> = [
      ["bare object literal", `export const a = {\n${LITERAL_BODY}\n};`],
      [
        "annotated const",
        `export const a: WaitlistInvitationAdapter = {\n${LITERAL_BODY}\n};`,
      ],
      [
        "satisfies expression",
        `export const a = {\n${LITERAL_BODY}\n} satisfies WaitlistInvitationAdapter;`,
      ],
      ["class with implements", `export class A implements WaitlistInvitationAdapter {\n${CLASS_BODY}\n}`],
      ["class WITHOUT implements", `export class A {\n${CLASS_BODY}\n}`],
      ["returned from a factory", `export function make() {\n  return {\n${LITERAL_BODY}\n  };\n}`],
      ["assigned inside a function", `function f() {\n  const a = {\n${LITERAL_BODY}\n  };\n  return a;\n}`],
      [
        "split across two literals",
        `const half = {\n${HALF_A}\n};\nconst rest = {\n${HALF_B}\n};\nexport const a = { ...half, ...rest };`,
      ],
      [
        "re-wrapped whole literal",
        `const base = {\n${LITERAL_BODY}\n};\nexport const a = { ...base };`,
      ],
      [
        "spread chained through a third",
        `const c = {\n${HALF_B}\n};\nconst b = { ...c };\nconst d = {\n${HALF_A}\n};\nexport const a = { ...d, ...b };`,
      ],
      [
        "inline nested spread",
        `export const a = { ...{\n${HALF_A}\n}, ...{\n${HALF_B}\n} };`,
      ],
    ];
    for (const [label, source] of adapters) {
      expect(
        adapterSignals("probe.ts", source, M),
        `${label} was not detected as an adapter`,
      ).not.toEqual([]);
    }
  });

  it("does not cry wolf, or the guard gets loosened", () => {
    const innocent: ReadonlyArray<[string, string]> = [
      [
        "partial shape, one member missing",
        `export const a = {\n${CAPS}\n  async ${M[1] ?? "inviteToBook"}() { return null as never; },\n};`,
      ],
      [
        "type-only re-export of the name",
        'export type { WaitlistInvitationAdapter } from "@/lib/waitlist/invite-to-book-contract";',
      ],
      [
        "the name in a comment",
        "// a WaitlistInvitationAdapter would go here one day\nexport const a = 1;",
      ],
      [
        "the name in a string",
        'export const doc = "implements WaitlistInvitationAdapter";',
      ],
      ["an unrelated object", 'export const a = { inviteToBook: 1 };'],
    ];
    for (const [label, source] of innocent) {
      expect(adapterSignals("probe.ts", source, M), `${label} was falsely flagged`).toEqual([]);
    }
  });

  it("does not hang on a spread cycle", () => {
    const cyclic = `const a = { ...b, ${CAPS} };\nconst b = { ...a };\nexport const c = a;`;
    expect(cyclic).toContain(M[0]);
    expect(adapterSignals("probe.ts", cyclic, M)).toEqual([]);
  });

  it("a shape SPLIT ACROSS MODULES is still one shape", () => {
    const dir = "tests/fixtures/adapter-spread";
    const read = (f: string) => readFileSync(join(ROOT, dir, f), "utf8");
    const halves = [
      ...literalMemberNames(
        literalIndexOf(
          ts.createSourceFile("a.ts", read("parts-a.ts"), ts.ScriptTarget.Latest, false),
        ).locals.get("partsA")!,
        `${dir}/parts-a.ts`,
        literalIndexOf(
          ts.createSourceFile("a.ts", read("parts-a.ts"), ts.ScriptTarget.Latest, false),
        ),
        new Set(),
      ),
      ...literalMemberNames(
        literalIndexOf(
          ts.createSourceFile("b.ts", read("parts-b.ts"), ts.ScriptTarget.Latest, false),
        ).locals.get("partsB")!,
        `${dir}/parts-b.ts`,
        literalIndexOf(
          ts.createSourceFile("b.ts", read("parts-b.ts"), ts.ScriptTarget.Latest, false),
        ),
        new Set(),
      ),
    ];
    expect([...halves].sort()).toEqual([...M].sort());
    expect(adapterSignals(`${dir}/parts-a.ts`, read("parts-a.ts"), M)).toEqual([]);
    expect(adapterSignals(`${dir}/parts-b.ts`, read("parts-b.ts"), M)).toEqual([]);

    expect(
      adapterSignals(`${dir}/assembled.ts`, read("assembled.ts"), M),
    ).toContain(`${dir}/assembled.ts (shape)`);
  });

  it("the structural scan is a tripwire; REACHABILITY is the invariant", () => {
    expect(
      adapterSignals("probe.ts", "export const a = Object.assign({}, parts);", M),
    ).toEqual([]);

    expect(PROTOTYPE_ENTRY_POINTS).toContain(CONTRACT_MODULE);
  });

  it("tightens automatically when the contract grows a method", () => {
    const withExtra = [...M, "cancelEverything"];
    const todaysAdapter = `export const a = {\n${LITERAL_BODY}\n};`;
    expect(adapterSignals("probe.ts", todaysAdapter, M)).not.toEqual([]);
    expect(adapterSignals("probe.ts", todaysAdapter, withExtra)).toEqual([]);
  });
});

describe("DOM ids are unique per entry, injectively", () => {
  it("never maps two distinct entries onto one namespace", () => {
    const entries = [
      "a/b", "a:b", "a-b", "a_b", "a.b", "a b", "a#b", "a@b",
      "a_2f_b", "a_5f_b", "wl-a-b",
      "", "a", "A", "0",
      "\u00e9", "\u4e2d\u6587", '"q"', "<script>",
    ];
    const seen = new Map<string, string>();
    for (const entry of entries) {
      const id = waitlistDomId(entry, "reason-remove");
      const previous = seen.get(id);
      expect(
        previous,
        `${JSON.stringify(entry)} and ${JSON.stringify(previous)} share the id ${id}`,
      ).toBeUndefined();
      seen.set(id, entry);
      expect(id, `${JSON.stringify(entry)} produced an unusable id`).toMatch(
        /^[A-Za-z][A-Za-z0-9_-]*$/,
      );
    }
    expect(seen.size).toBe(entries.length);
  });

  it("keeps the entry and the suffix from bleeding into each other", () => {
    expect(waitlistDomId("a", "b-c")).not.toBe(waitlistDomId("a-b", "c"));
  });
});

describe("the state machine is invisible", () => {
  it("offers no Claim, Claim next, Reinvite or Record expired — by any spelling", () => {
    const actionVocabulary = [
      ...PRACTITIONER_ACTIONS,
      ...Object.values(PRACTITIONER_ACTION_LABEL),
    ]
      .join(" ")
      .toLowerCase();
    for (const forbidden of ["claim", "reinvite", "re-invite", "expire"]) {
      expect(
        actionVocabulary,
        `"${forbidden}" is a database verb, not a practitioner's action`,
      ).not.toContain(forbidden);
    }

    const everythingRendered = [
      ...Object.values(PRACTITIONER_STATUS_LABEL),
      ...Object.values(PRACTITIONER_ACTION_LABEL),
    ]
      .join(" ")
      .toLowerCase();
    for (const forbidden of ["record expired", "claim", "reinvite"]) {
      expect(everythingRendered, `"${forbidden}" reached the practitioner`).not.toContain(
        forbidden,
      );
    }
    expect(Object.values(PRACTITIONER_STATUS_LABEL)).toContain("Invitation expired");
  });

  it("never names an internal status in anything a practitioner reads", () => {
    const internal = ["claimed", "released", "converted", "requeue"];
    const rendered: string[] = [...Object.values(PRACTITIONER_STATUS_LABEL)];
    for (const status of WAITLIST_ENTRY_STATUSES) {
      for (const { context } of CONTEXTS) {
        rendered.push(practitionerStatusLabel(status, context));
        for (const action of PRACTITIONER_ACTIONS) {
          const verdict = practitionerActionAvailability(action, status, context);
          if (!verdict.available) rendered.push(verdict.reason);
        }
      }
    }
    const text = rendered.join(" ").toLowerCase();
    for (const word of internal) {
      expect(text, `"${word}" leaked into practitioner-facing copy`).not.toContain(word);
    }
  });

  it("an elapsed invitation reads as expired, though the entry is still `invited`", () => {
    expect(practitionerStatusLabel("invited", { invitationElapsed: true, invitationRedeemed: false })).toBe(
      "Invitation expired",
    );
    expect(practitionerStatusLabel("invited", { invitationElapsed: false, invitationRedeemed: false })).toBe(
      "Invitation created",
    );
    expect(
      practitionerStatusLabel("invited", {
        invitationElapsed: true,
        invitationRedeemed: true,
      }),
    ).toBe("Invitation created");
  });

  it("a previously invited person who is eligible again gets the ordinary invite", () => {
    for (const status of INVITE_TO_BOOK_STATUSES) {
      const surface = entryActionSurface(status);
      expect(surface.primary?.action).toBe("invite_to_book");
      expect(surface.primary?.label).toBe("Invite to book");
    }
    const everySendingControl = WAITLIST_ENTRY_STATUSES.flatMap((status) =>
      CONTEXTS.flatMap(({ context }) =>
        surfaceItems(status, context).filter((i) => i.action === "invite_to_book"),
      ),
    );
    expect(new Set(everySendingControl.map((i) => i.label)).size).toBeLessThanOrEqual(1);
  });
});

describe("every verdict is the live model's, not a second copy of it", () => {
  it("never offers a control the live model refuses", () => {
    let compared = 0;
    for (const status of WAITLIST_ENTRY_STATUSES) {
      for (const { name, context } of CONTEXTS) {
        for (const item of surfaceItems(status, context)) {
          const delegate = delegateFor(item.action, status);
          if (delegate === null) continue;
          const live = actionAvailability(delegate, status, context);
          compared += 1;
          expect(
            !item.available || live.available,
            `${item.action}@${status} (${name}) is offered while ${delegate} refuses it`,
          ).toBe(true);
        }
      }
    }
    expect(compared).toBeGreaterThan(20);
  });

  it("diverges from the live verdict ONLY where it fails closed, and only there", () => {
    const divergences: string[] = [];
    let inspected = 0;
    for (const status of WAITLIST_ENTRY_STATUSES) {
      for (const { name, context } of CONTEXTS) {
        for (const item of surfaceItems(status, context)) {
          const delegate = delegateFor(item.action, status);
          if (delegate === null) continue;
          const live = actionAvailability(delegate, status, context);
          inspected += 1;
          if (item.available !== live.available) {
            divergences.push(`${item.action}@${status}@${name}`);
          }
        }
      }
    }
    expect(divergences.sort()).toEqual([
      "cancel_invitation@invited@no invitation facts",
      "remove_from_waitlist@invited@elapsed AND unreadable (incoherent input)",
      "resend_invitation@invited@no invitation facts",
    ]);
    expect(inspected).toBeGreaterThan(20);
  });

  it("fails closed on an unreadable invitation rather than guessing", () => {
    const verdict = practitionerActionAvailability("return_to_waitlist", "invited", {
      invitationFactsUnknown: true,
      invitationElapsed: true,
    });
    expect(verdict.available).toBe(false);
    expect(verdict.available === false && verdict.reason).toBe(
      UNKNOWN_INVITATION_FAILS_CLOSED,
    );
  });

  it("treats a MISSING invitation context as unknown, not as a live invitation", () => {
    for (const raw of [undefined, {}]) {
      expect(normalizeInvitationContext("invited", raw)).toEqual({
        invitationFactsUnknown: true,
      });

      const actions = surfaceItems("invited", raw as AdmissionContext);
      const resend = actions.find((i) => i.action === "resend_invitation")!;
      const cancel = actions.find((i) => i.action === "cancel_invitation")!;
      expect(resend.available, "Resend offered on unknown facts").toBe(false);
      expect(cancel.available, "Cancel offered on unknown facts").toBe(false);
      expect(actions.map((i) => i.action)).not.toContain("return_to_waitlist");

      expect(practitionerStatusDetail("invited", raw as AdmissionContext)).toContain(
        "could not be checked",
      );
      expect(practitionerStatusLabel("invited", raw as AdmissionContext)).toBe(
        "Invitation created",
      );
    }

    const known = { invitationElapsed: false, invitationRedeemed: false };
    const live = surfaceItems("invited", known);
    expect(live.find((i) => i.action === "resend_invitation")!.available).toBe(true);
    expect(live.find((i) => i.action === "cancel_invitation")!.available).toBe(true);
  });

  it("treats PARTIAL invitation facts as unknown, not as a live invitation", () => {
    const partial: ReadonlyArray<[string, AdmissionContext]> = [
      ["elapsed only", { invitationElapsed: false }],
      ["elapsed only, true", { invitationElapsed: true }],
      ["a key with no fact", { invitationElapsed: undefined }],
      [
        "redemption stated, elapsed present but undefined",
        { invitationRedeemed: false, invitationElapsed: undefined },
      ],
      ["not-redeemed only", { invitationRedeemed: false }],
      ["facts-unknown explicitly false, nothing else", { invitationFactsUnknown: false }],
    ];
    for (const [label, context] of partial) {
      expect(
        normalizeInvitationContext("invited", context),
        `${label} was accepted as complete`,
      ).toEqual({ invitationFactsUnknown: true });

      const actions = surfaceItems("invited", context);
      for (const action of ["resend_invitation", "cancel_invitation"] as const) {
        expect(
          actions.find((i) => i.action === action)!.available,
          `${label}: ${action} was offered on incomplete facts`,
        ).toBe(false);
      }
      expect(practitionerStatusDetail("invited", context)).toContain("could not be checked");
    }
  });

  it("accepts the three shapes that ARE complete, and keeps their controls", () => {
    const complete: ReadonlyArray<[string, AdmissionContext]> = [
      ["explicitly unreadable", { invitationFactsUnknown: true }],
      ["redeemed", { invitationRedeemed: true }],
      ["live and unused", { invitationElapsed: false, invitationRedeemed: false }],
      ["run out, unused", { invitationElapsed: true, invitationRedeemed: false }],
    ];
    for (const [label, context] of complete) {
      expect(
        normalizeInvitationContext("invited", context),
        `${label} was discarded as incomplete`,
      ).toEqual(context);
    }

    const live = surfaceItems("invited", {
      invitationElapsed: false,
      invitationRedeemed: false,
    });
    expect(live.find((i) => i.action === "resend_invitation")!.available).toBe(true);
    expect(live.find((i) => i.action === "cancel_invitation")!.available).toBe(true);
    expect(
      entryActionSurface("invited", { invitationElapsed: true, invitationRedeemed: false })
        .primary?.action,
    ).toBe("return_to_waitlist");
  });

  it("discards every flag that accompanies an unknown invitation", () => {
    const CANONICAL = { invitationFactsUnknown: true };
    const cases: ReadonlyArray<[string, AdmissionContext]> = [
      ["unknown + redeemed", { invitationFactsUnknown: true, invitationRedeemed: true }],
      ["unknown + elapsed", { invitationFactsUnknown: true, invitationElapsed: true }],
      [
        "unknown + both",
        {
          invitationFactsUnknown: true,
          invitationRedeemed: true,
          invitationElapsed: true,
        },
      ],
      ["unknown alone", { invitationFactsUnknown: true }],
    ];

    for (const [label, context] of cases) {
      expect(
        normalizeInvitationContext("invited", context),
        `${label} kept a companion flag`,
      ).toEqual(CANONICAL);

      const detail = practitionerStatusDetail("invited", context);
      expect(detail).toContain("could not be checked");
      expect(detail, `${label}: claimed the invitation was used`).not.toContain("have used");
      expect(detail, `${label}: claimed the invitation ran out`).not.toContain("ran out");
      expect(practitionerStatusLabel("invited", context)).not.toBe("Invitation expired");

      for (const item of surfaceItems("invited", context)) {
        expect(item.available, `${label}: ${item.action} was offered`).toBe(false);
        const reason = item.available === false ? item.reason : "";
        expect(reason, `${label}: ${item.action} asserted a fact`).toContain(
          "could not be checked",
        );
      }
      expect(surfaceItems("invited", context).map((i) => i.action)).not.toContain(
        "return_to_waitlist",
      );
    }

    for (const status of WAITLIST_ENTRY_STATUSES) {
      expect(
        normalizeInvitationContext(status, {
          invitationFactsUnknown: true,
          invitationRedeemed: true,
        }),
      ).toEqual(CANONICAL);
    }
  });

  it("preserves a READABLE redeemed or elapsed invitation, unchanged", () => {
    const redeemed = { invitationRedeemed: true };
    expect(normalizeInvitationContext("invited", redeemed)).toEqual(redeemed);
    expect(practitionerStatusDetail("invited", redeemed)).toContain("have used");
    const removeOnRedeemed = surfaceItems("invited", redeemed).find(
      (i) => i.action === "remove_from_waitlist",
    )!;
    expect(
      removeOnRedeemed.available === false ? removeOnRedeemed.reason : "",
    ).toContain("already used their invitation");

    const elapsed = { invitationElapsed: true, invitationRedeemed: false };
    expect(normalizeInvitationContext("invited", elapsed)).toEqual(elapsed);
    expect(practitionerStatusLabel("invited", elapsed)).toBe("Invitation expired");
    expect(entryActionSurface("invited", elapsed).primary?.action).toBe(
      "return_to_waitlist",
    );
  });

  it("discards the partial fact rather than carrying it beside the unknown flag", () => {
    expect(normalizeInvitationContext("invited", { invitationElapsed: true })).toEqual({
      invitationFactsUnknown: true,
    });
    expect(
      normalizeInvitationContext("invited", { invitationElapsed: true }),
    ).not.toHaveProperty("invitationElapsed");
  });

  it("does not give a non-invited row invitation semantics", () => {
    for (const status of WAITLIST_ENTRY_STATUSES) {
      if (status === "invited") continue;
      expect(normalizeInvitationContext(status, undefined)).toEqual({});
      expect(normalizeInvitationContext(status, {})).toEqual({});
    }
    expect(entryActionSurface("waiting").primary?.action).toBe("invite_to_book");
    expect(entryActionSurface("waiting").primary?.available).toBe(true);
    expect(entryActionSurface("released").primary?.available).toBe(true);
  });

  it("lets unreadable facts beat a stale elapsed flag, everywhere at once", () => {
    const unreadable = { invitationFactsUnknown: true, invitationElapsed: true };

    expect(invitationHasRunOut(unreadable)).toBe(false);
    expect(practitionerStatusLabel("invited", unreadable)).toBe("Invitation created");
    expect(practitionerStatusDetail("invited", unreadable)).toContain("could not be checked");

    const actions = surfaceItems("invited", unreadable).map((i) => i.action);
    expect(actions).toContain("cancel_invitation");
    expect(actions).toContain("resend_invitation");
    for (const item of surfaceItems("invited", unreadable)) {
      if (item.action === "remove_from_waitlist") continue;
      expect(item.available, `${item.action} was offered on unreadable facts`).toBe(false);
    }

    const readable = {
      invitationFactsUnknown: false,
      invitationElapsed: true,
      invitationRedeemed: false,
    };
    expect(invitationHasRunOut(readable)).toBe(true);
    expect(practitionerStatusLabel("invited", readable)).toBe("Invitation expired");
  });

  it("reads a closed entry's refusal from the live model rather than restating it", () => {
    for (const status of ["converted", "removed"] as const) {
      for (const action of PRACTITIONER_ACTIONS) {
        const ours = practitionerActionAvailability(action, status);
        const live = actionAvailability("claim", status);
        expect(ours).toEqual(live);
      }
      const viaClaim = actionAvailability("claim", status);
      for (const live of ["expire", "release", "requeue", "remove"] as const) {
        expect(actionAvailability(live, status)).toEqual(viaClaim);
      }
    }
  });
});

describe("`Invite to book` accepts exactly the statuses the database can reach", () => {
  it("derives its domain from 0188's own transition table", () => {
    const sql = readFileSync(
      join(ROOT, "supabase/migrations/0188_new_client_waitlist_invitations.sql"),
      "utf8",
    );
    const edges = [...sql.matchAll(/\(\s*'(\w+)'\s*,\s*'(\w+)'\s*\)/g)].map((m) => [
      m[1],
      m[2],
    ]);
    expect(edges.length).toBeGreaterThan(10);

    const reachesClaimed = WAITLIST_ENTRY_STATUSES.filter(
      (s) => s === "claimed" || edges.some(([from, to]) => from === s && to === "claimed"),
    );
    expect(new Set(INVITE_TO_BOOK_STATUSES)).toEqual(new Set(reachesClaimed));
  });

  it("sends `expired` and `released` back to the queue instead", () => {
    for (const status of ["expired", "released"] as const) {
      const surface = entryActionSurface(status);
      expect(surface.primary?.action).toBe("return_to_waitlist");
      const invite = practitionerActionAvailability("invite_to_book", status);
      expect(invite.available).toBe(false);
    }
  });
});

describe("the row's action surface", () => {
  it("gives a closed entry nothing at all", () => {
    for (const status of ["converted", "removed"] as const) {
      expect(entryActionSurface(status)).toEqual({ primary: null, secondary: [] });
    }
  });

  it("leaves a live invitation with no primary action", () => {
    const surface = entryActionSurface("invited", { invitationElapsed: false, invitationRedeemed: false });
    expect(surface.primary).toBeNull();
    expect(surface.secondary.map((i) => i.action)).toEqual([
      "resend_invitation",
      "cancel_invitation",
      "remove_from_waitlist",
    ]);
  });

  it("promotes `Return to waitlist` once the invitation has run out", () => {
    const surface = entryActionSurface("invited", { invitationElapsed: true, invitationRedeemed: false });
    expect(surface.primary?.action).toBe("return_to_waitlist");
    expect(surface.secondary.map((i) => i.action)).not.toContain("cancel_invitation");
  });

  it("renders an elapsed invitation EXACTLY as the expired entry it becomes", () => {
    const elapsed = entryActionSurface("invited", { invitationElapsed: true, invitationRedeemed: false });
    const expired = entryActionSurface("expired");
    const shape = (s: ReturnType<typeof entryActionSurface>) => ({
      primary: s.primary
        ? { action: s.primary.action, label: s.primary.label, available: s.primary.available }
        : null,
      secondary: s.secondary.map((i) => ({
        action: i.action,
        label: i.label,
        available: i.available,
        destructive: i.destructive,
      })),
    });
    expect(shape(elapsed)).toEqual(shape(expired));
    const reasons = (s: ReturnType<typeof entryActionSurface>) =>
      [...(s.primary ? [s.primary] : []), ...s.secondary]
        .map((i) => (i.available ? null : i.reason))
        .filter(Boolean);
    expect(reasons(elapsed)).toEqual(reasons(expired));
    expect(practitionerStatusLabel("invited", { invitationElapsed: true, invitationRedeemed: false })).toBe(
      practitionerStatusLabel("expired"),
    );
  });

  it("refuses to resend into a window that has already closed", () => {
    const verdict = practitionerActionAvailability("resend_invitation", "invited", {
      invitationElapsed: true,
      invitationRedeemed: false,
    });
    expect(verdict.available).toBe(false);
    expect(verdict.available === false && verdict.reason).toContain("Return them to the waitlist");
    expect(
      practitionerActionAvailability("resend_invitation", "invited", {
        invitationElapsed: false,
        invitationRedeemed: false,
      }).available,
    ).toBe(true);
  });

  it("never leaves a legacy held entry without a way out", () => {
    const actions = surfaceItems("claimed", {}).map((i) => i.action);
    expect(actions).toContain("invite_to_book");
    expect(actions).toContain("return_to_waitlist");
  });

  it("names the exit the row actually offers when removal is blocked", () => {
    const removeReason = (context: AdmissionContext) => {
      const item = surfaceItems("invited", context).find(
        (i) => i.action === "remove_from_waitlist",
      )!;
      return item.available === false ? item.reason : null;
    };

    expect(removeReason({ invitationElapsed: false, invitationRedeemed: false })).toContain(
      "Cancel their invitation",
    );
    expect(removeReason({ invitationElapsed: true, invitationRedeemed: false })).toBeNull();

    for (const [context, verb] of [
      [{ invitationElapsed: false, invitationRedeemed: false }, "Cancel"],
    ] as const) {
      const reason = removeReason(context)!;
      expect(reason).toContain(verb);
      const shown = surfaceItems("invited", context).map((i) => i.label);
      expect(
        shown.some((label) => label.startsWith(verb)),
        `"${reason}" points at a control this row does not show: ${shown.join(", ")}`,
      ).toBe(true);
    }
  });

  it("applies the unknown-over-elapsed precedence to the removal reason too", () => {
    const unreadable = { invitationFactsUnknown: true, invitationElapsed: true };
    const shown = surfaceItems("invited", unreadable);
    expect(shown.map((i) => i.action)).not.toContain("return_to_waitlist");

    const remove = shown.find((i) => i.action === "remove_from_waitlist")!;
    expect(remove.available).toBe(false);
    const reason = remove.available === false ? remove.reason : "";
    expect(reason).not.toContain("Return them to the waitlist");
    expect(reason).toContain("could not be checked");

    const readable = { invitationElapsed: true, invitationRedeemed: false };
    const readableActions = surfaceItems("invited", readable);
    expect(readableActions.map((i) => i.action)).toContain("return_to_waitlist");
    expect(
      readableActions.find((i) => i.action === "remove_from_waitlist")!.available,
    ).toBe(true);
  });

  it("never names a control the row is not showing, at any status or context", () => {
    const VERBS: ReadonlyArray<[string, PractitionerAction]> = [
      ["Cancel their invitation", "cancel_invitation"],
      ["Return them to the waitlist", "return_to_waitlist"],
    ];
    for (const status of WAITLIST_ENTRY_STATUSES) {
      for (const { name, context } of CONTEXTS) {
        const shown = surfaceItems(status, context);
        const actions = new Set(shown.map((i) => i.action));
        for (const item of shown) {
          if (item.available) continue;
          for (const [phrase, action] of VERBS) {
            if (!item.reason.includes(phrase)) continue;
            expect(
              actions.has(action),
              `${status} (${name}): "${item.label}" points at ${action}, which this row does not show`,
            ).toBe(true);
          }
        }
      }
    }
  });

  it("does not send a redeemed entry chasing a control that will refuse it too", () => {
    const item = surfaceItems("invited", { invitationRedeemed: true }).find(
      (i) => i.action === "remove_from_waitlist",
    )!;
    expect(item.available).toBe(false);
    const reason = item.available === false ? item.reason : "";
    expect(reason).toContain("already used their invitation");
    expect(reason).not.toContain("Cancel their invitation first");
  });

  it("marks exactly the two irreversible actions destructive", () => {
    const destructive = new Set(
      WAITLIST_ENTRY_STATUSES.flatMap((s) =>
        CONTEXTS.flatMap(({ context }) =>
          surfaceItems(s, context).filter((i) => i.destructive).map((i) => i.action),
        ),
      ),
    );
    expect(destructive).toEqual(new Set(["cancel_invitation", "remove_from_waitlist"]));
  });
});

describe("wiring state is not eligibility", () => {
  it("explains an unwired control by naming that control", () => {
    for (const item of surfaceItems("waiting", {})) {
      const state = controlState(item, null);
      expect(state.disabled).toBe(true);
      expect(state.reason).toContain(item.label);
      expect(state.reason?.toLowerCase()).not.toContain("sending is not available");
    }
  });

  it("keeps the eligibility reason when the entry itself forbids the action", () => {
    const item = surfaceItems("invited", { invitationRedeemed: true }).find(
      (i) => i.action === "resend_invitation",
    )!;
    expect(item.available).toBe(false);
    expect(controlState(item, null).reason).toBe(
      item.available === false ? item.reason : null,
    );
  });

  it("withholds resend from an adapter that cannot carry the scope it sends", () => {
    const item = surfaceItems("invited", { invitationElapsed: false, invitationRedeemed: false }).find(
      (i) => i.action === "resend_invitation",
    )!;
    expect(item.available).toBe(true);

    const halfWired = controlState(item, {
      enforcesScope: false,
      canResend: true,
      canCancel: true,
      canReturnToWaitlist: true,
      canRemove: true,
    });
    expect(halfWired.disabled).toBe(true);
    expect(halfWired.reason).toContain("booking window");

    expect(
      controlState(item, {
        enforcesScope: true,
        canResend: true,
        canCancel: true,
        canReturnToWaitlist: true,
        canRemove: true,
      }).disabled,
    ).toBe(false);
  });

  it("gates each action on the capabilities it actually needs — the full matrix", () => {
    const caps = (over: Partial<AdapterCapabilities> = {}): AdapterCapabilities => ({
      enforcesScope: true,
      canResend: true,
      canCancel: true,
      canReturnToWaitlist: true,
      canRemove: true,
      ...over,
    });
    const find = (
      status: WaitlistEntryStatus,
      context: AdmissionContext,
      action: PractitionerAction,
    ) => surfaceItems(status, context).find((i) => i.action === action)!;

    const live = { invitationElapsed: false, invitationRedeemed: false };
    const resend = find("invited", live, "resend_invitation");
    const cancel = find("invited", live, "cancel_invitation");
    const invite = find("waiting", {}, "invite_to_book");
    const requeue = find("released", {}, "return_to_waitlist");
    const remove = find("waiting", {}, "remove_from_waitlist");

    expect(controlState(resend, caps({ canResend: true, enforcesScope: false })).disabled).toBe(true);
    expect(controlState(resend, caps({ canResend: false, enforcesScope: true })).disabled).toBe(true);
    expect(controlState(resend, caps()).disabled).toBe(false);

    expect(controlState(invite, caps({ enforcesScope: false })).disabled).toBe(false);
    expect(controlState(invite, null).disabled).toBe(true);

    expect(controlState(cancel, caps({ canCancel: false })).disabled).toBe(true);
    expect(controlState(cancel, caps({ enforcesScope: false })).disabled).toBe(false);
    expect(controlState(requeue, caps({ canReturnToWaitlist: false })).disabled).toBe(true);
    expect(controlState(requeue, caps({ enforcesScope: false })).disabled).toBe(false);
    expect(controlState(remove, caps({ canRemove: false })).disabled).toBe(true);
    expect(controlState(remove, caps({ enforcesScope: false })).disabled).toBe(false);
  });

  it("is not ready to bind, because no adapter exists", () => {
    expect(readyToBind(null)).toBe(false);
    expect(readyToBind({
      enforcesScope: false,
      canResend: true,
      canCancel: true,
      canReturnToWaitlist: true,
      canRemove: true,
    })).toBe(false);
    expect(readyToBind({
      enforcesScope: true,
      canResend: true,
      canCancel: true,
      canReturnToWaitlist: true,
      canRemove: true,
    })).toBe(true);
  });
});

describe("the composer's draft", () => {
  const draft = (over: Partial<InviteDraft> = {}): InviteDraft => ({
    ...emptyDraft(),
    serviceId: "svc-1",
    ...over,
  });

  it("treats NO SERVICE as incomplete, and no permitted day as an error", () => {
    const noService = validateDraft(draft({ serviceId: null }));
    expect(noService.ok).toBe(false);
    expect(noService.ok === false && noService.errors.service).toBeTruthy();

    expect(validateDraft(draft({ allowedWeekdays: null })).ok).toBe(true);
    const empty = validateDraft(draft({ allowedWeekdays: [] }));
    expect(empty.ok).toBe(false);
    expect(empty.ok === false && empty.errors.days).toBeTruthy();
  });

  it("bounds the booking window", () => {
    expect(validateDraft(draft({ windowDays: 1 })).ok).toBe(true);
    expect(validateDraft(draft({ windowDays: 365 })).ok).toBe(true);
    for (const bad of [0, 366, 7.5]) {
      expect(validateDraft(draft({ windowDays: bad })).ok, `${bad}`).toBe(false);
    }
  });

  it("hands the adapter nothing at all for an invalid draft", () => {
    expect(draftToInviteInput("e1", draft({ serviceId: null }))).toBeNull();
    expect(draftToInviteInput("e1", draft())).toEqual({
      entryId: "e1",
      scope: { serviceId: "svc-1", windowDays: DEFAULT_BOOKING_WINDOW_DAYS, allowedWeekdays: null },
    });
  });

  it("refuses a service that is no longer selectable instead of widening the scope", () => {
    const withService = draft({ serviceId: "svc-gone" });
    expect(validateDraft(withService).ok).toBe(true);

    const judged = validateDraft(withService, { serviceIds: ["svc-1", "svc-2"] });
    expect(judged.ok).toBe(false);
    expect(judged.ok === false && judged.errors.service).toBeTruthy();

    expect(draftToInviteInput("e1", withService, { serviceIds: ["svc-1"] })).toBeNull();
    expect(sendState(withService, null, { serviceIds: ["svc-1"] }).disabled).toBe(true);

    expect(validateDraft(withService, { serviceIds: ["svc-gone"] }).ok).toBe(true);
    const unchosen = validateDraft(draft({ serviceId: null }), { serviceIds: [] });
    expect(unchosen.ok).toBe(false);
    expect(unchosen.ok === false && unchosen.errors.service).toBeTruthy();
  });

  it("derives the pressed preset from the value, so the two cannot disagree", () => {
    expect(activeWindowPreset(7)).toBe(7);
    expect(activeWindowPreset(9)).toBe("custom");
    expect(activeAllowedDaysPreset(null)).toBe("every");
    expect(activeAllowedDaysPreset([1, 2, 3, 4, 5])).toBe("weekdays");
    expect(activeAllowedDaysPreset([5, 4, 3, 2, 1])).toBe("weekdays");
    expect(activeAllowedDaysPreset([6, 0])).toBe("weekends");
    expect(activeAllowedDaysPreset([1, 3])).toBe("custom");
    for (const [preset, value] of Object.entries(ALLOWED_DAYS_PRESET_VALUES)) {
      expect(activeAllowedDaysPreset(value)).toBe(preset);
    }
  });

  it("renders weekdays Monday-first while keeping Sunday at index 0", () => {
    expect(WEEKDAYS_IN_DISPLAY_ORDER.map((d) => d.label)).toEqual([
      "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun",
    ]);
    expect(WEEKDAYS_IN_DISPLAY_ORDER.map((d) => d.index)).toEqual([1, 2, 3, 4, 5, 6, 0]);
    expect(WEEKDAYS_IN_DISPLAY_ORDER.find((d) => d.label === "Sun")?.index).toBe(0);
  });

  it("blocks the send for a fixable field before blaming the missing service", () => {
    const broken = sendState(draft({ windowDays: 999 }), null);
    expect(broken.disabled).toBe(true);
    expect(broken.reason).toContain("highlighted");

    const unbound = sendState(draft(), null);
    expect(unbound.disabled).toBe(true);
    expect(unbound.reason).toContain("Invite to book");

    const unscoped = sendState(draft(), {
      enforcesScope: false,
      canResend: true,
      canCancel: true,
      canReturnToWaitlist: true,
      canRemove: true,
    });
    expect(unscoped.disabled).toBe(true);
    expect(unscoped.reason).toContain("booking window");
  });

  it("offers presets that are all inside the bounds they claim", () => {
    for (const preset of BOOKING_WINDOW_PRESETS) {
      expect(validateDraft(draft({ windowDays: preset.days })).ok).toBe(true);
    }
  });
});

describe("the invited row describes a LIFECYCLE, never a delivery", () => {
  const DELIVERY_WORDS = /\bsent\b|\bdelivered\b|\bis out\b|\breceived\b|reached them|\bthey have a (live )?booking link\b/i;

  const INVITED_CONTEXTS: Array<[string, AdmissionContext]> = [
    ["no facts at all", {}],
    ["facts unreadable", { invitationFactsUnknown: true }],
    ["live and unused", { invitationElapsed: false, invitationRedeemed: false }],
    ["elapsed", { invitationElapsed: true, invitationRedeemed: false }],
    ["redeemed", { invitationElapsed: false, invitationRedeemed: true }],
    ["partial facts", { invitationElapsed: false }],
  ];

  it("never implies the email was sent, delivered or received", () => {
    for (const [name, context] of INVITED_CONTEXTS) {
      const detail = practitionerStatusDetail("invited", context);
      expect(detail, `${name}: "${detail}" claims delivery`).not.toMatch(DELIVERY_WORDS);
    }
    for (const [name, context] of INVITED_CONTEXTS) {
      const label = practitionerStatusLabel("invited", context);
      expect(label, `${name}: "${label}" claims delivery`).not.toMatch(DELIVERY_WORDS);
    }
  });

  it("says the invitation EXISTS when its state cannot be read", () => {
    const unknown = practitionerStatusDetail("invited", { invitationFactsUnknown: true });
    expect(unknown).toBe(
      "An invitation exists. Its current state could not be checked just now.",
    );
    expect(unknown).not.toMatch(/has been used|has not been used|ran out/i);
  });

  it("keeps the facts the row DOES carry specific", () => {
    expect(
      practitionerStatusDetail("invited", { invitationElapsed: false, invitationRedeemed: true }),
    ).toMatch(/used their invitation/i);
    expect(
      practitionerStatusDetail("invited", { invitationElapsed: true, invitationRedeemed: false }),
    ).toMatch(/ran out/i);
    expect(
      practitionerStatusDetail("invited", { invitationElapsed: false, invitationRedeemed: false }),
    ).toBe("Their invitation is active and has not been used yet.");
  });

  it("uses ONE vocabulary before the invitation exists too", () => {
    const beforeInvitation = practitionerStatusDetail("claimed", {});
    expect(beforeInvitation).toBe("Held for this studio. No invitation has been created yet.");
    expect(beforeInvitation).not.toMatch(/\bsent\b/i);

    const cannotResend = practitionerActionAvailability("resend_invitation", "claimed", {});
    expect(cannotResend.available).toBe(false);
    if (!cannotResend.available) {
      expect(cannotResend.reason).not.toMatch(/\bsent\b/i);
      expect(cannotResend.reason).toMatch(/no invitation has been created/i);
    }
  });

  it("keeps the base invited label delivery-neutral", () => {
    expect(PRACTITIONER_STATUS_LABEL.invited).toBe("Invitation created");
    expect(PRACTITIONER_STATUS_LABEL.invited).not.toMatch(DELIVERY_WORDS);
  });

  it("extends the same rule to every ACTION LABEL", () => {
    for (const [action, label] of Object.entries(PRACTITIONER_ACTION_LABEL)) {
      expect(label, `${action}: "${label}" claims delivery`).not.toMatch(DELIVERY_WORDS);
      expect(label, `${action}: "${label}" claims a previous send`).not.toMatch(
        /\bresend\b|send again/i,
      );
    }
    expect(PRACTITIONER_ACTION_LABEL.resend_invitation).toBe("Replace invitation");
  });

  it("keeps the internal identifier, and changes only the words", () => {
    expect(PRACTITIONER_ACTIONS).toContain("resend_invitation");
    expect(Object.keys(PRACTITIONER_ACTION_LABEL)).toContain("resend_invitation");
  });

  it("never claims a previous send in an action REFUSAL either", () => {
    for (const status of WAITLIST_ENTRY_STATUSES) {
      for (const action of PRACTITIONER_ACTIONS) {
        for (const [name, context] of INVITED_CONTEXTS) {
          const verdict = practitionerActionAvailability(action, status, context);
          if (verdict.available) continue;
          expect(
            verdict.reason,
            `${action}@${status} (${name}): "${verdict.reason}" claims a send`,
          ).not.toMatch(/\bresend\b|\bsent\b|send again/i);
        }
      }
    }
  });

  it("still discloses that replacing MINTS A NEW LINK and window", () => {
    expect(RESEND_MINTS_A_NEW_LINK).toMatch(/new booking link/i);
    expect(RESEND_MINTS_A_NEW_LINK).toMatch(/expiry window/i);
    expect(RESEND_MINTS_A_NEW_LINK).toMatch(/earlier link stops working/i);
    expect(RESEND_MINTS_A_NEW_LINK).not.toMatch(DELIVERY_WORDS);
    expect(RESEND_MINTS_A_NEW_LINK).not.toMatch(/\bresending\b/i);
  });

  it("leaves the capability gate exactly where it was", () => {
    const noAdapter = practitionerActionAvailability("resend_invitation", "invited", {
      invitationElapsed: false,
      invitationRedeemed: false,
    });
    expect(ACTION_CAPABILITIES.resend_invitation).toEqual(["canResend", "enforcesScope"]);
    expect(noAdapter).toBeDefined();
  });
});
