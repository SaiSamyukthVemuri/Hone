import { WAITLIST_PATH, WAITLIST_SEARCH_PATH } from "@/lib/waitlist/paths";
import Link from "next/link";
import { OwnerOnlyNotice } from "@/components/settings/view-heading";
import { InvitationFacts } from "@/components/waitlist/invitation-facts";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { listReleasedEntries, RELEASED_LIMIT } from "@/lib/waitlist/entry-search";
import { createInvitationDescriber } from "@/lib/waitlist/invitation-history";
import { loadInvitationHistory } from "@/lib/waitlist/invitation-history-server";

export const dynamic = "force-dynamic";

export default async function WaitlistReleasedPage() {
  const { practitioner, studio } = await requirePractitionerWithStudio();
  if (practitioner.role !== "owner") {
    return <OwnerOnlyNotice>Only studio owners can see the waitlist history.</OwnerOnlyNotice>;
  }
  const list = await listReleasedEntries(studio.id);
  const history = list.kind === "ok" ? await loadInvitationHistory(studio.id, list.hits.map((h) => h.id)) : null;
  const describeInvitation = createInvitationDescriber(studio.timezone ?? "UTC", Date.now());
  return (
    <main className="mx-auto flex max-w-2xl flex-col gap-4 p-4 text-sm">
      <h1 className="text-lg font-medium">Released and expired history</h1>
      <p>These people are still on the waitlist record. Only what was recorded is shown; nothing is inferred.</p>
      {list.kind === "unknown" ? <p role="status">We couldn&rsquo;t load the history just now. Please try again.</p> : null}
      {list.kind === "ok" && list.hits.length === 0 ? <p>No released or expired entries.</p> : null}
      {list.kind === "ok" && list.capped ? <p role="status">Showing the first {RELEASED_LIMIT}.</p> : null}
      {list.kind === "ok" && list.hits.length > 0 ? (
        <ul className="flex flex-col gap-3">
          {list.hits.map((h) => (
            <li key={h.id} className="rounded-lg border p-3" data-entry-id={h.id} data-testid="released-entry">
              <p className="font-medium break-words">{h.name}</p>
              <p className="text-neutral-600">{h.status === "expired" ? "Section: No response" : "Section: Released"}</p>
              <InvitationFacts entryId={h.id} history={history?.kind === "ok" ? (history.byEntry.get(h.id) ?? []) : null} describe={describeInvitation} />
            </li>
          ))}
        </ul>
      ) : null}
      <p className="flex gap-4">
        <Link href={WAITLIST_SEARCH_PATH} className="underline">
          Search the waitlist
        </Link>
        <Link href={WAITLIST_PATH} className="underline">
          Back to the waitlist
        </Link>
      </p>
    </main>
  );
}
