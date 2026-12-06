import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import ts from "typescript";

import { UNKNOWN_EXPLANATION, UNKNOWN_LABEL, PERMANENT_LINES } from "@/lib/finance/financial-copy";

vi.setConfig({ testTimeout: 30_000 });
import { summarizeCalendar } from "@/lib/finance/financial-briefing-model";
import type { FinancialUnknownCause } from "@/lib/finance/financial-fact";

const ROOT = path.resolve(__dirname, "../../..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");
const codeOnly = (src: string) =>
  src
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");

const FILES = {
  fact: "lib/finance/financial-fact.ts",
  copy: "lib/finance/financial-copy.ts",
  model: "lib/finance/financial-briefing-model.ts",
  loader: "lib/finance/financial-briefing.ts",
  page: "app/(app)/financials/page.tsx",
  spine: "app/(app)/financials/financial-spine.tsx",
} as const;

const SOURCE = Object.fromEntries(
  Object.entries(FILES).map(([k, rel]) => [k, read(rel)]),
) as Record<keyof typeof FILES, string>;
const CODE = Object.fromEntries(
  Object.entries(SOURCE).map(([k, src]) => [k, codeOnly(src)]),
) as Record<keyof typeof FILES, string>;
const ALL_CODE = Object.values(CODE).join("\n");

const ALL_CAUSES: FinancialUnknownCause[] = [
  "not_recorded",
  "unavailable",
  "unknowable",
  "not_yet_supported",
  "not_enumerable",
];

