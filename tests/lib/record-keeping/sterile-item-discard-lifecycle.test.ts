import { describe, expect, it } from "vitest";

import {
  buildDashboardTodo,
  type BuildDashboardTodoInput,
} from "@/lib/dashboard/todo-model";
import {
  activeProbeLotOptionsForProbe,
  buildProbeLotOptions,
  isCurrentStock,
  probeLotOptionLabel,
  probeLotOptionsForProbe,
  resolveInventoryAutofill,
  type ProbeLotInventoryRow,
  type ProbeLotOption,
} from "@/lib/record-keeping/probe-lot-inventory";
import { resolveProbeLotAutofill } from "@/lib/record-keeping/probe-lot-autofill";
import {
  chartedLifecycleStatus,
  type ChartedLifecycleStatus,
  type ProbeLotSuggestions,
} from "@/lib/record-keeping/probe-lot-suggestion";
import {
  isSupplyDiscarded,
  summarizeSupplyExpiry,
} from "@/lib/record-keeping/expiry";

const TODAY = "2026-08-15";
const PROBE = "ballet_f2";

const NO_METRICS: BuildDashboardTodoInput["metrics"] = {
  reviewedSessions: 0,
  incompleteRecords: 0,
  missingProbeLots: 0,
  aftercareNotMarked: 0,
  recordsMissingDetails: 0,
};

const NO_STUDIO: BuildDashboardTodoInput["studio"] = {
  isOwner: true,
  intakesAwaitingReviewCount: 0,
  activeServicesCount: 3,
  paymentStatus: {
    hasAccount: true,
    onboardingCompleted: true,
    payoutsEnabled: true,
  },
};

const NO_ATTENTION: BuildDashboardTodoInput["attention"] = {
  totalClients: 0,
  clients: [],
  scanCapped: false,
};

function supplyTodoIds(
  supplies: BuildDashboardTodoInput["supplies"],
): string[] {
  const todo = buildDashboardTodo({
    assistant: { items: [], hasItems: false, totalFound: 0 },
    attention: NO_ATTENTION,
    supplies,
    metrics: NO_METRICS,
    studio: NO_STUDIO,
    todayLocal: TODAY,
  });
  return todo.items
    .filter((i) => i.kind === "supply_expiry")
    .map((i) => i.id);
}

describe("ORACLE — notes are not a lifecycle fact, and never become one", () => {
  it("an expired probe still warns even though the NOTES say it was discarded", () => {
    const ids = supplyTodoIds([
      {
        id: "probe-1",
        item_description: "Ballet probe F2 — notes: Discarded 2026-07-10",
        manufacturer_name: "Ballet",
        expiry_date: "2026-06-01",
      },
    ]);
    expect(ids).toContain("supply_expiry:probe-1");
  });

  it("changing only the notes text changes nothing about the machine state", () => {
    const before = supplyTodoIds([
      {
        id: "probe-1",
        item_description: "Ballet probe F2",
        manufacturer_name: "Ballet",
        expiry_date: "2026-06-01",
      },
    ]);
    const after = supplyTodoIds([
      {
        id: "probe-1",
        item_description:
          "Ballet probe F2 — DISCARDED, threw away, used up, do not discard",
        manufacturer_name: "Ballet",
        expiry_date: "2026-06-01",
      },
    ]);
    expect(after).toEqual(before);
    expect(after).toContain("supply_expiry:probe-1");
  });
});

