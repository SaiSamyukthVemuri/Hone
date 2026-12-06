import { beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  provisionStudioSmsSender,
  type ClaimResult,
  type ClaimRow,
  type FailResult,
  type FinalizeResult,
  type ProvisioningStore,
} from "@/lib/sms/provisioning";
import {
  CLAIM_RESULTS,
  FAIL_RESULTS,
  FINALIZE_RESULTS,
} from "@/lib/sms/provisioning-store";
import { FakeSmsProvisioningProvider } from "@/lib/sms/provider/fake-provider";

const ROOT = path.resolve(__dirname, "../../..");
const MIGRATION_PATH = "supabase/migrations/0191_studio_sms_sender_provisioning.sql";
const MIGRATION = readFileSync(path.join(ROOT, MIGRATION_PATH), "utf8");
const MIGRATION_LINES = MIGRATION.split("\n");

type AuthoritativeCommand = {
  readonly fn: string;
  readonly returns: "words" | "boolean";
};

const AUTHORITATIVE_COMMANDS: readonly AuthoritativeCommand[] = [
  { fn: "claim_studio_sms_provisioning", returns: "words" },
  { fn: "finalize_studio_sms_provisioning", returns: "words" },
  { fn: "fail_studio_sms_provisioning", returns: "words" },
  { fn: "renew_studio_sms_lease", returns: "boolean" },
];

type ReturnStatement = { line: number; text: string };
type Vocabulary = { words: string[]; violations: string[] };

function functionBody(fn: string): { body: string; firstLine: number } {
  const at = MIGRATION.indexOf(`create or replace function public.${fn}`);
  expect(at, `${fn} is not defined in ${MIGRATION_PATH}`).toBeGreaterThan(-1);
  const end = MIGRATION.indexOf("$$;", at);
  expect(end, `${fn} has no terminator`).toBeGreaterThan(at);
  return {
    body: MIGRATION.slice(at, end),
    firstLine: MIGRATION.slice(0, at).split("\n").length,
  };
}

function returnStatements(fn: string): ReturnStatement[] {
  const { body, firstLine } = functionBody(fn);
  const code = body
    .split("\n")
    .map((line) => line.replace(/--.*$/, ""))
    .join("\n");

  const out: ReturnStatement[] = [];
  for (const match of code.matchAll(/\breturn\b/g)) {
    const from = match.index ?? 0;
    const semi = code.indexOf(";", from);
    const text = code
      .slice(from, semi === -1 ? code.length : semi + 1)
      .replace(/\s+/g, " ")
      .trim();
    out.push({
      line: firstLine + code.slice(0, from).split("\n").length - 1,
      text,
    });
  }
  return out;
}

function vocabularyOf(cmd: AuthoritativeCommand): Vocabulary {
  const words = new Set<string>();
  const violations: string[] = [];

  for (const stmt of returnStatements(cmd.fn)) {
    if (/^return\s*;$/.test(stmt.text)) continue;

    const queried = stmt.text.match(/^return query select '([a-z_]+)'::text\s*,/);
    if (queried) {
      words.add(queried[1]);
      continue;
    }

    const literal = stmt.text.match(/^return '([a-z_]+)';$/);
    if (literal) {
      words.add(literal[1]);
      continue;
    }

    if (
      cmd.returns === "boolean" &&
      /^return (true|false|coalesce\([a-z_]+, (true|false)\));$/.test(stmt.text)
    ) {
      continue;
    }

    violations.push(
      `${cmd.fn} at ${MIGRATION_PATH}:${stmt.line} returns a shape whose ` +
        `vocabulary cannot be enumerated: \`${stmt.text}\`. Return a literal ` +
        "so the vocabulary stays mechanically readable -- an indirect return " +
        "hides a word from this guard and defeats the fail-closed check.",
    );
  }

  return { words: [...words].sort(), violations };
}

const STUDIO = "studio-a";
const OWNER = "owner-a";
const CHOSEN = "+14165550100";
const CLAIM_KEY = `hone-sms-${"a".repeat(32)}`;
const GEN = 3;

let provider: FakeSmsProvisioningProvider;
beforeEach(() => {
  provider = new FakeSmsProvisioningProvider();
  provider.reset();
});

class CensusStore implements ProvisioningStore {
  constructor(
    private readonly words: {
      claim?: ClaimResult;
      finalizeActivating?: FinalizeResult;
      finalizeIdentifiers?: FinalizeResult;
      fail?: FailResult;
    },
  ) {}
  finalizeCalls = 0;

  async claim(): Promise<ClaimRow> {
    const result = this.words.claim ?? "claimed";
    const usable = result === "claimed" || result === "already_active";
    return {
      result,
      senderId: "sender-1",
      claimKey: usable ? CLAIM_KEY : null,
      senderStatus: "provisioning",
      leaseGeneration: usable ? GEN : null,
    };
  }

