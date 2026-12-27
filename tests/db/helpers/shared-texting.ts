import { ACCEPTED_PLAN_SQL, OPEN_CANADA_SQL, TURN_ON_SQL } from "@/tests/fixtures/shared-texting-sql";
import { adminQuery, type SeededStudio, type UserQuery } from "./harness";

export type TextingState = { state: string; by_itself: boolean };
export const openCanada = async (q: UserQuery = adminQuery) => (await q(OPEN_CANADA_SQL)).rows[0]!.result as string;
export const givePlan = (s: SeededStudio, q: UserQuery = adminQuery) => q(ACCEPTED_PLAN_SQL, [s.studioId]);
export const turnOn = async (s: SeededStudio, q: UserQuery = adminQuery) => (await q(TURN_ON_SQL, [s.studioId])).rows[0]!.result as string;
export const textingState = async (s: { studioId: string }, q: UserQuery = adminQuery) =>
  (await q("select * from public.shared_texting_state($1)", [s.studioId])).rows[0] as TextingState;

/** Test files share one database, and after an opening a new Canadian studio starts with its texts on. A file that opens Canada calls the answer at its end. */
export async function canadaAsItIs(): Promise<() => Promise<void>> {
  const was = (await adminQuery("select is_open, first_opened_at::text, changed_at::text, changed_by from public.shared_texting_switch")).rows[0]!;
  return async () => {
    await adminQuery("update public.shared_texting_switch set is_open = $1, first_opened_at = $2, changed_at = $3, changed_by = $4", [was.is_open, was.first_opened_at, was.changed_at, was.changed_by]);
    // The first opening writes this list once, so the next first opening must find it empty.
    if (was.first_opened_at === null) await adminQuery("delete from public.studios_made_before where moment = 'canada_opening'");
  };
}

/** The studio texts from the shared number: the switch is open, it has a plan, and an existing studio's owner turned texts on. */
export async function letItText(s: SeededStudio, q: UserQuery = adminQuery): Promise<void> {
  await openCanada(q);
  await givePlan(s, q);
  await turnOn(s, q);
  const now = await textingState(s, q);
  if (now.state !== "on") throw new Error(`the studio can't text: ${now.state}`);
}