describe("summarizeSupplyExpiry — discarded stock raises no warning count", () => {
  it("counts an expired item, then stops counting it once it is discarded", () => {
    const expired = { expiry_date: "2026-06-01", date_discarded: null };
    expect(summarizeSupplyExpiry([expired], TODAY)).toEqual({
      expired: 1,
      expiring: 0,
    });
    expect(
      summarizeSupplyExpiry(
        [{ expiry_date: "2026-06-01", date_discarded: "2026-07-10" }],
        TODAY,
      ),
    ).toEqual({ expired: 0, expiring: 0 });
  });

  it("an UNEXPIRED but discarded item never contributes to 'expiring soon'", () => {
    expect(
      summarizeSupplyExpiry(
        [{ expiry_date: "2026-08-20", date_discarded: "2026-08-01" }],
        TODAY,
      ),
    ).toEqual({ expired: 0, expiring: 0 });
  });

  it("BACK-COMPAT: an item with no lifecycle field behaves exactly as before", () => {
    expect(summarizeSupplyExpiry([{ expiry_date: "2026-06-01" }], TODAY)).toEqual(
      { expired: 1, expiring: 0 },
    );
  });

  it("isSupplyDiscarded treats only a real date as a discard", () => {
    expect(isSupplyDiscarded(null)).toBe(false);
    expect(isSupplyDiscarded(undefined)).toBe(false);
    expect(isSupplyDiscarded("")).toBe(false);
    expect(isSupplyDiscarded("2026-07-10")).toBe(true);
  });
});

function row(
  over: Partial<ProbeLotInventoryRow> & { id: string; lotNumber: string },
): ProbeLotInventoryRow {
  return {
    probeKey: PROBE,
    itemDescription: "Ballet probe F2",
    manufacturerName: "Ballet",
    expiryDate: null,
    dateDiscarded: null,
    ...over,
  };
}

describe("BASELINE — historical inventory stays resolvable", () => {
  it("an EXPIRED lot is still returned and still selectable historically", () => {
    const opts = buildProbeLotOptions(
      [row({ id: "old", lotNumber: "LOT-OLD", expiryDate: "2026-01-01" })],
      TODAY,
    );
    expect(opts).toHaveLength(1);
    expect(opts[0].isExpired).toBe(true);
    expect(probeLotOptionsForProbe(opts, PROBE)).toHaveLength(1);
  });

  it("expired lots are excluded from CURRENT stock but retained in the list", () => {
    const opts = buildProbeLotOptions(
      [
        row({ id: "old", lotNumber: "LOT-OLD", expiryDate: "2026-01-01" }),
        row({ id: "new", lotNumber: "LOT-NEW", expiryDate: "2027-01-01" }),
      ],
      TODAY,
    );
    expect(probeLotOptionsForProbe(opts, PROBE)).toHaveLength(2);
    expect(activeProbeLotOptionsForProbe(opts, PROBE).map((o) => o.id)).toEqual([
      "new",
    ]);
  });

  it("autofill picks the single current lot", () => {
    const opts = buildProbeLotOptions(
      [
        row({ id: "old", lotNumber: "LOT-OLD", expiryDate: "2026-01-01" }),
        row({ id: "new", lotNumber: "LOT-NEW", expiryDate: "2027-01-01" }),
      ],
      TODAY,
    );
    const auto = resolveInventoryAutofill(opts, PROBE, null);
    expect(auto.kind).toBe("only-active");
    expect(auto.kind === "only-active" && auto.option.id).toBe("new");
  });
});

