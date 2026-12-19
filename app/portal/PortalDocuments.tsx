import { createAdminClient } from "@/lib/supabase/admin-server";
import { listPortalReceipts } from "@/lib/portal/receipts";

type Props = { kind: "receipts" | "forms"; studioId: string; clientId: string };

async function records({ kind, studioId, clientId }: Props) {
  if (kind === "receipts") {
    // Constraint: every receipt here is the frozen one issued for this client, whatever the payment method.
    const receipts = await listPortalReceipts({ studioId, clientId });
    if (!receipts) throw new Error("Unavailable");
    return receipts.map(row => ({
      key: `${row.source}:${row.id}`, href: `/portal/receipts/${row.source}/${row.id}/download`,
      title: `${row.label}, ${row.amount}`, date: row.paidAt,
    }));
  }
  const db = createAdminClient();
  const [intake, consent] = await Promise.all([
    db.from("client_intake_forms").select("id,submitted_at")
      .eq("studio_id", studioId).eq("client_id", clientId)
      .is("deleted_at", null).in("status", ["submitted","reviewed"]).not("submitted_at", "is", null),
    db.from("client_consent_signatures").select("id,template_title_snapshot,signed_at,template_version,response")
      .eq("studio_id", studioId).eq("client_id", clientId),
  ]);
  if (intake.error || consent.error) throw new Error("Unavailable");
  return [
    ...intake.data.map(row => ({ key: "intake" + row.id, href: `/portal/documents/intake/${row.id}`, title: "Health intake", date: row.submitted_at })),
    ...consent.data.map(row => ({ key: "consent" + row.id, href: `/portal/documents/consent/${row.id}`, title: `${row.template_title_snapshot} · v${row.template_version} · ${row.response}`, date: row.signed_at })),
  ].sort((a,b) => Date.parse(b.date) - Date.parse(a.date));
}

export async function PortalDocuments(props: Props) {
  const rows = await records(props).catch(() => null);
  const receipts = props.kind === "receipts";
  return <section className="my-4 rounded-xl border border-line bg-surface p-5">
    <h3 className="font-serif text-xl">{receipts ? "Receipts" : "Completed forms"}</h3>
    {!rows ? <p role="status">Documents are temporarily unavailable. Please try again.</p>
      : rows.length === 0 ? <p className="mt-2 text-sm text-fg-muted">{receipts ? "No receipts yet." : "No completed forms yet."}</p>
      : <ul className="mt-2 divide-y divide-line">{rows.map(row => {
        const date = new Date(row.date).toLocaleDateString("en-CA", { dateStyle: "medium", timeZone: "UTC" });
        return <li key={row.key} className="flex items-center justify-between gap-3 py-3 text-sm">
          <div className="min-w-0 break-words">{row.title}<div className="text-xs text-fg-muted">{date} UTC</div></div>
          <a download href={row.href} aria-label={`Download ${row.title} from ${date} as PDF`}
            className="inline-flex min-h-11 shrink-0 items-center underline underline-offset-4">Download PDF</a>
        </li>;
      })}</ul>}
  </section>;
}
