// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const a = vi.hoisted(() => ({ renew: vi.fn(), resend: vi.fn() }));
vi.mock("@/app/admin/studios/[id]/actions", () => ({ sendNewOwnerInvitationAction: a.renew, resendWelcomeEmailAction: a.resend }));
const { createElement, act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { ResendWelcomeButton } = await import("@/app/admin/studios/[id]/ResendWelcomeButton");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLElement;
let root: ReturnType<typeof createRoot>;
const show = (renew: boolean) => act(() => root.render(createElement(ResendWelcomeButton, { studioId: "studio-1", renew })));
const press = () => act(async () => { host.querySelector("button")!.click(); });
const status = () => host.querySelector('[data-testid="welcome-resend-status"]')?.textContent;
beforeEach(() => {
  a.renew.mockReset();
  a.resend.mockReset();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe("the one owner email action in Admin", () => {
  it("an ended invitation offers only Send a new invitation, and its result stays on screen once Admin shows Pending", async () => {
    a.renew.mockResolvedValue({ ok: true, status: "sent" });
    show(true);
    expect([...host.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Send a new invitation"]);
    await press();
    show(false);
    expect(a.renew).toHaveBeenCalledExactlyOnceWith("studio-1", false);
    expect(status()).toBe("New invitation sent.");
    expect(host.querySelector("button")!.textContent).toBe("Resend welcome email");
    expect(a.resend).not.toHaveBeenCalled();
  });

  it("says the invitation is ready when only its email failed", async () => {
    a.renew.mockResolvedValue({ ok: true, status: "failed" });
    show(true);
    await press();
    expect(status()).toMatch(/^The new invitation is ready, but the email was not sent\./);
  });

  const TRIED = "A welcome email was tried a few minutes ago and may still go out by itself. If it has not arrived in 15 minutes, press Resend.";
  const UNKNOWN = "Hone could not check if a welcome email is already on its way, so nothing was sent. Press Resend in a few minutes.";
  it.each([["recently_tried", TRIED], ["not_checked", UNKNOWN]])("never says sent when nothing was sent (%s), for both buttons", async (result, words) => {
    a.renew.mockResolvedValue({ ok: true, status: result });
    show(true);
    await press();
    expect(status()).toBe("The new invitation is ready. " + words);
    a.resend.mockResolvedValue({ ok: true, status: result });
    show(false);
    await press();
    expect(status()).toBe(words);
  });

  it("asks for a tick before a second studio, then sends the confirmation", async () => {
    a.renew.mockResolvedValueOnce({ ok: false, needsConfirmation: true, error: "Tick the box." }).mockResolvedValueOnce({ ok: true, status: "sent" });
    show(true);
    expect(host.querySelector('input[type="checkbox"]')).toBeNull();
    await press();
    act(() => { host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(); });
    await press();
    expect(a.renew.mock.calls).toEqual([["studio-1", false], ["studio-1", true]]);
    expect(host.querySelector('input[type="checkbox"]')).toBeNull();
  });
});
