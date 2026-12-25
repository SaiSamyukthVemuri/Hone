import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ENV_ON } from "../../lib/subscriptions/helpers/fake-billing-client";

// #1878 (Sam): a SIGNED-OUT owner of studios A and B, with A last selected, clicks B's Welcome to Hone link, signs in with
// any supported method, and lands on B on the first click. Chained here end to end through the real modules: the middleware
// remembers the link, the sign-in resolves it (auth callback for the emailed link and Google, the email-code action for the
// code), and /open-studio selects B after re-checking ownership. Synthetic ids only.
const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const ORIGIN = "https://twin.example.test";
const S = vi.hoisted(() => ({
  user: null as { id: string; email: string } | null,
  owner: [] as string[],
  selected: [] as string[],
  jar: new Map<string, string>(),
  oauthRedirect: "",
  reconcile: null as Record<string, unknown> | null,
}));
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
}));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({
    get: (name: string) => (S.jar.has(name) ? { name, value: S.jar.get(name) } : undefined),
    delete: (name: string) => S.jar.delete(name),
    set: () => undefined,
  }),
}));
vi.mock("@/lib/analytics/server", () => ({ identifyServerUser: vi.fn(), captureServerEvent: vi.fn() }));
vi.mock("@/lib/platform-alerts/signup-alert-server", () => ({ scheduleOwnerSignupAlerts: vi.fn() }));
vi.mock("@/lib/supabase/selected-studio", () => ({
  setSelectedStudioId: async (id: string) => {
    S.selected.push(id);
  },
  clearSelectedStudioId: async () => undefined,
}));
const query = (rows: () => unknown[]) => {
  const f: Record<string, unknown> = {};
  const q = {
    select: () => q,
    eq: (c: string, v: unknown) => {
      f[c] = v;
      return q;
    },
    maybeSingle: async () => ({
      data: f.user_id === S.user?.id && f.role === "owner" && f.active === true && S.owner.includes(f.studio_id as string) ? { id: "p" } : null,
      error: null,
    }),
    then: (resolve: (v: unknown) => void) => resolve({ data: rows(), error: null }),
  };
  return q;
};
const client = {
  auth: {
    getUser: async () => ({ data: { user: S.user } }),
    getClaims: async () => ({ data: S.user ? { claims: { sub: S.user.id, email: S.user.email ?? null } } : null, error: null }),
    exchangeCodeForSession: async () => {
      S.user = { id: "u1", email: "owner@example.test" };
      return { data: { user: S.user }, error: null };
    },
    verifyOtp: async () => {
      S.user = { id: "u1", email: "owner@example.test" };
      return { data: { user: S.user }, error: null };
    },
    signInWithOAuth: async (o: { options: { redirectTo: string } }) => {
      S.oauthRedirect = o.options.redirectTo;
      return { data: { url: "https://accounts.example.test/o" }, error: null };
    },
  },
  rpc: async (fn: string) => ({ data: fn === "reconcile_my_pending_invitation" ? S.reconcile : null, error: null }),
  from: () => query(() => S.owner.map((studio_id) => ({ studio_id }))),
};
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => client }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: vi.fn() }));
vi.mock("@supabase/ssr", () => ({ createServerClient: () => client }));

const { updateSession } = await import("@/lib/supabase/middleware");
const { GET: callback } = await import("@/app/(auth)/auth/callback/route");
const { GET: openStudio } = await import("@/app/(auth)/open-studio/route");
const { confirmOwnerCode, startOwnerSignIn } = await import("@/app/signup/actions");
const { noticeBillingUrl, subscriptionEmail } = await import("@/lib/subscriptions/notice-email");
const { verifyLoginCodeAction } = await import("@/app/(auth)/login/actions");

beforeEach(() => {
  S.user = null;
  S.owner = [A, B];
  S.selected = [A];
  S.jar.clear();
  S.oauthRedirect = "";
  S.reconcile = null;
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://localhost:54321");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon");
  vi.stubEnv("HONE_BILLING_WEBHOOK_SECRET", "whsec_fixture");
  vi.stubEnv("HONE_SELF_SERVE_CHECKOUT_ENABLED", "true");
  vi.stubEnv("NEXT_PUBLIC_APP_ORIGIN", ORIGIN);
});
afterEach(() => vi.unstubAllEnvs());

