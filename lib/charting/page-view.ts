import { chartingViewFromMetadata, DEFAULT_CHARTING_VIEW, type ChartingView } from "@/lib/charting/view-preference";

export async function chartingViewForPage(readMetadata: () => Promise<unknown>): Promise<ChartingView> {
  try {
    return chartingViewFromMetadata(await readMetadata());
  } catch {
    return DEFAULT_CHARTING_VIEW;
  }
}
