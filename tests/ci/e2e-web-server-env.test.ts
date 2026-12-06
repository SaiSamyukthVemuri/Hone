import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const LOCAL_ENV_PATH = path.resolve(__dirname, "../../e2e/helpers/local-env.ts");
const SRC = readFileSync(LOCAL_ENV_PATH, "utf8");

const CODE = SRC.split("\n")
  .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
  .join("\n");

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
};

async function envUnder(
  vars: Record<string, string | undefined>,
): Promise<Record<string, string>> {
  vi.resetModules();
  for (const [k, v] of Object.entries(LOCAL_GUARD_ENV)) vi.stubEnv(k, v);
  for (const [k, v] of Object.entries(vars)) {
    if (v === undefined) vi.stubEnv(k, "");
    else vi.stubEnv(k, v);
  }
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
      const env = await envUnder({ HONE_SYNTHETIC_MACHINE_PROFILE: value });
      expect("HONE_SYNTHETIC_MACHINE_PROFILE" in env).toBe(false);
    },
  );

  it("forwards NOTHING else when asked for the synthetic profile", async () => {
    const off = await envUnder({ HONE_SYNTHETIC_MACHINE_PROFILE: undefined });
    const on = await envUnder({ HONE_SYNTHETIC_MACHINE_PROFILE: "1" });
    const added = Object.keys(on).filter((k) => !(k in off));
    expect(added).toEqual(["HONE_SYNTHETIC_MACHINE_PROFILE"]);
  });
});

describe("the module-scope guard still refuses a hostile environment", () => {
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
    vi.resetModules();
    for (const [k, v] of Object.entries(LOCAL_GUARD_ENV)) vi.stubEnv(k, v);
    vi.stubEnv("STRIPE_ALLOW_LIVE_MODE", "true");
    await expect(import("@/e2e/helpers/local-env")).rejects.toThrow(
      /STRIPE_ALLOW_LIVE_MODE/,
    );
  });

  it("covers every condition refuseHostedOverrides actually guards", () => {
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
  async function gateUnderServerEnv(outerFlag: string | undefined) {
    vi.resetModules();
    for (const [k, v] of Object.entries(LOCAL_GUARD_ENV)) vi.stubEnv(k, v);
    vi.stubEnv("HONE_SYNTHETIC_MACHINE_PROFILE", outerFlag ?? "");
    const { E2E_WEB_SERVER_ENV } = await import("@/e2e/helpers/local-env");
    const { syntheticProfileEnabled } = await import(
      "@/lib/machines/synthetic-profile"
    );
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
    vi.resetModules();
    for (const [k, v] of Object.entries(LOCAL_GUARD_ENV)) vi.stubEnv(k, v);
    const { E2E_WEB_SERVER_ENV } = await import("@/e2e/helpers/local-env");
    expect(E2E_WEB_SERVER_ENV.NEXT_PUBLIC_SUPABASE_URL).toMatch(
      /127\.0\.0\.1|localhost/,
    );
  });
});

describe("the source keeps the precedent and the unconditional markers", () => {
  it("matches the precedent it was modelled on", () => {
    expect(CODE).toMatch(
      /\.\.\.\(process\.env\.HONE_PERF_TIMING === "1" \? \{ HONE_PERF_TIMING: "1" \} : \{\}\),/,
    );
  });

  it("keeps the deliberately unconditional markers unconditional", () => {
    expect(CODE).toMatch(/^\s*HONE_E2E_FAKE_RESEND: "1",$/m);
    expect(CODE).toMatch(/^\s*HONE_E2E_ROUTE_FAULT: "1",$/m);
  });
});
