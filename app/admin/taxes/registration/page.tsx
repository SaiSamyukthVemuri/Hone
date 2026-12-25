import { Suspense } from "react";
import Link from "next/link";
import { AdminHeader, Card, Tag } from "@/components/admin/kit";
import { FOCUS_RING, cx } from "@/components/ui/control-base";
import { one, type RawParams } from "@/lib/admin/business/period";
import { REGISTRATION_PLACES } from "@/lib/admin/business/places";
import { loadTaxReviews } from "@/lib/admin/business/tax-review-reads";
import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
import { billingKeySet, isOver, taxDay } from "@/lib/subscriptions/tax-admin";
import { createBillingStripeClient } from "@/lib/subscriptions/billing-client";
import { RegistrationForm } from "../review-forms";

export const dynamic = "force-dynamic";
export const metadata = { title: "Review registration · Admin", robots: { index: false, follow: false } };

export default async function RegistrationReviewPage({ searchParams }: { searchParams: Promise<RawParams> }) {
  await requirePlatformAdmin();
  const key = one((await searchParams).place);
  const place = REGISTRATION_PLACES.find((p) => p.key === key) ?? REGISTRATION_PLACES[0]!;
  const { registrations, sample } = await loadTaxReviews();
  const known = registrations?.find((r) => r.place === place.key) ?? null;
  return (
    <>
      <Link href="/admin/taxes" className={cx("inline-flex min-h-[44px] items-center rounded-sm text-sm text-fg-muted hover:text-fg sm:min-h-8", FOCUS_RING)}>← Taxes</Link>
      <AdminHeader title={"Registration in " + place.name} facts={[place.tax]} />
      <div className="mt-6 grid items-start gap-5 lg:grid-cols-[minmax(0,595fr)_minmax(0,460fr)]">
        <Card title="Confirm the details" className="pb-7">
          <div className="pt-4">{registrations ? <RegistrationForm place={place.key} name={place.name} known={known} /> : <p role="alert" className="text-danger-fg">Earlier reviews could not be read. Reload the page to try again.</p>}</div>
        </Card>
        <Card title="What this changes" className="pb-7">
          <ul className="list-disc space-y-3 pl-5 pt-4 text-[0.9375rem] leading-relaxed">
            <li>Saving keeps these details for you. Stripe is not told, and no studio is charged or emailed.</li>
            <li>Hone does not check the number with a tax office.</li>
            <li>Starting to collect is a separate step on Taxes. From that day Stripe adds tax to the invoices of studios there, and Hone emails the owners first.</li>
          </ul>
          <h3 className="mt-6 border-t border-line pt-4 text-[0.9375rem] font-bold">Collecting there now</h3>
          <div className="pt-2">{sample ? <Tag tone="neutral">Not part of the sample data</Tag> : <Suspense fallback={<span role="status" className="text-sm text-fg-muted">Asking Stripe…</span>}><CollectingNow place={place.key} /></Suspense>}</div>
        </Card>
      </div>
    </>
  );
}

async function CollectingNow({ place }: { place: string }) {
  await requirePlatformAdmin();
  const list = billingKeySet() ? await createBillingStripeClient(process.env).taxRegistrations().catch(() => null) : null;
  if (!list) return <Tag tone="warning">Unknown, Stripe did not answer</Tag>;
  const found = list.find((r) => r.place?.key === place && !isOver(r));
  if (!found) return <Tag tone="neutral">No</Tag>;
  return <Tag tone={found.state === "active" ? "success" : "info"}>{found.state === "active" ? "Yes, since " : "Starts "}{taxDay(found.from, found.place?.zone ?? "UTC")}</Tag>;
}
