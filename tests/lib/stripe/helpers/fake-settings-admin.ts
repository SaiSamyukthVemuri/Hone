// An in-memory studio_payment_settings that EVALUATES the filters a query applies (eq, not-is-null, limit), so a test that drops a mode or
// studio filter returns the wrong rows and fails, instead of passing against a mock that ignores its arguments.
export type SettingsRow = { studio_id: string; stripe_livemode: boolean | null; stripe_account_id: string | null; stripe_platform?: unknown };
export type FakeSettings = { rows: SettingsRow[]; error: boolean; queries: Array<{ table: string; eq: Array<[string, unknown]>; notNull: string[] }> };

export const newFakeSettings = (): FakeSettings => ({ rows: [], error: false, queries: [] });

export function fakeSettingsAdmin(state: FakeSettings) {
  return {
    from(table: string) {
      const q = { table, eq: [] as Array<[string, unknown]>, notNull: [] as string[] };
      state.queries.push(q);
      const run = () => {
        if (state.error) return { data: null, error: { code: "x" } };
        const hit = state.rows.filter(
          (r) => q.eq.every(([c, v]) => (r as Record<string, unknown>)[c] === v) && q.notNull.every((c) => (r as Record<string, unknown>)[c] != null),
        );
        return { data: hit, error: null };
      };
      const b: Record<string, unknown> = {};
      b.select = () => b;
      b.eq = (c: string, v: unknown) => { q.eq.push([c, v]); return b; };
      b.not = (c: string, _op: string, _v: unknown) => { q.notNull.push(c); return b; };
      b.limit = async (n: number) => { const r = run(); return r.data ? { ...r, data: r.data.slice(0, n) } : r; };
      b.maybeSingle = async () => { const r = run(); return r.data ? { data: r.data[0] ?? null, error: null } : r; };
      return b;
    },
  };
}
