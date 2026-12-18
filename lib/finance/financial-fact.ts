export type FinancialUnknownCause =
  | "not_recorded"
  | "unavailable"
  | "unknowable"
  | "not_yet_supported"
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