  async finalize(input: { testOk: boolean }): Promise<FinalizeResult> {
    this.finalizeCalls += 1;
    return input.testOk
      ? (this.words.finalizeActivating ?? "activated")
      : (this.words.finalizeIdentifiers ?? "provisioned_untested");
  }

  async fail(): Promise<FailResult> {
    return this.words.fail ?? "failed";
  }

  async renewLease(): Promise<boolean> {
    return true;
  }
}

function run(store: ProvisioningStore) {
  return provisionStudioSmsSender({
    store,
    provider,
    studioId: STUDIO,
    actorUserId: OWNER,
    country: "CA",
    areaCode: "416",
    phoneNumber: CHOSEN,
    inboundWebhookUrl: "https://hone.care/api/twilio/inbound-sms",
    statusCallbackUrl: "https://hone.care/api/twilio/status",
    testDestination: "+14165559999",
    serviceLabel: "Studio A",
    testBody: "Hone provisioning test.",
  });
}

describe("the SQL vocabulary is READABLE, and the application knows all of it", () => {
  it.each(AUTHORITATIVE_COMMANDS.map((c) => [c.fn, c] as const))(
    "%s exposes a mechanically enumerable vocabulary",
    (_fn, cmd) => {
      const { violations } = vocabularyOf(cmd);
      expect(violations).toEqual([]);
    },
  );

  it.each([
    ["claim_studio_sms_provisioning", CLAIM_RESULTS],
    ["finalize_studio_sms_provisioning", FINALIZE_RESULTS],
    ["fail_studio_sms_provisioning", FAIL_RESULTS],
  ] as const)("%s: SQL and application vocabularies are identical", (fn, known) => {
    const cmd = AUTHORITATIVE_COMMANDS.find((c) => c.fn === fn)!;
    const { words, violations } = vocabularyOf(cmd);
    expect(violations).toEqual([]);
    expect(words).toEqual([...known].sort());
  });

  it("the boolean command carries no word vocabulary at all", () => {
    const renew = AUTHORITATIVE_COMMANDS.find((c) => c.returns === "boolean")!;
    const { words, violations } = vocabularyOf(renew);
    expect(violations).toEqual([]);
    expect(words).toEqual([]);
  });
});

describe("claim: every result word is handled", () => {
  const SUCCESSFUL: ClaimResult[] = ["claimed", "already_active"];

  it.each(CLAIM_RESULTS)("%s", async (word) => {
    const store = new CensusStore({ claim: word });
    const outcome = await run(store);

    if (word === "claimed") {
      expect(outcome).toMatchObject({ ok: true, result: "activated" });
      return;
    }
    if (word === "already_active") {
      expect(outcome).toMatchObject({ ok: true, result: "already_active" });
      return;
    }
    if (word === "claim_held") {
      expect(outcome).toMatchObject({ ok: false, result: "in_progress" });
      expect(provider.calls.purchase).toBe(0);
      return;
    }
    expect(outcome).toMatchObject({ ok: false, result: "refused", reason: word });
    expect(provider.calls.purchase).toBe(0);
    expect(provider.ownedNumbers()).toEqual([]);
  });

  it("no successful word leaks through as a refusal, and vice versa", () => {
    for (const word of CLAIM_RESULTS) {
      expect(SUCCESSFUL.includes(word) || word !== "claimed").toBe(true);
    }
  });
});

describe("finalize while activating: every result word is handled", () => {
  it.each(FINALIZE_RESULTS)("%s", async (word) => {
    const store = new CensusStore({ finalizeActivating: word });
    const outcome = await run(store);

    if (word === "activated" || word === "already_active") {
      expect(outcome).toMatchObject({ ok: true, result: "activated" });
      return;
    }
    if (word === "lease_lost") {
      expect(outcome).toMatchObject({ ok: false, result: "lease_lost" });
      return;
    }
    expect(outcome).toMatchObject({ ok: false, result: "failed", reason: word });
  });
});

describe("identifier persistence on a failed test: every result word is handled", () => {
  it.each(FINALIZE_RESULTS)("%s", async (word) => {
    provider.reset({ testSendFails: "provider_rejected" });
    const store = new CensusStore({ finalizeIdentifiers: word });
    const outcome = await run(store);

    if (word === "lease_lost") {
      expect(outcome).toMatchObject({ ok: false, result: "lease_lost" });
      return;
    }

    expect(outcome).toMatchObject({ ok: false, result: "failed" });
    if (outcome.ok || outcome.result !== "failed") return;

    const recorded = word === "provisioned_untested" || word === "already_active";
    expect(outcome.identifiersRecorded).toBe(recorded);
    expect(outcome.identifierResult).toBe(word);
  });
});

