import { Fragment, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
vi.mock("@/app/(auth)/login/actions", () => ({
  requestPractitionerMagicLinkAction: vi.fn(),
  verifyLoginCodeAction: vi.fn(),
}));
vi.mock("@/lib/supabase/client", () => ({ createClient: vi.fn() }));
import LoginPage from "@/app/(auth)/login/page";

const REFUSED = "We couldn't sign you in with that account. If you were invited, use the email address your invitation was sent to.";
const MARKER = "zz-reflect-7f3";

type Params = Record<string, string | string[] | undefined>;
const render = async (params?: Params) =>
  renderToStaticMarkup(await LoginPage({ searchParams: Promise.resolve(params ?? {}) }));
const escaped = (s: string) => renderToStaticMarkup(createElement(Fragment, null, s));
const count = (h: string, s: string) => h.split(escaped(s)).length - 1;

describe("/login after a refused sign-in (callback redirects to ?error=auth)", () => {
  it("error=auth shows the neutral message exactly once", async () => {
    expect(count(await render({ error: "auth" }), REFUSED)).toBe(1);
  });

  it("no error parameter shows no message", async () => {
    expect(count(await render(), REFUSED)).toBe(0);
    expect(count(await render({}), REFUSED)).toBe(0);
  });

  // The callback only ever sends error=auth, so any other value did not come
  // from Hone; a crafted link cannot make /login say anything Hone does not.
  it.each<[string, Params]>([
    ["an unknown value", { error: "foo" }],
    ["an empty value", { error: "" }],
    ["a different case", { error: "AUTH" }],
    ["a repeated key", { error: ["auth", "auth"] }],
  ])("%s shows no message", async (_label, params) => {
    expect(count(await render(params), REFUSED)).toBe(0);
  });

  it("no query value is reflected into the page", async () => {
    const hostile = `${MARKER}<script>alert(1)</script>`;
    for (const params of [
      { error: hostile },
      { error: "auth", error_description: hostile, next: hostile },
      { error: [hostile, "auth"] },
    ]) {
      const h = await render(params);
      expect(h).not.toContain(MARKER);
      expect(h).not.toContain("<script>");
    }
  });
});
