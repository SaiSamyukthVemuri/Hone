import "server-only";
import { resolveStudioPlatform } from "@/lib/stripe/studio-platform";
import { resolveStripePublishableKey, type PublishableKeyResolution } from "@/lib/stripe/publishable-key";

export async function resolveStudioPublishableKey(studioId: string): Promise<PublishableKeyResolution> {
  const route = await resolveStudioPlatform(studioId, "existing_account");
  if (!route.ok) return { ok: false, reason: "missing" };
  return resolveStripePublishableKey(route.platform);
}

export async function studioPublishableKeyOk(studioId: string): Promise<boolean> {
  return (await resolveStudioPublishableKey(studioId)).ok;
}
