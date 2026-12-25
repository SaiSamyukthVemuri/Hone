import { expect, it, vi } from "vitest";
// @ts-expect-error - .mjs utility ships without type declarations
import { COUPONS, setUpCoupons } from "../../scripts/agreed-price-coupons.mjs";
import { agreedCoupon, agreedDiscount, termsOfCoupon } from "@/lib/subscriptions/agreed-price";
import { PLAN_KEYS } from "@/lib/subscriptions/plans";

type Coupon = { id: string; amount_off: number; duration: string; duration_in_months?: number };
const missing = Object.assign(new Error("none"), { code: "resource_missing" });
function stripe(found: Record<string, unknown> = {}) {
  const create = vi.fn(async (coupon: Coupon) => ({ ...coupon, valid: true, livemode: false }));
  const retrieve = vi.fn(async (id: string) => { if (!found[id]) throw missing; return found[id]; });
  return { coupons: { create, retrieve } };
}

it("makes the coupons that the Checkout asks for", () => {
  const wanted = PLAN_KEYS.flatMap((plan) => ([1, 3, null] as const).map((months) => ({
    id: agreedCoupon({ plan, months }), amount_off: agreedDiscount(plan), duration: months === 1 ? "once" : months ? "repeating" : "forever",
  })));
  expect(COUPONS).toEqual(wanted.map((coupon) => expect.objectContaining(coupon)));
  for (const { id } of COUPONS as Coupon[]) expect(agreedCoupon(termsOfCoupon(id)!)).toBe(id);
});

it("changes nothing without --apply, then adds only what is missing, and names a wrong one", async () => {
  const dry = stripe();
  expect((await setUpCoupons(dry, false)).map(([, state]: string[]) => state)).toEqual(Array(6).fill("missing"));
  expect(dry.coupons.create).not.toHaveBeenCalled();
  const [first, second] = COUPONS as Coupon[];
  const some = stripe({ [first.id]: { ...first, valid: true, livemode: false }, [second.id]: { ...second, amount_off: 1, valid: true, livemode: false } });
  expect((await setUpCoupons(some, true)).map(([, state]: string[]) => state)).toEqual(["right", "WRONG", "made", "made", "made", "made"]);
  expect(some.coupons.create).toHaveBeenCalledTimes(4);
});

it("stops on any other answer from Stripe", async () => {
  const down = { coupons: { create: vi.fn(), retrieve: vi.fn(async () => { throw new Error("down"); }) } };
  await expect(setUpCoupons(down, true)).rejects.toThrow("down");
  expect(down.coupons.create).not.toHaveBeenCalled();
});
