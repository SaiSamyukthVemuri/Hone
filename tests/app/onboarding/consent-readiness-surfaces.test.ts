import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import ts from "typescript";
import { join } from "node:path";
import {
  buildGettingStarted,
  type ChecklistItem,
  type GettingStartedSignals,
} from "@/lib/onboarding/getting-started";
import { CONSENT_SETTINGS_HREF } from "@/lib/consent/launch-readiness";

function read(rel: string): string {
  return readFileSync(join(process.cwd(), rel), "utf8");
}

const LAUNCH = read("app/(app)/settings/launch/page.tsx");
const DASHBOARD_STACK = read("app/(app)/dashboard/secondary-stack.tsx");
const DASHBOARD_PAGE = read("app/(app)/dashboard/page.tsx");
const DASHBOARD_CARD = read("app/(app)/dashboard/BookingSetupCard.tsx");
const GETTING_STARTED = read("lib/onboarding/getting-started.ts");
const CANONICAL = read("lib/booking/new-client-readiness.ts");

function dashboardPageSource(): ts.SourceFile {
  return ts.createSourceFile(
    "page.tsx",
    DASHBOARD_PAGE,
    ts.ScriptTarget.Latest,
     true,
    ts.ScriptKind.TSX,
  );
}

type Binding = { init: ts.Expression | null; isConst: boolean; kind: string };