describe("TARGET — a structured discard removes stock from CURRENT use", () => {
  it("a discarded lot is not offered as current stock", () => {
    const opts = buildProbeLotOptions(
      [
        row({
          id: "binned",
          lotNumber: "LOT-BINNED",
          expiryDate: "2027-01-01",
          dateDiscarded: "2026-07-10",
        }),
        row({ id: "good", lotNumber: "LOT-GOOD", expiryDate: "2027-01-01" }),
      ],
      TODAY,
    );
    expect(activeProbeLotOptionsForProbe(opts, PROBE).map((o) => o.id)).toEqual([
      "good",
    ]);
  });

  it("a discarded lot never autofills, even as the ONLY lot", () => {
    const opts = buildProbeLotOptions(
      [
        row({
          id: "binned",
          lotNumber: "LOT-BINNED",
          expiryDate: "2027-01-01",
          dateDiscarded: "2026-07-10",
        }),
      ],
      TODAY,
    );
    const auto = resolveInventoryAutofill(opts, PROBE, null);
    expect(auto.kind).toBe("choose");
  });

  it("a discarded lot never autofills even when it IS the last confirmed one", () => {
    const opts = buildProbeLotOptions(
      [
        row({
          id: "binned",
          lotNumber: "LOT-BINNED",
          expiryDate: "2027-01-01",
          dateDiscarded: "2026-07-10",
        }),
      ],
      TODAY,
    );
    expect(resolveInventoryAutofill(opts, PROBE, "binned").kind).toBe("choose");
  });

  it("a discarded lot is STILL present for historical rendering", () => {
    const opts = buildProbeLotOptions(
      [
        row({
          id: "binned",
          lotNumber: "LOT-BINNED",
          expiryDate: "2026-01-01",
          dateDiscarded: "2026-07-10",
        }),
      ],
      TODAY,
    );
    expect(opts).toHaveLength(1);
    expect(probeLotOptionsForProbe(opts, PROBE)).toHaveLength(1);
    expect(opts[0].isDiscarded).toBe(true);
    expect(opts[0].dateDiscarded).toBe("2026-07-10");
  });

  it("discard and expiry are INDEPENDENT flags, never collapsed", () => {
    const opts = buildProbeLotOptions(
      [
        row({
          id: "both",
          lotNumber: "LOT-BOTH",
          expiryDate: "2026-01-01",
          dateDiscarded: "2026-07-10",
        }),
      ],
      TODAY,
    );
    expect(opts[0].isExpired).toBe(true);
    expect(opts[0].isDiscarded).toBe(true);
    expect(isCurrentStock(opts[0])).toBe(false);
  });

  it("a FUTURE-dated discard still counts as discarded (presence is the assertion)", () => {
    const opts = buildProbeLotOptions(
      [row({ id: "x", lotNumber: "LOT-X", dateDiscarded: "2099-01-01" })],
      TODAY,
    );
    expect(opts[0].isDiscarded).toBe(true);
    expect(activeProbeLotOptionsForProbe(opts, PROBE)).toHaveLength(0);
  });

  it("current stock sorts ahead of discarded stock", () => {
    const opts = buildProbeLotOptions(
      [
        row({
          id: "binned",
          lotNumber: "AAA-BINNED",
          expiryDate: "2099-01-01",
          dateDiscarded: "2026-07-10",
        }),
        row({ id: "good", lotNumber: "ZZZ-GOOD", expiryDate: "2027-01-01" }),
      ],
      TODAY,
    );
    expect(opts.map((o) => o.id)).toEqual(["good", "binned"]);
  });

  it("the option label reports the discard", () => {
    const opts = buildProbeLotOptions(
      [
        row({
          id: "binned",
          lotNumber: "LOT-BINNED",
          expiryDate: "2026-01-01",
          dateDiscarded: "2026-07-10",
        }),
      ],
      TODAY,
    );
    expect(probeLotOptionLabel(opts[0])).toContain("DISCARDED 2026-07-10");
  });

  it("BACK-COMPAT: a row with a null discard is untouched in every respect", () => {
    const opts = buildProbeLotOptions(
      [row({ id: "plain", lotNumber: "LOT-PLAIN", expiryDate: "2027-01-01" })],
      TODAY,
    );
    expect(opts[0].isDiscarded).toBe(false);
    expect(opts[0].dateDiscarded).toBeNull();
    expect(isCurrentStock(opts[0])).toBe(true);
    expect(probeLotOptionLabel(opts[0])).toContain("expires 2027-01-01");
    expect(activeProbeLotOptionsForProbe(opts, PROBE)).toHaveLength(1);
  });
});

function suggestions(
  lot: string,
  chartedId: string | null = null,
  lifecycle: ChartedLifecycleStatus | null = chartedId ? "unknown" : null,
): ProbeLotSuggestions {
  return {
    byKey: {
      [PROBE]: {
        lot,
        confirmed: false,
        inventoryItemId: null,
        lastConfirmedInventoryItemId: null,
        lastCharted: lot,
        lastChartedInventoryItemId: chartedId,
        lastChartedLifecycle: lifecycle,
      },
    },
    byLabel: {},
  };
}

