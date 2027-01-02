import { describe, expect, it } from "vitest";
import { findBlockingPriceConflicts } from "@/lib/billing/client-pricing-conflicts";
import { resolveAuthoritativeSessionPaymentAmount } from "@/lib/billing/session-payment-amount";

const T = "2026-11-16";
const row = (service_name: string, effective_from: string, price_cents: number) => ({ service_name, effective_from, price_cents });

describe("same-date price conflict notice (display only)", () => {
  it("reports a same-service, same-date pair with different prices", () => {
    const c = findBlockingPriceConflicts([row("Laser", T, 0), row("Laser", T, 12000)], T);
    expect(c).toEqual([{ serviceName: "Laser", effectiveFrom: T, pricesCents: [0, 12000] }]);
  });

  it("names only the prices that clash, not an older one", () => {
    const [c] = findBlockingPriceConflicts([row("Laser", T, 9000), row("Laser", T, 7000), row("Laser", "2026-01-01", 5000)], T);
    expect(c.pricesCents).toEqual([7000, 9000]);
  });

  it("does not report a different date, the same price, another service, an older tie that a newer row supersedes, or a future tie", () => {
    expect(findBlockingPriceConflicts([row("Laser", T, 0), row("Laser", "2026-11-01", 12000)], T)).toEqual([]);
    expect(findBlockingPriceConflicts([row("Laser", T, 5000), row("Laser", T, 5000)], T)).toEqual([]);
    expect(findBlockingPriceConflicts([row("Laser", T, 0), row("Facial", T, 9000)], T)).toEqual([]);
    expect(findBlockingPriceConflicts([row("Laser", "2026-10-01", 0), row("Laser", "2026-10-01", 9000), row("Laser", T, 7000)], T)).toEqual([]);
    expect(findBlockingPriceConflicts([row("Laser", "2026-12-01", 0), row("Laser", "2026-12-01", 9000)], T)).toEqual([]);
  });

  it("reports a conflict exactly when the charge is refused as ambiguous", () => {
    const cases: [string, ReturnType<typeof row>[]][] = [
      ["$0 + positive, same date", [row("Laser", T, 0), row("Laser", T, 12000)]],
      ["two $0, same date", [row("Laser", T, 0), row("Laser", T, 0)]],
      ["$0 today, positive older", [row("Laser", T, 0), row("Laser", "2026-11-01", 12000)]],
      ["positive today, $0 older", [row("Laser", T, 12000), row("Laser", "2026-11-01", 0)]],
      ["two different positives, same date, name case/space differs", [row("Laser", T, 4000), row("laser ", T, 12000)]],
      ["two equal positives, same date", [row("Laser", T, 5000), row("Laser", T, 5000)]],
      ["superseded older tie", [row("Laser", "2026-10-01", 0), row("Laser", "2026-10-01", 9000), row("Laser", T, 7000)]],
      ["future tie", [row("Laser", "2026-12-01", 0), row("Laser", "2026-12-01", 9000), row("Laser", T, 7000)]],
      ["other service tie", [row("Facial", T, 0), row("Facial", T, 9000), row("Laser", T, 7000)]],
    ];
    for (const [label, rows] of cases) {
      const r = resolveAuthoritativeSessionPaymentAmount({
        service: { name: "Laser", price_cents: 15000 },
        appointmentDurationMinutes: 30,
        customPricing: rows.map((x) => ({ ...x, notes: null })),
        today: T,
      });
      const reported = findBlockingPriceConflicts(rows, T).some((c) => c.serviceName.trim().toLowerCase() === "laser");
      expect({ label, reported }).toEqual({ label, reported: r.kind === "ambiguous_custom_pricing" });
    }
  });

  it("counts an explicit $0 as a price: a $0 and a positive row on one date are a conflict, two $0 rows are not", () => {
    expect(findBlockingPriceConflicts([row("Laser", T, 0), row("Laser", T, 9000)], T)).toHaveLength(1);
    expect(findBlockingPriceConflicts([row("Laser", T, 0), row("Laser", T, 0)], T)).toEqual([]);
  });
});
