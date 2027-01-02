import { requirePortalSessionForAction } from "@/lib/portal/session";
import { getPortalIdentity } from "@/lib/portal/queries";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { isReceiptRouteId } from "@/lib/billing/receipt-view-href";
import { isRecordedReceiptSource } from "@/lib/billing/issued-receipt";
import { loadPortalReceiptDocument } from "@/lib/billing/issued-receipt-documents";
import { renderReceiptPdf } from "@/lib/billing/receipt-pdf";
import { formPdf, intakeLines } from "@/lib/portal/form-pdf";

const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
const missing = () => new Response("Document unavailable. Sign in again or contact your studio.", { status: 404, headers });

export async function GET(request: Request, { params }: { params: Promise<{ kind: string; id: string }> }) {
  const { kind, id } = await params;
  if (!isReceiptRouteId(id) || !["receipt", "intake", "consent"].includes(kind)) return missing();
  try {
    let bytes: Uint8Array;
    if (kind === "receipt") {
      const source = new URL(request.url).searchParams.get("source") ?? "charge_attempt";
      if (source !== "charge_attempt" && !isRecordedReceiptSource(source)) return missing();
      const receipt = await loadPortalReceiptDocument({ source, id });
      if (!receipt.ok && receipt.reason === "read_failed") throw new Error("Unavailable");
      if (!receipt.ok) return missing();
      bytes = await renderReceiptPdf(receipt.documents[0]);
    } else {
      const auth = await requirePortalSessionForAction("Sign in again to download.");
      if (!auth.ok) return missing();
      const { studioId, clientId } = auth.session;
      const identity = await getPortalIdentity(studioId, clientId);
      if (!identity) return missing();
      const db = createAdminClient();
      const heading = { text: identity.studio.name, bold: true };
      if (kind === "intake") {
        const { data, error } = await db.from("client_intake_forms").select("responses,questionnaire_snapshot,submitted_at")
          .eq("studio_id",studioId).eq("client_id",clientId).eq("id",id)
          .in("status",["submitted","reviewed"]).is("deleted_at",null).maybeSingle();
        if (error) throw error;
        if (!data?.submitted_at) return missing();
        bytes = await formPdf([heading, ...intakeLines(data)]);
      } else {
        const { data, error } = await db.from("client_consent_signatures")
          .select("template_title_snapshot,template_body_snapshot,template_version,response,response_label_snapshot,signature_name,signed_at")
          .eq("studio_id",studioId).eq("client_id",clientId).eq("id",id).maybeSingle();
        if (error) throw error;
        if (!data) return missing();
        bytes = await formPdf([heading, { text: data.template_title_snapshot, bold: true },
          { text: "Version " + data.template_version }, { text: data.template_body_snapshot },
          { text: data.response_label_snapshot || data.response }, { text: data.signature_name, bold: true },
          { text: new Date(data.signed_at).toUTCString() }]);
      }
    }
    return new Response(new Uint8Array(bytes), { headers: { ...headers, "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="hone-${kind}-${id.slice(0,8)}.pdf"` } });
  } catch {
    return new Response("Download unavailable. Please contact your studio.", { status: 503, headers });
  }
}
