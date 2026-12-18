import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { listActiveStudioMemberships } from "@/lib/supabase/queries";
import Link from "next/link";
import { receptionistDeskIsOff, receptionistRefusal, type EntrySupabase } from "@/lib/desk/entry";
import { frontDeskSwitchOnForAny } from "@/lib/rollouts/front-desk-switch";
import { DESK_NOT_ENABLED_REASON, isDeskEnabled } from "@/lib/desk/flag";
import { signOutFromGate, switchStudioAction } from "./actions";


export const metadata = {
  title: "No studio access yet",
  robots: { index: false, follow: false },
};

const PALETTE = {
  bg: "#FAFAF7",
  ink: "#0A0A0A",
  muted: "#6B6B6B",
  rule: "#E5E2DA",
} as const;

export default async function NoAccessPage({
  searchParams,
}: {
  searchParams: Promise<{ reason?: string }>;
}) {
  const { reason } = await searchParams;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    redirect("/login");
  }

  const memberships = await listActiveStudioMemberships();
  if (memberships.length === 1) {
    redirect("/dashboard");
  }
  const multiple = memberships.length > 1;
  const deskOff =
    memberships.length === 0 &&
    (reason === DESK_NOT_ENABLED_REASON || (await receptionistDeskIsOff(supabase as unknown as EntrySupabase, user.id)));
  const refusal =
    memberships.length === 0 && !deskOff
      ? await receptionistRefusal(supabase as unknown as EntrySupabase, user.id, frontDeskSwitchOnForAny)
      : null;
  const deskOpen = refusal === "desk_only";
  const deskPaused = refusal === "front_desk_off" && isDeskEnabled();
  const deskNoSeat = refusal === "no_seat" && isDeskEnabled();
  const deskEnded = refusal === "ended";
  const inviteIssue =
    !multiple &&
    (reason === "invite-conflict" || reason === "invite-ambiguous" || reason === "front-desk-unavailable");

  const heading = multiple
    ? "Choose a studio"
    : deskOff
      ? "Front Desk isn't available yet"
      : inviteIssue
      ? "We couldn't finish setting up your access"
      : deskOpen
      ? "This page isn't available in Front Desk"
      : deskPaused
      ? "Front Desk is off for this studio"
      : deskNoSeat
      ? "No receptionist seats are available. Ask your studio owner for help."
      : deskEnded
      ? "Your front desk access has ended"
      : "No studio access yet";
  const body = multiple
    ? "Your account is an active member of more than one studio. Choose which studio you want to work in. You can switch anytime from the account menu."
    : deskOff
      ? "Your invitation was accepted, but the front desk isn't switched on here yet. Please check back soon, or ask the studio owner."
      : reason === "invite-conflict"
      ? "This invitation couldn't be completed automatically. Please contact the studio or Hone support so it can be sorted out."
      : reason === "invite-ambiguous"
        ? "There is more than one pending invitation for your account. Please contact the studio or Hone support so it can be resolved."
        : reason === "front-desk-unavailable"
          ? "The front desk isn't available for this studio yet. Your invitation is still waiting. Please ask the studio owner, who can contact Hone."
        : deskOpen || deskNoSeat
          ? null
        : deskPaused
          ? "Front Desk isn't available for your studio right now. Ask the studio owner, who can contact Hone."
        : deskEnded
          ? "Your front desk access has ended. Ask the studio owner if you think this is a mistake."
        : "Hone is currently invite-only for supervised studios. Use the email address your studio invitation was sent to, or contact Hone if you believe you should have access.";

  return (
    <main
      style={{
        backgroundColor: PALETTE.bg,
        color: PALETTE.ink,
        fontFeatureSettings: '"cv11"',
      }}
      className="flex min-h-screen items-center justify-center px-6 font-[var(--font-inter)]"
    >
      <div className="mx-auto w-full max-w-[440px] py-12 text-center">
        <span
          className="font-[var(--font-fraunces)] mb-10 inline-block text-[28px] font-bold leading-none"
          style={{ letterSpacing: "-0.02em", color: PALETTE.ink }}
        >
          Hone
        </span>

        <h1
          className="font-[var(--font-fraunces)] mb-6 text-[32px] font-bold leading-[1.05]"
          style={{ letterSpacing: "-0.02em", color: PALETTE.ink }}
        >
          {heading}
        </h1>

        {body !== null && (
          <p
            className="mb-10 text-[16px] leading-[1.6]"
            style={{ color: PALETTE.muted }}
          >
            {body}
          </p>
        )}

        {multiple && (
          <div className="mb-10 flex flex-col items-stretch gap-3">
            {memberships.map((m) => (
              <form key={m.studioId} action={switchStudioAction}>
                <input type="hidden" name="studio_id" value={m.studioId} />
                <button
                  type="submit"
                  className="flex w-full flex-col items-start gap-0.5 px-5 py-3 text-left transition-opacity hover:opacity-80"
                  style={{ border: `1px solid ${PALETTE.ink}` }}
                >
                  <span
                    className="text-[16px] font-medium"
                    style={{ color: PALETTE.ink }}
                  >
                    {m.studioName}
                  </span>
                  <span className="text-[13px]" style={{ color: PALETTE.muted }}>
                    {m.role === "owner" ? "Owner" : "Practitioner"}
                  </span>
                </button>
              </form>
            ))}
          </div>
        )}

        {deskOpen && (
          <p className="mb-6 text-[15px]">
            <Link href="/desk" prefetch={false} className="underline">
              Back to Front Desk
            </Link>
          </p>
        )}

        <div className="flex flex-col items-stretch gap-3 sm:flex-row sm:justify-center">
          <form action={signOutFromGate}>
            <button
              type="submit"
              className="w-full px-7 py-3 text-[14px] font-medium uppercase transition-opacity hover:opacity-90 sm:w-auto"
              style={{
                backgroundColor: PALETTE.ink,
                color: PALETTE.bg,
                letterSpacing: "0.12em",
              }}
            >
              Sign out
            </button>
          </form>
          <a
            href="mailto:hello@hone.care?subject=Hone%20access%20request"
            className="inline-flex w-full items-center justify-center px-7 py-3 text-[14px] font-medium uppercase transition-colors hover:opacity-70 sm:w-auto"
            style={{
              border: `1px solid ${PALETTE.ink}`,
              color: PALETTE.ink,
              letterSpacing: "0.12em",
            }}
          >
            Contact Hone
          </a>
        </div>
      </div>
    </main>
  );
}
