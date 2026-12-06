import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  POSITIONING,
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

const PRICING = strip(read("app/pricing/page.tsx")).replace(/\s+/g, " ");
const HOME = strip(read("app/page.tsx")).replace(/\s+/g, " ");
const CONTENT = strip(read("lib/marketing/content.ts")).replace(/\s+/g, " ");

describe("v2.2 headline and seat lines", () => {
  it("leads with the plans headline, not the old pricing one", () => {
    expect(PRICING).toContain("<Display className=\"max-w-[18ch]\">{POSITIONING.pricingHeading}</Display>");
    expect(POSITIONING.pricingHeading).toBe("Plans in US dollars (USD)");
    expect(PRICING).not.toContain("Straightforward pricing, in Canadian dollars.");
    expect(PRICING).not.toContain("Simple plans");
  });

  it("renders the verified no-caps line, from the shared constant", () => {
    expect(PRICING).toContain("{POSITIONING.noCapsLine}");
    expect(POSITIONING.noCapsLine).toBe(
      "Every plan includes the full treatment workflow, with no cap on clients or appointments.",
    );
  });

  it("does not retype the claim anywhere on the page", () => {
    expect(PRICING).not.toContain("No client caps");
    expect(PRICING).not.toContain("no cap on clients");
  });

  it("gives every tier a seat line, and Studio's is the packaged boundary", () => {
    const byId = Object.fromEntries(PRICING_PLANS.map((p) => [p.id, p]));
    expect(byId["solo"].seats).toBe("1 practitioner");
    expect(byId["studio"].seats).toBe("up to 3 practitioners");
    expect(byId["larger"].seats).toBe("more than 3 practitioners");
  });

  it("no longer offers Founding Solo, in the plans or the copy", () => {
    expect(PRICING_PLANS.map((p) => p.name)).not.toContain("Founding Solo");
    expect(CONTENT).not.toMatch(/founding solo|CAD \$29|CAD \$39/i);
    expect(PRICING).not.toMatch(/founding solo|CAD \$29|CAD \$39/i);
  });
});

describe("no tier is recommended, by word or by styling", () => {
  it("no plan can carry a badge — the field does not exist", () => {
    for (const plan of PRICING_PLANS) {
      expect(plan, plan.id).not.toHaveProperty("badge");
    }
    expect(CONTENT).not.toMatch(/badge\s*:\s*string/);
  });

  it("neither surface renders a badge or most-popular marker", () => {
    for (const [name, src] of [
      ["pricing", PRICING],
      ["home", HOME],
    ] as const) {
      expect(src, name).not.toMatch(/most popular/i);
      expect(src, name).not.toMatch(/recommended/i);
      expect(src, name).not.toMatch(/plan\.badge/);
    }
  });

  it("no card is visually emphasised over the others", () => {
    expect(PRICING).not.toMatch(/featured/);
    expect(PRICING).not.toMatch(/mk-shadow-frame/);
    expect(HOME).not.toMatch(/featured/);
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

  it("no marketing surface publishes the unsourced contract claim", () => {
    const flat = (s: string) => s.replace(/\s+/g, " ");
    expect(PRICING_ASSURANCES.join(" | ")).not.toMatch(/no contract/i);
    expect(flat(PRICING)).not.toMatch(/no contract/i);
    expect(flat(HOME)).not.toMatch(/no contract/i);
    expect(flat(CONTENT)).not.toMatch(/no contract/i);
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
  it("the qualifier travels in the bullet, not just the paragraph", () => {
    const page = read("app/pricing/page.tsx");
    const bullet = page
      .split("\n")
      .find((l) => /Owner-run card payments/.test(l));
    expect(bullet, "the payments bullet exists").toBeTruthy();
    expect(bullet).toContain("PAYMENT_QUALIFIER");
  });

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
    it(`the pricing page states no ${label}`, () => {
      expect(PRICING, label).not.toMatch(re);
    });
    it(`the shared content states no ${label}`, () => {
      expect(CONTENT, label).not.toMatch(re);
    });
  }

  it("the plan set is exactly Solo, Studio and the contact-us tier", () => {
    expect(PRICING_PLANS.map((p) => p.id)).toEqual([
      "solo",
      "studio",
      "larger",
    ]);
  });
});
