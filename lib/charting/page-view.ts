import { resolveChartingView, type ChartingView } from "@/lib/charting/view-preference";

export async function chartingViewForPage(o: {
  rolloutOn: boolean;
  readMetadata: () => Promise<unknown>;
}): Promise<{ toggleVisible: boolean; view: ChartingView }> {
  if (!o.rolloutOn) return { toggleVisible: false, view: "current" };
  let metadata: unknown;
  try {
    metadata = await o.readMetadata();
  } catch {
    metadata = undefined;
  }
  return resolveChartingView(metadata, true);
}
