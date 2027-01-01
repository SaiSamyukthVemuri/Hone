// @vitest-environment jsdom
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ usePathname: () => "/pricing", useRouter: () => ({ push: () => undefined, refresh: () => undefined }) }));
vi.mock("next/image", () => ({ default: () => null }));
vi.mock("next/font/local", () => ({ default: () => ({ className: "", variable: "", style: { fontFamily: "x" } }) }));
vi.mock("@/app/_components/SafeAnalytics", () => ({ SafeAnalytics: () => null }));
import HomePage from "@/app/page";
import PricingPage from "@/app/pricing/page";
import { PlanChoice } from "@/components/billing/plan-choice";
import { CONTACT_EMAIL } from "@/lib/marketing/content";
import { SELF_SERVE_PRICING_FOOTNOTE } from "@/lib/subscriptions/plan-selection";

const words = (page: ReactElement) => {
  const { body } = new DOMParser().parseFromString(renderToStaticMarkup(page), "text/html");
  for (const script of body.querySelectorAll("script")) script.remove();
  const texts: string[] = [];
  for (const walk = document.createTreeWalker(body, NodeFilter.SHOW_TEXT); walk.nextNode(); ) texts.push(walk.currentNode.nodeValue!);
  return texts.join(" ").replace(/\s+/g, " ");
};
const TAX = /plus tax where it applies/g;
afterEach(() => vi.unstubAllEnvs());

describe("what a visitor reads when everybody can sign up", () => {
  it.each([["pricing", PricingPage], ["home", HomePage]])("%s: tax stands at both prices, and nobody is told to wait for guided onboarding", (_name, Page) => {
    vi.stubEnv("HONE_SELF_SERVE_CHECKOUT_ENABLED", "true");
    const text = words(createElement(Page as () => ReactElement));
    expect(text.match(TAX)!.length).toBeGreaterThanOrEqual(2);
    expect(text).toContain("Your studio opens when you pay");
    expect(text).not.toMatch(/guided onboarding|founder-led|only once your plan is confirmed/i);
  });

  it("the cost question names the tax too, and the footnote the address for a larger team", () => {
    vi.stubEnv("HONE_SELF_SERVE_CHECKOUT_ENABLED", "true");
    expect(words(createElement(PricingPage))).toContain("All prices are in US dollars (USD), plus tax where it applies.");
    expect(SELF_SERVE_PRICING_FOOTNOTE).toContain(CONTACT_EMAIL);
  });

  it("the plan cards before the payment say it as well", () => {
    expect(words(createElement(PlanChoice, { plan: null } as Parameters<typeof PlanChoice>[0])).match(TAX)).toHaveLength(2);
  });
});

describe("what a visitor reads while sign-up is by invitation", () => {
  it("setup is still with Hone, and the tax is named", () => {
    vi.stubEnv("HONE_SELF_SERVE_CHECKOUT_ENABLED", "");
    const text = words(createElement(PricingPage));
    expect(text).toContain("Founder-led setup");
    expect(text).not.toContain("Your studio opens when you pay");
    expect(text.match(TAX)!.length).toBeGreaterThanOrEqual(2);
  });
});
