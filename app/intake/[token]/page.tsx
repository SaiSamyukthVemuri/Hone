import type { Metadata } from "next";
import { MarketingFooter } from "@/app/_components/MarketingFooter";
import { MARKETING_PALETTE as PALETTE } from "@/app/_components/marketingNav";
import { EyebrowCaption } from "@/app/_components/MarketingAtoms";
import { IntakeWizard } from "./IntakeWizard";
import { loadIntakeForToken } from "@/lib/intake/load-for-token";
import { StudioLinkHeader } from "@/components/sms/StudioLinkHeader";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

export default async function IntakePage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  const result = await loadIntakeForToken(token);
  const textingName = result.ok ? result.textingName : null;

  return (
    <main
      style={{
        backgroundColor: PALETTE.bg,
        color: PALETTE.ink,
        fontFeatureSettings: '"cv11"',
      }}
      className="min-h-screen font-[var(--font-inter)]"
    >
      <section className="px-6 py-12 md:px-12 md:py-20 lg:px-16">
        <div className="mx-auto flex max-w-[640px] flex-col gap-10">
          {textingName && <StudioLinkHeader studioName={textingName} purpose="intake" />}
          <div>
            <EyebrowCaption>Health intake</EyebrowCaption>
            {result.ok ? (
              <>
                <h1
                  className="font-[var(--font-fraunces)] mt-6 text-[32px] font-bold leading-tight md:text-[44px]"
                  style={{ letterSpacing: "-0.025em" }}
                >
                  Before your appointment at {result.studioName}
                </h1>
                <p className="mt-4 text-[15px] leading-relaxed text-[#6B6B6B]">
                  This takes about 7 to 10 minutes. Your electrologist will
                  review it before your session. Your answers are kept
                  confidential.
                </p>
              </>
            ) : (
              <h1
                className="font-[var(--font-fraunces)] mt-6 text-[32px] font-bold leading-tight md:text-[40px]"
                style={{ letterSpacing: "-0.025em" }}
              >
                Intake link unavailable.
              </h1>
            )}
          </div>
          {result.ok ? (
            <IntakeWizard
              questionnaireSnapshot={result.questionnaireSnapshot}
              token={result.token}
              studioName={result.studioName}
              initialStep={result.initialStep}
              initialResponses={result.initialResponses}
                initialRevision={result.initialRevision}
              alreadySubmitted={result.alreadySubmitted}
              consentForms={result.consentForms}
              submittedHref={textingName ? "/intake/thank-you?from=studio" : undefined}
            />
          ) : (
            <p className="text-[16px] text-[#0A0A0A]">{result.error}</p>
          )}
        </div>
      </section>
      <MarketingFooter variant={textingName ? "studio-link" : "default"} />
    </main>
  );
}
