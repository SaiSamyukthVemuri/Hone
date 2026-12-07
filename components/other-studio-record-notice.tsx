import { notFound } from "next/navigation";
import { PendingButton } from "@/components/pending-button";
import { openRecordInStudioAction } from "@/app/(app)/open-record-in-studio-action";
import { createClient } from "@/lib/supabase/server";
import { listActiveStudioMemberships } from "@/lib/supabase/queries";
import { readSelectedStudioId } from "@/lib/supabase/selected-studio";
import { findRecordInOtherStudio, type RecordKind } from "@/lib/studio/record-in-other-studio";

// Shown in place of a 404 when a staff link opens a record in another of the viewer's studios.
export function OtherStudioRecordNotice(props: { kind: RecordKind; recordId: string; studioId: string; studioName: string }) {
  const noun = props.kind === "appointment" ? "appointment" : "client";
  return (
    <main className="mx-auto w-full max-w-[520px] px-6 py-16" data-testid="other-studio-record-notice">
      <h1 className="font-[var(--font-fraunces)] mb-4 text-[28px] font-bold leading-[1.1]">
        This {noun} is in {props.studioName}
      </h1>
      <p className="mb-8 text-[16px] leading-[1.6] text-[#6B6B6B]">
        You are working in a different studio. Switch to {props.studioName} to open it.
      </p>
      <form action={openRecordInStudioAction}>
        <input type="hidden" name="kind" value={props.kind} />
        <input type="hidden" name="record_id" value={props.recordId} />
        <input type="hidden" name="studio_id" value={props.studioId} />
        <PendingButton variant="primary">Switch to {props.studioName}</PendingButton>
      </form>
    </main>
  );
}

/**
 * A record page's not-found gate. Staff email links name no studio, so before the 404 this offers the viewer's other
 * active studio that holds the record. Runs only when the selected studio's read found nothing.
 */
export async function otherStudioRecordOrNotFound(kind: RecordKind, recordId: string, currentStudioId: string) {
  // No studio selection means the page resolved the viewer's ONE membership (two or more need a selection to get here),
  // so there is no other studio to look in: the 404 is decided without a further read.
  if (!(await readSelectedStudioId())) notFound();
  const other = await findRecordInOtherStudio(await createClient(), {
    kind,
    id: recordId,
    currentStudioId,
    memberships: await listActiveStudioMemberships(),
  });
  if (!other) notFound();
  return (
    <OtherStudioRecordNotice kind={kind} recordId={recordId.toLowerCase()} studioId={other.studioId} studioName={other.studioName} />
  );
}
