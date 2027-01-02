import { beforeEach, describe, expect, it, vi } from "vitest";

type Chain = { table: string; op: "insert" | "select" | "update" | "unknown"; calls: Array<[string, ...unknown[]]> };
const state = vi.hoisted(() => ({
  chains: [] as Chain[],
  insertError: null as unknown,
  candidates: [] as Array<Record<string, unknown>>,
  updated: null as Array<{ id: string }> | null,
  updateError: null as unknown,
  updateResults: null as Array<Array<{ id: string }>> | null,
}));

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({
    practitioner: { id: "prac-a", display_name: "Member A", email: "a@example.test" },
    studio: { id: "studio-a" },
  }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) => {
      const chain: Chain = { table, op: "unknown", calls: [] };
      state.chains.push(chain);
      const builder: unknown = new Proxy(
        {},
        {
          get(_t, prop: string) {
            if (prop === "then") {
              return (resolve: (v: unknown) => unknown) => {
                let result: unknown = { data: null, error: null };
                if (chain.op === "insert") result = { data: null, error: state.insertError };
                else if (chain.op === "update") result = { data: state.updateResults?.shift() ?? state.updated ?? [], error: state.updateError };
                else if (chain.op === "select") result = { data: state.candidates, error: null };
                return Promise.resolve(result).then(resolve);
              };
            }
            return (...args: unknown[]) => {
              if (chain.op === "unknown" && (prop === "insert" || prop === "select" || prop === "update")) chain.op = prop;
              chain.calls.push([prop, ...args]);
              return builder;
            };
          },
        },
      );
      return builder;
    },
  }),
}));

import { addDisinfectantRecordAction } from "@/app/(app)/records/actions";

function form(over: Record<string, string | string[]> = {}): FormData {
  const fd = new FormData();
  const base: Record<string, string | string[]> = {
    date_prepared: "2026-12-17",
    disinfectant_name: "Synthetic Spray",
    concentration: "1:10",
    discard_due_date: "2026-12-31",
    operator_practitioner_id: "__other__",
    operator_name: "Member A",
    ...over,
  };
  for (const [k, v] of Object.entries(base)) {
    for (const item of Array.isArray(v) ? v : [v]) fd.append(k, item);
  }
  return fd;
}

const prev = (over: Record<string, unknown> = {}) => ({
  id: "prev-1",
  disinfectant_name: "synthetic spray",
  concentration: "1:10",
  date_prepared: "2026-12-01",
  date_discarded: null,
  ...over,
});

const disinfectantChains = () => state.chains.filter((c) => c.table === "record_keeping_disinfectants");
const updates = () => disinfectantChains().filter((c) => c.op === "update");

beforeEach(() => {
  state.chains = [];
  state.insertError = null;
  state.candidates = [];
  state.updated = null;
  state.updateError = null;
});

