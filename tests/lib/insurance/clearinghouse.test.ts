import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const live = vi.hoisted(() => ({ value: false }));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => live.value }));

import { checkFrom, commandFor, requestIdFor } from "@/lib/insurance/clearinghouse/apply";
import { simulatorOn } from "@/lib/insurance/clearinghouse/server";
import { simulatedClearinghouse as sim, SIMULATED_MEMBERS } from "@/lib/insurance/clearinghouse/simulated";
import type { ClaimPacket } from "@/lib/insurance/clearinghouse/types";

const packet = (member: string, x: Partial<ClaimPacket> = {}): ClaimPacket => ({
  requestId: "r", claim: "c1", number: 1, version: 1, replaces: null, charge: 20000, currency: "usd", lines: [],
  snapshot: { visit: { on: "2027-02-10" }, insurance: { member_id: member } } as unknown as ClaimPacket["snapshot"], ...x,
});
const head = { id: "c1", revision: 4, money_currency: "usd" as const };
afterEach(() => { vi.unstubAllEnvs(); live.value = false; });

describe("the made-up insurer", () => {
  it("runs only with its switch, and never while Stripe is live", () => {
    expect(simulatorOn()).toBe(false);
    vi.stubEnv("HONE_INSURANCE_SIMULATOR", "true"); expect(simulatorOn()).toBe(false);
    vi.stubEnv("HONE_INSURANCE_SIMULATOR", "1"); expect(simulatorOn()).toBe(true);
    live.value = true; expect(simulatorOn()).toBe(false);
  });
  it("answers only made-up member numbers", async () => {
    expect(await sim.submitClaim(packet("ABC123"))).toMatchObject({ kind: "refused" });
    expect(await sim.eventsFor("c1", packet("ABC123"))).toEqual([]);
    expect(await sim.checkEligibility({ requestId: "q", payerCode: null, memberId: "ABC123", birthDate: null, on: "2027-02-10" })).toEqual({ kind: "unavailable", retry: false });
  });
  it("gives the same answer every time, and a different one for a corrected claim", async () => {
    for (const m of Object.keys(SIMULATED_MEMBERS)) expect(await sim.eventsFor("c1", packet(m))).toEqual(await sim.eventsFor("c1", packet(m)));
    expect((await sim.eventsFor("c1", packet("SIM-DENIED"))).map((e) => e.type)).toEqual(["pending", "denied"]);
    expect((await sim.eventsFor("c1", packet("SIM-DENIED", { version: 2 }))).map((e) => e.type)).toEqual(["pending", "paid"]);
  });
});

describe("turning an outside message into a command", () => {
  const x = { simulated: true, livemode: false };
  it("makes one request id for one message, so a second copy changes nothing", async () => {
    const [, first, again] = await sim.eventsFor("c1", packet("SIM-TWICE"));
    const [a, b] = [commandFor("S", "studio", head, first, x), commandFor("S", "studio", head, again, x)];
    expect(a).toEqual(b);
    expect(a).toMatchObject({ name: "insurance_record_payment", args: { p_data: { paid_minor: 15000, written_off_minor: 2000, client_minor: 3000, simulated: true } } });
    expect(requestIdFor("S", "1")).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(requestIdFor("S", "1")).not.toBe(requestIdFor("T", "1"));
  });
  it("refuses a message about another claim or in another currency", async () => {
    const [, e] = await sim.eventsFor("c1", packet("SIM-PAID"));
    expect(commandFor("S", "studio", { ...head, id: "c2" }, e, x)).toEqual({ refused: "This message is about another claim." });
    expect(commandFor("S", "studio", { ...head, money_currency: "cad" }, e, x)).toEqual({ refused: "This payment is in another currency." });
  });
  it("says nothing about the client's share when the insurer said nothing, and keeps a reason", async () => {
    const [, part] = await sim.eventsFor("c1", packet("SIM-PART")), [, denied] = await sim.eventsFor("c1", packet("SIM-DENIED"));
    expect((commandFor("S", "studio", head, part, x) as { args: { p_data: object } }).args.p_data).not.toHaveProperty("client_minor");
    expect(commandFor("S", "studio", head, denied, x)).toMatchObject({ name: "insurance_claim_act", args: { p_action: "denied", p_revision: 4, p_data: { reason: expect.stringContaining("Simulated") } } });
  });
  it("records no answer as no answer", () => {
    expect(checkFrom("S", { kind: "unavailable", retry: true })).toEqual({ result: "unavailable", treatment: "not_stated", details: { source: "S" } });
    expect(checkFrom("S", { kind: "answered", active: true, treatment: "not_stated", reference: "R" })).toMatchObject({ result: "verified", treatment: "not_stated" });
  });
});
