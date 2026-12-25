import { MarketingFooter } from "@/app/_components/MarketingFooter";
import { DoneMark } from "@/components/booking/client-visit";
import { MARKETING_PALETTE as PALETTE } from "@/app/_components/marketingNav";

export default async function IntakeThankYouPage({ searchParams }: { searchParams: Promise<{ from?: string | string[] }> }) {
  const { from } = await searchParams;
  return (
    <main
      style={{
        backgroundColor: PALETTE.bg,
        color: PALETTE.ink,
        fontFeatureSettings: '"cv11"',
      }}
      className="min-h-screen font-[var(--font-inter)]"
    >
      <section className="px-6 py-10 md:px-12 md:py-20 lg:px-16">
        <div className="mx-auto flex max-w-[640px] flex-col gap-6">
          <DoneMark />
          <h1
            className="font-[var(--font-fraunces)] text-[30px] font-bold leading-tight md:text-[40px]"
            style={{ letterSpacing: "-0.025em" }}
          >
            Your intake is submitted.
          </h1>
          <p className="text-[16px] leading-relaxed text-[#0A0A0A]">
            Your electrologist will review your intake before your appointment.
            If they have questions, they will reach out.
          </p>
        </div>
      </section>
      <MarketingFooter variant={from === "studio" ? "studio-link" : "default"} />
    </main>
  );
}
