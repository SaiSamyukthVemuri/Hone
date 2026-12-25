import type { ReactNode } from "react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { isAdmin } from "@/lib/admin";
import { createClient } from "@/lib/supabase/server";
import { listActiveStudioMemberships } from "@/lib/supabase/queries";
import { isActiveStudioOwner, STUDIO_ID_SHAPE } from "@/lib/studio/owned-studio";
import { loadInvitationChoices, type InvitationChoices } from "@/lib/auth/invitation-choices";
import { readOwnerOffers } from "@/lib/commercial/owner-offers";
import { HONE_CONTACT } from "@/lib/commercial/statement";
import { buttonClasses } from "@/components/ui/button";
import { signOut } from "@/app/(app)/dashboard/actions";
import { AcceptForm } from "./AcceptForm";
import { ChooseInvitationForm } from "./ChooseInvitationForm";
import { OfferPanel } from "./OfferPanel";

export const metadata: Metadata = {
  title: "Accept invitation: Hone",
  robots: { index: false, follow: false },
};

export default async function AcceptInvitationPage({
  searchParams,
}: {
  searchParams?: Promise<{ studio?: string | string[] }>;
}) {
  const sp = (await searchParams) ?? {};
  const studio = typeof sp.studio === "string" && STUDIO_ID_SHAPE.test(sp.studio) ? sp.studio : undefined;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const [offers, studios] = await Promise.all([readOwnerOffers(supabase), listActiveStudioMemberships().catch(() => [])]);
  const leave = { studios: studios.length, admin: isAdmin(user) };
  const asked = studio ? offers?.find((offer) => offer.studioId === studio.toLowerCase()) : undefined;
  // Constraint: /open-studio sends anybody else back here, so only the studio's active owner goes there.
  if (asked?.status === "accepted" && await isActiveStudioOwner(supabase, user.id, asked.studioId)) redirect("/open-studio?studio=" + asked.studioId);

  const { data: rec } = await supabase.rpc("my_pending_invitation");
  const info = (rec && typeof rec === "object" ? rec : {}) as {
    status?: string;
    studio_name?: string;
    role?: string;
  };
  const single = info.status === "ok" && info.studio_name ? info : null;
  const choices: InvitationChoices | null =
    single !== null || info.status === "ambiguous" ? await loadInvitationChoices(supabase) : null;
  const singleChoice =
    single !== null && choices?.status === "ok" && choices.choices.length === 1 ? choices.choices[0] : null;
  const legacySingle = single !== null && choices?.status === "unavailable" && choices.missing;
  const chooser = single === null ? choices : null;
  // Constraint: an owner invitation with an agreement is accepted only on the agreement itself.
  const openOffers = (offers ?? []).filter((offer) => offer.status === "open");
  const offerOf = (invitationId: string) => openOffers.find((offer) => offer.invitationId === invitationId);
  const shown = asked ?? (singleChoice ? offerOf(singleChoice.id) : undefined);
  const plainChoices = chooser?.status === "ok" ? chooser.choices.filter((choice) => !offerOf(choice.id)) : [];

  if (shown?.status === "open") {
    return (
      <Shell wide leave={leave} title={`Activate ${shown.studioName}`}>
        <OfferPanel offer={shown} email={user.email ?? ""} />
      </Shell>
    );
  }
  if (shown?.status === "accepted") {
    return (
      <Shell title="This invitation was already used">
        <p className="mt-2 text-sm leading-relaxed text-neutral-600 dark:text-neutral-300">
          Hone cannot open {shown.studioName} as its owner with {user.email ?? "this account"}. If you expected that, write to{" "}
          <a href={"mailto:" + HONE_CONTACT} className="underline">{HONE_CONTACT}</a>.
        </p>
        <p className="mt-4 flex flex-wrap gap-x-4 text-sm">
          {info.status === "ok" || info.status === "ambiguous" ? <a href="/accept-invitation" className="inline-flex min-h-11 items-center underline underline-offset-2">See your open invitations</a> : null}
          <a href="/dashboard" className="inline-flex min-h-11 items-center underline underline-offset-2">Go to your dashboard</a>
        </p>
      </Shell>
    );
  }
  if (shown) {
    return (
      <Shell title={shown.status === "expired" ? "This invitation has expired" : "This invitation was withdrawn"}>
        <p className="mt-2 text-sm leading-relaxed text-neutral-600 dark:text-neutral-300">
          Nothing was charged and no studio was opened. Write to{" "}
          <a href={"mailto:" + HONE_CONTACT} className="underline">{HONE_CONTACT}</a> and we will send you a new one.
        </p>
      </Shell>
    );
  }
  if (offers === null && studio) {
    return (
      <Shell title="We couldn't load your invitation">
        <p className="mt-2 text-sm leading-relaxed text-neutral-600 dark:text-neutral-300">Nothing has changed. Refresh this page to try again.</p>
      </Shell>
    );
  }

  return (
    <Shell leave={choices === null || (choices.status === "ok" && choices.choices.length === 0) ? undefined : leave} title="Join your studio">
        {singleChoice || legacySingle ? (
          <>
            <p className="mt-2 text-sm leading-relaxed text-neutral-600 dark:text-neutral-300">
              You&rsquo;ve been invited to{" "}
              <strong className="text-neutral-900 dark:text-neutral-100">
                {singleChoice?.studioName ?? single?.studio_name}
              </strong>{" "}
              as {singleChoice?.role ?? single?.role ?? "practitioner"}. Review the current Terms and
              Privacy Policy, then confirm to join.
            </p>
            <AcceptForm
              studioName={singleChoice?.studioName ?? single?.studio_name ?? ""}
              role={singleChoice?.role ?? single?.role ?? "practitioner"}
              invitationId={singleChoice?.id}
              studio={studio}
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
            {openOffers.length > 0 ? (
              <ul className="mt-6 flex flex-col gap-2">
                {openOffers.map((offer) => (
                  <li key={offer.studioId}>
                    <a href={"/accept-invitation?studio=" + offer.studioId} className={buttonClasses({ fullWidth: true, className: "inline-flex items-center justify-center" })}>Read the agreement for {offer.studioName}</a>
                  </li>
                ))}
              </ul>
            ) : null}
            {plainChoices.length > 0 ? <ChooseInvitationForm choices={plainChoices} /> : null}
          </>
        ) : choices?.status === "unavailable" ? (
          <p className="mt-2 text-sm leading-relaxed text-neutral-600 dark:text-neutral-300">
            We couldn&rsquo;t load your invitation. Please contact the studio
            or Hone support.
          </p>
        ) : choices?.status === "ok" ? (
          <p className="mt-2 text-sm leading-relaxed text-neutral-600 dark:text-neutral-300">
            Your invitations changed while this page was loading. Refresh this
            page to see them again.
          </p>
        ) : (
          <>
            <p className="mt-2 text-sm leading-relaxed text-neutral-600 dark:text-neutral-300">
              There is no pending invitation for {user.email ?? "your account"} right now.
              {studio ? " If your email went to another address, sign out and sign in with that address." : ""}
            </p>
            {studio ? (
              <form action={signOut} className="mt-4">
                <button type="submit" className={buttonClasses()}>Sign out</button>
              </form>
            ) : null}
            <a
              href="/dashboard"
              className="mt-4 inline-block text-sm underline decoration-neutral-300 underline-offset-2 hover:text-neutral-900 dark:hover:text-neutral-100"
            >
              Go to your dashboard
            </a>
          </>
        )}
    </Shell>
  );
}

