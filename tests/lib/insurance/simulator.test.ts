import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import { simulatorOn } from "@/lib/insurance/clearinghouse/server";
import { insurerPaymentIds, visitsPaidByInsurer } from "@/lib/insurance/insurer-payments";

afterEach(() => vi.unstubAllEnvs());
describe("the made-up insurer", () => {
  it.each([
    ["1", "sk_test_fixture", true], ["1", "", false], ["1", "not-a-key", false], ["1", "sk_live_fixture", false], ["", "sk_test_fixture", false],
  ])("switch %j with key %j: %s", (on, key, expected) => {
    vi.stubEnv("HONE_INSURANCE_SIMULATOR", on); vi.stubEnv("STRIPE_SECRET_KEY", key);
    expect(simulatorOn()).toBe(expected);
  });
});

const db = (answer: { data: unknown; error: { code?: string } | null }) => { const q = { eq: () => q, in: () => q, is: () => q, then: (r: (a: unknown) => unknown) => Promise.resolve(answer).then(r) }; return { from: () => ({ select: () => q }) }; };
describe("which payments came from an insurer", () => {
  it("names them, leaves out answers with no money, and reads a database without insurance as none", async () => {
    const data = [{ external_payment_id: "a", appointment_id: "v", posted_minor: 100 }, { external_payment_id: null, appointment_id: "w", posted_minor: 0 }];
    expect([...(await insurerPaymentIds(db({ data, error: null }), "s", ["a", "b"]))]).toEqual(["a"]);
    expect([...(await visitsPaidByInsurer(db({ data, error: null }), "s", ["v", "w"]))]).toEqual(["v"]);
    expect((await insurerPaymentIds(db({ data: null, error: { code: "PGRST205" } }), "s", ["a"])).size).toBe(0);
  });
  it("never reads a failure as none", async () => {
    await expect(insurerPaymentIds(db({ data: null, error: { code: "57014" } }), "s", ["a"])).rejects.toThrow();
  });
});
