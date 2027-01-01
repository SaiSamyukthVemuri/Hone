import Link from "next/link";
import { SupportRecord } from "@/components/support-access/support-record";
import { OwnerOnlyNotice } from "@/components/settings/view-heading";
import { buttonClasses } from "@/components/ui/button";
import { ErrorState } from "@/components/ui/feedback-state";
import { PageHeader } from "@/components/ui/page-header";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { readMySupport } from "@/lib/support-access/owner";
import { isLive, readBefore } from "@/lib/support-access/support";
import { SupportAnswer } from "./support-answer";

const LIST = "divide-y divide-line overflow-hidden rounded-lg border border-line bg-surface";

export default async function SupportAccessPage({ searchParams }: { searchParams: Promise<{ before?: string }> }) {
  const { practitioner, studio } = await requirePractitionerWithStudio();
  if (practitioner.role !== "owner") return <OwnerOnlyNotice>Only studio owners can let Hone support look at the studio.</OwnerOnlyNotice>;
  const before = readBefore((await searchParams).before);
  const history = await readMySupport(studio.id, before);
  const live = history?.sessions.filter(isLive) ?? [];
  const past = history?.sessions.filter((session) => !isLive(session)) ?? [];
  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <PageHeader
        title="Support access" headingLevel={2} focusTitle
        description="When you need help, Hone support can ask to look at parts of your studio. They can only look, never change anything, and they see no client records. Names you typed yourself, such as service names, appear as written. You can stop it at any time."
      />
      {history === null ? <ErrorState title="Support access could not be read" description="Reload the page to try again." /> : (
        <>
          {live.length > 0 ? (
            <ul className={LIST}>
              {live.map((session) => <SupportRecord key={session.id} session={session} timeZone={studio.timezone}><SupportAnswer studioId={studio.id} sessionId={session.id} state={session.state === "open" ? "open" : "waiting"} /></SupportRecord>)}
            </ul>
          ) : null}
          <section>
            <h3 className="mb-3 text-base font-semibold">History</h3>
            {past.length === 0 ? <p className="text-sm text-fg-muted">{before ? "Nothing older." : live.length > 0 ? "Nothing earlier." : "Hone support has not looked at your studio."}</p>
              : <ul className={LIST}>{past.map((session) => <SupportRecord key={session.id} session={session} timeZone={studio.timezone} />)}</ul>}
            {history.more ? <Link href={`/settings/support-access?before=${encodeURIComponent(history.sessions.at(-1)!.askedAt)}`} className={buttonClasses({ className: "mt-3" })}>Show older</Link> : null}
          </section>
        </>
      )}
    </div>
  );
}