describe("HON-304 add a batch, optionally discarding the previous one", () => {
  it("declined: saves the new batch and never touches an existing batch", async () => {
    state.candidates = [prev()];
    const res = await addDisinfectantRecordAction(form());
    expect(res).toEqual({ ok: true });
    expect(disinfectantChains().map((c) => c.op)).toEqual(["insert"]);
  });

  it("chosen: marks the previous batch discarded on the new batch's date prepared", async () => {
    state.candidates = [prev()];
    state.updated = [{ id: "prev-1" }];
    const res = await addDisinfectantRecordAction(form({ discard_previous_id: "prev-1" }));
    expect(res).toEqual({ ok: true });
    const [upd] = updates();
    expect(upd).toBeDefined();
    expect(upd.calls).toContainEqual(["update", { date_discarded: "2026-12-17" }]);
    expect(upd.calls).toContainEqual(["eq", "studio_id", "studio-a"]);
    expect(upd.calls).toContainEqual(["eq", "id", "prev-1"]);
    expect(upd.calls).toContainEqual(["is", "date_discarded", null]);
  });

  it("discards only the batch as it was checked: the write is guarded by the validated name, concentration and date", async () => {
    state.candidates = [prev()];
    state.updated = [{ id: "prev-1" }];
    await addDisinfectantRecordAction(form({ discard_previous_id: "prev-1" }));
    const [upd] = updates();
    expect(upd.calls).toContainEqual(["eq", "disinfectant_name", "synthetic spray"]);
    expect(upd.calls).toContainEqual(["eq", "concentration", "1:10"]);
    expect(upd.calls).toContainEqual(["eq", "date_prepared", "2026-12-01"]);
  });

  it("an earlier batch edited after the check (the guarded write matches nothing) is reported, not cleared", async () => {
    state.candidates = [prev()];
    state.updated = [];
    const res = await addDisinfectantRecordAction(form({ discard_previous_id: "prev-1" }));
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.warning).toMatch(/not marked discarded/i);
  });

  it("only writes the discard date; the earlier batch's own details are kept", async () => {
    state.candidates = [prev()];
    state.updated = [{ id: "prev-1" }];
    await addDisinfectantRecordAction(form({ discard_previous_id: "prev-1" }));
    const payload = updates()[0].calls.find((c) => c[0] === "update")?.[1];
    expect(Object.keys(payload as object)).toEqual(["date_discarded"]);
  });

  it("looks the previous batch up in the caller's studio and only while it is still open", async () => {
    state.candidates = [prev()];
    state.updated = [{ id: "prev-1" }];
    await addDisinfectantRecordAction(form({ discard_previous_id: "prev-1" }));
    const lookup = disinfectantChains().find((c) => c.op === "select");
    expect(lookup?.calls).toContainEqual(["eq", "studio_id", "studio-a"]);
    expect(lookup?.calls).toContainEqual(["is", "date_discarded", null]);
  });

  it("refuses a posted id for a different disinfectant", async () => {
    state.candidates = [prev({ disinfectant_name: "Synthetic Wipe" })];
    const res = await addDisinfectantRecordAction(form({ discard_previous_id: "prev-1" }));
    expect(updates()).toEqual([]);
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.warning).toMatch(/not marked discarded/i);
  });

  it("refuses a posted id for a different concentration", async () => {
    state.candidates = [prev({ concentration: "ready to use" })];
    await addDisinfectantRecordAction(form({ discard_previous_id: "prev-1" }));
    expect(updates()).toEqual([]);
  });

  it("refuses a posted id that is not an open batch in this studio", async () => {
    state.candidates = [];
    const res = await addDisinfectantRecordAction(form({ discard_previous_id: "someone-elses" }));
    expect(updates()).toEqual([]);
    if (res.ok) expect(res.warning).toMatch(/not marked discarded/i);
  });

  it("refuses a previous batch prepared after the new one", async () => {
    state.candidates = [prev({ date_prepared: "2026-12-18" })];
    await addDisinfectantRecordAction(form({ discard_previous_id: "prev-1" }));
    expect(updates()).toEqual([]);
  });

  it("says plainly when the new batch saved but the earlier one was not marked", async () => {
    state.candidates = [prev()];
    state.updated = [];
    const res = await addDisinfectantRecordAction(form({ discard_previous_id: "prev-1" }));
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.warning).toMatch(/new batch was saved/i);
  });

  it("says only some were marked when one of two earlier batches could not be marked", async () => {
    state.candidates = [prev(), prev({ id: "prev-2", date_prepared: "2026-12-02" })];
    state.updateResults = [[{ id: "prev-1" }], []];
    const res = await addDisinfectantRecordAction(form({ discard_previous_id: ["prev-1", "prev-2"] }));
    state.updateResults = null;
    expect(updates()).toHaveLength(2);
    expect(res.ok && res.warning).toMatch(/only some of the earlier batches were marked/i);
  });

  it("does not discard anything when the new batch fails to save", async () => {
    state.candidates = [prev()];
    state.insertError = { message: "boom" };
    const res = await addDisinfectantRecordAction(form({ discard_previous_id: "prev-1" }));
    expect(res.ok).toBe(false);
    expect(updates()).toEqual([]);
  });
});
