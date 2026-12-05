import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// /no-access for receptionists (0420). The desk guard sends an ACTIVE receptionist whose studios the per-studio gate allows none of (Front Desk
// switched off for that studio, or no seat) here with reason front-desk-off. The words come from the user's OWN receptionist rows, read through
// row security, never from the editable reason alone. Synthetic users and studios only.

class Redirected extends Error {}
type Row = { id: string; studio_id: string; active: boolean; user_id: string };
const S = vi.hoisted(() => ({ rows: [] as Row[], allowed: [] as string[], readError: null as unknown }));

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Redirected(to); }, notFound: () => { throw new Redirected("404"); } }));
vi.mock("@/lib/supabase/queries", () => ({ listActiveStudioMemberships: async () => [] }));
vi.mock("@/app/(auth)/no-access/actions", () => ({ signOutFromGate: async () => {}, switchStudioAction: async () => {} }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: { id: "u1" } } }) },
    rpc: async () => ({ data: S.allowed, error: null }),
    from: () => {
      let rows = S.rows.filter((r) => r.user_id === "u1");
      const q = {
        select: () => q,
        eq: (c: string, v: unknown) => { rows = rows.filter((r) => (r as Record<string, unknown>)[c] === v); return q; },
        limit: async () => (S.readError ? { data: null, error: S.readError } : { data: rows, error: null }),
      };
      return q;
    },
  }),
}));

import NoAccessPage from "@/app/(auth)/no-access/page";

const render = async (reason?: string) => renderToStaticMarkup(await NoAccessPage({ searchParams: Promise.resolve(reason ? { reason } : {}) }));
const row = (studio: string, active: boolean): Row => ({ id: `r-${studio}`, studio_id: studio, active, user_id: "u1" });
const GENERIC = "No studio access yet";

beforeEach(() => {
  S.rows = [];
  S.allowed = [];
  S.readError = null;
  vi.stubEnv("HONE_RECEPTIONIST_DESK_ENABLED", "true");
});
afterEach(() => vi.unstubAllEnvs());

describe("a receptionist whose studio's Front Desk is off", () => {
  it("sees why, and whom to ask, and no link into the desk", async () => {
    S.rows = [row("s1", true)];
    const html = await render("front-desk-off");
    expect(html).toContain("Front Desk is off for this studio");
    expect(html).toContain("Front Desk isn&#x27;t available for your studio right now. Ask the studio owner, who can contact Hone.");
    expect(html).not.toContain(GENERIC);
    expect(html).not.toContain("Open the front desk");
  });

  it("the words follow their own rows, not the reason: the same page without the reason says the same", async () => {
    S.rows = [row("s1", true)];
    expect(await render()).toContain("Front Desk is off for this studio");
  });

  it("a crafted reason on a user with no receptionist row changes nothing: no Front Desk words", async () => {
    const html = await render("front-desk-off");
    expect(html).not.toContain("Front Desk is off");
    expect(html).toContain(GENERIC);
  });

  it("where Front Desk is on and the receptionist is seated, the page links to the desk instead", async () => {
    S.rows = [row("s1", true)];
    S.allowed = ["s1"];
    const html = await render("front-desk-off");
    expect(html).not.toContain("Front Desk is off for this studio");
    expect(html).toContain("Open the front desk");
  });
});

describe("a receptionist the owner removed", () => {
  it("is told the access has ended", async () => {
    S.rows = [row("s1", false)];
    const html = await render();
    expect(html).toContain("Your front desk access has ended");
    expect(html).toContain("Your front desk access has ended. Ask the studio owner if you think this is a mistake.");
    expect(html).not.toContain("Front Desk is off for this studio");
  });
});

describe("everyone else keeps the page they had", () => {
  it("a user with no receptionist row gets the invite-only page", async () => {
    const html = await render();
    expect(html).toContain(GENERIC);
    expect(html).not.toContain("front desk access has ended");
  });

  it("a failed read of the user's own rows is never read as a receptionist: the generic page", async () => {
    S.rows = [row("s1", true)];
    S.readError = { message: "x" };
    const html = await render("front-desk-off");
    expect(html).toContain(GENERIC);
    expect(html).not.toContain("Front Desk is off for this studio");
  });

  it("an invitation problem keeps its own words, even for a receptionist", async () => {
    S.rows = [row("s1", true)];
    const html = await render("invite-conflict");
    expect(html).toContain("We couldn&#x27;t finish setting up your access");
    expect(html).not.toContain("Front Desk is off for this studio");
  });
});
