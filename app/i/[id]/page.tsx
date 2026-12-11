import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { MarketingFooter } from "@/app/_components/MarketingFooter";
import { MARKETING_PALETTE as PALETTE } from "@/app/_components/marketingNav";
import { EyebrowCaption } from "@/app/_components/MarketingAtoms";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { limitShortLinkResolve } from "@/lib/rate-limit/public";
import { resolveSmsShortLink, type SmsShortLinkDestinationKind, type SmsShortLinkResolution } from "@/lib/sms/short-links";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

const BUTTON_LABEL: Record<SmsShortLinkDestinationKind, string> = {
  intake: "Intake form",
  manage: "Manage appointment",
  invitation: "Open invitation",
};

async function resolutionFor(id: string): Promise<SmsShortLinkResolution | null> {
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
  const resolved = await resolutionFor(id);
  // Security: each destination page runs every expiry, single-use and studio check of its long link.
  if (resolved && resolved.purpose !== "appointment") redirect(resolved.destinations[0].path);
  // Constraint: the choice page shows only the buttons, never a client, studio or appointment detail.
  if (resolved) return <ChoicePage resolved={resolved} />;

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

function ChoicePage({ resolved }: { resolved: SmsShortLinkResolution }) {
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
              Your appointment
            </h1>
          </div>
          <div className="flex flex-col gap-4">
            {resolved.destinations.map((d) => (
              <a
                key={d.kind}
                href={d.path}
                data-testid={`sms-short-link-${d.kind}`}
                className="inline-flex min-h-[48px] items-center justify-center rounded-full px-6 text-[16px] font-semibold text-white"
                style={{ backgroundColor: PALETTE.ink }}
              >
                {BUTTON_LABEL[d.kind]}
              </a>
            ))}
          </div>
        </div>
      </section>
      <MarketingFooter />
    </main>
  );
}
