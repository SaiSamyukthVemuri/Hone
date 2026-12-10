import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { MarketingFooter } from "@/app/_components/MarketingFooter";
import { MARKETING_PALETTE as PALETTE } from "@/app/_components/marketingNav";
import { EyebrowCaption } from "@/app/_components/MarketingAtoms";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { limitShortLinkResolve } from "@/lib/rate-limit/public";
import { resolveSmsShortLink } from "@/lib/sms/short-links";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

async function destinationFor(id: string): Promise<string | null> {
  const gate = await limitShortLinkResolve(await headers());
  if (!gate.allowed) return null;
  try {
    return await resolveSmsShortLink(createAdminClient(), id);
  } catch {
    return null;
  }
}

export default async function SmsShortLinkPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const destination = await destinationFor(id);
  // Security: the destination page runs every expiry, single-use and studio check of the long link.
  if (destination) redirect(destination);

  return (
    <main
      style={{ backgroundColor: PALETTE.bg, color: PALETTE.ink, fontFeatureSettings: '"cv11"' }}
      className="min-h-screen font-[var(--font-inter)]"
    >
      <section className="px-6 py-20 md:px-12 lg:px-16">
        <div className="mx-auto max-w-[640px] flex flex-col gap-10">
          <div>
            <EyebrowCaption>Hone</EyebrowCaption>
            <h1
              className="font-[var(--font-fraunces)] mt-8 text-[28px] font-bold leading-tight md:text-[36px]"
              style={{ letterSpacing: "-0.02em" }}
            >
              This link can&apos;t be used right now.
            </h1>
            <p className="mt-4 text-[16px] leading-relaxed text-[#0A0A0A]">
              If you already used this link, or it has expired, no action is needed. You can contact the studio if you still need help.
            </p>
          </div>
        </div>
      </section>
      <MarketingFooter />
    </main>
  );
}
