import { getStudioPaymentJurisdiction } from "@/lib/billing/payment-jurisdiction-server";
import { localDateString } from "@/lib/booking/tz";
import { loadOutstanding } from "@/lib/practice-finance/outstanding-read";
import { loadPracticeFinance } from "@/lib/practice-finance/repository";
import { overviewRange } from "@/lib/practice-finance/service-book";
import { loadServiceBook } from "@/lib/practice-finance/service-book-read";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";

import { BooksClient } from "./books-client";

export const dynamic = "force-dynamic";
export const maxDuration = 60;
export const metadata = { title: "Books" };

export default async function BooksPage() {
  const { practitioner, studio } = await requirePractitionerWithStudio();
  if (practitioner.role !== "owner") {
    return (
      <section className="rounded-lg border border-line bg-surface-sunken p-6 text-sm text-fg">
        Only the studio owner can see the studio&apos;s books.
      </section>
    );
  }
  const jurisdiction = await getStudioPaymentJurisdiction(studio.id);
  if (!jurisdiction.ok) {
    return <section className="rounded-lg border border-line bg-surface-sunken p-6 text-sm text-fg">Set the studio&apos;s country and currency in payment settings to use Books.</section>;
  }
  const who = { practitioner, studio };
  const { currency } = jurisdiction.jurisdiction;
  const now = new Date();
  // Constraint: these two never reject, so Books itself waits for neither.
  const reads = { service: loadServiceBook(who, currency, overviewRange(localDateString(now, studio.timezone)), now), owed: loadOutstanding(who, currency, now) };
  const read = await loadPracticeFinance(who, jurisdiction.jurisdiction);
  if (read.access !== "granted") {
    return <section className="rounded-lg border border-line bg-surface-sunken p-6 text-sm text-fg">Only the studio owner can see the studio&apos;s books.</section>;
  }
  if (!read.ok && read.recurringIncomplete) {
    return <section role="status">Recurring expenses are incomplete. Totals are unavailable until all due entries are saved. Refresh to continue.</section>;
  }
  if (!read.ok) {
    return <section className="rounded-lg border border-line bg-surface-sunken p-6 text-sm text-fg">Books couldn&apos;t load just now. Refresh to try again.</section>;
  }
  return <BooksClient data={read.data} reads={reads} studioId={studio.id} />;
}
