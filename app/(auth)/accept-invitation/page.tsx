import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { loadInvitationChoices, type InvitationChoices } from "@/lib/auth/invitation-choices";
import { AcceptForm } from "./AcceptForm";
import { ChooseInvitationForm } from "./ChooseInvitationForm";

export const metadata: Metadata = {
  title: "Accept invitation: Hone",
  robots: { index: false, follow: false },
};

export default async function AcceptInvitationPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const { data: rec } = await supabase.rpc("my_pending_invitation");
  const info = (rec && typeof rec === "object" ? rec : {}) as {
    status?: string;
    studio_name?: string;
    role?: string;
  };
  const chooser: InvitationChoices | null =
    info.status === "ambiguous" ? await loadInvitationChoices(supabase) : null;

  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-6 py-16">
      <div className="rounded-lg border border-neutral-200 p-6 dark:border-neutral-800">
        <h1 className="font-[var(--font-fraunces)] text-2xl font-bold tracking-tight text-neutral-900 dark:text-neutral-50">
          Join your studio
        </h1>

        {info.status === "ok" && info.studio_name ? (
          <>
            <p className="mt-2 text-sm leading-relaxed text-neutral-600 dark:text-neutral-300">
              You&rsquo;ve been invited to{" "}
              <strong className="text-neutral-900 dark:text-neutral-100">
                {info.studio_name}
              </strong>{" "}
              as {info.role ?? "practitioner"}. Review the current Terms and
              Privacy Policy, then confirm to join.
            </p>
            <AcceptForm
              studioName={info.studio_name}
              role={info.role ?? "practitioner"}
            />
          </>
        ) : chooser?.status === "ok" && chooser.choices.length > 0 ? (
          <>
            <p className="mt-2 text-sm leading-relaxed text-neutral-600 dark:text-neutral-300">
              More than one studio has invited you. Choose the one to join now.
              Your other invitations stay open until you accept each one; you
              never join a studio without confirming it here. Review the current
              Terms and Privacy Policy, then confirm to join.
            </p>
            <ChooseInvitationForm choices={chooser.choices} />
          </>
        ) : chooser?.status === "unavailable" ? (
          <p className="mt-2 text-sm leading-relaxed text-neutral-600 dark:text-neutral-300">
            There is more than one pending invitation for your account, and we
            couldn&rsquo;t load them. Please contact the studio or Hone support.
          </p>
        ) : chooser?.status === "ok" ? (
          <p className="mt-2 text-sm leading-relaxed text-neutral-600 dark:text-neutral-300">
            Your invitations changed while this page was loading. Refresh this
            page to see them again.
          </p>
        ) : (
          <>
            <p className="mt-2 text-sm leading-relaxed text-neutral-600 dark:text-neutral-300">
              There is no pending invitation for your account right now.
            </p>
            <a
              href="/dashboard"
              className="mt-4 inline-block text-sm underline decoration-neutral-300 underline-offset-2 hover:text-neutral-900 dark:hover:text-neutral-100"
            >
              Go to your dashboard
            </a>
          </>
        )}
      </div>
    </main>
  );
}
