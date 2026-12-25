import type { Metadata } from "next";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { StudioLinkHeader } from "@/components/sms/StudioLinkHeader";
import { loadSmsConsentRequest } from "@/lib/sms/consent-request";
import { smsWordingShown } from "@/lib/sms/shared-number-hold";
import { studioStartNumber } from "@/lib/sms/studio-start-number";
import { TextConsentForm } from "./TextConsentForm";

export const dynamic = "force-dynamic";
export const revalidate = 0;
export const metadata: Metadata = { title: "Text messages", robots: { index: false, follow: false } };

export default async function TextConsentPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const loaded = await loadSmsConsentRequest(createAdminClient(), token, new Date());
  const [startNumber, wording] = loaded.ok
    ? await Promise.all([
        studioStartNumber(createAdminClient(), loaded.studioId),
        smsWordingShown(createAdminClient(), loaded.studioId, loaded.studioDisplayName),
      ])
    : [null, null];
  return (
    <main className="min-h-screen bg-[#FAFAF7] px-6 py-12 text-[#0A0A0A]">
      <div className="mx-auto flex max-w-[640px] flex-col gap-8">
        {loaded.ok && wording ? (
          <>
            <StudioLinkHeader studioName={loaded.studioDisplayName} purpose="consent" />
            <p className="text-[16px] leading-relaxed">
              {loaded.studioDisplayName} would like to text your number {loaded.maskedPhone} about your appointments. They need your
              agreement under their current wording first. Nothing changes unless you tick the box and save; until then, appointment
              messages come by email.
            </p>
            <TextConsentForm token={token} studioName={loaded.studioDisplayName} text={wording.consent} startHelps={!wording.held} startNumber={startNumber} />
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
