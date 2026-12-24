import Link from "next/link";
import { readHoneRevenue, sumHoneFees, type HoneFeeSum } from "@/lib/admin/hone-revenue";
import { loadExemptStudios } from "@/lib/admin/platform-fee";
import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { ExemptStudios } from "./exempt-studios";

export const dynamic = "force-dynamic";

const amount = (cents: number) => (cents / 100).toFixed(2);
const known = (sum: HoneFeeSum, cents: number) => (sum.unknownPayments === 0 ? amount(cents) : `Not known for ${sum.unknownPayments} payment${sum.unknownPayments === 1 ? "" : "s"}`);

function FeeTable({ title, lead, rows }: { title: string; lead: string[]; rows: Array<{ id: string; lead: string[]; sum: HoneFeeSum }> }) {
  const cell = "px-3 py-2";
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-lg font-semibold">{title}</h2>
      <div className="overflow-x-auto rounded border">
        <table aria-label={`Hone transaction fee ${title.toLowerCase()}`} className="w-full text-sm">
          <thead>
            <tr className="border-b text-left text-neutral-600 dark:text-neutral-400">
              {lead.map((h) => <th key={h} scope="col" className={`${cell} font-medium`}>{h}</th>)}
              {["Payments", "Taken", "Returned", "Net"].map((h) => <th key={h} scope="col" className={`${cell} text-right font-medium`}>{h}</th>)}
            </tr>
          </thead>
          <tbody>
            {rows.map(({ id, lead: values, sum }) => (
              <tr key={id} className="border-b last:border-b-0">
                {values.map((v, i) => (i === 0 ? <th key={i} scope="row" className={`${cell} text-left font-medium`}>{v}</th> : <td key={i} className={cell}>{v}</td>))}
                <td className={`${cell} text-right tabular-nums`}>{sum.payments}</td>
                <td className={`${cell} text-right tabular-nums`}>{amount(sum.grossCents)}</td>
                <td className={`${cell} text-right tabular-nums`}>{known(sum, sum.returnedCents)}</td>
                <td className={`${cell} text-right font-semibold tabular-nums`}>{known(sum, sum.netCents)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export default async function RevenuePage() {
  await requirePlatformAdmin();
  const admin = createAdminClient();
  const [revenue, exempt] = await Promise.all([readHoneRevenue(admin), loadExemptStudios(admin)]);
  const by = (keyOf: Parameters<typeof sumHoneFees>[1]) => (revenue.kind === "ok" ? sumHoneFees(revenue.fees, keyOf) : []);
  const studio = (id: string) => (revenue.kind === "ok" ? revenue.studios.get(id) : undefined) ?? { name: "Removed studio", country: "Not set" };
  return (
    <div className="flex flex-col gap-8">
      <div>
        <h1 className="text-2xl font-semibold">Hone revenue</h1>
        <p className="mt-2 text-sm text-neutral-600 dark:text-neutral-400">The Hone transaction fee from live card payments. What clients pay studios is not Hone&apos;s revenue and is not shown here.</p>
      </div>
      {revenue.kind === "not_available" ? (
        <p className="rounded border px-3 py-2 text-sm">Not available yet (migration pending).</p>
      ) : revenue.kind === "failed" ? (
        <p role="alert" className="rounded border border-red-600 px-3 py-2 text-sm">The fees couldn&apos;t be read, so no figure is shown. Reload to try again.</p>
      ) : revenue.fees.length === 0 ? (
        <p className="rounded border px-3 py-2 text-sm">No Hone transaction fee has been taken yet.</p>
      ) : (
        <>
          <FeeTable title="By currency" lead={["Currency"]} rows={by((f) => f.currency).sort((a, b) => a.key.localeCompare(b.key)).map((sum) => ({ id: sum.key, lead: [sum.currency], sum }))} />
          <FeeTable title="By studio" lead={["Studio", "Country", "Currency"]} rows={by((f) => f.studioId).map((sum) => ({ id: `${sum.key}|${sum.currency}`, lead: [studio(sum.key).name, studio(sum.key).country, sum.currency], sum })).sort((a, b) => a.lead[0]!.localeCompare(b.lead[0]!))} />
          <FeeTable title="By month" lead={["Month of the payment (UTC)", "Currency"]} rows={by((f) => f.month).sort((a, b) => b.key.localeCompare(a.key) || a.currency.localeCompare(b.currency)).map((sum) => ({ id: `${sum.key}|${sum.currency}`, lead: [sum.key, sum.currency], sum }))} />
          <p className="text-sm text-neutral-600 dark:text-neutral-400">A returned fee counts in the month of its payment. Currencies are never added together. Not known: the payment hasn&apos;t been compared with Stripe yet, or a person has to look at it. Hone compares once a day.</p>
        </>
      )}
      <ExemptStudios exempt={exempt} />
      <section>
        <h2 className="text-lg font-semibold">Subscriptions</h2>
        <p className="mt-2 text-sm text-neutral-600 dark:text-neutral-400">What studios pay for their plan is on <Link href="/admin/subscriptions" className="underline">Subscriptions</Link>.</p>
      </section>
    </div>
  );
}
