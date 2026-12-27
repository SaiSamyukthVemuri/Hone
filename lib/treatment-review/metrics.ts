type Subscription =
  | { state: "paid"; currency: "USD" | "CAD"; monthlyCents: number }
  | { state: "free" | "inactive" };

export type StudioWeek = {
  studioKey: string;
  cohort: "independent" | "internal" | "test";
  subscription: Subscription;
  previousCharts: number;
  charts: number;
  timedSeconds: readonly number[];
};

function checkedCount(n: number): number {
  if (!Number.isSafeInteger(n) || n < 0) throw new Error("Invalid weekly snapshot");
  return n;
}

export function founderMetrics(studios: readonly StudioWeek[]) {
  const seen = new Set<string>();
  const seconds: number[] = [];
  const mrrCents = { USD: 0, CAD: 0 };
  let paidStudios = 0;
  let freeStudios = 0;
  let weeklyChartingStudios = 0;
  let weeklyPaidChartingStudios = 0;
  let previousChartingStudios = 0;
  let retainedStudios = 0;
  let charts = 0;

  for (const row of studios) {
    const key = row.studioKey.trim();
    if (!key || seen.has(key)) throw new Error("Missing or duplicate studio");
    seen.add(key);
    if (row.cohort !== "independent") continue;

    const plan = row.subscription;
    if (plan.state === "paid") {
      const { currency, monthlyCents } = plan;
      if ((currency !== "USD" && currency !== "CAD") || !checkedCount(monthlyCents)) {
        throw new Error("Invalid paid subscription");
      }
      mrrCents[currency] = checkedCount(mrrCents[currency] + monthlyCents);
      paidStudios++;
    } else if (plan.state === "free") {
      freeStudios++;
    } else if (plan.state !== "inactive") {
      throw new Error("Unknown subscription");
    }

    charts = checkedCount(charts + checkedCount(row.charts));
    const prior = checkedCount(row.previousCharts) > 0;
    if (prior) previousChartingStudios++;
    if (row.charts > 0) {
      weeklyChartingStudios++;
      if (plan.state === "paid") weeklyPaidChartingStudios++;
      if (prior) retainedStudios++;
    }
    if (row.timedSeconds.length > row.charts) throw new Error("Excess timing samples");
    for (const n of row.timedSeconds) {
      if (!Number.isFinite(n) || n <= 0 || n > 7 * 86400) throw new Error("Invalid timing sample");
      seconds.push(n);
    }
  }

  seconds.sort((a, b) => a - b);
  const mid = Math.floor(seconds.length / 2);
  const medianChartSeconds = seconds.length === 0 ? null :
    seconds.length % 2 ? seconds[mid] : (seconds[mid - 1] + seconds[mid]) / 2;
  return {
    paidStudios, freeStudios, mrrCents, weeklyChartingStudios, weeklyPaidChartingStudios,
    previousChartingStudios, retainedStudios,
    retentionPercent: previousChartingStudios ? Math.round(100 * retainedStudios / previousChartingStudios) : null,
    charts, timedCharts: seconds.length, medianChartSeconds,
  };
}

export const demoStudios: readonly StudioWeek[] = [
  {
    studioKey: "sample-1", cohort: "independent",
    subscription: { state: "paid", currency: "USD", monthlyCents: 4900 },
    previousCharts: 4, charts: 5, timedSeconds: [42, 70, 55, 84],
  },
  {
    studioKey: "sample-2", cohort: "independent",
    subscription: { state: "paid", currency: "USD", monthlyCents: 9900 },
    previousCharts: 6, charts: 7, timedSeconds: [44, 65, 32, 85, 60, 52],
  },
  {
    studioKey: "sample-3", cohort: "independent", subscription: { state: "free" },
    previousCharts: 0, charts: 2, timedSeconds: [39, 62],
  },
  {
    studioKey: "sample-4", cohort: "independent", subscription: { state: "inactive" },
    previousCharts: 3, charts: 0, timedSeconds: [],
  },
  {
    studioKey: "sample-5", cohort: "internal", subscription: { state: "free" },
    previousCharts: 22, charts: 23, timedSeconds: [15],
  },
];
