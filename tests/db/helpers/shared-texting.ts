import { ACCEPTED_PLAN_SQL, OPEN_CANADA_SQL, TURN_ON_SQL } from "@/tests/fixtures/shared-texting-sql";
import { adminQuery, adminTx, type SeededStudio, type UserQuery } from "./harness";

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

// The API commits on its own connection. Closing the switch alone leaves
// first_opened_at set, which changes every later CA studio's initial settings.
// The disposable DB suites are serialized. Restore only this fixture's moment
// and switch fields before releasing its pool.
export async function keepOpeningIsolated(): Promise<() => Promise<void>> {
  const snapshot = async (q: UserQuery) => {
    const sw = (await q("select is_open, first_opened_at::text, changed_at::text, changed_by from public.shared_texting_switch where only_row")).rows;
    if (sw.length !== 1) throw new Error("Missing shared number fixture");
    const ids = (await q("select studio_id from public.studios_made_before where moment = 'canada_opening' order by studio_id")).rows.map(r => r.studio_id as string);
    return { sw: sw[0]!, ids };
  };
  const old = await snapshot(adminQuery);
  if (!old.sw.first_opened_at && old.ids.length !== 0) throw new Error("Inconsistent opening fixture");
  return async () => {
    await adminTx(async (q) => {
      if (!old.sw.first_opened_at) {
        await q("delete from public.studios_made_before where moment = 'canada_opening'");
      }
      await q("update public.shared_texting_switch set is_open=$1, first_opened_at=$2, changed_at=$3, changed_by=$4 where only_row",
        [old.sw.is_open, old.sw.first_opened_at, old.sw.changed_at, old.sw.changed_by]);
      if (JSON.stringify(await snapshot(q)) !== JSON.stringify(old)) throw new Error("Shared number fixture drift");
    });
  };
}
