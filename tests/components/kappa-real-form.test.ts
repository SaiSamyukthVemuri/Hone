// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({ widget: vi.fn<(props: Record<string, unknown>) => null>(() => null), read: vi.fn(), open: vi.fn(), direct: true }));
vi.mock("next/dynamic", () => ({ default: () => calls.widget }));
vi.mock("@/app/(app)/settings/integrations/text-messaging/kappa-real-form-actions", () => ({ readRealAccountAction: calls.read, openRealFormAction: calls.open }));
vi.mock("@/app/(app)/settings/integrations/text-messaging/verification-document", () => ({
  subscribeToNothing: () => () => {}, hasVerificationDocument: () => calls.direct, verificationPath: "/here",
}));
import { KappaRealForm, type RealFormNotice } from "@/app/(app)/settings/integrations/text-messaging/KappaRealForm";

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  calls.direct = true;
  calls.read.mockResolvedValue({ ok: true, account: { name: "Hone US", subaccount: true, primaryProfile: null, tollFreeNumbers: [] } });
  calls.open.mockResolvedValue({ ok: true, sessionId: "i", sessionToken: "t", left: 9 });
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});
const show = (state: RealFormNotice = { kind: "ready" }) => act(async () => root.render(createElement(KappaRealForm, { state })));
const press = (label: string) =>
  act(async () => {
    const button = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes(label));
    if (!button) throw new Error("no button " + label);
    button.click();
  });

it("says what it is before anything can be pressed, and opens nothing by itself", async () => {
  await show();
  expect(host.textContent).toContain("Look, but do not press Submit.");
  expect(host.textContent).toContain("leaves an unfinished draft at Twilio");
  expect(calls.read).not.toHaveBeenCalled();
  expect(calls.open).not.toHaveBeenCalled();
});

it("one press opens one session, and the notice stays above the form", async () => {
  await show();
  await press("Check the US account");
  expect(host.textContent).toContain("Hone US (a subaccount)");
  expect(host.textContent).toContain("none, so the toll-free form can't open");
  expect(host.textContent).not.toContain("Open the toll-free form");
  await press("Open the business profile form");
  await show();
  expect(calls.open.mock.calls).toEqual([["profile"]]);
  expect(calls.widget.mock.calls.at(-1)![0]).toMatchObject({ sessionId: "i", sessionToken: "t" });
  expect(host.textContent).toContain("do not press Submit");
  await act(async () => (calls.widget.mock.calls.at(-1)![0].onError as (e: object) => void)({ code: 21706, message: "Session token expired" }));
  expect(host.textContent).toContain("error 21706");
  expect(calls.open).toHaveBeenCalledOnce();
});

it("an owned toll-free number gets its own button", async () => {
  calls.read.mockResolvedValue({ ok: true, account: { name: "", subaccount: false, primaryProfile: "twilio-approved", tollFreeNumbers: ["+18445550142"] } });
  await show();
  await press("Check the US account");
  await press("Open the toll-free form");
  expect(calls.open.mock.calls).toEqual([[{ tollFreeNumber: "+18445550142" }]]);
});

it("nothing to press while a value is missing, the accounts are equal, or the page came without its camera rule", async () => {
  await show({ kind: "incomplete", names: ["KAPPA_FORM_AUTH_TOKEN"] });
  expect(host.textContent).toContain("KAPPA_FORM_AUTH_TOKEN");
  expect(host.querySelector("button")).toBeNull();
  await show({ kind: "same_account" });
  expect(host.querySelector("button")).toBeNull();
  calls.direct = false;
  await show();
  expect(host.querySelector("button")).toBeNull();
  expect(host.querySelector("a")?.getAttribute("href")).toBe("/here");
});
