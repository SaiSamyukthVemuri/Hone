import { randomUUID } from "node:crypto";
import { adminQuery, verifyAuthUser, type UserQuery } from "./harness";

export const OPERATOR = { id: "00000000-0000-4000-8000-00000000a0b1", email: "operator@harness.local" };
export type Terms = Record<string, unknown>;

export const terms = (over: Terms = {}): Terms => ({
  plan: "studio", practitioner_limit: 3, receptionist_limit: 1, arrangement: "complimentary", list_price_minor: 9900,
  statement: { rows: [{ label: "Price", value: "Free" }], sentences: ["No payment is needed."] }, text_version: "test-1", ...over,
});
/** A date in the studio's own calendar, `days` from today. */
export const day = async (days: number, tz = "America/Vancouver"): Promise<string> =>
  (await adminQuery("select ((now() at time zone $2)::date + $1::int)::text as d", [days, tz])).rows[0].d;
export const mail = (to: string) => ({ from: "Hone <hello@example.test>", to, subject: "Your studio", html: "<p>Hello</p>", text: "Hello" });
export const details = (over: Record<string, unknown> = {}) => {
  const tag = randomUUID().slice(0, 12);
  return {
    name: "Example studio", slug: "example-" + tag, owner_email: "owner-" + tag + "@example.test", owner_first_name: "Test",
    owner_last_name: "Owner", owner_phone: "555 0100", business_country: "CA", region: "BC", timezone: "America/Vancouver",
    address: "1 Example Street", expected_go_live: "", acquisition_source: "Referral", internal_notes: "Private to Hone",
    guided_setup: true, ...over,
  } as Record<string, string | boolean>;
};
export type Created = { studio: string; agreement: string; message: string | null; owner: string; draft: string };
type Call = { draft?: string; studio?: string; revision?: number; second?: boolean; send?: boolean; terms?: Terms };

export async function create(d = details(), c: Call = {}, q: UserQuery = adminQuery) {
  const r = await q("select public.create_studio_from_draft($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) as r", [
    c.draft ?? randomUUID(), c.revision ?? 0, c.studio ?? randomUUID(), { step: 5 }, { ...d, expected_go_live: d.expected_go_live || null },
    c.terms ?? terms(), c.send === false ? null : mail(String(d.owner_email)), c.second ?? false, OPERATOR.id, OPERATOR.email]);
  return r.rows[0].r as Record<string, string>;
}
export async function created(d = details(), c: Call = {}): Promise<Created> {
  const draft = c.draft ?? randomUUID();
  const r = await create(d, { ...c, draft });
  if (r.status !== "created") throw new Error("not created: " + JSON.stringify(r));
  return { studio: r.studio_id, agreement: r.agreement_id, message: r.message_id, owner: String(d.owner_email), draft };
}
export async function person(email: string, verified = true): Promise<string> {
  const id = randomUUID();
  await adminQuery("insert into auth.users(id,email) values ($1,$2)", [id, email]);
  if (verified) await verifyAuthUser(id);
  return id;
}
export const accept = async (user: string, agreement: string) =>
  (await adminQuery("select public.accept_studio_offer($1,$2) as r", [user, agreement])).rows[0].r as Record<string, unknown>;
export async function accepted(d = details(), c: Call = {}): Promise<Created & { user: string }> {
  const s = await created(d, c);
  const user = await person(s.owner);
  const r = await accept(user, s.agreement);
  if (r.status !== "accepted") throw new Error("not accepted: " + JSON.stringify(r));
  return { ...s, user };
}
export const agreements = async (studio: string) =>
  (await adminQuery("select * from public.hone_studio_agreements where studio_id=$1 order by version", [studio])).rows;
