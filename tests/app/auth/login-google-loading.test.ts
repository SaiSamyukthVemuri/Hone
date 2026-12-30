// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@/app/(auth)/login/actions", () => ({
  requestPractitionerMagicLinkAction: vi.fn(),
  verifyLoginCodeAction: vi.fn(),
}));

const signInWithOAuth = vi.fn().mockResolvedValue({ error: null });
const createClient = vi.fn(() => ({ auth: { signInWithOAuth } }));
const load = vi.fn(() => ({ createClient }));
let root: Root;
let google: HTMLButtonElement;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.doMock("@/lib/supabase/client", load);
  const { default: LoginForm } = await import("@/app/(auth)/login/LoginForm");
  root = createRoot(document.body);
  await act(async () => root.render(createElement(LoginForm, { googleEnabled: true, signInRefused: false, codeEntryEnabled: false })));
  google = document.querySelector("button")!;
  expect(google.textContent).toContain("Continue with Google");
});

afterEach(() => {
  act(() => root.unmount());
  vi.doUnmock("@/lib/supabase/client");
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function confirmInvitation() {
  act(() => document.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
}

async function interact(event: string) {
  await act(async () => {
    google.dispatchEvent(new Event(event, { bubbles: true }));
    await vi.dynamicImportSettled();
  });
}

it.each(["mouseover", "focusin", "touchstart"])("loads the SDK on enabled %s and starts OAuth only on click", async (event) => {
  await interact(event);
  confirmInvitation();
  expect(load).not.toHaveBeenCalled();
  await interact(event);
  expect(load).toHaveBeenCalledOnce();
  expect(createClient).not.toHaveBeenCalled();
  await interact("click");
  expect(signInWithOAuth).toHaveBeenCalledExactlyOnceWith({
    provider: "google",
    options: { redirectTo: `${window.location.origin}/auth/callback` },
  });
});

it("recovers from a failed download without blocking other sign-in options", async () => {
  confirmInvitation();
  vi.doMock("@/lib/supabase/client", () => { throw new Error("offline"); });
  await interact("mouseover");
  expect(document.body.textContent).not.toContain("Try again");
  await interact("click");
  expect(document.body.textContent).toContain("Try again");
  expect(google.disabled).toBe(false);
  expect(document.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(false);
  vi.doMock("@/lib/supabase/client", load);
  await interact("click");
  expect(signInWithOAuth).toHaveBeenCalledOnce();
});
