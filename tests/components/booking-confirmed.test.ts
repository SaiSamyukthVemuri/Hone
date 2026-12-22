// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const login = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@/app/portal/login/actions", () => ({ requestPortalMagicLinkAction: login.request }));

import { BookingConfirmed } from "@/components/booking/BookingConfirmed";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const base = { serviceName: "Synthetic Consult", when: "Tue, Jan 12 · 10:00 a.m.", detail: "Nothing was charged today.", manageUrl: "/manage/synthetic" };
const actionsInOrder = () => [...host.querySelectorAll("a, button")].map((el) => el.textContent?.trim());

beforeEach(() => {
  vi.resetAllMocks();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

it("leads with the client portal and keeps Manage appointment second", async () => {
  await act(async () => root.render(createElement(BookingConfirmed, { ...base, portal: { kind: "session", studioSlug: "glow studio" } })));
  expect(actionsInOrder()).toEqual(["Go to client portal", "Manage appointment"]);
  expect(host.querySelector("a")?.getAttribute("href")).toBe("/portal?studio=glow%20studio");
  expect(host.querySelector('[data-testid="booking-confirmed-visit"]')?.textContent).toContain("Tue, Jan 12");
});

it("sends the existing one-time portal link to the booked address without asking for it again", async () => {
  login.request.mockResolvedValue({ ok: true, message: "If that email is on file, we sent a secure link." });
  await act(async () => root.render(createElement(BookingConfirmed, {
    ...base, portal: { kind: "email", email: "client@example.test", studioSlug: "synthetic-studio" },
  })));
  expect(actionsInOrder().slice(0, 2)).toEqual(["Go to client portal", "Manage appointment"]);
  await act(async () => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Go to client portal")!.click());
  expect(login.request).toHaveBeenCalledOnce();
  const sent = login.request.mock.calls[0]![0] as FormData;
  expect(sent.get("email")).toBe("client@example.test");
  expect(sent.get("studio_slug")).toBe("synthetic-studio");
  expect(host.querySelector('[role="status"]')?.textContent).toContain("client@example.test");
});

it("keeps a way to resend or sign in after the generic sent response, which does not prove delivery", async () => {
  login.request.mockResolvedValue({ ok: true, message: "If that email is on file, we sent a secure link." });
  await act(async () => root.render(createElement(BookingConfirmed, {
    ...base, portal: { kind: "email", email: "client@example.test", studioSlug: "synthetic-studio" },
  })));
  const button = (label: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
  await act(async () => button("Go to client portal")!.click());
  expect(button("Send the link again")).toBeTruthy();
  const signIn = [...host.querySelectorAll("a")].find((a) => a.textContent?.trim() === "Sign in to the client portal");
  expect(signIn?.getAttribute("href")).toBe("/portal/login?studio=synthetic-studio");
  await act(async () => button("Send the link again")!.click());
  expect(login.request).toHaveBeenCalledTimes(2);
});

it("says why the link was not sent instead of leaving a dead button", async () => {
  login.request.mockResolvedValue({ ok: false, error: "Too many requests. Try again shortly." });
  await act(async () => root.render(createElement(BookingConfirmed, {
    ...base, portal: { kind: "email", email: "client@example.test", studioSlug: "synthetic-studio" },
  })));
  await act(async () => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Go to client portal")!.click());
  expect(host.querySelector('[role="alert"]')?.textContent).toBe("Too many requests. Try again shortly.");
});

it("offers only Manage appointment when the studio has no client portal", async () => {
  await act(async () => root.render(createElement(BookingConfirmed, { ...base, portal: null })));
  expect(actionsInOrder()).toEqual(["Manage appointment"]);
});