describe("NC1-3 — Slice 1 contains no money, from any of the three truth classes", () => {
  const LEDGERS = [
    "payment_charge_attempts",
    "charged_at",
    "refunded_at",
    "refund_status",
    "stripe_livemode",
    "appointment_settlements",
    "amount_cents",
    "quoted_amount_cents",
    "paid_cash",
    "paid_e_transfer",
    "still_owes",
    "price_cents",
    "price_paid_cents",
    "manual_fee_charge_attempts",
    "stripe_charge_attempts",
    "appointment_payments",
    "stripe_refunds",
    "stripe_refund_attempts",
  ];

  it.each(LEDGERS)("no executable reference to %s", (identifier) => {
    expect(ALL_CODE).not.toContain(identifier);
  });

  it("reads exactly ONE table, and it is appointments", () => {
    const tables = [...CODE.loader.matchAll(/\.from\((["'])([^"']+)\1\)/g)].map((m) => m[2]);
    expect(tables).toEqual(["appointments"]);
    expect(ALL_CODE.match(/\.from\(/g) ?? []).toHaveLength(1);
  });

  it("selects only status and starts_at — no amount, no price, no join", () => {
    expect(CODE.loader).toContain('.select("status, starts_at", { count: "exact" })');

    const projection = CODE.loader.match(/\.select\("([^"]+)"/)?.[1] ?? "";
    const columns = projection.split(",").map((c) => c.trim());
    expect(columns).toEqual(["status", "starts_at"]);
    for (const forbidden of ["price", "amount", "cent", "payment", "charge", "refund", "settle", "stripe"]) {
      expect(projection.toLowerCase(), projection).not.toContain(forbidden);
    }
    expect(projection).not.toContain("(");
  });
});

describe("NC4/NC9 — an absence has no coercion route to a number", () => {
  it("there is no valueOr / getOrElse / unwrapOr helper anywhere", () => {
    expect(ALL_CODE).not.toMatch(/\b(valueOr|getOrElse|unwrapOr|orZero|orDefault)\b/);
  });

  it("no fact is defaulted with ?? or || to a number or a currency string", () => {
    expect(ALL_CODE).not.toMatch(/\.value\s*(\?\?|\|\|)/);
    expect(ALL_CODE).not.toMatch(/(\?\?|\|\|)\s*["'`]\$?0/);
    for (const key of ["loader", "spine", "page", "fact", "copy"] as const) {
      expect(CODE[key], key).not.toMatch(/(\?\?|\|\|)\s*0\b/);
    }
  });

  it("the model's ONLY zero-default is the census counter, which is a real zero", () => {
    const defaults = [...CODE.model.matchAll(/[^\n]*(\?\?|\|\|)\s*0\b[^\n]*/g)].map((m) =>
      m[0].trim(),
    );
    expect(defaults).toEqual([
      "byStatus.set(row.status, (byStatus.get(row.status) ?? 0) + 1);",
      "const count = (status: AppointmentStatusName) => known(byStatus.get(status) ?? 0);",
    ]);
  });

  it("no figure is rendered as a bare dash or an em dash placeholder", () => {
    expect(CODE.spine).not.toMatch(/>\s*[-—–]\s*</);
  });

  it("the render path narrows the union rather than reading .value unguarded", () => {
    expect(CODE.spine).toMatch(/if \(!fact\.known\) return <Unknown cause=\{fact\.cause\} \/>;/);
    expect(CODE.spine).toMatch(/calendar\.completed\.known \?/);
  });
});

describe("NC7/NC8 — the causes are not collapsed at the render boundary", () => {
  it("every cause has its own label, explanation and SHAPE", () => {
    for (const cause of ALL_CAUSES) {
      expect(UNKNOWN_LABEL[cause]).toBeTruthy();
      expect(UNKNOWN_EXPLANATION[cause]).toBeTruthy();
      expect(CODE.spine).toContain(`${cause}:`);
    }
  });

  it("no shared 'Not available' fallback survives anywhere", () => {
    expect(ALL_CODE).not.toMatch(/Not available/i);
  });

  it("the permanent framing lines are all rendered", () => {
    expect(CODE.spine).toContain("PERMANENT_LINES");
    expect(PERMANENT_LINES).toHaveLength(3);
    for (const line of PERMANENT_LINES) expect(line.length).toBeGreaterThan(40);
  });

  it("asserts no apply date for the historical boundary", () => {
    expect(SOURCE.copy).not.toMatch(/\b20\d\d-\d\d-\d\d\b/);
    expect(CODE.copy).not.toMatch(/\b(August|September|October)\b/);
  });
});

function partitionMessages(): { coverage: string; withdrawal: string } {
  const sf = ts.createSourceFile(
    FILES.spine,
    SOURCE.spine,
    ts.ScriptTarget.Latest,
     true,
    ts.ScriptKind.TSX,
  );

  let fn: ts.FunctionDeclaration | undefined;
  const findFn = (node: ts.Node): void => {
    if (ts.isFunctionDeclaration(node) && node.name?.text === "PartitionNote") fn = node;
    ts.forEachChild(node, findFn);
  };
  findFn(sf);
  if (!fn?.body) throw new Error("PartitionNote not found — this guard cannot run");

  const visibleText = (node: ts.Node): string => {
    const parts: string[] = [];
    const walk = (n: ts.Node): void => {
      if (ts.isJsxText(n)) parts.push(n.text);
      ts.forEachChild(n, walk);
    };
    walk(node);
    return parts.join(" ").replace(/\s+/g, " ").trim();
  };

  let coverage: string | undefined;
  let withdrawal: string | undefined;
  for (const statement of fn.body.statements) {
    if (
      ts.isIfStatement(statement) &&
      statement.expression.getText(sf).includes("partition.closed")
    ) {
      coverage = visibleText(statement.thenStatement);
    } else if (ts.isReturnStatement(statement) && statement.expression) {
      withdrawal = visibleText(statement);
    }
  }
  if (!coverage) throw new Error("no `if (partition.closed)` branch — the gate is gone");
  if (!withdrawal) throw new Error("no withdrawal branch — the retraction is gone");
  return { coverage, withdrawal };
}

function claimSentence(message: string): string {
  const sentence = message
    .split(/(?<=\.)\s+/)
    .find((part) => /account for every appointment/i.test(part));
  if (!sentence) throw new Error(`no claim sentence in: ${message}`);
  return sentence;
}

const PARTITION_STATUS_WORDS = ["still to happen", "completed", "cancelled", "no-show"];

describe("NC-claim — the partition note states status coverage, not row layout", () => {
  const messages = partitionMessages();
  const normalise = (text: string) => text.toLowerCase();

  it("EXTRACTION IS REAL: the two messages are distinct, non-trivial prose", () => {
    expect(messages.coverage.length).toBeGreaterThan(40);
    expect(messages.withdrawal.length).toBeGreaterThan(40);
    expect(messages.coverage).not.toEqual(messages.withdrawal);
    expect(messages.coverage.includes(messages.withdrawal)).toBe(false);
    expect(messages.withdrawal.includes(messages.coverage)).toBe(false);
  });

  it.each(PARTITION_STATUS_WORDS)("the COVERAGE claim enumerates %s", (word) => {
    const claim = claimSentence(messages.coverage);
    expect(normalise(claim), claim).toContain(word);
  });

  it.each(PARTITION_STATUS_WORDS)("the WITHDRAWAL claim enumerates %s", (word) => {
    const claim = claimSentence(messages.withdrawal);
    expect(normalise(claim), claim).toContain(word);
  });

  it("makes no claim that a line-by-line reading is exact", () => {
    expect(CODE.spine).not.toMatch(/exactly one line/i);
    expect(CODE.spine).not.toMatch(/on (exactly )?one (line|row)/i);
    expect(CODE.spine).not.toMatch(/each appointment appears once/i);
  });

  it("the COVERAGE message says where the fourth count is shown", () => {
    expect(normalise(messages.coverage)).toMatch(/next section/);
  });

  it("the calendar section really does NOT carry a completed row", () => {
    const calendarSection = CODE.spine.indexOf("The calendar");
    const completedSection = CODE.spine.indexOf("Work actually completed");
    expect(calendarSection).toBeGreaterThan(-1);
    expect(completedSection).toBeGreaterThan(calendarSection);
    const calendarRows = CODE.spine.slice(calendarSection, completedSection);
    expect(calendarRows).toContain('label="Appointments in this period"');
    expect(calendarRows).not.toContain('label="Completed"');
  });

  it("NO OWNER-FACING COPY CALLS THE TOTAL 'BOOKED'", () => {
    const calendarSection = CODE.spine.indexOf("The calendar");
    const completedSection = CODE.spine.indexOf("Work actually completed");
    const calendarRows = CODE.spine.slice(calendarSection, completedSection);
    const labels = [...calendarRows.matchAll(/label="([^"]+)"/g)].map((m) => m[1]);

    expect(labels).toContain("Appointments in this period");
    expect(labels).toContain("Still to happen");
    expect(labels.length).toBeGreaterThanOrEqual(5);

    for (const label of labels) {
      expect(normalise(label), label).not.toMatch(/book/);
    }
    expect(normalise(messages.coverage)).not.toMatch(/book/);
    expect(normalise(messages.withdrawal)).not.toMatch(/book/);
  });

  it("the total's label claims NOTHING about outcome, money or attendance", () => {
    const calendarSection = CODE.spine.indexOf("The calendar");
    const completedSection = CODE.spine.indexOf("Work actually completed");
    const calendarRows = CODE.spine.slice(calendarSection, completedSection);
    const total = [...calendarRows.matchAll(/label="([^"]+)"/g)][0][1];
    expect(total).toBe("Appointments in this period");
    for (const forbidden of [
      "booked",
      "confirmed",
      "completed",
      "revenue",
      "paid",
      "attended",
      "earned",
      "income",
    ]) {
      expect(normalise(total), total).not.toContain(forbidden);
    }
  });

  it("the claim is printed ONLY when the model says it holds", () => {
    expect(CODE.spine).toContain("if (partition.closed)");
    expect(CODE.spine).toContain("if (!booked.known) return null;");
  });

  it("THE FACT ITSELF: the five categories really do sum to booked when closed", () => {
    const REF = new Date("2026-08-27T12:00:00.000Z");
    const BEFORE = "2026-08-27T11:00:00.000Z";
    const AFTER = "2026-08-27T13:00:00.000Z";
    for (const statuses of [
      ["confirmed", "completed", "cancelled", "no_show"],
      ["completed", "completed", "completed"],
      [],
      ["cancelled", "no_show", "no_show", "confirmed", "completed", "completed"],
      ["confirmed", "confirmed", "confirmed"],
    ]) {
      const census = summarizeCalendar(
        statuses.map((status, i) => ({ status, starts_at: i % 2 === 0 ? BEFORE : AFTER })),
        REF,
      );
      expect(census.partition.closed, statuses.join(",")).toBe(true);
      const parts = [
        census.stillToHappen,
        census.pastConfirmed,
        census.completed,
        census.cancelled,
        census.noShow,
      ];
      expect(parts.every((f) => f.known)).toBe(true);
      expect(census.booked.known).toBe(true);
      const sum = parts.reduce((total, f) => total + (f.known ? f.value : NaN), 0);
      expect(sum, statuses.join(",")).toBe(census.booked.known ? census.booked.value : NaN);
    }
  });

  it("and the withdrawal is what the model asks for when it does NOT hold", () => {
    const census = summarizeCalendar(
      [
        { status: "rescheduled", starts_at: "2026-08-27T13:00:00.000Z" },
        { status: "completed", starts_at: "2026-08-27T11:00:00.000Z" },
      ],
      new Date("2026-08-27T12:00:00.000Z"),
    );
    expect(census.partition.closed).toBe(false);
    expect(census.partition.unrecognisedStatuses).toEqual(["rescheduled"]);
    expect(normalise(messages.withdrawal)).toMatch(
      /do not account for every appointment in this period/,
    );
  });
});

describe("NC-auth — the gate precedes the read, and claims no more than it is", () => {
  it("the role refusal is the FIRST statement of the loader", () => {
    expect(CODE.loader).toMatch(
      /Promise<FinancialsView>\s*\{\s*if \(practitioner\.role !== "owner"\) return \{ access: "refused" \};/,
    );
  });

  it("the page refuses before it renders the spine", () => {
    const refusal = CODE.page.indexOf('view.access === "refused"');
    const spine = CODE.page.indexOf("<FinancialSpine");
    expect(refusal).toBeGreaterThan(-1);
    expect(spine).toBeGreaterThan(refusal);
  });

  it("does not describe itself as a database boundary", () => {
    const claims = /owner-only (data|database|row) boundary|RLS[^.]{0,40}owner/i;
    expect(SOURCE.loader).not.toMatch(claims);
    expect(SOURCE.page).not.toMatch(claims);
  });

  it("states in source that the gate is application-layer only", () => {
    const prose = SOURCE.loader.replace(/^\s*(\/\/|\*)/gm, " ").replace(/\s+/g, " ");
    expect(prose).toMatch(/is_studio_member/);
    expect(prose).toMatch(/NOT a database boundary/i);
    expect(prose).toMatch(/decides who is SHOWN the aggregate/i);
  });

  it("financial truth is never cached", () => {
    expect(CODE.page).toContain('export const dynamic = "force-dynamic"');
  });
});

describe("NC-readonly — no mutation, no RPC, no schema", () => {
  it.each([".insert(", ".update(", ".delete(", ".upsert(", ".rpc("])(
    "no %s anywhere in the slice",
    (verb) => {
      expect(ALL_CODE).not.toContain(verb);
    },
  );

  it("no migration, trigger or policy text is introduced by the slice", () => {
    expect(ALL_CODE).not.toMatch(/create (table|policy|index|function)/i);
  });
});

describe("NC-mobile/a11y — order carries the meaning, colour never does", () => {
  it("the provenance chain cannot be re-sequenced by a viewport", () => {
    expect(CODE.spine).not.toMatch(/\border-\d/);
    expect(CODE.spine).not.toMatch(/\b(flex-row-reverse|flex-col-reverse)\b/);
    expect(CODE.spine).not.toMatch(/\bgrid-cols-/);
  });

  it("renders the sections in the frozen Direction B order", () => {
    const order = [
      "The calendar",
      "Work actually completed",
      "Where the completed work went",
      "Money in this period",
    ].map((heading) => CODE.spine.indexOf(heading));
    expect(order.every((i) => i > -1)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it("nothing is pinned to a fixed pixel width that could overflow a phone", () => {
    expect(CODE.spine).not.toMatch(/(?<![\w-])w-\[\d+px\]/);
    expect(CODE.spine).toContain("max-w-[920px]");
    expect(CODE.spine).toContain("min-w-0");
  });

  it("headings are real headings, not styled captions", () => {
    const h2s = CODE.spine.match(/<SectionLabel as="h2">/g) ?? [];
    expect(h2s.length).toBeGreaterThanOrEqual(4);
    expect((CODE.spine.match(/<h1/g) ?? []).length).toBe(1);
  });

  it("load-bearing financial explanation never rides on muted-over-sunken", () => {
    for (const [name, code] of Object.entries(CODE)) {
      for (const line of code.split("\n")) {
        const bad = line.includes("text-fg-muted") && line.includes("bg-surface-sunken");
        expect(bad, `${name}: ${line.trim()}`).toBe(false);
      }
    }
  });

  it("every decorative mark is hidden from assistive technology and paired with text", () => {
    expect(CODE.spine).toContain('aria-hidden="true"');
    expect(CODE.spine).toContain("UNKNOWN_LABEL[cause]");
  });

  it("the active period is announced, not only painted", () => {
    expect(CODE.spine).toMatch(/aria-current=\{active \? "page" : undefined\}/);
  });
});

describe("NC-scope — the later slices are absent, and say so", () => {
  it("names both unbuilt sections in a sentence rather than a zero", () => {
    expect(CODE.spine).toContain("DISPOSITION_CHAIN_NOT_YET");
    expect(CODE.spine).toContain("MONEY_BRIDGES_NOT_YET");
    expect(CODE.spine).toContain('<Unknown cause="not_yet_supported" />');
  });

  it("does not register or advertise the route", () => {
    const registry = read("lib/search/navigation-registry.ts");
    expect(registry).toContain('route: "/financials"');
    const navEntries = registry.slice(0, registry.indexOf("NON_SEARCHABLE_ROUTES"));
    expect(navEntries).not.toContain("/financials");
  });
});

const COMPILER_OPTIONS: ts.CompilerOptions = (() => {
  const raw = ts.readConfigFile(path.join(ROOT, "tsconfig.json"), ts.sys.readFile);
  if (raw.error) {
    throw new Error(
      `cannot read tsconfig.json, so module resolution cannot be trusted: ${ts.flattenDiagnosticMessageText(raw.error.messageText, " ")}`,
    );
  }
  return ts.parseJsonConfigFileContent(raw.config, ts.sys, ROOT).options;
})();

const RESOLUTION_CACHE = ts.createModuleResolutionCache(ROOT, (x) => x, COMPILER_OPTIONS);

type Resolution =
  | { kind: "local"; file: string }
  | { kind: "external"; file: string }
  | { kind: "unresolved" };

type Resolver = (specifier: string, fromFile: string) => Resolution;

const compilerResolver: Resolver = (specifier, fromFile) => {
  const { resolvedModule } = ts.resolveModuleName(
    specifier,
    fromFile,
    COMPILER_OPTIONS,
    ts.sys,
    RESOLUTION_CACHE,
  );
  if (!resolvedModule) return { kind: "unresolved" };
  const file = resolvedModule.resolvedFileName;
  const external =
    resolvedModule.isExternalLibraryImport === true || file.includes("/node_modules/");
  return external ? { kind: "external", file } : { kind: "local", file };
};

type SiteKind = "resolved_local" | "resolved_external" | "type_only" | "unresolved";

type SiteSyntax = "import" | "export-from" | "import-type" | "dynamic-import";

type DependencySite = {
  kind: SiteKind;
  syntax: SiteSyntax;
  detail: string;
  specifier?: string;
  file?: string;
};

const isErasedModuleReference = (node: ts.ImportDeclaration | ts.ExportDeclaration): boolean => {
  if (ts.isImportDeclaration(node)) {
    const clause = node.importClause;
    if (!clause) return false;
    if (clause.isTypeOnly) return true;
    if (clause.name) return false;
    const bindings = clause.namedBindings;
    if (bindings && ts.isNamedImports(bindings)) {
      return bindings.elements.length > 0 && bindings.elements.every((e) => e.isTypeOnly);
    }
    return false;
  }
  if (node.isTypeOnly) return true;
  const clause = node.exportClause;
  if (clause && ts.isNamedExports(clause)) {
    return clause.elements.length > 0 && clause.elements.every((e) => e.isTypeOnly);
  }
  return false;
};

function scanDependencies(
  source: string,
  fileName: string,
  resolver: Resolver = compilerResolver,
): DependencySite[] {
  const sf = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
     true,
    fileName.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );

  const sites: DependencySite[] = [];
  const at = (node: ts.Node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;

  const dependency = (
    specifierNode: ts.Node | undefined,
    syntax: SiteSyntax,
    site: ts.Node,
    typeOnly: boolean,
  ) => {
    if (!specifierNode || !ts.isStringLiteralLike(specifierNode)) {
      sites.push({
        kind: "unresolved",
        syntax,
        detail: `line ${at(site)}: ${syntax} — the specifier is not a literal, so it cannot be followed`,
      });
      return;
    }
    const specifier = specifierNode.text;
    const resolution = resolver(specifier, fileName);
    if (resolution.kind === "unresolved") {
      sites.push({
        kind: "unresolved",
        syntax,
        detail: `line ${at(site)}: ${syntax} "${specifier}" — the compiler cannot resolve it`,
        specifier,
      });
      return;
    }
    sites.push({
      kind: typeOnly
        ? "type_only"
        : resolution.kind === "external"
          ? "resolved_external"
          : "resolved_local",
      syntax,
      detail: `line ${at(site)}: ${syntax} "${specifier}"`,
      specifier,
      file: resolution.file,
    });
  };

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) {
      dependency(node.moduleSpecifier, "import", node, isErasedModuleReference(node));
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
      dependency(node.moduleSpecifier, "export-from", node, isErasedModuleReference(node));
    } else if (ts.isImportTypeNode(node)) {
      dependency(
        ts.isLiteralTypeNode(node.argument) ? node.argument.literal : undefined,
        "import-type",
        node,
         true,
      );
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword
    ) {
      dependency(node.arguments[0], "dynamic-import", node, /* typeOnly */ false);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return sites;
}

function localTargets(sites: readonly DependencySite[]): string[] {
  const out: string[] = [];
  for (const site of sites) {
    const isLocal = site.kind === "resolved_local" || site.kind === "type_only";
    if (isLocal && site.file && !site.file.includes("/node_modules/")) out.push(site.file);
  }
  return out;
}

function violationsOf(sites: readonly DependencySite[]): string[] {
  return sites.filter((s) => s.kind === "unresolved").map((s) => s.detail);
}

const dependencySites = (file: string): DependencySite[] =>
  scanDependencies(readFileSync(file, "utf8"), file);

function dependencyViolations(source: string, fileName: string): string[] {
  return violationsOf(scanDependencies(source, fileName));
}

function specifiersOfSource(source: string, fileName: string): string[] {
  return scanDependencies(source, fileName)
    .map((site) => site.specifier)
    .filter((specifier): specifier is string => specifier !== undefined);
}

function walkFrom(
  entries: readonly string[],
  sitesOf: (file: string) => DependencySite[] = dependencySites,
): Map<string, string | null> {
  const reached = new Map<string, string | null>();
  const queue: Array<[string, string | null]> = entries.map((e) => [path.join(ROOT, e), null]);
  while (queue.length > 0) {
    const [file, via] = queue.shift()!;
    if (reached.has(file)) continue;
    reached.set(file, via);
    for (const target of localTargets(sitesOf(file))) {
      if (!reached.has(target)) queue.push([target, path.relative(ROOT, file)]);
    }
  }
  return reached;
}

const FIN_ENTRIES = Object.values(FILES);
const CLOSURE = walkFrom(FIN_ENTRIES);
const CLOSURE_REL = [...CLOSURE.keys()].map((f) => path.relative(ROOT, f)).sort();

const FORBIDDEN_ON_THE_PATH = [
  "price_cents",
  "price_paid_cents",
  "quoted_amount_cents",
  "amount_cents",
  "payment_charge_attempts",
  "appointment_settlements",
  "manual_fee_charge_attempts",
  "stripe_charge_attempts",
  "appointment_payments",
  "stripe_refunds",
  "stripe_refund_attempts",
  "charged_at",
  "refunded_at",
  "refund_status",
  "stripe_livemode",
  "inferStripeLivemode",
];

function forbiddenValueOccurrences(source: string, fileName: string): string[] {
  const sf = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
     true,
    fileName.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const hits: string[] = [];
  const visit = (node: ts.Node, inType: boolean): void => {
    const nowInType =
      inType ||
      ts.isTypeNode(node) ||
      ts.isTypeAliasDeclaration(node) ||
      ts.isInterfaceDeclaration(node);
    const carriesText =
      ts.isIdentifier(node) ||
      ts.isPrivateIdentifier(node) ||
      ts.isStringLiteralLike(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node) ||
      ts.isJsxText(node);
    if (!nowInType && carriesText) {
      for (const id of FORBIDDEN_ON_THE_PATH) {
        if (node.text.includes(id)) {
          const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
          hits.push(`line ${line + 1}: "${id}"`);
        }
      }
    }
    if (ts.isHeritageClause(node)) {
      const erased = nowInType || node.token !== ts.SyntaxKind.ExtendsKeyword;
      for (const entry of node.types) {
        visit(entry.expression, erased);
        for (const typeArgument of entry.typeArguments ?? []) {
          visit(typeArgument, /* inType */ true);
        }
      }
      return;
    }
    ts.forEachChild(node, (child) => visit(child, nowInType));
  };
  visit(sf, /* inType */ false);
  return hits;
}

type Shape = [name: string, source: string, expected: string[]];

const MODULE_REFERENCE_SHAPES: Shape[] = [
  ["default import", 'import x from "@/lib/finance/financial-fact";', ["@/lib/finance/financial-fact"]],
  ["named import", 'import { known } from "@/lib/finance/financial-fact";', ["@/lib/finance/financial-fact"]],
  ["namespace import", 'import * as ns from "@/lib/finance/financial-fact";', ["@/lib/finance/financial-fact"]],
  ["side-effect import", 'import "@/lib/finance/financial-fact";', ["@/lib/finance/financial-fact"]],
  ["export-from", 'export { known } from "@/lib/finance/financial-fact";', ["@/lib/finance/financial-fact"]],
  ["export-star", 'export * from "@/lib/finance/financial-fact";', ["@/lib/finance/financial-fact"]],
  ["export-star-as", 'export * as ns from "@/lib/finance/financial-fact";', ["@/lib/finance/financial-fact"]],
  ["dynamic import", 'const p = import("@/lib/finance/financial-fact");', ["@/lib/finance/financial-fact"]],
  ["dynamic import, template literal", "const p = import(`@/lib/finance/financial-fact`);", ["@/lib/finance/financial-fact"]],
  ["explicit .js specifier", 'import "@/lib/finance/financial-fact.js";', ["@/lib/finance/financial-fact.js"]],
  ["import type", 'import type { Fact } from "@/lib/finance/financial-fact";', ["@/lib/finance/financial-fact"]],
  ["inline type specifier", 'import { type Fact } from "@/lib/finance/financial-fact";', ["@/lib/finance/financial-fact"]],
  ["export type from", 'export type { Fact } from "@/lib/finance/financial-fact";', ["@/lib/finance/financial-fact"]],
  ["import type position", 'type X = import("@/lib/finance/financial-fact").Fact<number>;', ["@/lib/finance/financial-fact"]],
  ["line-commented import", '// import "@/lib/finance/financial-fact";', []],
  ["block-commented import", '/* import "@/lib/finance/financial-fact"; */', []],
  ["a string that spells one", `const s = 'import "@/lib/finance/financial-fact"';`, []],
  ["a non-literal dynamic import", "const p = import(dynamicName);", []],
];

describe("NC-reach — the extractor sees every ESM module reference", () => {
  it.each(MODULE_REFERENCE_SHAPES)("%s", (_name, source, expected) => {
    expect(specifiersOfSource(source, path.join(ROOT, "lib/finance/probe.ts"))).toEqual(expected);
    expect(specifiersOfSource(source, path.join(ROOT, "lib/finance/probe.tsx"))).toEqual(expected);
  });

  it("an ESM edge is walked TRANSITIVELY, not just recognised at the entry", () => {
    const CHAIN: Record<string, string> = {
      [FILES.model]: 'import "@/lib/finance/financial-copy";',
      "lib/finance/financial-copy.ts": 'import "@/lib/dashboard/practice-metrics";',
    };
    const reached = walkFrom([FILES.model], (file) =>
      scanDependencies(CHAIN[path.relative(ROOT, file)] ?? "", file),
    );
    expect([...reached.keys()].map((f) => path.relative(ROOT, f))).toEqual([
      FILES.model,
      "lib/finance/financial-copy.ts",
      "lib/dashboard/practice-metrics.ts",
    ]);
  });

  it("THE MONEY MODULE: an ESM edge to it resolves, and it really is a money path", () => {
    const entry = path.join(ROOT, FILES.model);
    const specs = specifiersOfSource('import "@/lib/dashboard/practice-metrics";', entry);
    expect(specs).toEqual(["@/lib/dashboard/practice-metrics"]);

    const resolution = compilerResolver(specs[0], entry);
    expect(resolution.kind).toBe("local");
    expect(
      resolution.kind === "local" ? path.relative(ROOT, resolution.file) : resolution.kind,
    ).toBe("lib/dashboard/practice-metrics.ts");

    const money = codeOnly(read("lib/dashboard/practice-metrics.ts"));
    expect(FORBIDDEN_ON_THE_PATH.filter((id) => money.includes(id))).not.toEqual([]);
  });
});

describe("NC-static — an unreadable or unresolvable dependency is a violation", () => {
  const probe = path.join(ROOT, "lib/finance/probe.ts");

  it.each([
    ['import("@/lib/dashboard/" + "practice-metrics");', "concatenated specifier"],
    ['const s = "@/lib/dashboard/practice-metrics"; import(s);', "variable specifier"],
    ['import(c ? "./a" : "@/lib/dashboard/practice-metrics");', "conditional specifier"],
    ["import(`@/lib/dashboard/${name}`);", "substituted template"],
  ])("%s is UNRESOLVED, not absent", (source) => {
    const sites = scanDependencies(source, probe);
    expect(sites.map((s) => s.kind)).toEqual(["unresolved"]);
    expect(violationsOf(sites).join(" ")).toMatch(/not a literal/);
    expect(localTargets(sites)).toEqual([]);
  });

  it("NO CONSTANT FOLDING: a concatenation naming a SAFE module is rejected too", () => {
    const sites = scanDependencies('import("@/lib/finance/" + "financial-fact");', probe);
    expect(sites.map((s) => s.kind)).toEqual(["unresolved"]);
  });

  it("a literal the compiler cannot resolve is a violation", () => {
    for (const source of ['import "@/lib/does/not/exist";', 'import "./nope/nowhere";']) {
      const sites = scanDependencies(source, probe);
      expect(sites.map((s) => s.kind), source).toEqual(["unresolved"]);
      expect(violationsOf(sites).join(" ")).toMatch(/cannot resolve/);
    }
  });

  it("EVERY SITE HAS EXACTLY ONE KIND", () => {
    const kindsOf = (source: string) => scanDependencies(source, probe).map((s) => s.kind);
    expect(kindsOf('import "@/lib/finance/financial-fact";')).toEqual(["resolved_local"]);
    expect(kindsOf('import * as React from "react";')).toEqual(["resolved_external"]);
    expect(kindsOf('import type { Fact } from "@/lib/finance/financial-fact";')).toEqual([
      "type_only",
    ]);
    expect(kindsOf("import(x);")).toEqual(["unresolved"]);
    expect(kindsOf('import "@/lib/does/not/exist";')).toEqual(["unresolved"]);

    const mixed = scanDependencies(
      [
        'import "@/lib/finance/financial-fact";',
        'import * as React from "react";',
        'import type { Fact } from "@/lib/finance/financial-copy";',
        "import(x);",
      ].join("\n"),
      probe,
    );
    expect(mixed.map((s) => s.kind).sort()).toEqual(
      ["resolved_external", "resolved_local", "type_only", "unresolved"].sort(),
    );
    expect(mixed).toHaveLength(4);
  });

  it("NO MODULE IN THE FIN CLOSURE HAS AN UNREADABLE DEPENDENCY", () => {
    const offences: string[] = [];
    for (const [file, via] of CLOSURE) {
      const rel = path.relative(ROOT, file);
      for (const violation of dependencyViolations(readFileSync(file, "utf8"), file)) {
        offences.push(`${rel} ${violation} (reached via ${via ?? "entry point"})`);
      }
    }
    expect(offences).toEqual([]);
  });

  it("LOAD-BEARING: a recognised literal the resolver cannot resolve turns the guard RED", () => {
    const blindResolver: Resolver = () => ({ kind: "unresolved" });
    const sites = scanDependencies('import "@/lib/finance/financial-fact";', probe, blindResolver);
    expect(sites.map((s) => s.kind)).toEqual(["unresolved"]);
    expect(localTargets(sites)).toEqual([]);

    const reached = walkFrom(FIN_ENTRIES, (file) =>
      scanDependencies(readFileSync(file, "utf8"), file, blindResolver),
    );
    expect(reached.size).toBe(FIN_ENTRIES.length);

    expect(violationsOf(dependencySites(path.join(ROOT, FILES.model)))).toEqual([]);
  });
});

describe("NC-reach — no money path is in FIN Slice 1's static ESM closure", () => {
  it("ANTI-VACUITY: the walk actually resolved a real graph", () => {
    expect(CLOSURE.size).toBeGreaterThanOrEqual(12);
    expect(CLOSURE_REL).toContain("lib/booking/reporting-period.ts");
    expect(CLOSURE_REL).toContain("lib/booking/tz.ts");
    expect(CLOSURE_REL).toContain("lib/supabase/queries.ts");
    expect(CLOSURE_REL).toContain("lib/types/database.ts");
  });

  it("CLOSURE IS CLOSED: every local edge of a reached file is itself reached", () => {
    const escaped: string[] = [];
    for (const file of CLOSURE.keys()) {
      for (const target of localTargets(dependencySites(file))) {
        if (!CLOSURE.has(target)) {
          escaped.push(`${path.relative(ROOT, file)} -> ${path.relative(ROOT, target)}`);
        }
      }
    }
    expect(escaped).toEqual([]);
  });

  it("THE MONEY MODULE is not in the closure", () => {
    expect(CLOSURE_REL).not.toContain("lib/dashboard/practice-metrics.ts");
    expect(CLOSURE_REL.filter((f) => f.startsWith("lib/dashboard/"))).toEqual([]);
  });

  it("no module in the closure names a forbidden identifier in VALUE position", () => {
    const offences: string[] = [];
    for (const [file, via] of CLOSURE) {
      const rel = path.relative(ROOT, file);
      for (const hit of forbiddenValueOccurrences(readFileSync(file, "utf8"), file)) {
        offences.push(`${rel} ${hit} (reached via ${via ?? "entry point"})`);
      }
    }
    expect(offences).toEqual([]);
  });

  it("the position rule distinguishes a declaration from a read", () => {
    const probe = path.join(ROOT, "lib/finance/probe.ts");
    expect(forbiddenValueOccurrences("export interface S { price_cents: number | null }", probe)).toEqual([]);
    expect(forbiddenValueOccurrences("export type S = { price_paid_cents: number }", probe)).toEqual([]);
    expect(forbiddenValueOccurrences("// price_cents is never read\nexport const a = 1;", probe)).toEqual([]);
    for (const realRead of [
      'const r = db.from("services").select("price_cents");',
      "export const v = row.price_cents;",
      'const cols = "status, price_cents";',
      "export const o = { price_cents: 1 };",
      "const q = `select price_cents from x ${t}`;",
    ]) {
      expect(forbiddenValueOccurrences(realRead, probe), realRead).not.toEqual([]);
    }
    expect(
      forbiddenValueOccurrences(read("lib/dashboard/practice-metrics.ts"), path.join(ROOT, "lib/dashboard/practice-metrics.ts")),
    ).not.toEqual([]);
  });

  it("HERITAGE: a class `extends` EXPRESSION runs; its type ARGUMENTS do not", () => {
    const probe = path.join(ROOT, "lib/finance/probe.ts");
    for (const runtime of [
      "class C extends makeBase(row.price_cents) {}",
      "class C extends (flag ? makeBase(row.price_cents) : Other) {}",
      "const K = class extends makeBase(row.price_cents) {};",
    ]) {
      expect(forbiddenValueOccurrences(runtime, probe), runtime).not.toEqual([]);
    }
    for (const erased of [
      "class C extends Base<price_cents> {}",
      "class C extends makeBase<price_cents>() {}",
      "class C implements price_cents {}",
      "interface I extends Base<price_cents> {}",
      "class C extends Base {}",
    ]) {
      expect(forbiddenValueOccurrences(erased, probe), erased).toEqual([]);
    }
  });

  it("PRIVATE FIELDS: `#price_cents` is a runtime name the scan must see", () => {
    const probe = path.join(ROOT, "lib/finance/probe.ts");
    for (const runtime of [
      "class C { #price_cents = 1 }",
      "class C {\n  #price_cents = 1;\n  read() { return this.#price_cents; }\n}",
      "class C { #price_cents = 1; has(o: object) { return #price_cents in o; } }",
    ]) {
      expect(forbiddenValueOccurrences(runtime, probe), runtime).not.toEqual([]);
    }
    const safe = "class C {\n  #safe_field = 1;\n  read() { return this.#safe_field; }\n}";
    expect(forbiddenValueOccurrences(safe, probe), safe).toEqual([]);
  });

  it("COUNTERWEIGHT: a name in a true type POSITION is still erased", () => {
    const probe = path.join(ROOT, "lib/finance/probe.ts");
    for (const erased of [
      "declare const x: { price_cents: number }; export const y = 1;",
      "export const y = new Map<string, price_cents>();",
      "export function f<T extends price_cents>(t: T) { return t }",
      "export const y = ({} as unknown) as { price_cents: number };",
      "export function g(x: unknown): x is price_cents { return true }",
      "export type Q = typeof price_cents; export const z = 1;",
    ]) {
      expect(forbiddenValueOccurrences(erased, probe), erased).toEqual([]);
    }
  });

  it("TOTAL equals the sum of the kinds, for every module in the closure", () => {
    for (const file of CLOSURE.keys()) {
      const sites = dependencySites(file);
      const sum =
        sites.filter((s) => s.kind === "resolved_local").length +
        sites.filter((s) => s.kind === "resolved_external").length +
        sites.filter((s) => s.kind === "type_only").length +
        sites.filter((s) => s.kind === "unresolved").length;
      expect(sum, path.relative(ROOT, file)).toBe(sites.length);
    }
  });
});

const FIN_OWNED_PROBE = path.join(ROOT, "lib/finance/__lint_probe.ts");
const SHARED_PROBE = path.join(ROOT, "lib/booking/__lint_probe.ts");

async function lintRuleIds(source: string, filePath: string): Promise<string[]> {
  const { ESLint } = await import("eslint");
  const eslint = new ESLint({ cwd: ROOT });
  const [result] = await eslint.lintText(source, { filePath });
  return (result?.messages ?? [])
    .map((m) => m.ruleId)
    .filter((id): id is string => id !== null);
}

describe("NC-lint — the configured rules reject these FIN-owned loader forms", () => {
  it.each([
    ["require, called", 'export const a = require("x");', "no-restricted-globals"],
    ["require, aliased", "export const a = require;", "no-restricted-globals"],
    ["require, parenthesized", 'export const a = (require)("x");', "no-restricted-globals"],
    ["require, instantiated", 'export const a = ((require as <T>(i: string) => T)<string>)("x");', "no-restricted-globals"],
    ["require, conditional", 'declare const f: boolean;\nexport const a = (f ? require : require)("x");', "no-restricted-globals"],
    ["require, comma sequence", 'export const a = (0, require)("x");', "no-restricted-globals"],
    ["module, dotted member", 'export const a = module.require("x");', "no-restricted-globals"],
    ["module, computed member", 'export const a = module["require"]("x");', "no-restricted-globals"],
    ["module, concatenated key", 'export const a = module["requ" + "ire"]("x");', "no-restricted-globals"],
    ["module, bare reference", "export const a = module;", "no-restricted-globals"],
    ["exports, assigned", "exports.x = 1;", "no-restricted-globals"],
    ["static named import", 'import { createRequire } from "node:module";\nexport const a = createRequire;', "no-restricted-imports"],
    ["static renamed import", 'import { createRequire as cr } from "node:module";\nexport const a = cr;', "no-restricted-imports"],
    ["static namespace import", 'import * as nm from "node:module";\nexport const a = nm;', "no-restricted-imports"],
    ["static default import", 'import nm from "node:module";\nexport const a = nm;', "no-restricted-imports"],
    ["static side-effect import", 'import "node:module";', "no-restricted-imports"],
    ["static import of bare module", 'import m from "module";\nexport const a = m;', "no-restricted-imports"],
    ["re-export from node:module", 'export { createRequire } from "node:module";', "no-restricted-imports"],
    ["type-only import", 'import type { RequireResolve } from "node:module";\nexport type A = RequireResolve;', "no-restricted-imports"],
    ["process.getBuiltinModule", 'export const a = process.getBuiltinModule("module");', "no-restricted-properties"],
    ['process["getBuiltinModule"]', 'export const a = process["getBuiltinModule"]("module");', "no-restricted-properties"],
  ])("%s is rejected in FIN-owned source", async (_name, source, expectedRule) => {
    const ruleIds = await lintRuleIds(source, FIN_OWNED_PROBE);
    expect(ruleIds, `${source} -> ${ruleIds.join(", ")}`).toContain(expectedRule);
  });

  it("a locally bound `require` is correctly NOT flagged", async () => {
    const ruleIds = await lintRuleIds(
      'export function f(require: (i: string) => unknown) { return require("x"); }',
      FIN_OWNED_PROBE,
    );
    expect(ruleIds).not.toContain("no-restricted-globals");
  });

  it("approved FIN ESM source stays clean", async () => {
    const ruleIds = await lintRuleIds(
      'import { known } from "@/lib/finance/financial-fact";\nexport const a = known(1);\n',
      FIN_OWNED_PROBE,
    );
    expect(ruleIds).toEqual([]);
  });

  it("an object KEY named require or module is not a use of one", async () => {
    const ruleIds = await lintRuleIds(
      "export const o = { require: 1, module: 2 };",
      FIN_OWNED_PROBE,
    );
    expect(ruleIds).toEqual([]);
  });

  it("SCOPE IS NARROW, and the limit is stated rather than hidden", async () => {
    const ruleIds = await lintRuleIds(
      'import * as nm from "node:module";\nexport const a = nm;',
      SHARED_PROBE,
    );
    expect(ruleIds).not.toContain("no-restricted-imports");
  });

  it("FIN-owned source contains none of these today", async () => {
    for (const rel of FIN_ENTRIES) {
      const ruleIds = await lintRuleIds(read(rel), path.join(ROOT, rel));
      expect(ruleIds, rel).toEqual([]);
    }
  });
});
