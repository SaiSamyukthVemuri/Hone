import { describe, expect, it } from "vitest";
import {
  OWNER_TEXTING_LABEL,
  ownerTextingConfigured,
  ownerTextingEligible,
  projectOwnerTextingState,
  type OwnerTextingFacts,
  type OwnerTextingGates,
} from "@/lib/sms/owner-texting-state";

// Sam, 16 Dec 2026: the nine owner states, each with one actionable instruction.
const ALL_GATES: OwnerTextingGates = { eligible: true, consent: true, configured: true, productionAuthorized: true };
const NUMBER = "+18445550100";
const facts = (over: Partial<OwnerTextingFacts> = {}): OwnerTextingFacts => ({
  sender: { status: "awaiting_verification", phoneNumber: NUMBER },
  approval: "not_filed",
  profile: null,
  gates: ALL_GATES,
  ...over,
});

describe("projectOwnerTextingState", () => {
  it.each<[string, Partial<OwnerTextingFacts>, keyof typeof OWNER_TEXTING_LABEL]>([
    ["no sender", { sender: null }, "setup_not_started"],
    ["a released sender", { sender: { status: "released", phoneNumber: null } }, "setup_not_started"],
    ["a claim being bought", { sender: { status: "provisioning", phoneNumber: null } }, "setup_in_progress"],
    ["a failed attempt that can be retried", { sender: { status: "error", phoneNumber: null } }, "setup_in_progress"],
    ["a number held, verification not filed", {}, "setup_in_progress"],
    ["business profile submitted, verification not filed yet", { profile: "in_review" }, "submitted_for_verification"],
    ["the carrier is reviewing", { approval: "pending" }, "verification_pending"],
    ["an unreadable verification never claims more than pending", { approval: "unknown" }, "verification_pending"],
    ["the carrier asked for changes", { approval: "needs_changes" }, "additional_information_required"],
    ["the carrier rejected it", { approval: "rejected" }, "rejected"],
    ["the carrier suspended it", { approval: "suspended" }, "suspended"],
    ["Hone paused the studio's texting", { approval: "paused" }, "suspended"],
    ["approved, still awaiting activation", { approval: "approved" }, "approved"],
    ["approved and active, every gate passes", { approval: "approved", sender: { status: "active", phoneNumber: NUMBER } }, "active"],
  ])("%s", (_l, over, state) => {
    const out = projectOwnerTextingState(facts(over));
    expect(out.state).toBe(state);
    expect(out.label).toBe(OWNER_TEXTING_LABEL[state]);
    expect(out.instruction).toMatch(/^[A-Z][^.]*\.$/);
  });

  it.each<keyof OwnerTextingGates>(["eligible", "consent", "configured", "productionAuthorized"])(
    "an active, approved number with %s unmet is Approved, never Active, and the instruction names that gate",
    (gate) => {
      const out = projectOwnerTextingState(
        facts({ approval: "approved", sender: { status: "active", phoneNumber: NUMBER }, gates: { ...ALL_GATES, [gate]: false } }),
      );
      expect(out.state).toBe("approved");
      expect(out.unmetGate).toBe(gate);
    },
  );

  it("uses exactly the nine owner labels", () => {
    expect(Object.values(OWNER_TEXTING_LABEL)).toEqual([
      "Setup not started",
      "Setup in progress",
      "Submitted for verification",
      "Verification pending",
      "Additional information required",
      "Approved",
      "Active",
      "Rejected",
      "Suspended",
    ]);
  });

  it("each state has one distinct instruction sentence", () => {
    const seen = new Set<string>();
    const cases: Partial<OwnerTextingFacts>[] = [
      { sender: null }, {}, { profile: "in_review" }, { approval: "pending" }, { approval: "needs_changes" },
      { approval: "approved" }, { approval: "approved", sender: { status: "active", phoneNumber: NUMBER } },
      { approval: "rejected" }, { approval: "suspended" },
    ];
    for (const c of cases) seen.add(projectOwnerTextingState(facts(c)).instruction);
    expect(seen.size).toBe(9);
  });

  it.each(["provisioning", "error"] as const)("a sender in %s, with no number ready, is never told to submit a verification form", (status) => {
    const out = projectOwnerTextingState(facts({ sender: { status, phoneNumber: null } }));
    expect(out.state).toBe("setup_in_progress");
    expect(out.instruction).not.toMatch(/submit|verification details/i);
    expect(out.instruction).toMatch(/^[A-Z][^.]*\.$/);
  });
  it("a failed setup points at its recovery step or Hone support", () => {
    expect(projectOwnerTextingState(facts({ sender: { status: "error", phoneNumber: null } })).instruction).toMatch(/Hone support/);
  });
  it("a held number whose verification is not filed is still told to submit it", () => {
    expect(projectOwnerTextingState(facts()).instruction).toMatch(/submitting the verification details below/);
  });

  it.each([
    ["rejected", "rejected"],
    ["needs_changes", "additional_information_required"],
  ] as const)("review P2: a Canadian local number whose registration is %s goes to Hone support, never to a toll-free form it does not have", (approval, state) => {
    const local = projectOwnerTextingState(facts({ approval, sender: { status: "active", phoneNumber: "+16045550100" } }));
    expect(local.state).toBe(state);
    expect(local.instruction).toBe("Contact Hone support to correct the registration.");
    const tollFree = projectOwnerTextingState(facts({ approval, sender: { status: "active", phoneNumber: NUMBER } }));
    expect(tollFree.instruction).toMatch(/below/);
  });

  it("review P2: an unreadable approval never claims the carrier is reviewing; it asks the owner to reload", () => {
    const unknown = projectOwnerTextingState(facts({ approval: "unknown", sender: { status: "active", phoneNumber: NUMBER } }));
    expect(unknown.instruction).not.toMatch(/reviewing|business days|Nothing to do/i);
    expect(unknown.instruction).toMatch(/reload/i);
    expect(unknown.instruction).toMatch(/^[A-Z][^.]*\.$/);
    expect(projectOwnerTextingState(facts({ approval: "pending" })).instruction).toMatch(/carrier is reviewing/);
  });

  it("rejected tells the owner to resubmit for the same number, never to buy another", () => {
    expect(projectOwnerTextingState(facts({ approval: "rejected" })).instruction).toMatch(/same number/);
  });
});

