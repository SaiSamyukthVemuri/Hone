import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Hone Admin -> Studios -> [Studio] -> Front Desk (0420). The page's server action, the typed reading of the database's answer, the confirmation
// words, and the change history. The database behaviour itself is proved in tests/db/front-desk-studio-control.db.test.ts.

const S = vi.hoisted(() => ({
  user: null as null | { id: string; email: string | null },
  admins: ["op@example.invalid"],
  rpc: [] as unknown[][],
  answer: { data: null as unknown, error: null as unknown },
  revalidated: [] as string[],
}));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: (p: string) => S.revalidated.push(p) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser: async () => ({ data: { user: S.user } }) } }) }));
vi.mock("@/lib/admin", () => ({ isAdmin: (u: { email?: string | null } | null | undefined) => !!u?.email && S.admins.includes(u.email) }));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({ rpc: async (...a: unknown[]) => { S.rpc.push(a); return S.answer; } }),
}));

import { setStudioFrontDeskFromStudioPage } from "@/app/admin/studios/[id]/front-desk/actions";
import { confirmCopy, FrontDeskControl } from "@/app/admin/studios/[id]/front-desk/FrontDeskControl";
import { parseStudioFrontDeskAnswer, safeNotice, setStudioFrontDesk, switchedOffNotice, otherStudiosListedNotice } from "@/lib/rollouts/front-desk-admin";
import { parseFrontDeskKey, summarizeFrontDeskHistory, type FrontDeskAuditRow } from "@/lib/rollouts/studio-front-desk";

const ADMIN = { id: "11111111-1111-4111-8111-111111111111", email: "op@example.invalid" };
const STUDIO = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const db = (status: string, o: Record<string, number> = {}) => ({
  status, seat_limit: 3, seats_active: 0, seats_reserved: 0, invitations_revoked: 0, ...o,
});
const form = (o: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.set(k, v); return f; };
const act = (o: Record<string, string>) => setStudioFrontDeskFromStudioPage(form(o));

beforeEach(() => {
  S.user = ADMIN;
  S.rpc = [];
  S.revalidated = [];
  S.answer = { data: db("enabled"), error: null };
});

