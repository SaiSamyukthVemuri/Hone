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
const TWILIO_ADAPTER = read("lib/sms/provider/twilio-provider.ts");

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

describe("both new provider methods are READ-ONLY", () => {
  for (const method of ["lookupOwnedNumber", "readMessagingServiceConfig"]) {
    it(`${method} issues no write verb`, () => {
      const start = TWILIO_ADAPTER.indexOf(`async ${method}(`);
      expect(start, `${method} not found`).toBeGreaterThan(-1);
      const end = TWILIO_ADAPTER.indexOf("\n  async ", start + 10);
      const body = TWILIO_ADAPTER.slice(start, end === -1 ? TWILIO_ADAPTER.length : end);
      for (const verb of ["POST", "PUT", "PATCH", "DELETE"]) {
        expect(body, `${method} issues a ${verb}`).not.toContain(`"${verb}"`);
      }
      expect((body.match(/method: "GET"/g) ?? []).length).toBeGreaterThanOrEqual(1);
    });
  }

  it("the census never claims absence from an incomplete walk", () => {
    const start = TWILIO_ADAPTER.indexOf("async lookupOwnedNumber(");
    const end = TWILIO_ADAPTER.indexOf("\n  async ", start + 10);
    const body = TWILIO_ADAPTER.slice(start, end);
    expect(body).not.toContain('kind: "not_associated"');
    for (const reason of [
      "service_page_limit",
      "service_page_unparseable",
      "service_pagination_unreadable",
    ]) {
      expect(body, `missing fail-closed reason ${reason}`).toContain(reason);
    }
    expect(body).toMatch(/cursor === null/);
  });
});

describe("the fence classification stays total", () => {
  it("the new read is classified as claim-scoped, not left unfenced", () => {
    for (const read of ["lookupOwnedNumber", "readMessagingServiceConfig"]) {
      expect([...CLAIM_SCOPED_READS]).toContain(read);
      expect([...BILLABLE_OR_MUTATING_EFFECTS]).not.toContain(read);
    }
  });

  it("every port method is classified — adding one breaks tsc, this catches drift", () => {
    const types = read("lib/sms/provider/types.ts");
    const portStart = types.indexOf("export interface SmsProvisioningProvider");
    const port = types.slice(portStart, types.indexOf("\n}", portStart));
    const methods = [...port.matchAll(/^\s{2}([a-zA-Z]+)\(/gm)].map((m) => m[1]);
    expect(methods.length).toBeGreaterThanOrEqual(11);
    const classified = new Set<string>([
      ...BILLABLE_OR_MUTATING_EFFECTS,
      ...CLAIM_SCOPED_READS,
      "searchAvailableNumbers",
    ]);
    expect(methods.filter((m) => !classified.has(m))).toEqual([]);
  });
});

describe("CODEX P2-B — the refusal mapping is total by construction", () => {
  it("every AdoptionRefusal member in the SOURCE has a mapping entry", () => {
    const start = ADOPTION_RAW.indexOf("export type AdoptionRefusal =");
    const block = ADOPTION_RAW.slice(start, ADOPTION_RAW.indexOf(";", start));
    const members = [...block.matchAll(/"([a-z_]+)"/g)].map((m) => m[1]);
    expect(members.length).toBeGreaterThanOrEqual(8);

    const mapped = Object.keys(REFUSAL_TO_STORE_CODE);
    expect(members.filter((m) => !mapped.includes(m)), "unmapped refusal").toEqual([]);
    expect(mapped.filter((m) => !members.includes(m)), "stale mapping entry").toEqual([]);
  });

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

  it("the adapter reads the sender off the message it already created", () => {
    expect(TWILIO_ADAPTER).toMatch(/sentFrom: asE164\(rec\?\.from\)/);
  });
});

describe("CODEX P2 — the parking verdict travels with the failure", () => {
  it("adoption reports parked and parkResult, mirroring the purchase path", () => {
    expect(ADOPTION).toMatch(/parked: parked === "failed"/);
    expect(ADOPTION).toMatch(/parkResult: parked/);
  });

  it("the contract matches provisionStudioSmsSender's, field for field", () => {
    const purchase = read("lib/sms/provisioning.ts");
    for (const field of ["parked: boolean;", "parkResult: FailResult;"]) {
      expect(purchase, `purchase lost ${field}`).toContain(field);
      expect(ADOPTION_RAW, `adoption missing ${field}`).toContain(field);
    }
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
  it("adoption carries every verdict field provisionStudioSmsSender does", () => {
    const purchase = read("lib/sms/provisioning.ts");
    for (const field of [
      "parked: boolean;",
      "parkResult: FailResult;",
      "identifiersRecorded: boolean;",
      "identifierResult: FinalizeResult | null;",
    ]) {
      expect(purchase, `purchase lost ${field}`).toContain(field);
      expect(ADOPTION_RAW, `adoption missing ${field}`).toContain(field);
    }
  });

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

describe("census failures keep their provider classification", () => {
  it("the page walk returns transport errors and classifies non-200 via httpError", () => {
    expect(TWILIO_ADAPTER).toMatch(/if \(!page\.ok\) return page;/);
    expect(TWILIO_ADAPTER).toMatch(/if \(page\.status !== 200\) return httpError\(page\.status\);/);
  });

  it("the membership probe does the same, and 404 keeps its documented meaning", () => {
    expect(TWILIO_ADAPTER).toMatch(/if \(!probe\.ok\) return probe;/);
    expect(TWILIO_ADAPTER).toMatch(/probe\.status !== 404/);
    expect(TWILIO_ADAPTER).toMatch(/return httpError\(probe\.status\);/);
  });

  it("no HTTP failure is laundered into an unavailable census", () => {
    const start = TWILIO_ADAPTER.indexOf("async lookupOwnedNumber(");
    const body = TWILIO_ADAPTER.slice(start, TWILIO_ADAPTER.indexOf("\n  async ", start + 10));
    for (const gone of ["service_page_unreadable", "membership_probe_failed", "membership_probe_unexpected"]) {
      expect(body, `${gone} still launders an HTTP failure`).not.toContain(gone);
    }
    for (const kept of ["service_page_limit", "service_page_unparseable", "service_pagination_unreadable"]) {
      expect(body, `lost genuine census gap ${kept}`).toContain(kept);
    }
  });
});
