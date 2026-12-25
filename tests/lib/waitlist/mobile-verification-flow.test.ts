import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  runCheckMobileVerification,
  runStartMobileVerification,
  type ResolvedVerificationContext,
  type VerificationContextResolver,
} from "@/lib/waitlist/mobile-verification-flow";
import {
  FakeMobileVerificationProvider,
  FAKE_VERIFICATION_CODE,
} from "@/lib/waitlist/mobile-verification";
const rpc: { calls: { fn: string; args: Record<string, unknown> }[]; reply: string } = {
  calls: [],
  reply: "verified",
};

vi.mock("@/lib/sms/phone-suppression-lookup", () => ({
  lookupPhoneWideSuppression: async () => ({ ok: true, suppressed: false }),
}));

vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    rpc: async (fn: string, args: Record<string, unknown>) => {
      if (fn === "resolve_approved_studio_sms_sender") return { data: [], error: null };
      rpc.calls.push({ fn, args });
      return { data: rpc.reply, error: null };
    },
  }),
}));
const gates: {
  denyIp: boolean;
  denyEntry: boolean;
  ipCalls: { operation: string; args: Record<string, unknown> }[];
  entryCalls: { operation: string; args: Record<string, unknown> }[];
} = { denyIp: false, denyEntry: false, ipCalls: [], entryCalls: [] };
vi.mock("@/lib/rate-limit/public", () => ({
  limitMobileVerificationIp: async (
    operation: string,
    args: Record<string, unknown>,
  ) => {
    gates.ipCalls.push({ operation, args });
    return gates.denyIp ? { allowed: false, retryAfterSeconds: 42 } : { allowed: true };
  },
  limitMobileVerificationEntry: async (
    operation: string,
    args: Record<string, unknown>,
  ) => {
    gates.entryCalls.push({ operation, args });
    return gates.denyEntry ? { allowed: false, retryAfterSeconds: 42 } : { allowed: true };
  },
}));
const fake = new FakeMobileVerificationProvider();
const STORED = "+16045550123";
const CONTEXT: ResolvedVerificationContext = {
  entryId: "11111111-1111-4111-8111-111111111111",
  studioId: "22222222-2222-4222-8222-222222222222",
  storedPhone: STORED,
};

beforeEach(() => {
  process.env.HONE_SMS_STUDIO_ALLOWLIST = CONTEXT.studioId;
});
afterEach(() => {
  delete process.env.HONE_SMS_STUDIO_ALLOWLIST;
});

