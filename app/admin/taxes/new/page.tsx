import { randomUUID } from "node:crypto";
import Link from "next/link";
import { ErrorState } from "@/components/ui/feedback-state";
import { PageHeader } from "@/components/ui/page-header";
import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
import { affectedStudios, billingKeySet, billingRuns, readTaxStudiosNow } from "@/lib/subscriptions/tax-admin";
import { BILLING_IS_OFF } from "@/lib/subscriptions/tax-places";
import { TaxChangeForm } from "../tax-change-form";

export const dynamic = "force-dynamic";
export const maxDuration = 60;
export const metadata = { title: "Start collecting tax · Admin", robots: { index: false, follow: false } };

export default async function StartTaxPage() {
  await requirePlatformAdmin();
  const on = billingRuns();
  const studios = on && billingKeySet() ? await readTaxStudiosNow() : null;
  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <div>
        <Link href="/admin/taxes" className="text-sm text-fg-muted hover:text-fg">Taxes</Link>
        <PageHeader className="mt-2" title="Start collecting tax" description="Only for a place where Hone is already registered. This tells Stripe to add the tax. It does not register Hone with a government. Collection cannot be paused, only ended." />
      </div>
      {!on ? <p role="status" className="text-sm">{BILLING_IS_OFF}</p>
        : studios ? <TaxChangeForm mode="start" request={randomUUID()} studios={affectedStudios(studios)} />
        : <ErrorState title="The studios could not be read" description="Hone shows who is affected before anything changes, so this waits." retry={{ href: "/admin/taxes/new" }} />}
    </div>
  );
}