describe("TARGET — the free-text history fallback cannot re-suggest discarded stock", () => {
  it("a last-charted lot NUMBER matching a DISCARDED inventory row routes to the picker", () => {
    const inventory = buildProbeLotOptions(
      [
        row({
          id: "binned",
          lotNumber: "LOT-BINNED",
          expiryDate: "2099-01-01",
          dateDiscarded: "2026-07-10",
        }),
      ],
      TODAY,
    );
    expect(
      resolveProbeLotAutofill({
        probeKey: PROBE,
        inventory,
        suggestions: suggestions("LOT-BINNED"),
      }),
    ).toEqual({ kind: "choose" });
  });

  it("POSITIVE CONTROL: an unrelated historical lot number still auto-fills", () => {
    const inventory = buildProbeLotOptions(
      [
        row({
          id: "binned",
          lotNumber: "LOT-BINNED",
          expiryDate: "2099-01-01",
          dateDiscarded: "2026-07-10",
        }),
      ],
      TODAY,
    );
    expect(
      resolveProbeLotAutofill({
        probeKey: PROBE,
        inventory,
        suggestions: suggestions("LOT-SOMETHING-ELSE"),
      }),
    ).toEqual({ kind: "from-history", lotNumber: "LOT-SOMETHING-ELSE" });
  });

  it("a MANUAL charted row (null id, null lifecycle) still autofills — no invented lifecycle", () => {
    expect(
      resolveProbeLotAutofill({
        probeKey: PROBE,
        inventory: [],
        suggestions: suggestions("MANUAL-LOT", null, null),
      }),
    ).toEqual({ kind: "from-history", lotNumber: "MANUAL-LOT" });
  });

  it("a RECLASSIFIED discarded lot is still caught (guard checks by IDENTITY)", () => {
    const inventory = buildProbeLotOptions(
      [
        row({
          id: "I",
          lotNumber: "LOT-X",
          probeKey: "some_other_probe", // reclassified away from PROBE
          expiryDate: "2099-01-01", // NOT expired: the discard alone must catch it
          dateDiscarded: "2026-07-10",
        }),
      ],
      TODAY,
    );
    expect(probeLotOptionsForProbe(inventory, PROBE)).toHaveLength(0);
    expect(
      resolveProbeLotAutofill({
        probeKey: PROBE,
        inventory,
        suggestions: suggestions("LOT-X", "I"),
      }),
    ).toEqual({ kind: "choose" });
  });

  it("does NOT over-fire: another probe's same-numbered CURRENT lot stays silent", () => {
    const inventory = buildProbeLotOptions(
      [
        row({
          id: "other-current",
          lotNumber: "LOT-X",
          probeKey: "some_other_probe",
          expiryDate: "2099-01-01",
        }),
      ],
      TODAY,
    );
    expect(
      resolveProbeLotAutofill({
        probeKey: PROBE,
        inventory,
        suggestions: suggestions("LOT-X"),
      }),
    ).toEqual({ kind: "from-history", lotNumber: "LOT-X" });
  });

  it("a discarded lot does not count as inventory for the fallback decision", () => {
    const inventory = buildProbeLotOptions(
      [
        row({
          id: "binned",
          lotNumber: "LOT-BINNED",
          expiryDate: "2099-01-01",
          dateDiscarded: "2026-07-10",
        }),
      ],
      TODAY,
    );
    expect(activeProbeLotOptionsForProbe(inventory, PROBE)).toHaveLength(0);
    expect(
      resolveProbeLotAutofill({
        probeKey: PROBE,
        inventory,
        suggestions: suggestions("HISTORIC-LOT"),
      }),
    ).toEqual({ kind: "from-history", lotNumber: "HISTORIC-LOT" });
  });
});

