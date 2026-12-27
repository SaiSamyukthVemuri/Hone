import "server-only";
import { recordOpsAlert } from "@/lib/ops/alerts";

const ROUTE = "lib/sms/number-purchase-alerts";

// Constraint: only critical alerts are emailed; the studio's id stays in the details, so members can't read it.
export async function tellNumberBought(studioId: string, claimKey: string): Promise<void> {
  await recordOpsAlert({
    severity: "critical",
    event: "texting_number_bought",
    message: "Hone bought a texting number for a studio. A toll-free number costs about 2.15 US dollars a month until it is given back. Hone Admin, Texting shows it. Nothing to do if you expected a new studio.",
    route: ROUTE,
    safeDetails: { studio_id: studioId },
    dedupeKey: claimKey,
  });
}

export async function tellNumberLimit(limit: "day_limit" | "held_limit", counted: { boughtToday: number | null; heldNow: number | null }): Promise<void> {
  await recordOpsAlert({
    severity: "critical",
    event: "texting_number_limit_reached",
    message: `A studio could not get its texting number, because Hone reached its own limit on ${limit === "day_limit" ? "numbers bought in 24 hours" : "numbers held"}. Nothing was bought. The studio can press again once there is room. An operator can raise the limit in the database, without a release.`,
    route: ROUTE,
    safeDetails: { limit, bought_in_24_hours: counted.boughtToday, held_now: counted.heldNow },
    dedupeKey: `${limit}:${new Date().toISOString().slice(0, 10)}`,
  });
}
