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
  return (
    <main className="min-h-screen bg-[#FAFAF7] px-6 py-12 text-[#0A0A0A]">
      <div className="mx-auto flex max-w-[640px] flex-col gap-8">
        {loaded.state === "ready" ? (
          <>
            <StudioLinkHeader studioName={loaded.studioName} purpose="consent" />
            <p className="text-[16px] leading-relaxed">
              Choose how {loaded.studioName} reaches you about its waitlist: by text, or by email only. Your place on the waitlist is
              the same either way.
            </p>
            <WaitlistTextsForm token={token} studioName={loaded.studioName} senderNumber={loaded.senderNumber} lastFour={loaded.lastFour} />
          </>
        ) : (
          <>
            <h1 className="text-[28px] font-bold">This link can&rsquo;t be used.</h1>
            <p className="text-[16px]">It may have expired or already been used. Waitlist messages still reach you by email.</p>
          </>
        )}
      </div>
    </main>
  );
}
