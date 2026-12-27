import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }));
const card = await import("@/components/session-payment-prepare-card");
const terminalNextStep = (card as unknown as { terminalNextStep?: (o: { charge: boolean; record: boolean }) => string | null }).terminalNextStep;

const SRC = readFileSync(join(process.cwd(), "components/session-payment-prepare-card.tsx"), "utf8");
function blockFor(name: string): string {
  const start = SRC.indexOf(`function ${name}(`);
  const rel = SRC.slice(start + 1).search(/^function \w+\(/m);
  return rel === -1 ? SRC.slice(start) : SRC.slice(start, start + 1 + rel);
}

describe("a declined, cancelled or blocked card charge names the next step (UX-CHK-02, WF-13)", () => {
  it("names only the ways to pay that the card actually offers below", () => {
    expect(typeof terminalNextStep).toBe("function");
    expect(terminalNextStep!({ charge: true, record: true })).toBe("Charge the card again or record cash or e-transfer below.");
    expect(terminalNextStep!({ charge: false, record: true })).toBe("Record cash or e-transfer below.");
    expect(terminalNextStep!({ charge: true, record: false })).toBe("Charge the card again below.");
    expect(terminalNextStep!({ charge: false, record: false }), "no claim about money when nothing is offered").toBeNull();
  });

  it.each(["FailedPanel", "CancelledPanel", "BlockedAttemptPanel"])("%s no longer says 'prepare a new session payment attempt'", (name) => {
    const block = blockFor(name);
    expect(block.length).toBeGreaterThan(0);
    expect(block).not.toMatch(/Prepare a new session payment attempt/);
    expect(block).toMatch(/\{nextStep && /);
  });

  it("the parent computes the step from what it renders below the callout", () => {
    expect(SRC).toMatch(/nextStep=\{terminalNextStep\(\{ charge: mayCollectPayment && stripeForm !== null && !offerFinishWaiver, record: mayCollectPayment && canOfferSettlement \}\)\}/);
  });

  it("a visit already settled by cash or e-transfer gets no next step; one the client still owes does", () => {
    expect(SRC).toMatch(/const mayCollectPayment = settledMethod === null \|\| settledMethod === "still_owes";/);
  });

  it("the active-attempt path makes no claim either", () => {
    const block = blockFor("AttemptStatusPanel");
    expect(block).toMatch(/<FailedPanel attempt=\{attempt\} nextStep=\{null\}/);
    expect(block).not.toMatch(/No payment was taken/);
  });

  it("no panel gains a charge button", () => {
    for (const name of ["FailedPanel", "CancelledPanel", "BlockedAttemptPanel"]) {
      expect(blockFor(name)).not.toMatch(/<button|executeAction|Confirm Stripe charge/);
    }
  });
});
