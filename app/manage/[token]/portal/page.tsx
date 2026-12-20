import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { MarketingFooter } from "@/app/_components/MarketingFooter";
import { MARKETING_PALETTE as PALETTE } from "@/app/_components/marketingNav";
import { EyebrowCaption } from "@/app/_components/MarketingAtoms";
import { PortalSwitchAccount } from "@/app/portal/PortalSwitchAccount";
import { PortalLoginForm } from "@/app/portal/login/LoginForm";
import { portalEntryForManageToken } from "../actions";
import { portalStudioPath } from "@/lib/portal/return-link";

export const metadata: Metadata = {
  title: "Client portal",
  robots: { index: false, follow: false },
};

export default async function ManagePortalEntryPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ view?: string | string[] }>;
}) {
  const { token } = await params;
  const { view } = await searchParams;
  const entry = await portalEntryForManageToken(token);

  if (entry.kind === "render") {
    redirect(`${portalStudioPath(entry.studio.slug, view)}&arrival=${encodeURIComponent(entry.arrival)}`);
  }
  if (entry.kind === "switch") {
    return <PortalSwitchAccount studio={entry.studio} />;
  }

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
              {entry.kind === "sign_in"
                ? `Sign in to your ${entry.studio.name} portal`
                : "The portal can’t open from this link"}
            </h1>
            <p className="mt-4 text-[16px] leading-relaxed text-[#0A0A0A]">
              {entry.kind === "sign_in"
                ? `Enter the email ${entry.studio.name} has on file. We will send you a secure one-time link to sign in.`
                : "Use the link in your appointment email again, or contact your studio."}
            </p>
          </div>
          {entry.kind === "sign_in" ? <PortalLoginForm studioSlug={entry.studio.slug} /> : null}
        </div>
      </section>
      <MarketingFooter />
    </main>
  );
}
