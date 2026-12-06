import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
const ROOT = path.resolve(__dirname, "../../..");
const ACTIONS = readFileSync(
  path.join(ROOT, "app/admin/ops-alerts/actions.ts"),
  "utf8",
);
function codeOnly(src: string): string {
  return src
    .split("\n")
    .filter((line) => !/^\s*\/\//.test(line))
    .join("\n");
}
const ACTIONS_CODE = codeOnly(ACTIONS);
describe("admin-only access", () => {
  it("the resolve action re-checks isAdmin server-side (non-admin refused)", () => {
    expect(ACTIONS_CODE).toMatch(
      /if \(!user \|\| !isAdmin\(user\.email\)\) \{\s*\n?\s*throw new Error\("Unauthorized\."\);/,
    );
  });
});
describe("mark resolved", () => {
  it("conditional UPDATE only when still unresolved", () => {
    expect(ACTIONS_CODE).toMatch(
      /\.update\(\{\s*\n?\s*resolved_at: new Date\(\)\.toISOString\(\),\s*\n?\s*resolved_by_practitioner_id: practitionerId,\s*\n?\s*resolution_note: note,\s*\n?\s*\}\)\s*\n?\s*\.eq\("id", alertId\)\s*\n?\s*\.is\("resolved_at", null\)/,
    );
  });
  it("attribution is plurality-safe for a platform-global operation", () => {
    expect(ACTIONS_CODE).toMatch(/practitionerRows\.length === 1/);
    expect(ACTIONS_CODE).not.toMatch(/\.maybeSingle\(\)|\.single\(\)|\.limit\(1\)/);
  });
  it("resolution note is optional and length-capped to the DB CHECK", () => {
    expect(ACTIONS_CODE).toMatch(/\.slice\(0, 2000\)/);
  });
  it("revalidates the dashboard after resolving", () => {
    expect(ACTIONS_CODE).toMatch(/revalidatePath\("\/admin\/ops-alerts"\)/);
  });
});
describe("PR #195: app-path smoke action", () => {
  it("the payload is exactly the agreed smoke shape", () => {
    expect(ACTIONS_CODE).toMatch(/severity: "critical",/);
    expect(ACTIONS_CODE).toMatch(/event: "smoke_test_critical_alert_app_path",/);
    expect(ACTIONS_CODE).toMatch(
      /message: "PR #195 app-path smoke test critical alert",/,
    );
    expect(ACTIONS_CODE).toMatch(
      /safeDetails: \{\s*\n?\s*smoke: true,\s*\n?\s*pr: 195,\s*\n?\s*path: "app",\s*\n?\s*\}/,
    );
  });
  it("the smoke touches no Stripe/payment/client surface", () => {
    expect(ACTIONS_CODE).not.toMatch(
      /paymentIntents|stripe|charge|client_payment|clients\b/i,
    );
  });
});
const authState = vi.hoisted(() => ({
  user: null as { id: string; email: string } | null,
  error: null as { message: string } | null,
  allowed: true,
}));
const privilegedReads = vi.hoisted(() => ({ clients: 0 }));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => {
    privilegedReads.clients += 1;
    throw new Error("PRIVILEGED_CLIENT_CONSTRUCTED");
  },
}));
vi.mock("next/navigation", () => ({
  notFound: () => { throw new Error("NEXT_NOT_FOUND"); },
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: async () => ({
    data: { user: authState.user }, error: authState.error,
  }) } }),
}));
vi.mock("@/lib/admin", () => ({
  isAdmin: (email: string) => authState.allowed && email === "operator@hone.example",
}));
import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
describe("SEC-002 independently authorized privileged loaders", () => {
  beforeEach(() => {
    authState.user = null; authState.error = null; authState.allowed = true;
    privilegedReads.clients = 0;
  });
  it.each(["ordinary-studio-A", "ordinary-studio-B", "deactivated-member"])(
    "refuses %s without trusting studio role or layout", async (id) => {
      authState.user = { id, email: "member@hone.example" };
      await expect(requirePlatformAdmin()).rejects.toThrow("NEXT_NOT_FOUND");
    },
  );
  it("refuses no session, revoked allowlist and auth error even with stale user data", async () => {
    await expect(requirePlatformAdmin()).rejects.toThrow("NEXT_NOT_FOUND");
    authState.user = { id: "operator", email: "operator@hone.example" };
    authState.allowed = false;
    await expect(requirePlatformAdmin()).rejects.toThrow("NEXT_NOT_FOUND");
    authState.allowed = true;
    authState.error = { message: "session no longer valid" };
    await expect(requirePlatformAdmin()).rejects.toThrow("NEXT_NOT_FOUND");
  });
  it("permits the currently authenticated platform operator without a studio membership", async () => {
    authState.user = { id: "operator", email: "operator@hone.example" };
    await expect(requirePlatformAdmin()).resolves.toBe(authState.user);
  });
  it.each(["ordinary-studio-A", "ordinary-studio-B", "deactivated-member", "former-platform-admin"])(
    "the actual ops loader refuses %s before constructing its privileged client", async (id) => {
      authState.user = { id, email: id === "former-platform-admin" ? "operator@hone.example" : "member@hone.example" };
      authState.allowed = id !== "former-platform-admin";
      const { default: Page } = await import("@/app/admin/ops-alerts/page");
      await expect(Page()).rejects.toThrow("NEXT_NOT_FOUND");
      expect(privilegedReads.clients).toBe(0);
    },
  );
  it("the actual current-operator loader reaches the privileged-client detector", async () => {
    authState.user = { id: "operator", email: "operator@hone.example" };
    const { default: Page } = await import("@/app/admin/ops-alerts/page");
    await expect(Page()).rejects.toThrow("PRIVILEGED_CLIENT_CONSTRUCTED");
    expect(privilegedReads.clients).toBe(1);
  });
  it.each([
    "app/admin/page.tsx", "app/admin/studios/[id]/page.tsx",
    "app/admin/studios/new/page.tsx", "app/admin/ops-alerts/page.tsx",
  ])("%s guards the loader before service-role construction", (file) => {
    const source = codeOnly(readFileSync(path.join(ROOT, file), "utf8"));
    expect(source).toMatch(/await requirePlatformAdmin\(\);\s*const admin = createAdminClient\(\);/);
  });
});
