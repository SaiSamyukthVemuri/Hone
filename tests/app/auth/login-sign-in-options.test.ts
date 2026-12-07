import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

// The Synthetic Twin's sign-in options. Production leaves both variables unset and must render exactly what it rendered before: Google shown, no code.
vi.mock("@/app/(auth)/login/actions", () => ({
  requestPractitionerMagicLinkAction: vi.fn(),
  verifyLoginCodeAction: vi.fn(),
}));
vi.mock("@/lib/supabase/client", () => ({ createClient: vi.fn() }));

import LoginPage from "@/app/(auth)/login/page";
import LoginForm from "@/app/(auth)/login/LoginForm";
import { isGoogleSignInEnabled, isLoginCodeEntryEnabled } from "@/lib/auth/sign-in-options";

afterEach(() => vi.unstubAllEnvs());

const page = () => renderToStaticMarkup(createElement(LoginPage));

describe("Google sign-in flag (NEXT_PUBLIC_HONE_GOOGLE_SIGNIN_ENABLED)", () => {
  it("unset: on, as production is today", () => {
    vi.stubEnv("NEXT_PUBLIC_HONE_GOOGLE_SIGNIN_ENABLED", undefined);
    expect(isGoogleSignInEnabled()).toBe(true);
    expect(page()).toContain("Continue with Google");
    expect(page()).toContain(">or<");
  });
  it.each(["true", "", "FALSE", "0", "no"])("any value other than exactly \"false\" keeps it on (%j)", (v) => {
    vi.stubEnv("NEXT_PUBLIC_HONE_GOOGLE_SIGNIN_ENABLED", v);
    expect(isGoogleSignInEnabled()).toBe(true);
  });
  it("\"false\": the button and its divider are gone, the emailed-link form stays", () => {
    vi.stubEnv("NEXT_PUBLIC_HONE_GOOGLE_SIGNIN_ENABLED", "false");
    expect(isGoogleSignInEnabled()).toBe(false);
    const h = page();
    expect(h).not.toContain("Continue with Google");
    expect(h).not.toContain(">or<");
    expect(h).toContain("Send magic link");
  });
});

describe("sign-in code flag (HONE_LOGIN_CODE_ENTRY_ENABLED)", () => {
  it("unset: off, no code entry on the page", () => {
    vi.stubEnv("HONE_LOGIN_CODE_ENTRY_ENABLED", undefined);
    expect(isLoginCodeEntryEnabled()).toBe(false);
    expect(page()).not.toContain("Have a sign-in code?");
  });
  it.each(["1", "TRUE", "yes", "", "false"])("anything but exactly \"true\" is off (%j)", (v) => {
    vi.stubEnv("HONE_LOGIN_CODE_ENTRY_ENABLED", v);
    expect(isLoginCodeEntryEnabled()).toBe(false);
    expect(page()).not.toContain("Have a sign-in code?");
  });
  it("\"true\": the login page offers \"Have a sign-in code?\" beside the emailed link", () => {
    vi.stubEnv("HONE_LOGIN_CODE_ENTRY_ENABLED", "true");
    expect(isLoginCodeEntryEnabled()).toBe(true);
    const h = page();
    expect(h).toContain("Have a sign-in code?");
    expect(h).toContain("Send magic link");
  });
});

describe("the default page is the production page", () => {
  it("both unset renders the same markup as Google on, code off", () => {
    vi.stubEnv("NEXT_PUBLIC_HONE_GOOGLE_SIGNIN_ENABLED", undefined);
    vi.stubEnv("HONE_LOGIN_CODE_ENTRY_ENABLED", undefined);
    expect(page()).toBe(renderToStaticMarkup(createElement(LoginForm, { googleEnabled: true, codeEntryEnabled: false })));
  });
});
