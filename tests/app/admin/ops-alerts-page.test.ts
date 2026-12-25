import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
const ROOT = path.resolve(__dirname, "../../..");
const PAGE = readFileSync(
  path.join(ROOT, "app/admin/ops-alerts/page.tsx"),
  "utf8",
);
const ACTIONS = readFileSync(
  path.join(ROOT, "app/admin/ops-alerts/actions.ts"),
  "utf8",
);
const LAYOUT = readFileSync(path.join(ROOT, "app/admin/layout.tsx"), "utf8");
function codeOnly(src: string): string {
  return src
    .split("\n")
    .filter((line) => !/^\s*\/\//.test(line))
    .join("\n");
}
const ACTIONS_CODE = codeOnly(ACTIONS);
describe("admin-only access", () => {
  it("the admin layout guards every /admin route including ops-alerts", () => {
    expect(LAYOUT).toMatch(/if \(!user\) redirect\("\/login"\);/);
    expect(LAYOUT).toMatch(/if \(!isAdmin\(user\)\) redirect\("\/dashboard"\);/);
    expect(LAYOUT).toContain("<AdminShell");
    expect(readFileSync(path.join(ROOT, "app/admin/admin-shell.tsx"), "utf8")).toContain("<AdminNav");
    expect(readFileSync(path.join(ROOT, "app/admin/admin-nav.tsx"), "utf8")).toContain('href: "/admin/ops-alerts"');
  });
});
describe("PR #195: app-path smoke action", () => {
  it("the test-alert action re-checks isAdmin and calls the REAL recordOpsAlert", () => {
    const body = ACTIONS_CODE;
    expect(body).toMatch(/if \(!user \|\| !isAdmin\(user\)\)/);
    expect(body).toMatch(/await recordOpsAlert\(\{/);
    expect(ACTIONS).toMatch(/import \{ recordOpsAlert \} from "@\/lib\/ops\/alerts"/);
  });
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
  it("the button renders on the admin page bound to the action", () => {
    expect(PAGE).toMatch(/action=\{sendTestCriticalAlertAction\}/);
    expect(PAGE).toMatch(/Send test critical alert/);
  });
  it("the smoke touches no Stripe/payment/client surface", () => {
    expect(ACTIONS_CODE).not.toMatch(
      /paymentIntents|stripe|charge|client_payment|clients\b/i,
    );
  });
});
describe("PR #193 boundaries", () => {
  it("no payment/Stripe runtime surface", () => {
    const all = PAGE + ACTIONS_CODE;
    expect(all).not.toMatch(
      /paymentIntents|refunds\.create|charges\.create|checkout\.sessions|STRIPE_ALLOW_LIVE_MODE|getStripe/,
    );
  });
  it("no public access: route lives under the guarded /admin tree", () => {
    expect(PAGE).not.toMatch(/export const runtime/);
    expect(ACTIONS).toMatch(/"use server"/);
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
  isAdmin: (u: { email?: string | null } | null | undefined) =>
    authState.allowed && u?.email === "operator@hone.example",
}));
import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
describe("SEC-002 independently authorized privileged loaders", () => {
  beforeAll(async () => { await import("@/app/admin/ops-alerts/page"); }, 60_000);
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
      await expect(Page({ searchParams: Promise.resolve({}) })).rejects.toThrow("NEXT_NOT_FOUND");
      expect(privilegedReads.clients).toBe(0);
    },
  );
  it("the actual current-operator loader reaches the privileged-client detector", async () => {
    authState.user = { id: "operator", email: "operator@hone.example" };
    const { default: Page } = await import("@/app/admin/ops-alerts/page");
    await expect(Page({ searchParams: Promise.resolve({}) })).rejects.toThrow("PRIVILEGED_CLIENT_CONSTRUCTED");
    expect(privilegedReads.clients).toBe(1);
  });
  it.each([
    "lib/admin/studios.ts", "lib/admin/attention-reads.ts", "lib/admin/issue-reads.ts", "app/admin/studios/[id]/page.tsx",
    "lib/commercial/server.ts", "app/admin/ops-alerts/page.tsx",
  ])("%s guards the loader before service-role construction", (file) => {
    const source = codeOnly(readFileSync(path.join(ROOT, file), "utf8"));
    expect(source).toMatch(/await requirePlatformAdmin\(\);\s*const admin = createAdminClient\(\);/);
  });
});
