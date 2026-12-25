import { isTestSite } from "@/lib/legal/policy-dates";

// Constraint: a name for the test site only; the wording is still a draft and this name never goes to main.
// Constraint: shown to studio owners only, never on a client's price, portal or receipt.
export const PLATFORM_FEE_WORDING_VERSION = "test-site-2026-12-25";
export const PLATFORM_FEE_HEADING = "Hone's 0.5% platform fee on card payments";
export const platformFeeSummary = (currency: "usd" | "cad"): string =>
  `Your studio pays Hone 0.5% of each treatment payment it takes by card through Hone, including any tax on the treatment. For a payment of $100.00 ${currency.toUpperCase()}, that is $0.50 ${currency.toUpperCase()}.`;
export const PLATFORM_FEE_POINTS = [
  "Stripe charges its own processing fees separately. Hone's fee is on top of those.",
  "Your clients pay your price. The fee is not added to it and is not on their receipt.",
  "When you refund a payment or lose a payment dispute, Hone returns the same share of its fee. A full refund returns all of it.",
  "Cash, e-transfers and other payments you take outside Hone have no fee. Neither do late cancellation and no-show fees.",
] as const;
// Constraint: the Terms are the full text; the card is its short form and must not say more than they do.
export const PLATFORM_FEE_TERMS_LINK = "Read the full text in section 8 of the Terms";
export const PLATFORM_FEE_STATEMENT =
  "I agree that Hone will deduct a 0.5% platform fee from eligible client payments processed through Hone, in addition to payment processing fees.";
export const PLATFORM_FEE_ACCEPT_LABEL = "Accept the 0.5% platform fee";
export const PLATFORM_FEE_STARTS_NOW = "The fee starts as soon as you accept. It applies from your first treatment payment by card.";
export const PLATFORM_FEE_ASK_SUPPORT = "Hone has to set up the fee for this studio first. Nothing was changed. Contact Hone support.";
export const PLATFORM_FEE_CLOSED = "This fee cannot be accepted right now. Nothing was changed. Load the page again.";
export const PLATFORM_FEE_NOT_TICKED = "Tick the box to accept the fee.";
export const PLATFORM_FEE_OTHER_WORDING = "These words changed since you opened the page. Load the page again and read them. Nothing was saved.";
const onThisMachine = (origin: string | undefined): boolean => /^http:\/\/localhost(:\d+)?\/?$/.test(origin ?? "");
// Constraint: nobody accepts a draft, and words written for the test site count only there and on localhost.
export const platformFeeWordingRefused = (version: string, origin = process.env.NEXT_PUBLIC_APP_ORIGIN): boolean =>
  /^\s*draft/i.test(version) || (/^\s*test-site/i.test(version) && !isTestSite(origin) && !onThisMachine(origin));
export const PLATFORM_FEE_ACCEPT_FIRST = "Read and accept Hone's 0.5% platform fee on this page before you connect Stripe.";
export const PLATFORM_FEE_CHECK_FAILED = "Hone could not check the fee for this studio. Nothing was changed. Try again in a moment.";
const NOT_ON_YET = "The fee is not switched on for your studio yet.";
export const platformFeeNotOnYet = (required: boolean): string =>
  required ? `${NOT_ON_YET} Until it is, Hone refuses card payments for treatments and charges nothing.` : NOT_ON_YET;
export const PLATFORM_FEE_NOT_OPEN_HEADING = "Card payments for treatments are not open for this studio yet";
export const PLATFORM_FEE_NOT_OPEN_POINTS = [
  "You can connect Stripe now. Until Hone opens card payments for this studio, Hone refuses each one and charges nothing.",
  "First Hone sets up its 0.5% platform fee for this studio. You read and accept it on this page.",
  "Contact Hone support before you plan your first card payment.",
] as const;