describe("FINDING C — lifecycle authority is independent of the picker list", () => {
  const ABSENT: ProbeLotOption[] = [];

  it("1. resolves and is DISCARDED -> never autofills", () => {
    expect(
      resolveProbeLotAutofill({
        probeKey: PROBE,
        inventory: ABSENT,
        suggestions: suggestions("LOT-X", "I", "not-current"),
      }),
    ).toEqual({ kind: "choose" });
  });

  it("2. resolves and is EXPIRED -> never autofills", () => {
    expect(
      chartedLifecycleStatus(
        { expiryDate: "2026-01-01", dateDiscarded: null },
        TODAY,
      ),
    ).toBe("not-current");
    expect(
      resolveProbeLotAutofill({
        probeKey: PROBE,
        inventory: ABSENT,
        suggestions: suggestions("LOT-X", "I", "not-current"),
      }),
    ).toEqual({ kind: "choose" });
  });

  it("3. resolves and is CURRENT -> autofills (the guard does not over-fire)", () => {
    expect(
      resolveProbeLotAutofill({
        probeKey: PROBE,
        inventory: ABSENT,
        suggestions: suggestions("LOT-X", "I", "current"),
      }),
    ).toEqual({ kind: "from-history", lotNumber: "LOT-X" });
  });

  it("4. exact id NO LONGER RESOLVES -> unknown -> FAILS CLOSED", () => {
    expect(chartedLifecycleStatus(undefined, TODAY)).toBe("unknown");
    expect(chartedLifecycleStatus(null, TODAY)).toBe("unknown");
    expect(
      resolveProbeLotAutofill({
        probeKey: PROBE,
        inventory: ABSENT,
        suggestions: suggestions("LOT-X", "I", "unknown"),
      }),
    ).toEqual({ kind: "choose" });
  });

  it("5. lifecycle READ FAILED -> unknown -> FAILS CLOSED", () => {
    expect(
      resolveProbeLotAutofill({
        probeKey: PROBE,
        inventory: ABSENT,
        suggestions: suggestions("LOT-X", "I", "unknown"),
      }),
    ).toEqual({ kind: "choose" });
  });

  it("B. probe_key CLEARED + discarded — the Finding C reproduction", () => {
    expect(
      resolveProbeLotAutofill({
        probeKey: PROBE,
        inventory: ABSENT,
        suggestions: suggestions("LOT-X", "I", "not-current"),
      }),
    ).toEqual({ kind: "choose" });
  });

  it("C. item outside the picker bound — the list plays no part in the verdict", () => {
    const noisyInventory = buildProbeLotOptions(
      [
        row({
          id: "unrelated",
          lotNumber: "OTHER-LOT",
          probeKey: "some_other_probe",
          expiryDate: "2099-01-01",
        }),
      ],
      TODAY,
    );
    expect(noisyInventory.find((o) => o.id === "I")).toBeUndefined();
    expect(
      resolveProbeLotAutofill({
        probeKey: PROBE,
        inventory: noisyInventory,
        suggestions: suggestions("LOT-X", "I", "not-current"),
      }),
    ).toEqual({ kind: "choose" });
  });

  it("D. same lot number on ANOTHER physical item is judged by ITS OWN identity", () => {
    const otherProbeSameNumber = buildProbeLotOptions(
      [
        row({
          id: "other",
          lotNumber: "LOT-X",
          probeKey: "some_other_probe",
          expiryDate: "2000-01-01", // expired, and irrelevant
        }),
      ],
      TODAY,
    );
    expect(
      resolveProbeLotAutofill({
        probeKey: PROBE,
        inventory: otherProbeSameNumber,
        suggestions: suggestions("LOT-X", "I", "current"),
      }),
    ).toEqual({ kind: "from-history", lotNumber: "LOT-X" });
  });

  it("E. a MANUAL historical row invents no lifecycle", () => {
    expect(
      resolveProbeLotAutofill({
        probeKey: PROBE,
        inventory: ABSENT,
        suggestions: suggestions("MANUAL-LOT", null, null),
      }),
    ).toEqual({ kind: "from-history", lotNumber: "MANUAL-LOT" });
  });

  it("chartedLifecycleStatus: a discard outranks any expiry date", () => {
    expect(
      chartedLifecycleStatus(
        { expiryDate: "2099-01-01", dateDiscarded: "2026-07-10" },
        TODAY,
      ),
    ).toBe("not-current");
    expect(
      chartedLifecycleStatus(
        { expiryDate: "2099-01-01", dateDiscarded: "2099-12-31" },
        TODAY,
      ),
    ).toBe("not-current");
    expect(
      chartedLifecycleStatus({ expiryDate: null, dateDiscarded: null }, TODAY),
    ).toBe("current");
  });
});
