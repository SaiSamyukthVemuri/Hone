import { beforeEach, describe, expect, it, vi } from "vitest";
import { hashFingerprint } from "@/lib/portal/tokens";

// HON-171: the portal login and consent paths store a hashed client IP. A
// client-supplied x-forwarded-for must not become that fingerprint; the stored
// value comes from the header our host sets.

const TRUSTED = "198.51.100.23";
const SPOOFED = "203.0.113.250";
const STUDIO = "22222222-2222-4222-8222-222222222222";
const CLIENT = "33333333-3333-4333-8333-333333333333";

const hoisted = vi.hoisted(() => ({
  headers: new Headers(),
  inserts: [] as Array<{ table: string; row: Record<string, unknown> }>,
  consentArgs: [] as Array<Record<string, unknown>>,
}));

vi.mock("next/headers", () => ({
  headers: async () => hoisted.headers,
  cookies: async () => ({ get: () => undefined, set: () => {} }),
}));

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

vi.mock("@/lib/rate-limit/public", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/rate-limit/public")>();
  return { ...actual, limitPortalMagicLink: async () => ({ allowed: true }) };
});

vi.mock("@/lib/portal/login-timing", () => ({
  waitUntilMinimumElapsed: async () => {},
}));

vi.mock("@/lib/portal/queries", () => ({
  findActiveClientsForPortalLogin: async () => [{ studioId: STUDIO, clientId: CLIENT }],
  findActiveClientsForStudioPortalLogin: async () => [],
}));

vi.mock("@/lib/booking/queries", () => ({ getStudioBySlug: async () => null }));

vi.mock("@/lib/portal/portal-access-gate", () => ({
  studioPortalAccess: async () => ({ allowed: true }),
}));

vi.mock("@/lib/email/send-appointment", () => ({
  sendEmailSafely: async () => ({ ok: true }),
}));

vi.mock("@/lib/app-origin", () => ({
  getRequiredAppOrigin: () => "https://hone.test",
}));

vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    from: (table: string) => ({
      insert: async (row: Record<string, unknown>) => {
        hoisted.inserts.push({ table, row });
        return { error: null };
      },
      select: () => ({
        eq: () => ({ maybeSingle: async () => ({ data: { name: "Studio" } }) }),
      }),
    }),
  }),
}));

vi.mock("@/lib/portal/session", () => ({
  getCurrentPortalSession: async () => ({ studioId: STUDIO, clientId: CLIENT }),
}));

vi.mock("@/lib/consent/sign-consent-form", () => ({
  recordConsentSignature: async (args: Record<string, unknown>) => {
    hoisted.consentArgs.push(args);
    return { ok: true, signatureId: "sig-1", formType: "general", templateId: "t-1" };
  },
}));

vi.mock("@/lib/payment-methods/refresh-card-authorization-pointer", () => ({
  refreshActiveCardAuthorizationPointersForSignature: async () => ({ ok: true }),
}));

beforeEach(() => {
  hoisted.inserts.length = 0;
  hoisted.consentArgs.length = 0;
});

async function requestLink(): Promise<Record<string, unknown>> {
  const { requestPortalMagicLinkAction } = await import("@/app/portal/login/actions");
  const fd = new FormData();
  fd.set("email", "client@example.test");
  const out = await requestPortalMagicLinkAction(fd);
  expect(out.ok).toBe(true);
  const insert = hoisted.inserts.find((i) => i.table === "client_portal_magic_links");
  expect(insert, "the magic link row was inserted").toBeDefined();
  return insert!.row;
}

async function signConsent(): Promise<Record<string, unknown>> {
  const { signConsentFormAction } = await import("@/app/portal/consent-actions");
  const fd = new FormData();
  fd.set("template_id", "t-1");
  fd.set("signature_name", "Client Name");
  fd.set("agreed", "true");
  const out = await signConsentFormAction(fd);
  expect(out.ok).toBe(true);
  expect(hoisted.consentArgs).toHaveLength(1);
  return hoisted.consentArgs[0];
}

describe("portal login stores the trusted IP fingerprint", () => {
  it("a spoofed x-forwarded-for does not become created_ip_hash", async () => {
    hoisted.headers = new Headers({
      "x-vercel-forwarded-for": TRUSTED,
      "x-forwarded-for": SPOOFED,
    });
    const row = await requestLink();
    expect(row.created_ip_hash).toBe(hashFingerprint(TRUSTED));
  });

  it("x-real-ip wins over a spoofed x-forwarded-for", async () => {
    hoisted.headers = new Headers({ "x-real-ip": TRUSTED, "x-forwarded-for": SPOOFED });
    const row = await requestLink();
    expect(row.created_ip_hash).toBe(hashFingerprint(TRUSTED));
  });

  it("with no trusted header the fingerprint is null, not a hash of the spoofed value", async () => {
    hoisted.headers = new Headers({ "x-forwarded-for": SPOOFED });
    const row = await requestLink();
    expect(row.created_ip_hash).toBeNull();
  });
});

describe("portal consent stores the trusted IP fingerprint", () => {
  it("a spoofed x-forwarded-for does not become ipHash", async () => {
    hoisted.headers = new Headers({
      "x-vercel-forwarded-for": TRUSTED,
      "x-forwarded-for": SPOOFED,
    });
    const args = await signConsent();
    expect(args.ipHash).toBe(hashFingerprint(TRUSTED));
  });

  it("x-real-ip wins over a spoofed x-forwarded-for", async () => {
    hoisted.headers = new Headers({ "x-real-ip": TRUSTED, "x-forwarded-for": SPOOFED });
    const args = await signConsent();
    expect(args.ipHash).toBe(hashFingerprint(TRUSTED));
  });

  it("with no trusted header the fingerprint is null", async () => {
    hoisted.headers = new Headers({ "x-forwarded-for": SPOOFED });
    const args = await signConsent();
    expect(args.ipHash).toBeNull();
  });
});