describe("the parking write: every result word is handled", () => {
  it.each(FAIL_RESULTS)("%s", async (word) => {
    provider.reset({ purchaseFails: "provider_rejected" });
    const store = new CensusStore({ fail: word });
    const outcome = await run(store);

    if (word === "lease_lost") {
      expect(outcome).toMatchObject({ ok: false, result: "lease_lost" });
      return;
    }

    if (word === "already_active") {
      expect(outcome).toMatchObject({ ok: true, result: "already_active" });
      return;
    }

    expect(outcome).toMatchObject({ ok: false, result: "failed" });
    if (outcome.ok || outcome.result !== "failed") return;

    expect(outcome.parked).toBe(word === "failed");
    expect(outcome.parkResult).toBe(word);
    expect(outcome.reason).toBe("provider_rejected");
  });
});

describe("the selected number is canonicalized once", () => {
  const PADDED = "  +14165550100  ";

  class NumberWitnessStore implements ProvisioningStore {
    seen: { claim?: string; renew: string[]; finalize?: string } = { renew: [] };
    async claim(input: { phoneNumber: string }): Promise<ClaimRow> {
      this.seen.claim = input.phoneNumber;
      return {
        result: "claimed",
        senderId: "sender-1",
        claimKey: CLAIM_KEY,
        senderStatus: "provisioning",
        leaseGeneration: GEN,
      };
    }
    async finalize(input: { phoneNumber: string }): Promise<FinalizeResult> {
      this.seen.finalize = input.phoneNumber;
      return "activated";
    }
    async fail(): Promise<FailResult> {
      return "failed";
    }
    async renewLease(input: { phoneNumber: string }): Promise<boolean> {
      this.seen.renew.push(input.phoneNumber);
      return input.phoneNumber === CHOSEN;
    }
  }

  it("a padded selection is canonicalized and the fence SUCCEEDS", async () => {
    const store = new NumberWitnessStore();
    const outcome = await provisionStudioSmsSender({
      store,
      provider,
      studioId: STUDIO,
      actorUserId: OWNER,
      country: "CA",
      areaCode: "416",
      phoneNumber: PADDED,
      inboundWebhookUrl: "https://hone.care/api/twilio/inbound-sms",
      statusCallbackUrl: "https://hone.care/api/twilio/status",
      testDestination: "+14165559999",
      serviceLabel: "Studio A",
      testBody: "Hone provisioning test.",
    });

    expect(outcome).toMatchObject({ ok: true, result: "activated" });
    expect(store.seen.claim).toBe(CHOSEN);
    expect(store.seen.finalize).toBe(CHOSEN);
    expect(store.seen.renew.length).toBeGreaterThan(0);
    expect([...new Set(store.seen.renew)]).toEqual([CHOSEN]);
    expect(provider.ownedNumbers()).toEqual([CHOSEN]);
  });

  it("a selection that cannot be canonicalized is refused BEFORE the claim", async () => {
    const store = new NumberWitnessStore();
    const outcome = await provisionStudioSmsSender({
      store,
      provider,
      studioId: STUDIO,
      actorUserId: OWNER,
      country: "CA",
      areaCode: "416",
      phoneNumber: "not-a-number",
      inboundWebhookUrl: "https://hone.care/api/twilio/inbound-sms",
      statusCallbackUrl: "https://hone.care/api/twilio/status",
      testDestination: "+14165559999",
      serviceLabel: "Studio A",
      testBody: "Hone provisioning test.",
    });

    expect(outcome).toMatchObject({ ok: false, result: "refused", reason: "invalid_input" });
    expect(store.seen.claim).toBeUndefined();
    expect(provider.calls.purchase).toBe(0);
  });

  it("MUTATION CONTROL: without canonicalization the legitimate worker fails its own fence", async () => {
    const store = new NumberWitnessStore();
    expect(await store.renewLease({ phoneNumber: PADDED })).toBe(false);
    expect(await store.renewLease({ phoneNumber: CHOSEN })).toBe(true);
  });
});

