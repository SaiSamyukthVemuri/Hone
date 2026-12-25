import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

// ===========================================================================
// The browser lane's server environment: what is armed unconditionally, and
// what must stay behind a switch.
//
// WHY THIS FILE EXISTS. `webServer.env` REPLACES `process.env` for the Next
// server a browser run drives, so `E2E_WEB_SERVER_ENV` is the only place a
// server-visible variable can come from. Some entries there are armed for
// every run on purpose — the fake Resend transport, the route-fault marker —
// each with a module-level guard that refuses to exist in a deployed runtime.
// Others must be forwarded ONLY when the outer process asks, because arming
// them for the whole lane would destroy the regression value of the ordinary
// run.
//
// `HONE_SYNTHETIC_MACHINE_PROFILE` is firmly in the second group. Every real
// machine model is evidence-gated and blocked, so the ordinary extended run is
// itself the proof that no real model is ever offered. Arming the synthetic
// profile lane-wide would delete that proof. This file is the guard that keeps
// the spread conditional, asserted on the actual exported object.
// ===========================================================================

const LOCAL_ENV_PATH = path.resolve(__dirname, "../../e2e/helpers/local-env.ts");
const SRC = readFileSync(LOCAL_ENV_PATH, "utf8");

/** Comment-stripped, because the prose here legitimately discusses the flag. */
const CODE = SRC.split("\n")
  .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
  .join("\n");

// local-env.ts runs `refuseHostedOverrides()` AT MODULE SCOPE and throws if any
// of these point off the local stack. That guard is the e2e lane's safety model
// and must not be weakened — but it means merely IMPORTING the module depends on
// the ambient environment, and CI's validate lane carries a hosted
// NEXT_PUBLIC_SUPABASE_URL. A first version of this file imported under the
// inherited environment: 13/13 locally, 9 failures in CI on
// "e2e refuses to run: NEXT_PUBLIC_SUPABASE_URL points away from the local
// Supabase stack".
//
// So every load below pins the whole guarded set to local values first. The
// test then measures its OWN inputs rather than whatever the runner happens to
// export, which is what makes the result mean the same thing everywhere.
/** The URL names refuseHostedOverrides iterates by string, invisible to a regex. */
const GUARD_NAMES = [
  "NEXT_PUBLIC_SUPABASE_URL",
  "SUPABASE_DB_URL",
  "HONE_LOCAL_DB_URL",
  "E2E_SUPABASE_URL",
] as const;

const LOCAL_GUARD_ENV: Record<string, string> = {
  NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321",
  SUPABASE_DB_URL: "postgresql://postgres:postgres@127.0.0.1:54322/postgres",
  HONE_LOCAL_DB_URL: "postgresql://postgres:postgres@127.0.0.1:54322/postgres",
  E2E_SUPABASE_URL: "http://127.0.0.1:54321",
  STRIPE_SECRET_KEY: "",
  STRIPE_ALLOW_LIVE_MODE: "",
  HONE_E2E_PAID_SIGNUP_STRIPE_TEST: "",
};

/** Load a fresh copy of the module under a given environment. */
async function envUnder(
  vars: Record<string, string | undefined>,
): Promise<Record<string, string>> {
  vi.resetModules();
  for (const [k, v] of Object.entries(LOCAL_GUARD_ENV)) vi.stubEnv(k, v);
  for (const [k, v] of Object.entries(vars)) {
    if (v === undefined) vi.stubEnv(k, "");
    else vi.stubEnv(k, v);
  }
  // `vi.stubEnv(k, "")` leaves an empty string rather than deleting, which is
  // still falsy for an `=== "1"` test, so it models "not set" correctly here.
  const mod = await import("@/e2e/helpers/local-env");
  return mod.E2E_WEB_SERVER_ENV;
}