describe("the server action", () => {
  it("a signed-in non-admin, a session without an email, and no session: refused before any command", async () => {
    for (const user of [{ id: "22222222-2222-4222-8222-222222222222", email: "someone@example.invalid" }, { id: ADMIN.id, email: null }, null]) {
      S.user = user;
      expect(await act({ studioId: STUDIO, on: "true", seatLimit: "3" })).toEqual({ ok: false, message: "Not authorized." });
    }
    expect(S.rpc).toEqual([]);
  });

  it("sends exactly the studio, on/off, the seat limit and the SESSION's actor, whatever else the form carries", async () => {
    await act({ studioId: STUDIO.toUpperCase(), on: "true", seatLimit: "4", actorEmail: "attacker@example.invalid", userId: "evil", p_on: "false" });
    expect(S.rpc).toEqual([["admin_set_studio_front_desk", {
      p_studio_id: STUDIO, p_on: true, p_seat_limit: 4, p_actor_user_id: ADMIN.id, p_actor_email: ADMIN.email,
    }]]);
    S.rpc = [];
    S.answer = { data: db("disabled"), error: null };
    await act({ studioId: STUDIO, on: "false", seatLimit: "9" });
    expect(S.rpc).toEqual([["admin_set_studio_front_desk", {
      p_studio_id: STUDIO, p_on: false, p_seat_limit: null, p_actor_user_id: ADMIN.id, p_actor_email: ADMIN.email,
    }]]);
  });

  it("a bad studio id, on/off or seat limit is refused before any command", async () => {
    expect(await act({ studioId: "not-a-uuid", on: "true", seatLimit: "3" })).toMatchObject({ ok: false });
    expect(await act({ studioId: STUDIO, on: "maybe", seatLimit: "3" })).toEqual({ ok: false, message: "Choose on or off." });
    for (const seatLimit of ["", "0", "51", "3.5", "-1", "1e1", " 3", "100"]) {
      expect(await act({ studioId: STUDIO, on: "true", seatLimit })).toEqual({ ok: false, message: "Seats must be a whole number from 1 to 50." });
    }
    expect(await act({ studioId: STUDIO, on: "true" })).toMatchObject({ ok: false });
    expect(S.rpc).toEqual([]);
  });

  it("says what the database did, in plain words, and refreshes the three admin pages after a change", async () => {
    const cases: [unknown, string, Record<string, string>][] = [
      [db("enabled", { seat_limit: 1 }), "Front Desk is on for this studio, with 1 receptionist seat.", { on: "true", seatLimit: "1" }],
      [db("seat_limit_set", { seat_limit: 5 }), "Seat limit saved: 5 receptionist seats.", { on: "true", seatLimit: "5" }],
      [db("disabled", { invitations_revoked: 1 }), "Front desk switched off for this studio. 1 pending receptionist invitation was cancelled.", { on: "false" }],
      [db("disabled"), "Front desk switched off for this studio.", { on: "false" }],
    ];
    for (const [data, message, o] of cases) {
      S.answer = { data, error: null };
      S.revalidated = [];
      expect(await act({ studioId: STUDIO, ...o })).toEqual({ ok: true, message });
      expect(S.revalidated.sort()).toEqual(["/admin/front-desk", `/admin/studios/${STUDIO}`, `/admin/studios/${STUDIO}/front-desk`]);
    }
  });

  it("unchanged says nothing needed changing; it refreshes nothing", async () => {
    S.answer = { data: db("unchanged", { seat_limit: 2 }), error: null };
    expect(await act({ studioId: STUDIO, on: "true", seatLimit: "2" })).toEqual({ ok: true, message: "Nothing to change: Front Desk is already on with 2 receptionist seats." });
    expect(await act({ studioId: STUDIO, on: "false" })).toEqual({ ok: true, message: "Nothing to change: Front Desk is already off." });
    expect(S.revalidated).toEqual([]);
  });

  it("another studio still listed while the key is off: nothing changed, it says why, and the page links to the list", async () => {
    S.answer = { data: { ...db("other_studios_listed", { seat_limit: 0 }), other_studios: 2 }, error: null };
    const r = await act({ studioId: STUDIO, on: "true", seatLimit: "3" });
    expect(r).toEqual({ ok: false, message: otherStudiosListedNotice(2), otherStudiosListed: true });
    expect(r.message).toMatch(/^Nothing changed\..*2 other studios are still on its list/);
  });

  it("refused says nothing changed; unknown never does, and refreshes; an unknown studio says so", async () => {
    S.answer = { data: null, error: { code: "23514", message: "front desk: seat limit" } };
    expect(await act({ studioId: STUDIO, on: "true", seatLimit: "3" })).toEqual({ ok: false, message: "That was refused. Nothing changed." });
    for (const answer of [{ data: null, error: { code: "57014", message: "timeout" } }, { data: { status: "sideways" }, error: null }]) {
      S.answer = answer;
      S.revalidated = [];
      const r = await act({ studioId: STUDIO, on: "false" });
      expect(r.ok).toBe(false);
      expect(r.message).toMatch(/UNKNOWN/);
      expect(r.message).not.toMatch(/nothing changed/i);
      expect(S.revalidated.length).toBe(3);
    }
    S.answer = { data: db("not_found", { seat_limit: 0 }), error: null };
    expect(await act({ studioId: STUDIO, on: "true", seatLimit: "3" })).toEqual({ ok: false, message: "That studio was not found." });
  });

  it("source: authorizes before the command, reads only its three fields, and never takes the actor from the form", () => {
    const src = readFileSync("app/admin/studios/[id]/front-desk/actions.ts", "utf8").replace(/\/\/.*$/gm, "");
    expect([...src.matchAll(/formData\.get\("(\w+)"\)/g)].map((m) => m[1]).sort()).toEqual(["on", "seatLimit", "studioId"]);
    expect(src).not.toMatch(/formData\.(getAll|entries|keys)|Object\.fromEntries/);
    expect(src.indexOf("isAdmin(")).toBeGreaterThan(-1);
    expect(src.indexOf("isAdmin(")).toBeLessThan(src.indexOf("await setStudioFrontDesk("));
    expect(src).toMatch(/const actor = \{ userId: user\.id, email: user\.email \}/);
  });
});

