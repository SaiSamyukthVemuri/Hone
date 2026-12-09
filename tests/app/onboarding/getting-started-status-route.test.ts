import { beforeEach, describe, expect, it, vi } from "vitest";
import { IdentityRefusalError } from "@/lib/supabase/identity-refusal";

const STUDIO = "11111111-1111-4111-8111-111111111111";
let user: { id: string } | null = { id: "u" };
let identity: () => Promise<unknown>;
let complete: () => Promise<boolean> = async () => true;
const read = vi.fn();
let usedAdmin = false;

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user } }) } }),
}));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ((usedAdmin = true), {}) }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: () => identity() }));
vi.mock("@/lib/onboarding/getting-started", () => ({
  readGettingStartedComplete: (...args: unknown[]) => (read(...args), complete()),
}));
const { GET } = await import("@/app/api/getting-started/status/route");

const ident = (role: string) => async () => ({
  studio: { id: STUDIO, name: "Studio", slug: "studio" },
  practitioner: { id: "p", role, display_name: "Owner One", email: "owner@example.test" },
});

beforeEach(() => {
  user = { id: "u" };
  identity = ident("owner");
  complete = async () => true;
  read.mockReset();
  usedAdmin = false;
});

describe("GET /api/getting-started/status (HON-108)", () => {
  it("answers an owner with one boolean and nothing else, uncached", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store, private");
    expect(await res.json()).toEqual({ complete: true });
    expect(read).toHaveBeenCalledTimes(1);
    expect(read.mock.calls[0][0]).toEqual({ id: STUDIO, name: "Studio", slug: "studio" });
    expect(read.mock.calls[0][2]).toEqual({ viewerIsOwner: true });
    expect(usedAdmin).toBe(false);
  });

  it("answers false while setup is incomplete", async () => {
    complete = async () => false;
    expect(await (await GET()).json()).toEqual({ complete: false });
  });

  it("refuses staff with 403 before any read", async () => {
    identity = ident("practitioner");
    const res = await GET();
    expect(res.status).toBe(403);
    expect(res.headers.get("Cache-Control")).toBe("no-store, private");
    expect(await res.json()).not.toHaveProperty("complete");
    expect(read).not.toHaveBeenCalled();
  });

  it("refuses an anonymous caller with 401 before any read", async () => {
    user = null;
    const res = await GET();
    expect(res.status).toBe(401);
    expect(read).not.toHaveBeenCalled();
  });

  it("refuses a session with no practitioner identity with 403, and an identity failure with 503, before any read", async () => {
    identity = async () => {
      throw new IdentityRefusalError("no-active-practitioner", "no practitioner");
    };
    expect((await GET()).status).toBe(403);
    identity = async () => {
      throw new Error("db down");
    };
    expect((await GET()).status).toBe(503);
    expect(read).not.toHaveBeenCalled();
  });
});