function localBindings(sf: ts.SourceFile): Map<string, Binding> {
  const out = new Map<string, Binding>();
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      const list = node.parent;
      const isConst =
        ts.isVariableDeclarationList(list) &&
        (list.flags & ts.NodeFlags.Const) !== 0;
      const kind = !ts.isVariableDeclarationList(list)
        ? "binding"
        : (list.flags & ts.NodeFlags.Const) !== 0
          ? "const"
          : (list.flags & ts.NodeFlags.Let) !== 0
            ? "let"
            : "var";
      out.set(node.name.text, { init: node.initializer ?? null, isConst, kind });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

function reassignedNames(sf: ts.SourceFile): Set<string> {
  const out = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (
      ts.isBinaryExpression(node) &&
      ts.isIdentifier(node.left) &&
      (node.operatorToken.kind === ts.SyntaxKind.EqualsToken ||
        (node.operatorToken.kind >= ts.SyntaxKind.FirstCompoundAssignment &&
          node.operatorToken.kind <= ts.SyntaxKind.LastCompoundAssignment))
    ) {
      out.add(node.left.text);
    }
    if (
      (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
      ts.isIdentifier(node.operand) &&
      (node.operator === ts.SyntaxKind.PlusPlusToken ||
        node.operator === ts.SyntaxKind.MinusMinusToken)
    ) {
      out.add(node.operand.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

function jsxAttributeExpression(
  sf: ts.SourceFile,
  element: string,
  attribute: string,
): ts.Expression | null {
  let found: ts.Expression | null = null;
  const visit = (node: ts.Node): void => {
    if (found) return;
    const opening = ts.isJsxSelfClosingElement(node)
      ? node
      : ts.isJsxElement(node)
        ? node.openingElement
        : null;
    if (
      opening &&
      ts.isIdentifier(opening.tagName) &&
      opening.tagName.text === element
    ) {
      for (const attr of opening.attributes.properties) {
        if (
          ts.isJsxAttribute(attr) &&
          ts.isIdentifier(attr.name) &&
          attr.name.text === attribute &&
          attr.initializer &&
          ts.isJsxExpression(attr.initializer) &&
          attr.initializer.expression
        ) {
          found = attr.initializer.expression;
          return;
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

function dependencyClosure(
  expr: ts.Expression,
  bindings: Map<string, Binding>,
  reassigned: Set<string>,
): { names: Set<string>; refusals: string[] } {
  const names = new Set<string>();
  const refusals: string[] = [];
  const walk = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) {
      const name = node.text;
      if (names.has(name)) return;
      names.add(name);
      const b = bindings.get(name);
      if (!b) return;
      if (!b.isConst) {
        refusals.push(`\`${name}\` is a local \`${b.kind}\`, not a const`);
        return;
      }
      if (reassigned.has(name)) {
        refusals.push(`\`${name}\` is written to after declaration`);
        return;
      }
      if (b.init) walk(b.init);
      return;
    }
    ts.forEachChild(node, walk);
  };
  walk(expr);
  return { names, refusals };
}

function readinessPromiseNames(bindings: Map<string, Binding>): Set<string> {
  const names = new Set<string>();
  for (const [name, b] of bindings) {
    const init = b.init;
    if (!init) continue;
    let calls = false;
    const visit = (node: ts.Node): void => {
      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === "getNewClientReadiness"
      ) {
        calls = true;
      }
      ts.forEachChild(node, visit);
    };
    visit(init);
    if (calls) names.add(name);
  }
  return names;
}

const CONSENT_ITEM_KEY = "treatment-consent";

function signals(
  over: Partial<GettingStartedSignals> = {},
): GettingStartedSignals {
  return {
    studioName: "Studio A",
    practitionerName: "Owner",
    hasSlug: true,
    activeServices: 1,
    appointments: 1,
    clients: 1,
    sessions: 1,
    treatmentAreas: 1,
    hasFrequency: true,
    hasProbe: true,
    hasProbeLot: true,
    hasReactionOrTolerance: true,
    hasNextVisitNote: true,
    liveTreatmentConsent: true,
    sterileItems: 1,
    disinfectants: 1,
    paymentAttempts: 1,
    runtimeLivemode: false,
    nextStepSignalsAvailable: true,
    ...over,
  };
}

function launchConsentRow(): string {
  const start = LAUNCH.indexOf('title: "Treatment consent form"');
  expect(start, "the consent row is missing from the launch checklist").toBeGreaterThan(-1);
  const end = LAUNCH.indexOf("\n    },", start);
  expect(end, "the consent row literal is unterminated").toBeGreaterThan(start);
  return LAUNCH.slice(start, end);
}

function consentItem(over: Partial<GettingStartedSignals>): ChecklistItem {
  const item = buildGettingStarted(signals(over))
    .sections.flatMap((s) => s.items)
    .find((i) => i.key === CONSENT_ITEM_KEY);
  if (!item) throw new Error("consent readiness item is missing entirely");
  return item;
}

describe("getting-started uses the same rule (CASE 5)", () => {
  it("zero live consent => NOT ready (todo)", () => {
    expect(consentItem({ liveTreatmentConsent: false }).status).toBe("todo");
  });

  it("one live treatment consent => READY (done)", () => {
    expect(consentItem({ liveTreatmentConsent: true }).status).toBe("done");
  });

  it("an unreadable count is a review item, never a silent 'done'", () => {
    const item = consentItem({ liveTreatmentConsent: null });
    expect(item.status).toBe("review");
    expect(item.status).not.toBe("done");
  });

  it("the item links to the real consent settings route (CASE 6)", () => {
    for (const value of [true, false, null] as const) {
      expect(consentItem({ liveTreatmentConsent: value }).href).toBe(
        CONSENT_SETTINGS_HREF,
      );
    }
    expect(CONSENT_SETTINGS_HREF).toBe("/settings/consent");
  });

  it("it is auto-detected, so it moves the honest progress counter", () => {
    const ready = buildGettingStarted(signals({ liveTreatmentConsent: true }));
    const notReady = buildGettingStarted(
      signals({ liveTreatmentConsent: false }),
    );
    expect(notReady.autoTotal).toBe(ready.autoTotal);
    expect(notReady.autoDone).toBe(ready.autoDone - 1);
  });

  it("an unreadable count leaves the auto counter honest (review is excluded)", () => {
    const unknown = buildGettingStarted(
      signals({ liveTreatmentConsent: null }),
    );
    const ready = buildGettingStarted(signals({ liveTreatmentConsent: true }));
    expect(unknown.autoTotal).toBe(ready.autoTotal - 1);
    expect(unknown.autoDone).toBe(ready.autoDone - 1);
  });

  it("changing consent readiness changes nothing else on the checklist", () => {
    const others = (v: boolean) =>
      buildGettingStarted(signals({ liveTreatmentConsent: v }))
        .sections.flatMap((s) => s.items)
        .filter((i) => i.key !== CONSENT_ITEM_KEY);
    expect(others(false)).toEqual(others(true));
  });
});

describe("launch checklist surfaces consent readiness", () => {
  it("reaches the shared authority — now through the canonical readiness module", () => {
    expect(LAUNCH).toContain("getNewClientReadiness");
    expect(CANONICAL).toContain("getTreatmentConsentReadiness");
    expect(CANONICAL).toMatch(/from "@\/lib\/consent\/launch-readiness"/);
  });

  it("has a consent row that links to the real consent settings route", () => {
    expect(LAUNCH).toContain('title: "Treatment consent form"');
    expect(LAUNCH).toContain("href: CONSENT_SETTINGS_HREF");
  });

  it("renders three distinct states, and never claims ready on an unknown", () => {
    expect(LAUNCH).toContain('unavailableAuthorities.has("treatment_consent")');
    expect(LAUNCH).toContain('provenBlockers.has("treatment_consent")');
    expect(LAUNCH).toContain('"unknown"');
    expect(CANONICAL).toContain("treatmentConsent.ok");
    expect(LAUNCH).toContain('r.status === "ready"');
    expect(LAUNCH).toContain('r.status === "needs_setup"');
  });

  it("tells the owner what to do next, in product terminology", () => {
    expect(LAUNCH).toContain("Create a treatment consent form and make it live");
    expect(LAUNCH).toContain("Open Consent forms");
    expect(read("lib/settings/nav-registry.ts")).toContain(
      'label: "Consent forms"',
    );
  });

  it("issues the readiness read alongside the existing ones, not after them", () => {
    const block = CANONICAL.slice(
      CANONICAL.indexOf("await Promise.all"),
      CANONICAL.indexOf("]);", CANONICAL.indexOf("await Promise.all")),
    );
    expect(block).toContain("getTreatmentConsentReadiness(studio.id)");
    expect(block).toContain("getActiveServices(studio.id)");
  });
});

describe("ONB-03 — the DASHBOARD consumes the canonical authority", () => {

  const codeOf = (src: string): string =>
    src.replace(/^[ \t]*\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
  const STACK_CODE = codeOf(DASHBOARD_STACK);
  const CARD_CODE = codeOf(DASHBOARD_CARD);

  const PAGE_CODE = codeOf(DASHBOARD_PAGE);

  it("the comment stripper leaves the code it is asked about", () => {
    expect(STACK_CODE).toContain("await bookingReadiness");
    expect(PAGE_CODE).toContain("getNewClientReadiness(studio)");
    expect(CARD_CODE).toContain("readiness.blockers.map");
  });

  it("calls the canonical authority and nothing else", () => {
    expect(PAGE_CODE).toContain("getNewClientReadiness(studio)");
    expect(STACK_CODE).not.toContain("getNewClientReadiness(");
    expect(DASHBOARD_STACK).toMatch(
      /from "@\/lib\/booking\/new-client-readiness"/,
    );
    expect(STACK_CODE).not.toContain("computeBookingReadiness");
    expect(PAGE_CODE).not.toContain("computeBookingReadiness");
    for (const src of [DASHBOARD_STACK, DASHBOARD_CARD, DASHBOARD_PAGE]) {
      expect(src).not.toMatch(/from "@\/lib\/booking\/readiness"/);
    }
  });

  it("does not assemble readiness evidence itself", () => {
    expect(STACK_CODE).not.toContain("computeNewClientReadiness");
    expect(PAGE_CODE).not.toContain("computeNewClientReadiness");
    expect(STACK_CODE).not.toContain("openAvailabilityDaysCount");
    expect(PAGE_CODE).not.toContain("getAvailabilityDefaults");
    expect(STACK_CODE).not.toContain("getAvailabilityDefaults");
    expect(STACK_CODE).not.toContain("availabilityDefaults");
  });

  it("the two owner surfaces call the SAME entry point", () => {
    for (const [name, src] of [
      ["launch", LAUNCH],
      ["dashboard page", DASHBOARD_PAGE],
    ] as const) {
      expect(src, `${name} must call getNewClientReadiness`).toContain(
        "getNewClientReadiness(",
      );
    }
  });

  it("neither dashboard file re-implements a blocker list", () => {
    for (const [name, src] of [
      ["dashboard stack", DASHBOARD_STACK],
      ["dashboard card", DASHBOARD_CARD],
    ] as const) {
      const code = codeOf(src);
      expect(code, `${name} must not restate a blocker label`).not.toContain(
        "No active consultation service",
      );
      expect(code, `${name} must not restate a blocker href`).not.toContain(
        "/settings/services",
      );
      expect(code, `${name} must not rebuild the key list`).not.toContain(
        "NEW_CLIENT_BLOCKER_KEYS",
      );
    }
  });

  it("UNKNOWN is rendered, never collapsed into ready or not-ready", () => {
    expect(DASHBOARD_CARD).toContain('readiness.status === "unknown"');
    expect(DASHBOARD_CARD).toContain("We could not check your booking setup");
    expect(DASHBOARD_STACK).toContain('readiness.status !== "ready"');
    expect(DASHBOARD_CARD).toMatch(
      /readiness\.status === "ready"\) return null/,
    );
  });

  function traceAttentionSources(code: string, file = "m.tsx") {
    const sf = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const bindings = localBindings(sf);
    const reassigned = reassignedNames(sf);
    const readiness = readinessPromiseNames(bindings);
    const expr = jsxAttributeExpression(sf, "SecondaryStack", "attentionSources");
    if (!expr) return { ok: false as const, reason: "no attentionSources prop", readiness };
    const { names, refusals } = dependencyClosure(expr, bindings, reassigned);
    return { ok: true as const, names, refusals, readiness };
  }

  it("`attentionSources` does not depend on readiness — traced, const-only", () => {
    const t = traceAttentionSources(DASHBOARD_PAGE, "page.tsx");
    expect(t.ok, "SecondaryStack has no attentionSources prop").toBe(true);
    if (!t.ok) return;

    expect(
      t.readiness.size,
      "no local declaration calls getNewClientReadiness — the trace has no anchor",
    ).toBeGreaterThan(0);

    expect(
      t.refusals,
      `the trace cannot follow: ${t.refusals.join("; ")} — ONB-03's tracer supports ` +
        "immutable const bindings only, by design, and refuses to guess at " +
        "assignment flow. Make the binding a const, or re-derive this contract.",
    ).toEqual([]);

    expect(t.names.size, "the dependency closure is empty").toBeGreaterThan(0);
    expect(t.names, "the trace is not reaching the bundle").toContain(
      "attentionSourcesPromise",
    );
    for (const name of t.readiness) {
      expect(
        t.names,
        `attentionSources depends on ${name}, the canonical readiness promise`,
      ).not.toContain(name);
    }
  });

  it("CONTROLS — four const shapes are TRACED, four mutable shapes FAIL CLOSED", () => {
    const R = "const r = settleLater(getNewClientReadiness(studio));";
    const B = "const bundle = settleLater(Promise.all([countX()] as const));";
    const EL = (expr: string) =>
      `const el = <SecondaryStack attentionSources={${expr}} bookingReadiness={r} />;`;

    type Expect = "coupled" | "clean" | "refused";
    const cases: Array<[string, string, Expect]> = [
      ["direct const alias", `${R} ${B} const a = r; const g = Promise.all([bundle, a]); ${EL("g")}`, "coupled"],
      ["two-hop const alias", `${R} ${B} const a = r; const b = a; const g = Promise.all([bundle, b]); ${EL("g")}`, "coupled"],
      ["Promise.all const wrapper", `${R} ${B} const g = Promise.all([bundle, r]).then(([s]) => s); ${EL("g")}`, "coupled"],
      ["renamed const chain", `${R} ${B} const q = r; const w = Promise.all([bundle, q]); const z = w.then(([s]) => s); ${EL("z")}`, "coupled"],
      ["let + reassignment adding readiness", `${R} ${B} let g = bundle; g = Promise.all([g, r]).then(([s]) => s); ${EL("g")}`, "refused"],
      ["safe let, reassigned later", `${R} ${B} let g = bundle; g = bundle; ${EL("g")}`, "refused"],
      ["var", `${R} ${B} var g = bundle; ${EL("g")}`, "refused"],
      ["production shape", `${R} ${B} ${EL("bundle")}`, "clean"],
    ];

    for (const [label, code, want] of cases) {
      const t = traceAttentionSources(code);
      expect(t.ok, `${label}: no attentionSources prop`).toBe(true);
      if (!t.ok) continue;
      expect(t.readiness.size, `${label}: no anchor`).toBeGreaterThan(0);
      const coupled = [...t.readiness].some((n) => t.names.has(n));

      if (want === "refused") {
        expect(
          t.refusals.length,
          `${label} was NOT refused — the tracer silently followed a mutable binding`,
        ).toBeGreaterThan(0);
        expect(t.refusals.join(" ")).toContain("g");
      } else {
        expect(t.refusals, `${label} was refused unexpectedly`).toEqual([]);
        expect(coupled, `${label}: expected ${want}`).toBe(want === "coupled");
      }
    }
  });

  it("the refusal diagnostic distinguishes WHY a binding was refused", () => {
    const R = "const r = settleLater(getNewClientReadiness(studio));";
    const B = "const bundle = settleLater(Promise.all([countX()] as const));";
    const letCase = traceAttentionSources(
      `${R} ${B} let g = bundle; const el = <SecondaryStack attentionSources={g} bookingReadiness={r} />;`,
    );
    expect(letCase.ok && letCase.refusals.join(" ")).toContain("not a const");

    const writeCase = traceAttentionSources(
      `${R} ${B} const g = bundle; g = bundle; const el = <SecondaryStack attentionSources={g} bookingReadiness={r} />;`,
    );
    expect(writeCase.ok && writeCase.refusals.join(" ")).toContain(
      "written to after declaration",
    );
  });

  it("compound assignment and ++/-- also refuse", () => {
    const R = "const r = settleLater(getNewClientReadiness(studio));";
    const EL = "const el = <SecondaryStack attentionSources={n} bookingReadiness={r} />;";
    for (const [label, mutation] of [
      ["compound assignment", "n += 1;"],
      ["postfix increment", "n++;"],
      ["prefix decrement", "--n;"],
    ] as const) {
      const t = traceAttentionSources(`${R} let n = 0; ${mutation} ${EL}`);
      expect(t.ok && t.refusals.length, `${label} was not refused`).toBeGreaterThan(0);
    }
  });

  it("canonical readiness is still its OWN independent prop", () => {
    const sf = ts.createSourceFile("page.tsx", DASHBOARD_PAGE, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const bindings = localBindings(sf);
    const reassigned = reassignedNames(sf);
    const readiness = readinessPromiseNames(bindings);
    const expr = jsxAttributeExpression(sf, "SecondaryStack", "bookingReadiness");
    expect(expr, "SecondaryStack has no bookingReadiness prop").not.toBeNull();
    const { names, refusals } = dependencyClosure(expr!, bindings, reassigned);
    expect(refusals, `the readiness prop's own trace is incomplete: ${refusals.join("; ")}`).toEqual([]);
    expect([...readiness].some((n) => names.has(n))).toBe(true);
    expect(names).not.toContain("attentionSourcesPromise");
    expect(PAGE_CODE).toMatch(
      /bookingReadinessPromise = settleLater\([\s\S]{0,160}getNewClientReadiness\(studio\)/,
    );
    expect(STACK_CODE).toMatch(/bookingReadiness: Promise<NewClientReadiness \| null>/);
  });

  it("the bundle slice delimiters still exist, and the obsolete read is still gone", () => {
    const open = PAGE_CODE.indexOf("attentionSourcesPromise");
    expect(open, "the bundle's opening delimiter is missing").toBeGreaterThan(-1);
    const close = PAGE_CODE.indexOf("] as const)", open);
    expect(close, "the bundle's closing delimiter is missing").toBeGreaterThan(open);
    const read = PAGE_CODE.match(/const (\w+) = getClientBirthdaysForMonth\(/);
    expect(read, "the shared birthday read is missing").not.toBeNull();
    expect(PAGE_CODE.match(/getClientBirthdaysForMonth\(/g)).toHaveLength(1);
    expect(PAGE_CODE.slice(open, close)).toMatch(new RegExp(`\\b${read![1]}\\b`));
    expect(PAGE_CODE).not.toContain("getAvailabilityDefaults");
    expect(STACK_CODE).not.toContain("availabilityDefaults");
  });

  it("WHAT ONB-03 DOES AND DOES NOT PROMISE — recorded, by owner decision", () => {
    expect(STACK_CODE).toContain("await bookingReadiness");
    expect(STACK_CODE).toContain('readiness.status !== "ready"');
    expect(CARD_CODE).toContain('readiness.status === "unknown"');
    const dashboard = PAGE_CODE.slice(0, PAGE_CODE.indexOf("async function BirthdayTodayBadge"));
    expect(dashboard.match(/<Suspense\b/g)).toHaveLength(2);
    expect(dashboard).toMatch(/<Suspense[^>]*>[\s\S]*?<SecondaryStack[\s\S]*?bookingReadiness=\{bookingReadinessPromise\}/);
    expect(existsSync(join(process.cwd(), "app/(app)/error.tsx"))).toBe(true);
  });

  it("a non-exhaustive blocker list says so", () => {
    expect(DASHBOARD_CARD).toContain("readiness.unavailable.length > 0");
    expect(DASHBOARD_CARD).toContain("There may be more to do");
  });
});

describe("ONE authority — the rule cannot drift between the two surfaces", () => {
  const CONSUMERS: Array<[string, string]> = [
    ["launch checklist", LAUNCH],
    ["getting-started", GETTING_STARTED],
    ["canonical readiness", CANONICAL],
  ];

  it("neither consumer queries consent_form_templates itself", () => {
    for (const [name, src] of CONSUMERS) {
      expect(src, `${name} must not query consent templates directly`).not.toContain(
        "consent_form_templates",
      );
    }
  });

  it("neither consumer re-states the qualifying predicate", () => {
    for (const [name, src] of CONSUMERS) {
      expect(src, `${name} must not re-state is_live`).not.toContain("is_live");
      expect(src, `${name} must not re-state the form type filter`).not.toContain(
        "form_type",
      );
    }
  });

  it("every consumer imports the shared module, none re-implements it", () => {
    for (const [name, src] of CONSUMERS) {
      expect(src, `${name} must import the shared authority`).toMatch(
        /from "@\/lib\/consent\/launch-readiness"/,
      );
    }
  });
});

describe("no legal-compliance claim, and no consent content in code", () => {
  const SOURCES = [
    LAUNCH,
    GETTING_STARTED,
    read("lib/consent/launch-readiness.ts"),
  ];

  it("never claims the studio is compliant, legal, or enforceable", () => {
    const ownerCopy = [
      ...[true, false, null].flatMap((v) => {
        const item = consentItem({ liveTreatmentConsent: v });
        return [item.label, item.explanation];
      }),
      launchConsentRow(),
    ].join("\n");

    expect(ownerCopy).not.toMatch(/legal|complian|binding|enforceab|lawyer/i);
    expect(ownerCopy).toMatch(/consent/i);
  });

  it("ships no consent template body, title or legal wording", () => {
    for (const src of SOURCES) {
      expect(src).not.toMatch(/I (consent|understand|agree) to/i);
      expect(src).not.toMatch(/permanently removes hair/i);
    }
  });

  it("creates no consent template anywhere in the readiness path", () => {
    for (const src of SOURCES) {
      expect(src).not.toMatch(/\.insert\(/);
      expect(src).not.toMatch(/\.upsert\(/);
      expect(src).not.toMatch(/\.update\(/);
    }
  });
});
