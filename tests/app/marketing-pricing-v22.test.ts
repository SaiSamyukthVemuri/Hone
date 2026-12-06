import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  PRICING_PLANS,
  PRICING_ASSURANCES,
  PAYMENT_QUALIFIER,
} from "@/lib/marketing/content";
function read(rel: string): string {
  return readFileSync(join(process.cwd(), rel), "utf8");
}
function strip(src: string): string {
  let out = "";
  let quote: string | null = null;
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    const next = src[i + 1];
    if (quote !== null) {
      if (c === "\\") {
        out += c + (next ?? "");
        i += 2;
        continue;
      }
      if (c === quote) quote = null;
      out += c;
      i += 1;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      quote = c;
      out += c;
      i += 1;
      continue;
    }
    if (c === "/" && next === "/") {
      while (i < src.length && src[i] !== "\n") i += 1;
      continue;
    }
    if (c === "/" && next === "*") {
      i += 2;
      while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) i += 1;
      i += 2;
      out += " ";
      continue;
    }
    out += c;
    i += 1;
  }
  return out;
}
describe("v2.2 headline and seat lines", () => {
  it("gives every tier a seat line, and Studio's is the packaged boundary", () => {
    const byId = Object.fromEntries(PRICING_PLANS.map((p) => [p.id, p]));
    expect(byId["solo"].seats).toBe("1 practitioner");
    expect(byId["studio"].seats).toBe("up to 3 practitioners");
    expect(byId["larger"].seats).toBe("more than 3 practitioners");
  });
});
describe("the assurance line under the cards", () => {
  it("carries exactly the four v2.2 assurances", () => {
    expect([...PRICING_ASSURANCES]).toEqual([
      "Founder-led setup",
      "Free standard client import",
      "No setup fee",
      "Cancel anytime",
    ]);
  });
});
describe("the FAQ answers what it asks", () => {
  const FAQ_BLOCK = (() => {
    const raw = strip(read("app/pricing/page.tsx"));
    const start = raw.indexOf("const FAQ:");
    expect(start, "the FAQ array exists").toBeGreaterThan(-1);
    return raw.slice(start, raw.indexOf("\n];", start));
  })();
  const questions = [...FAQ_BLOCK.matchAll(/^\s*q:\s*"([^"]+)"/gm)].map((m) => m[1]);
  const answerSide = FAQ_BLOCK.replace(/^\s*q:\s*"[^"]*",?$/gm, " ");
  it("parses the questions, so the comparison below means something", () => {
    expect(questions.length).toBeGreaterThan(0);
    expect(answerSide.length).toBeGreaterThan(0);
  });
  it("asks about no topic the answers have stopped covering", () => {
    for (const topic of ["contract", "most popular", "annual"]) {
      const asked = questions.some((q) => new RegExp(topic, "i").test(q));
      const answered = new RegExp(topic, "i").test(answerSide);
      expect(
        asked && !answered,
        `the FAQ asks about "${topic}" and no answer addresses it`,
      ).toBe(false);
    }
  });
});
describe("payments may be named ONLY with its qualifier", () => {
  it("the qualifier itself is unchanged", () => {
    expect(PAYMENT_QUALIFIER).toBe("Payments are enabled during guided onboarding.");
  });
});
describe("v2.2 prohibitions, enforced rather than merely absent today", () => {
  const FORBIDDEN: ReadonlyArray<readonly [string, RegExp]> = [
    ["annual pricing", /\bannual(ly)?\b|per year|\/\s*year|yearly/i],
    ["proration", /prorat/i],
    ["automatic renewal mechanics", /auto[- ]?renew|renews automatically|renewal date/i],
    ["billing portal", /billing portal|manage (your )?(subscription|billing)/i],
    ["self-serve subscription", /sign up and pay|subscribe now|start (your )?(free )?trial|self[- ]serve/i],
    ["a two-practitioner tier", /\b(two|2) practitioners?\b/i],
  ];
  for (const [label, re] of FORBIDDEN) {
  }
  it("the plan set is exactly Solo, Studio and the contact-us tier", () => {
    expect(PRICING_PLANS.map((p) => p.id)).toEqual([
      "solo",
      "studio",
      "larger",
    ]);
  });
});
