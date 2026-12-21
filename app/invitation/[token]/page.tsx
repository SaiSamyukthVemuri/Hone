import type { Metadata } from "next";
import { waitlistDeclineAnswersEnabled } from "@/lib/waitlist/decline-answers-gate";
import { loadInvitationAction } from "./actions";
import { InvitationContainer } from "./InvitationContainer";
import { StudioLinkHeader } from "@/components/sms/StudioLinkHeader";
import type { InvitationViewState } from "@/lib/waitlist/invitation-offer";
import { waitlistTimesFeedbackEnabled } from "@/lib/waitlist/times-feedback";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export const metadata: Metadata = {
  title: "Your invitation",
  robots: { index: false, follow: false },
};

export default async function InvitationPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  const initial = await loadInvitationAction(token);
  const studio = studioDisplayNameOf(initial);
  return <>
    {studio && <div className="mx-auto max-w-[640px] px-6 pt-8"><StudioLinkHeader studioName={studio} purpose="invitation" /></div>}
    <InvitationContainer
      token={token}
      initial={initial}
      timesFeedback={waitlistTimesFeedbackEnabled()}
      declineAnswers={waitlistDeclineAnswersEnabled()}
    />
  </>;
}

function studioDisplayNameOf(state: InvitationViewState): string | null {
  const p = (state as { presentation?: { studioDisplayName?: string } | null }).presentation;
  return p?.studioDisplayName ?? null;
}
