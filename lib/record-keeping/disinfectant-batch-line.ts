export type DisinfectantLine = {
  disinfectant_name: string | null;
  concentration: string | null;
};

export type OpenDisinfectantBatch = DisinfectantLine & {
  id: string;
  date_prepared: string;
  date_discarded: string | null;
  reference?: string;
};

export const DISCARD_PREVIOUS_LIMIT = 5;

function normalise(value: string | null | undefined): string {
  return (value ?? "").trim().replace(/\s+/g, " ").toLowerCase();
}

// Constraint: Hone records no container, so a line is the disinfectant plus its concentration (HON-304).
export function isSameDisinfectantLine(a: DisinfectantLine, b: DisinfectantLine): boolean {
  const name = normalise(a.disinfectant_name);
  if (!name) return false;
  return name === normalise(b.disinfectant_name) && normalise(a.concentration) === normalise(b.concentration);
}

export function earlierOpenBatches(
  batches: ReadonlyArray<OpenDisinfectantBatch>,
  next: DisinfectantLine & { date_prepared: string },
): OpenDisinfectantBatch[] {
  const preparedBy = next.date_prepared.slice(0, 10);
  return batches
    .filter(
      (b) =>
        b.date_discarded == null &&
        isSameDisinfectantLine(next, b) &&
        (!preparedBy || b.date_prepared.slice(0, 10) <= preparedBy),
    )
    .sort((x, y) => (x.date_prepared < y.date_prepared ? 1 : x.date_prepared > y.date_prepared ? -1 : x.id.localeCompare(y.id)));
}

export function previousBatchOffers(
  batches: ReadonlyArray<OpenDisinfectantBatch>,
  next: DisinfectantLine & { date_prepared: string },
): OpenDisinfectantBatch[] {
  return earlierOpenBatches(batches, next).slice(0, DISCARD_PREVIOUS_LIMIT);
}

export function disinfectantBatchReference(
  batch: { id: string; created_at: string | null },
  timezone: string,
): string {
  const ref = `Ref ${batch.id.replace(/-/g, "").slice(0, 6).toUpperCase()}`;
  const logged = batch.created_at ? new Date(batch.created_at) : null;
  if (!logged || Number.isNaN(logged.getTime())) return ref;
  const when = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    dateStyle: "medium",
    timeStyle: "short",
  }).format(logged);
  return `Logged ${when} · ${ref}`;
}
