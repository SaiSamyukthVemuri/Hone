import { createAdminClient } from "@/lib/supabase/admin-server";
import { inferStripeLivemode } from "@/lib/stripe/server";

type Props = { kind: "receipts" | "forms"; studioId: string; clientId: string };

async function records({ kind, studioId, clientId }: Props) {
  const db = createAdminClient();
  if (kind === "receipts") {
    const { data, error } = await db.from("payment_charge_attempts")
      .select("id,amount_cents,currency,charged_at,visit_bill_id")
      .eq("studio_id", studioId).eq("client_id", clientId)
      .eq("status", "succeeded").eq("stripe_livemode", inferStripeLivemode())
      .not("stripe_payment_intent_id", "is", null).not("charged_at", "is", null)
      .order("charged_at", { ascending: false });
    if (error) throw error;
    const currencies = new Map<string, Intl.NumberFormat>();
    return data.map(row => {
      let formatter = currencies.get(row.currency);
      if (!formatter) {
        formatter = new Intl.NumberFormat("en-CA", { style: "currency", currency: row.currency, currencyDisplay: "code" });
        currencies.set(row.currency, formatter);
      }
      return {
        kind: "receipt", downloadable: row.visit_bill_id === null, id: row.id, date: row.charged_at,
        title: formatter.format(row.amount_cents / 100),
      };
    });
  }
  const [intake, consent] = await Promise.all([
    db.from("client_intake_forms").select("id,submitted_at")
      .eq("studio_id", studioId).eq("client_id", clientId)
      .is("deleted_at", null).in("status", ["submitted","reviewed"]).not("submitted_at", "is", null),
    db.from("client_consent_signatures").select("id,template_title_snapshot,signed_at,template_version,response")
      .eq("studio_id", studioId).eq("client_id", clientId),
  ]);
  if (intake.error || consent.error) throw new Error("Unavailable");
  return [
    ...intake.data.map(row => ({ kind: "intake", id: row.id, title: "Health intake", date: row.submitted_at })),
    ...consent.data.map(row => ({ kind: "consent", id: row.id, title: `${row.template_title_snapshot} · v${row.template_version} · ${row.response}`, date: row.signed_at })),
  ].sort((a,b) => Date.parse(b.date) - Date.parse(a.date));
}

export async function PortalDocuments(props: Props) {
  const rows = await records(props).catch(() => null);
  const receipts = props.kind === "receipts";
  let dates: Intl.DateTimeFormat | undefined;
  return <section className="my-4 rounded-xl border border-line bg-surface p-5">
    <h3 className="font-serif text-xl">{receipts ? "Card receipts" : "Completed forms"}</h3>
    {!rows ? <p role="status">Documents are temporarily unavailable. Please try again.</p>
      : rows.length === 0 ? <p className="mt-2 text-sm text-fg-muted">{receipts ? "No card receipts yet." : "No completed forms yet."}</p>
      : <ul className="mt-2 divide-y divide-line">{rows.map(row => {
        const at = new Date(row.date);
        dates ??= new Intl.DateTimeFormat("en-CA", { dateStyle: "medium", timeZone: "UTC" });
        const date = Number.isNaN(at.getTime()) ? at.toString() : dates.format(at);
        return <li key={row.kind + row.id} className="flex items-center justify-between gap-3 py-3 text-sm">
          <div className="min-w-0 break-words">{row.title}<div className="text-xs text-fg-muted">{date} UTC</div></div>
          {"downloadable" in row && !row.downloadable ? <span className="text-fg-muted">PDF unavailable for this payment</span> : <a download href={`/portal/documents/${row.kind}/${row.id}`} aria-label={`Download ${row.title} from ${date} as PDF`}
            className="inline-flex min-h-11 shrink-0 items-center underline underline-offset-4">Download PDF</a>}
        </li>;
      })}</ul>}
  </section>;
}
