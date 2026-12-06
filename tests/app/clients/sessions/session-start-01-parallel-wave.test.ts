import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const PAGE_PATH = path.resolve(
  __dirname,
  "../../../../app/(app)/clients/[id]/sessions/[sessionId]/page.tsx",
);
const RAW = readFileSync(PAGE_PATH, "utf8");
const SOURCE = RAW.replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/^\s*\/\/.*$/gm, "");

function waveBlock(): string {
  const end = SOURCE.indexOf("] = await Promise.all([");
  expect(end, "the destination must issue its independent reads in one wave").toBeGreaterThan(-1);
  const start = SOURCE.lastIndexOf("const [", end);
  const close = SOURCE.indexOf("]);", end);
  expect(close).toBeGreaterThan(end);
  return SOURCE.slice(start, close + 3);
}

function waveElements(): string[] {
  const wave = waveBlock();
  const open = wave.indexOf("Promise.all([") + "Promise.all([".length;
  const body = wave.slice(open, wave.lastIndexOf("]"));
  const parts: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let cur = "";
  for (let i = 0; i < body.length; i += 1) {
    const c = body[i];
    if (quote) {
      cur += c;
      if (c === "\\") {
        cur += body[i + 1] ?? "";
        i += 1;
      } else if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      quote = c;
      cur += c;
    } else if ("([{".includes(c)) {
      depth += 1;
      cur += c;
    } else if (")]}".includes(c)) {
      depth -= 1;
      cur += c;
    } else if (c === "," && depth === 0) {
      parts.push(cur);
      cur = "";
    } else cur += c;
  }
  if (cur.trim()) parts.push(cur);
  return parts.filter((p) => p.trim().length > 0);
}

const THE_EIGHT = [
  "getRecentEntryForClient",
  "getLaserTreatmentCountsForClient",
  "getSessionAudit",
  "getClientTags",
  "buildClinicalNoteSections",
  "getSessionPaymentEligibility",
  "getAuthoritativeSessionPaymentAmount",
  "getAppointmentSettlements",
] as const;

describe("SESSION-START-01 2A: the eight independent reads are issued together", () => {
  it("every one of them is inside the wave", () => {
    const wave = waveBlock();
    for (const read of THE_EIGHT) {
      expect(wave, `${read} must be in the wave, not serial`).toContain(read);
    }
  });

  it("NEGATIVE CONTROL: none of them is also awaited outside the wave", () => {
    const wave = waveBlock();
    const outside = SOURCE.replace(wave, "");
    for (const read of THE_EIGHT) {
      expect(
        outside,
        `${read} is still awaited outside the wave — the wave is decorative`,
      ).not.toMatch(new RegExp(`await\\s+(?:timed\\([^)]*\\)\\s*=>\\s*)?${read}\\(`));
    }
  });

  it("NEGATIVE CONTROL: the ARRAY contains no await, which would serialise it", () => {
    const wave = waveBlock();
    const open = wave.indexOf("Promise.all([");
    const contents = wave.slice(open + "Promise.all([".length);
    expect(
      contents,
      "an await inside the array evaluates before the array is built, so the reads serialise",
    ).not.toMatch(/await\s/);
  });

  it("each read keeps its own span, so a regression stays attributable", () => {
    const wave = waveBlock();
    for (const span of [
      "session-chart.recent-entry",
      "session-chart.treatment-counts",
      "session-chart.audit",
      "session-chart.tags",
      "session-chart.clinical-notes",
      "session-chart.payment-eligibility",
      "session-chart.payment-amount",
      "session-chart.settlements",
    ]) {
      expect(wave).toContain(span);
    }
  });

  it("NEGATIVE CONTROL: EVERY element of the wave carries a span, per element", () => {
    const elements = waveElements();
    expect(elements.length, "the wave must still have elements to check").toBeGreaterThan(0);

    const untimed = elements
      .map((e, i) => ({ i, e: e.trim() }))
      .filter(({ e }) => !/timed\(\s*"[^"]+"/.test(e));
    expect(
      untimed.map(({ i, e }) => `#${i}: ${e.slice(0, 60)}`),
      "every element of the wave must carry its own timed() span",
    ).toEqual([]);

    const spans = elements.flatMap((e) => [...e.matchAll(/timed\(\s*"([^"]+)"/g)].map((m) => m[1]));
    expect(
      new Set(spans).size,
      `one DISTINCT span per element — saw ${spans.join(", ")}`,
    ).toBe(elements.length);
  });
});

describe("SESSION-START-01 2A: what the wave must NOT have changed", () => {
  it("the critical reads still block — the chart cannot render without them", () => {
    const core = SOURCE.indexOf('timed("session-chart.core"');
    const wave = SOURCE.indexOf("] = await Promise.all([");
    expect(core).toBeGreaterThan(-1);
    expect(core, "core must resolve before the wave that depends on it").toBeLessThan(wave);
  });

  it("identity is untouched and still resolved before any domain read", () => {
    const identity = SOURCE.indexOf('timed("session-chart.identity"');
    const core = SOURCE.indexOf('timed("session-chart.core"');
    expect(identity).toBeGreaterThan(-1);
    expect(identity).toBeLessThan(core);
  });

  it("no Suspense boundary was introduced on this route", () => {
    expect(SOURCE).not.toContain("Suspense");
  });

  it("the derivations still run after the reads they consume", () => {
    const wave = SOURCE.indexOf("] = await Promise.all([");
    for (const derived of [
      "const lastEntryNotFromThisSession",
      "const sessionPaymentAmount",
      "const liveSettlement",
    ]) {
      const at = SOURCE.indexOf(derived);
      expect(at, `${derived} must exist`).toBeGreaterThan(-1);
      expect(at, `${derived} must be derived after the wave resolves`).toBeGreaterThan(wave);
    }
  });
});
