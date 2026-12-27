import { randomUUID } from "node:crypto";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ErrorState } from "@/components/ui/feedback-state";
import { PageHeader } from "@/components/ui/page-header";
import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
import { affectedStudios, billingKeySet, billingRuns, isOver, readTaxRegistrationNow, readTaxStudiosNow, taxDay } from "@/lib/subscriptions/tax-admin";
import { BILLING_IS_OFF } from "@/lib/subscriptions/tax-places";
import { TaxChangeForm } from "../tax-change-form";

export const dynamic = "force-dynamic";
export const maxDuration = 60;
export const metadata = { title: "Stop collecting tax · Admin", robots: { index: false, follow: false } };

export default async function EndTaxPage({ params }: { params: Promise<{ registration: string }> }) {
  await requirePlatformAdmin();
  const { registration: id } = await params;
  if (!billingKeySet() || !/^taxreg_[A-Za-z0-9]+$/.test(id)) notFound();
  if (!billingRuns()) {
    return (
      <div className="flex max-w-3xl flex-col gap-6">
        <div>
          <Link href="/admin/taxes" className="text-sm text-fg-muted hover:text-fg">Taxes</Link>
          <PageHeader className="mt-2" title="Stop collecting tax" />
        </div>
        <p role="status" className="text-sm">{BILLING_IS_OFF}</p>
      </div>
    );
  }
  const [read, studios] = await Promise.all([readTaxRegistrationNow(id).then((found) => ({ found }), () => null), readTaxStudiosNow()]);
  if (read && (!read.found?.place || isOver(read.found))) notFound();
  const r = read?.found;
  const coming = r?.state === "coming";
  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <div>
        <Link href="/admin/taxes" className="text-sm text-fg-muted hover:text-fg">Taxes</Link>
        {r?.place ? (
          <PageHeader className="mt-2" title={coming ? `Cancel the start in ${r.place.name}` : `Stop collecting in ${r.place.name}`} description={coming
            ? `It is set to start ${taxDay(r.from, r.place.zone)}. This changes nothing about Hone's registration with the government.`
            : `Collecting since ${taxDay(r.from, r.place.zone)}. This does not end Hone's registration with the government. There is no pause: to collect again later, start again.`} />
        ) : null}
      </div>
      {r?.place && studios ? <TaxChangeForm mode={coming ? "cancel" : "end"} registration={r.id} place={r.place.key} request={randomUUID()} studios={affectedStudios(studios)} />
        : <ErrorState title="Stripe did not answer" description="Hone shows who is affected before anything changes, so this waits." retry={{ href: "/admin/taxes/" + id }} />}
    </div>
  );
}
