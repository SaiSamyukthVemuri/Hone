import "server-only";

type Answer = PromiseLike<{ data: unknown; error: { code?: string } | null }>;
type Query = { eq: (c: string, v: string) => Query; in: (c: string, v: readonly string[]) => Query; is: (c: string, v: null) => Query } & Answer;
type Db = { from: (table: string) => { select: (columns: string) => Query } };
const MISSING = new Set(["PGRST205", "42P01"]);

async function read(db: unknown, studioId: string, column: "external_payment_id" | "appointment_id", ids: readonly string[], onlyKept: boolean): Promise<Set<string>> {
  const out = new Set<string>(), unique = [...new Set(ids)];
  for (let i = 0; i < unique.length; i += 200) {
    const q = (db as Db).from("insurance_payments").select(`${column}, posted_minor`).eq("studio_id", studioId).in(column, unique.slice(i, i + 200));
    const { data, error } = await (onlyKept ? q.is("reversed_at", null) : q);
    // Constraint: a database without insurance has no insurer payments. Any other failure is not an empty answer.
    if (error) { if (MISSING.has(error.code ?? "")) return out; throw new Error("Insurer payments couldn't be read"); }
    for (const r of (data ?? []) as Record<string, unknown>[]) if (typeof r[column] === "string" && Number(r.posted_minor) > 0) out.add(r[column] as string);
  }
  return out;
}

// Constraint: what an insurer paid is never shown as the client's own payment.
export const insurerPaymentIds = (db: unknown, studioId: string, externalPayments: readonly string[]) => read(db, studioId, "external_payment_id", externalPayments, false);
export const visitsPaidByInsurer = (db: unknown, studioId: string, visits: readonly string[]) => read(db, studioId, "appointment_id", visits, true);