const resolves: VerificationContextResolver = async () => CONTEXT;
const resolvesNothing: VerificationContextResolver = async () => null;
const CLAIMED_STUDIO_ID = "33333333-3333-4333-8333-333333333333";
const AUTH = { capability: "a".repeat(64), studioId: CLAIMED_STUDIO_ID };
const H = new Headers();
beforeEach(() => {
  vi.restoreAllMocks();
  rpc.calls = [];
  rpc.reply = "verified";
  fake.reset();
  gates.denyIp = false;
  gates.denyEntry = false;
  gates.ipCalls = [];
  gates.entryCalls = [];
});
describe("an authorization is required, and nothing else identifies the entry", () => {
  it("start refuses when the authorization resolves to nothing", async () => {
    const out = await runStartMobileVerification(AUTH, resolvesNothing, H, fake);
    expect(out.ok).toBe(false);
  });
  it("check refuses when the authorization resolves to nothing, and asks no provider", async () => {
    const spy = vi.spyOn(fake, "check");
    const out = await runCheckMobileVerification(AUTH, FAKE_VERIFICATION_CODE, resolvesNothing, H, fake);
    expect(out.ok).toBe(false);
    expect(spy, "an unauthorized check must not reach the provider").not.toHaveBeenCalled();
    expect(rpc.calls, "and must not reach the promotion command").toEqual([]);
    spy.mockRestore();
  });
  it("THE FLOW ACCEPTS NO PHONE NUMBER, at any layer", () => {
    const start = runStartMobileVerification.length;
    const check = runCheckMobileVerification.length;
    expect(start).toBe(4);
    expect(check).toBe(6);
    const src = (String(runStartMobileVerification) + String(runCheckMobileVerification))
      .replace(/\/\*[\s\S]*?\*\//g, " ")
      .replace(/\/\/.*$/gm, " ");
    expect(src).not.toMatch(/e164/);
    expect(src, "a phone is read from the authorization").not.toMatch(
      /authorization\.[a-zA-Z]*[Pp]hone/,
    );
    expect(src, "a phone is read from the request side").not.toMatch(/args\.[a-zA-Z]*[Pp]hone/);
    for (const m of src.matchAll(/[A-Za-z.]*[Pp]hone/g)) {
      expect(m[0], `an unexpected phone reference: ${m[0]}`).toMatch(
        /^(context\.storedPhone|storedPhone)$/,
      );
    }
  });
});
describe("the happy path still runs through the state machine", () => {
  it("start reaches the provider with the ROW's destination", async () => {
    const spy = vi.spyOn(fake, "start");
    const out = await runStartMobileVerification(AUTH, resolves, H, fake);
    expect(out).toEqual({ ok: true });
    expect(spy).toHaveBeenCalledWith({ e164: STORED, studioId: CONTEXT.studioId });
    spy.mockRestore();
  });
  it("an approved check promotes, and passes the phone AS STORED", async () => {
    await runStartMobileVerification(AUTH, resolves, H, fake);
    const out = await runCheckMobileVerification(AUTH, FAKE_VERIFICATION_CODE, resolves, H, fake);
    expect(out).toEqual({ ok: true });
    expect(rpc.calls).toEqual([
      {
        fn: "mark_waitlist_mobile_verified",
        args: { p_entry_id: CONTEXT.entryId, p_expected_phone: STORED },
      },
    ]);
  });
  it("a WRONG code refuses and writes nothing", async () => {
    await runStartMobileVerification(AUTH, resolves, H, fake);
    const out = await runCheckMobileVerification(AUTH, "999999", resolves, H, fake);
    expect(out).toEqual({ ok: false, code: "not_proved" });
    expect(rpc.calls).toEqual([]);
  });
  it("a check BEFORE a start refuses and writes nothing", async () => {
    const out = await runCheckMobileVerification(AUTH, FAKE_VERIFICATION_CODE, resolves, H, fake);
    expect(out.ok).toBe(false);
    expect(rpc.calls).toEqual([]);
  });
  it("an entry with no stored mobile refuses before any provider call", async () => {
    const spy = vi.spyOn(fake, "start");
    const out = await runStartMobileVerification(
      AUTH,
      async () => ({ ...CONTEXT, storedPhone: null }),
      H,
      fake,
    );
    expect(out).toEqual({ ok: false, code: "not_proved" });
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});
describe("MEMBERSHIP-ORACLE RESISTANCE", () => {
  it("every refusal is one of the four coarse codes, and none names a cause", async () => {
    const outcomes = [
      await runStartMobileVerification(AUTH, resolvesNothing, H, fake),
      await runStartMobileVerification(AUTH, async () => ({ ...CONTEXT, storedPhone: null }), H, fake),
      await runCheckMobileVerification(AUTH, "999999", resolves, H, fake),
      await runCheckMobileVerification(AUTH, "", resolves, H, fake),
    ];
    const allowed = new Set(["no_destination", "not_proved", "rate_limited", "unavailable"]);
    for (const o of outcomes) {
      expect(o.ok).toBe(false);
      if (!o.ok) expect(allowed.has(o.code), `leaked code ${o.code}`).toBe(true);
    }
  });
  it("a refusal never carries the capability, the code or the number", async () => {
    const out = JSON.stringify([
      await runStartMobileVerification(AUTH, resolvesNothing, H, fake),
      await runCheckMobileVerification(AUTH, "999999", resolves, H, fake),
    ]);
    expect(out).not.toContain(AUTH.capability);
    expect(out).not.toContain(STORED);
    expect(out).not.toContain("999999");
    expect(out).not.toContain(CONTEXT.entryId);
  });
  it("START: unauthorized is VALUE-IDENTICAL to a provider refusal", async () => {
    const unauthorized = await runStartMobileVerification(AUTH, resolvesNothing, H, fake);
    fake.scriptStart("refused");
    const refused = await runStartMobileVerification(AUTH, resolves, H, fake);
    fake.reset();
    expect(unauthorized).toEqual(refused);
    expect(unauthorized).toEqual({ ok: false, code: "not_proved" });
    expect((unauthorized as { code: string }).code).toBe((refused as { code: string }).code);
  });
  it("CHECK: unauthorized is VALUE-IDENTICAL to a rejected code", async () => {
    const unauthorized = await runCheckMobileVerification(
      AUTH,
      FAKE_VERIFICATION_CODE,
      resolvesNothing,
      H,
      fake,
    );
    await runStartMobileVerification(AUTH, resolves, H, fake);
    const rejected = await runCheckMobileVerification(AUTH, "999999", resolves, H, fake);
    expect(unauthorized).toEqual(rejected);
    expect(unauthorized).toEqual({ ok: false, code: "not_proved" });
    expect((unauthorized as { code: string }).code).toBe((rejected as { code: string }).code);
  });
  it("NEGATIVE CONTROL: the equality is not vacuous — the PRE-AUTH gate still differs", async () => {
    gates.denyIp = true;
    const preAuth = await runStartMobileVerification(AUTH, resolves, H, fake);
    gates.denyIp = false;
    fake.scriptStart("unavailable");
    const postResolution = await runStartMobileVerification(AUTH, resolves, H, fake);
    fake.reset();
    expect(preAuth).toEqual({ ok: false, code: "rate_limited" });
    expect(postResolution).toEqual({ ok: false, code: "not_proved" });
    expect(preAuth).not.toEqual(postResolution);
  });
});
describe("AN UNAUTHORIZED FLOW TOUCHES NOTHING", () => {
  it("never calls the provider, on either operation", async () => {
    const start = vi.spyOn(fake, "start");
    const check = vi.spyOn(fake, "check");
    await runStartMobileVerification(AUTH, resolvesNothing, H, fake);
    await runCheckMobileVerification(AUTH, FAKE_VERIFICATION_CODE, resolvesNothing, H, fake);
    expect(start, "an unauthorized start reached the provider").not.toHaveBeenCalled();
    expect(check, "an unauthorized check reached the provider").not.toHaveBeenCalled();
    start.mockRestore();
    check.mockRestore();
  });
  it("never calls mark_waitlist_mobile_verified", async () => {
    await runStartMobileVerification(AUTH, resolvesNothing, H, fake);
    await runCheckMobileVerification(AUTH, FAKE_VERIFICATION_CODE, resolvesNothing, H, fake);
    expect(rpc.calls, "an unauthorized flow reached the promotion command").toEqual([]);
  });
  it("never exposes the capability, the phone, the entry id or the code", async () => {
    const secrets = {
      capability: AUTH.capability,
      phone: STORED,
      entryId: CONTEXT.entryId,
      studioId: CONTEXT.studioId,
      code: "424242",
    };
    const outcomes = JSON.stringify([
      await runStartMobileVerification(AUTH, resolvesNothing, H, fake),
      await runCheckMobileVerification(AUTH, secrets.code, resolvesNothing, H, fake),
    ]);
    for (const [name, value] of Object.entries(secrets)) {
      expect(outcomes, `an unauthorized refusal carried the ${name}`).not.toContain(value);
    }
    expect(outcomes).toContain("not_proved");
  });
  it("an unauthorized attempt is indistinguishable from an authorized refusal in TIMING of side effects", async () => {
    const spy = vi.spyOn(fake, "check");
    await runCheckMobileVerification(AUTH, FAKE_VERIFICATION_CODE, resolvesNothing, H, fake);
    const unauthorizedRpc = [...rpc.calls];
    const unauthorizedProviderCalls = spy.mock.calls.length;
    rpc.calls = [];
    spy.mockClear();
    await runStartMobileVerification(AUTH, resolves, H, fake);
    await runCheckMobileVerification(AUTH, "999999", resolves, H, fake);
    expect(rpc.calls, "a rejected check wrote something").toEqual([]);
    expect(unauthorizedRpc).toEqual([]);
    expect(unauthorizedProviderCalls).toBe(0);
    spy.mockRestore();
  });
});
describe("the D1 seam", () => {
  it("there is NO default resolver: a caller must name its authorization", () => {
    const start = String(runStartMobileVerification);
    expect(start).not.toMatch(/resolve\s*=/);
    expect(start).not.toMatch(/resolve\s*\?\?/);
  });
  it("a resolver that DECLINES yields not_proved, on both operations", async () => {
    const out = await runStartMobileVerification(AUTH, resolvesNothing, H, fake);
    expect(out).toEqual({ ok: false, code: "not_proved" });
    const checked = await runCheckMobileVerification(AUTH, "123456", resolvesNothing, H, fake);
    expect(checked).toEqual({ ok: false, code: "not_proved" });
  });
});
describe("STAGE 1: an exhausted IP is indistinguishable, valid capability or not", () => {
  it("exhausted IP + INVALID capability -> rate_limited", async () => {
    gates.denyIp = true;
    expect(await runStartMobileVerification(AUTH, resolvesNothing, H, fake)).toEqual({
      ok: false,
      code: "rate_limited",
    });
    expect(await runCheckMobileVerification(AUTH, "123456", resolvesNothing, H, fake)).toEqual({
      ok: false,
      code: "rate_limited",
    });
  });
  it("exhausted IP + VALID capability -> IDENTICAL rate_limited", async () => {
    gates.denyIp = true;
    const invalidStart = await runStartMobileVerification(AUTH, resolvesNothing, H, fake);
    const validStart = await runStartMobileVerification(AUTH, resolves, H, fake);
    const invalidCheck = await runCheckMobileVerification(AUTH, "1", resolvesNothing, H, fake);
    const validCheck = await runCheckMobileVerification(AUTH, "1", resolves, H, fake);
    expect(validStart).toEqual(invalidStart);
    expect(validCheck).toEqual(invalidCheck);
    expect(validStart).toEqual({ ok: false, code: "rate_limited" });
  });
  it("a stage-1 denial does NOT call the resolver", async () => {
    gates.denyIp = true;
    let resolverCalls = 0;
    const counting: VerificationContextResolver = async () => {
      resolverCalls += 1;
      return CONTEXT;
    };
    await runStartMobileVerification(AUTH, counting, H, fake);
    await runCheckMobileVerification(AUTH, "123456", counting, H, fake);
    expect(resolverCalls, "the resolver ran behind an exhausted IP gate").toBe(0);
  });
  it("a stage-1 denial does NOT call the provider", async () => {
    gates.denyIp = true;
    const start = vi.spyOn(fake, "start");
    const check = vi.spyOn(fake, "check");
    await runStartMobileVerification(AUTH, resolves, H, fake);
    await runCheckMobileVerification(AUTH, FAKE_VERIFICATION_CODE, resolves, H, fake);
    expect(start).not.toHaveBeenCalled();
    expect(check).not.toHaveBeenCalled();
    start.mockRestore();
    check.mockRestore();
  });
  it("a stage-1 denial does NOT call the promotion RPC", async () => {
    gates.denyIp = true;
    await runStartMobileVerification(AUTH, resolves, H, fake);
    await runCheckMobileVerification(AUTH, FAKE_VERIFICATION_CODE, resolves, H, fake);
    expect(rpc.calls).toEqual([]);
  });
  it("a stage-1 denial spends no entry budget", async () => {
    gates.denyIp = true;
    await runStartMobileVerification(AUTH, resolves, H, fake);
    expect(gates.entryCalls).toEqual([]);
  });
});
describe("UNDER BUDGET the refusals stay collapsed", () => {
  it("invalid capability -> not_proved; valid provider refusal -> the same", async () => {
    const unauthorized = await runStartMobileVerification(AUTH, resolvesNothing, H, fake);
    fake.scriptStart("refused");
    const refused = await runStartMobileVerification(AUTH, resolves, H, fake);
    fake.reset();
    expect(unauthorized).toEqual(refused);
    expect(unauthorized).toEqual({ ok: false, code: "not_proved" });
  });
  it("a resolved context still receives per-entry limiting, and it can deny", async () => {
    gates.denyEntry = true;
    expect(await runStartMobileVerification(AUTH, resolves, H, fake)).toEqual({
      ok: false,
      code: "not_proved",
    });
    expect(gates.entryCalls).toHaveLength(1);
    expect(gates.entryCalls[0].operation).toBe("start");
    expect(gates.entryCalls[0].args).toEqual({
      studioId: CONTEXT.studioId,
      entryId: CONTEXT.entryId,
    });
    expect(
      gates.entryCalls[0].args.studioId,
      "the entry gate was keyed on the caller-supplied studio",
    ).not.toBe(CLAIMED_STUDIO_ID);
  });
  it("CHECK's entry gate is keyed on the RESOLVED studio too", async () => {
    gates.denyEntry = true;
    expect(
      await runCheckMobileVerification(AUTH, FAKE_VERIFICATION_CODE, resolves, H, fake),
    ).toEqual({ ok: false, code: "not_proved" });
    expect(gates.entryCalls).toHaveLength(1);
    expect(gates.entryCalls[0].operation).toBe("check");
    expect(gates.entryCalls[0].args).toEqual({
      studioId: CONTEXT.studioId,
      entryId: CONTEXT.entryId,
    });
    expect(
      gates.entryCalls[0].args.studioId,
      "the check entry gate was keyed on the caller-supplied studio",
    ).not.toBe(CLAIMED_STUDIO_ID);
  });
  it("one request spends each budget ONCE", async () => {
    await runStartMobileVerification(AUTH, resolves, H, fake);
    expect(gates.ipCalls, "the IP budget was charged more than once").toHaveLength(1);
    expect(gates.entryCalls, "the entry budget was charged more than once").toHaveLength(1);
  });
});
describe("STAGE 1 IS KEYED ON NOTHING THE CALLER CONTROLS", () => {
  it("the gate receives headers and nothing else", async () => {
    await runStartMobileVerification(AUTH, resolves, H, fake);
    expect(gates.ipCalls).toHaveLength(1);
    expect(Object.keys(gates.ipCalls[0].args)).toEqual(["headers"]);
    for (const forbidden of ["studioId", "entryId", "capability", "code", "phone"]) {
      expect(
        gates.ipCalls[0].args,
        `stage 1 received ${forbidden}, which a caller controls`,
      ).not.toHaveProperty(forbidden);
    }
  });
  it("a caller-varied studioId cannot produce a different stage-1 call", async () => {
    await runStartMobileVerification({ ...AUTH, studioId: "studio-a" }, resolves, H, fake);
    await runStartMobileVerification({ ...AUTH, studioId: "studio-b" }, resolves, H, fake);
    await runStartMobileVerification({ ...AUTH, capability: "b".repeat(64) }, resolves, H, fake);
    expect(gates.ipCalls).toHaveLength(3);
    const [a, b, c] = gates.ipCalls;
    expect(b).toEqual(a);
    expect(c).toEqual(a);
  });
  it("start and check spend SEPARATE budgets", async () => {
    await runStartMobileVerification(AUTH, resolves, H, fake);
    await runCheckMobileVerification(AUTH, FAKE_VERIFICATION_CODE, resolves, H, fake);
    expect(gates.ipCalls.map((c) => c.operation)).toEqual(["start", "check"]);
    expect(gates.entryCalls.map((c) => c.operation)).toEqual(["start", "check"]);
  });
});
describe("an exhausted ENTRY bucket is indistinguishable from an unresolved capability", () => {
  it("START: exhausted entry == unresolved, exact deep equality", async () => {
    gates.denyEntry = true;
    const validExhausted = await runStartMobileVerification(AUTH, resolves, H, fake);
    const unresolved = await runStartMobileVerification(AUTH, resolvesNothing, H, fake);
    expect(validExhausted).toEqual(unresolved);
    expect(validExhausted).toEqual({ ok: false, code: "not_proved" });
    expect((validExhausted as { code: string }).code).toBe((unresolved as { code: string }).code);
    expect(gates.ipCalls).toHaveLength(2);
    expect(gates.denyIp).toBe(false);
  });
  it("CHECK: exhausted entry == unresolved, exact deep equality", async () => {
    gates.denyEntry = true;
    const validExhausted = await runCheckMobileVerification(
      AUTH,
      FAKE_VERIFICATION_CODE,
      resolves,
      H,
      fake,
    );
    const unresolved = await runCheckMobileVerification(
      AUTH,
      FAKE_VERIFICATION_CODE,
      resolvesNothing,
      H,
      fake,
    );
    expect(validExhausted).toEqual(unresolved);
    expect(validExhausted).toEqual({ ok: false, code: "not_proved" });
    expect(gates.denyIp).toBe(false);
  });
  it("an entry denial calls ZERO provider operations", async () => {
    gates.denyEntry = true;
    const start = vi.spyOn(fake, "start");
    const check = vi.spyOn(fake, "check");
    await runStartMobileVerification(AUTH, resolves, H, fake);
    await runCheckMobileVerification(AUTH, FAKE_VERIFICATION_CODE, resolves, H, fake);
    expect(start, "a denied entry still reached the provider").not.toHaveBeenCalled();
    expect(check, "a denied entry still reached the provider").not.toHaveBeenCalled();
    start.mockRestore();
    check.mockRestore();
  });
  it("an entry denial calls ZERO promotion RPCs", async () => {
    gates.denyEntry = true;
    await runStartMobileVerification(AUTH, resolves, H, fake);
    await runCheckMobileVerification(AUTH, FAKE_VERIFICATION_CODE, resolves, H, fake);
    expect(rpc.calls).toEqual([]);
  });
  it("the entry limiter is still CONSULTED, so coarsening did not disable it", () => {
    return (async () => {
      gates.denyEntry = true;
      await runStartMobileVerification(AUTH, resolves, H, fake);
      expect(gates.entryCalls).toHaveLength(1);
      expect(gates.entryCalls[0].args).toEqual({
        studioId: CONTEXT.studioId,
        entryId: CONTEXT.entryId,
      });
      expect(gates.entryCalls[0].args.studioId).not.toBe(CLAIMED_STUDIO_ID);
    })();
  });
  it("rate_limited is STILL reachable, and only from the pre-auth IP gate", async () => {
    gates.denyIp = true;
    const invalid = await runStartMobileVerification(AUTH, resolvesNothing, H, fake);
    const valid = await runStartMobileVerification(AUTH, resolves, H, fake);
    const invalidCheck = await runCheckMobileVerification(AUTH, "1", resolvesNothing, H, fake);
    const validCheck = await runCheckMobileVerification(AUTH, "1", resolves, H, fake);
    for (const o of [invalid, valid, invalidCheck, validCheck]) {
      expect(o).toEqual({ ok: false, code: "rate_limited" });
    }
    expect(valid).toEqual(invalid);
    expect(validCheck).toEqual(invalidCheck);
  });
  it("the two gates report DIFFERENT things, which is the whole design", async () => {
    gates.denyIp = true;
    const ipDenied = await runStartMobileVerification(AUTH, resolves, H, fake);
    gates.denyIp = false;
    gates.denyEntry = true;
    const entryDenied = await runStartMobileVerification(AUTH, resolves, H, fake);
    expect(ipDenied).toEqual({ ok: false, code: "rate_limited" });
    expect(entryDenied).toEqual({ ok: false, code: "not_proved" });
    expect(ipDenied).not.toEqual(entryDenied);
  });
});
const throwingProvider = {
  async start() {
    throw new Error("network down");
  },
  async check() {
    throw new Error("network down");
  },
};
const COARSE = { ok: false, code: "not_proved" } as const;
describe("EVERY post-resolution negative is one value — START", () => {
  it("all seven paths deep-equal the unresolved refusal", async () => {
    const unresolved = await runStartMobileVerification(AUTH, resolvesNothing, H, fake);
    const cases: [string, () => Promise<unknown>][] = [
      ["per-entry exhausted", async () => {
        gates.denyEntry = true;
        const r = await runStartMobileVerification(AUTH, resolves, H, fake);
        gates.denyEntry = false;
        return r;
      }],
      ["no usable destination", () =>
        runStartMobileVerification(AUTH, async () => ({ ...CONTEXT, storedPhone: null }), H, fake)],
      ["provider refused", async () => {
        fake.scriptStart("refused");
        const r = await runStartMobileVerification(AUTH, resolves, H, fake);
        fake.reset();
        return r;
      }],
      ["provider rate_limited", async () => {
        fake.scriptStart("rate_limited");
        const r = await runStartMobileVerification(AUTH, resolves, H, fake);
        fake.reset();
        return r;
      }],
      ["provider unavailable", async () => {
        fake.scriptStart("unavailable");
        const r = await runStartMobileVerification(AUTH, resolves, H, fake);
        fake.reset();
        return r;
      }],
      ["provider throws", () =>
        runStartMobileVerification(AUTH, resolves, H, throwingProvider)],
    ];
    for (const [name, run] of cases) {
      const got = await run();
      expect(got, `${name} is distinguishable from an unresolved capability`).toEqual(unresolved);
      expect(got, `${name} is not the coarse refusal`).toEqual(COARSE);
    }
    expect(gates.denyIp).toBe(false);
  });
  it("a successful start is still a success", async () => {
    expect(await runStartMobileVerification(AUTH, resolves, H, fake)).toEqual({ ok: true });
  });
});
describe("EVERY post-resolution negative is one value — CHECK", () => {
  it("all seven paths deep-equal the unresolved refusal", async () => {
    const unresolved = await runCheckMobileVerification(AUTH, "1", resolvesNothing, H, fake);
    const cases: [string, () => Promise<unknown>][] = [
      ["per-entry exhausted", async () => {
        gates.denyEntry = true;
        const r = await runCheckMobileVerification(AUTH, "1", resolves, H, fake);
        gates.denyEntry = false;
        return r;
      }],
      ["no usable destination", () =>
        runCheckMobileVerification(AUTH, "1", async () => ({ ...CONTEXT, storedPhone: null }), H, fake)],
      ["provider rejected (wrong code)", async () => {
        await runStartMobileVerification(AUTH, resolves, H, fake);
        return runCheckMobileVerification(AUTH, "999999", resolves, H, fake);
      }],
      ["provider rate_limited", async () => {
        fake.scriptCheck("rate_limited");
        const r = await runCheckMobileVerification(AUTH, "1", resolves, H, fake);
        fake.reset();
        return r;
      }],
      ["provider unavailable", async () => {
        fake.scriptCheck("unavailable");
        const r = await runCheckMobileVerification(AUTH, "1", resolves, H, fake);
        fake.reset();
        return r;
      }],
      ["provider throws", () =>
        runCheckMobileVerification(AUTH, "1", resolves, H, throwingProvider)],
      ["PROMOTION refused after a valid proof", async () => {
        rpc.reply = "phone_mismatch";
        await runStartMobileVerification(AUTH, resolves, H, fake);
        const r = await runCheckMobileVerification(AUTH, FAKE_VERIFICATION_CODE, resolves, H, fake);
        rpc.reply = "verified";
        return r;
      }],
    ];
    for (const [name, run] of cases) {
      const got = await run();
      expect(got, `${name} is distinguishable from an unresolved capability`).toEqual(unresolved);
      expect(got, `${name} is not the coarse refusal`).toEqual(COARSE);
    }
    expect(gates.denyIp).toBe(false);
  });
  it("an approved check is still a success, and still promotes exactly once", async () => {
    await runStartMobileVerification(AUTH, resolves, H, fake);
    expect(
      await runCheckMobileVerification(AUTH, FAKE_VERIFICATION_CODE, resolves, H, fake),
    ).toEqual({ ok: true });
    expect(rpc.calls).toHaveLength(1);
    expect(rpc.calls[0].fn).toBe("mark_waitlist_mobile_verified");
  });
  it("the promotion RPC happens ONLY on provider approval", async () => {
    for (const script of ["rejected", "rate_limited", "unavailable"] as const) {
      rpc.calls = [];
      fake.scriptCheck(script);
      await runCheckMobileVerification(AUTH, "1", resolves, H, fake);
      fake.reset();
      expect(rpc.calls, `${script} reached the promotion command`).toEqual([]);
    }
    rpc.calls = [];
    await runCheckMobileVerification(AUTH, "1", resolvesNothing, H, fake);
    expect(rpc.calls).toEqual([]);
    gates.denyEntry = true;
    await runCheckMobileVerification(AUTH, "1", resolves, H, fake);
    expect(rpc.calls).toEqual([]);
  });
});
