import { describe, expect, it } from "vitest";
import {
  openStudioPath,
  RETURN_TO_COOKIE,
  returnToDestination,
  returnToKeyFor,
  returnToKeyFromCookieHeader,
  returnToStudio,
} from "@/lib/auth/return-to";

// #1878 (Sam): the Welcome to Hone link opens its studio on the FIRST click, signed out included. The sign-in return may
// carry exactly ONE more shape: /open-studio?studio=<uuid> (and the invited owner's /accept-invitation?studio=<uuid>). An
// exact path, the single `studio` parameter matched by a strict UUID pattern, nothing else; anything else is the default.
// The parameter grants nothing: /open-studio re-checks ownership after sign-in.
const B = "22222222-2222-4222-8222-222222222222";

describe("the studio return", () => {
  it("maps exactly /open-studio?studio=<uuid> and /accept-invitation?studio=<uuid> to a key and back", () => {
    for (const [p, dest] of [["/open-studio", `/open-studio?studio=${B}`], ["/accept-invitation", `/accept-invitation?studio=${B}`]] as const) {
      const key = returnToKeyFor(p, `?studio=${B}`);
      expect(key, p).not.toBeNull();
      expect(returnToDestination(key)).toBe(dest);
      expect(returnToKeyFromCookieHeader(`a=b; ${RETURN_TO_COOKIE}=${key}`)).toBe(key);
    }
    // An upper-case UUID is the same studio, carried in canonical lower case.
    expect(returnToDestination(returnToKeyFor("/open-studio", `?studio=${B.toUpperCase()}`))).toBe(`/open-studio?studio=${B}`);
  });

  it.each([
    `?studio=${B}&x=1`,
    `?x=1&studio=${B}`,
    `?studio=${B}&studio=${B}`,
    `?studio=${B}x`,
    `?studio=${B.slice(0, -1)}`,
    `?Studio=${B}`,
    `?studio=not-a-uuid`,
    `?studio=`,
    `?studio=%2F%2Fevil`,
    `?studio=//evil`,
    `?studio=https://evil.example`,
    `?studio=${encodeURIComponent(B)}%00`,
    `?studio=${B}%0d%0aLocation:%20https://evil.example`,
    "",
  ])("refuses the query %j", (q) => {
    expect(returnToKeyFor("/open-studio", q)).toBeNull();
    expect(returnToKeyFor("/accept-invitation", q)).toBeNull();
  });

  it.each(["/open-studio/x", "/OPEN-STUDIO", "/open-studio%2F", "//open-studio", "/open-studiox", "/x/open-studio"])("refuses the path %j", (p) => {
    expect(returnToKeyFor(p, `?studio=${B}`)).toBeNull();
  });

  it.each([
    `open_studio_${B}x`,
    `open_studio_${B}/../x`,
    "open_studio_",
    `open_studio_//evil`,
    `OPEN_STUDIO_${B}`,
    `open_studio_${B}%3Bx`,
    `accept_invitation_https://evil.example`,
    `waitlist_${B}`,
  ])("a tampered key %j resolves to nothing", (key) => {
    expect(returnToDestination(key)).toBeNull();
    expect(returnToKeyFromCookieHeader(`${RETURN_TO_COOKIE}=${key}`)).toBeNull();
  });

  // #1878 (Codex P2 4819147929): a subscription email opens the billed studio's subscription page. One more exact shape,
  // /open-studio?studio=<uuid>&next=/settings/subscription, spelled exactly as openStudioPath writes it (literal slashes, this
  // order); `next` is an allowlist of that one page.
  it("carries a subscription email's link, exactly as openStudioPath writes it, to a key and back", () => {
    const link = openStudioPath(B, "/settings/subscription");
    expect(link).toBe(`/open-studio?studio=${B}&next=/settings/subscription`);
    expect(openStudioPath(B)).toBe(`/open-studio?studio=${B}`);
    const url = new URL("https://twin.example.test" + link);
    const key = returnToKeyFor(url.pathname, url.search);
    expect(key).not.toBeNull();
    expect(key).not.toBe(returnToKeyFor("/open-studio", `?studio=${B}`));
    expect(returnToDestination(key)).toBe(link);
    expect(returnToKeyFromCookieHeader(`${RETURN_TO_COOKIE}=${key}`)).toBe(key);
    expect(returnToStudio(link)).toBe(B);
    expect(returnToDestination(returnToKeyFor("/open-studio", `?studio=${B.toUpperCase()}&next=/settings/subscription`))).toBe(link);
  });

  // On Vercel the middleware sees the query re-serialized (`next=%2Fsettings%2Fsubscription`), found on the Twin: both spellings
  // are the same value and carry the same key.
  it("carries the encoded spelling the deployed middleware sees, to the same key", () => {
    const literal = returnToKeyFor("/open-studio", `?studio=${B}&next=/settings/subscription`);
    expect(literal).not.toBeNull();
    expect(returnToKeyFor("/open-studio", `?studio=${B}&next=%2Fsettings%2Fsubscription`)).toBe(literal);
    expect(returnToKeyFor("/open-studio", `?studio=${B}&next=%2fsettings%2fsubscription`)).toBe(literal);
    expect(returnToDestination(literal)).toBe(`/open-studio?studio=${B}&next=/settings/subscription`);
  });

  it.each([
    `?next=/settings/subscription&studio=${B}`,
    `?studio=${B}&next=%2F%2Fevil.example`,
    `?studio=${B}&next=%2Fsettings%2Fsubscription%2F`,
    `?studio=${B}&next=/settings/subscription%00`,
    `?studio=${B}&next=/settings/subscription&x=1`,
    `?studio=${B}&next=/settings/subscription&next=/settings/subscription`,
    `?studio=${B}&next=/settings/subscription/`,
    `?studio=${B}&next=/settings/subscriptionx`,
    `?studio=${B}&next=/Settings/Subscription`,
    `?studio=${B}&next=//evil.example`,
    `?studio=${B}&next=https://evil.example/settings/subscription`,
    `?studio=${B}&next=/settings/waitlist`,
    `?studio=${B}&next=/dashboard`,
    `?studio=${B}&next=`,
    `?studio=${B}&Next=/settings/subscription`,
  ])("refuses the next %j", (q) => {
    expect(returnToKeyFor("/open-studio", q)).toBeNull();
  });

  it("the acceptance page takes no next", () => {
    expect(returnToKeyFor("/accept-invitation", `?studio=${B}&next=/settings/subscription`)).toBeNull();
  });

  it.each([
    `open_studio_subscription_${B}x`,
    `open_studio_subscription_`,
    `open_studio_subscription_${B}&next=//evil`,
    `accept_invitation_subscription_${B}`,
    `open_studio_waitlist_${B}`,
  ])("a tampered subscription key %j resolves to nothing", (key) => {
    expect(returnToDestination(key)).toBeNull();
  });

  it("names the studio of a studio destination only, for the invitation outcomes to keep it", () => {
    expect(returnToStudio(`/open-studio?studio=${B}`)).toBe(B);
    expect(returnToStudio(`/accept-invitation?studio=${B}`)).toBe(B);
    for (const d of [
      "/dashboard",
      "/waitlist",
      `/open-studio?studio=${B}&x=1`,
      `/open-studio?studio=${B}&next=//evil`,
      `/accept-invitation?studio=${B}&next=/settings/subscription`,
      `/settings?studio=${B}`,
      `https://evil.example/open-studio?studio=${B}`,
    ]) {
      expect(returnToStudio(d), d).toBeNull();
    }
  });
});
