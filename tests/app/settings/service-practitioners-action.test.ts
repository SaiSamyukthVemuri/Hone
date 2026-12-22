import { beforeEach, describe, expect, it, vi } from "vitest";
const STUDIO = "11111111-1111-4111-8111-111111111111";
const OTHER_STUDIO = "99999999-9999-4999-8999-999999999999";
const OWNER = "22222222-2222-4222-8222-222222222222";
const ANA = "33333333-3333-4333-8333-333333333333";
const BEA = "44444444-4444-4444-8444-444444444444";
const INACTIVE = "55555555-5555-4555-8555-555555555555";
const FOREIGN_PRACTITIONER = "66666666-6666-4666-8666-666666666666";
const SERVICE = "77777777-7777-4777-8777-777777777777";
const FOREIGN_SERVICE = "88888888-8888-4888-8888-888888888888";
const s = vi.hoisted(() => ({
  role: "owner" as "owner" | "practitioner",
  rpcResult: "ok" as string,
  rpcError: null as null | { code: string; message: string },
  failOnCall: -1,
  filler: 0,
  rpc: vi.fn(),
  adminFactory: vi.fn(),
  revalidated: [] as string[],
}));
const SERVICES = [
  { id: SERVICE, studio_id: STUDIO },
  { id: FOREIGN_SERVICE, studio_id: OTHER_STUDIO },
];
const PRACTITIONERS = [
  { id: OWNER, studio_id: STUDIO, active: true, role: "owner" },
  { id: ANA, studio_id: STUDIO, active: true, role: "practitioner" },
  { id: BEA, studio_id: STUDIO, active: true, role: "practitioner" },
  { id: INACTIVE, studio_id: STUDIO, active: false, role: "practitioner" },
  { id: FOREIGN_PRACTITIONER, studio_id: OTHER_STUDIO, active: true, role: "practitioner" },
];
vi.mock("next/cache", () => ({ revalidatePath: (p: string) => { s.revalidated.push(p); } }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({
    practitioner: { id: s.role === "owner" ? OWNER : ANA, role: s.role, active: true },
    studio: { id: STUDIO },
  }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) => {
      const filters: Array<[string, unknown]> = [];
      let range: [number, number] | null = null;
      const filler = () => Array.from({ length: s.filler }, (_, i) => ({
        id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`, studio_id: STUDIO, active: true, role: "practitioner",
      }));
      const rows = () => (table === "services" ? SERVICES : table === "practitioners" ? [...filler(), ...PRACTITIONERS] : [])
        .filter((r) => filters.every(([k, v]) => (r as Record<string, unknown>)[k] === v));
      const capped = () => {
        const all = rows();
        const [from, to] = range ?? [0, all.length - 1];
        return all.slice(from, Math.min(to + 1, from + 1000));
      };
      const q = {
        select: () => q,
        eq: (k: string, v: unknown) => { filters.push([k, v]); return q; },
        order: () => q,
        range: (from: number, to: number) => { range = [from, to]; return q; },
        maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
        then: (resolve: (v: unknown) => unknown) => Promise.resolve({ data: capped(), error: null }).then(resolve),
      };
      return q;
    },
  }),
}));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => {
    s.adminFactory();
    return { rpc: s.rpc };
  },
}));
import { setServicePractitionersAction } from "@/app/(app)/settings/services/practitioner-actions";
const fillerIds = () => Array.from({ length: s.filler }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`);
const shownByDefault = () => [...fillerIds(), OWNER, ANA, BEA];
function form(serviceId: string, ids: string[], extra: Record<string, string> = {}, shown = shownByDefault()) {
  const fd = new FormData();
  for (const id of shown) fd.append("shown_practitioner_id", id);
  fd.set("service_id", serviceId);
  for (const id of ids) fd.append("practitioner_id", id);
  for (const [k, v] of Object.entries(extra)) fd.set(k, v);
  return fd;
}
function rpcCalls() {
  return (s.rpc.mock.calls as unknown as Array<[string, Record<string, unknown>]>).map(([fn, args]): Record<string, unknown> => ({ fn, ...args }));
}
beforeEach(() => {
  s.role = "owner";
  s.rpcResult = "ok";
  s.rpcError = null;
  s.failOnCall = -1;
  s.filler = 0;
  s.revalidated = [];
  s.adminFactory.mockReset();
  s.rpc.mockReset();
  let n = 0;
  s.rpc.mockImplementation(async () => {
    const call = n++;
    if (call === s.failOnCall) return { data: null, error: s.rpcError ?? { code: "40001", message: "private detail" } };
    return { data: s.rpcResult, error: null };
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
});
describe("owner allowed", () => {
  it("replaces the whole set in one locked command, with server-derived ids", async () => {
    const r = await setServicePractitionersAction(form(SERVICE, [OWNER, ANA], { studio_id: OTHER_STUDIO, actor_practitioner_id: ANA }));
    expect(r).toEqual({ ok: true });
    expect(rpcCalls()).toEqual([
      { fn: "set_service_practitioners_locked", p_studio_id: STUDIO, p_actor_practitioner_id: OWNER, p_service_id: SERVICE, p_practitioner_ids: [OWNER, ANA], p_shown_practitioner_ids: [OWNER, ANA, BEA] },
    ]);
    expect(s.revalidated).toContain("/settings/services");
  });
  it("accepts practitioners past the 1,000-row page boundary", async () => {
    s.filler = 1000;
    const r = await setServicePractitionersAction(form(SERVICE, [OWNER, ANA, BEA]));
    expect(r).toEqual({ ok: true });
    expect(rpcCalls()[0].p_practitioner_ids).toEqual([OWNER, ANA, BEA]);
  });
  it("never calls the per-practitioner writer", async () => {
    await setServicePractitionersAction(form(SERVICE, [OWNER, ANA, BEA]));
    expect(rpcCalls().map((c) => c.fn)).toEqual(["set_service_practitioners_locked"]);
  });
  it("a duplicated id is sent once", async () => {
    await setServicePractitionersAction(form(SERVICE, [OWNER, ANA, ANA]));
    expect(rpcCalls()[0].p_practitioner_ids).toEqual([OWNER, ANA]);
  });
  it("a database error saves nothing, says so, and leaks no database text", async () => {
    s.failOnCall = 0;
    const r = await setServicePractitionersAction(form(SERVICE, [OWNER, ANA]));
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toMatch(/nothing was changed/i);
      expect(r.error).not.toContain("private detail");
    }
    expect(s.rpc).toHaveBeenCalledTimes(1);
  });
  it.each([
    ["not_authorized", /only the studio owner/i],
    ["invalid_service", /no longer available/i],
    ["invalid_practitioner", /no longer active/i],
    ["owner_required", /^Keep every owner: online bookings may be assigned to an owner\.$/],
    ["empty_selection", /at least one practitioner/i],
    ["team_changed", /team changed.*nothing was saved/i],
    ["something_new", /nothing was changed/i],
  ])("a %s refusal from the command is shown as fixed copy", async (code, copy) => {
    s.rpcResult = code;
    const r = await setServicePractitionersAction(form(SERVICE, [OWNER, ANA]));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(copy);
    expect(s.rpc).toHaveBeenCalledTimes(1);
  });
});
describe("refused before any service-role client exists", () => {
  const refusals: Array<[string, () => FormData, (() => void)?]> = [
    ["a practitioner (not the owner)", () => form(SERVICE, [OWNER, ANA]), () => { s.role = "practitioner"; }],
    ["another studio's service", () => form(FOREIGN_SERVICE, [OWNER, ANA])],
    ["another studio's practitioner", () => form(SERVICE, [OWNER, FOREIGN_PRACTITIONER])],
    ["an inactive practitioner", () => form(SERVICE, [OWNER, INACTIVE])],
    ["an empty selection", () => form(SERVICE, [])],
    ["a non-UUID service id", () => form("not-a-uuid", [OWNER])],
    ["a non-UUID id in the list of who was shown", () => form(SERVICE, [OWNER, ANA], {}, [OWNER, ANA, BEA, "x"])],
    ["a non-UUID practitioner id", () => form(SERVICE, [OWNER, "x' or 1=1"])],
    ["removing the studio owner (public booking assigns the owner)", () => form(SERVICE, [ANA])],
  ];
  it.each(refusals)("%s", async (_label, make, arrange) => {
    arrange?.();
    const r = await setServicePractitionersAction(make());
    expect(r.ok).toBe(false);
    expect(s.adminFactory).not.toHaveBeenCalled();
    expect(s.rpc).not.toHaveBeenCalled();
  });
  it("a page that never showed a newly added practitioner cannot remove them", async () => {
    for (const shown of [[OWNER, ANA], []]) {
      const r = await setServicePractitionersAction(form(SERVICE, [OWNER, ANA], {}, shown));
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error).toMatch(/team changed/i);
    }
    expect(s.rpc).not.toHaveBeenCalled();
    const current = form(SERVICE, [OWNER, ANA]);
    expect(await setServicePractitionersAction(current)).toEqual({ ok: true });
  });
  it("a practitioner is told only the owner can change services", async () => {
    s.role = "practitioner";
    const r = await setServicePractitionersAction(form(SERVICE, [OWNER, ANA]));
    expect(r).toEqual({ ok: false, error: "Only the studio owner can change services." });
  });
});
