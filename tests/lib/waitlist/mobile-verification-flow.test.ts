import { beforeEach, describe, expect, it, vi } from "vitest";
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
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    rpc: async (fn: string, args: Record<string, unknown>) => {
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
const STORED = "+15555550123";
const CONTEXT: ResolvedVerificationContext = {
  entryId: "11111111-1111-4111-8111-111111111111",
  studioId: "22222222-2222-4222-8222-222222222222",
  storedPhone: STORED,
};
const resolves: VerificationContextResolver = async () => CONTEXT;
const resolvesNothing: VerificationContextResolver = async () => null;
const noPhone: VerificationContextResolver = async () => ({ ...CONTEXT, storedPhone: null });
const CLAIMED_STUDIO_ID = "33333333-3333-4333-8333-333333333333";
const AUTH = { capability: "a".repeat(64), studioId: CLAIMED_STUDIO_ID };
const H = new Headers();
const COARSE = { ok: false, code: "not_proved" } as const;
const start = (resolver: VerificationContextResolver = resolves) =>
  runStartMobileVerification(AUTH, resolver, H, fake);
const check = (code: string, resolver: VerificationContextResolver = resolves) =>
  runCheckMobileVerification(AUTH, code, resolver, H, fake);
const throwingProvider = {
  async start() {
    throw new Error("network down");
  },
  async check() {
    throw new Error("network down");
  },
};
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
  it("THE FLOW ACCEPTS NO PHONE NUMBER, at any layer", () => {
    expect(runStartMobileVerification.length).toBe(4);
    expect(runCheckMobileVerification.length).toBe(5);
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
  it("there is NO default resolver: a caller must name its authorization", () => {
    const source = String(runStartMobileVerification);
    expect(source).not.toMatch(/resolve\s*=/);
    expect(source).not.toMatch(/resolve\s*\?\?/);
  });
});
describe("the happy path still runs through the state machine", () => {
  it("start reaches the provider with the ROW's destination", async () => {
    const spy = vi.spyOn(fake, "start");
    expect(await start()).toEqual({ ok: true });
    expect(spy).toHaveBeenCalledWith({ e164: STORED });
  });
  it("an approved check promotes, and passes the phone AS STORED", async () => {
    await start();
    expect(await check(FAKE_VERIFICATION_CODE)).toEqual({ ok: true });
    expect(rpc.calls).toEqual([
      {
        fn: "mark_waitlist_mobile_verified",
        args: { p_entry_id: CONTEXT.entryId, p_expected_phone: STORED },
      },
    ]);
  });
  it("a WRONG code refuses and writes nothing", async () => {
    await start();
    expect(await check("999999")).toEqual(COARSE);
    expect(rpc.calls).toEqual([]);
  });
  it("a check BEFORE a start refuses and writes nothing", async () => {
    expect((await check(FAKE_VERIFICATION_CODE)).ok).toBe(false);
    expect(rpc.calls).toEqual([]);
  });
  it("an entry with no stored mobile refuses before any provider call", async () => {
    const spy = vi.spyOn(fake, "start");
    expect(await start(noPhone)).toEqual(COARSE);
    expect(spy).not.toHaveBeenCalled();
  });
  it("the promotion RPC happens ONLY on provider approval", async () => {
    for (const script of ["rejected", "rate_limited", "unavailable"] as const) {
      rpc.calls = [];
      fake.scriptCheck(script);
      await check("1");
      fake.reset();
      expect(rpc.calls, `${script} reached the promotion command`).toEqual([]);
    }
  });
});
describe("MEMBERSHIP-ORACLE RESISTANCE", () => {
  it("every refusal is one of the four coarse codes, and none names a cause", async () => {
    const outcomes = [
      await start(resolvesNothing),
      await start(noPhone),
      await check("999999"),
      await check(""),
    ];
    const allowed = new Set(["no_destination", "not_proved", "rate_limited", "unavailable"]);
    for (const o of outcomes) {
      expect(o.ok).toBe(false);
      if (!o.ok) expect(allowed.has(o.code), `leaked code ${o.code}`).toBe(true);
    }
  });
  it("a refusal never carries the capability, the phone, the entry id or the code", async () => {
    const secrets = {
      capability: AUTH.capability,
      phone: STORED,
      entryId: CONTEXT.entryId,
      studioId: CONTEXT.studioId,
      code: "424242",
      rejectedCode: "999999",
    };
    const outcomes = JSON.stringify([
      await start(resolvesNothing),
      await check(secrets.code, resolvesNothing),
      await check(secrets.rejectedCode),
    ]);
    for (const [name, value] of Object.entries(secrets)) {
      expect(outcomes, `a refusal carried the ${name}`).not.toContain(value);
    }
    expect(outcomes).toContain("not_proved");
  });
  it("START: unauthorized is VALUE-IDENTICAL to a provider refusal", async () => {
    const unauthorized = await start(resolvesNothing);
    fake.scriptStart("refused");
    expect(unauthorized).toEqual(await start());
    expect(unauthorized).toEqual(COARSE);
  });
  it("CHECK: unauthorized is VALUE-IDENTICAL to a rejected code", async () => {
    const unauthorized = await check(FAKE_VERIFICATION_CODE, resolvesNothing);
    await start();
    expect(unauthorized).toEqual(await check("999999"));
    expect(unauthorized).toEqual(COARSE);
  });
  it("NEGATIVE CONTROL: the equality is not vacuous — the PRE-AUTH gate still differs", async () => {
    gates.denyIp = true;
    const preAuth = await start();
    gates.denyIp = false;
    fake.scriptStart("unavailable");
    const postResolution = await start();
    expect(preAuth).toEqual({ ok: false, code: "rate_limited" });
    expect(postResolution).toEqual(COARSE);
    expect(preAuth).not.toEqual(postResolution);
  });
});
describe("A REFUSED FLOW TOUCHES NOTHING", () => {
  it.each<{ name: string; gate: "none" | "ip" | "entry"; resolved: boolean }>([
    { name: "an unauthorized flow", gate: "none", resolved: false },
    { name: "a stage-1 (IP) denial", gate: "ip", resolved: true },
    { name: "an entry denial", gate: "entry", resolved: true },
  ])("$name calls no provider and no promotion RPC", async ({ gate, resolved }) => {
    gates.denyIp = gate === "ip";
    gates.denyEntry = gate === "entry";
    const resolver = vi.fn<VerificationContextResolver>(async () => (resolved ? CONTEXT : null));
    const startSpy = vi.spyOn(fake, "start");
    const checkSpy = vi.spyOn(fake, "check");
    await start(resolver);
    await check(FAKE_VERIFICATION_CODE, resolver);
    expect(startSpy, "a refused start reached the provider").not.toHaveBeenCalled();
    expect(checkSpy, "a refused check reached the provider").not.toHaveBeenCalled();
    expect(rpc.calls, "a refused flow reached the promotion command").toEqual([]);
    if (gate === "ip") {
      expect(resolver, "the resolver ran behind an exhausted IP gate").not.toHaveBeenCalled();
      expect(gates.entryCalls).toEqual([]);
    }
  });
});
describe("STAGE 1: an exhausted IP is indistinguishable, valid capability or not", () => {
  it("rate_limited is STILL reachable, and only from the pre-auth IP gate", async () => {
    gates.denyIp = true;
    const invalid = await start(resolvesNothing);
    const valid = await start();
    const invalidCheck = await check("1", resolvesNothing);
    const validCheck = await check("1");
    for (const o of [invalid, valid, invalidCheck, validCheck]) {
      expect(o).toEqual({ ok: false, code: "rate_limited" });
    }
    expect(valid).toEqual(invalid);
    expect(validCheck).toEqual(invalidCheck);
  });
  it("the two gates report DIFFERENT things, which is the whole design", async () => {
    gates.denyIp = true;
    const ipDenied = await start();
    gates.denyIp = false;
    gates.denyEntry = true;
    const entryDenied = await start();
    expect(ipDenied).toEqual({ ok: false, code: "rate_limited" });
    expect(entryDenied).toEqual(COARSE);
    expect(ipDenied).not.toEqual(entryDenied);
  });
});
describe("the per-entry gate", () => {
  it.each<{ op: "start" | "check" }>([{ op: "start" }, { op: "check" }])(
    "$op: an exhausted entry is keyed on the RESOLVED studio and equals an unresolved refusal",
    async ({ op }) => {
      gates.denyEntry = true;
      const run = (resolver: VerificationContextResolver) =>
        op === "start" ? start(resolver) : check(FAKE_VERIFICATION_CODE, resolver);
      const exhausted = await run(resolves);
      expect(gates.entryCalls).toEqual([
        { operation: op, args: { studioId: CONTEXT.studioId, entryId: CONTEXT.entryId } },
      ]);
      expect(
        gates.entryCalls[0].args.studioId,
        "the entry gate was keyed on the caller-supplied studio",
      ).not.toBe(CLAIMED_STUDIO_ID);
      expect(exhausted).toEqual(await run(resolvesNothing));
      expect(exhausted).toEqual(COARSE);
      expect(gates.ipCalls).toHaveLength(2);
      expect(gates.denyIp).toBe(false);
    },
  );
  it("one request spends each budget ONCE", async () => {
    await start();
    expect(gates.ipCalls, "the IP budget was charged more than once").toHaveLength(1);
    expect(gates.entryCalls, "the entry budget was charged more than once").toHaveLength(1);
  });
});
describe("STAGE 1 IS KEYED ON NOTHING THE CALLER CONTROLS", () => {
  it("the gate receives headers and nothing else", async () => {
    await start();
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
    await start();
    await check(FAKE_VERIFICATION_CODE);
    expect(gates.ipCalls.map((c) => c.operation)).toEqual(["start", "check"]);
    expect(gates.entryCalls.map((c) => c.operation)).toEqual(["start", "check"]);
  });
});
const expectAllCoarse = async (
  unresolved: unknown,
  cases: [string, () => Promise<unknown>][],
) => {
  for (const [name, run] of cases) {
    const got = await run();
    fake.reset();
    gates.denyEntry = false;
    rpc.reply = "verified";
    expect(got, `${name} is distinguishable from an unresolved capability`).toEqual(unresolved);
    expect(got, `${name} is not the coarse refusal`).toEqual(COARSE);
  }
  expect(gates.denyIp).toBe(false);
};
describe("EVERY post-resolution negative is one value", () => {
  it("START: every path deep-equals the unresolved refusal", async () => {
    await expectAllCoarse(await start(resolvesNothing), [
      ["per-entry exhausted", () => {
        gates.denyEntry = true;
        return start();
      }],
      ["no usable destination", () => start(noPhone)],
      ["provider refused", () => {
        fake.scriptStart("refused");
        return start();
      }],
      ["provider rate_limited", () => {
        fake.scriptStart("rate_limited");
        return start();
      }],
      ["provider unavailable", () => {
        fake.scriptStart("unavailable");
        return start();
      }],
      ["provider throws", () => runStartMobileVerification(AUTH, resolves, H, throwingProvider)],
    ]);
  });
  it("CHECK: every path deep-equals the unresolved refusal", async () => {
    await expectAllCoarse(await check("1", resolvesNothing), [
      ["per-entry exhausted", () => {
        gates.denyEntry = true;
        return check("1");
      }],
      ["no usable destination", () => check("1", noPhone)],
      ["provider rejected (wrong code)", async () => {
        await start();
        return check("999999");
      }],
      ["provider rate_limited", () => {
        fake.scriptCheck("rate_limited");
        return check("1");
      }],
      ["provider unavailable", () => {
        fake.scriptCheck("unavailable");
        return check("1");
      }],
      ["provider throws", () =>
        runCheckMobileVerification(AUTH, "1", resolves, H, throwingProvider)],
      ["PROMOTION refused after a valid proof", async () => {
        rpc.reply = "phone_mismatch";
        await start();
        return check(FAKE_VERIFICATION_CODE);
      }],
    ]);
  });
});
