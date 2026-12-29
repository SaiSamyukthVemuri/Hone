import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { afterEach, expect, it, vi } from "vitest";
import { GET as authorize } from "@/app/api/google-calendar/e2e/authorize/route";
import { GET as callback } from "@/app/api/google-calendar/oauth/callback/route";
import { readFakeGoogleEvents, resetFakeGoogleRun } from "@/lib/google-calendar/e2e/fake-google-ledger";
import { createOAuthState } from "@/lib/google-calendar/state";
import { replayPair } from "@/tests/helpers/replay";

const { admin, cookie } = vi.hoisted(() => ({ admin: vi.fn(), cookie: vi.fn() }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: admin }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: "user" } } }) } }),
}));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: cookie }) }));

const runId = randomUUID();
const origin = "https://hone.example.test";
afterEach(() => {
  try {
    resetFakeGoogleRun(runId);
  } finally {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  }
});

function callbackDatabase() {
  let state: Record<string, unknown> = {};
  const reads: unknown[] = [];
  const writes: string[] = [];
  const client = createClient("https://db.example.test", "test", {
    global: { fetch: async (request, init) => {
      const url = new URL(String(request));
      const table = url.pathname.split("/").at(-1);
      const method = init?.method;
      const body = init?.body && JSON.parse(String(init.body));
      if (table === "google_oauth_states") {
        if (method === "POST") {
          state = { ...body, id: "state", consumed_at: null, expires_at: new Date(Date.now() + 600_000).toISOString() };
          return Response.json([]);
        }
        if (method === "GET" && url.searchParams.get("state_hash") === `eq.${state.state_hash}`) {
          reads.push(state.consumed_at);
          return Response.json([state]);
        }
        if (method === "PATCH" && url.searchParams.get("id") === "eq.state") {
          if (url.searchParams.get("consumed_at") === "is.null" && state.consumed_at !== null) return Response.json([]);
          Object.assign(state, body);
          return Response.json([{ id: state.id }]);
        }
      }
      if (table === "practitioners" && method === "GET") return Response.json([{ id: "practitioner", active: true }]);
      if (table === "calendar_connections" && method === "GET") return Response.json([]);
      if ((table === "calendar_connections" || table === "calendar_connection_secrets") && method === "POST") {
        writes.push(table);
        return Response.json([{ id: "connection" }]);
      }
      return Response.json({ message: "Unexpected request" }, { status: 400 });
    } },
  });
  return { client, reads, writes };
}

it("two simultaneous Google callbacks read unused state but only one can exchange and store credentials", async () => {
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Unexpected network access")));
  vi.stubEnv("HONE_E2E_FAKE_GOOGLE", "1");
  vi.stubEnv("HONE_E2E_RUN_ID", runId);
  vi.stubEnv("NEXT_PUBLIC_APP_ORIGIN", origin);
  vi.stubEnv("GOOGLE_OAUTH_CLIENT_ID", "test-client");
  vi.stubEnv("GOOGLE_OAUTH_CLIENT_SECRET", "test-secret");
  vi.stubEnv("GOOGLE_TOKEN_ENCRYPTION_KEY", "12".repeat(32));
  vi.stubEnv("GOOGLE_TOKEN_ENCRYPTION_KEY_VERSION", "1");

  const { client, reads, writes } = callbackDatabase();
  admin.mockReturnValue(client);
  const issued = await createOAuthState({
    studioId: "studio", practitionerId: "practitioner", userId: "user", redirectPath: "/settings/profile",
  });
  if (!issued.ok) throw new Error(issued.reason);
  cookie.mockReturnValue({ value: issued.nonce });
  const start = `${origin}/api/google-calendar/e2e/authorize?state=${issued.state}`;
  const redirects = await replayPair(() => authorize(new NextRequest(start)));
  const locations = redirects.map(r => r.headers.get("location"));
  expect(locations[0]).toContain("/api/google-calendar/oauth/callback?");
  expect(locations[1]).toBe(locations[0]);

  const responses = await replayPair(() => callback(new NextRequest(locations[0]!)));
  expect(reads).toEqual([null, null]);
  expect(responses.map(r => r.headers.get("location")).sort()).toEqual([
    `${origin}/settings/profile?gcal=connected`,
    `${origin}/settings/profile?gcal=error`,
  ]);
  expect(readFakeGoogleEvents(runId).map(e => e.type)).toEqual(["authorize", "authorize", "token_exchange"]);
  expect(writes).toEqual(["calendar_connections", "calendar_connection_secrets"]);
  expect(fetch).not.toHaveBeenCalled();
});