/** The signed-out click: the middleware sends the visitor to sign in and remembers the link as a key. */
async function click(path: string): Promise<string> {
  const res = await updateSession(new NextRequest(ORIGIN + path));
  expect(new URL(res.headers.get("location") ?? "").pathname).toBe("/login");
  const key = res.cookies.get("hone_return_to")?.value ?? "";
  S.jar.set("hone_return_to", key);
  return key;
}
async function land(destination: string): Promise<string | null> {
  const url = new URL(destination, ORIGIN);
  if (url.pathname !== "/open-studio") return url.pathname + url.search;
  if (S.user === null) return "signed out";
  try {
    await openStudio(new Request(url));
  } catch (e) {
    return (e as Error).message.replace(/^REDIRECT:/, "");
  }
  return null;
}
const viaCallback = async (key: string) => {
  const res = await callback(new Request(ORIGIN + "/auth/callback?code=synthetic", { headers: { cookie: `hone_return_to=${key}` } }));
  return res.headers.get("location") ?? "";
};

describe("a signed-out owner of A and B, with A selected, follows B's welcome link", () => {
  it("the emailed sign-in link (and Google from /login, the same callback) lands on B", async () => {
    const key = await click(`/open-studio?studio=${B}`);
    const to = await viaCallback(key);
    expect(to).toBe(`${ORIGIN}/open-studio?studio=${B}`);
    expect(await land(to)).toBe("/dashboard");
    expect(S.selected.at(-1)).toBe(B);
  });

  it("Google from the owner sign-in page leaves the destination to the remembered link, then lands on B", async () => {
    const key = await click(`/open-studio?studio=${B}`);
    const started = await startOwnerSignIn("signin");
    expect(started.ok).toBe(true);
    expect(new URL(S.oauthRedirect).searchParams.has("next")).toBe(false);
    expect(await land(await viaCallback(key))).toBe("/dashboard");
    expect(S.selected.at(-1)).toBe(B);
  });

  it("the email code lands on B, and the remembered link is spent", async () => {
    await click(`/open-studio?studio=${B}`);
    const done = await confirmOwnerCode("signin", "owner@example.test", "12345678");
    expect(done).toEqual({ ok: true, destination: `/open-studio?studio=${B}` });
    expect(S.jar.has("hone_return_to")).toBe(false);
    expect(await land(`/open-studio?studio=${B}`)).toBe("/dashboard");
    expect(S.selected.at(-1)).toBe(B);
  });

  it("an invited owner's acceptance link is remembered the same way", async () => {
    const key = await click(`/accept-invitation?studio=${B}`);
    expect(await viaCallback(key)).toBe(`${ORIGIN}/accept-invitation?studio=${B}`);
  });

  it("an invitation that still needs acceptance keeps the studio, so acceptance can open it", async () => {
    const key = await click(`/open-studio?studio=${B}`);
    S.reconcile = { status: "acceptance_required" };
    expect(await viaCallback(key)).toBe(`${ORIGIN}/accept-invitation?studio=${B}`);
  });

  it("a sign-in that links a second studio still opens the named one (through the ownership check), not the chooser", async () => {
    const key = await click(`/accept-invitation?studio=${B}`);
    S.reconcile = { status: "linked", choose_studio: true };
    const res = await callback(new Request(ORIGIN + "/auth/callback?code=synthetic", { headers: { cookie: `hone_return_to=${key}` } }));
    expect(res.headers.get("location")).toBe(`${ORIGIN}/open-studio?studio=${B}`);
    expect(await land(res.headers.get("location") ?? "")).toBe("/dashboard");
    expect(S.selected.at(-1)).toBe(B);
  });

  it.each([
    `/open-studio?studio=${B}&x=1`,
    `/open-studio?studio=not-a-uuid`,
    `/open-studio?studio=%2F%2Fevil`,
    `/open-studio?studio=//evil`,
    `/open-studio?studio=https://evil.example`,
    `/open-studio/${B}`,
  ])("a malformed or tampered link %j lands on the default", async (path) => {
    const res = await updateSession(new NextRequest(ORIGIN + path));
    expect(res.cookies.get("hone_return_to")).toBeUndefined();
    const to = await viaCallback("");
    expect(to).toBe(`${ORIGIN}/dashboard`);
    expect(S.selected).toEqual([A]);
  });

  it("a non-owner signs in, lands on the default, and the selection is unchanged", async () => {
    S.owner = [A];
    const key = await click(`/open-studio?studio=${B}`);
    expect(await land(await viaCallback(key))).toBe("/dashboard");
    expect(S.selected).toEqual([A]);
  });
});

