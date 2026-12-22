import type { DonutPart } from "@/components/charts/donut";
import type { TrendPoint } from "@/components/charts/trend-chart";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONEY_IN = [842000, 1071000, 926000, 934000, 838000, 917000, 988000, 1184000, 822000, null, 973000, 570750];
const SPENDING = [352000, 304000, 338000, 384000, 310000, 285000, 316000, 331000, 383000, null, 292000, 287587];

export const moneyIn = MONEY_IN;
export const spending = SPENDING;

export const inAndOut: TrendPoint[] = MONTHS.map((m, i) => ({ key: m, label: `${m} 2026`, tick: m, values: [MONEY_IN[i]!, SPENDING[i]!] }));
export const result: TrendPoint[] = MONTHS.map((m, i) => ({ key: m, label: `${m} 2026`, tick: m, values: [MONEY_IN[i] === null ? null : MONEY_IN[i]! - SPENDING[i]! - (i % 4 === 0 ? 640000 : 0)] }));

export const categories: DonutPart[] = [
  { key: "rent", label: "Rent", value: 185000, tone: "result" },
  { key: "travel", label: "Travel", value: 18000, tone: "positive" },
  { key: "supplies", label: "Supplies", value: 17324, tone: "attention" },
  { key: "fees", label: "Payment processing fees", value: 11834, tone: "comparison" },
  { key: "rest", label: "Remaining categories", value: 55429, tone: "neutral" },
];
export const otherMonth: DonutPart[] = categories.map((c, i) => ({ ...c, value: [90000, 61000, 42000, 9000, 20000][i]! }));

export const week: TrendPoint[] = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d, i) => ({ key: d, label: d, values: [[5, 7, 6, 3, 7, 2, 0][i]!], href: `#${d}` }));

export const visits = Array.from({ length: 30 }, (_, i) => ({ key: `2026-11-${i + 1}`, label: `${i + 1} Nov`, value: [3, 5, 4, 6, 0, 0, 5, 7, 6, 4][i % 10]! + (i > 20 ? 2 : 0) }));
export const visitsBefore = Array.from({ length: 27 }, (_, i) => [4, 4, 3, 5, 0, 1, 4, 5, 5, 3][i % 10]!);
