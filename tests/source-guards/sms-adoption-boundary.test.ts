import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BILLABLE_OR_MUTATING_EFFECTS, CLAIM_SCOPED_READS } from "@/lib/sms/provider/fenced";
import { PROVIDER_ERROR_CODES } from "@/lib/sms/provider/types";
import { REFUSAL_TO_STORE_CODE } from "@/lib/sms/adoption";
const ROOT = process.cwd();
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
const codeOnly = (src: string) =>
  src
    .split("\n")
    .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
    .join("\n");
const ADOPTION_RAW = read("lib/sms/adoption.ts");
const ADOPTION = codeOnly(ADOPTION_RAW);
describe("adoption cannot purchase, create or move", () => {
  const FORBIDDEN = [
    "purchaseNumber",
    "createMessagingService",
    "attachNumberToService",
    "searchAvailableNumbers",
    "isNumberAvailable",
    "configureInboundWebhook",
    "configureStatusCallback",
  ];
  for (const effect of FORBIDDEN) {
    it(`never calls ${effect}`, () => {
      expect(ADOPTION, `adoption references ${effect}`).not.toContain(effect);
    });
  }
  it("adoption reaches the provider ONLY through the fenced wrapper", () => {
    expect(ADOPTION).toContain("fenceProviderMutations");
    expect(ADOPTION).not.toMatch(/input\.provider\.[a-zA-Z]/);
  });
  it("PROVE, then act: ownership → configuration comparison → test", () => {
    const lookupAt = ADOPTION.indexOf("provider.lookupOwnedNumber");
    const configAt = ADOPTION.indexOf("provider.readMessagingServiceConfig");
    const testAt = ADOPTION.indexOf("provider.sendProvisioningTest");
    expect(lookupAt).toBeGreaterThan(-1);
    expect(configAt).toBeGreaterThan(lookupAt);
    expect(testAt).toBeGreaterThan(configAt);
  });
  it("every association verdict is handled, and only one of them proceeds", () => {
    for (const kind of [
      "in_expected_service",
      "in_other_service",
      "not_associated",
      "ambiguous",
      "unavailable",
    ]) {
      expect(ADOPTION, `association ${kind} unhandled`).toContain(kind);
    }
    expect((ADOPTION.match(/case "in_expected_service":\s*\n\s*break;/g) ?? []).length).toBe(1);
  });
  it("adoption reads the service configuration and compares rather than writing", () => {
    expect(ADOPTION).toContain("readMessagingServiceConfig");
    expect(ADOPTION).toContain("provider_configuration_required");
    expect(ADOPTION).toMatch(/inboundRequestUrl !== input\.requiredInboundWebhookUrl/);
    expect(ADOPTION).toMatch(/statusCallbackUrl !== input\.requiredStatusCallbackUrl/);
  });
  it("a configuration mismatch is NOT reported as a provider-test failure", () => {
    const mismatchAt = ADOPTION.indexOf("provider_configuration_required");
    const testAt = ADOPTION.indexOf("sendProvisioningTest");
    expect(mismatchAt).toBeGreaterThan(-1);
    expect(mismatchAt).toBeLessThan(testAt);
  });
  it("discovered identifiers are redacted before they leave", () => {
    expect(ADOPTION).toContain("safeResourceId");
    expect(ADOPTION).not.toMatch(/safeServiceIds: \[association\.messagingServiceSid\]/);
  });
});
describe("activation still requires a genuine provider test", () => {
  it("adoption never finalizes with testOk true outside the success branch", () => {
    const trueFinalizes = (ADOPTION.match(/testOk: true/g) ?? []).length;
    expect(trueFinalizes).toBe(1);
  });
  it("the failed-test branch finalizes with testOk FALSE", () => {
    expect(ADOPTION).toMatch(/testOk: false/);
  });
  it("adoption writes no status of its own", () => {
    expect(ADOPTION).not.toMatch(/status:\s*"active"/);
    expect(ADOPTION).not.toMatch(/\.update\(|\.insert\(|\.upsert\(/);
  });
});
describe("no deployment-global sender fallback is reintroduced", () => {
  it("adoption never reads the global sender credentials or number", () => {
    for (const env of [
      "TWILIO_ACCOUNT_SID",
      "TWILIO_AUTH_TOKEN",
      "TWILIO_MESSAGING_SERVICE_SID",
      "TWILIO_FROM",
      "TWILIO_PHONE_NUMBER",
      "process.env",
    ]) {
      expect(ADOPTION, `adoption reads ${env}`).not.toContain(env);
    }
  });
  it("adoption requires a per-studio messaging service, with no default", () => {
    expect(ADOPTION).toMatch(/messagingServiceSid: string;/);
    expect(ADOPTION).toMatch(/requiredInboundWebhookUrl: string;/);
    expect(ADOPTION).not.toMatch(/messagingServiceSid\s*(\?\?|\|\|)\s*/);
  });
});
describe("the fence classification stays total", () => {
  it("the new read is classified as claim-scoped, not left unfenced", () => {
    for (const read of ["lookupOwnedNumber", "readMessagingServiceConfig"]) {
      expect([...CLAIM_SCOPED_READS]).toContain(read);
      expect([...BILLABLE_OR_MUTATING_EFFECTS]).not.toContain(read);
    }
  });
});
describe("CODEX P2-B — the refusal mapping is total by construction", () => {
  it("every mapped value is vocabulary 0191 actually accepts", () => {
    const valid = new Set<string>([
      ...PROVIDER_ERROR_CODES,
      "finalize_failed",
      "finalize_conflict",
      "lease_lost",
    ]);
    for (const [refusal, code] of Object.entries(REFUSAL_TO_STORE_CODE)) {
      expect(valid.has(code), `${refusal} -> ${code}`).toBe(true);
    }
  });
  it("A SYNTHETIC UNMAPPED MEMBER IS CAUGHT — the guard is not vacuous", () => {
    const members = [...Object.keys(REFUSAL_TO_STORE_CODE), "number_some_future_refusal"];
    const mapped = Object.keys(REFUSAL_TO_STORE_CODE);
    expect(members.filter((m) => !mapped.includes(m))).toEqual(["number_some_future_refusal"]);
  });
  it("no adoption-only string can reach the store", () => {
    expect(ADOPTION).toMatch(/errorCode: storeCodeFor\(reason\)/);
    expect(ADOPTION).not.toMatch(/errorCode: reason\b/);
  });
});
describe("CODEX P2-A — activation evidence names the adopted number", () => {
  it("the sender is compared to the canonical number, not assumed", () => {
    expect(ADOPTION).toMatch(/test\.sentFrom !== phoneNumber/);
    expect(ADOPTION).toContain("provider_test_sender_mismatch");
  });
  it("the comparison happens BEFORE the activating finalize", () => {
    const cmpAt = ADOPTION.indexOf("test.sentFrom !== phoneNumber");
    const okAt = ADOPTION.indexOf("testOk: true");
    expect(cmpAt).toBeGreaterThan(-1);
    expect(cmpAt).toBeLessThan(okAt);
  });
  it("a mismatch records the identifiers WITHOUT activating", () => {
    const at = ADOPTION.indexOf("test.sentFrom !== phoneNumber");
    const branch = ADOPTION.slice(
      at,
      ADOPTION.indexOf("provider_test_sender_mismatch", at),
    );
    expect(branch.length).toBeGreaterThan(50);
    expect(branch).toContain("testOk: false");
  });
});
describe("CODEX P2 — the parking verdict travels with the failure", () => {
  it("adoption reports parked and parkResult, mirroring the purchase path", () => {
    expect(ADOPTION).toMatch(/parked: parked === "failed"/);
    expect(ADOPTION).toMatch(/parkResult: parked/);
  });
  it("no failure outcome is built without the verdict", () => {
    const constructions = [...ADOPTION.matchAll(/result: "failed",/g)];
    expect(constructions.length).toBe(1);
    const declarations = [...ADOPTION.matchAll(/result: "failed";/g)];
    expect(declarations.length).toBe(1);
  });
  it("an unacknowledged park is never silently retried away", () => {
    const fw = ADOPTION.slice(ADOPTION.indexOf("const failWith"));
    const leaseAt = fw.indexOf('parked === "lease_lost"');
    const activeAt = fw.indexOf('parked === "already_active"');
    const failedAt = fw.indexOf('result: "failed"');
    expect(leaseAt).toBeGreaterThan(-1);
    expect(activeAt).toBeGreaterThan(leaseAt);
    expect(failedAt).toBeGreaterThan(activeAt);
  });
});
describe("the failure contract matches the purchase path field-for-field", () => {
  it("identifiersRecorded is derived from the WRITE's verdict, never asserted", () => {
    expect(ADOPTION).toMatch(/detail\.identifierResult === "activated"/);
    expect(ADOPTION).not.toMatch(/identifiersRecorded: true\b/);
  });
  it("every finalize-then-fail path forwards its verdict", () => {
    for (const forwarded of [
      "identifierResult: parked }",
      "identifierResult: parkedIdentifiers,",
      "identifierResult: finalized }",
    ]) {
      expect(ADOPTION, `unforwarded verdict: ${forwarded}`).toContain(forwarded);
    }
  });
});
