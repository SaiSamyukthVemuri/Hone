import { ACCEPTED_PLAN_SQL, OPEN_CANADA_SQL, TURN_ON_SQL } from "@/tests/fixtures/shared-texting-sql";
import { adminQuery, type SeededStudio, type UserQuery } from "./harness";

export type TextingState = { state: string; by_itself: boolean };
export const openCanada = async (q: UserQuery = adminQuery) => (await q(OPEN_CANADA_SQL)).rows[0]!.result as string;
export const givePlan = (s: SeededStudio, q: UserQuery = adminQuery) => q(ACCEPTED_PLAN_SQL, [s.studioId]);
export const turnOn = async (s: SeededStudio, q: UserQuery = adminQuery) => (await q(TURN_ON_SQL, [s.studioId])).rows[0]!.result as string;
export const textingState = async (s: { studioId: string }, q: UserQuery = adminQuery) =>
  (await q("select * from public.shared_texting_state($1)", [s.studioId])).rows[0] as TextingState;

/** The studio texts from the shared number: the switch is open, it has a plan, and an existing studio's owner turned texts on. */
export async function letItText(s: SeededStudio, q: UserQuery = adminQuery): Promise<void> {
  await openCanada(q);
  await givePlan(s, q);
  await turnOn(s, q);
  const now = await textingState(s, q);
  if (now.state !== "on") throw new Error(`the studio can't text: ${now.state}`);
}
