import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { listPortalReceipts } from "@/lib/portal/receipts";
import { requirePortalSessionForAction } from "@/lib/portal/session";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Your receipts", robots: { index: false } };

const portalReceiptHref = (source: string, id: string) => `/portal/receipts/${source}/${id}`;

export default async function PortalReceiptsPage() {
  const access = await requirePortalSessionForAction("Please sign in to your portal.");
  if (!access.ok) redirect("/portal/login");
  const rows = await listPortalReceipts(access.session);
  const date = new Intl.DateTimeFormat("en-CA", { dateStyle: "medium" });
  return (
    <main className="mx-auto w-full max-w-2xl px-4 py-8 sm:px-6">
      <Link href="/portal" className="text-sm font-medium underline underline-offset-2">Back to your portal</Link>
      <h1 className="mt-4 text-2xl font-semibold">Your receipts</h1>
      <p className="mt-1 text-sm text-neutral-600">Paid visits, newest first. Amounts you still owe are not receipts.</p>
      {rows === null ? (
        <p role="alert" className="mt-6 text-sm">Your receipts could not be loaded. Try again.</p>
      ) : rows.length === 0 ? (
        <p className="mt-6 text-sm">No receipts yet.</p>
      ) : (
        <ul className="mt-6 divide-y divide-neutral-200 rounded-lg border border-neutral-200" data-testid="portal-receipts">
          {rows.map((row) => (
            <li key={`${row.source}:${row.id}`} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
              <span className="text-sm">
                <span className="font-medium">{row.label}, {row.amount}</span>
                <span className="block text-neutral-600">{date.format(new Date(row.paidAt))}</span>
              </span>
              <span className="flex gap-4 text-sm font-medium">
                <Link href={portalReceiptHref(row.source, row.id)} aria-label={`View receipt for ${row.label}, ${row.amount}`}
                  className="flex min-h-[44px] items-center underline underline-offset-2">View</Link>
                <a download href={`${portalReceiptHref(row.source, row.id)}/download`} aria-label={`Download PDF for ${row.label}, ${row.amount}`}
                  className="flex min-h-[44px] items-center underline underline-offset-2">PDF</a>
              </span>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