beforeEach(() => {
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("the synthetic machine profile is forwarded only on request", () => {
  it("is ABSENT from the server env when the outer process does not ask", async () => {
    const env = await envUnder({ HONE_SYNTHETIC_MACHINE_PROFILE: undefined });
    expect(
      "HONE_SYNTHETIC_MACHINE_PROFILE" in env,
      "the ordinary browser run must stay gate-closed",
    ).toBe(false);
  });

  it("is PRESENT when the outer process sets exactly '1'", async () => {
    const env = await envUnder({ HONE_SYNTHETIC_MACHINE_PROFILE: "1" });
    expect(env.HONE_SYNTHETIC_MACHINE_PROFILE).toBe("1");
  });

  it.each(["0", "true", "yes", " 1", "1 ", "01"])(
    "stays absent for a near-miss value: %s",
    async (value) => {
      // The server-side gate requires exactly "1". If this forward were looser
      // than the gate, a run could believe it was gate-open and silently not
      // be — the confusing failure this pins shut.
      const env = await envUnder({ HONE_SYNTHETIC_MACHINE_PROFILE: value });
      expect("HONE_SYNTHETIC_MACHINE_PROFILE" in env).toBe(false);
    },
  );

  it("forwards NOTHING else when asked for the synthetic profile", async () => {
    // A conditional spread that accidentally carried a sibling would arm two
    // things from one switch.
    const off = await envUnder({ HONE_SYNTHETIC_MACHINE_PROFILE: undefined });
    const on = await envUnder({ HONE_SYNTHETIC_MACHINE_PROFILE: "1" });
    const added = Object.keys(on).filter((k) => !(k in off));
    expect(added).toEqual(["HONE_SYNTHETIC_MACHINE_PROFILE"]);
  });
});

describe("paid signup checkout is armed only for the Stripe test-mode run (HON-70)", () => {
  const BILLING = {
    HONE_BILLING_STRIPE_SECRET_KEY: "sk_test_example",
    HONE_BILLING_ACCOUNT_ID: "acct_example",
    HONE_STRIPE_PRICE_SOLO: "price_solo",
    HONE_STRIPE_PRICE_STUDIO: "price_studio",
    HONE_E2E_BILLING_WEBHOOK_SECRET: "whsec_run",
  };
  const ARMED = [
    "HONE_BILLING_ACCOUNT_ID",
    "HONE_BILLING_STRIPE_SECRET_KEY",
    "HONE_BILLING_WEBHOOK_SECRET",
    "HONE_SELF_SERVE_CHECKOUT_ENABLED",
    "HONE_STRIPE_PRICE_SOLO",
    "HONE_STRIPE_PRICE_STUDIO",
  ];

  it("forwards nothing, and self-serve stays off, when the run is not armed, even with billing values in the outer env", async () => {
    const env = await envUnder({ ...BILLING, HONE_E2E_PAID_SIGNUP_STRIPE_TEST: undefined });
    expect(ARMED.filter((name) => name in env)).toEqual([]);
  });

  it("forwards exactly the billing set, with checkout on and this run's webhook secret, when armed with '1'", async () => {
    const off = await envUnder({ ...BILLING, HONE_E2E_PAID_SIGNUP_STRIPE_TEST: undefined });
    const on = await envUnder({ ...BILLING, HONE_E2E_PAID_SIGNUP_STRIPE_TEST: "1" });
    expect(Object.keys(on).filter((k) => !(k in off)).sort()).toEqual(ARMED);
    expect(on.HONE_SELF_SERVE_CHECKOUT_ENABLED).toBe("true");
    expect(on.HONE_BILLING_WEBHOOK_SECRET).toBe("whsec_run");
  });

  it.each(["sk_live_example", "rk_test_example", ""])("refuses to load when armed with billing key %j", async (key) => {
    await expect(
      envUnder({ ...BILLING, HONE_BILLING_STRIPE_SECRET_KEY: key, HONE_E2E_PAID_SIGNUP_STRIPE_TEST: "1" }),
    ).rejects.toThrow(/e2e refuses to run: the paid signup run needs a Stripe test key/);
  });
});

describe("the module-scope guard still refuses a hostile environment", () => {
  // Found by this file failing in CI and not locally. The guard is why the
  // loads above pin a local environment, so it is worth proving it still bites
  // rather than only working around it: if it ever stopped throwing, the
  // workaround above would hide that from every test in this file.
  it.each([
    ["NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co"],
    ["SUPABASE_DB_URL", "postgresql://u:p@db.example.supabase.co:5432/postgres"],
    ["HONE_LOCAL_DB_URL", "postgresql://u:p@something.pooler.example:5432/postgres"],
    ["E2E_SUPABASE_URL", "https://example.supabase.co"],
  ])("refuses to load when %s points off the local stack", async (name, value) => {
    vi.resetModules();
    for (const [k, v] of Object.entries(LOCAL_GUARD_ENV)) vi.stubEnv(k, v);
    vi.stubEnv(name, value);
    await expect(import("@/e2e/helpers/local-env")).rejects.toThrow(
      /e2e refuses to run/,
    );
  });

  it("refuses a live Stripe key", async () => {
    vi.resetModules();
    for (const [k, v] of Object.entries(LOCAL_GUARD_ENV)) vi.stubEnv(k, v);
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_live_notarealkey");
    await expect(import("@/e2e/helpers/local-env")).rejects.toThrow(
      /live Stripe key/,
    );
  });

  it("refuses STRIPE_ALLOW_LIVE_MODE=true", async () => {
    // Codex found this gap at 9c6fbbe5 and it was real: the priming above
    // CLEARS this variable before every import, so without this case a
    // regression that stopped the guard rejecting it would leave every test in
    // the file green. That is precisely the blindfold the other cases exist to
    // prevent, and I had claimed coverage I did not have.
    vi.resetModules();
    for (const [k, v] of Object.entries(LOCAL_GUARD_ENV)) vi.stubEnv(k, v);
    vi.stubEnv("STRIPE_ALLOW_LIVE_MODE", "true");
    await expect(import("@/e2e/helpers/local-env")).rejects.toThrow(
      /STRIPE_ALLOW_LIVE_MODE/,
    );
  });

  it("covers every condition refuseHostedOverrides actually guards", () => {
    // A census rather than a list maintained by memory: every `process.env.X`
    // the guard reads must appear in a refusal case above. This is what would
    // have caught the STRIPE_ALLOW_LIVE_MODE omission without Codex.
    const guard = /function refuseHostedOverrides\([\s\S]*?\n}/.exec(SRC);
    expect(guard, "refuseHostedOverrides must exist to be censused").not.toBeNull();
    const guarded = new Set<string>(
      [...guard![0].matchAll(/process\.env\.([A-Z_]+)/g)].map((m) => m[1]!),
    );
    for (const name of GUARD_NAMES) guarded.add(name);
    const covered = new Set([
      "NEXT_PUBLIC_SUPABASE_URL",
      "SUPABASE_DB_URL",
      "HONE_LOCAL_DB_URL",
      "E2E_SUPABASE_URL",
      "STRIPE_SECRET_KEY",
      "STRIPE_ALLOW_LIVE_MODE",
    ]);
    const uncovered = [...guarded].filter((n) => !covered.has(n)).sort();
    expect(
      uncovered,
      "this guard condition has no refusal test, so the local priming blinds it",
    ).toEqual([]);
  });
});

describe("the forwarded flag actually OPENS the gate in the e2e server", () => {
  // THE TEST THAT WAS MISSING, and whose absence let a dead gate report green.
  //
  // Forwarding the flag and the server honouring it are two different claims.
  // Everything above proves only the first. The gate is read in the Next server
  // process, where `next start` sets NODE_ENV=production
  // (node_modules/next/dist/bin/next: `NODE_ENV || defaultEnv`), and the old
  // gate refused that value before reading the flag at all — so the browser
  // spec's gate-open half could never execute, and silently proved nothing.
  //
  // This composes the REAL exported env with next's real NODE_ENV behaviour and
  // asks the REAL gate. It is the join that neither side's own tests could see.
  async function gateUnderServerEnv(outerFlag: string | undefined) {
    vi.resetModules();
    for (const [k, v] of Object.entries(LOCAL_GUARD_ENV)) vi.stubEnv(k, v);
    vi.stubEnv("HONE_SYNTHETIC_MACHINE_PROFILE", outerFlag ?? "");
    const { E2E_WEB_SERVER_ENV } = await import("@/e2e/helpers/local-env");
    const { syntheticProfileEnabled } = await import(
      "@/lib/machines/synthetic-profile"
    );
    // What the server process actually sees: webServer.env, plus the NODE_ENV
    // next assigns itself for `start`.
    return syntheticProfileEnabled({
      ...E2E_WEB_SERVER_ENV,
      NODE_ENV: "production",
    } as unknown as NodeJS.ProcessEnv);
  }

  it("OPENS when the outer process asks, despite next forcing NODE_ENV=production", async () => {
    expect(await gateUnderServerEnv("1")).toBe(true);
  });

  it("stays CLOSED in an ordinary run, which is the regression proof", async () => {
    expect(await gateUnderServerEnv(undefined)).toBe(false);
  });

  it("stays CLOSED for a near-miss flag value", async () => {
    expect(await gateUnderServerEnv("true")).toBe(false);
  });

  it("the e2e server env points at a LOCAL stack, which the gate requires", async () => {
    // The gate's second lock. If this lane ever pointed at a hosted Supabase
    // the gate would close and the half above would silently stop running, so
    // pin the reason rather than leave it implicit.
    vi.resetModules();
    for (const [k, v] of Object.entries(LOCAL_GUARD_ENV)) vi.stubEnv(k, v);
    const { E2E_WEB_SERVER_ENV } = await import("@/e2e/helpers/local-env");
    expect(E2E_WEB_SERVER_ENV.NEXT_PUBLIC_SUPABASE_URL).toMatch(
      /127\.0\.0\.1|localhost/,
    );
  });
});

describe("the US toll-free studio is its own studio, with its number setup open", () => {
  async function lane() {
    vi.resetModules();
    for (const [k, v] of Object.entries(LOCAL_GUARD_ENV)) vi.stubEnv(k, v);
    return import("@/e2e/helpers/local-env");
  }

  it("shares its id with no studio another texting spec seeds", async () => {
    // Specs share one database: a reused id opened the US journey on the Canadian studio twilio-egress-fake.spec.ts had seeded.
    const { E2E_SMS_STUDIO_IDS, E2E_US_TOLL_FREE_STUDIO_ID } = await lane();
    const ids = [...E2E_SMS_STUDIO_IDS, E2E_US_TOLL_FREE_STUDIO_ID];
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("of the studios from before, only that one may set up a number, on the fake provider, with the approval form open", async () => {
    const { E2E_SMS_STUDIO_IDS, E2E_US_TOLL_FREE_STUDIO_ID, E2E_WEB_SERVER_ENV } = await lane();
    vi.stubEnv("HONE_SMS_CANADIAN_OWN_NUMBERS", "");
    vi.stubEnv("VERCEL_ENV", "");
    for (const [k, v] of Object.entries(E2E_WEB_SERVER_ENV)) if (/^(HONE_SMS_|TWILIO_)/.test(k)) vi.stubEnv(k, v);
    vi.doUnmock("@/lib/sms/studio-allowlist");
    const { ownNumberSetupOpen, tollFreeFormOpen } = await import("@/lib/sms/setup-availability");
    const { pickerProviderKind } = await import("@/lib/sms/sender-picker");
    expect(pickerProviderKind(process.env, "us")).toBe("fake");
    const before = (studioId: string) => ({ studioId, studioCreatedAt: "2026-12-22T23:59:59.999Z" });
    expect(ownNumberSetupOpen(before(E2E_US_TOLL_FREE_STUDIO_ID), "toll_free", "us")).toBe(true);
    expect(tollFreeFormOpen()).toBe(true);
    for (const id of E2E_SMS_STUDIO_IDS) expect(ownNumberSetupOpen(before(id), "toll_free", "us"), id).toBe(false);
  });
});

describe("the source keeps the precedent and the unconditional markers", () => {
  it("matches the precedent it was modelled on", () => {
    // HONE_PERF_TIMING is the established pattern for exactly this problem and
    // must keep its own conditional shape; if it is ever made unconditional,
    // the reasoning this file cites has moved and should be re-read.
    expect(CODE).toMatch(
      /\.\.\.\(process\.env\.HONE_PERF_TIMING === "1" \? \{ HONE_PERF_TIMING: "1" \} : \{\}\),/,
    );
  });

  it("keeps the deliberately unconditional markers unconditional", () => {
    // The two entries that ARE armed for every run, each with a module-level
    // guard that refuses a deployed runtime. Listed so that "make it
    // conditional" and "make it unconditional" are both visible decisions
    // rather than silent drift in either direction.
    expect(CODE).toMatch(/^\s*HONE_E2E_FAKE_RESEND: "1",$/m);
    expect(CODE).toMatch(/^\s*HONE_E2E_ROUTE_FAULT: "1",$/m);
  });
});
