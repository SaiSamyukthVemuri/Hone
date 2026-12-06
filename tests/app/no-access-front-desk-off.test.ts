import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// /no-access for receptionists (0420). The desk guard sends an ACTIVE receptionist whose studios the per-studio gate allows none of (Front Desk
// switched off for that studio, or no seat) here with reason front-desk-off, and the app shell sends an active, seated receptionist who opened a
// practitioner page here too. The words follow ONE server-side reason code (lib/desk/entry.ts receptionistRefusal): desk_only, front_desk_off,
// no_seat or ended, computed from the user's OWN receptionist rows read through row security, never from the editable reason. Telling
// front_desk_off from no_seat needs the platform switch, which a receptionist's session cannot read: one service-role read
// (lib/rollouts/front-desk-switch.ts), asked ONLY about studio ids from the user's own active rows. Synthetic users and studios only.

class Redirected extends Error {}
type Row = { id: string; studio_id: string; active: boolean; user_id: string };
const S = vi.hoisted(() => ({
  rows: [] as Row[],
  allowed: [] as string[],
  readError: null as unknown,
  // The platform switch (service role): the studios where Front Desk is on, every studio id asked about, and a failing read.
  switchOn: [] as string[],
  switchAsked: [] as string[],
  switchFails: false,
}));

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Redirected(to); }, notFound: () => { throw new Redirected("404"); } }));
vi.mock("@/lib/supabase/queries", () => ({ listActiveStudioMemberships: async () => [] }));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    rpc: async (fn: string, args: { p_key: string; p_studio: string }) => {
      if (fn !== "platform_rollout_enabled_for" || args.p_key !== "front_desk") return { data: null, error: { message: `unexpected ${fn}` } };
      S.switchAsked.push(args.p_studio);
      if (S.switchFails) return { data: null, error: { message: "x" } };
      return { data: S.switchOn.includes(args.p_studio), error: null };
    },
  }),
}));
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

const render = async (reason?: string, extra: Record<string, string> = {}) =>
  renderToStaticMarkup(await NoAccessPage({ searchParams: Promise.resolve({ ...(reason ? { reason } : {}), ...extra }) }));
const row = (studio: string, active: boolean, user = "u1"): Row => ({ id: `r-${studio}-${user}`, studio_id: studio, active, user_id: user });
const GENERIC = "No studio access yet";
const INVITE_ONLY = "Hone is currently invite-only for supervised studios.";
const DESK_ONLY = "This page isn&#x27;t available in Front Desk";
const OFF = "Front Desk is off for this studio";
const NO_SEAT = "No receptionist seats are available. Ask your studio owner for help.";
const BACK = /<a [^>]*href="\/desk"[^>]*>Back to Front Desk<\/a>/;

beforeEach(() => {
  S.rows = [];
  S.allowed = [];
  S.readError = null;
  S.switchOn = [];
  S.switchAsked = [];
  S.switchFails = false;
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

  it("where Front Desk is on and the receptionist is seated, the page links back to the desk instead", async () => {
    S.rows = [row("s1", true)];
    S.allowed = ["s1"];
    const html = await render("front-desk-off");
    expect(html).not.toContain("Front Desk is off for this studio");
    expect(html).toMatch(BACK);
  });
});

describe("a signed-in, seated receptionist who opened a practitioner or app page (desk_only)", () => {
  it("is told the page isn't available in Front Desk, with a Back to Front Desk link to /desk, and none of the invite-only words", async () => {
    S.rows = [row("s1", true)];
    S.allowed = ["s1"];
    const html = await render();
    expect(html).toMatch(new RegExp(`<h1[^>]*>${DESK_ONLY}</h1>`));
    expect(html).toMatch(BACK);
    expect(html).not.toContain(GENERIC);
    expect(html).not.toContain(INVITE_ONLY);
    expect(html).not.toContain(OFF);
    expect(html).not.toContain(NO_SEAT);
  });

  it("needs no platform switch read: being seated already answers it", async () => {
    S.rows = [row("s1", true)];
    S.allowed = ["s1"];
    await render();
    expect(S.switchAsked).toEqual([]);
  });

  it("one seated studio is enough, even beside a studio where Front Desk is off", async () => {
    S.rows = [row("s1", true), row("s2", true)];
    S.allowed = ["s2"];
    const html = await render();
    expect(html).toContain(DESK_ONLY);
    expect(html).toMatch(BACK);
  });
});

describe("an active receptionist refused for want of a seat (no_seat)", () => {
  it("Front Desk is ON for their studio but they hold no seat: exactly Sam's words, in one element, and no link into the desk", async () => {
    S.rows = [row("s1", true)];
    S.switchOn = ["s1"];
    const html = await render("front-desk-off");
    expect(html).toMatch(new RegExp(`>${NO_SEAT.replace(/[.]/g, "\\.")}<`));
    expect(html).not.toContain(OFF);
    expect(html).not.toContain(GENERIC);
    expect(html).not.toMatch(BACK);
  });

  it("the switch decides between the two refusals, not the reason in the URL: the same rows without a reason say the same", async () => {
    S.rows = [row("s1", true)];
    S.switchOn = ["s1"];
    expect(await render()).toContain(NO_SEAT);
    S.switchOn = [];
    const off = await render("no-seat");
    expect(off).toContain(OFF);
    expect(off).not.toContain(NO_SEAT);
  });

  it("two studios, one switched off and one on without a seat: the seat words (a seat is what would let them in)", async () => {
    S.rows = [row("s1", true), row("s2", true)];
    S.switchOn = ["s2"];
    const html = await render("front-desk-off");
    expect(html).toContain(NO_SEAT);
    expect(html).not.toContain(OFF);
  });

  it("two studios, both switched off: the off words", async () => {
    S.rows = [row("s1", true), row("s2", true)];
    const html = await render("front-desk-off");
    expect(html).toContain(OFF);
    expect(html).not.toContain(NO_SEAT);
  });

  it("a failed switch read keeps the off words it showed before (never the seat words, never the generic page)", async () => {
    S.rows = [row("s1", true)];
    S.switchOn = ["s1"];
    S.switchFails = true;
    const html = await render("front-desk-off");
    expect(html).toContain(OFF);
    expect(html).not.toContain(NO_SEAT);
  });
});

