import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import type Stripe from "stripe";
import { PLATFORM_ENV, type StripePlatform } from "@/lib/stripe/platform-routing";
import { getStripe, getStripeFor } from "@/lib/stripe/server";

const store = new AsyncLocalStorage<StripePlatform>();

export function runWithWebhookPlatform<T>(platform: StripePlatform, fn: () => Promise<T>): Promise<T> {
  return store.run(platform, fn);
}

export function currentWebhookPlatform(): StripePlatform {
  return store.getStore() ?? "CA";
}

export function webhookSecretVariable(): string {
  return PLATFORM_ENV[currentWebhookPlatform()].webhookSecret;
}

export function webhookStripe(): Stripe {
  if (currentWebhookPlatform() === "US") {
    const stripe = getStripeFor("US");
    return stripe;
  }
  const stripe = getStripe();
  return stripe;
}

export async function usWebhookStudioPlatform(studioId: string, recordedPlatform: unknown): Promise<"ok" | "mismatch" | "read_failed"> {
  if (currentWebhookPlatform() !== "US") return "ok";
  if (recordedPlatform === "US") return "ok";
  if (recordedPlatform === "CA") return "mismatch";
  void studioId;
  return "mismatch";
}
