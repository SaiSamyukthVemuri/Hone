export const CHARTING_VIEW_KEY = "charting_view";
export const CHARTING_VIEWS = ["current", "new"] as const;
export type ChartingView = (typeof CHARTING_VIEWS)[number];
export const DEFAULT_CHARTING_VIEW: ChartingView = "current";

export const NOT_REMEMBERED_MESSAGE =
  "Your choice wasn't remembered. Charting still works, and you may need to choose again next time.";

export function strictChartingView(value: unknown): ChartingView | null {
  return value === "current" || value === "new" ? value : null;
}

export function readChartingView(value: unknown): ChartingView {
  return strictChartingView(value) ?? DEFAULT_CHARTING_VIEW;
}

export function chartingViewFromMetadata(metadata: unknown): ChartingView {
  if (typeof metadata !== "object" || metadata === null || Array.isArray(metadata)) return DEFAULT_CHARTING_VIEW;
  return readChartingView((metadata as Record<string, unknown>)[CHARTING_VIEW_KEY]);
}

export function withChartingView(existing: unknown, view: ChartingView): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (typeof existing === "object" && existing !== null && !Array.isArray(existing)) {
    for (const [k, v] of Object.entries(existing as Record<string, unknown>)) {
      if (k === "__proto__") continue;
      out[k] = v;
    }
  }
  out[CHARTING_VIEW_KEY] = view;
  return out;
}

export function resolveChartingView(metadata: unknown, toggleVisible: boolean): { toggleVisible: boolean; view: ChartingView } {
  return { toggleVisible, view: toggleVisible ? chartingViewFromMetadata(metadata) : DEFAULT_CHARTING_VIEW };
}