describe("reading the database's answer", () => {
  it("reads every status, and treats anything else as UNKNOWN", async () => {
    expect(parseStudioFrontDeskAnswer(db("enabled"))).toEqual({ status: "enabled", seatLimit: 3, seatsActive: 0, seatsReserved: 0, invitationsRevoked: 0, otherStudios: 0 });
    expect(parseStudioFrontDeskAnswer({ ...db("other_studios_listed"), other_studios: 1 })?.otherStudios).toBe(1);
    for (const bad of [
      null, [], "enabled", { ...db("enabled"), status: "on" }, { ...db("enabled"), seat_limit: -1 }, { ...db("enabled"), seats_active: 1.5 },
      { ...db("enabled"), invitations_revoked: undefined }, db("other_studios_listed"), { ...db("other_studios_listed"), other_studios: 0 },
    ]) expect(parseStudioFrontDeskAnswer(bad)).toBeNull();
    const rpc = vi.fn(async () => ({ data: { status: "enabled" }, error: null }));
    expect(await setStudioFrontDesk({ studioId: STUDIO, on: true, seatLimit: 1 }, { userId: ADMIN.id, email: ADMIN.email }, rpc)).toEqual({ kind: "unknown" });
    const thrown = vi.fn(async () => { throw new Error("network"); });
    expect(await setStudioFrontDesk({ studioId: STUDIO, on: true, seatLimit: 1 }, { userId: ADMIN.id, email: ADMIN.email }, thrown)).toEqual({ kind: "unknown" });
  });

  it("the /admin/front-desk notice shows the counted sentences only when they rebuild exactly", () => {
    expect(safeNotice(switchedOffNotice(3), true)).toBe(switchedOffNotice(3));
    expect(safeNotice(otherStudiosListedNotice(1), false)).toBe(otherStudiosListedNotice(1));
    expect(safeNotice(otherStudiosListedNotice(1).replace("Admin > Front desk", "evil.example"), false)).toBe("That did not go through.");
    expect(safeNotice("Front desk switched off for this studio. 3 pending receptionist invitations were cancelled. Call 555", true)).toBe("Done.");
  });
});

describe("the confirmation names the studio, the number, and what happens", () => {
  const base = { studioId: STUDIO, studioName: "Synthetic Studio", on: false, seatLimit: 0, seatsActive: 0, seatsReserved: 0 };

  it("turning on", () => {
    expect(confirmCopy(base, { on: true, seats: 2 })).toMatchObject({
      title: "Turn on Front Desk for Synthetic Studio?",
      description: "Synthetic Studio gets Front Desk with 2 receptionist seats. The owner can then invite receptionists in Settings → Team, up to 2 at a time. No other studio changes.",
      tone: "default",
    });
    expect(confirmCopy(base, { on: true, seats: 1 }).description).toContain("with 1 receptionist seat.");
  });

  it("turning off says what happens to signed-in receptionists and to pending invitations", () => {
    const c = confirmCopy({ ...base, on: true, seatLimit: 3, seatsActive: 2, seatsReserved: 1 }, { on: false });
    expect(c.title).toBe("Turn off Front Desk for Synthetic Studio?");
    expect(c.tone).toBe("danger");
    expect(c.description).toBe(
      "Receptionists who are signed in are stopped at their next action, and none can open Front Desk for Synthetic Studio. " +
      "They stay on the studio's team and can use Front Desk again if it is turned back on. " +
      "1 pending receptionist invitation will be cancelled; the owner can invite again after Front Desk is turned back on. No other studio changes.",
    );
    expect(confirmCopy({ ...base, on: true, seatsReserved: 0 }, { on: false }).description).toContain("0 pending receptionist invitations will be cancelled");
  });

  it("a lower seat limit says how many would be over it, or how many invitations would wait", () => {
    const on = { ...base, on: true, seatLimit: 4, seatsActive: 3, seatsReserved: 1 };
    expect(confirmCopy(on, { on: true, seats: 1 }).description).toBe(
      "Synthetic Studio's receptionist seat limit goes from 4 to 1. 2 receptionists would be over the limit and can't use Front Desk until the owner frees a seat. No other studio changes.",
    );
    expect(confirmCopy(on, { on: true, seats: 3 }).description).toContain("1 pending receptionist invitation can't be accepted until a seat is free.");
    expect(confirmCopy(on, { on: true, seats: 6 }).description).toBe("Synthetic Studio's receptionist seat limit goes from 4 to 6. No other studio changes.");
  });

  it("renders the right buttons for each state, at the 44px floor, with no button doing anything before it asks", () => {
    const off = renderToStaticMarkup(createElement(FrontDeskControl, base));
    expect(off).toContain("Turn on Front Desk…");
    expect(off).not.toContain("Turn off Front Desk…");
    expect(off).toContain('value="1"');
    const on = renderToStaticMarkup(createElement(FrontDeskControl, { ...base, on: true, seatLimit: 3 }));
    expect(on).toContain("Save seat limit…");
    expect(on).toContain("Turn off Front Desk…");
    expect(on).toContain('value="3"');
    expect((on.match(/<button/g) ?? []).length).toBe(2);
    for (const html of [off, on]) {
      expect(html).not.toContain("role=\"dialog\"");
      const buttons = html.match(/<button[^>]*>/g) ?? [];
      expect(buttons.length).toBeGreaterThan(0);
      for (const b of buttons) expect(b).toMatch(/min-h-\[44px\]|min-h-11|h-11/);
    }
  });
});

