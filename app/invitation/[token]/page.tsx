import type { Metadata } from "next";
import { waitlistDeclineAnswersEnabled } from "@/lib/waitlist/decline-answers-gate";
import { loadInvitationAction } from "./actions";
import { InvitationContainer } from "./InvitationContainer";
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
  return <InvitationContainer
      token={token}
      initial={initial}
      timesFeedback={waitlistTimesFeedbackEnabled()}
      declineAnswers={waitlistDeclineAnswersEnabled()}
    />;
}
