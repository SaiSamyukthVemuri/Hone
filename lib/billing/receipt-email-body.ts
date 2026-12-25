import type { ReceiptDocument } from "@/lib/billing/receipt-document";
import { escapeHtml } from "@/lib/email/escape-html";

export type ProtectedReceiptBody = { html: string; text: string };

const SANS = "font-family:-apple-system, system-ui, sans-serif;";

export function receiptDetailRowsHtml(doc: ReceiptDocument): string {
  return doc.detailRows
    .map((r) => {
      const value = r.monospace
        ? `<span style="font-family:monospace; word-break:break-all;">${escapeHtml(r.value)}</span>`
        : escapeHtml(r.value);
      return `<strong>${escapeHtml(r.label)}:</strong> ${value}`;
    })
    .join("<br/>\n          ");
}

// Security: owner email templates frame this body; they never supply or edit any fact inside it.
export function renderProtectedReceiptBody(doc: ReceiptDocument): ProtectedReceiptBody {
  const textLines = doc.detailRows.map((r) => `${r.label}: ${r.value}`);
  if (doc.taxDisclaimer) textLines.push("", doc.taxDisclaimer);
  if (doc.platformNote) textLines.push("", doc.platformNote);
  const taxRow = doc.taxDisclaimer
    ? `\n  <tr><td style="padding-top:20px; ${SANS} font-size:13px; line-height:1.6; color:#6B6B6B;">${escapeHtml(doc.taxDisclaimer)}</td></tr>`
    : "";
  const platformRow = doc.platformNote
    ? `\n  <tr><td style="padding-top:8px; ${SANS} font-size:12px; line-height:1.6; color:#9A9A9A;">${escapeHtml(doc.platformNote)}</td></tr>`
    : "";
  const html = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" data-hone-receipt-body="protected">
  <tr><td style="padding:16px 0; border-top:1px solid #E5E2DA; border-bottom:1px solid #E5E2DA; ${SANS} font-size:14px; line-height:1.8;">
          ${receiptDetailRowsHtml(doc)}
  </td></tr>${taxRow}${platformRow}
</table>`;
  return { html, text: textLines.join("\n") + "\n" };
}
