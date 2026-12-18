import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";

// The platform admin's Front Desk controls (0390). Admin identity comes from the authenticated session, never the request; a reason is required and is
// never echoed back; the key can never be put in "all" mode from here.

const S = vi.hoisted(() => ({ user: null as null | { id: string; email: string | null }, admins: ["op@example.invalid"], calls: [] as unknown[][], answer: null as unknown }));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser: async () => ({ data: { user: S.user } }) } }) }));
vi.mock("@/lib/admin", () => ({ isAdmin: (u: { email?: string | null } | null | undefined) => !!u?.email && S.admins.includes(u.email) }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => { throw new Error("no real client"); } }));
vi.mock("@/lib/rollouts/front-desk-admin", async (orig) => {
  const real = await orig<typeof import("@/lib/rollouts/front-desk-admin")>();
  return {
    ...real,
    // One command per switch (0420): the database turns the key to pilot when needed, lists or unlists the studio, and audits it.
    setStudioFrontDesk: vi.fn(async (...a: unknown[]) => { S.calls.push(["set", ...a]); return S.answer; }),
    grantFrontDeskSeats: vi.fn(async (...a: unknown[]) => { S.calls.push(["grant", ...a]); return { kind: "ok", value: "11111111-aaaa-4aaa-8aaa-111111111111" }; }),
    revokeFrontDeskSeats: vi.fn(async (...a: unknown[]) => { S.calls.push(["revoke", ...a]); return { kind: "ok", status: "revoked", seatsOverLimit: 2 }; }),
  };
});

import { grantSeatsAction, revokeSeatsAction, setStudioFrontDeskAction } from "@/app/admin/front-desk/actions";

const form = (o: Record<string, string>) => { const f = new FormData(); f.set("operationKey", "dddddddd-dddd-4ddd-8ddd-dddddddddddd"); for (const [k, v] of Object.entries(o)) f.set(k, v); return f; };
const ADMIN = { id: "11111111-1111-4111-8111-111111111111", email: "op@example.invalid" };
const STUDIO = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SEAT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const SECRET = "synthetic-reason-text-that-must-not-travel";
const future = () => new Date(Date.now() + 40 * 86400000).toISOString().slice(0, 10);
const answer = (status: string, o: Record<string, number> = {}) => ({
  kind: "ok", status, seatLimit: 3, seatsActive: 0, seatsReserved: 0, invitationsRevoked: 0, otherStudios: 0, ...o,
});
beforeEach(() => { S.user = ADMIN; S.calls = []; S.answer = answer("enabled"); });