function Shell({ title, wide = false, leave, children }: { title: string; wide?: boolean; leave?: { studios: number; admin: boolean }; children: ReactNode }) {
  return (
    <main className={`mx-auto flex min-h-screen flex-col justify-center px-4 py-10 sm:px-6 sm:py-16 ${wide ? "max-w-2xl" : "max-w-md"}`}>
      <div className={`rounded-lg border border-line bg-surface p-5 text-fg ${wide ? "sm:p-8" : "sm:p-6"}`}>
        <h1 className="font-[var(--font-fraunces)] text-2xl font-bold tracking-tight">{title}</h1>
        {children}
      </div>
      {leave && (leave.studios > 0 || leave.admin) ? (
        <nav aria-label="Leave this invitation" className="mt-5 text-center text-sm text-fg-muted">
          <p>You can answer this invitation later.</p>
          <p className="flex flex-wrap justify-center gap-x-5">
            {leave.studios > 0 ? <a href="/dashboard" className="inline-flex min-h-11 items-center underline underline-offset-2 hover:text-fg">{leave.studios > 1 ? "Go to your studios" : "Go to your studio"}</a> : null}
            {leave.admin ? <a href="/admin" className="inline-flex min-h-11 items-center underline underline-offset-2 hover:text-fg">Hone Admin</a> : null}
          </p>
        </nav>
      ) : null}
    </main>
  );
}
