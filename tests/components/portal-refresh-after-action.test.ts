// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const nav = vi.hoisted(() => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }));
const actions = vi.hoisted(() => ({ saveProfile: vi.fn(), changeProfilePhoto: vi.fn(), reply: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => nav }));
vi.mock("@/app/portal/profile-actions", () => ({ saveProfile: actions.saveProfile }));
vi.mock("@/app/portal/profile-photo-actions", () => ({ changeProfilePhoto: actions.changeProfilePhoto }));
vi.mock("@/app/portal/portal-message-actions", () => ({ createPortalMessageReplyAction: actions.reply }));

import { PortalProfileForm, PortalProfilePhoto } from "@/app/portal/PortalProfileForm";
import { PortalReplyForm } from "@/app/portal/PortalReplyForm";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  document.body.innerHTML = "";
  vi.useRealTimers();
});

const profile = () => ({
  name: "Synthetic Client", phone: null, email: null, date_of_birth: null, preferred_name: null, pronouns: null,
  address: null, emergency_contact_name: null, emergency_contact_phone: null,
});
const grant = () => ({ withdraw: true });

function setValue(el: HTMLTextAreaElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}
const button = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent === text) as HTMLButtonElement;

async function saveProfileOnce(result: unknown) {
  actions.saveProfile.mockResolvedValue(result);
  const props = { profile: profile() as never, revision: "r1" };
  await act(async () => root.render(createElement(PortalProfileForm, props)));
  await act(async () => (host.querySelector("form") as HTMLFormElement).requestSubmit());
  return props;
}

it("a saved profile refreshes the page after the save, retries while the page is stale, and stops once it updates", async () => {
  const props = await saveProfileOnce({ error: null, revision: "r2" });
  expect(host.textContent).toContain("Profile saved.");
  expect(nav.refresh).toHaveBeenCalledTimes(1);
  await act(async () => vi.advanceTimersByTime(4_000));
  expect(nav.refresh).toHaveBeenCalledTimes(2);
  await act(async () => root.render(createElement(PortalProfileForm, { ...props, profile: profile() as never })));
  await act(async () => vi.advanceTimersByTime(60_000));
  expect(nav.refresh).toHaveBeenCalledTimes(2);
});

it("a refused profile save does not refresh", async () => {
  await saveProfileOnce({ error: "Your profile changed. Reload the page to review it before saving." });
  await act(async () => vi.advanceTimersByTime(10_000));
  expect(nav.refresh).not.toHaveBeenCalled();
});

it("retries stop after the bound when the page never updates", async () => {
  await saveProfileOnce({ error: null, revision: "r2" });
  await act(async () => vi.advanceTimersByTime(30_000));
  const calls = nav.refresh.mock.calls.length;
  await act(async () => vi.advanceTimersByTime(60_000));
  expect(nav.refresh).toHaveBeenCalledTimes(calls);
});

it("a withdrawn profile photo refreshes the page and says to reload if the page never updates", async () => {
  actions.changeProfilePhoto.mockResolvedValue({ error: null });
  await act(async () => root.render(createElement(PortalProfilePhoto, { grant: grant(), image: "v1", initial: "S", scope: "scope" })));
  await act(async () => button("Remove and withdraw permission").click());
  await act(async () => button("Remove photo").click());
  expect(actions.changeProfilePhoto).toHaveBeenCalledOnce();
  expect(nav.refresh).toHaveBeenCalledTimes(1);
  await act(async () => vi.advanceTimersByTime(30_000));
  expect(host.textContent).toContain("Photo updated. Reload the page to see it.");
});

it.each([
  ["a refused", () => actions.changeProfilePhoto.mockResolvedValueOnce({ error: "Synthetic photo refusal." }), "Synthetic photo refusal."],
  ["an unconfirmed", () => actions.changeProfilePhoto.mockRejectedValueOnce(new Error("synthetic")), "Reload your profile to check the photo."],
])("%s photo change after an earlier one went stale shows its own outcome, not the old success", async (_label, arrange, shown) => {
  actions.changeProfilePhoto.mockResolvedValueOnce({ error: null });
  await act(async () => root.render(createElement(PortalProfilePhoto, { grant: grant(), image: "v1", initial: "S", scope: "scope" })));
  await act(async () => button("Remove and withdraw permission").click());
  await act(async () => button("Remove photo").click());
  await act(async () => vi.advanceTimersByTime(30_000));
  expect(host.textContent).toContain("Photo updated. Reload the page to see it.");
  arrange();
  await act(async () => button("Remove and withdraw permission").click());
  await act(async () => button("Remove photo").click());
  expect(actions.changeProfilePhoto).toHaveBeenCalledTimes(2);
  expect(host.textContent).toContain(shown);
  expect(host.textContent).not.toContain("Photo updated");
});

it("a sent reply refreshes the page and stops once the conversation shows it", async () => {
  actions.reply.mockResolvedValue({ ok: true, replyId: "reply", emailSent: false });
  const props = { messageId: "message", studioName: "Synthetic Studio", replyCount: 0 };
  await act(async () => root.render(createElement(PortalReplyForm, props)));
  await act(async () => setValue(host.querySelector("textarea") as HTMLTextAreaElement, "Synthetic reply"));
  await act(async () => (host.querySelector("form") as HTMLFormElement).requestSubmit());
  expect(host.textContent).toContain("Reply sent.");
  expect(button("Send reply")).toBeTruthy();
  expect(nav.refresh).toHaveBeenCalledTimes(1);
  await act(async () => root.render(createElement(PortalReplyForm, { ...props, replyCount: 1 })));
  await act(async () => vi.advanceTimersByTime(60_000));
  expect(nav.refresh).toHaveBeenCalledTimes(1);
});

it("a refused reply does not refresh", async () => {
  actions.reply.mockResolvedValue({ ok: false, error: "Synthetic refusal." });
  await act(async () => root.render(createElement(PortalReplyForm, { messageId: "message", studioName: "Synthetic Studio", replyCount: 0 })));
  await act(async () => setValue(host.querySelector("textarea") as HTMLTextAreaElement, "Synthetic reply"));
  await act(async () => (host.querySelector("form") as HTMLFormElement).requestSubmit());
  await act(async () => vi.advanceTimersByTime(10_000));
  expect(nav.refresh).not.toHaveBeenCalled();
});
