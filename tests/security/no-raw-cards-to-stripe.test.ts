import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import Stripe from "stripe";
import { describe, expect, it, vi } from "vitest";
import { openStripeTestClient, RAW_CARD_REFUSED, sendsRawCard } from "../../scripts/lib/stripe-test-client.mjs";

const SELF = "tests/security/no-raw-cards-to-stripe.test.ts";
const CLIENT = "scripts/lib/stripe-test-client.mjs";

const RAW_CARD_SHAPES: ReadonlyArray<readonly [string, RegExp]> = [
  ["a card object with a number or security code", /\bcard["']?\s*:\s*\{[^}]*\b(?:number|cvc)\b["']?\s*[:,}]/],
  ["a form field card[number] or card[cvc]", /\bcard["']?\]?\[["']?(?:number|cvc)\b/],
  ["a token made from card details", /\btokens\.create\s*\(|\/v1\/tokens\b/],
  ["a card field of our own", /cc-(?:number|csc)\b/],
];

const rawCardShapes = (source: string) => RAW_CARD_SHAPES.filter(([, shape]) => shape.test(source)).map(([name]) => name);

const sources = () =>
  execFileSync("git", ["ls-files", "-co", "--exclude-standard", "--", "*.ts", "*.tsx", "*.js", "*.jsx", "*.mjs", "*.cjs", "*.sh", "*.py"], { encoding: "utf8" })
    .split("\n")
    .filter((file) => file && file !== SELF && file !== CLIENT);

describe("card details never go from our code to Stripe's API", () => {
  it("finds no raw card submission in application code, scripts or tests", () => {
    const files = sources();
    expect(files.length).toBeGreaterThan(1000);
    const found = files.flatMap((file) => {
      let source = "";
      try {
        source = readFileSync(file, "utf8");
      } catch {
        return [];
      }
      return rawCardShapes(source).map((name) => `${file}: ${name}`);
    });
    expect(found).toEqual([]);
  }, 30_000);

  it.each([
    'stripe.paymentMethods.create({ type: "card", card: { number: process.env.CARD, exp_month: 12, cvc: "123" } })',
    "stripe.paymentMethods.create({ card: { exp_month: 12, number } })",
    'stripe.paymentIntents.create({ payment_method_data: { type: "card", card: {\n  number: n,\n } } })',
    'body: "card[number]=" + n',
    'form.set("payment_method_data[card][number]", n)',
    "stripe.tokens.create({ card })",
    'fetch("https://api.stripe.com/v1/tokens")',
    '<input autoComplete="cc-number" />',
  ])("recognises %s", (source) => {
    expect(rawCardShapes(source)).not.toEqual([]);
  });

  it.each([
    'stripe.paymentIntents.create({ payment_method: "pm_card_visa" })',
    'stripe.paymentMethods.create({ type: "card", card: { token: "tok_visa" } })',
    "stripe.confirmCardSetup(secret, { payment_method: { card: field } })",
    "type Row = (typeof ROWS)[number];",
    "form.locator('input[name=\"number\"]').fill(card)",
  ])("allows %s", (source) => {
    expect(rawCardShapes(source)).toEqual([]);
  });
});

describe("the sandbox client", () => {
  const open = () => {
    const fetchFn = vi.fn(async () => new Response(JSON.stringify({ id: "pm_1", object: "payment_method" }), { status: 200 }));
    const stripe = openStripeTestClient("sk_test_synthetic", {
      maxNetworkRetries: 0,
      httpClient: Stripe.createFetchHttpClient(fetchFn as unknown as typeof fetch),
    });
    return { stripe, fetchFn };
  };

  it("sends nothing when a request carries a card number", async () => {
    const { stripe, fetchFn } = open();
    const call = stripe.paymentMethods.create({ type: "card", card: { number: "0000", exp_month: 12, exp_year: 2034, cvc: "000" } });
    await expect(call).rejects.toMatchObject({ detail: { message: RAW_CARD_REFUSED } });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("sends a named test payment method", async () => {
    const { stripe, fetchFn } = open();
    await stripe.paymentMethods.attach("pm_card_visa", { customer: "cus_1" });
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it.each(["sk_live_synthetic", "", undefined])("refuses the key %s", (key) => {
    expect(() => openStripeTestClient(key)).toThrow("A Stripe test key is required.");
  });

  it("reads encoded, nested and JSON bodies", () => {
    expect(sendsRawCard("type=card&card%5Bnumber%5D=1")).toBe(true);
    expect(sendsRawCard("payment_method_data[card][cvc]=1")).toBe(true);
    expect(sendsRawCard('{"card":{"number":"1"}}')).toBe(true);
    expect(sendsRawCard("amount=100&payment_method=pm_card_visa")).toBe(false);
    expect(sendsRawCard("description=100%&metadata[order_number]=7")).toBe(false);
    expect(sendsRawCard(null)).toBe(false);
  });
});