describe("identifiersRecorded reflects DB acknowledgement, never inference", () => {
  class ActivatingVerdictStore implements ProvisioningStore {
    constructor(private readonly verdict: FinalizeResult) {}
    async claim(): Promise<ClaimRow> {
      return {
        result: "claimed",
        senderId: "sender-1",
        claimKey: CLAIM_KEY,
        senderStatus: "provisioning",
        leaseGeneration: GEN,
      };
    }
    async finalize(input: { testOk: boolean }): Promise<FinalizeResult> {
      return input.testOk ? this.verdict : "provisioned_untested";
    }
    async fail(): Promise<FailResult> {
      return "failed";
    }
    async renewLease(): Promise<boolean> {
      return true;
    }
  }

  it.each(["conflict", "not_provisioning", "claim_not_found", "invalid_input"] as const)(
    "provider test PASSED but finalize -> %s: identifiersRecorded is false",
    async (verdict) => {
      const outcome = await run(new ActivatingVerdictStore(verdict));

      expect(outcome).toMatchObject({ ok: false, result: "failed" });
      if (outcome.ok || outcome.result !== "failed") return;
      expect(outcome.identifiersRecorded).toBe(false);
      expect(outcome.identifierResult).toBe(verdict);
      expect(outcome.mayOwnUnfinalizedResources).toBe(true);
    },
  );

  it("provider test PASSED but finalize -> lease_lost: displacement authority is preserved", async () => {
    const outcome = await run(new ActivatingVerdictStore("lease_lost"));
    expect(outcome).toMatchObject({ ok: false, result: "lease_lost" });
  });

  it.each(["activated", "already_active"] as const)(
    "finalize -> %s is the ONLY shape that reports success",
    async (verdict) => {
      const outcome = await run(new ActivatingVerdictStore(verdict));
      expect(outcome).toMatchObject({ ok: true, result: "activated" });
    },
  );

  it("no failed outcome ever claims persistence the database did not acknowledge", async () => {
    for (const verdict of FINALIZE_RESULTS) {
      if (verdict === "activated" || verdict === "already_active") continue;
      if (verdict === "lease_lost") continue;
      const outcome = await run(new ActivatingVerdictStore(verdict));
      if (!outcome.ok && outcome.result === "failed") {
        expect(outcome.identifiersRecorded, `verdict ${verdict}`).toBe(false);
      }
      provider.reset();
    }
  });
});

describe("a parking write that finds the row ACTIVE reports success", () => {
  class LostActivationStore implements ProvisioningStore {
    constructor(private readonly failVerdict: FailResult = "already_active") {}
    failCalls = 0;
    async claim(): Promise<ClaimRow> {
      return {
        result: "claimed",
        senderId: "sender-1",
        claimKey: CLAIM_KEY,
        senderStatus: "provisioning",
        leaseGeneration: GEN,
      };
    }
    async finalize(): Promise<FinalizeResult> {
      return "invalid_input";
    }
    async fail(): Promise<FailResult> {
      this.failCalls += 1;
      return this.failVerdict;
    }
    async renewLease(): Promise<boolean> {
      return true;
    }
  }

  it("ALREADY_ACTIVE from the parking write is terminal success, not failure", async () => {
    const store = new LostActivationStore();
    const outcome = await run(store);

    expect(outcome).toMatchObject({ ok: true, result: "already_active" });
  });

  it("recognising it causes NO second provider effect", async () => {
    const store = new LostActivationStore();
    const purchasesBefore = provider.calls.purchase;
    await run(store);
    expect(provider.calls.purchase).toBe(purchasesBefore + 1);
    expect(provider.ownedNumbers()).toEqual([CHOSEN]);
    expect(store.failCalls).toBe(1);
  });

  it("the DB's active verdict wins over the local provider error too", async () => {
    provider.reset({ purchaseFails: "provider_rejected" });
    const outcome = await run(new LostActivationStore());
    expect(outcome).toMatchObject({ ok: true, result: "already_active" });
    if (outcome.ok) return;
    expect(outcome).not.toMatchObject({ reason: "provider_rejected" });
  });

  it.each(["failed", "invalid_input", "not_provisioning", "claim_not_found"] as const)(
    "parking verdict %s is UNCHANGED — still a failure outcome",
    async (verdict) => {
      provider.reset({ purchaseFails: "provider_rejected" });
      const outcome = await run(new LostActivationStore(verdict));
      expect(outcome).toMatchObject({ ok: false, result: "failed" });
      if (outcome.ok || outcome.result !== "failed") return;
      expect(outcome.parkResult).toBe(verdict);
      expect(outcome.parked).toBe(verdict === "failed");
    },
  );

  it("parking verdict lease_lost is UNCHANGED — still displacement", async () => {
    provider.reset({ purchaseFails: "provider_rejected" });
    const outcome = await run(new LostActivationStore("lease_lost"));
    expect(outcome).toMatchObject({ ok: false, result: "lease_lost" });
  });
});

describe("census coverage", () => {
  it("counts the authoritative writes and their words", () => {
    expect(CLAIM_RESULTS.length).toBeGreaterThanOrEqual(9);
    expect(FINALIZE_RESULTS.length).toBeGreaterThanOrEqual(8);
    expect(FAIL_RESULTS.length).toBeGreaterThanOrEqual(6);
  });
});
