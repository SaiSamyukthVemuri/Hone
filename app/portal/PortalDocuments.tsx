import { createAdminClient } from "@/lib/supabase/admin-server";
import Link from "next/link";
import { Suspense } from "react";
import { PortalPartPaid } from "./PortalPartPaid";
import { listPortalReceipts, portalReceiptDownloadHref, portalReceiptHref } from "@/lib/portal/receipts";

type Props = { kind: "receipts" | "forms"; studioId: string; clientId: string; timezone: string };

type Row = { key: string; title: string; date: string; download: string; view?: string };

async function records({ kind, studioId, clientId }: Props): Promise<Row[]> {
  if (kind === "receipts") {
    const rows = await listPortalReceipts({ studioId, clientId });
    if (!rows) throw new Error("Unavailable");
    return rows.map(row => ({ key: row.source + row.id, title: row.title, date: row.paidAt, view: portalReceiptHref(row), download: portalReceiptDownloadHref(row) }));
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
    ...intake.data.map(row => ({ key: "intake" + row.id, title: "Health intake", date: row.submitted_at, download: `/portal/documents/intake/${row.id}` })),
    ...consent.data.map(row => ({ key: "consent" + row.id, title: `${row.template_title_snapshot} · v${row.template_version} · ${row.response}`, date: row.signed_at, download: `/portal/documents/consent/${row.id}` })),
  ].sort((a,b) => Date.parse(b.date) - Date.parse(a.date));
}

export async function PortalDocuments(props: Props) {
  const rows = await records(props).catch(() => null);
  const receipts = props.kind === "receipts";
  return <>
  {receipts && <Suspense fallback={null}><PortalPartPaid studioId={props.studioId} clientId={props.clientId} timezone={props.timezone} /></Suspense>}
  <section className="my-4 rounded-xl border border-line bg-surface p-5">
    <h3 className="font-serif text-xl">{receipts ? "Receipts" : "Completed forms"}</h3>
    {!rows ? <p role="status">Documents are temporarily unavailable. Please try again.</p>
      : rows.length === 0 ? <p className="mt-2 text-sm text-fg-muted">{receipts ? "No receipts yet." : "No completed forms yet."}</p>
      : <ul className="mt-2 divide-y divide-line" data-testid={receipts ? "portal-receipts" : undefined}>{rows.map(row => {
        const date = new Date(row.date).toLocaleDateString("en-CA", { dateStyle: "medium", timeZone: receipts ? props.timezone : "UTC" });
        return <li key={row.key} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
          <div className="min-w-0 break-words">{row.title}<div className="text-xs text-fg-muted">{date}{receipts ? "" : " UTC"}</div></div>
          <div className="flex shrink-0 gap-4">
            {row.view && <Link href={row.view} aria-label={`View receipt for ${row.title} from ${date}`}
              className="inline-flex min-h-11 items-center underline underline-offset-4">View</Link>}
            <a download href={row.download} aria-label={`Download ${row.title} from ${date} as PDF`}
              className="inline-flex min-h-11 items-center underline underline-offset-4">Download PDF</a>
          </div>
        </li>;
      })}</ul>}
  </section>
  </>;
}
