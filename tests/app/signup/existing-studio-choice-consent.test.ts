import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/app/(auth)/no-access/checkout-action", () => ({ beginAnotherStudioCheckout: async () => {} }));
vi.mock("@/app/signup/existing-actions", () => ({ openOwnedStudio: async () => {} }));
vi.mock("@/lib/subscriptions/owner-billing", () => ({ readOwnerBilling: async () => ({ billing: null }) }));

import { ExistingStudioChoice } from "@/app/signup/ExistingStudioChoice";
const textOf = (html: string): string => {
  let previous = "";
  let text = html;
  while (text !== previous) {
    previous = text;
    text = text.replace(/<[^>]*>/g, "");
  }
  return text;
};

// Codex P2 4817689370 (#1878): buying an additional studio asks for the current policies exactly as the first purchase and
// the owner invitation do: an unchecked, required box inside the purchase form, with the same wording and links.
const render = async (reason?: string) =>
  renderToStaticMarkup(await ExistingStudioChoice({ plan: "solo", studios: [{ studioId: "s1", studioName: "Glow" }], reason }));

describe("create another studio: the current-policies acceptance", () => {
  it("is an unchecked, required box inside the purchase form", async () => {
    const html = await render();
    const end = html.indexOf("Continue to payment for a new studio");
    const form = html.slice(html.lastIndexOf("<form", end), end);
    const box = form.match(/<input[^>]*name="consent"[^>]*>/)?.[0] ?? "";
    expect(box).toMatch(/type="checkbox"/);
    expect(box).toMatch(/required/);
    expect(box).not.toMatch(/checked/);
    expect(textOf(form)).toContain("I agree to the current Terms of Service and Privacy Policy.");
    expect(form).toContain('href="/terms"');
    expect(form).toContain('href="/privacy"');
  });

  it("has its own unchecked, required box for the monthly charge of the chosen plan only", async () => {
    const html = await render();
    const end = html.indexOf("Continue to payment for a new studio");
    const form = html.slice(html.lastIndexOf("<form", end), end);
    expect(textOf(form)).toContain(
      "I authorize Hone to charge my card $49 USD every month for the Solo plan, plus any tax that applies, until I cancel." +
        "Any tax that applies is added at checkout. Your subscription renews automatically every month, and we charge your card " +
        "each time, until you cancel. You can cancel at any time in Settings, Subscription, and keep full access until the end " +
        "of your current paid billing period.I agree to the current Terms of Service and Privacy Policy.",
    );
    expect(textOf(form)).not.toContain("$99");
    const box = form.match(/<input[^>]*name="charge_consent"[^>]*>/)?.[0] ?? "";
    expect(box).toMatch(/type="checkbox"/);
    expect(box).toMatch(/required/);
    expect(box).not.toMatch(/checked/);
    const id = box.match(/aria-describedby="([^"]+)"/)?.[1];
    expect(form).toContain(`<p id="${id}"`);
  });

  it("a purchase refused for a missing acceptance says why", async () => {
    expect(await render("checkout-charge")).toContain("Please confirm the monthly charge for your plan.");
    expect(await render("checkout-consent")).toContain("Please confirm you agree to the current Terms of Service and Privacy Policy.");
  });
});
