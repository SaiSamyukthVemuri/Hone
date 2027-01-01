import type { Metadata } from "next";
import { MarketingFooter } from "@/app/_components/MarketingFooter";
import { MARKETING_PALETTE as PALETTE } from "@/app/_components/marketingNav";
import { EyebrowCaption } from "@/app/_components/MarketingAtoms";
import { verifyPortalSignupAction } from "./actions";
import { ContinueButton } from "../../verify/[token]/ContinueButton";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

const STATES: Record<string, { title: string; body: string }> = {
  used: { title: "This link has already been used or has expired.", body: "Go back to the studio's booking page and ask for a new link." },
  closed: { title: "This studio isn't taking new clients online right now.", body: "Please contact the studio to arrange a visit." },
  off: { title: "This studio's client portal is turned off.", body: "Please contact the studio to book." },
  retry: { title: "We couldn't continue just now.", body: "Please open the link from your email again in a moment." },
};

// Security: a GET consumes nothing, so an email scanner cannot use the link up; only Continue does.
export default async function PortalSignupPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ state?: string }>;
}) {
  const { token } = await params;
  const { state } = await searchParams;
  const notice = state ? STATES[state] ?? STATES.used : null;

  return (
    <main
      style={{ backgroundColor: PALETTE.bg, color: PALETTE.ink, fontFeatureSettings: '"cv11"' }}
      className="min-h-screen font-[var(--font-inter)]"
    >
      <section className="px-6 py-20 md:px-12 lg:px-16">
        <div className="mx-auto flex max-w-[520px] flex-col gap-8">
          <div>
            <EyebrowCaption>Secure access</EyebrowCaption>
            <h1 className="mt-8 font-[var(--font-fraunces)] text-[32px] font-bold leading-tight md:text-[40px]" style={{ letterSpacing: "-0.025em" }}>
              {notice ? notice.title : "Continue your booking"}
            </h1>
            <p className="mt-2 text-[13px]" style={{ color: "#6B6B6B" }}>
              {notice ? notice.body : "Select Continue to confirm your email and finish booking on this device."}
            </p>
          </div>
          {notice ? null : (
            <form action={verifyPortalSignupAction} className="flex flex-col gap-3">
              <input type="hidden" name="token" value={token} />
              <ContinueButton label="Continue booking" />
            </form>
          )}
        </div>
      </section>
      <MarketingFooter />
    </main>
  );
}
