export type FinancialUnknownCause =
  | "not_recorded"
  /**
   * READ FAILED. supabase-js RESOLVES with `{ data: null, error }` rather than
   * rejecting, so a discarded error becomes an empty row set and an empty row
   * set becomes a confident zero. This cause is what that failure turns into.
   */
  | "unavailable"
  /**
   * HISTORICALLY UNKNOWABLE. No record was ever capable of existing, so no
   * amount of looking will produce one and there is nothing for the owner to
   * do. Two live instances: a visit that happened before Hone could record a
   * settlement at all, and processor cost, which the live ledger has no column
   * for.
   */
  | "unknowable"
  /**
   * NOT YET SUPPORTED. Hone could answer this and does not answer it yet. It is
   * a statement about this release, never about the studio's data, and it must
   * never be shown where one of the four above is the truth.
   */
  | "not_yet_supported"
  /**
   * NOT ENUMERABLE. The population was larger than one read can return, so the
   * figure would be computed over a set that was never fully in hand. A short
   * sum presented as a total is the specific lie this prevents.
   */
  | "not_enumerable";

export type Fact<T> =
  | { readonly known: true; readonly value: T }
  | { readonly known: false; readonly cause: FinancialUnknownCause };

export function known<T>(value: T): Fact<T> {
  return { known: true, value };
}

export function unknownBecause<T>(cause: FinancialUnknownCause): Fact<T> {
  return { known: false, cause };
}

export function notYetSupported<T>(): Fact<T> {
  return { known: false, cause: "not_yet_supported" };
}

export function mapFact<A, B>(fact: Fact<A>, f: (value: A) => B): Fact<B> {
  return fact.known ? known(f(fact.value)) : fact;
}

export function combineFacts<A, B, C>(
  a: Fact<A>,
  b: Fact<B>,
  f: (a: A, b: B) => C,
): Fact<C> {
  if (!a.known) return a;
  if (!b.known) return b;
  return known(f(a.value, b.value));
}
