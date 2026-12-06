import type { Metadata } from "next";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { StudioLinkHeader } from "@/components/sms/StudioLinkHeader";
import { loadSmsConsentRequest } from "@/lib/sms/consent-request";
import { TextConsentForm } from "./TextConsentForm";

// HON-93: the page a client opens from their studio's "may we text you?" email. The token is a bearer credential (registered in
// lib/security/token-routes.ts: no Referer, no indexing). A dead, expired or forged link, or one sent for a number no longer on file,
// shows nothing about any studio. The client's own ticked box is the only thing that records consent.
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const metadata: Metadata = { title: "Text messages", robots: { index: false, follow: false } };

export default async function TextConsentPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const loaded = await loadSmsConsentRequest(createAdminClient(), token, new Date());
  return (
    <main className="min-h-screen bg-[#FAFAF7] px-6 py-12 text-[#0A0A0A]">
      <div className="mx-auto flex max-w-[640px] flex-col gap-8">
        {loaded.ok ? (
          <>
            <StudioLinkHeader studioName={loaded.studioDisplayName} purpose="consent" />
            <p className="text-[16px] leading-relaxed">
              {loaded.studioDisplayName} would like to text your number {loaded.maskedPhone} about your appointments. Their texting wording
              has changed, so they are asking you to agree again. Nothing changes unless you tick the box and save; until then, appointment
              messages come by email.
            </p>
            <TextConsentForm token={token} studioName={loaded.studioDisplayName} />
          </>
        ) : (
          <>
            <h1 className="text-[28px] font-bold">This link can&rsquo;t be used.</h1>
            <p className="text-[16px]">It may have expired, or the mobile number on your file may have changed. Ask your studio to send a new one.</p>
          </>
        )}
      </div>
    </main>
  );
}