describe("the service-role switch read is asked only about the user's own active studios", () => {
  it("never about another user's studio, an ended row's studio, or a studio id forged into the URL", async () => {
    S.rows = [row("s1", true), row("s9", false), row("s7", true, "u2")];
    await render("front-desk-off", { studio: "forged-studio", studio_id: "forged-studio" });
    expect(S.switchAsked).toEqual(["s1"]);
  });

  it("asks once per studio, even with two rows in it", async () => {
    S.rows = [row("s1", true), { ...row("s1", true), id: "r-s1-second" }];
    await render();
    expect(S.switchAsked).toEqual(["s1"]);
  });

  it("is never made for a user with no receptionist row, whatever the reason says", async () => {
    for (const reason of ["front-desk-off", "no-seat", undefined]) {
      const html = await render(reason);
      expect(html).toContain(GENERIC);
      expect(html).not.toContain(NO_SEAT);
      expect(html).not.toContain(OFF);
    }
    expect(S.switchAsked).toEqual([]);
  });

  it("is never made while this deployment's desk flag is off", async () => {
    vi.stubEnv("HONE_RECEPTIONIST_DESK_ENABLED", "");
    S.rows = [row("s1", true)];
    S.switchOn = ["s1"];
    const html = await render();
    expect(html).not.toContain(NO_SEAT);
    expect(S.switchAsked).toEqual([]);
  });

  it("is never made for a removed receptionist, who is told the access has ended", async () => {
    S.rows = [row("s1", false)];
    S.switchOn = ["s1"];
    expect(await render()).toContain("Your front desk access has ended");
    expect(S.switchAsked).toEqual([]);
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

describe("the service-role switch read has one caller, which hands it only the user's own studios", () => {
  it("frontDeskSwitchOnForAny is used only by /no-access, and only as receptionistRefusal's reader (which passes it the own active rows)", () => {
    const users = execFileSync("grep", ["-rl", "--include=*.ts", "--include=*.tsx", "frontDeskSwitchOnForAny", "app", "lib", "components"], { encoding: "utf8" }).trim().split("\n").sort();
    expect(users).toEqual(["app/(auth)/no-access/page.tsx", "lib/rollouts/front-desk-switch.ts"]);
    const page = readFileSync("app/(auth)/no-access/page.tsx", "utf8");
    expect(page.match(/frontDeskSwitchOnForAny/g)).toHaveLength(2); // the import and the one call
    expect(page).toMatch(/receptionistRefusal\(supabase as unknown as EntrySupabase, user\.id, frontDeskSwitchOnForAny\)/);
  });
});

// TWIN INTEGRATION (#1878 + the Front Desk pages): with paid self-serve checkout on, a receptionist's own page still wins. Rule (b) of
// tests/app/settings/team-desk-flag-copy.test.ts: a receptionist whose desk is off sees a clear page, never "Start your studio" or the payment form.
describe("with self-serve checkout on, a receptionist never sees the paid-signup form", () => {
  const PURCHASE = /Start your studio|name="studio"/;
  beforeEach(() => vi.stubEnv("HONE_SELF_SERVE_CHECKOUT_ENABLED", "true"));

  it("desk flag off (front-desk-not-enabled): the Front Desk words, no purchase form", async () => {
    vi.stubEnv("HONE_RECEPTIONIST_DESK_ENABLED", "false");
    S.rows = [row("s1", true)];
    const html = await render("front-desk-not-enabled");
    expect(html).toContain("Front Desk isn&#x27;t available yet");
    expect(html).not.toMatch(PURCHASE);
  });

  it.each([
    ["front_desk_off", () => { S.rows = [row("s1", true)]; }, OFF],
    ["no_seat", () => { S.rows = [row("s1", true)]; S.switchOn = ["s1"]; }, NO_SEAT],
    ["desk_only", () => { S.rows = [row("s1", true)]; S.allowed = ["s1"]; }, DESK_ONLY],
    ["ended", () => { S.rows = [row("s1", false)]; }, "Your front desk access has ended"],
  ])("refusal %s: its own words, no purchase form", async (_code, setup, words) => {
    setup();
    const html = await render("front-desk-off");
    expect(html).toContain(words);
    expect(html).not.toMatch(PURCHASE);
  });

  it("an invitation the Front Desk cannot take yet (front-desk-unavailable): no purchase form", async () => {
    expect(await render("front-desk-unavailable")).not.toMatch(PURCHASE);
  });

  it("a user with no studio and no receptionist row still gets the purchase form (the control)", async () => {
    expect(await render()).toMatch(PURCHASE);
  });
});
