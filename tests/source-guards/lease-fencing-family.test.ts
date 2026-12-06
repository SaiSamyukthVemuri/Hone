import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  BILLABLE_OR_MUTATING_EFFECTS,
  CLAIM_SCOPED_READS,
  FENCED_PROVIDER_OPERATIONS,
  PRE_CLAIM_READS,
} from "@/lib/sms/provider/fenced";
const ROOT = path.resolve(__dirname, "../..");
const ORCHESTRATION = "lib/sms/provisioning.ts";
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");
function code(rel: string): string {
  return read(rel)
    .split("\n")
    .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
    .join("\n");
}
const SRC = code(ORCHESTRATION);
const LINES = SRC.split("\n");
const PROVISION_BODY = SRC.slice(SRC.indexOf("export async function provisionStudioSmsSender"));
describe("A — every provider port method is classified", () => {
  it("the three groups are disjoint", () => {
    const groups = [BILLABLE_OR_MUTATING_EFFECTS, CLAIM_SCOPED_READS, PRE_CLAIM_READS];
    const all = groups.flatMap((g) => [...g]);
    expect(new Set(all).size, "a method appears in more than one group").toBe(all.length);
  });
  it("everything a provisioning attempt can do is fenced", () => {
    expect([...FENCED_PROVIDER_OPERATIONS].sort()).toEqual(
      [...BILLABLE_OR_MUTATING_EFFECTS, ...CLAIM_SCOPED_READS].sort(),
    );
    expect(PRE_CLAIM_READS).toEqual(["searchAvailableNumbers"]);
  });
});
describe("B — the raw provider is unreachable after the fence is built", () => {
  it("builds the fenced provider exactly once", () => {
    expect(PROVISION_BODY).toMatch(/const provider = fenceProviderMutations\(\s*input\.provider,/);
    expect((PROVISION_BODY.match(/fenceProviderMutations\(/g) ?? [])).toHaveLength(1);
  });
  it("never calls a fenced operation on the unfenced provider", () => {
    for (const effect of FENCED_PROVIDER_OPERATIONS) {
      const bypass = new RegExp(`input\\.provider\\.${effect}\\(`);
      expect(
        bypass.test(PROVISION_BODY),
        `${effect} is invoked on input.provider, bypassing the fence. Call it ` +
          "on the wrapped `provider` instead.",
      ).toBe(false);
    }
  });
  it("does not read input.provider at all beyond constructing the wrapper", () => {
    const uses = (PROVISION_BODY.match(/input\.provider/g) ?? []).length;
    expect(uses, "input.provider is referenced outside fenceProviderMutations(...)").toBe(1);
  });
});
describe("C — the database's verdict is always read", () => {
  const AUTHORITATIVE_WRITES = ["finalize", "fail"] as const;
  it.each(AUTHORITATIVE_WRITES)(
    "every input.store.%s() result is bound, never discarded",
    (write) => {
      const sites = LINES.map((text, i) => ({ line: i + 1, text })).filter((l) =>
        new RegExp(`input\\.store\\.${write}\\(`).test(l.text),
      );
      expect(sites.length, `no input.store.${write}() call found`).toBeGreaterThan(0);
      for (const site of sites) {
        const discarded = /^\s*await\s+input\.store\.[a-zA-Z]+\(/.test(site.text);
        expect(
          discarded,
          `input.store.${write}() at line ${site.line} discards its result. Bind ` +
            "it and inspect for lease_lost: a displaced worker must not overwrite " +
            "a newer worker's truth with its own stale error.",
        ).toBe(false);
      }
    },
  );
  it("failWith's result is never discarded either", () => {
    const sites = LINES.map((text, i) => ({ line: i + 1, text })).filter(
      (l) => /(^|\s)await failWith\(/.test(l.text),
    );
    for (const site of sites) {
      const discarded = /^\s*await\s+failWith\(/.test(site.text);
      expect(
        discarded,
        `failWith() at line ${site.line} discards its result. It already converts ` +
          "a refused write into lease_lost; throwing that away reports the stale " +
          "worker's error to the owner.",
      ).toBe(false);
    }
  });
  it("displacement has exactly ONE constructor, so it cannot drift", () => {
    expect(SRC).toMatch(/const displaced = \(\): ProvisionOutcome => \(\{/);
    const constructed = (SRC.match(/result: "lease_lost",/g) ?? []).length;
    expect(constructed, "lease_lost outcome is built in more than one place").toBe(1);
  });
  it("a lease_lost verdict is still inspected in several places", () => {
    const checks = (SRC.match(/=== "lease_lost"|wrote\(/g) ?? []).length;
    expect(checks).toBeGreaterThanOrEqual(4);
  });
});
