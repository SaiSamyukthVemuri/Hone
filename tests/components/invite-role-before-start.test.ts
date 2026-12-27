// @vitest-environment jsdom
import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { field, leavePage, page, send, startAfter } from "../helpers/slow-page";

// The owner picks Receptionist while the page is still loading. The invitation must not become a practitioner's: that role opens
// treatment records.
const invite = vi.fn();
vi.mock("@/app/(app)/settings/team/actions", () => ({ invitePractitionerAction: (data: FormData) => invite(Object.fromEntries(data.entries())) }));
const { InviteForm } = await import("@/app/(app)/settings/team/InviteForm");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const form = createElement(InviteForm, { signInOrigin: "https://studio.example.test", receptionistInvites: "available" });
const email = () => field<HTMLInputElement>("input[type=email]");
const role = () => field<HTMLSelectElement>("select");
async function type(box: HTMLInputElement | HTMLSelectElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(box), "value")!.set!.call(box, value);
    box.dispatchEvent(new Event(box.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
  });
}

beforeEach(() => { invite.mockReset().mockResolvedValue({ ok: true, email: "desk@example.test", emailed: true }); });
afterEach(leavePage);

describe("an invitation started before the page is ready", () => {
  it.each(["receptionist", "owner"])("keeps the role %s after the address is typed, and sends it", async (chosen) => {
    await startAfter(form, () => { role().value = chosen; });
    await type(email(), "desk@example.test");
    expect(role().value).toBe(chosen);
    await send();
    expect(invite).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ email: "desk@example.test", role: chosen }));
  });
  it("keeps the address and the name typed early", async () => {
    await startAfter(form, () => {
      email().value = "desk@example.test";
      page().querySelectorAll("input")[1]!.value = "Desk Person";
      role().value = "receptionist";
    });
    await send();
    expect(invite).toHaveBeenCalledExactlyOnceWith({ email: "desk@example.test", display_name: "Desk Person", role: "receptionist" });
  });
  it("still starts at Practitioner when nothing was chosen, and follows a later choice", async () => {
    await startAfter(form);
    await type(email(), "desk@example.test");
    expect(role().value).toBe("practitioner");
    await type(role(), "receptionist");
    await send();
    expect(invite).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ role: "receptionist" }));
  });
});
