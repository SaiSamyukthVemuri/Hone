import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getCurrentPortalSessionState } from "@/lib/portal/session";
import { RequestNewLink } from "./RequestNewLink";
import { MarketingFooter } from "@/app/_components/MarketingFooter";
import { MARKETING_PALETTE as PALETTE } from "@/app/_components/marketingNav";
import { EyebrowCaption } from "@/app/_components/MarketingAtoms";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { hashToken } from "@/lib/portal/tokens";
import { ContinueToPortalForm } from "./ContinueForm";
import { dbErrorCode } from "@/lib/logging/error-class";
import { loadClientSelfServicePolicy } from "@/lib/booking/client-self-service-policy-store";
import { clientPortalDisabledMessage } from "@/lib/booking/client-self-service-policy";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default async function PortalVerifyPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;

  if (!token || token.length === 0) {
    return <Recovery token={token} />;
  }

  const tokenHash = hashToken(token);
  const admin = createAdminClient();

  const [{ data: link, error: lookupErr }, state] = await Promise.all([
    Promise.resolve(
      admin.from("client_portal_magic_links")
        .select("id, studio_id, client_id, email_normalized, expires_at, consumed_at")
        .eq("token_hash", tokenHash)
        .maybeSingle(),
    ).catch((cause: unknown) => ({ data: null, error: { code: dbErrorCode(cause) } })),
    getCurrentPortalSessionState({ recordVisit: false }),
  ]);
  if (lookupErr) {
    console.error(
      JSON.stringify({
        event: "portal_verify_get_lookup_failed",
        code: dbErrorCode(lookupErr),
        timestamp: new Date().toISOString(),
      }),
    );
    return <RetryOriginalLink />;
  }
  if (state.kind === "unavailable") return <RetryOriginalLink />;
  if (!link) return <Recovery token={token} />;
  const sameSession =
    state.kind === "active" &&
    state.session.studioId === link.studio_id &&
    state.session.clientId === link.client_id;
  const canConsume = link.consumed_at == null && Date.parse(link.expires_at) > Date.now();
  if (!sameSession && !canConsume) return <Recovery token={token} />;

  const { data: clientRow, error: clientError } = await Promise.resolve(
    admin.from("clients")
      .select("id, studio_id, archived_at, normalized_email")
      .eq("id", link.client_id)
      .eq("studio_id", link.studio_id)
      .maybeSingle(),
  ).catch(() => ({ data: null, error: true }));
  if (clientError) return <RetryOriginalLink />;
  if (!clientRow || clientRow.archived_at != null) {
    return <Recovery token={token} />;
  }

  if (sameSession) redirect("/portal");

  if (!clientRow.normalized_email || clientRow.normalized_email !== link.email_normalized) {
    return <Recovery token={token} />;
  }

  const policy = await loadClientSelfServicePolicy(admin, link.studio_id).catch(() => ({ ok: false as const }));
  if (!policy.ok) return <RetryOriginalLink />;
  if (!policy.policy.portal) {
    return <PortalOff message={clientPortalDisabledMessage(policy.studioName)} />;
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
        <div className="mx-auto max-w-[520px] flex flex-col gap-8">
          <div>
            <EyebrowCaption>Client portal</EyebrowCaption>
            <h1
              className="font-[var(--font-fraunces)] mt-8 text-[32px] font-bold leading-tight md:text-[40px]"
              style={{ letterSpacing: "-0.025em" }}
            >
              Continue to your portal
            </h1>
            <p className="mt-2 text-[13px]" style={{ color: "#6B6B6B" }}>
              Select Continue to sign in securely on this device.
            </p>
          </div>
          <ContinueToPortalForm token={token} />
        </div>
      </section>
      <MarketingFooter />
    </main>
  );
}

function RetryOriginalLink() {
  return (
    <main className="min-h-screen font-[var(--font-inter)]" style={{ backgroundColor: PALETTE.bg, color: PALETTE.ink }}>
      <section className="mx-auto max-w-[568px] px-6 py-20">
        <EyebrowCaption>Client portal</EyebrowCaption>
        <h1 className="mt-8 font-[var(--font-fraunces)] text-[36px] font-bold leading-tight tracking-tight">
          We couldn’t open your portal.
        </h1>
        <p className="mt-4 mb-6 text-base leading-relaxed">Please try again in a moment.</p>
        <form method="get">
          <button type="submit" className="min-h-11 bg-[#0A0A0A] px-6 py-3 text-[#FAFAF7]">Try again</button>
        </form>
      </section>
      <MarketingFooter />
    </main>
  );
}

function Recovery({ token }: { token: string }) {
  return (
    <main className="min-h-screen font-[var(--font-inter)]" style={{ backgroundColor: PALETTE.bg, color: PALETTE.ink }}>
      <section className="mx-auto max-w-[568px] px-6 py-20">
        <EyebrowCaption>Client portal</EyebrowCaption>
        <h1 className="mt-8 font-[var(--font-fraunces)] text-[36px] font-bold leading-tight tracking-tight">
          Sign in to your portal
        </h1>
        <p className="mt-4 mb-6 text-base leading-relaxed">
          Get a fresh sign-in link at the email address your studio has on file.
        </p>
        <RequestNewLink token={token} submissionId={crypto.randomUUID()} />
      </section>
      <MarketingFooter />
    </main>
  );
}

function PortalOff({ message }: { message: string }) {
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
        <div className="mx-auto max-w-[520px] flex flex-col gap-8">
          <div>
            <EyebrowCaption>Client portal</EyebrowCaption>
            <h1
              className="font-[var(--font-fraunces)] mt-8 text-[28px] font-bold leading-tight md:text-[36px]"
              style={{ letterSpacing: "-0.02em" }}
            >
              Online access isn&apos;t available
            </h1>
            <p className="mt-4 text-[16px] leading-relaxed text-[#0A0A0A]">{message}</p>
          </div>
        </div>
      </section>
      <MarketingFooter />
    </main>
  );
}
