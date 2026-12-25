import Link from "next/link";
import { notFound } from "next/navigation";
import { AdminHeader, SectionHead } from "@/components/admin/kit";
import { SupportRecord } from "@/components/support-access/support-record";
import { buttonClasses } from "@/components/ui/button";
import { ErrorState } from "@/components/ui/feedback-state";
import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
import { dbErrorCode } from "@/lib/logging/error-class";
import { STUDIO_ID_SHAPE } from "@/lib/studio/owned-studio";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { readSupportHistory } from "@/lib/support-access/operator";
import { SUPPORT_PARTS, TYPED_NAMES, isLive, readBefore } from "@/lib/support-access/support";
import { LIST } from "../../../studio-parts";
import { StopSupport, SupportRequestForm } from "./support-controls";

export const dynamic = "force-dynamic";
export const metadata = { title: "Support access · Admin", robots: { index: false, follow: false } };

export default async function SupportPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ before?: string }> }) {
  const user = await requirePlatformAdmin();
  const { id } = await params;
  if (!STUDIO_ID_SHAPE.test(id)) notFound();
  const before = readBefore((await searchParams).before);
  const [studio, history, newest] = await Promise.all([
    createAdminClient().from("studios").select("name, timezone").eq("id", id).maybeSingle(),
    readSupportHistory(id, before),
    before ? readSupportHistory(id, null) : null,
  ]);
  if (studio.error) throw new Error(`db_error:${dbErrorCode(studio.error)}`);
  if (!studio.data) notFound();
  const { name, timezone } = studio.data as { name: string; timezone: string };
  const live = (before ? newest : history)?.sessions.find(isLive);
  const past = history?.sessions.filter((session) => !isLive(session)) ?? [];
  const mine = live?.operator.toLowerCase() === user.email?.toLowerCase();
  return (
    <div className="flex max-w-3xl flex-col gap-8">
      <div>
        <Link href={`/admin/studios/${id}`} className="inline-flex min-h-[44px] items-center text-sm text-fg-muted hover:text-fg">Back to {name}</Link>
        <AdminHeader title="Support access" facts={[name, "Only after its owner says yes"]} />
        <p className="mt-3 max-w-[65ch] text-sm text-fg-muted">You can only look, never change anything, and you see no client records. {TYPED_NAMES} The owner sees what you open.</p>
      </div>
      {history === null || (before && newest === null) ? <ErrorState title="Support access could not be read" description="Reload the page to try again." /> : (
        <>
          {live ? (
            <ul className={LIST}>
              <SupportRecord session={live} timeZone={timezone}>
                {live.state === "open" && !mine ? <p className="text-fg-muted">Only {live.operator} can open these parts.</p> : null}
                <div className="flex flex-wrap items-center gap-2">
                  {live.state === "open" && mine ? live.parts.map((part) => (
                    <Link key={part} href={`/admin/studios/${id}/support/${live.id}/${part}`} prefetch={false} className={buttonClasses({ variant: "primary" })}>{SUPPORT_PARTS[part].label}</Link>
                  )) : null}
                  <StopSupport studioId={id} sessionId={live.id} label={live.state === "open" ? "End now" : "Take back"} />
                </div>
              </SupportRecord>
            </ul>
          ) : <SupportRequestForm studioId={id} />}
          <section>
            <SectionHead title="History" />
            {past.length === 0 ? <p className="py-4 text-sm text-fg-muted">{before ? "Nothing older." : "Nobody has asked before."}</p>
              : <ul className={LIST}>{past.map((session) => <SupportRecord key={session.id} session={session} timeZone={timezone} />)}</ul>}
            {history.more ? <Link href={`/admin/studios/${id}/support?before=${encodeURIComponent(history.sessions.at(-1)!.askedAt)}`} className={buttonClasses({ className: "mt-3" })}>Show older</Link> : null}
          </section>
        </>
      )}
    </div>
  );
}