describe("the change history", () => {
  const row = (at: string, action: string, metadata: unknown, target_type = "front_desk", target_id: string | null = STUDIO): FrontDeskAuditRow => ({
    created_at: at, actor_email: "op@example.invalid", target_type, target_id, action, metadata,
  });

  it("one change is one line: the summary row stands for the commands it reused in the same transaction", () => {
    const t = "2031-03-01T10:00:00+00:00";
    const out = summarizeFrontDeskHistory([
      row(t, "platform_rollout_studio_added", {}, "platform_rollout", "front_desk"),
      row(t, "front_desk_seats_granted", { seats: 3 }, "front_desk_seats"),
      row(t, "front_desk_studio_enabled", { seat_limit_before: 0, seat_limit_after: 3 }),
    ]);
    expect(out).toEqual([{ at: t, actorEmail: "op@example.invalid", summary: "Turned on with 3 receptionist seats" }]);
  });

  it("older rows without a summary are shown one by one, newest first; other rollout keys are not Front Desk", () => {
    const out = summarizeFrontDeskHistory([
      row("2031-01-01T00:00:00Z", "platform_rollout_studio_added", {}, "platform_rollout", "front_desk"),
      row("2031-01-02T00:00:00Z", "front_desk_seats_granted", { seats: 2 }, "front_desk_seats"),
      row("2031-01-03T00:00:00Z", "platform_rollout_studio_added", {}, "platform_rollout", "charting"),
      row("2031-01-04T00:00:00Z", "front_desk_studio_seat_limit_set", { seat_limit_before: 2, seat_limit_after: 5 }),
      row("2031-01-05T00:00:00Z", "front_desk_studio_disabled", { invitations_revoked: 2 }),
    ]);
    expect(out.map((e) => e.summary)).toEqual([
      "Turned off; 2 pending receptionist invitations cancelled",
      "Seat limit changed from 2 to 5",
      "2 receptionist seats granted",
      "Turned on",
    ]);
  });

  it("keeps at most the limit, and never shows a grant reason or anything outside the numbers it knows", () => {
    const rows = Array.from({ length: 15 }, (_, i) => row(`2031-02-${String(i + 1).padStart(2, "0")}T00:00:00Z`, "front_desk_seats_revoked", { seats: 1, reason: "synthetic secret" }, "front_desk_seats"));
    const out = summarizeFrontDeskHistory(rows, 10);
    expect(out).toHaveLength(10);
    expect(JSON.stringify(out)).not.toContain("synthetic secret");
  });

  it("reads the shared key fail-closed", () => {
    expect(parseFrontDeskKey([{ mode: "off", studio_id: null, studio_name: null }])).toEqual({ mode: "off", listed: [] });
    expect(parseFrontDeskKey([{ mode: "off", studio_id: STUDIO, studio_name: "A" }])).toEqual({ mode: "off", listed: [{ studioId: STUDIO, name: "A" }] });
    for (const bad of [null, [], [{ mode: "all", studio_id: null }], [{ mode: "off", studio_id: 1 }], [{ mode: "off", studio_id: null }, { mode: "pilot", studio_id: STUDIO }]]) {
      expect(parseFrontDeskKey(bad)).toBeNull();
    }
  });
});
