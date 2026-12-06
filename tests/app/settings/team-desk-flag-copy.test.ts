import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Two defects found on hone-staging (Dec 2026).
// 1. The Front Desk has two independent "on" switches: the database rollout/seats and the env flag HONE_RECEPTIONIST_DESK_ENABLED. An owner could invite a
//    receptionist while the env flag was off, and the accepted receptionist then landed on "Start your studio". Rule chosen: BOTH (a) no receptionist
//    invitation is offered or accepted while the env flag is off, whatever the plan, and (b) a receptionist whose desk is off sees a clear
//    "Front Desk isn't available yet" page, never the paid-signup page.
// 2. The invite share message hard-coded "hone.care" and said invitees are "added automatically"; acceptance is explicit now.

const deps = vi.hoisted(() => ({ insert: vi.fn(), send: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
// #1878 (Twin integration): invitationDestination takes the account id; the HON-84 signup alert is not under test here.
vi.mock("@/lib/platform-alerts/signup-alert-server", () => ({ scheduleOwnerSignupAlerts: () => undefined }));
const USER = "00000000-0000-4000-8000-000000000001";
vi.mock("@/lib/email/client", () => ({ getResendTransport: () => ({ emails: { send: deps.send } }), FROM_ADDRESS: "test@example.test" }));
vi.mock("@/lib/team-seats/summary", () => ({ readFrontDeskSummary: async () => ({ switchOn: true, seatsAvailable: 1, seatLimit: 1, seatsActive: 0, seatsReserved: 0 }) }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({ practitioner: { id: "owner", role: "owner", display_name: "Owner" }, studio: { id: "studio", name: "Test" } }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: () => {
      const chain = { select: () => chain, eq: () => chain, ilike: () => chain, maybeSingle: async () => ({ data: null, error: null }), insert: deps.insert };
      return chain;
    },
  }),
}));

import { InviteForm, buildShareMessage } from "@/app/(app)/settings/team/InviteForm";
import { invitePractitionerAction } from "@/app/(app)/settings/team/actions";
import { invitationDestination } from "@/lib/supabase/invitation-destination";
import { receptionistDeskIsOff } from "@/lib/desk/entry";

const submit = (role: string) => {
  const f = new FormData();
  f.set("email", "desk@example.test");
  f.set("role", role);
  return invitePractitionerAction(f);
};
const root = (p: string) => readFileSync(path.join(process.cwd(), p), "utf8");

beforeEach(() => {
  vi.resetAllMocks();
  deps.insert.mockResolvedValue({ error: null });
  deps.send.mockResolvedValue({ error: null });
});
afterEach(() => vi.unstubAllEnvs());

describe("(a) no receptionist invitation while the env flag is off", () => {
  it("the action refuses it and writes nothing", async () => {
    vi.stubEnv("HONE_RECEPTIONIST_DESK_ENABLED", "false");
    expect(await submit("receptionist")).toMatchObject({ ok: false });
    expect(deps.insert).not.toHaveBeenCalled();
    expect(deps.send).not.toHaveBeenCalled();
  });
  it("the action refuses it with the flag unset too", async () => {
    vi.stubEnv("HONE_RECEPTIONIST_DESK_ENABLED", "");
    expect(await submit("receptionist")).toMatchObject({ ok: false });
    expect(deps.insert).not.toHaveBeenCalled();
  });
  it("with the flag on the invitation works (the database seat path decides)", async () => {
    vi.stubEnv("HONE_RECEPTIONIST_DESK_ENABLED", "true");
    expect(await submit("receptionist")).toMatchObject({ ok: true });
  });
  it("a practitioner invitation is unaffected by the flag", async () => {
    vi.stubEnv("HONE_RECEPTIONIST_DESK_ENABLED", "false");
    expect(await submit("practitioner")).toMatchObject({ ok: true });
  });
  it("the form offers no receptionist role with the flag off", () => {
    expect(renderToStaticMarkup(createElement(InviteForm, { deskEnabled: false }))).not.toContain('value="receptionist"');
    expect(renderToStaticMarkup(createElement(InviteForm, { deskEnabled: true }))).toContain('value="receptionist"');
  });
});

describe("(b) a receptionist with the desk off gets a clear page, never Start your studio", () => {
  const supa = (data: unknown) => ({ rpc: vi.fn().mockResolvedValue({ data }) }) as unknown as Parameters<typeof invitationDestination>[0];
  it("sign-in reconciliation sends a linked receptionist to the Front Desk-not-available page when the flag is off", async () => {
    vi.stubEnv("HONE_RECEPTIONIST_DESK_ENABLED", "false");
    for (const status of ["linked", "already_linked"]) {
      const r = await invitationDestination(supa({ status, role: "receptionist", choose_studio: false }), "/dashboard", USER);
      expect(r.dest).toBe("/no-access?reason=front-desk-not-enabled");
    }
  });
  it("with the flag on the receptionist still lands on the desk", async () => {
    vi.stubEnv("HONE_RECEPTIONIST_DESK_ENABLED", "true");
    expect((await invitationDestination(supa({ status: "linked", role: "receptionist", choose_studio: false }), "/dashboard", USER)).dest).toBe("/desk");
  });
  it("a practitioner acceptance with the flag off is unchanged", async () => {
    vi.stubEnv("HONE_RECEPTIONIST_DESK_ENABLED", "false");
    expect((await invitationDestination(supa({ status: "linked", role: "practitioner", choose_studio: false }), "/dashboard", USER)).dest).toBe("/dashboard");
  });
  it("the accept page action routes the same way (source)", () => {
    const src = root("app/(auth)/accept-invitation/actions.ts");
    expect(src).toContain("DESK_NOT_ENABLED_REASON");
  });
  it("receptionistDeskIsOff: true only with the flag off AND an active receptionist row; never reads when the flag is on", async () => {
    const mk = (rows: unknown[] | null, error: unknown = null) => {
      const q: Record<string, unknown> = {};
      const chain = { eq: () => chain, limit: async () => ({ data: rows, error }) };
      q.from = vi.fn(() => ({ select: () => chain }));
      return q as unknown as Parameters<typeof receptionistDeskIsOff>[0] & { from: ReturnType<typeof vi.fn> };
    };
    vi.stubEnv("HONE_RECEPTIONIST_DESK_ENABLED", "false");
    expect(await receptionistDeskIsOff(mk([{ studio_id: "s" }]), "u")).toBe(true);
    expect(await receptionistDeskIsOff(mk([]), "u")).toBe(false);
    expect(await receptionistDeskIsOff(mk(null, { message: "x" }), "u")).toBe(false);
    vi.stubEnv("HONE_RECEPTIONIST_DESK_ENABLED", "true");
    const on = mk([{ studio_id: "s" }]);
    expect(await receptionistDeskIsOff(on, "u")).toBe(false);
    expect(on.from).not.toHaveBeenCalled();
  });
  it("the no-access page uses it and shows the plain heading", () => {
    const src = root("app/(auth)/no-access/page.tsx");
    expect(src).toContain("receptionistDeskIsOff");
    expect(src).toMatch(/: deskOff\s*\?\s*"Front Desk isn't available yet"/);
  });
});

describe("2. invite share message", () => {
  it("is built from the app's own origin, never hone.care, and says to sign in and accept", () => {
    const m = buildShareMessage("a@example.test", "https://staging.example.test");
    expect(m).toContain("https://staging.example.test");
    expect(m).not.toContain("hone.care");
    expect(m).toMatch(/accept/i);
    expect(m).not.toMatch(/automatically/i);
  });
  it("the page passes the app origin to the form, and the form has no hard-coded host", () => {
    expect(root("app/(app)/settings/team/page.tsx")).toContain("getRequiredAppOrigin");
    expect(root("app/(app)/settings/team/InviteForm.tsx")).not.toContain("hone.care");
  });
  it("BookingLinkCard has no production default origin", () => {
    expect(root("app/(app)/settings/booking/BookingLinkCard.tsx")).not.toContain("https://hone.care");
  });
  it("the invitation email links to the app's own origin and says to accept", async () => {
    const { buildInvitationEmail } = await import("@/lib/email/templates/invitation");
    const e = buildInvitationEmail({ inviteeEmail: "a@example.test", inviteeDisplayName: null, studioName: "S", inviterName: "O", origin: "https://staging.example.test" });
    for (const body of [e.html, e.text]) {
      expect(body).toContain("staging.example.test");
      expect(body).not.toContain("https://hone.care");
      expect(body).not.toMatch(/sign in at hone.care/);
      expect(body).not.toMatch(/automatically/i);
    }
  });
});
