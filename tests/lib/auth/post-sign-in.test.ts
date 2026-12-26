import { beforeEach, describe, expect, it, vi } from "vitest";
const ctx = vi.hoisted(() => ({ deskFlag: true, receptionistOnly: true, landingCalls: 0 }));
vi.mock("@/lib/desk/flag", () => ({ isDeskEnabled: () => ctx.deskFlag }));
vi.mock("@/lib/auth/receptionist-landing", () => ({
  receptionistOnlyLandsOnDesk: async () => {
    ctx.landingCalls += 1;
    return ctx.receptionistOnly;
  },
}));
import { resolvePostSignInDestination, sameOriginDestination } from "@/lib/auth/post-sign-in";
type RpcResult = { data: unknown; error: unknown };
const client = (result: RpcResult) =>
  ({ rpc: vi.fn(async () => result) }) as unknown as Parameters<typeof resolvePostSignInDestination>[0];
const opts = { next: "/dashboard", explicitNext: null, returnKey: null };
describe("resolvePostSignInDestination", () => {
  beforeEach(() => {
    ctx.deskFlag = true;
    ctx.receptionistOnly = true;
    ctx.landingCalls = 0;
  });
  it("an answered read with nothing to reconcile lets a receptionist-only user land on the desk", async () => {
    const r = await resolvePostSignInDestination(client({ data: { status: "none" }, error: null }), "u1", opts);
    expect(r).toEqual({ dest: "/desk", clearSelection: false });
    expect(ctx.landingCalls).toBe(1);
  });
  it("a FAILED read is not 'no pending invitation': default destination, no desk landing, sign-in not blocked", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await resolvePostSignInDestination(
      client({ data: null, error: { code: "57014", message: "canceling statement for someone@example.com" } }),
      "u1",
      opts,
    );
    expect(r).toEqual({ dest: "/dashboard", clearSelection: false });
    expect(ctx.landingCalls).toBe(0);
    expect(spy).toHaveBeenCalledTimes(1);
    const line = String(spy.mock.calls[0][0]);
    expect(JSON.parse(line)).toMatchObject({ event: "invitation_reconcile_read_failed", code: "57014" });
    expect(line).not.toContain("someone@example.com");
    spy.mockRestore();
  });
  it("a failed read ignores any data that came with it", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await resolvePostSignInDestination(
      client({ data: { status: "acceptance_required" }, error: { code: "PGRST301" } }),
      "u1",
      opts,
    );
    expect(r.dest).toBe("/dashboard");
    vi.restoreAllMocks();
  });
  it("two or more invitations send the person to the chooser, not to support", async () => {
    const r = await resolvePostSignInDestination(client({ data: { status: "ambiguous" }, error: null }), "u1", opts);
    expect(r).toEqual({ dest: "/accept-invitation", clearSelection: false });
  });
  it("a single invitation that needs consent still goes to acceptance", async () => {
    const r = await resolvePostSignInDestination(client({ data: { status: "acceptance_required" }, error: null }), "u1", opts);
    expect(r).toEqual({ dest: "/accept-invitation", clearSelection: false });
  });
});

describe("sameOriginDestination refuses protocol-relative results (HON-171)", () => {
  const ORIGIN = "https://hone.test";
  const relative = (u: URL) => `${u.pathname}${u.search}${u.hash}`;
  const browserReads = (redirectTo: string) => new URL(redirectTo, ORIGIN);
  it.each([
    "/.//evil.com",
    "/..//evil.com",
    "/a/..//evil.com",
    "/.//evil.com/x?y=1#z",
    "/./\\evil.com",
    "/.\\/evil.com",
    "/..\\\\evil.com",
  ])("%s falls back to /dashboard", (dest) => {
    const target = sameOriginDestination(dest, ORIGIN);
    expect(relative(target)).toBe("/dashboard");
    expect(browserReads(relative(target)).origin).toBe(ORIGIN);
  });
  it.each(["/.%2F/evil.com", "/%2F%2Fevil.com", "/./%5Cevil.com", "/%5C%5Cevil.com"])(
    "encoded %s stays a single-slash path on this origin",
    (dest) => {
      const path = relative(sameOriginDestination(dest, ORIGIN));
      expect(path.startsWith("//")).toBe(false);
      expect(path.startsWith("/\\")).toBe(false);
      expect(browserReads(path).origin).toBe(ORIGIN);
    },
  );
  it.each(["//evil.com", "https://evil.com/x", "evil.com", "\\\\evil.com"])(
    "%s off-origin or non-path input falls back to /dashboard",
    (dest) => {
      expect(relative(sameOriginDestination(dest, ORIGIN))).toBe("/dashboard");
    },
  );
  it.each(["/dashboard", "/clients/abc?tab=notes#top", "/desk/choose", "/a/../settings"])(
    "valid same-origin %s is kept",
    (dest) => {
      const target = sameOriginDestination(dest, ORIGIN);
      expect(relative(target)).toBe(relative(new URL(dest, ORIGIN)));
      expect(target.origin).toBe(ORIGIN);
    },
  );
});
