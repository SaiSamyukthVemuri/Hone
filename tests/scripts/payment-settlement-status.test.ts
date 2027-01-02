import { spawnSync } from "node:child_process";
import { expect, it, vi } from "vitest";

const probe = `
  const channel = require("node:diagnostics_channel").channel("undici:request:headers");
  const api = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const rpc = "/rest/v1/rpc/record_adjusted_appointment_settlement";
  function emit(method, path, statusCode, origin = api) {
    const request = { method, origin, path };
    const response = { statusCode };
    for (const object of [request, response]) {
      for (const key of ["headers", "body"]) {
        Object.defineProperty(object, key, { get() { throw Error("unexpected access"); } });
      }
    }
    channel.publish({ request, response });
  }
  channel.publish({});
  emit("POST", rpc, 200);
  emit("POST", rpc + "?secret=private", 403);
  emit("GET", "/auth/v1/user", 401);
  emit("GET", "/rest/v1/practitioners?user_id=eq.private", 503);
  emit("GET", "/auth/v1/user", 200);
  emit("GET", "/rest/v1/practitioners", 200);
  emit("GET", rpc, 400);
  emit("POST", rpc + "/private", 400);
  emit("POST", rpc, "401 private");
  emit("POST", rpc, 401, "http://127.0.0.1:54321");
  emit("POST", rpc, 401, "https://example.org");
`;

it("reports only fixed stages and HTTP statuses from the synthetic payment server's own stack", async () => {
  vi.stubEnv("HONE_E2E_RUN_ID", "run-synthetic");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
  vi.stubEnv("SUPABASE_DB_URL", "");
  vi.stubEnv("E2E_SUPABASE_URL", "http://127.0.0.1:55431");
  vi.stubEnv("HONE_LOCAL_DB_URL", "postgresql://127.0.0.1:55432/postgres");
  try {
    const { PAYMENT_WEB_SERVER_ENV } = await import("../../e2e-payment/helpers/payment-env");
    function run(overrides: Record<string, string>) {
      const result = spawnSync(process.execPath, ["-e", probe], {
        env: { NODE_ENV: "test", ...PAYMENT_WEB_SERVER_ENV, ...overrides },
        encoding: "utf8",
      });
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toBe("");
      return result.stderr.trim();
    }
    expect(run({})).toBe([
      "[payment-e2e] adjusted-settlement 200",
      "[payment-e2e] adjusted-settlement 403",
      "[payment-e2e] auth-user 401",
      "[payment-e2e] practitioner 503",
    ].join("\n"));
    expect(run({ HONE_E2E_FAKE_STRIPE: "" })).toBe("");
    expect(run({ HONE_E2E_RUN_ID: "" })).toBe("");
    expect(run({ NEXT_PUBLIC_SUPABASE_URL: "http://localhost.example.org" })).toBe("");
  } finally {
    vi.unstubAllEnvs();
  }
});