describe("who may act", () => {
  it("a signed-in NON-admin, and no session at all: refused, and no command runs", async () => {
    for (const user of [{ id: "22222222-2222-4222-8222-222222222222", email: "someone@example.invalid" }, null]) {
      S.user = user;
      for (const r of [
        await setStudioFrontDeskAction(form({ studioId: STUDIO, on: "true" })),
        await grantSeatsAction(form({ studioId: STUDIO, seats: "1", source: "pilot", reason: "r" })),
        await revokeSeatsAction(form({ seatId: SEAT, reason: "r", studioId: STUDIO })),
      ]) expect(r).toEqual({ ok: false, message: "Not authorized." });
    }
    expect(S.calls).toEqual([]);
  });

  it("the actor is the SESSION's id and email, whatever the form claims", async () => {
    await grantSeatsAction(form({ studioId: STUDIO, seats: "1", source: "pilot", reason: "r", actorEmail: "attacker@example.invalid", userId: "evil" }));
    await revokeSeatsAction(form({ seatId: SEAT, reason: "r", actorEmail: "attacker@example.invalid", userId: "evil" }));
    await setStudioFrontDeskAction(form({ studioId: STUDIO, on: "true", actorEmail: "attacker@example.invalid", userId: "evil" }));
    expect(S.calls.map((c) => c[0])).toEqual(["grant", "revoke", "set"]);
    for (const c of S.calls) {
      const actor = c.find((x) => typeof x === "object" && x !== null && "userId" in (x as object) && "email" in (x as object));
      expect(actor).toEqual({ userId: ADMIN.id, email: ADMIN.email });
    }
  });

  it("source: the actions read only the named fields, and every action authorizes before any command", () => {
    const src = readFileSync("app/admin/front-desk/actions.ts", "utf8").replace(/\/\/.*$/gm, "");
    expect([...src.matchAll(/(?:formData|fd)\.get\("(\w+)"\)/g)].map((m) => m[1]).sort()).toEqual(["expiresAt", "on", "operationKey", "reason", "seatId", "seats", "source", "studioId"]);
    expect(src).not.toMatch(/formData\.(getAll|entries|keys)|Object\.fromEntries/);
    for (const n of ["setStudioFrontDeskAction", "grantSeatsAction", "revokeSeatsAction"]) {
      const body = src.slice(src.indexOf(`export async function ${n}`));
      expect(body.indexOf("await authorize(")).toBeGreaterThan(-1);
      expect(body.indexOf("await authorize(")).toBeLessThan(body.search(/await (setStudioFrontDesk|grantFrontDeskSeats|revokeFrontDeskSeats)\(/));
    }
  });
});

describe("the switch", () => {
  it("on and off are ONE command each, for this studio only, and leave the seat limit as it is", async () => {
    expect(await setStudioFrontDeskAction(form({ studioId: STUDIO, on: "true" }))).toEqual({ ok: true, message: "Front desk switched on for this studio." });
    expect(S.calls).toEqual([["set", { studioId: STUDIO, on: true, seatLimit: null }, { userId: ADMIN.id, email: ADMIN.email }]]);
    S.calls = [];
    S.answer = answer("disabled");
    expect(await setStudioFrontDeskAction(form({ studioId: STUDIO, on: "false" }))).toEqual({ ok: true, message: "Front desk switched off for this studio." });
    expect(S.calls).toEqual([["set", { studioId: STUDIO, on: false, seatLimit: null }, { userId: ADMIN.id, email: ADMIN.email }]]);
  });
  it("says what happened: unchanged, cancelled invitations, another studio still listed, an unknown studio", async () => {
    S.answer = answer("unchanged");
    expect(await setStudioFrontDeskAction(form({ studioId: STUDIO, on: "true" }))).toEqual({ ok: true, message: "Already on." });
    expect(await setStudioFrontDeskAction(form({ studioId: STUDIO, on: "false" }))).toEqual({ ok: true, message: "It was not on." });
    S.answer = answer("disabled", { invitationsRevoked: 2 });
    const off = await setStudioFrontDeskAction(form({ studioId: STUDIO, on: "false" }));
    expect(off).toMatchObject({ ok: true });
    expect(off.message).toMatch(/2 pending receptionist invitations were cancelled/);
    S.answer = answer("other_studios_listed", { otherStudios: 1, seatLimit: 0 });
    const listed = await setStudioFrontDeskAction(form({ studioId: STUDIO, on: "true" }));
    expect(listed.ok).toBe(false);
    expect(listed.message).toMatch(/^Nothing changed\..*1 other studio is still on its list/);
    S.answer = answer("not_found");
    expect(await setStudioFrontDeskAction(form({ studioId: STUDIO, on: "true" }))).toMatchObject({ ok: false });
  });
  it("a refusal says nothing changed; an UNKNOWN result never does", async () => {
    S.answer = { kind: "refused" };
    expect((await setStudioFrontDeskAction(form({ studioId: STUDIO, on: "true" }))).message).toMatch(/nothing changed/i);
    S.answer = { kind: "unknown" };
    const r = await setStudioFrontDeskAction(form({ studioId: STUDIO, on: "true" }));
    expect(r.ok).toBe(false);
    expect(r.message).not.toMatch(/nothing changed/i);
    expect(r.message).toMatch(/unknown/i);
  });
  it("source: this screen has no way to ask for mode all, and sends no key mode at all (the database moves it to pilot only)", () => {
    const files = ["app/admin/front-desk/actions.ts", "app/admin/front-desk/page.tsx", "lib/rollouts/front-desk-admin.ts"].map((f) => readFileSync(f, "utf8").replace(/\/\/.*$/gm, ""));
    for (const src of files) expect(src).not.toMatch(/["']all["']|ALL STUDIOS/);
    expect(files[2]).not.toMatch(/p_mode/);
    expect(files[2]).not.toMatch(/"(set_platform_rollout_mode|add_platform_rollout_studio|remove_platform_rollout_studio)"/);
  });
  it("source: beside the switch-off button the page says what switching off does, with the pending invitation count", () => {
    const page = readFileSync("app/admin/front-desk/page.tsx", "utf8");
    const effect = page.slice(page.indexOf('data-testid="front-desk-switch-off-effect"'));
    expect(page.indexOf('data-testid="front-desk-switch-off-effect"')).toBeGreaterThan(page.indexOf("Switch off for this studio"));
    expect(effect).toMatch(/Switching off stops signed-in receptionists at their next action and cancels this studio/);
    expect(effect.slice(0, 600)).toContain("listing.seatsReserved");
    expect(effect.slice(0, 600)).toContain("No other studio changes.");
  });
  it("a studio id that is not a uuid, and an on/off that is neither, are refused before any command", async () => {
    expect(await setStudioFrontDeskAction(form({ studioId: "not-a-uuid", on: "true" }))).toMatchObject({ ok: false });
    expect(await setStudioFrontDeskAction(form({ studioId: STUDIO, on: "maybe" }))).toMatchObject({ ok: false });
    expect(S.calls).toEqual([]);
  });
});

describe("seat grants", () => {
  it("a valid grant passes studio, seats, source, the reason and a future expiry as the END of that UTC day", async () => {
    const out = await grantSeatsAction(form({ studioId: STUDIO, seats: "2", source: "custom_agreed", reason: SECRET, expiresAt: future() }));
    expect(out).toEqual({ ok: true, message: "Seats granted." });
    const [, args] = S.calls[0] as [string, { studioId: string; seats: number; source: string; reason: string; expiresAt: string }];
    expect(args).toMatchObject({ studioId: STUDIO, seats: 2, source: "custom_agreed", reason: SECRET });
    expect(args.expiresAt.endsWith("T23:59:59.000Z")).toBe(true);
  });
  it("a reason is required, trimmed, and at most 500 characters; seats 1 to 50; a known source; a future date", async () => {
    const base = { studioId: STUDIO, seats: "1", source: "pilot", reason: "ok" };
    for (const bad of <Record<string, string>[]>[{ reason: "" }, { reason: "   " }, { reason: "x".repeat(501) }, { seats: "0" }, { seats: "51" }, { seats: "1.5" }, { seats: "abc" }, { source: "free" }, { source: "" }, { expiresAt: "2001-01-01" }, { expiresAt: "tomorrow" }]) {
      expect(await grantSeatsAction(form({ ...base, ...bad })), JSON.stringify(bad)).toMatchObject({ ok: false });
    }
    expect(S.calls).toEqual([]);
  });
  it("the reason is never echoed back in a notice, whatever the outcome", async () => {
    const outcomes = [
      await grantSeatsAction(form({ studioId: STUDIO, seats: "1", source: "pilot", reason: SECRET })),
      await revokeSeatsAction(form({ seatId: SEAT, reason: SECRET })),
    ];
    for (const o of outcomes) expect(JSON.stringify(o)).not.toContain(SECRET);
  });
});

describe("a grant that arrives twice carries the form's one operation key", () => {
  const KEY = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  it("passes the key to the database command, lower-cased, and refuses a missing or malformed key before any command runs", async () => {
    const base = { studioId: STUDIO, seats: "1", source: "pilot", reason: "pilot seat" };
    for (const bad of [undefined, "", "not-a-uuid", `${KEY}x`]) {
      const f = form(bad === undefined ? base : { ...base, operationKey: bad });
      if (bad === undefined) f.delete("operationKey");
      expect(await grantSeatsAction(f), String(bad)).toEqual({ ok: false, message: "Reload the page and try again." });
    }
    expect(S.calls).toEqual([]);
    expect(await grantSeatsAction(form({ ...base, operationKey: KEY.toUpperCase() }))).toEqual({ ok: true, message: "Seats granted." });
    expect((S.calls[0] as [string, { operationKey: string }])[1].operationKey).toBe(KEY);
  });
  it("the same key twice is sent twice (the database makes it one grant); the action keeps no memory of its own", async () => {
    const f = () => form({ studioId: STUDIO, seats: "1", source: "pilot", reason: "pilot seat", operationKey: KEY });
    await grantSeatsAction(f());
    await grantSeatsAction(f());
    expect(S.calls.filter((c) => c[0] === "grant")).toHaveLength(2);
  });
});

describe("revoking", () => {
  it("needs a reason, and says how many receptionists are now over the limit without deleting anything", async () => {
    expect(await revokeSeatsAction(form({ seatId: SEAT, reason: "" }))).toMatchObject({ ok: false });
    expect(S.calls).toEqual([]);
    const out = await revokeSeatsAction(form({ seatId: SEAT, reason: "agreed end" }));
    expect(out.ok).toBe(true);
    expect(out.message).toMatch(/2 receptionists are now over the seat limit/);
    expect(out.message).toMatch(/Nothing was deleted/);
  });
  it("a grant id that is not a uuid is refused before any command", async () => {
    expect(await revokeSeatsAction(form({ seatId: "x", reason: "r" }))).toMatchObject({ ok: false });
    expect(S.calls).toEqual([]);
  });
});
