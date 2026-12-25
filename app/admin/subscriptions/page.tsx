import { readHeldPurchases, readSubscriptions } from "@/lib/admin/console-reads";
import { readUnfinishedHeld, studiosToLink } from "@/lib/admin/held";
import { readSubscriptionQuery } from "@/lib/admin/business/subscription-list";
import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
import { isBillingLive } from "@/lib/subscriptions/billing-mode";
import { billingKeySet } from "@/lib/subscriptions/tax-admin";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { BusinessFilters, openBusinessPage, type AdminPageProps } from "../business-page";
import { HeldSections, type HeldFacts } from "./held-sections";
import { SubscriptionsView } from "./subscriptions-view";

export const dynamic = "force-dynamic";
export const maxDuration = 60;
export const metadata = { title: "Subscriptions · Admin", robots: { index: false, follow: false } };

async function readHeld(names: Map<string, string>): Promise<HeldFacts> {
  const admin = createAdminClient();
  const linked = billingKeySet();
  const [held, subscriptions] = await Promise.all([readHeldPurchases(admin), readSubscriptions(admin)]);
  const taken = new Set((subscriptions ?? []).map((s) => s.studioId));
  const links = new Map(await Promise.all((held ?? []).map(async (h) =>
    [h.id, (await studiosToLink(admin, h))?.filter((id) => !taken.has(id)).map((id) => ({ id, name: names.get(id) ?? "Name unknown" })) ?? null] as const)));
  return { held, unfinished: await readUnfinishedHeld(admin, held), links, linked, live: linked && isBillingLive(process.env) };
}

export default async function SubscriptionsPage(props: AdminPageProps) {
  await requirePlatformAdmin();
  const page = await openBusinessPage(props);
  const held = page.sample ? null : <HeldSections {...await readHeld(new Map(page.book.studios.map((s) => [s.id, s.name])))} />;
  return <SubscriptionsView {...page} query={readSubscriptionQuery(page.params)} controls={<BusinessFilters {...page} />} held={held} />;
}