// #1878 (Codex P2 4819147929): every subscription email (cancellation, undo, payment failed, paused, receipt) names the
// billed studio. Its links go through the same ownership-checked /open-studio, with `next` allowlisted to exactly the
// subscription page, and the same sign-in carry. The link is taken from the REAL rendered cancellation email, never typed.
describe("an owner of A and B, with A selected, follows B's cancellation email", () => {
  const billedB = () => {
    const mail = subscriptionEmail(
      {
        id: "notice-b",
        lease: "l",
        kind: "cancel_scheduled",
        invoice_id: "sched_test",
        customer_id: "cus_test",
        subscription_id: "sub_test",
        recipient: "owner@example.test",
        timezone: "UTC",
        deadline: "2026-12-25T17:00:00.000Z",
        cancel_at: "2026-12-25T17:00:00.000Z",
        plan: "studio",
        studio_id: B,
      },
      null,
      ENV_ON,
      noticeBillingUrl(ORIGIN, B),
      "Hone <billing@example.test>",
    )!;
    const link = /^Manage subscription: (\S+)$/m.exec(mail.text)?.[1] ?? "";
    // The button and the footer link in the HTML are the same link.
    const hrefs = [...mail.html.matchAll(/href="([^"]+)"/g)].map((m) => m[1].replaceAll("&amp;", "&"));
    expect(hrefs).toEqual([link, link]);
    expect(new URL(link).origin).toBe(ORIGIN);
    return link;
  };

  it("signed in, lands on B's subscription page", async () => {
    S.user = { id: "u1", email: "owner@example.test" };
    const link = billedB();
    expect(await land(link)).toBe("/settings/subscription");
    expect(S.selected.at(-1)).toBe(B);
  });

  it("signed out, the emailed sign-in link (and Google, the same callback) lands on B's subscription page", async () => {
    const url = new URL(billedB());
    const key = await click(url.pathname + url.search);
    const to = await viaCallback(key);
    expect(to).toBe(url.href);
    expect(await land(to)).toBe("/settings/subscription");
    expect(S.selected.at(-1)).toBe(B);
  });

  it("signed out, the email code lands on B's subscription page", async () => {
    const url = new URL(billedB());
    await click(url.pathname + url.search);
    const done = await confirmOwnerCode("signin", "owner@example.test", "12345678");
    expect(done).toEqual({ ok: true, destination: url.pathname + url.search });
    expect(await land(url.pathname + url.search)).toBe("/settings/subscription");
    expect(S.selected.at(-1)).toBe(B);
  });

  it.each([
    [{ status: "already_linked" }],
    [{ status: "linked", choose_studio: true }],
  ])("a sign-in that reconciles %j keeps the subscription page", async (reconcile) => {
    const url = new URL(billedB());
    const key = await click(url.pathname + url.search);
    S.reconcile = reconcile;
    const to = await viaCallback(key);
    expect(to).toBe(url.href);
    expect(await land(to)).toBe("/settings/subscription");
    expect(S.selected.at(-1)).toBe(B);
  });

  // Found on the Twin: the deployed middleware sees the query re-serialized, with `next=%2Fsettings%2Fsubscription`. The same
  // link must still be remembered and land on B's subscription page.
  it("signed out, the re-serialized query the deployed middleware sees still lands on B's subscription page", async () => {
    const url = new URL(billedB());
    const normalized = "?" + new URLSearchParams(url.search).toString();
    expect(normalized).toContain("next=%2Fsettings%2Fsubscription");
    const key = await click(url.pathname + normalized);
    const to = await viaCallback(key);
    expect(to).toBe(url.href);
    expect(await land(to)).toBe("/settings/subscription");
    expect(S.selected.at(-1)).toBe(B);
  });

  it("a non-owner gets the default, with the selection unchanged", async () => {
    S.owner = [A];
    const url = new URL(billedB());
    expect(await land(await viaCallback(await click(url.pathname + url.search)))).toBe("/dashboard");
    expect(S.selected).toEqual([A]);
  });

  it.each([
    `/open-studio?studio=${B}&next=//evil.example`,
    `/open-studio?studio=${B}&next=https://evil.example/settings/subscription`,
    `/open-studio?studio=${B}&next=/settings/subscription/x`,
    `/open-studio?studio=${B}&next=%2F%2Fevil.example`,
    `/open-studio?studio=${B}&next=/settings/subscription&x=1`,
  ])("a bad next %j is dropped: nothing is remembered and sign-in lands on the default", async (path) => {
    const res = await updateSession(new NextRequest(ORIGIN + path));
    expect(new URL(res.headers.get("location") ?? "").pathname).toBe("/login");
    expect(res.cookies.get("hone_return_to")).toBeUndefined();
    expect(await viaCallback("")).toBe(`${ORIGIN}/dashboard`);
    expect(S.selected).toEqual([A]);
  });

  it("a studio id that is not well formed keeps the plain subscription page link", () => {
    expect(noticeBillingUrl(ORIGIN, null)).toBe(`${ORIGIN}/settings/subscription`);
    expect(noticeBillingUrl(ORIGIN, "not-a-uuid")).toBe(`${ORIGIN}/settings/subscription`);
    expect(noticeBillingUrl(ORIGIN, B.toUpperCase())).toBe(`${ORIGIN}/open-studio?studio=${B}&next=/settings/subscription`);
  });
});

