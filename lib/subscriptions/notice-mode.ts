import { CANONICAL_HOST } from "@/lib/marketing/content";
import { subscriptionNoticesToOwners, type SubscriptionEnv } from "./plans";

export type SubscriptionNoticeMode =
  | { kind: "test_inbox"; recipient: string }
  | { kind: "owners" }
  | { kind: "off" };

export function subscriptionNoticeMode(origin: string | null, env: SubscriptionEnv): SubscriptionNoticeMode {
  const recipient = env.HONE_BILLING_TEST_RECIPIENT?.trim();
  if (recipient) return { kind: "test_inbox", recipient };
  if (origin === CANONICAL_HOST && env.VERCEL_ENV !== "preview" && subscriptionNoticesToOwners(env)) return { kind: "owners" };
  return { kind: "off" };
}
