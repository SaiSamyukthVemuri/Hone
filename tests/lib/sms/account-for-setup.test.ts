import { beforeEach, describe, expect, it, vi } from "vitest";
import { CA_STUDIO_ACCOUNT, LEGACY } from "../../fixtures/twilio-accounts";

const m = vi.hoisted(() => ({ owned: vi.fn(), ensure: vi.fn() }));
vi.mock("@/lib/sms/sender-account", () => ({ senderAccountFor: m.owned }));
vi.mock("@/lib/sms/studio-subaccount", () => ({ ensureStudioSubaccount: m.ensure }));
const { accountForSetup } = await import("@/lib/sms/studio-twilio");
const ask = (holdsNumber: boolean) => accountForSetup({ admin: {} as never, studioId: "studio", kind: "fake", holdsNumber });

beforeEach(() => {
  m.owned.mockReset();
  m.ensure.mockReset().mockResolvedValue({ ok: true, account: CA_STUDIO_ACCOUNT });
});

describe("which Twilio account a setup step works on", () => {
  it("a studio without a number gets its own subaccount, and no stored owner is asked for", async () => {
    expect(await ask(false)).toEqual({ ok: true, account: CA_STUDIO_ACCOUNT });
    expect(m.owned).not.toHaveBeenCalled();
  });
  it.each([LEGACY, CA_STUDIO_ACCOUNT])("a held number stays on the account stored on it (%j), and none is made", async (account) => {
    m.owned.mockResolvedValue({ ok: true, account });
    expect(await ask(true)).toEqual({ ok: true, account });
    expect(m.ensure).not.toHaveBeenCalled();
  });
  it.each([["unreadable", "unavailable"], ["not_known", "stopped"], ["stopped", "stopped"]])("a held number whose account is %s: refused as %s, and none is made", async (reason, refusal) => {
    m.owned.mockResolvedValue({ ok: false, reason });
    expect(await ask(true)).toEqual({ ok: false, reason: refusal });
    expect(m.ensure).not.toHaveBeenCalled();
  });
  it("a sender row that turns out to be gone starts on the studio's own subaccount", async () => {
    m.owned.mockResolvedValue({ ok: false, reason: "no_sender" });
    expect(await ask(true)).toEqual({ ok: true, account: CA_STUDIO_ACCOUNT });
  });
});