describe("ownerTextingConfigured (Codex P2: an approved own number sends whatever the allowlist says)", () => {
  it("an active, approved own number is configured even when the studio is off the allowlist", () => {
    expect(ownerTextingConfigured({ sender: { status: "active", phoneNumber: NUMBER }, approval: "approved", allowlisted: false })).toBe(true);
  });
  it("without an approved own number, the allowlist still decides", () => {
    expect(ownerTextingConfigured({ sender: { status: "awaiting_verification", phoneNumber: NUMBER }, approval: "approved", allowlisted: false })).toBe(false);
    expect(ownerTextingConfigured({ sender: { status: "active", phoneNumber: NUMBER }, approval: "pending", allowlisted: false })).toBe(false);
    expect(ownerTextingConfigured({ sender: { status: "active", phoneNumber: NUMBER }, approval: "pending", allowlisted: true })).toBe(true);
    expect(ownerTextingConfigured({ sender: null, approval: "approved", allowlisted: true })).toBe(false);
  });
  it("the page derives the gate from the helper, not from the allowlist alone", async () => {
    const { readFileSync } = await import("node:fs");
    const page = readFileSync("app/(app)/settings/integrations/text-messaging/page.tsx", "utf8");
    expect(page).toMatch(/configured: ownerTextingConfigured\(/);
  });
});

describe("ownerTextingEligible (Codex P2: the eligible gate follows what the sender enforces)", () => {
  it("only a studio pause makes the gate unmet, because the sender refuses only then", () => {
    expect(ownerTextingEligible("paused")).toBe(false);
    expect(ownerTextingEligible("none")).toBe(true);
    expect(ownerTextingEligible("shared")).toBe(true);
  });
  it("an active, approved number with no readable payment country is shown as active, not as paused", () => {
    const sender = { status: "active" as const, phoneNumber: NUMBER };
    const p = projectOwnerTextingState(facts({ sender, approval: "approved", gates: { ...ALL_GATES, eligible: ownerTextingEligible("none") } }));
    expect(p.state).toBe("active");
    expect(p.instruction).not.toMatch(/paused/);
  });
  it("the page derives the gate from the helper, and payment country is not part of it", async () => {
    const { readFileSync } = await import("node:fs");
    const page = readFileSync("app/(app)/settings/integrations/text-messaging/page.tsx", "utf8");
    expect(page).toMatch(/eligible: ownerTextingEligible\(reading\.texting\),/);
    expect(page).not.toMatch(/eligible:[^\n]*jurisdiction/);
  });
});
