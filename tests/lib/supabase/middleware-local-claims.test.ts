import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";

// PERF-02. The middleware verifies the session token LOCALLY (getClaims against
// the project's published ES256 key) instead of calling the Auth server on every
// request. This drives the real @supabase/ssr client with a real signed token and
// a stubbed network, and asserts what reaches the network.

const SUPABASE_URL = "http://localhost:54321";
const KID = "test-key-1";

function b64url(input: Buffer | string): string {
  return Buffer.from(input).toString("base64url");
}

function signEs256(payload: Record<string, unknown>, key: KeyObject): string {
  const header = b64url(JSON.stringify({ alg: "ES256", typ: "JWT", kid: KID }));
  const body = b64url(JSON.stringify(payload));
  const signature = sign("sha256", Buffer.from(`${header}.${body}`), { key, dsaEncoding: "ieee-p1363" });
  return `${header}.${body}.${b64url(signature)}`;
}

const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: KID, alg: "ES256", use: "sig" };

function sessionCookie(accessToken: string, expiresAt = Math.floor(Date.now() / 1000) + 3600) {
  const session = {
    access_token: accessToken,
    token_type: "bearer",
    expires_in: 3600,
    expires_at: expiresAt,
    refresh_token: "refresh-token",
    user: { id: "user-1", email: "owner@example.test", aud: "authenticated", role: "authenticated" },
  };
  return `sb-localhost-auth-token=base64-${b64url(JSON.stringify(session))}`;
}

function tokenFor(sub: string, exp = Math.floor(Date.now() / 1000) + 3600) {
  const now = Math.floor(Date.now() / 1000);
  return signEs256(
    { sub, email: "owner@example.test", aud: "authenticated", role: "authenticated", iat: now, exp, session_id: "s-1" },
    privateKey,
  );
}

let requested: string[] = [];
type Membership = { studio_id: string; user_id: string; active: boolean };
const MEMBER: Membership = { studio_id: "studio-1", user_id: "user-1", active: true };
let memberships: Membership[] = [MEMBER];

function practitionerRows(url: string): Array<{ studio_id: string }> {
  const params = new URL(url).searchParams;
  return memberships
    .filter((m) => params.get("user_id") === `eq.${m.user_id}`)
    .filter((m) => params.get("active") !== "eq.true" || m.active)
    .map(({ studio_id }) => ({ studio_id }));
}

beforeEach(() => {
  requested = [];
  memberships = [MEMBER];
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", SUPABASE_URL);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon");
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    requested.push(new URL(url).pathname);
    if (url.includes("/auth/v1/.well-known/jwks.json")) {
      return new Response(JSON.stringify({ keys: [jwk] }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (url.includes("/auth/v1/token")) {
      const now = Math.floor(Date.now() / 1000);
      return new Response(
        JSON.stringify({
          access_token: tokenFor("user-1"),
          token_type: "bearer",
          expires_in: 3600,
          expires_at: now + 3600,
          refresh_token: "refresh-token-2",
          user: { id: "user-1", email: "owner@example.test", aud: "authenticated", role: "authenticated" },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (url.includes("/rest/v1/practitioners")) {
      return new Response(JSON.stringify(practitionerRows(url)), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response(JSON.stringify({ message: "unexpected" }), { status: 401, headers: { "content-type": "application/json" } });
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function go(path: string, cookie: string) {
  const { updateSession } = await import("@/lib/supabase/middleware");
  const res = await updateSession(new NextRequest(`http://localhost${path}`, { headers: { cookie } }));
  return { status: res.status, location: res.headers.get("location"), setCookie: res.headers.get("set-cookie") };
}

describe("middleware session check", () => {
  it("lets a validly signed session through without asking the Auth server for the user", async () => {
    const res = await go("/dashboard", sessionCookie(tokenFor("user-1")));

    expect(res.location).toBeNull();
    expect(requested).not.toContain("/auth/v1/user");
    // The membership gate still runs, for the verified subject.
    expect(requested).toContain("/rest/v1/practitioners");
  });

  it("a second request on the same instance makes no Auth call at all: the signing key is cached", async () => {
    const cookie = sessionCookie(tokenFor("user-1"));
    await go("/dashboard", cookie);
    requested = [];
    await go("/clients", cookie);

    expect(requested).toEqual(["/rest/v1/practitioners"]);
  });

  it("still refreshes an expired session and writes the new session cookie", async () => {
    const past = Math.floor(Date.now() / 1000) - 60;
    const res = await go("/dashboard", sessionCookie(tokenFor("user-1", past), past));

    expect(requested).toContain("/auth/v1/token");
    expect(res.location).toBeNull();
    expect(res.setCookie).toMatch(/sb-localhost-auth-token/);
  });

  it("treats a token with a tampered payload as anonymous", async () => {
    const [header, , signature] = tokenFor("user-1").split(".");
    const now = Math.floor(Date.now() / 1000);
    const forgedBody = b64url(JSON.stringify({ sub: "someone-else", aud: "authenticated", role: "authenticated", iat: now, exp: now + 3600 }));
    const res = await go("/dashboard", sessionCookie(`${header}.${forgedBody}.${signature}`));

    expect(res.status).toBe(307);
    expect(new URL(res.location!).pathname).toBe("/login");
    expect(requested).not.toContain("/rest/v1/practitioners");
  });

  it("a removed member with a still-valid token is turned away on the next request", async () => {
    const cookie = sessionCookie(tokenFor("user-1"));
    const before = await go("/clients", cookie);
    expect(before.location).toBeNull();

    memberships = [{ ...MEMBER, active: false }];
    requested = [];
    const after = await go("/clients", cookie);

    expect(new URL(after.location!).pathname).toBe("/no-access");
    expect(requested).toEqual(["/rest/v1/practitioners"]);
  });

  it("sends a request with no session to /login", async () => {
    const res = await go("/clients", "");

    expect(new URL(res.location!).pathname).toBe("/login");
  });

  it.each([
    "/portal/documents/consent/00000000-0000-4000-8000-000000000001",
    "/portal/documents/intake/00000000-0000-4000-8000-000000000001",
    "/portal/receipts/charge_attempt/00000000-0000-4000-8000-000000000001/download",
    "/portal/receipts/settlement/00000000-0000-4000-8000-000000000001/download",
    "/portal/receipts/visit_external_payment/00000000-0000-4000-8000-000000000001/download",
  ])("lets the handler for %s enforce the separate Portal session", async (path) => {
    const res = await go(path, "");
    expect(res.status).toBe(200);
    expect(res.location).toBeNull();
    expect(requested).not.toContain("/rest/v1/practitioners");
  });

  it.each(["charge_attempt/ID", "visit_external_payment/ID", "settlement/ID/download"])("lets the portal receipt %s enforce the separate Portal session", async (path) => {
    const res = await go(`/portal/receipts/${path.replace("ID", "00000000-0000-4000-8000-000000000001")}`, "");
    expect(res.status).toBe(200);
    expect(res.location).toBeNull();
    expect(requested).not.toContain("/rest/v1/practitioners");
  });

  it("keeps other nested routes in the staff authentication realm", async () => {
    for (const path of ["/portal/documents/manage", "/portal/documents/consent/internal/export", "/portal/receipts", "/portal/receipts/settlement",
      "/portal/receipts/other/00000000-0000-4000-8000-000000000001", "/portal/receipts/settlement/00000000-0000-4000-8000-000000000001/email"]) {
      const res = await go(path, "");
      expect(new URL(res.location!).pathname).toBe("/login");
    }
  });
});
