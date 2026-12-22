import { Suspense } from "react";

import {
  CancellationOpeningPanel,
  CancellationOpeningPanelSkeleton,
  CancellationOpeningUnavailable,
} from "@/components/waitlist/cancellation-opening";
import { resolveTimeFormat } from "@/lib/booking/tz";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { createClient } from "@/lib/supabase/server";
import type { FreedTime } from "@/lib/waitlist/cancellation-opening";
import { loadCancellationOpening, readFreedTime } from "@/lib/waitlist/cancellation-opening-read";

export async function CancellationRecovery({ appointmentId }: { appointmentId: string }) {
  const viewer = await requirePractitionerWithStudio();
  if (viewer.practitioner.role !== "owner") return null;
  const read = await readFreedTime(await createClient(), viewer, appointmentId, new Date());
  if (read.kind !== "ok") return null;
  return (
    <Suspense fallback={<CancellationOpeningPanelSkeleton />}>
      <Matches freed={read.freed} />
    </Suspense>
  );
}

async function Matches({ freed }: { freed: FreedTime }) {
  const viewer = await requirePractitionerWithStudio();
  const clock = { timeZone: viewer.studio.timezone, format: resolveTimeFormat(viewer.studio) };
  const read = await loadCancellationOpening(await createClient(), viewer, freed, new Date());
  return read.kind === "ok" ? (
    <CancellationOpeningPanel opening={read.opening} clock={clock} />
  ) : (
    <CancellationOpeningUnavailable freed={freed} clock={clock} retryHref={`/calendar/${freed.appointmentId}`} />
  );
}
