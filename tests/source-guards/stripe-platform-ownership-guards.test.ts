import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// HON-90 account ownership (Codex SgXX, TReG). Two rules that keep the family of findings from returning.
const walk = (dir: string, out: string[] = []): string[] => {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(n)) out.push(p);
  }
  return out;
};
const SRC = ["app", "lib", "components"].flatMap((d) => walk(d));
const lines = (f: string) => readFileSync(f, "utf8").split("\n");

describe("rule 1: a read of stripe_platform is scoped to ONE mode (no exceptions, no mode-less read)", () => {
  it("every select that names stripe_platform has a stripe_livemode filter in the same query chain", () => {
    const offenders: string[] = [];
    let reads = 0;
    for (const f of SRC) {
      const ls = lines(f);
      ls.forEach((l, i) => {
        if (!/\.select\(\s*["'`][^"'`]*\bstripe_platform\b/.test(l)) return;
        reads += 1;
        const chain = ls.slice(i, i + 8).join("\n");
        if (!/\.eq\(\s*["']stripe_livemode["']/.test(chain)) offenders.push(`${f}:${i + 1}`);
      });
    }
    expect(reads).toBeGreaterThanOrEqual(2); // the resolver's read and the webhook route's read: the guard is not vacuous
    expect(offenders).toEqual([]);
  });
  it("WIDENED: any studio_payment_settings chain that selects stripe_platform or * (single- or multi-line) is mode-scoped too", () => {
    const offenders: string[] = [];
    let seen = 0;
    for (const f of SRC) {
      const src = readFileSync(f, "utf8");
      for (const m of src.matchAll(/\.from\(\s*["']studio_payment_settings["']\s*\)/g)) {
        // The chain: from this call to the first semicolon (a statement end), capped so a runaway match cannot swallow a file.
        const chain = src.slice(m.index!, m.index! + 900).split(";")[0];
        const sel = chain.match(/\.select\(\s*([`"'])([\s\S]*?)\1/);
        if (!sel) continue;
        if (!/(^|[^\w])stripe_platform\b|(^|,)\s*\*\s*(,|$)/.test(sel[2])) continue;
        seen += 1;
        if (!/\.eq\(\s*["']stripe_livemode["']/.test(chain)) offenders.push(`${f}@${src.slice(0, m.index!).split("\n").length}`);
      }
    }
    expect(seen).toBeGreaterThanOrEqual(2);
    expect(offenders).toEqual([]);
  });
  it("a studio_payment_settings read that selects an account id for ownership never passes through a limit above one mode", () => {
    // readAccountBinding is the only reader that decides ownership; it must be the function that carries the mode argument.
    const src = readFileSync("lib/stripe/studio-platform.ts", "utf8");
    expect(src).toMatch(/export async function readAccountBinding\(studioId: string, livemode: boolean\)/);
    expect(src).not.toMatch(/readAccountBinding\(studioId\)/);
  });
});

describe("rule 2: servicing an existing payment names the payment's own account and mode", () => {
  const BILLING = [
    "lib/billing/session-payment-charge.ts",
    "lib/billing/payment-refund.ts",
    "lib/billing/payment-partial-refund.ts",
    "lib/billing/cancel-declined-session-intent.ts",
    "lib/billing/close-declined-fee-attempt.ts",
  ];
  it("every getSessionPaymentStripe call in lib/billing passes a payment identity { accountId, livemode }", () => {
    const bad: string[] = [];
    let calls = 0;
    for (const f of walk("lib/billing")) {
      lines(f).forEach((l, i) => {
        if (!/getSessionPaymentStripe\(/.test(l) || /^\s*(import|\/\/|\*)/.test(l)) return;
        calls += 1;
        if (!/getSessionPaymentStripe\([^)]*\{\s*accountId\b[^)]*livemode/.test(l)) bad.push(`${f}:${i + 1}`);
      });
    }
    expect(calls).toBeGreaterThanOrEqual(9); // charge 3, refund 1, partial refund 3, cancel-declined 1, close-declined-fee 1
    expect(bad).toEqual([]);
    // The payment's mode is the PAYMENT's: a call that fills it from the deployment (inferStripeLivemode) makes the mode check vacuous.
    const vacuous = walk("lib/billing").flatMap((f) => lines(f).map((l, i) => [f, i, l] as const)).filter(([, , l]) => /getSessionPaymentStripe\(/.test(l) && /livemode:\s*inferStripeLivemode\(\)/.test(l));
    expect(vacuous.map(([f, i]) => `${f}:${i + 1}`)).toEqual([]);
    for (const f of BILLING) expect(readFileSync(f, "utf8")).toMatch(/getSessionPaymentStripe\(/);
  });
});
