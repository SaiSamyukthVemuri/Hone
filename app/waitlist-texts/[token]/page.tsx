import type { Metadata } from "next";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { StudioLinkHeader } from "@/components/sms/StudioLinkHeader";
import { loadWaitlistReconsent } from "@/lib/waitlist/sms-reconsent";
import { WaitlistTextsForm } from "./WaitlistTextsForm";
import { readReconsentStudio } from "./studio";

export const dynamic = "force-dynamic";
export const revalidate = 0;
export const metadata: Metadata = { title: "Waitlist texts", robots: { index: false, follow: false } };

export default async function WaitlistTextsPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const db = createAdminClient();
  const loaded = await loadWaitlistReconsent(db, readReconsentStudio(db), token, new Date());
  const ready = loaded.state === "ready"
    ? { studioName: loaded.studioName, senderNumber: loaded.senderNumber, senderProof: loaded.senderProof, lastFour: loaded.lastFour }
    : loaded.state === "email_only" ? { studioName: loaded.studioName, emailOnly: true as const }
    : null;
  return (
    <main className="min-h-screen bg-[#FAFAF7] px-6 py-12 text-[#0A0A0A]">
      <div className="mx-auto flex max-w-[640px] flex-col gap-8">
        {ready && (
          <>
            <StudioLinkHeader studioName={ready.studioName} purpose="consent" />
            <p className="text-[16px] leading-relaxed">
              {loaded.state === "email_only"
                ? "Waitlist texts are unavailable. You can still choose email only without changing your place on the waitlist."
                : `Choose how ${ready.studioName} reaches you about its waitlist: by text, or by email only. Your place on the waitlist is the same either way.`}
            </p>
          </>
        )}
        <WaitlistTextsForm key={token} token={token} ready={ready} />
      </div>
    </main>
  );
}
