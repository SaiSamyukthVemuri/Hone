import { replayPair } from "../../helpers/replay";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
const S = vi.hoisted(() => ({ user: null as null | { id: string; email: string | null }, admins: ["op@example.invalid"], calls: [] as unknown[][] }));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser: async () => ({ data: { user: S.user } }) } }) }));
vi.mock("@/lib/admin", () => ({ isAdmin: (u: { email?: string | null } | null | undefined) => !!u?.email && S.admins.includes(u.email) }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => { throw new Error("no real client"); } }));
vi.mock("@/lib/rollouts/admin-commands", async (orig) => {
  const real = await orig<typeof import("@/lib/rollouts/admin-commands")>();
  return {
    ...real,
    setRolloutMode: vi.fn(async (...a: unknown[]) => { S.calls.push(["set", ...a]); return { kind: "ok", value: "changed" }; }),
    addPilotStudio: vi.fn(async (...a: unknown[]) => { S.calls.push(["add", ...a]); return { kind: "ok", value: "added" }; }),
    removePilotStudio: vi.fn(async (...a: unknown[]) => { S.calls.push(["remove", ...a]); return { kind: "ok", value: "removed" }; }),
    logBlockedAttempt: vi.fn(async (...a: unknown[]) => { S.calls.push(["blocked", ...a]); }),
  };
});
import { addPilotStudioAction, removePilotStudioAction, setRolloutModeAction } from "@/app/admin/rollouts/actions";
const form = (o: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.set(k, v); return f; };
const ADMIN = { id: "11111111-1111-4111-8111-111111111111", email: "op@example.invalid" };
const STUDIO = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
beforeEach(() => { S.user = ADMIN; S.calls = []; });
describe("the actor is taken from the authenticated session AFTER isAdmin, never from arguments or form data", () => {
  it("a form that carries actor-looking fields is ignored: the command gets the SESSION's id and email", async () => {
    await setRolloutModeAction(form({ key: "front_desk", mode: "pilot", actorEmail: "attacker@example.invalid", actor_user_id: "ffffffff-ffff-4fff-8fff-ffffffffffff", email: "x@y.z", userId: "evil" }));
    await addPilotStudioAction(form({ key: "front_desk", studioId: STUDIO, actorEmail: "attacker@example.invalid", userId: "evil" }));
    await removePilotStudioAction(form({ key: "front_desk", studioId: STUDIO, actorEmail: "attacker@example.invalid", userId: "evil" }));
    expect(S.calls).toHaveLength(3);
    for (const c of S.calls) expect(c.find((x) => typeof x === "object" && x !== null && "userId" in (x as object))).toEqual({ userId: ADMIN.id, email: ADMIN.email });
  });
  it("source: the actions read only mode, confirm and studioId from the form, and the actor only from getUser", () => {
    const src = readFileSync("app/admin/rollouts/actions.ts", "utf8").replace(/\/\/.*$/gm, "");
    expect([...src.matchAll(/formData\.get\("(\w+)"\)/g)].map((m) => m[1]).sort()).toEqual(["key", "key", "key", "mode", "studioId", "studioId"]);
    expect(src.match(/auth\.getUser\(\)/g)?.length).toBe(1);
    expect(src).not.toMatch(/formData\.(getAll|entries|keys)|Object\.fromEntries/);
  });
  it("every action goes through the authorize helper before any command", () => {
    const src = readFileSync("app/admin/rollouts/actions.ts", "utf8");
    for (const n of ["setRolloutModeAction", "addPilotStudioAction", "removePilotStudioAction"]) {
      const body = src.slice(src.indexOf(`export async function ${n}`));
      expect(body.indexOf("await authorize(")).toBeGreaterThan(-1);
      expect(body.indexOf("await authorize(")).toBeLessThan(body.search(/await (setRolloutMode|addPilotStudio|removePilotStudio)\(/));
    }
  });
});
describe("blocked callers", () => {
  it("a signed-in NON-admin: refused, logged by user id only, and no command runs", async () => {
    S.user = { id: "22222222-2222-4222-8222-222222222222", email: "someone@example.invalid" };
    for (const r of [await setRolloutModeAction(form({ mode: "all", confirm: "ALL STUDIOS" })), await addPilotStudioAction(form({ studioId: STUDIO })), await removePilotStudioAction(form({ studioId: STUDIO }))]) expect(r).toEqual({ ok: false, message: "Not authorized." });
    expect(S.calls.map((c) => c[0])).toEqual(["blocked", "blocked", "blocked"]);
    for (const c of S.calls) expect(JSON.stringify(c)).not.toContain("someone@example.invalid");
  });
  it("no session: refused and NOTHING is written or logged", async () => {
    S.user = null;
    expect(await setRolloutModeAction(form({ mode: "all", confirm: "ALL STUDIOS" }))).toEqual({ ok: false, message: "Not authorized." });
    expect(S.calls).toEqual([]);
  });
  it("an admin-listed user with no email on the session is refused (no email to record)", async () => {
    S.user = { id: ADMIN.id, email: null };
    expect((await setRolloutModeAction(form({ mode: "pilot" }))).ok).toBe(false);
    expect(S.calls.every((c) => c[0] === "blocked")).toBe(true);
  });
});
describe("what the ACTION accepts", () => {
  const key = "front_desk";
  const actor = { userId: ADMIN.id, email: ADMIN.email };
  it("Front Desk is sent under its own key, with the session's actor", async () => {
    expect((await setRolloutModeAction(form({ key, mode: "pilot" }))).ok).toBe(true);
    expect((await setRolloutModeAction(form({ key, mode: "off" }))).ok).toBe(true);
    expect((await addPilotStudioAction(form({ key, studioId: STUDIO }))).ok).toBe(true);
    expect((await removePilotStudioAction(form({ key, studioId: STUDIO }))).ok).toBe(true);
    expect(S.calls).toEqual([["set", key, "pilot", actor], ["set", key, "off", actor], ["add", key, STUDIO, actor], ["remove", key, STUDIO, actor]]);
  });
  it("All and unknown modes are refused, and no command runs", async () => {
    for (const mode of ["all", "sometimes", "PILOT", "", "off,pilot"]) expect(await setRolloutModeAction(form({ key, mode, confirm: "ALL STUDIOS" })), mode).toEqual({ ok: false, message: "This rollout can only be Off or Pilot." });
    expect(S.calls).toEqual([]);
  });
  it("a studio id must be a plain uuid", async () => {
    for (const studioId of ["", "not-an-id", `${STUDIO}'; drop table x;--`, "all"]) {
      expect((await addPilotStudioAction(form({ key, studioId }))).ok, studioId).toBe(false);
      expect((await removePilotStudioAction(form({ key, studioId }))).ok, studioId).toBe(false);
    }
    expect(S.calls).toEqual([]);
  });
  it("a missing key, or one outside the list, is refused before any command: also what every studio has since 0575", async () => {
    for (const k of <Record<string, string>[]>[{}, { key: "" }, { key: "FRONT_DESK" }, { key: "charting_new_view_xcell" }, { key: "machine_switches" }, { key: "studio_taxes" }]) {
      expect(await setRolloutModeAction(form({ ...k, mode: "off" })), JSON.stringify(k)).toEqual({ ok: false, message: "Choose a rollout from the list." });
      expect((await addPilotStudioAction(form({ ...k, studioId: STUDIO }))).ok).toBe(false);
      expect((await removePilotStudioAction(form({ ...k, studioId: STUDIO }))).ok).toBe(false);
    }
    expect(S.calls).toEqual([]);
  });
});
describe("gates and render path", () => {
  it("the layout, the page and every action each check admin", () => {
    expect(readFileSync("app/admin/layout.tsx", "utf8")).toMatch(/isAdmin\(user\)/);
    expect(readFileSync("app/admin/rollouts/page.tsx", "utf8")).toContain("await requirePlatformAdmin()");
    expect(readFileSync("app/admin/rollouts/actions.ts", "utf8").match(/isAdmin\(/g)?.length).toBe(1);
  });
  it("the page shows no studio id, owner email or machine data (names only; an id only in a hidden form value)", () => {
    const page = readFileSync("app/admin/rollouts/page.tsx", "utf8");
    expect(page.replace(/\/\/.*$/gm, '')).not.toMatch(/owner_email|studio_machines|from\(\"clients\"\)|>\s*\{(p|s)\.(studio_)?id\}|\{p\.studio_id\} </);
    expect(page).toMatch(/\.select\("id, name"\)/);
  });
});

it("[seed 6605] concurrent pilot commands distinguish winners from unchanged state", async () => {
  const commands = await import("@/lib/rollouts/admin-commands");
  const input = () => form({ key: "front_desk", mode: "pilot", studioId: STUDIO });
  for (const [action, command, changed, repeated, feedback] of [
    [setRolloutModeAction, commands.setRolloutMode, "changed", "unchanged", "Already set."],
    [addPilotStudioAction, commands.addPilotStudio, "added", "exists", "Already in the pilot."],
    [removePilotStudioAction, commands.removePilotStudio, "removed", "absent", "It was not in the pilot."],
  ] as const) {
    const mock = vi.mocked(command);
    mock.mockClear();
    mock.mockResolvedValueOnce({ kind: "ok", value: changed }).mockResolvedValueOnce({ kind: "ok", value: repeated });
    const results = await replayPair(() => action(input()));
    expect(results.every(result => result.ok)).toBe(true);
    expect(results.filter(result => result.message === feedback)).toHaveLength(1);
    expect(mock).toHaveBeenCalledTimes(2);
    expect(mock.mock.calls[0]).toEqual(mock.mock.calls[1]);
  }
});
