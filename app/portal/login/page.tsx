import { redirect } from "next/navigation";
import { MarketingFooter } from "@/app/_components/MarketingFooter";
import { MARKETING_PALETTE as PALETTE } from "@/app/_components/marketingNav";
import { EyebrowCaption } from "@/app/_components/MarketingAtoms";
import { getCurrentPortalSession } from "@/lib/portal/session";
import { getStudioBySlug } from "@/lib/booking/queries";
import {
  clientPortalDisabledMessage,
  clientSelfServicePolicyFromStudio,
} from "@/lib/booking/client-self-service-policy";
import { PortalLoginForm } from "./LoginForm";

export default async function PortalLoginPage({
  searchParams,
}: {
  searchParams?: Promise<{ studio?: string; for?: string }>;
}) {
  const session = await getCurrentPortalSession();

  const params = (await searchParams) ?? {};
  // Security: an appointment link goes back to /portal, which checks the session against its client.
  if (session && typeof params.for === "string" && params.for.length > 0) {
    redirect(`/portal?for=${encodeURIComponent(params.for)}`);
  }
  const slug = (params.studio ?? "").trim();
  const studio = slug.length > 0 ? await getStudioBySlug(slug) : null;
  if (session && (!slug || studio?.id === session.studioId)) {
    redirect("/portal");
  }
  const studioName = studio?.name ?? null;
  const portalOff = studio != null && !clientSelfServicePolicyFromStudio(studio).portal;
  const studioSlugForForm = slug.length > 0 ? slug : null;

  const heading = portalOff
    ? "Online access isn\u2019t available"
    : studioName
      ? `Sign in to your ${studioName} portal`
      : "Sign in to your secure portal";
  const body = portalOff
    ? null
    : studioName
      ? `Enter the email ${studioName} has on file. We will send you a secure one-time link to sign in.`
      : "Enter the email your studio has on file. We will send you a secure one-time link to sign in.";

  return (
    <main
      style={{
        backgroundColor: PALETTE.bg,
        color: PALETTE.ink,
        fontFeatureSettings: '"cv11"',
      }}
      className="min-h-screen font-[var(--font-inter)]"
    >
      <section className="px-6 py-20 md:px-12 lg:px-16">
        <div className="mx-auto max-w-[520px] flex flex-col gap-10">
          <div>
            <EyebrowCaption>Client portal</EyebrowCaption>
            <h1
              className="font-[var(--font-fraunces)] mt-8 text-[36px] font-bold leading-tight md:text-[44px]"
              style={{ letterSpacing: "-0.025em" }}
            >
              {heading}
            </h1>
            {body && (
              <p className="mt-4 text-[16px] leading-relaxed text-[#0A0A0A]">
                {body}
              </p>
            )}
            {!portalOff && (
            <p className="mt-2 text-[13px]" style={{ color: "#6B6B6B" }}>
              The link expires in 1 hour. After you sign in, your portal
              session may stay active on this device for a short time.
            </p>
            )}
          </div>

          {portalOff ? (
            <p data-testid="portal-login-off" className="text-[15px] leading-relaxed text-[#0A0A0A]">
              {clientPortalDisabledMessage(studioName)}
            </p>
          ) : (
            <PortalLoginForm studioSlug={studioSlugForForm} />
          )}
        </div>
      </section>
      <MarketingFooter />
    </main>
  );
}
