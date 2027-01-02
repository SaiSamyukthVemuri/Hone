import { beforeEach, describe, expect, it, vi } from "vitest";

const MINE = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const s = vi.hoisted(() => ({
  identity: "owner" as "owner" | "practitioner" | "anonymous" | "switched",
  identityReads: 0,
  visitFails: false,
  splitFails: false,
  reads: [] as Array<[string, string, string]>,
}));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => false }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => {
    s.identityReads += 1;
    if (s.identity === "anonymous") throw Object.assign(new Error("NEXT_REDIRECT"), { digest: "NEXT_REDIRECT;push;/login;307;" });
    if (s.identity === "switched") throw new Error("studio-switched");
    return { practitioner: { id: "p", role: s.identity }, studio: { id: "studio-mine", timezone: "UTC" } };
  },
}));
const owns = (studioId: string, id: string) => studioId === "studio-mine" && id === MINE;
vi.mock("@/lib/billing/quick-checkout", () => ({
  resolveQuickCheckoutContext: async (a: { studioId: string; appointmentId: string }) => {
    s.reads.push(["visit", a.studioId, a.appointmentId]);
    if (s.visitFails) throw new Error("visit");
    return owns(a.studioId, a.appointmentId)
      ? { ok: true, sessionId: "s", clientId: "c", settlement: { appointmentId: MINE, quotedAmountCents: 9000 } }
      : { ok: false, reason: "Appointment not found in this studio.", clientId: null, settlement: null };
  },
}));
vi.mock("@/lib/billing/visit-payments", () => ({
  splitPaymentsEnabled: async () => true,
  loadVisitLedger: async (studioId: string, id: string) => {
    s.reads.push(["split", studioId, id]);
    if (s.splitFails) throw new Error("split");
    return { ok: true, ledger: { bill: owns(studioId, id) ? { id: "b", totalCents: 4000, currency: "cad" } : null, cards: [], externals: [], refunds: [] } };
  },
}));
import { getQuickCheckoutContextAction, loadQuickCheckoutAction } from "@/app/(app)/quick-checkout-actions";
import { getSplitStateAction } from "@/app/(app)/visit-payment-actions";

const OFF = { enabled: false, state: null };
const load = loadQuickCheckoutAction;

beforeEach(() => Object.assign(s, { identity: "owner", identityReads: 0, visitFails: false, splitFails: false, reads: [] }));

describe("what opening checkout reads for a visit", () => {
  it("gives the owner the visit and its split bill", async () => {
    expect(await load(MINE)).toMatchObject({
      context: { ok: true, isOwner: true, sessionId: "s", settlement: { quotedAmountCents: 9000 } },
      split: { enabled: true, state: { ledger: { bill: { totalCents: 4000 } } } },
    });
  });

  it.each([["owner", MINE], ["owner", OTHER], ["owner", "nope"], ["practitioner", MINE]] as const)(
    "gives the %s the same answer as the two requests an older browser still sends (%s)", async (identity, id) => {
      s.identity = identity;
      expect(await load(id)).toEqual({ context: await getQuickCheckoutContextAction(id), split: await getSplitStateAction(id) });
    });

  it("checks who is asking once for each part", async () => {
    await load(MINE);
    expect(s.identityReads).toBe(2);
  });

  it("keeps the visit when only the split part fails", async () => {
    s.splitFails = true;
    expect(await load(MINE)).toMatchObject({ context: { ok: true, settlement: { quotedAmountCents: 9000 } }, split: OFF });
  });

  it("fails as a whole when the visit part fails", async () => {
    s.visitFails = true;
    await expect(load(MINE)).rejects.toThrow("visit");
  });

  it("sends a signed-out visitor to sign in and reads nothing", async () => {
    s.identity = "anonymous";
    await expect(load(MINE)).rejects.toMatchObject({ digest: expect.stringContaining("/login") });
    expect(s.reads).toEqual([]);
  });

  it("refuses a tab opened for another studio and reads nothing", async () => {
    s.identity = "switched";
    await expect(load(MINE)).rejects.toThrow("studio-switched");
    expect(s.reads).toEqual([]);
  });

  it("refuses a practitioner who is not the owner and reads nothing", async () => {
    s.identity = "practitioner";
    expect(await load(MINE)).toEqual({
      context: { ok: false, reason: "Only the studio owner can take payment.", clientId: null, settlement: null, isOwner: false },
      split: OFF,
    });
    expect(s.reads).toEqual([]);
  });

  it("gives no figures for another studio's visit, and asks only inside the signed-in studio", async () => {
    const out = await load(OTHER);
    expect(out.context).toMatchObject({ ok: false, reason: "Appointment not found in this studio.", settlement: null });
    expect(out.split.state?.ledger.bill).toBeNull();
    expect(s.reads).toEqual(expect.arrayContaining([["visit", "studio-mine", OTHER], ["split", "studio-mine", OTHER]]));
    expect(s.reads.every(([, studio]) => studio === "studio-mine")).toBe(true);
  });

  it("does not read a split bill for an id that is not a visit id", async () => {
    expect((await load("nope")).split).toEqual(OFF);
    expect(s.reads.map(([part]) => part)).toEqual(["visit"]);
  });
});
