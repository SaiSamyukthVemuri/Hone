import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";

// Codex P2 4820751265 (#1878): when the admin create path cannot confirm that the welcome email is owed, it must not
// send a welcome without the outbox's delivery key. owe_studio_welcome_email may have committed with its answer lost;
// the cron and the billing webhook then send that row once, under its key. A second, keyless send here would be a duplicate.
// If the row was never written, nothing is sent and the studio page offers the operator's Resend.

const send = vi.fn();
vi.mock("@/lib/email/client", () => ({
  getResendTransport: () => ({ emails: { send } }),
  FROM_ADDRESS: "Hone <hello@example.test>",
}));
vi.mock("@/lib/onboarding/state", () => ({
  claimWelcomeEmailAttempt: vi.fn(),
  recordWelcomeEmailResult: vi.fn(),
}));

import { welcomeNewAdminStudio } from "@/lib/email/send-welcome";
import { claimWelcomeEmailAttempt, recordWelcomeEmailResult } from "@/lib/onboarding/state";

const claim = claimWelcomeEmailAttempt as unknown as Mock;
const record = recordWelcomeEmailResult as unknown as Mock;

const PARAMS = {
  studioId: "11111111-1111-4111-8111-111111111111",
  ownerDisplayName: "Alex",
  ownerEmail: "delivered+owe-failure@resend.dev",
  studioName: "Synthetic Studio",
  plan: "solo" as const,
  invited: true,
  origin: "http://localhost:3000",
  onboarding: true,
};

function adminWith(owe: () => Promise<{ data: unknown; error: unknown }>) {
  const rpc = vi.fn((fn: string) => (fn === "owe_studio_welcome_email" ? owe() : Promise.resolve({ data: null, error: null })));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { admin: { rpc } as any, rpc };
}

beforeEach(() => {
  send.mockResolvedValue({ data: { id: "email-1" }, error: null });
  claim.mockResolvedValue({ attemptId: "att-1", error: false });
  record.mockResolvedValue({ applied: true, error: false });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  send.mockReset();
  claim.mockReset();
  record.mockReset();
});

describe("welcomeNewAdminStudio: an unconfirmed owe never sends a keyless welcome", () => {
  it.each([
    ["the owe RPC answers with an error", () => Promise.resolve({ data: null, error: { message: "statement timeout" } })],
    ["the owe RPC throws (answer lost)", () => Promise.reject(new Error("fetch failed"))],
  ])("%s: 'failed', no provider send, no other RPC, no legacy attempt", async (_label, owe) => {
    const { admin, rpc } = adminWith(owe);

    await expect(welcomeNewAdminStudio(admin, PARAMS)).resolves.toBe("failed");

    expect(send).not.toHaveBeenCalled();
    expect(rpc.mock.calls.map(([fn]) => fn)).toEqual(["owe_studio_welcome_email"]);
    expect(claim).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
  });

  it("control: a confirmed owe hands the send to the keyed outbox for this studio", async () => {
    const { admin, rpc } = adminWith(() => Promise.resolve({ data: true, error: null }));

    await welcomeNewAdminStudio(admin, PARAMS);

    expect(rpc).toHaveBeenCalledWith("claim_studio_welcome_email", { p_studio: PARAMS.studioId });
  });
});
