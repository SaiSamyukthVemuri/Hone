// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const save = vi.hoisted(() => vi.fn());
vi.mock("@/app/portal/notification-actions", () => ({ saveReminderChoice: save }));

import { PortalNotificationsForm } from "@/app/portal/PortalNotificationsForm";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const off = { email_24h: false, email_2h: false, sms_24h: false, sms_2h: false, email_rebooking: false };
const offered = { email_24h: true, email_2h: true, sms_24h: false, sms_2h: false, email_rebooking: false };
let host: HTMLElement;
let root: Root;

beforeEach(() => {
  save.mockReset();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  act(() => root.render(createElement(PortalNotificationsForm, { clientId: "c", choices: off, offered, smsNotice: "" })));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const row = () => host.querySelector<HTMLElement>('[data-reminder="email_24h"]')!;
const box = () => row().querySelector<HTMLInputElement>("input[type=checkbox]")!;
async function toggle(el: HTMLElement) {
  await act(async () => { el.click(); });
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(r => { resolve = r; });
  return { promise, resolve };
}

it("shows Saving… on the changed reminder, then Saved once the server confirms", async () => {
  const reply = deferred<{ ok: true }>();
  save.mockReturnValue(reply.promise);
  await toggle(box());
  expect(row().textContent).toContain("Saving…");
  expect(box().checked).toBe(true);
  await act(async () => { reply.resolve({ ok: true }); await reply.promise; });
  expect(row().textContent).toContain("Saved");
  expect(row().textContent).not.toContain("Saving…");
  expect(save).toHaveBeenCalledWith("c", "email_24h", true);
});

it("explains a failed save, puts the box back, and saves on Try again", async () => {
  save.mockResolvedValueOnce({ ok: false, error: "Please try again in a moment. If it keeps failing, contact your studio." });
  await toggle(box());
  const alert = row().querySelector('[role="alert"]');
  expect(alert?.textContent).toContain("wasn’t saved");
  expect(alert?.textContent).toContain("Try again");
  expect(box().checked).toBe(false);
  save.mockResolvedValueOnce({ ok: true });
  const retry = [...row().querySelectorAll("button")].find(b => b.textContent === "Try again")!;
  await toggle(retry);
  expect(save).toHaveBeenLastCalledWith("c", "email_24h", true);
  expect(row().textContent).toContain("Saved");
  expect(row().querySelector('[role="alert"]')).toBeNull();
});

it("tells the client to check the connection when the request never reached Hone", async () => {
  save.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await toggle(box());
  expect(row().querySelector('[role="alert"]')?.textContent).toMatch(/connection/i);
  expect(box().checked).toBe(false);
});

it("ignores a second press while saving, and shows the tick only after the server confirms", async () => {
  const reply = deferred<{ ok: true }>();
  save.mockReturnValue(reply.promise);
  await toggle(box());
  expect(box().getAttribute("aria-busy")).toBe("true");
  expect(row().querySelector('[role="status"] svg')).toBeNull();
  await toggle(box());
  expect(save).toHaveBeenCalledTimes(1);
  await act(async () => { reply.resolve({ ok: true }); await reply.promise; });
  expect(row().querySelector('[role="status"] svg')?.getAttribute("aria-hidden")).toBe("true");
  expect(box().getAttribute("aria-busy")).toBeNull();
});