// #1989 added a sign-in code on /login (staging only: HONE_LOGIN_CODE_ENTRY_ENABLED). It routes through the same post-sign-in
// module and the same return-to table, so both link shapes reach B with it on; with it off the code is refused, the remembered
// link is kept, and the emailed link still lands on B.
describe("the /login sign-in code (#1989), for both studio links", () => {
  const links = [
    [`/open-studio?studio=${B}`, "/dashboard"],
    [`/open-studio?studio=${B}&next=/settings/subscription`, "/settings/subscription"],
  ] as const;
  const viaCode = async () => {
    try {
      return await verifyLoginCodeAction("owner@example.test", "12345678");
    } catch (e) {
      return (e as Error).message.replace(/^REDIRECT:/, "");
    }
  };

  it.each(links)("flag on: %j lands on B (%s)", async (link, page) => {
    vi.stubEnv("HONE_LOGIN_CODE_ENTRY_ENABLED", "true");
    await click(link);
    const to = await viaCode();
    expect(to).toBe(link);
    expect(S.jar.has("hone_return_to")).toBe(false);
    expect(await land(to as string)).toBe(page);
    expect(S.selected.at(-1)).toBe(B);
  });

  it.each(links)("flag off: the code is refused, the link is kept, and the emailed link lands %j on B (%s)", async (link, page) => {
    vi.stubEnv("HONE_LOGIN_CODE_ENTRY_ENABLED", "");
    const key = await click(link);
    expect(await viaCode()).toEqual({ ok: false, error: expect.any(String) });
    expect(S.user).toBeNull();
    expect(S.jar.get("hone_return_to")).toBe(key);
    expect(await land(await viaCallback(key))).toBe(page);
    expect(S.selected.at(-1)).toBe(B);
  });

  it("flag on: a non-owner lands on the default with the selection unchanged", async () => {
    vi.stubEnv("HONE_LOGIN_CODE_ENTRY_ENABLED", "true");
    S.owner = [A];
    await click(`/open-studio?studio=${B}&next=/settings/subscription`);
    expect(await land((await viaCode()) as string)).toBe("/dashboard");
    expect(S.selected).toEqual([A]);
  });
});
